// Opens the side panel and executes scheduled runs.
import { isLate, reconcile, scheduleKey } from './lib/schedule.js';
import { appendHistory, loadSavedVariables, loadTests, loadVariables } from './lib/store.js';
import { emptyReport } from './lib/report.js';
import { runTest } from './lib/runner.js';

const RUNNING = 'running:';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

// Events must be registered synchronously; handlers wait for `ready`.
chrome.alarms.onAlarm.addListener(process);
chrome.runtime.onInstalled.addListener(process);
chrome.runtime.onStartup.addListener(process);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.tests) process();
});

const ready = start();
process();

async function start() {
  // Keep saved values away from content scripts.
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  // This worker has just started, so any marked run was cut off.
  const stored = await chrome.storage.local.get(null);
  for (const [key, run] of Object.entries(stored)) {
    if (!key.startsWith(RUNNING)) continue;
    if (!run) {
      await chrome.storage.local.remove(key);
      continue;
    }
    const test = stored.tests?.find((t) => t.id === run.id) ?? { name: '', startUrl: '' };
    await appendHistory(run.id, emptyReport(test, 'interrupted', 'Chrome or the extension stopped before the run finished.', run.at), key);
  }
}

async function process() {
  try {
    await ready;
    await navigator.locks.request('schedule', async () => {
      const tests = await loadTests();
      const stored = await chrome.storage.local.get({ due: {} });
      const { due, fire } = reconcile(tests, stored.due, Date.now());
      const write = { due };
      for (const run of fire) write[RUNNING + run.id] = run;
      // Claim due runs and mark them in one write, so none is lost or repeated.
      await chrome.storage.local.set(write);
      for (const run of fire) execute(run).catch(console.error);

      const wanted = new Set(Object.keys(due).map((id) => `run:${id}`));
      for (const alarm of await chrome.alarms.getAll()) {
        if (alarm.name.startsWith('run:') && !wanted.has(alarm.name)) await chrome.alarms.clear(alarm.name);
      }
      for (const [id, { at }] of Object.entries(due)) await chrome.alarms.create(`run:${id}`, { when: at });
    });
  } catch (e) {
    console.error('Scheduling failed', e);
  }
}

async function execute(run) {
  const { id, at, key } = run;
  const marker = RUNNING + id;
  const heartbeat = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  const finish = (report) => appendHistory(id, { ...report, trigger: 'scheduled' }, marker);
  const current = async () => (await loadTests()).find((t) => t.id === id);
  const missed = async () => {
    const test = await current();
    await finish(emptyReport(test ?? { name: '', startUrl: '' }, 'missed',
      'More than 10 minutes late: Chrome was closed, the computer was asleep, or another run was in progress.', at));
  };
  try {
    if (isLate(at, Date.now())) return await missed();
    await navigator.locks.request('run', async () => {
      if (isLate(at, Date.now())) return missed();
      const test = await current();
      if (!test?.schedule?.enabled || scheduleKey(test.schedule) !== key) {
        return chrome.storage.local.remove(marker); // deleted, disabled or moved while queued
      }
      let tabId;
      let report;
      try {
        const variables = await loadSavedVariables(id) ?? await loadVariables(id);
        report = await runTest(test, variables, {
          openTab: async (url) => {
            const win = await chrome.windows.create({ url, focused: false, width: 1280, height: 900 });
            tabId = win.tabs[0].id;
            return win.tabs[0];
          },
        });
      } catch (e) {
        report = emptyReport(test, 'error', e.message, at);
      } finally {
        if (tabId !== undefined) await chrome.tabs.remove(tabId).catch(() => {});
      }
      return finish(report);
    });
  } finally {
    clearInterval(heartbeat);
  }
}
