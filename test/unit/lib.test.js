import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exportTest, httpUrl, importTests, migrateTest, newTest, substitute, toEnvRefs, validateTest, variablesIn, videoMode,
} from '../../lib/schema.js';
import { apiBase, publish, request, toSplunkTest } from '../../lib/splunk.js';
import { redactor, toHtml, totals } from '../../lib/report.js';

const valid = () => ({ ...newTest('T'), startUrl: 'https://x.test/', steps: [{ type: 'enter_value', selectors: [{ type: 'id', value: 'p' }], value: '{{password}}' }] });

import { HISTORY_LIMIT, addEntry } from '../../lib/store.js';
import { isLate, nextRun, reconcile, scheduleKey, validSchedule } from '../../lib/schedule.js';

const at = (text) => new Date(text).getTime();
process.env.TZ = 'America/New_York';

test('nextRun', () => {
  const daily = { days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' };
  assert.equal(nextRun(daily, at('2026-12-02T08:00')), at('2026-12-02T09:00'));
  assert.equal(nextRun(daily, at('2026-12-02T09:00')), at('2026-12-03T09:00'));
  // 2026-12-02 is a Wednesday
  assert.equal(nextRun({ days: [3], time: '09:00' }, at('2026-12-02T10:00')), at('2026-12-09T09:00'));
  assert.equal(nextRun({ days: [5], time: '09:00' }, at('2026-12-02T10:00')), at('2026-12-04T09:00'));
  // Clocks change on 2026-03-08 and 2026-11-01: still 09:00 local, 23 h and 25 h apart.
  assert.equal(nextRun(daily, at('2026-03-07T09:00')) - at('2026-03-07T09:00'), 23 * 3600e3);
  assert.equal(nextRun(daily, at('2026-10-31T09:00')) - at('2026-10-31T09:00'), 25 * 3600e3);
  // 02:30 does not exist that day
  assert.equal(nextRun({ days: [0], time: '02:30' }, at('2026-03-08T00:00')), at('2026-03-08T03:30'));
});

test('schedule validation and lateness', () => {
  assert.ok(validSchedule({ days: [1], time: '23:59' }));
  for (const bad of [null, { days: [], time: '09:00' }, { days: [7], time: '09:00' }, { days: [1], time: '24:00' }, { days: [1], time: '' }]) {
    assert.ok(!validSchedule(bad));
  }
  assert.ok(!isLate(0, 600000) && isLate(0, 600001));
});

test('reconcile fires a due test once and skips disabled ones', () => {
  const schedule = { enabled: true, days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' };
  const tests = [{ id: 'a', schedule }, { id: 'b', schedule: { ...schedule, enabled: false } }, { id: 'c' }];
  const t = at('2026-12-02T09:00');
  const due = { a: { at: t, key: scheduleKey(schedule) }, b: { at: t, key: scheduleKey(schedule) } };
  for (const now of [t - 300, t, t + 3 * 86400e3 + 1]) { // early, exact, several days missed
    const r = reconcile(tests, due, now);
    assert.deepEqual(r.fire.map((f) => f.id), ['a']);
    assert.deepEqual(Object.keys(r.due), ['a']);
    assert.ok(r.due.a.at > Math.max(now, t));
    assert.equal(reconcile(tests, r.due, now).fire.length, 0);
  }
  const moved = reconcile([{ id: 'a', schedule: { ...schedule, time: '10:00' } }], due, t + 1);
  assert.equal(moved.fire.length, 0);
});

test('export and import drop the schedule', () => {
  const t = { ...valid(), schedule: { enabled: true, days: [1], time: '09:00' } };
  assert.ok(!exportTest(t).includes('schedule'));
  assert.equal(importTests(JSON.stringify(t))[0].schedule, undefined);
});

test('history is capped, newest first', () => {
  let h = [];
  for (let i = 0; i < 25; i += 1) h = addEntry(h, i);
  assert.equal(h.length, HISTORY_LIMIT);
  assert.equal(h[0], 24);
});

test('validation', () => {
  assert.deepEqual(validateTest(valid()), []);
  const errorsFor = (change) => validateTest({ ...valid(), ...change }).length;
  assert.ok(errorsFor({ startUrl: 'javascript:alert(1)' }));
  assert.ok(errorsFor({ steps: [] }));
  assert.ok(errorsFor({ steps: [{ type: 'toString' }] }));
  assert.ok(errorsFor({ steps: [null] }));
  const sel = [{ type: 'css', value: 'a' }];
  assert.ok(errorsFor({ steps: [{ type: 'click_element', selectors: [{ type: 'css', value: ' ' }] }] }));
  assert.ok(errorsFor({ steps: [{ type: 'click_element', selectors: [] }] }));
  assert.ok(errorsFor({ steps: [{ type: 'click_element', selectors: [{ type: 'text', value: 'a' }] }] }));
  assert.ok(errorsFor({ steps: [{ type: 'click_element', selectors: Array(11).fill(sel[0]) }] }));
  assert.ok(errorsFor({ steps: [{ type: 'click_element', selectors: sel, timeoutMs: -1 }] }));
  assert.ok(errorsFor({ steps: [{ type: 'select_option', selectors: sel, optionSelectorType: 'index', optionSelector: 'x' }] }));
  assert.ok(errorsFor({ steps: [{ type: 'store_variable_from_element', selectors: sel, variableName: '1x' }] }));
  assert.ok(errorsFor({ steps: [{ type: 'wait', duration: -5 }] }));
  assert.ok(errorsFor({ steps: [{ type: 'go_to_url', url: '' }] }));
  assert.ok(errorsFor({ version: 1 }));
  assert.ok(validateTest(null).length);
});

test('import strips unknown fields and assigns a new id', () => {
  const source = { ...valid(), extra: 1 };
  const [t] = importTests(JSON.stringify(source));
  assert.notEqual(t.id, source.id);
  assert.equal(t.extra, undefined);
  assert.throws(() => importTests('{}'));
});

test('variables', () => {
  assert.deepEqual(variablesIn(valid()), ['password']);
  assert.equal(substitute('a{{ p }}b', { p: '$&' }), 'a$&b');
  assert.equal(substitute('{{env.p}}-{{custom.c}}', { p: '1' }, { c: '2' }), '1-2');
  assert.throws(() => substitute('{{toString}}', {}));
  assert.throws(() => substitute('{{custom.c}}', {}, {}), /not been stored/);
  assert.equal(toEnvRefs('{{a}} {{ env.b }} {{custom.c}}'), '{{env.a}} {{env.b}} {{custom.c}}');
  const t = valid();
  t.steps.push({ type: 'click_element', selectors: [{ type: 'xpath', value: "//a[@id='{{env.user}}']" }] });
  t.steps.push({ type: 'assert_text_present', value: '{{custom.x}}' });
  assert.deepEqual(variablesIn(t), ['password', 'user']);
});

test('httpUrl', () => {
  assert.equal(httpUrl('/b', 'https://x.test/a'), 'https://x.test/b');
  assert.throws(() => httpUrl('javascript:1', 'https://x.test'));
});

test('redaction covers encoded and overlapping values', () => {
  const r = redactor({ a: 'p&s .+', b: 'p&s' });
  assert.equal(r('x p&s .+ y p&s'), 'x {{a}} y {{b}}');
  assert.equal(r(`?q=${encodeURIComponent('p&s .+')}`), '?q={{a}}');
});

test('html report escapes content and rejects odd screenshots', () => {
  const steps = [{ description: '<img src=x onerror=1>', status: 'failed', durationMs: 1, error: '"<b>' }];
  const html = toHtml({ testName: '<script>', status: 'failed', steps, totals: totals(steps), screenshot: 'data:image/png;base64,"><script>' });
  assert.ok(!/<script|<img|<b>/.test(html));
});

const v1 = () => ({
  version: 1, id: 'old', name: 'Old', startUrl: 'https://x.test/login',
  steps: [
    { type: 'fill', selector: '[name=user]', value: 'alice' },
    { type: 'click', selector: 'text=Log in', timeoutMs: 5000 },
    { type: 'select', selector: '#c', value: 'b' },
    { type: 'check', selector: '#n', value: 'true' },
    { type: 'submit', selector: 'form' },
    { type: 'navigate', value: '/about' },
    { type: 'waitFor', selector: 'h1' },
    { type: 'assertVisible', selector: 'h1' },
    { type: 'assertText', selector: 'h1', value: 'Welcome' },
    { type: 'assertUrl', value: '/about' },
  ],
});

test('v1 tests migrate to Splunk step types', () => {
  const t = migrateTest(v1());
  assert.deepEqual(validateTest(t), []);
  assert.deepEqual(t.steps.map((s) => s.type), [
    'enter_value', 'click_element', 'select_option', 'click_element', 'run_javascript', 'go_to_url',
    'assert_element_present', 'assert_element_visible', 'assert_text_present', 'run_javascript',
  ]);
  assert.deepEqual(t.steps[0].selectors, [{ type: 'css', value: '[name=user]' }]);
  assert.equal(t.steps[1].selectors[0].type, 'xpath');
  assert.match(t.steps[1].selectors[0].value, /normalize-space\(\)='Log in'/);
  assert.deepEqual(t.steps[1].selectors[1], { type: 'link', value: 'Log in' });
  assert.equal(t.steps[1].timeoutMs, 5000);
  assert.deepEqual([t.steps[2].optionSelectorType, t.steps[2].optionSelector], ['value', 'b']);
  assert.equal(migrateTest(t), t, 'v2 is unchanged');
  assert.equal(importTests(JSON.stringify(v1()))[0].version, 2);
});

test('export keeps Splunk settings but not the Splunk test id', () => {
  const t = { ...valid(), splunk: { testId: 42, locationIds: ['aws-us-east-1'], frequency: 5 } };
  const out = JSON.parse(exportTest(t));
  assert.deepEqual(out.splunk, { locationIds: ['aws-us-east-1'], frequency: 5 });
  assert.equal(importTests(exportTest(t))[0].splunk.testId, undefined);
});

const sample = () => ({
  ...newTest('Login'), startUrl: 'https://shop.example.com/login',
  steps: [
    { type: 'enter_value', name: 'Enter user', selectors: [{ type: 'id', value: 'user' }], value: '{{username}}' },
    { type: 'enter_value', selectors: [{ type: 'name', value: 'password' }], value: '{{password}}' },
    { type: 'click_element', selectors: [{ type: 'css', value: 'button[aria-label="Sign in"]' }, { type: 'xpath', value: "//button[normalize-space()='Sign in']" }], waitForNav: true },
    { type: 'store_variable_from_element', selectors: [{ type: 'css', value: 'h1' }], variableName: 'greeting' },
    { type: 'assert_text_present', value: '{{custom.greeting}}', timeoutMs: 5000 },
    { type: 'select_option', selectors: [{ type: 'css', value: 'div > select', fragile: true }], optionSelectorType: 'text', optionSelector: 'Blue' },
    { type: 'wait', duration: 500 },
  ],
});

test('toSplunkTest builds a V2 body with env refs and selector arrays', () => {
  const { body, warnings } = toSplunkTest(sample(), { locationIds: ['aws-eu-west-1'], frequency: 5, deviceId: 2, active: false });
  const t = body.test;
  assert.equal(t.name, 'Login');
  assert.deepEqual([t.frequency, t.deviceId, t.active, t.schedulingStrategy], [5, 2, false, 'round_robin']);
  assert.deepEqual(t.locationIds, ['aws-eu-west-1']);
  assert.equal(t.advancedSettings.verifyCertificates, true);
  const steps = t.transactions[0].steps;
  assert.deepEqual(steps[0], { name: 'Go to start URL', type: 'go_to_url', url: 'https://shop.example.com/login', waitForNav: true });
  assert.deepEqual(steps[1], { name: 'Enter user', type: 'enter_value', waitForNav: false, selectors: [{ type: 'id', value: 'user' }], value: '{{env.username}}' });
  assert.equal(steps[2].value, '{{env.password}}');
  assert.equal(steps[3].waitForNav, true);
  assert.equal(steps[3].selectors.length, 2);
  assert.ok(steps.every((s) => !('selector' in s) && !('selectorType' in s)), 'legacy fields are not accepted by V2');
  assert.equal(steps[4].variableName, 'greeting');
  assert.deepEqual([steps[5].value, steps[5].maxWaitTime], ['{{custom.greeting}}', 5000]);
  assert.deepEqual([steps[6].optionSelectorType, steps[6].optionSelector], ['text', 'Blue']);
  assert.ok(!('fragile' in steps[6].selectors[0]));
  assert.equal(steps[7].duration, 500);
  assert.ok(warnings.some((w) => /env\.username, env\.password/.test(w)));
  assert.ok(warnings.some((w) => /Step 6: .*fragile/.test(w)));
  assert.ok(!warnings.some((w) => /custom\.greeting/.test(w)));
});

test('toSplunkTest warns about private URLs and unstored custom variables', () => {
  const t = sample();
  t.startUrl = 'http://127.0.0.1:8080/';
  t.steps = [{ type: 'assert_text_present', value: '{{custom.later}}' }];
  const { warnings } = toSplunkTest(t);
  assert.ok(warnings.some((w) => /private/.test(w)));
  assert.ok(warnings.some((w) => /custom\.later/.test(w)));
});

test('apiBase', () => {
  assert.equal(apiBase({ realm: 'us1' }), 'https://api.us1.signalfx.com/v2/synthetics');
  assert.throws(() => apiBase({ realm: 'evil.com/x' }));
  assert.throws(() => apiBase({ baseUrl: 'http://example.com' }));
  assert.equal(apiBase({ baseUrl: 'http://127.0.0.1:9/v2/synthetics/' }), 'http://127.0.0.1:9/v2/synthetics');
});

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, ...init, body: init.body && JSON.parse(init.body) });
    const [status, data] = responses.shift();
    return { ok: status < 300, status, text: async () => (data === undefined ? '' : JSON.stringify(data)) };
  };
  return { fn, calls };
}
const cfg = { realm: 'us1', token: 'tok-SECRET' };

test('request sends the token header and explains errors without leaking it', async () => {
  const { fn, calls } = fakeFetch([[200, { locations: [] }], [422, { message: 'Invalid', details: [{ field: 'steps[0].selectors', message: 'required' }] }], [401, {}]]);
  await request(cfg, 'GET', '/locations', undefined, fn);
  assert.equal(calls[0].url, 'https://api.us1.signalfx.com/v2/synthetics/locations');
  assert.equal(calls[0].headers['X-SF-TOKEN'], 'tok-SECRET');
  await assert.rejects(request(cfg, 'POST', '/v2/tests/browser', {}, fn), /422.*Invalid; steps\[0\]\.selectors: required/);
  await assert.rejects(request(cfg, 'GET', '/devices', undefined, fn), (e) => /token/.test(e.message) && !e.message.includes('tok-SECRET'));
  await assert.rejects(request({ realm: 'us1' }, 'GET', '/x', undefined, fn), /access token/);
});

test('publish validates, then creates or updates', async () => {
  let f = fakeFetch([[200, {}], [201, { test: { id: 77 } }]]);
  assert.deepEqual(await publish(cfg, sample(), {}, f.fn), { id: 77, created: true });
  assert.deepEqual(f.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`), [
    'POST /v2/synthetics/v2/tests/browser/validate', 'POST /v2/synthetics/v2/tests/browser',
  ]);
  assert.ok(!JSON.stringify(f.calls[1].body).includes('tok-SECRET'));

  f = fakeFetch([[404, {}], [200, { test: { id: 77 } }]]);
  assert.deepEqual(await publish(cfg, sample(), { testId: 77 }, f.fn), { id: 77, created: false });
  assert.equal(f.calls[1].method, 'PUT');
  assert.match(f.calls[1].url, /\/v2\/tests\/browser\/77$/);

  f = fakeFetch([[200, {}], [404, {}], [201, { id: 78 }]]); // deleted in Splunk
  assert.deepEqual(await publish(cfg, sample(), { testId: 77 }, f.fn), { id: 78, created: true });

  f = fakeFetch([[422, { message: 'bad step' }]]);
  await assert.rejects(publish(cfg, sample(), {}, f.fn), /bad step/);
  assert.equal(f.calls.length, 1);
});

test('video setting: new tests keep failures, old tests record none, bad values are rejected', () => {
  assert.equal(newTest().video, 'failure');
  assert.equal(videoMode({}), 'off');
  assert.equal(videoMode({ video: 'always' }), 'always');
  assert.deepEqual(validateTest({ ...valid(), video: 'always' }), []);
  assert.match(validateTest({ ...valid(), video: 'sometimes' }).join(), /Video must be/);
  const [imported] = importTests(exportTest({ ...valid(), video: 'always' }));
  assert.equal(imported.video, 'always');
  const { video, ...old } = valid();
  assert.equal(importTests(JSON.stringify(old))[0].video, 'off');
});

test('html report embeds a WebM video and rejects odd ones', () => {
  const steps = [{ description: 'Open', status: 'passed', durationMs: 1, error: '' }];
  const base = { testName: 'T', status: 'passed', steps, totals: totals(steps) };
  const good = 'data:video/webm;base64,GkXfo0AgQoaBAQ==';
  assert.ok(toHtml({ ...base, video: good }).includes(`<video controls muted playsinline src="${good}">`));
  const bad = toHtml({ ...base, video: 'data:video/webm;base64,"><script>', videoNote: '<b>no</b>' });
  assert.ok(!bad.includes('<video') && !bad.includes('<script>'));
  assert.ok(bad.includes('&lt;b&gt;no&lt;/b&gt;'));
});
