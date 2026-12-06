import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { startFixture } from './fixture.js';

const root = path.resolve(import.meta.dirname, '../..');
const SECRET = 'hunter2-secret';
const schedule = { enabled: true, days: [0, 1, 2, 3, 4, 5, 6], time: '00:00' };
const KEY = JSON.stringify([schedule.days, schedule.time]);
let site, context, panelUrl, helper;

before(async () => {
  site = await startFixture();
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const base = `chrome-extension://${new URL(worker.url()).host}`;
  panelUrl = `${base}/sidepanel/panel.html`;
  // Extension page with API access but none of the panel's code.
  helper = await context.newPage();
  await helper.goto(`${base}/manifest.json`);
});
after(async () => { await context?.close(); site?.close(); });

const login = (extra = {}) => ({
  version: 1, id: crypto.randomUUID(), name: 'Sched', startUrl: `${site.url}/login`, schedule,
  steps: [
    { type: 'fill', selector: '[name=password]', value: '{{password}}' },
    { type: 'click', selector: 'text=Log in' },
    { type: 'assertText', selector: 'h1', value: 'Welcome', timeoutMs: 4000 },
  ],
  ...extra,
});
const get = (key) => helper.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
const setLocal = (data) => helper.evaluate((d) => chrome.storage.local.set(d), data);

async function eventually(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await sleep(100);
  }
}
async function install(t, saved = { password: SECRET }) {
  await setLocal({ tests: [t], ...(saved && { [`saved:${t.id}`]: saved }) });
  await eventually(async () => (await get('due'))?.[t.id], 'schedule registered');
}
const trigger = (t, lateMs = 0) => helper.evaluate(async ([id, key, late]) => {
  await chrome.storage.local.set({ due: { [id]: { at: Date.now() - late, key } } });
  await chrome.alarms.create(`run:${id}`, { when: Date.now() + 200 });
}, [t.id, KEY, lateMs]);
const entries = (t, n = 1) => eventually(async () => {
  const h = await get(`history:${t.id}`);
  return h?.length >= n && h;
}, 'history entry');
const sitePages = () => context.pages().filter((p) => p.url().startsWith(site.url));

beforeEach(() => helper.evaluate(() => chrome.storage.local.clear()));

test('runs with the panel closed, closes its window, records history', async () => {
  const t = login();
  await install(t);
  await trigger(t);
  const [r] = await entries(t);
  assert.equal(r.status, 'passed', JSON.stringify(r));
  assert.equal(r.trigger, 'scheduled');
  await eventually(() => sitePages().length === 0, 'window closed');
  assert.ok(!JSON.stringify(r).includes(SECRET));
  assert.ok((await get('due'))[t.id].at > Date.now());
  assert.ok(!Object.keys(await helper.evaluate(() => chrome.storage.local.get())).some((k) => k.startsWith('running:')));
  await sleep(1500);
  assert.equal((await get(`history:${t.id}`)).length, 1, 'ran once');
});

test('a failure keeps its screenshot', async () => {
  const t = login();
  await install(t, { password: 'wrong' });
  await trigger(t);
  const [r] = await entries(t);
  assert.equal(r.status, 'failed');
  assert.ok(r.screenshot?.startsWith('data:image/png'), r.screenshotNote);
});

test('a scheduled run records a video when asked', async () => {
  const t = login({ video: 'always' });
  await install(t);
  await trigger(t);
  const [r] = await entries(t);
  assert.equal(r.status, 'passed', JSON.stringify(r));
  assert.ok(r.video?.startsWith('data:video/webm;base64,'), r.videoNote);
});

test('missing variables give an error, a late alarm gives missed', async () => {
  const t = login();
  await install(t, null);
  await trigger(t);
  let h = await entries(t);
  assert.equal(h[0].status, 'error');
  assert.match(h[0].note, /Missing variable values: password/);
  await trigger(t, 11 * 60000);
  h = await entries(t, 2);
  assert.equal(h[0].status, 'missed');
});

test('a worker stopped mid-run leaves an interrupted entry', async () => {
  const t = login({ steps: [{ type: 'waitFor', selector: '#never', timeoutMs: 60000 }] });
  await install(t);
  await trigger(t);
  await eventually(() => sitePages().length === 1, 'run started');
  const cdp = await context.newCDPSession(helper);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await sleep(500);
  await setLocal({ tests: [{ ...t, name: 'wake' }] }); // any event starts the worker again
  const [r] = await entries(t);
  assert.equal(r.status, 'interrupted');
  for (const p of sitePages()) await p.close();
});

test('waits for a manual run; deleting the test removes its data', async () => {
  const slow = login({ steps: [{ type: 'waitFor', selector: '#never', timeoutMs: 3000 }] });
  await install(slow);
  const panel = await context.newPage();
  panel.on('dialog', (d) => d.accept());
  await panel.goto(panelUrl);
  await panel.click('#run');
  await eventually(() => sitePages().length === 1, 'manual run started');
  await trigger(slow);
  const h = await entries(slow, 2);
  assert.deepEqual(h.map((r) => r.trigger), ['scheduled', 'manual']);
  assert.ok(Date.parse(h[0].startedAt) >= Date.parse(h[1].startedAt) + h[1].durationMs);

  await panel.bringToFront();
  await panel.waitForFunction(() => document.querySelectorAll('#history li').length === 2);
  await panel.locator('#history button').last().click();
  await panel.getByRole('heading', { name: 'Sched: failed' }).waitFor();
  await panel.click('#delete');
  await eventually(async () => {
    const all = await helper.evaluate(() => chrome.storage.local.get());
    return all.tests.length === 0 && !JSON.stringify(all).includes(slow.id);
  }, 'all data removed');
  assert.equal((await helper.evaluate(() => chrome.alarms.getAll())).length, 0);
  await panel.close();
});

test('saved values follow the checkbox; schedule is set in the panel', async () => {
  const t = login();
  delete t.schedule;
  await setLocal({ tests: [t] });
  const panel = await context.newPage();
  await panel.goto(panelUrl);
  await panel.fill('[data-variable=password]', SECRET);
  const local = () => helper.evaluate(async () => JSON.stringify(await chrome.storage.local.get()));
  assert.ok(!(await local()).includes(SECRET));
  await panel.check('#save-variables');
  await eventually(async () => (await get(`saved:${t.id}`))?.password === SECRET, 'saved');
  await panel.check('#schedule-enabled');
  await panel.fill('#schedule-time', '13:45');
  await eventually(async () => (await get('due'))?.[t.id]?.key === '[[1,2,3,4,5],"13:45"]', 'scheduled');
  const [download] = await Promise.all([panel.waitForEvent('download'), panel.click('#export')]);
  const { readFile } = await import('node:fs/promises');
  const file = await readFile(await download.path(), 'utf8');
  assert.ok(!file.includes(SECRET) && !file.includes('schedule'));
  await panel.uncheck('#save-variables');
  await eventually(async () => !(await local()).includes(SECRET), 'removed');
  await panel.close();
});
