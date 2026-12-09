import { migrateTest } from './schema.js';

export const HISTORY_LIMIT = 20;

/** Stored tests, upgraded to the current format (saved back on the next write). */
export async function loadTests() {
  return (await chrome.storage.local.get({ tests: [] })).tests.map(migrateTest);
}

export async function saveTests(tests) {
  await chrome.storage.local.set({ tests });
}

// Variable values are scoped to one test, so one site's password is never
// offered to another site's test. They stay in memory unless the user opts in
// to saving them (unencrypted) for scheduled runs.
const sessionKey = (id) => `vars:${id}`;
const savedKey = (id) => `saved:${id}`;

export async function loadSavedVariables(testId) {
  return (await chrome.storage.local.get(savedKey(testId)))[savedKey(testId)] ?? null;
}

export async function loadVariables(testId) {
  const key = sessionKey(testId);
  return (await chrome.storage.session.get(key))[key] ?? await loadSavedVariables(testId) ?? {};
}

export async function saveVariables(testId, variables, persist) {
  const writes = [chrome.storage.session.set({ [sessionKey(testId)]: variables })];
  if (persist) writes.push(chrome.storage.local.set({ [savedKey(testId)]: variables }));
  await Promise.all(writes);
}

export async function forgetSavedVariables(testId) {
  await chrome.storage.local.remove(savedKey(testId));
}

export async function deleteVariables(testId) {
  await chrome.storage.session.remove(sessionKey(testId));
  await forgetSavedVariables(testId);
}

// --- Run history, newest first ---

export const historyKey = (id) => `history:${id}`;
export const addEntry = (history, entry) => [entry, ...history].slice(0, HISTORY_LIMIT);

export async function loadHistory(testId) {
  return (await chrome.storage.local.get(historyKey(testId)))[historyKey(testId)] ?? [];
}

/** doneKey: run marker cleared in the same write. Deleted tests get no history. */
export async function appendHistory(testId, report, doneKey) {
  await navigator.locks.request('history', async () => {
    if ((await loadTests()).some((t) => t.id === testId)) {
      const write = { [historyKey(testId)]: addEntry(await loadHistory(testId), report) };
      if (doneKey) write[doneKey] = null;
      await chrome.storage.local.set(write);
    }
    if (doneKey) await chrome.storage.local.remove(doneKey);
  });
}

export async function clearHistory(testId) {
  await navigator.locks.request('history', () => chrome.storage.local.remove(historyKey(testId)));
}

// --- Splunk Observability Cloud connection ---
// { realm, token, baseUrl? }. Kept in memory until the browser closes, unless the
// user ticks "Remember", which also stores it unencrypted in chrome.storage.local
// (readable only by extension pages; see setAccessLevel in background.js).
const SPLUNK_KEY = 'splunk:config';

export async function loadSplunkConfig() {
  const session = (await chrome.storage.session.get(SPLUNK_KEY))[SPLUNK_KEY];
  if (session) return { ...session, remembered: Boolean((await chrome.storage.local.get(SPLUNK_KEY))[SPLUNK_KEY]) };
  const saved = (await chrome.storage.local.get(SPLUNK_KEY))[SPLUNK_KEY];
  return saved ? { ...saved, remembered: true } : null;
}

export async function saveSplunkConfig(config, remember) {
  const { realm, token, baseUrl } = config;
  const value = { realm, token, ...(baseUrl && { baseUrl }) };
  await chrome.storage.session.set({ [SPLUNK_KEY]: value });
  if (remember) await chrome.storage.local.set({ [SPLUNK_KEY]: value });
  else await chrome.storage.local.remove(SPLUNK_KEY);
}

export async function forgetSplunkConfig() {
  await chrome.storage.session.remove(SPLUNK_KEY);
  await chrome.storage.local.remove(SPLUNK_KEY);
}
