// Runs a test in its own tab and returns a report.
import { DEFAULT_TIMEOUT_MS, describeStep, httpUrl, substitute, validateTest, variablesIn } from './schema.js';
import { redactor, totals } from './report.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

export async function runTest(test, variables, { signal, onUpdate, openTab } = {}) {
  const errors = validateTest(test);
  const missing = variablesIn(test).filter((name) => !variables[name]);
  if (missing.length) errors.push(`Missing variable values: ${missing.join(', ')}`);
  if (errors.length) throw new Error(errors.join('\n'));

  const used = Object.fromEntries(variablesIn(test).map((n) => [n, variables[n]]));
  const redact = redactor(used);
  const clip = (text) => {
    const clean = redact(text);
    return clean.length > 500 ? `${clean.slice(0, 500)}…` : clean;
  };
  const started = Date.now();
  const work = [{ type: 'open', value: test.startUrl }, ...test.steps];
  const report = {
    testName: test.name,
    startUrl: test.startUrl,
    startedAt: new Date(started).toISOString(),
    browser: navigator.userAgent.match(/(Headless)?Chrome\/[\d.]+/)?.[0] ?? navigator.userAgent,
    status: 'running',
    steps: work.map((s) => ({
      description: s.type === 'open' ? `Open ${s.value}` : describeStep(s), status: 'pending', durationMs: null, error: '',
    })),
  };
  const update = () => onUpdate?.(structuredClone(report));

  let tabId = null;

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
        if (result?.ok) return;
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
  const pageReady = async (tab, left) => inPage(tabId, 'probe', { type: 'waitFor', selector: ':root' }, left);

  async function navigate(url, deadline) {
    let onUpdated;
    const loading = new Promise((resolve) => {
      onUpdated = (id, change) => { if (id === tabId && change.status === 'loading') resolve(); };
      chrome.tabs.onUpdated.addListener(onUpdated);
    });
    try {
      await getTab();
      await chrome.tabs.update(tabId, { url });
      await Promise.race([loading, sleep(1000)]);
    } finally {
      chrome.tabs.onUpdated.removeListener(onUpdated);
    }
    await poll(deadline, pageReady);
  }

  async function runStep(raw) {
    const deadline = Date.now() + (raw.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const step = { ...raw };
    if (raw.value !== undefined) step.value = substitute(raw.value, used);

    if (step.type === 'open') {
      const url = httpUrl(step.value);
      tabId = (await (openTab ? openTab(url) : chrome.tabs.create({ url, active: true }))).id;
      return poll(deadline, pageReady);
    }
    if (step.type === 'navigate') return navigate(httpUrl(step.value, (await getTab()).url), deadline);
    if (step.type === 'assertUrl') {
      return poll(deadline, async (tab, left) => {
        const ready = await pageReady(tab, left);
        if (!ready?.ok) return ready;
        return tab.url.includes(step.value)
          ? { ok: true }
          : { ok: false, reason: `Expected URL to contain "${step.value}", got`, actual: tab.url };
      });
    }
    const isAction = ['click', 'fill', 'select', 'check', 'submit'].includes(step.type);
    await poll(deadline, async (tab, left) => {
      const ready = await inPage(tabId, 'probe', step, left);
      if (!ready?.ok || !isAction) return ready;
      if (signal?.aborted) throw new Fatal('Run stopped');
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
    // Give a navigation caused by the action time to begin; the next step waits for it.
    if (isAction) await sleep(200);
    return undefined;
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
      await runStep(raw);
      entry.status = 'passed';
    } catch (e) {
      failed = true;
      entry.status = 'failed';
      entry.error = clip(e.message);
    }
    entry.durationMs = Date.now() - t0;
    if (failed && tabId !== null && !signal?.aborted) await screenshot();
    update();
  }
  report.status = failed ? (signal?.aborted ? 'stopped' : 'failed') : 'passed';
  report.durationMs = Date.now() - started;
  report.totals = totals(report.steps);
  update();
  return report;
}
