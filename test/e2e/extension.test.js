import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { SPLUNK_TOKEN, startFixture } from './fixture.js';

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
  if (password !== null) await panel.fill('[data-variable=password]', password);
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

test('video: always keeps a small WebM, on-failure drops it for a pass', async () => {
  await importTest({ ...flow(), video: 'always' });
  const { report, html } = await run();
  assert.equal(report.status, 'passed');
  assert.ok(report.video?.startsWith('data:video/webm;base64,'), report.videoNote);
  const bytes = Buffer.from(report.video.split(',')[1], 'base64').length;
  assert.ok(bytes > 1000 && bytes < 2e6, `video is ${bytes} bytes`);
  assert.ok(html.includes('<video'));
  assert.ok(!await panel.locator('#export-video').isHidden());

  await importTest({ ...flow(), video: 'failure' });
  const second = await run();
  assert.equal(second.report.status, 'passed');
  assert.equal(second.report.video, undefined);
  assert.ok(await panel.locator('#export-video').isHidden());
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
  assert.equal(report.video, undefined); // imported without a video setting: off
});

test('wrong password fails the assertion', async () => {
  const t = flow();
  t.steps[3].timeoutMs = 2000;
  await importTest(t);
  const { report } = await run('wrong');
  assert.equal(report.status, 'failed');
  assert.match(report.steps[4].error, /Text not found on the page: "Welcome"/);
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
  assert.deepEqual(steps.map((s) => s.type), [
    'enter_value', 'enter_value', 'click_element', 'select_option', 'click_element', 'click_element', 'click_element', 'click_element',
  ]);
  assert.equal(steps[1].value, '{{password}}');
  assert.deepEqual(steps[0].selectors[0], { type: 'name', value: 'user' });
  assert.equal(steps[2].waitForNav, true, 'a click that loads a page waits for navigation');
  assert.equal(steps[2].name, 'Click "Log in"');
  assert.deepEqual([steps[3].optionSelectorType, steps[3].optionSelector], ['text', 'Blue']);
  assert.ok(steps.every((s) => s.selectors.every((x) => !x.fragile && !/nth-of-type|^html/.test(x.value))), JSON.stringify(steps));
  const { report } = await run();
  assert.equal(report.status, 'passed', JSON.stringify(report.steps, null, 1));
});

test('recorded selectors follow the Lantern preference order', async () => {
  await panel.click('#new');
  await panel.fill('#start-url', `${site.url}/widgets`);
  const opened = context.waitForEvent('page');
  await panel.click('#record');
  const page = await opened;
  await page.waitForLoadState();
  await page.waitForTimeout(500);
  await page.fill('#checkInDate-3489', '2026-12-24');
  await page.press('#checkInDate-3489', 'Tab');
  await page.click('[aria-label="Sign in"]');
  await page.click('a.login-anchor'); // inside an open shadow root
  await page.waitForURL('**/about');
  await panel.waitForFunction(() => document.querySelectorAll('#steps li').length === 3, null, { timeout: 5000 });
  await page.waitForTimeout(300);
  await panel.bringToFront();
  await panel.click('#record');

  const steps = await panel.evaluate(async () => (await chrome.storage.local.get('tests')).tests.at(-1).steps);
  const [date, signIn, shadow] = steps;
  assert.deepEqual(date.selectors[0], { type: 'css', value: 'input[placeholder="Check-in"]' });
  assert.ok(date.selectors.some((s) => s.type === 'xpath' && s.value === "//input[starts-with(@id,'checkInDate')]"), JSON.stringify(date.selectors));
  assert.ok(!date.selectors.some((s) => s.type === 'id'), 'dynamic ids are not used as-is');
  assert.deepEqual(signIn.selectors[0], { type: 'css', value: 'button[aria-label="Sign in"]' });
  assert.ok(!JSON.stringify(signIn.selectors).includes('css-1x2y3z'), 'generated class names are not used');
  assert.equal(shadow.selectors[0].type, 'jspath');
  assert.match(shadow.selectors[0].value, /^document\.querySelector\("app-login"\)\.shadowRoot\.querySelector\("a"\)$/);
  assert.equal(shadow.waitForNav, true);
  const { report } = await run(null);
  assert.equal(report.status, 'passed', JSON.stringify(report.steps, null, 1));
});

test('fallback selectors, JavaScript steps, stored variables and alerts', async () => {
  const css = (value) => ({ type: 'css', value });
  await importTest({
    version: 2, name: 'Widgets', startUrl: `${site.url}/widgets`,
    steps: [
      { type: 'click_element', selectors: [css('#gone'), css('button[data-click="close"]')] },
      { type: 'run_javascript', value: `if(document.querySelector('[id^="close-button"]')){document.querySelector('[id^="close-button"]').click();}` },
      { type: 'assert_element_not_present', selectors: [{ type: 'id', value: 'popup' }] },
      { type: 'store_variable_from_element', selectors: [{ type: 'id', value: 'price' }], variableName: 'price' },
      { type: 'enter_value', selectors: [{ type: 'xpath', value: "//input[starts-with(@id,'checkInDate')]" }], value: 'Total {{custom.price}}' },
      { type: 'store_variable_from_javascript', value: 'document.querySelector("input").value', variableName: 'typed' },
      { type: 'assert_text_present', value: 'Widgets' },
      { type: 'assert_text_not_present', value: 'Server error' },
      { type: 'run_javascript', value: `if ("{{custom.typed}}" !== "Total 42 EUR") throw new Error("got {{custom.typed}}");` },
      { type: 'click_element', selectors: [{ type: 'link', value: 'Nope' }, { type: 'xpath', value: "//button[normalize-space()='Ask']" }] },
      { type: 'accept_alert' },
      { type: 'assert_text_present', value: 'confirmed' },
      { type: 'wait', duration: 50 },
      { type: 'select_option', selectors: [css('select')], optionSelectorType: 'index', optionSelector: '0', timeoutMs: 500 },
    ],
  });
  const { report } = await run(null);
  assert.equal(report.status, 'failed', 'the last step has no select to find');
  assert.equal(report.totals.passed, 14, JSON.stringify(report.steps, null, 1));
  assert.match(report.steps[1].note, /fallback selector 2: css=button\[data-click="close"\]/);
  assert.match(report.steps[10].note, /fallback selector 2: xpath/);
  assert.match(report.steps[14].error, /Element not found: css=select/);
});

test('publishes to Splunk; the token stays out of storage, exports and tests', async () => {
  const calls = site.splunkCalls;
  calls.length = 0;
  await panel.click('#splunk-toggle');
  await panel.selectOption('#splunk-realm', 'custom');
  await panel.fill('#splunk-base', `${site.url}/splunk/v2/synthetics`);
  await panel.fill('#splunk-token', 'wrong');
  await panel.click('#splunk-save');
  await panel.getByText(/Not saved: Splunk rejected the token/).waitFor();
  await panel.fill('#splunk-token', SPLUNK_TOKEN);
  await panel.click('#splunk-save');
  await panel.getByText('Connected: 2 location(s) available.').waitFor();

  await importTest(flow());
  await panel.click('#publish-load');
  await panel.locator('#publish-locations input[value="aws-eu-west-1"]').check();
  await panel.selectOption('#publish-device', '2');
  await panel.click('#publish-preview');
  assert.match(await panel.textContent('#publish-warnings'), /env\.password/);
  await panel.click('#publish');
  await panel.getByText(/Published as Splunk test 101/).waitFor();

  const posts = calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.route}`);
  assert.deepEqual(posts, ['POST /v2/tests/browser/validate', 'POST /v2/tests/browser']);
  assert.ok(calls.every((c, i) => i === 0 || c.token === SPLUNK_TOKEN));
  const { test: body } = calls.at(-1).body;
  assert.deepEqual(body.locationIds, ['aws-us-east-1', 'aws-eu-west-1']);
  assert.equal(body.deviceId, 2);
  const steps = body.transactions[0].steps;
  assert.equal(steps[0].type, 'go_to_url');
  assert.equal(steps[2].value, '{{env.password}}');
  assert.ok(steps.slice(1).every((s) => !s.selectors || s.selectors.length >= 1));
  assert.ok(!JSON.stringify(body).includes(SECRET));

  await panel.click('#publish');
  await panel.waitForFunction(() => /Updated Splunk test 101/.test(document.getElementById('message').textContent));
  assert.equal(`${calls.at(-1).method} ${calls.at(-1).route}`, 'PUT /v2/tests/browser/101');

  const local = await panel.evaluate(async () => JSON.stringify(await chrome.storage.local.get()));
  assert.ok(!local.includes(SPLUNK_TOKEN), 'not remembered unless asked');
  assert.ok(local.includes('"testId":101'));
  const [d] = await Promise.all([panel.waitForEvent('download'), panel.click('#export')]);
  const exported = await readFile(await d.path(), 'utf8');
  assert.ok(!exported.includes(SPLUNK_TOKEN) && !exported.includes('testId'));

  await panel.check('#splunk-remember');
  await panel.click('#splunk-save');
  await panel.getByText('Connected: 2 location(s) available.').waitFor();
  assert.ok((await panel.evaluate(async () => JSON.stringify(await chrome.storage.local.get('splunk:config')))).includes(SPLUNK_TOKEN));
  await panel.click('#splunk-forget');
  const all = await panel.evaluate(async () => JSON.stringify([await chrome.storage.local.get(), await chrome.storage.session.get()]));
  assert.ok(!all.includes(SPLUNK_TOKEN));
});
