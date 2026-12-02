import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { startFixture } from './fixture.js';

const root = path.resolve(import.meta.dirname, '../..');
const SECRET = 'hunter2-secret';
let site, context, panel;

const flow = () => ({
  version: 1, name: 'Full flow', startUrl: `${site.url}/login`,
  steps: [
    { type: 'fill', selector: '[name=user]', value: 'alice' },
    { type: 'fill', selector: '[name=password]', value: '{{password}}' },
    { type: 'click', selector: 'text=Log in' },
    { type: 'assertText', selector: 'h1', value: 'Welcome' },
    { type: 'select', selector: '[name=color]', value: 'b' },
    { type: 'check', selector: '[name=news]', value: 'true' },
    { type: 'click', selector: 'text=Save' },
    { type: 'assertText', selector: 'h1', value: 'Saved b on' },
    { type: 'click', selector: 'text=About us' },
    { type: 'assertUrl', value: '/about' },
    { type: 'click', selector: 'text=Log out' },
    { type: 'assertVisible', selector: '[name=password]' },
  ],
});

before(async () => {
  site = await startFixture();
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  panel = await context.newPage();
  panel.on('pageerror', (e) => console.error('panel error:', e));
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/sidepanel/panel.html`);
});
after(async () => { await context?.close(); site?.close(); });

async function importTest(t) {
  await panel.setInputFiles('#import-file', { name: 't.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(t)) });
  await panel.getByText('Imported 1 test(s)').waitFor();
}
async function run(password = SECRET) {
  await panel.fill('[data-variable=password]', password);
  await panel.evaluate(() => document.getElementById('run').click());
  await panel.waitForFunction(() => !document.getElementById('export-json').disabled, null, { timeout: 40000 });
  const get = async (id) => {
    const [d] = await Promise.all([panel.waitForEvent('download'), panel.evaluate((i) => document.getElementById(i).click(), id)]);
    return readFile(await d.path(), 'utf8');
  };
  const json = await get('export-json');
  const html = await get('export-html');
  assert.ok(!json.includes(SECRET) && !html.includes(SECRET), 'reports must not contain the secret');
  return { report: JSON.parse(json), html };
}

test('full flow passes and keeps the secret out of storage and exports', async () => {
  await importTest(flow());
  const { report } = await run();
  assert.equal(report.status, 'passed', JSON.stringify(report.steps, null, 1));
  assert.equal(report.totals.passed, 13);
  const stored = await panel.evaluate(async () => JSON.stringify(await chrome.storage.local.get()));
  assert.ok(stored.includes('{{password}}') && !stored.includes(SECRET));
});

test('missing variables block the run', async () => {
  await importTest(flow());
  await panel.evaluate(() => document.getElementById('run').click());
  await panel.getByText('Missing variable values: password').waitFor();
});

test('failure takes a screenshot and skips later steps', async () => {
  const t = flow();
  t.steps[2] = { type: 'click', selector: '#nope', timeoutMs: 700 };
  await importTest(t);
  const { report, html } = await run();
  assert.equal(report.status, 'failed');
  assert.equal(report.steps[3].status, 'failed');
  assert.match(report.steps[3].error, /Element not found/);
  assert.ok(report.steps.slice(4).every((s) => s.status === 'skipped'));
  assert.ok(report.screenshot?.startsWith('data:image/png'), report.screenshotNote);
  assert.ok(html.includes('<img'));
});

test('wrong password fails the assertion', async () => {
  const t = flow();
  t.steps[3].timeoutMs = 2000;
  await importTest(t);
  const { report } = await run('wrong');
  assert.equal(report.status, 'failed');
  assert.match(report.steps[4].error, /got "Denied"/);
});

test('unreachable site fails', async () => {
  const t = flow();
  t.steps = [{ type: 'fill', selector: 'input', value: '{{password}}' }];
  t.startUrl = 'http://127.0.0.1:1/';
  await importTest(t);
  const { report } = await run();
  assert.equal(report.status, 'failed');
  assert.equal(report.steps[0].status, 'failed');
});

test('closing the tab fails the run; Stop stops it', async () => {
  const t = flow();
  t.steps = [{ type: 'waitFor', selector: '#never' }, ...t.steps];
  await importTest(t);
  for (const how of ['close', 'stop']) {
    const opened = context.waitForEvent('page');
    const result = run();
    const page = await opened;
    await panel.locator('#report-steps li.running', { hasText: '#never' }).waitFor();
    if (how === 'close') await page.close();
    else await panel.evaluate(() => document.getElementById('stop').click());
    const { report } = await result;
    assert.equal(report.status, how === 'close' ? 'failed' : 'stopped');
    assert.match(report.steps[1].error, how === 'close' ? /tab was closed/ : /Run stopped/);
  }
});

test('record then replay', async () => {
  await panel.click('#new');
  await panel.fill('#start-url', `${site.url}/login`);
  const opened = context.waitForEvent('page');
  await panel.click('#record');
  const page = await opened;
  const ready = async (count) => {
    await page.waitForLoadState();
    await panel.waitForFunction((n) => document.querySelectorAll('#steps li').length === n, count, { timeout: 5000 })
      .catch(async () => assert.fail(`wanted ${count} steps: ${await panel.evaluate(async () => JSON.stringify((await chrome.storage.local.get('tests')).tests.at(-1).steps))}`));
    await page.waitForTimeout(500); // recorder injection
  };
  await ready(0);
  await page.fill('[name=user]', 'alice');
  await page.fill('[name=password]', SECRET);
  await page.click('text=Log in');
  await page.waitForURL('**/profile');
  await ready(3);
  await page.focus('[name=color]');
  await page.keyboard.type('B'); // selectOption() sends untrusted events
  await page.click('label'); // forwards to the checkbox
  await page.click('text=Save');
  await page.waitForSelector('text=Saved b on');
  await ready(6);
  await page.click('text=About us');
  await page.waitForURL('**/about');
  await ready(7);
  await page.click('text=Log out');
  await page.waitForURL('**/login');
  await ready(8);
  await panel.bringToFront();
  await panel.click('#record');

  const steps = await panel.evaluate(async () => (await chrome.storage.local.get('tests')).tests.at(-1).steps);
  assert.deepEqual(steps.map((s) => s.type), ['fill', 'fill', 'click', 'select', 'check', 'click', 'click', 'click']);
  assert.equal(steps[1].value, '{{password}}');
  const { report } = await run();
  assert.equal(report.status, 'passed', JSON.stringify(report.steps, null, 1));
});
