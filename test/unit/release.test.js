import test from 'node:test';
import assert from 'node:assert/strict';
import { bumpType, changelog, nextVersion, parseCommit } from '../../scripts/next-version.mjs';
import { counts, failing, findings, toMarkdown } from '../../scripts/security-report.mjs';
import { stamp } from '../../scripts/package.mjs';

const c = (subject, body = '') => ({ hash: 'abcdef0123', subject, body });

test('parseCommit', () => {
  assert.deepEqual(parseCommit(c('feat(runner): add retries')), { type: 'feat', breaking: false, description: 'add retries' });
  assert.equal(parseCommit(c('fix!: drop v1 format')).breaking, true);
  assert.equal(parseCommit(c('refactor: x', 'BREAKING CHANGE: removed y')).breaking, true);
  assert.equal(parseCommit(c('Add something')).type, null);
});

test('bumpType picks the highest bump', () => {
  assert.equal(bumpType([]), 'none');
  assert.equal(bumpType([c('docs: readme'), c('chore: deps'), c('Add thing')]), 'none');
  assert.equal(bumpType([c('fix: a'), c('perf: b')]), 'patch');
  assert.equal(bumpType([c('fix: a'), c('feat: b')]), 'minor');
  assert.equal(bumpType([c('feat: b'), c('feat!: c')]), 'major');
  assert.equal(bumpType([c('chore: x', 'BREAKING-CHANGE: y')]), 'major');
});

test('nextVersion', () => {
  assert.equal(nextVersion('0.2.0', 'patch'), '0.2.1');
  assert.equal(nextVersion('0.2.3', 'minor'), '0.3.0');
  assert.equal(nextVersion('0.2.3', 'major'), '1.0.0');
  assert.equal(nextVersion('0.2.3', 'none'), '0.2.3');
  assert.throws(() => nextVersion('1.2', 'patch'));
});

test('changelog groups commits', () => {
  const md = changelog([c('feat: add a'), c('fix: fix b'), c('feat!: break c'), c('docs: d')], '1.0.0');
  assert.match(md, /^## v1\.0\.0/);
  assert.match(md, /### Breaking changes\n- break c \(abcdef0\)/);
  assert.match(md, /### Features\n- add a/);
  assert.match(md, /### Fixes\n- fix b/);
  assert.doesNotMatch(md, /docs|- d /);
});

const sarif = {
  runs: [{
    results: [
      { ruleId: 'js.xss', level: 'warning', message: { text: 'innerHTML | with\nuser data' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'lib/report.js' }, region: { startLine: 12 } } }] },
      { ruleId: 'js.eval', level: 'error', message: { text: 'eval' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'background.js' }, region: { startLine: 3 } } }] },
      { ruleId: 'js.info', level: 'note', message: { text: 'fyi' } },
    ],
  }],
};

test('security report: findings, counts, threshold', () => {
  const list = findings(sarif);
  assert.equal(list[0].rule, 'js.eval');
  assert.deepEqual(counts(list), { error: 1, warning: 1, note: 1 });
  assert.equal(failing(list, 'error'), true);
  assert.equal(failing(list.filter((f) => f.level !== 'error'), 'error'), false);
  assert.equal(failing(list.filter((f) => f.level === 'note'), 'warning'), false);
  assert.equal(failing(list, 'none'), false);
  assert.throws(() => failing(list, 'bogus'));
  assert.deepEqual(findings({ runs: [{ results: [] }] }), []);
});

test('security report markdown escapes table cells', () => {
  const md = toMarkdown(findings(sarif), { commit: 'abc', rules: 'p/javascript', failed: true });
  assert.match(md, /Result: \*\*FAILED\*\*/);
  assert.match(md, /\| High \(ERROR\) \| 1 \|/);
  assert.match(md, /innerHTML \\\| with user data/);
  assert.match(toMarkdown([], {}), /No findings\./);
});

test('stamp sets version in manifest and lockfile shapes', () => {
  assert.equal(stamp({ name: 'x', version: '0.2.0' }, '0.3.0').version, '0.3.0');
  const lock = stamp({ version: '0.2.0', packages: { '': { version: '0.2.0' }, 'node_modules/a': { version: '9.9.9' } } }, '0.3.0');
  assert.equal(lock.packages[''].version, '0.3.0');
  assert.equal(lock.packages['node_modules/a'].version, '9.9.9');
});
