import { snapshotFacts } from './review.mjs';

const formats = new Map([
  ['codex', 'Codex CLI'], ['codex-history', 'Codex session'], ['acp', 'ACP'], ['otlp', 'OpenTelemetry'],
  ['t3-snapshot', 'T3 Code snapshot'],
]);
const categories = [
  ['attention', 'Runs needing attention'], ['unreadable', 'Files needing review'], ['other', 'Other runs'],
];
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const integer = value => Number.isSafeInteger(value) && value >= 0 ? String(value) : '0';

function text(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u206f]/gu, '\ufffd')
    .replace(/[&<>"']/g, character => entities[character]);
}

function evidence(step) {
  if (!step) return 'None recorded';
  const parts = ['<bdi>' + text(step.label) + '</bdi>'];
  if (Number.isSafeInteger(step.line) && step.line > 0) parts.push('line ' + step.line);
  if (Number.isSafeInteger(step.exitCode)) parts.push('exit code ' + step.exitCode);
  return parts.join(' · ');
}

function renderRow(row) {
  const filename = String(row.name).split(/[\\/]/).pop();
  const { summary } = row;
  const source = 'File ' + integer(row.fileIndex + 1) + ' · <bdi>' + text(filename) + '</bdi>';
  if (!summary) {
    const label = row.reason === 'group-limit' ? 'Group limit reached' : 'Capture could not be fully reviewed';
    const advice = row.reason === 'group-limit' ? 'Review this file separately or split it into smaller captures.'
      : 'Check the original capture for a read or format error. Other groups from this file may still be listed.';
    return '<details><summary><span>' + source + '</span><strong>' + label + '</strong></summary><p>' + advice + '</p></details>';
  }
  const { counts } = summary;
  const label = formats.get(summary.format) ?? 'Capture';
  const heading = '<details><summary><span>' + source + ' · ' + label + ' · <bdi>' + text(row.groupLabel) + '</bdi></span>' +
    '<strong>' + text(summary.outcomeLabel) + '</strong></summary>';
  if (summary.format === 't3-snapshot') {
    return heading + '<dl>' + snapshotFacts(summary).map(([name, value]) =>
      '<dt>' + text(name) + '</dt><dd>' + text(value) + '</dd>').join('') + '</dl></details>';
  }
  return heading +
    '<p>' + integer(counts.steps) + ' recorded steps · ' + integer(counts.failed) + ' failed · ' +
    integer(counts.pending) + ' pending</p><dl><dt>First observed failure</dt><dd>' + evidence(summary.firstFailure) +
    '</dd><dt>Last successful step</dt><dd>' + evidence(summary.lastSuccess) + '</dd></dl></details>';
}

/** Render only named fields from the normalized collection report. No raw capture is needed. */
export function renderInboxReport({ counts, rows }) {
  const sections = categories.map(([category, heading]) => {
    const entries = rows.filter(row => row.category === category);
    if (!entries.length) return '';
    return '<section class="' + category + '"><h2>' + heading + ' <small>(' + entries.length +
      ')</small></h2>' + entries.map(renderRow).join('\n') + '</section>';
  });
  const metrics = [['Files', counts.files], ['Runs', counts.runs], ['Need attention', counts.attention],
    ['Other runs', counts.other], ['Files needing review', counts.unreadable]];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Run collection handoff · Agent Trace Workbench</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#1c2c3a;background:#f5f7fa;font:1rem/1.5 system-ui,sans-serif}
main{max-width:64rem;margin:auto;padding:clamp(1rem,4vw,3rem)}h1{margin:0;line-height:1.15;font-size:clamp(1.8rem,5vw,2.8rem)}
h2{margin:1.8rem 0 .6rem;font-size:1.3rem}h2 small{font-weight:400}p,dt,small{color:#435566}
.counts{display:flex;flex-wrap:wrap;gap:.8rem 1.6rem;padding:1rem 0;border-block:1px solid #bdc9d3}
.counts dd{margin:0;font-size:1.25rem;font-weight:700}.counts dt{font-size:.88rem}
details{margin:.5rem 0;background:white;border:1px solid #c6d0d9;border-radius:.4rem;padding:.65rem 1rem;overflow-wrap:anywhere}
summary{cursor:pointer}summary:focus-visible{outline:2px solid #1554a3;outline-offset:3px}summary strong{display:block;margin:.2rem 0 0 1.1rem}
.attention strong,.unreadable strong{color:#804016}details p,details dl{margin:.65rem 0}details dt{font-weight:600}details dd{margin:0 0 .4rem}
@media print{body{background:white}main{max-width:none;padding:0}details{break-inside:avoid}h2{break-after:avoid}
details::details-content{display:block;content-visibility:visible}}
</style></head><body><main>
<h1>Run collection handoff</h1><p>Open a result to review the evidence recorded in the selected file.</p>
<dl class="counts">${metrics.map(([label,n]) => '<div><dt>' + label + '</dt><dd>' + integer(n) + '</dd></div>').join('')}</dl>
${rows.length ? sections.join('\n') : '<p>No captures in this collection.</p>'}
</main></body></html>\n`;
}
