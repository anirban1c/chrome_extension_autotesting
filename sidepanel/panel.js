import {
  DEFAULT_TIMEOUT_MS, MAX_SELECTORS, OPTION_SELECTOR_TYPES, SELECTOR_TYPES, STEP_TYPES,
  autoName, exportTest, httpUrl, importTests, newTest, retypeStep, validateTest, variablesIn, videoMode,
} from '../lib/schema.js';
import { nextRun, validSchedule } from '../lib/schedule.js';
import {
  appendHistory, clearHistory, deleteVariables, forgetSavedVariables, historyKey, loadHistory,
  forgetSplunkConfig, loadSavedVariables, loadSplunkConfig, loadTests, loadVariables, saveSplunkConfig, saveTests,
  saveVariables,
} from '../lib/store.js';
import {
  DEFAULT_SETTINGS, FREQUENCIES, REALMS, appUrl, listDevices, listLocations, publish, toSplunkTest,
} from '../lib/splunk.js';
import { VIDEO_DATA_URL, toHtml, toJson } from '../lib/report.js';
import { runTest } from '../lib/runner.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

let tests = await loadTests();
let current = tests[0] ?? null;
let variables = current ? await loadVariables(current.id) : {};
let persist = current ? await loadSavedVariables(current.id) !== null : false;
let running = null; // AbortController
let recordingTab = null;
let lastReport = null;
let releaseRunLock = null; // held while recording

/** Runs fn unless a test or recording is already in progress anywhere. */
function exclusively(fn) {
  return navigator.locks.request('run', { ifAvailable: true }, (lock) => {
    if (!lock) throw new Error('A test is running or being recorded. Try again when it finishes.');
    return fn();
  });
}

function say(text = '', error = false) {
  $('message').textContent = text;
  $('message').classList.toggle('error', error);
}

// Writes are chained so an older snapshot can never land last.
let saving = Promise.resolve();
function save() {
  const snapshot = structuredClone(tests);
  saving = saving.then(() => saveTests(snapshot)).catch((e) => say(`Could not save: ${e.message}`, true));
}

function download(name, data, type) {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const fileName = (name) => name.replace(/[^\w-]+/g, '_').slice(0, 60) || 'test';

function render() {
  $('test-list').replaceChildren(...tests.map((t) => el('option', { value: t.id, textContent: t.name || '(unnamed)', selected: t === current })));
  $('editor').hidden = !current;
  if (current) {
    $('name').value = current.name;
    $('start-url').value = current.startUrl;
    renderSteps();
    renderVariables();
    renderSchedule();
    renderPublish();
    $('video').value = videoMode(current);
  }
  renderHistory();
  renderBusy();
}

function renderBusy() {
  const busy = Boolean(running || recordingTab !== null);
  for (const node of document.querySelectorAll('header button, header select, #editor button, #editor input, #editor select')) node.disabled = busy;
  if (!current) for (const id of ['delete', 'export']) $(id).disabled = true;
  $('record').disabled = Boolean(running);
  $('record').textContent = recordingTab === null ? 'Record' : 'Stop recording';
  $('stop').disabled = !running;
  for (const node of document.querySelectorAll('#history-section button')) node.disabled = busy;
}

function renderSteps() {
  $('steps').replaceChildren(...current.steps.map((step, i) => {
    const def = STEP_TYPES[step.type];
    const type = el('select', { ariaLabel: 'Step type' }, ...Object.entries(STEP_TYPES).map(
      ([value, d]) => el('option', { value, textContent: d.label, selected: value === step.type })));
    type.onchange = () => {
      current.steps[i] = retypeStep(step, type.value);
      changed(true);
    };
    const move = (to) => () => {
      current.steps.splice(to, 0, current.steps.splice(i, 1)[0]);
      changed(true);
    };
    const tool = (text, label, onclick, hidden = false) => el('button', { textContent: text, ariaLabel: label, title: label, onclick, hidden });
    const li = el('li', {}, el('div', { className: 'tools' }, type,
      tool('↑', 'Move up', move(i - 1), i === 0),
      tool('↓', 'Move down', move(i + 1), i === current.steps.length - 1),
      tool('✕', 'Delete step', () => { current.steps.splice(i, 1); changed(true); })));
    const field = (key, placeholder, props = {}) => el(props.multiline ? 'textarea' : 'input', {
      value: step[key] ?? '', placeholder, ariaLabel: placeholder, rows: 2, spellcheck: false,
      oninput: (e) => {
        if (e.target.value || !props.optional) step[key] = e.target.value;
        else delete step[key];
        changed();
      },
    });
    li.append(field('name', 'Step name (shown in Splunk)', { optional: true }));
    if (def.selectors) li.append(selectorEditor(step));
    if (def.url) li.append(field('url', 'URL'));
    if (def.option) {
      const kind = el('select', { ariaLabel: 'Option by' }, ...OPTION_SELECTOR_TYPES.map(
        (t) => el('option', { value: t, textContent: `Option by ${t}`, selected: t === step.optionSelectorType })));
      kind.onchange = () => { step.optionSelectorType = kind.value; changed(); };
      li.append(el('div', { className: 'pair' }, kind, field('optionSelector', 'Option')));
    }
    if (def.value) li.append(field('value', def.value, { multiline: def.code }));
    if (def.variableName) li.append(field('variableName', 'Variable name (use as {{custom.name}})'));
    if (def.duration) {
      li.append(el('input', {
        type: 'number', min: 0, value: step.duration ?? '', ariaLabel: 'Duration in ms', placeholder: 'Duration in ms',
        oninput: (e) => { step.duration = Number(e.target.value); changed(); },
      }));
    }
    if (def.action || def.code) {
      li.append(el('label', { className: 'inline' }, el('input', {
        type: 'checkbox', checked: Boolean(step.waitForNav),
        onchange: (e) => {
          if (e.target.checked) step.waitForNav = true;
          else delete step.waitForNav;
          changed();
        },
      }), ' Wait for navigation'));
    }
    if (!def.duration) {
      li.append(el('input', {
        type: 'number', min: 1, value: step.timeoutMs ?? '', ariaLabel: 'Timeout in ms', placeholder: `Timeout in ms (${DEFAULT_TIMEOUT_MS})`,
        oninput: (e) => {
          if (e.target.value) step.timeoutMs = Number(e.target.value);
          else delete step.timeoutMs;
          changed();
        },
      }));
    }
    return li;
  }));
}

/** Ordered selector list: type + value rows, tried in order. */
function selectorEditor(step) {
  const list = step.selectors;
  const box = el('div', { className: 'selectors' });
  list.forEach((sel, j) => {
    const kind = el('select', { ariaLabel: `Selector ${j + 1} type` }, ...SELECTOR_TYPES.map(
      (t) => el('option', { value: t, textContent: t, selected: t === sel.type })));
    kind.onchange = () => { sel.type = kind.value; delete sel.fragile; changed(); };
    const value = el('input', {
      value: sel.value, placeholder: 'Selector', ariaLabel: `Selector ${j + 1}`, spellcheck: false,
      className: sel.fragile ? 'fragile' : '', title: sel.fragile ? 'Structural selector: likely to break when the page changes' : '',
      oninput: (e) => { sel.value = e.target.value; delete sel.fragile; e.target.className = ''; changed(); },
    });
    const btn = (text, label, onclick, hidden = false) => el('button', { textContent: text, ariaLabel: label, title: label, onclick, hidden });
    box.append(el('div', { className: 'selector' }, kind, value,
      btn('◎', 'Test selector in the active tab', () => testSelector(sel)),
      btn('↑', 'Try earlier', () => { list.splice(j - 1, 0, list.splice(j, 1)[0]); changed(true); }, j === 0),
      btn('✕', 'Remove selector', () => { list.splice(j, 1); changed(true); }, list.length === 1)));
  });
  if (list.length < MAX_SELECTORS) {
    box.append(el('button', { textContent: '+ selector', onclick: () => { list.push({ type: 'css', value: '' }); changed(true); } }));
  }
  return box;
}

async function testSelector(sel) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active tab');
    const target = { tabId: tab.id };
    await chrome.scripting.executeScript({ target, files: ['content/dom.js'] });
    const [frame] = await chrome.scripting.executeScript({
      target, func: (s) => globalThis.__autotest.highlight(s), args: [{ type: sel.type, value: sel.value }],
    });
    const r = frame?.result;
    if (!r?.ok) say(`Selector error: ${r?.reason ?? 'no result'}`, true);
    else say(`${sel.type}=${sel.value} matches ${r.count} element(s) in the active tab${r.count > 1 ? ' (the first visible one is used)' : ''}`, r.count === 0);
  } catch (e) {
    say(`Cannot test the selector here: ${e.message}`, true);
  }
}

function renderVariables() {
  $('save-variables').checked = persist;
  const names = variablesIn(current);
  $('variables-section').hidden = !names.length;
  $('variables').replaceChildren(...names.map((name) => {
    const input = el('input', { type: 'password', autocomplete: 'off', value: variables[name] ?? '' });
    input.dataset.variable = name;
    const id = current.id;
    input.oninput = () => {
      variables[name] = input.value;
      saveVariables(id, variables, persist).catch((e) => say(e.message, true));
    };
    return el('label', { textContent: name }, input);
  }));
}

$('save-variables').onchange = async () => {
  persist = $('save-variables').checked;
  try {
    await (persist ? saveVariables(current.id, variables, true) : forgetSavedVariables(current.id));
  } catch (e) {
    say(e.message, true);
  }
};

$('video').onchange = () => {
  current.video = $('video').value;
  save();
};

// --- Schedule ---

$('schedule-days').append(...[1, 2, 3, 4, 5, 6, 0].map((day) => {
  const name = new Date(2024, 0, 7 + day).toLocaleDateString(undefined, { weekday: 'short' }); // 7 Jan 2024 is a Sunday
  const box = el('input', { type: 'checkbox', value: String(day), onchange: scheduleChanged });
  return el('label', { className: 'inline' }, box, ` ${name}`);
}));
const dayBoxes = [...$('schedule-days').querySelectorAll('input')];

function scheduleChanged() {
  current.schedule = {
    enabled: $('schedule-enabled').checked,
    days: dayBoxes.filter((b) => b.checked).map((b) => Number(b.value)),
    time: $('schedule-time').value,
  };
  save();
  renderSchedule();
}
$('schedule-enabled').onchange = scheduleChanged;
$('schedule-time').onchange = scheduleChanged;

function renderSchedule() {
  const s = current.schedule ?? { enabled: false, days: [1, 2, 3, 4, 5], time: '09:00' };
  $('schedule-enabled').checked = s.enabled;
  $('schedule-fields').hidden = !s.enabled;
  $('schedule-time').value = s.time;
  for (const box of dayBoxes) box.checked = s.days.includes(Number(box.value));
  $('schedule-next').textContent = validSchedule(s)
    ? `Next run: ${new Date(nextRun(s, Date.now())).toLocaleString()}` : 'Choose at least one day and a time.';
}

// --- History ---

async function renderHistory() {
  const test = current;
  const history = test ? await loadHistory(test.id) : [];
  if (test !== current) return; // another test was chosen meanwhile
  $('history-section').hidden = !history.length;
  $('history').replaceChildren(...history.map((report) => el('li', {}, el('button', {
    className: report.status,
    textContent: `${new Date(report.startedAt).toLocaleString()} (${report.trigger}): ${report.status}`,
    onclick: () => {
      lastReport = report;
      renderReport(report);
      $('export-html').disabled = $('export-json').disabled = false;
    },
  }))));
  renderBusy();
}
$('clear-history').onclick = () => {
  if (confirm(`Clear the run history of "${current.name}"?`)) clearHistory(current.id).catch((e) => say(e.message, true));
};
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !current) return;
  if (changes[historyKey(current.id)]) renderHistory();
  if (changes.due) renderSchedule();
});

function changed(structure = false) {
  save();
  if (structure) renderSteps();
  renderVariables();
  renderBusy();
}

async function choose(test) {
  const loaded = test ? await loadVariables(test.id) : {};
  const saved = test ? await loadSavedVariables(test.id) !== null : false;
  variables = loaded;
  persist = saved;
  current = test;
  say();
  render();
}

$('test-list').onchange = () => choose(tests.find((t) => t.id === $('test-list').value));
$('new').onclick = () => {
  const test = newTest();
  tests.push(test);
  save();
  choose(test);
};
$('delete').onclick = async () => {
  if (!confirm(`Delete "${current.name}"?`)) return;
  const { id } = current;
  tests = tests.filter((t) => t !== current);
  save();
  await saving; // first, so a run in progress cannot add history back
  await deleteVariables(id);
  await clearHistory(id);
  choose(tests[0] ?? null);
};
$('name').oninput = () => {
  current.name = $('name').value;
  $('test-list').selectedOptions[0].textContent = current.name || '(unnamed)';
  save();
};
$('start-url').oninput = () => { current.startUrl = $('start-url').value.trim(); changed(); };
$('add').onclick = () => { current.steps.push(retypeStep({}, 'click_element')); changed(true); };

$('export').onclick = () => download(`${fileName(current.name)}.json`, exportTest(current), 'application/json');
$('import').onclick = () => $('import-file').click();
$('import-file').onchange = async () => {
  const [file] = $('import-file').files;
  if (!file) return;
  try {
    const added = importTests(await file.text());
    if (!added.length) throw new Error('the file has no tests');
    tests.push(...added);
    save();
    await choose(added[0]);
    say(`Imported ${added.length} test(s)`);
  } catch (e) {
    say(`Import failed: ${e.message}`, true);
  }
  $('import-file').value = '';
};

// --- Recording ---

function endRecording() {
  recordingTab = null;
  releaseRunLock?.();
  releaseRunLock = null;
  renderBusy();
}

async function injectRecorder(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/dom.js', 'content/recorder.js'], injectImmediately: true });
  } catch (e) {
    if (recordingTab === tabId) console.debug('Recorder not injected yet:', e.message);
  }
}

let lastRecordedAt = 0;
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (tabId !== recordingTab || !change.status) return;
  // A page load right after a click means Splunk should wait for that navigation.
  const last = current?.steps.at(-1);
  if (change.status === 'loading' && last && Date.now() - lastRecordedAt < 1500
    && (last.type === 'click_element' || last.type === 'run_javascript') && !last.waitForNav) {
    last.waitForNav = true;
    changed(true);
  }
  injectRecorder(tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId !== recordingTab) return;
  endRecording();
});
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.kind !== 'autotest-step' || recordingTab === null || sender.id !== chrome.runtime.id || sender.tab?.id !== recordingTab) return;
  const { step, label } = msg;
  if (!Object.hasOwn(STEP_TYPES, step?.type)) return;
  if (!step.name) step.name = autoName(step, typeof label === 'string' ? label : '');
  const last = current.steps.at(-1);
  const sameTarget = (a, b) => JSON.stringify(a?.selectors?.[0]) === JSON.stringify(b?.selectors?.[0]);
  if (step.type === 'enter_value' && last?.type === 'enter_value' && sameTarget(last, step)) last.value = step.value;
  else current.steps.push(step);
  lastRecordedAt = Date.now();
  changed(true);
});

$('record').onclick = async () => {
  if (recordingTab !== null) {
    const tabId = recordingTab;
    endRecording();
    await chrome.scripting.executeScript({
      target: { tabId }, func: () => { if (globalThis.__autotestRecorder) globalThis.__autotestRecorder.active = false; },
    }).catch(() => {});
    return;
  }
  try {
    say();
    await new Promise((resolve, reject) => {
      exclusively(() => {
        resolve();
        return new Promise((release) => { releaseRunLock = release; });
      }).catch(reject);
    });
    if (current.startUrl) {
      recordingTab = (await chrome.tabs.create({ url: httpUrl(current.startUrl), active: true })).id;
    } else {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      current.startUrl = httpUrl(tab?.url);
      recordingTab = tab.id;
      save();
      render();
    }
    await injectRecorder(recordingTab);
    renderBusy();
  } catch (e) {
    const locked = releaseRunLock !== null;
    endRecording();
    say(locked ? `Cannot record: ${e.message}. Set a start URL or open a website first.` : e.message, true);
  }
};

// --- Running ---

function renderReport(report) {
  $('report').hidden = false;
  $('report-title').textContent = `${report.testName}: ${report.status}`;
  $('report-note').hidden = !report.note;
  $('report-note').textContent = report.note ?? '';
  $('report-title').className = report.status;
  const video = VIDEO_DATA_URL.test(report.video ?? '') ? report.video : '';
  if ($('report-video').getAttribute('src') !== video) {
    if (video) $('report-video').src = video;
    else $('report-video').removeAttribute('src');
  }
  $('report-video').hidden = $('export-video').hidden = !video;
  $('report-video-note').hidden = !report.videoNote;
  $('report-video-note').textContent = report.videoNote ?? '';
  $('report-steps').replaceChildren(...report.steps.map((s) => el('li', {
    className: s.status,
    textContent: `${s.description}: ${s.status}${s.durationMs == null ? '' : ` (${s.durationMs} ms)`}${s.error ? `. ${s.error}` : ''}${s.note ? `. ${s.note}` : ''}`,
  })));
}

$('run').onclick = async () => {
  say();
  lastReport = null;
  $('report').hidden = true;
  $('export-html').disabled = $('export-json').disabled = true;
  running = new AbortController();
  renderBusy();
  try {
    const test = structuredClone(current);
    lastReport = {
      ...await exclusively(() => runTest(test, { ...variables }, { signal: running.signal, onUpdate: renderReport })),
      trigger: 'manual',
    };
    await appendHistory(test.id, lastReport);
    $('export-html').disabled = $('export-json').disabled = false;
  } catch (e) {
    say(e.message, true);
  }
  running = null;
  renderBusy();
};
$('stop').onclick = () => running?.abort();
$('export-html').onclick = () => download(`${fileName(lastReport.testName)}-report.html`, toHtml(lastReport), 'text/html');
$('export-json').onclick = () => download(`${fileName(lastReport.testName)}-report.json`, toJson(lastReport), 'application/json');
$('export-video').onclick = async () => {
  if (!VIDEO_DATA_URL.test(lastReport?.video ?? '')) return;
  download(`${fileName(lastReport.testName)}-run.webm`, await (await fetch(lastReport.video)).blob());
};

// --- Splunk Observability Cloud ---

let splunk = await loadSplunkConfig(); // { realm, token, baseUrl?, remembered } or null
let catalog = { locations: [], devices: [] }; // loaded from Splunk on demand

$('splunk-realm').append(...REALMS.map((r) => el('option', { value: r, textContent: r })),
  el('option', { value: 'custom', textContent: 'Custom API URL…' }));

function renderSplunkSettings() {
  $('splunk-realm').value = splunk?.baseUrl ? 'custom' : splunk?.realm ?? 'us1';
  $('splunk-base').value = splunk?.baseUrl ?? '';
  $('splunk-base-label').hidden = $('splunk-realm').value !== 'custom';
  $('splunk-token').value = splunk?.token ?? '';
  $('splunk-remember').checked = Boolean(splunk?.remembered);
  $('splunk-forget').disabled = !splunk;
}
$('splunk-realm').onchange = () => { $('splunk-base-label').hidden = $('splunk-realm').value !== 'custom'; };
$('splunk-toggle').onclick = () => {
  const open = $('splunk-settings').hidden;
  $('splunk-settings').hidden = !open;
  $('splunk-toggle').setAttribute('aria-expanded', String(open));
  if (open) renderSplunkSettings();
};

const splunkSay = (text, error = false) => {
  $('splunk-status').textContent = text;
  $('splunk-status').classList.toggle('error', error);
};

$('splunk-save').onclick = async () => {
  const custom = $('splunk-realm').value === 'custom';
  const config = {
    realm: custom ? '' : $('splunk-realm').value,
    token: $('splunk-token').value.trim(),
    ...(custom && { baseUrl: $('splunk-base').value.trim() }),
  };
  if (!config.token) return splunkSay('Enter an access token', true);
  splunkSay('Testing connection…');
  try {
    const { locations } = await listLocations(config);
    await saveSplunkConfig(config, $('splunk-remember').checked);
    splunk = { ...config, remembered: $('splunk-remember').checked };
    catalog = { locations, devices: await listDevices(config).catch(() => []) };
    splunkSay(`Connected: ${locations.length} location(s) available.`);
    $('splunk-forget').disabled = false;
    if (current) renderPublish();
  } catch (e) {
    splunkSay(`Not saved: ${e.message}`, true);
  }
};
$('splunk-forget').onclick = async () => {
  await forgetSplunkConfig();
  splunk = null;
  catalog = { locations: [], devices: [] };
  renderSplunkSettings();
  splunkSay('Token removed from this browser.');
  if (current) renderPublish();
};

const publishSay = (text, error = false) => {
  $('publish-status').replaceChildren(text);
  $('publish-status').classList.toggle('error', error);
};
const settingsOf = (test) => ({ ...DEFAULT_SETTINGS, ...test.splunk });

$('publish-frequency').append(...FREQUENCIES.map((m) => el('option', {
  value: String(m), textContent: m < 60 ? `Every ${m} min` : m === 60 ? 'Every hour' : `Every ${m / 60} hours`,
})));

function renderPublish() {
  const s = settingsOf(current);
  $('publish-connect').hidden = Boolean(splunk);
  $('publish-fields').hidden = !splunk;
  const known = new Map(catalog.locations.map((l) => [l.id, l]));
  const ids = [...new Set([...catalog.locations.map((l) => l.id), ...s.locationIds])];
  $('publish-locations').replaceChildren(...ids.map((id) => el('label', { className: 'inline' }, el('input', {
    type: 'checkbox', value: id, checked: s.locationIds.includes(id), onchange: publishChanged,
  }), ` ${known.get(id)?.label ?? id}${known.has(id) || !catalog.locations.length ? '' : ' (unknown)'}`)));
  const devices = catalog.devices.length ? catalog.devices : [{ id: s.deviceId, label: `Device ${s.deviceId}` }];
  $('publish-device').replaceChildren(...devices.map((d) => el('option', {
    value: String(d.id), textContent: d.label ?? `Device ${d.id}`, selected: d.id === s.deviceId,
  })));
  $('publish-frequency').value = String(s.frequency);
  $('publish-active').checked = s.active;
  $('publish-warnings').replaceChildren();
  $('publish-json').hidden = true;
  const id = current.splunk?.testId;
  if (id) {
    const link = appUrl(splunk?.realm);
    publishSay(el('span', {}, `Published as Splunk test ${id}${current.splunk.lastPublishedAt ? ` on ${new Date(current.splunk.lastPublishedAt).toLocaleString()}` : ''}. `,
      ...(link ? [el('a', { href: link, target: '_blank', rel: 'noopener', textContent: 'Open Synthetics' })] : [])));
  } else publishSay('Not published yet.');
}

function publishChanged() {
  current.splunk = {
    ...current.splunk,
    locationIds: [...$('publish-locations').querySelectorAll('input:checked')].map((b) => b.value),
    deviceId: Number($('publish-device').value),
    frequency: Number($('publish-frequency').value),
    active: $('publish-active').checked,
  };
  save();
}
$('publish-device').onchange = publishChanged;
$('publish-frequency').onchange = publishChanged;
$('publish-active').onchange = publishChanged;

$('publish-load').onclick = async () => {
  try {
    publishSay('Loading…');
    const { locations, defaultLocationIds } = await listLocations(splunk);
    catalog = { locations, devices: await listDevices(splunk) };
    if (!current.splunk?.locationIds && defaultLocationIds.length) {
      current.splunk = { ...current.splunk, locationIds: defaultLocationIds };
      save();
    }
    renderPublish();
  } catch (e) {
    publishSay(e.message, true);
  }
};

function showWarnings() {
  const { body, warnings } = toSplunkTest(current, settingsOf(current));
  $('publish-warnings').replaceChildren(...warnings.map((w) => el('li', { textContent: w })));
  return body;
}

$('publish-preview').onclick = () => {
  const body = showWarnings();
  $('publish-json').textContent = JSON.stringify(body, null, 2);
  $('publish-json').hidden = !$('publish-json').hidden;
};

$('publish').onclick = async () => {
  const errors = validateTest(current);
  if (errors.length) return publishSay(`Fix the test first: ${errors.join('; ')}`, true);
  const test = current;
  showWarnings();
  publishSay('Publishing…');
  $('publish').disabled = true;
  try {
    const { id, created } = await publish(splunk, structuredClone(test), { ...settingsOf(test), testId: test.splunk?.testId });
    test.splunk = { ...settingsOf(test), ...test.splunk, testId: id, realm: splunk.realm || null, lastPublishedAt: new Date().toISOString() };
    save();
    if (test === current) {
      renderPublish();
      showWarnings();
      say(`${created ? 'Created' : 'Updated'} Splunk test ${id}`);
    }
  } catch (e) {
    publishSay(e.message, true);
  } finally {
    $('publish').disabled = false;
  }
};

render();
