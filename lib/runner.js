// Runs a test in its own tab and returns a report.
import {
  DEFAULT_TIMEOUT_MS, STEP_TYPES, describeStep, httpUrl, substitute, validateTest, variablesIn, videoMode,
} from './schema.js';
import { redactor, totals } from './report.js';
import { startVideo } from './video.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NAV_WAIT_MS = 2000;

class Fatal extends Error {}

function within(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), Math.max(ms, 1)); }),
  ]).finally(() => clearTimeout(timer));
}

async function inPage(tabId, method, arg, ms) {
  const run = async () => {
    const target = { tabId };
    await chrome.scripting.executeScript({ target, files: ['content/dom.js'] });
    const [frame] = await chrome.scripting.executeScript({
      target,
      func: (m, a) => (globalThis.__autotest ? globalThis.__autotest[m](a) ?? null : { ok: false, reason: 'Page is navigating' }),
      args: [method, arg ?? null],
    });
    return frame?.result ?? null;
  };
  return within(run(), ms, 'The page did not respond (a dialog may be open)');
}

/** Runs step code in the page's own JavaScript world, as Splunk does. */
async function inMain(tabId, func, args, ms) {
  const run = async () => {
    const [frame] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args });
    return frame?.result ?? null;
  };
  return within(run(), ms, 'The page did not respond (a dialog may be open)');
}

// Executed in the page (MAIN world): must be self-contained.
async function pageScript(code, expression) {
  try {
    let fn;
    if (expression) {
      try {
        fn = new Function(`return (${code}\n);`);
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        fn = new Function(code);
      }
    } else fn = new Function(code);
    const value = await fn.call(window);
    return { ok: true, value: value === undefined || value === null ? '' : String(value) };
  } catch (e) {
    const csp = e instanceof EvalError || /Content Security Policy|unsafe-eval/i.test(String(e?.message));
    return {
      ok: false,
      reason: csp ? 'This page\'s Content Security Policy blocks JavaScript steps in local runs (Splunk can still run them)'
        : `JavaScript error: ${e?.message ?? e}`,
    };
  }
}

// Replaces alert/confirm/prompt so an accept_alert step can find and accept them.
function armDialogs() {
  if (window.__autotestDialogs) return true;
  window.__autotestDialogs = [];
  for (const kind of ['alert', 'confirm', 'prompt']) {
    window[kind] = (message) => {
      window.__autotestDialogs.push(String(message ?? ''));
      return kind === 'prompt' ? '' : true;
    };
  }
  return true;
}
function takeDialog() {
  const list = window.__autotestDialogs;
  if (!list?.length) return { ok: false, reason: 'No alert was shown' };
  list.shift();
  return { ok: true };
}

export async function runTest(test, variables, { signal, onUpdate, openTab } = {}) {
  const errors = validateTest(test);
  const missing = variablesIn(test).filter((name) => !variables[name]);
  if (missing.length) errors.push(`Missing variable values: ${missing.join(', ')}`);
  if (errors.length) throw new Error(errors.join('\n'));

  const used = Object.fromEntries(variablesIn(test).map((n) => [n, variables[n]]));
  const custom = {}; // {{custom.*}} values stored during this run
  const redact = redactor(used);
  const clip = (text) => {
    const clean = redact(text);
    return clean.length > 500 ? `${clean.slice(0, 500)}…` : clean;
  };
  const started = Date.now();
  const work = [{ type: 'go_to_url', url: test.startUrl, open: true }, ...test.steps];
  const dialogs = test.steps.some((s) => s.type === 'accept_alert');
  const report = {
    testName: test.name,
    startUrl: test.startUrl,
    startedAt: new Date(started).toISOString(),
    browser: navigator.userAgent.match(/(Headless)?Chrome\/[\d.]+/)?.[0] ?? navigator.userAgent,
    status: 'running',
    steps: work.map((s) => ({
      description: s.open ? `Open ${s.url}` : describeStep(s), status: 'pending', durationMs: null, error: '',
    })),
  };
  const update = () => onUpdate?.(structuredClone(report));

  let tabId = null;
  let video = null; // recorder, when the test keeps videos
  const videoNotes = [];

  async function startRecording() {
    if (videoMode(test) === 'off') return;
    const secrets = Object.values(used);
    try {
      video = await startVideo({
        tabId,
        // Frames are taken only while variable values are hidden, as in screenshots.
        mask: secrets.length ? async () => (await inPage(tabId, 'mask', secrets, 3000)) === true : null,
        unmask: secrets.length ? () => inPage(tabId, 'unmask', null, 3000) : null,
      });
    } catch (e) {
      videoNotes.push(`No video: ${e.message}`);
    }
  }

  const getTab = async () => {
    if (signal?.aborted) throw new Fatal('Run stopped');
    try {
      return await chrome.tabs.get(tabId);
    } catch {
      throw new Fatal('The test tab was closed');
    }
  };

  /** Repeats attempt() until it returns ok. attempt gets the time left. */
  async function poll(deadline, attempt) {
    let reason = 'Page is still loading';
    while (Date.now() < deadline) {
      const tab = await getTab();
      if (tab.status === 'complete' && tab.url && tab.url !== 'about:blank') {
        let result = null;
        try {
          result = await attempt(tab, deadline - Date.now());
        } catch (e) {
          if (e instanceof Fatal) throw e;
          reason = e.message;
        }
        if (result?.ok) return result;
        if (result) {
          reason = result.actual === undefined ? result.reason : `${result.reason} "${result.actual}"`;
          if (result.fatal) throw new Fatal(reason);
        }
      }
      await sleep(100);
    }
    throw new Error(`Timed out. ${reason}`);
  }

  // A page that scripts cannot enter (such as a browser error page) is not loaded.
  const ROOT = { type: 'assert_element_present', selectors: [{ type: 'css', value: ':root' }] };
  const pageReady = async (tab, left) => {
    const ready = await inPage(tabId, 'probe', ROOT, left);
    if (ready?.ok && dialogs) await inMain(tabId, armDialogs, [], left);
    return ready;
  };

  /** Starts watching for the tab to begin loading; wait() resolves on that or after ms. */
  function watchNavigation() {
    let onUpdated;
    const loading = new Promise((resolve) => {
      onUpdated = (id, change) => { if (id === tabId && change.status === 'loading') resolve(true); };
      chrome.tabs.onUpdated.addListener(onUpdated);
    });
    return {
      wait: (ms) => Promise.race([loading, sleep(ms).then(() => false)]),
      stop: () => chrome.tabs.onUpdated.removeListener(onUpdated),
    };
  }

  async function navigate(url, deadline) {
    const nav = watchNavigation();
    try {
      await getTab();
      await chrome.tabs.update(tabId, { url });
      await nav.wait(1000);
    } finally {
      nav.stop();
    }
    await poll(deadline, pageReady);
  }

  /** Runs once a loaded page is there; never repeated, since it may have side effects. */
  async function once(deadline, fn) {
    await poll(deadline, pageReady);
    if (signal?.aborted) throw new Fatal('Run stopped');
    let result;
    try {
      result = await fn(Math.max(deadline - Date.now(), 1000));
    } catch (e) {
      throw new Fatal(`Could not confirm the step: ${e.message}`);
    }
    if (!result?.ok) throw new Fatal(result?.reason ?? 'The page went away');
    return result;
  }

  async function runStep(raw, entry) {
    const deadline = Date.now() + (raw.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const sub = (text) => substitute(text, used, custom);
    const step = { ...raw };
    for (const key of ['value', 'url', 'optionSelector']) if (raw[key] !== undefined) step[key] = sub(raw[key]);
    if (raw.selectors) step.selectors = raw.selectors.map((s) => ({ type: s.type, value: sub(s.value) }));

    switch (step.type) {
      case 'go_to_url': {
        if (step.open) {
          const url = httpUrl(step.url);
          tabId = (await (openTab ? openTab(url) : chrome.tabs.create({ url, active: true }))).id;
          await startRecording();
          await poll(deadline, pageReady);
          return;
        }
        await navigate(httpUrl(step.url, (await getTab()).url), deadline);
        return;
      }
      case 'wait': {
        const end = Date.now() + step.duration;
        while (Date.now() < end) {
          if (signal?.aborted) throw new Fatal('Run stopped');
          await sleep(Math.min(100, end - Date.now()));
        }
        await getTab();
        return;
      }
      case 'run_javascript':
      case 'store_variable_from_javascript': {
        const store = step.type === 'store_variable_from_javascript';
        const nav = step.waitForNav ? watchNavigation() : null;
        try {
          const result = await once(deadline, (left) => inMain(tabId, pageScript, [step.value, store], left));
          if (store) custom[step.variableName] = result.value;
          if (nav && await nav.wait(NAV_WAIT_MS)) await poll(deadline, pageReady);
        } finally {
          nav?.stop();
        }
        return;
      }
      case 'accept_alert':
        await poll(deadline, async (tab, left) => {
          const ready = await pageReady(tab, left);
          if (!ready?.ok) return ready;
          return inMain(tabId, takeDialog, [], left);
        });
        return;
      default:
        break;
    }

    const isAction = STEP_TYPES[step.type].action || step.type === 'store_variable_from_element';
    const nav = isAction ? watchNavigation() : null;
    try {
      const result = await poll(deadline, async (tab, left) => {
        const ready = await inPage(tabId, 'probe', step, left);
        if (!ready?.ok || !isAction) return ready;
        if (signal?.aborted) throw new Fatal('Run stopped');
        if (dialogs) await inMain(tabId, armDialogs, [], left);
        let done;
        try {
          done = await inPage(tabId, 'act', step, Math.max(deadline - Date.now(), 1000));
        } catch (e) {
          // It may already have happened, so it must not be repeated.
          throw new Fatal(`Could not confirm the action: ${e.message}`);
        }
        if (!done) throw new Fatal('Could not confirm the action: the page went away');
        return done;
      });
      if (result.matched > 0) {
        const s = raw.selectors[result.matched];
        entry.note = `Matched fallback selector ${result.matched + 1}: ${s.type}=${s.value}`;
      }
      if (step.type === 'store_variable_from_element') custom[step.variableName] = result.value;
      if (STEP_TYPES[step.type].action) {
        // Give a navigation caused by the action time to begin; the next step waits for it.
        if (await nav.wait(step.waitForNav ? NAV_WAIT_MS : 200)) await poll(Date.now() + (raw.timeoutMs ?? DEFAULT_TIMEOUT_MS), pageReady);
      }
    } finally {
      nav?.stop();
    }
  }

  async function screenshot() {
    const secrets = Object.values(used);
    try {
      await chrome.tabs.update(tabId, { active: true });
      const tab = await chrome.tabs.get(tabId);
      if (secrets.length && !(await inPage(tabId, 'mask', secrets, 3000))) throw new Error('could not hide variable values');
      await sleep(200); // let the mask paint
      const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
      if (active?.id !== tabId) throw new Error('the test tab is not in front');
      report.screenshot = await within(chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }), 5000, 'capture timed out');
    } catch (e) {
      report.screenshotNote = `No screenshot: ${clip(e.message)}`;
    } finally {
      if (secrets.length) await inPage(tabId, 'unmask', null, 3000).catch(() => {});
    }
  }

  let failed = false;
  for (const [i, raw] of work.entries()) {
    const entry = report.steps[i];
    if (failed) {
      entry.status = 'skipped';
      continue;
    }
    entry.status = 'running';
    update();
    const t0 = Date.now();
    try {
      if (signal?.aborted) throw new Fatal('Run stopped');
      await runStep(raw, entry);
      entry.status = 'passed';
    } catch (e) {
      failed = true;
      entry.status = 'failed';
      entry.error = clip(e.message);
    }
    if (entry.note) entry.note = clip(entry.note);
    entry.durationMs = Date.now() - t0;
    if (failed && tabId !== null && !signal?.aborted) {
      await video?.pause(); // screenshots share the capture rate limit
      await screenshot();
      video?.resume();
    }
    update();
  }
  report.status = failed ? (signal?.aborted ? 'stopped' : 'failed') : 'passed';
  report.durationMs = Date.now() - started;
  if (video) {
    const keep = videoMode(test) === 'always' || report.status !== 'passed';
    const result = await video.stop(keep);
    if (result.video) report.video = result.video;
    if (result.note) videoNotes.push(result.note);
  }
  if (videoNotes.length) report.videoNote = clip(videoNotes.join('. '));
  report.totals = totals(report.steps);
  update();
  return report;
}
