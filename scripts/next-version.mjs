// Works out the next release version from Conventional Commits since the last v* tag.
// Usage: node scripts/next-version.mjs [changelog-file]
// Writes version/release/previous to $GITHUB_OUTPUT when set, and prints them otherwise.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const RANK = { none: 0, patch: 1, minor: 2, major: 3 };
const HEADER = /^(\w+)(?:\([^)]*\))?(!)?:\s*(.+)$/;

export function parseCommit({ subject, body = '' }) {
  const m = HEADER.exec(subject.trim());
  if (!m) return { type: null, breaking: /^BREAKING[ -]CHANGE:/m.test(body), description: subject.trim() };
  return { type: m[1].toLowerCase(), breaking: Boolean(m[2]) || /^BREAKING[ -]CHANGE:/m.test(body), description: m[3] };
}

export function bumpType(commits) {
  let bump = 'none';
  for (const c of commits) {
    const { type, breaking } = parseCommit(c);
    const b = breaking ? 'major' : type === 'feat' ? 'minor' : type === 'fix' || type === 'perf' ? 'patch' : 'none';
    if (RANK[b] > RANK[bump]) bump = b;
  }
  return bump;
}

export function nextVersion(current, bump) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!m) throw new Error(`Not a semver version: ${current}`);
  let [major, minor, patch] = m.slice(1).map(Number);
  if (bump === 'major') [major, minor, patch] = [major + 1, 0, 0];
  else if (bump === 'minor') [minor, patch] = [minor + 1, 0];
  else if (bump === 'patch') patch += 1;
  return `${major}.${minor}.${patch}`;
}

export function changelog(commits, version) {
  const groups = { 'Breaking changes': [], Features: [], Fixes: [] };
  for (const c of commits) {
    const p = parseCommit(c);
    const line = `- ${p.description} (${c.hash ? c.hash.slice(0, 7) : ''})`.replace(' ()', '');
    if (p.breaking) groups['Breaking changes'].push(line);
    else if (p.type === 'feat') groups.Features.push(line);
    else if (p.type === 'fix' || p.type === 'perf') groups.Fixes.push(line);
  }
  const parts = [`## v${version}`];
  for (const [title, lines] of Object.entries(groups)) if (lines.length) parts.push(`\n### ${title}\n${lines.join('\n')}`);
  return parts.join('\n') + '\n';
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function lastTag() {
  try { return execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
}

function readCommits(range) {
  const raw = git('log', '--format=%H%x1f%s%x1f%b%x1e', ...(range ? [range] : []));
  return raw.split('\x1e').map((r) => r.trim()).filter(Boolean).map((r) => {
    const [hash, subject, body] = r.split('\x1f');
    return { hash, subject, body };
  }).filter((c) => !/^chore\(release\)/.test(c.subject));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tag = lastTag();
  const previous = tag ? tag.slice(1) : JSON.parse(readFileSync('manifest.json', 'utf8')).version;
  const commits = readCommits(tag ? `${tag}..HEAD` : null);
  const bump = bumpType(commits);
  const version = nextVersion(previous, bump);
  const release = bump !== 'none';
  if (process.argv[2] && release) writeFileSync(process.argv[2], changelog(commits, version));
  const out = `previous=${previous}\nversion=${version}\nbump=${bump}\nrelease=${release}\n`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, out);
  process.stdout.write(out);
}
