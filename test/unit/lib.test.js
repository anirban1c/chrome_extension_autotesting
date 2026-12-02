import test from 'node:test';
import assert from 'node:assert/strict';
import { exportTest, httpUrl, importTests, newTest, substitute, validateTest, variablesIn } from '../../lib/schema.js';
import { redactor, toHtml, totals } from '../../lib/report.js';

const valid = () => ({ ...newTest('T'), startUrl: 'https://x.test/', steps: [{ type: 'fill', selector: '#p', value: '{{password}}' }] });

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
  assert.ok(errorsFor({ steps: [{ type: 'click', selector: ' ' }] }));
  assert.ok(errorsFor({ steps: [{ type: 'check', selector: 'a', value: 'yes' }] }));
  assert.ok(errorsFor({ steps: [{ type: 'click', selector: 'a', timeoutMs: -1 }] }));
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
  assert.throws(() => substitute('{{toString}}', {}));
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
