// Report generation. Only templates and redacted text ever reach a report.

export function redactor(variables) {
  const pairs = [];
  for (const [name, value] of Object.entries(variables)) {
    if (!value) continue;
    const encoded = encodeURIComponent(value);
    for (const form of new Set([value, encoded, encoded.replaceAll('%20', '+'), encodeURI(value)])) {
      pairs.push([form, name]);
    }
  }
  if (!pairs.length) return (text) => String(text);
  pairs.sort((a, b) => b[0].length - a[0].length);
  const names = new Map(pairs);
  const pattern = new RegExp(pairs.map(([v]) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  return (text) => String(text).replace(pattern, (v) => `{{${names.get(v)}}}`);
}

export function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function totals(steps) {
  const count = (status) => steps.filter((s) => s.status === status).length;
  return { total: steps.length, passed: count('passed'), failed: count('failed'), skipped: count('skipped') };
}

/** Report for a run that has no step results. */
export function emptyReport(test, status, note, at) {
  return {
    testName: test.name, startUrl: test.startUrl, startedAt: new Date(at).toISOString(), browser: '',
    status, note, steps: [], totals: totals([]), durationMs: 0, trigger: 'scheduled',
  };
}

export const VIDEO_DATA_URL = /^data:video\/webm;base64,[A-Za-z0-9+/=]+$/;

export function toJson(report) {
  return JSON.stringify(report, null, 2);
}

export function toHtml(report) {
  const e = escapeHtml;
  const t = report.totals;
  const rows = report.steps.map((s, i) => `<tr class="${e(s.status)}"><td>${i + 1}</td><td>${e(s.description)}</td>
<td class="status">${e(s.status)}</td><td>${s.durationMs == null ? '' : `${e(s.durationMs)} ms`}</td><td>${e(s.error)}${s.note ? `<br><i>${e(s.note)}</i>` : ''}</td></tr>`).join('\n');
  const shot = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(report.screenshot ?? '')
    ? `<h2>Screenshot at failure</h2><img alt="Page when the step failed" src="${report.screenshot}">` : '';
  const note = report.screenshotNote ? `<p>${e(report.screenshotNote)}</p>` : '';
  const video = VIDEO_DATA_URL.test(report.video ?? '')
    ? `<h2>Video</h2><video controls muted playsinline src="${report.video}"></video>` : '';
  const videoNote = report.videoNote ? `<p>${e(report.videoNote)}</p>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${e(report.testName)}: ${e(report.status)}</title>
<style>
body{font:15px system-ui,sans-serif;max-width:1000px;margin:2rem auto;padding:0 1rem;color:#222;background:#fff}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.5rem;border-bottom:1px solid #ddd;overflow-wrap:anywhere;vertical-align:top}
.passed .status{color:#13713c}.failed .status{color:#b3261e;font-weight:bold}.skipped{color:#666}img,video{max-width:100%;border:1px solid #ccc}
</style></head><body>
<h1>${e(report.testName)}: ${e(report.status)}</h1>
<p>${t.passed} passed, ${t.failed} failed, ${t.skipped} skipped, ${t.total} total. ${e(report.durationMs)} ms.</p>
<p>${e(report.startUrl)}<br>Started ${e(report.startedAt)}<br>${e(report.browser)}${report.trigger ? `<br>Run: ${e(report.trigger)}` : ''}</p>
${report.note ? `<p>${e(report.note)}</p>` : ''}
<table><thead><tr><th>#</th><th>Step</th><th>Status</th><th>Duration</th><th>Error / note</th></tr></thead><tbody>
${rows}
</tbody></table>${shot}${note}${video}${videoNote}
</body></html>`;
}
