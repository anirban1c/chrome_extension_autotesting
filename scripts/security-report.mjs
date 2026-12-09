// Turns a Semgrep SARIF file into a Markdown security report.
// Usage: node scripts/security-report.mjs <semgrep.sarif> <report.md>
// Exits 1 when a finding is at or above SEMGREP_FAIL_ON (error | warning | note | none; default error).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const LEVELS = ['error', 'warning', 'note'];
const LABEL = { error: 'High (ERROR)', warning: 'Medium (WARNING)', note: 'Low (INFO)' };

export function findings(sarif) {
  const out = [];
  for (const run of sarif.runs ?? []) {
    for (const r of run.results ?? []) {
      const loc = r.locations?.[0]?.physicalLocation;
      out.push({
        level: LEVELS.includes(r.level) ? r.level : 'warning',
        rule: r.ruleId ?? 'unknown',
        file: loc?.artifactLocation?.uri ?? '?',
        line: loc?.region?.startLine ?? 0,
        message: r.message?.text ?? '',
      });
    }
  }
  return out.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || a.file.localeCompare(b.file) || a.line - b.line);
}

export function counts(list) {
  return Object.fromEntries(LEVELS.map((l) => [l, list.filter((f) => f.level === l).length]));
}

export function failing(list, threshold = 'error') {
  if (threshold === 'none') return false;
  const max = LEVELS.indexOf(threshold);
  if (max < 0) throw new Error(`Unknown SEMGREP_FAIL_ON value: ${threshold}`);
  return list.some((f) => LEVELS.indexOf(f.level) <= max);
}

const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').slice(0, 300);

export function toMarkdown(list, meta = {}) {
  const c = counts(list);
  const lines = [
    '# Security scan report (SAST)',
    '',
    `- Commit: \`${meta.commit ?? 'local'}\``,
    `- Scanner: Semgrep, rules: ${meta.rules ?? 'n/a'}`,
    `- Date: ${meta.date ?? new Date().toISOString()}`,
    `- Fails release at: ${meta.threshold ?? 'error'}`,
    `- Result: **${meta.failed ? 'FAILED' : 'PASSED'}**`,
    '',
    '| Severity | Findings |',
    '|---|---|',
    ...LEVELS.map((l) => `| ${LABEL[l]} | ${c[l]} |`),
    '',
  ];
  if (!list.length) lines.push('No findings.');
  else {
    lines.push('| Severity | Rule | Location | Message |', '|---|---|---|---|');
    for (const f of list) lines.push(`| ${LABEL[f.level]} | ${cell(f.rule)} | \`${cell(f.file)}:${f.line}\` | ${cell(f.message)} |`);
  }
  return lines.join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output = 'security-report.md'] = process.argv.slice(2);
  const threshold = process.env.SEMGREP_FAIL_ON || 'error';
  const list = findings(JSON.parse(readFileSync(input, 'utf8')));
  const failed = failing(list, threshold);
  const md = toMarkdown(list, { commit: process.env.GITHUB_SHA, rules: process.env.SEMGREP_RULES, threshold, failed });
  writeFileSync(output, md);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.log(`${list.length} finding(s): ${JSON.stringify(counts(list))}; ${failed ? 'FAILED' : 'passed'} at threshold ${threshold}`);
  process.exit(failed ? 1 : 0);
}
