import { snapshotFacts } from './review.mjs';
import { collectionTranslator } from './collection-language.mjs';

const formats = new Map([
  ['codex', 'Codex CLI'], ['codex-history', 'Codex session'], ['acp', 'ACP'], ['otlp', 'OpenTelemetry'],
  ['t3-snapshot', 'T3 Code snapshot'],
]);
const categories = [
  ['attention', 'Runs needing attention', '需要检查的运行'],
  ['unreadable', 'Files needing review', '需要检查的文件'],
  ['other', 'Other runs', '其他运行'],
];
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const integer = value => Number.isSafeInteger(value) && value >= 0 ? String(value) : '0';

function text(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u206f]/gu, '\ufffd')
    .replace(/[&<>"']/g, character => entities[character]);
}

function evidence(step, translator, phrase) {
  if (!step) return phrase('None recorded', '无相关记录');
  const parts = ['<bdi>' + text(translator.step(step.label)) + '</bdi>'];
  if (Number.isSafeInteger(step.line) && step.line > 0) parts.push(phrase('line ' + step.line, '第 ' + step.line + ' 行'));
  if (Number.isSafeInteger(step.exitCode)) parts.push(phrase('exit code ' + step.exitCode, '退出码 ' + step.exitCode));
  return parts.join(' · ');
}

function renderRow(row, translator, phrase) {
  const filename = String(row.name).split(/[\\/]/).pop();
  const { summary } = row;
  const number = integer(row.fileIndex + 1);
  const source = phrase('File ' + number, '文件 ' + number) + ' · <bdi>' + text(filename) + '</bdi>';
  if (!summary) {
    const label = row.reason === 'group-limit' ? phrase('Group limit reached', '已达到分组上限')
      : phrase('Capture could not be fully reviewed', '无法完整审阅记录');
    const advice = row.reason === 'group-limit'
      ? phrase('Review this file separately or split it into smaller captures.', '请单独查看此文件，或将其拆成较小的记录。')
      : phrase('Check the original capture for a read or format error. Other groups from this file may still be listed.',
        '请检查原文件能否读取、格式是否正确。此文件中可读取的其他组仍会显示。');
    return '<details><summary><span>' + source + '</span><strong>' + label + '</strong></summary><p>' + advice + '</p></details>';
  }
  const { counts } = summary;
  const label = summary.format === 't3-snapshot' ? phrase('T3 Code snapshot', 'T3 Code 快照')
    : (formats.get(summary.format) ?? phrase('Capture', '运行记录'));
  const heading = '<details><summary><span>' + source + ' · ' + label + ' · <bdi>' +
    text(translator.group(row.groupLabel)) + '</bdi></span><strong>' + text(translator.outcome(summary)) + '</strong></summary>';
  if (summary.format === 't3-snapshot') {
    return heading + '<dl>' + translator.snapshotFacts(snapshotFacts(summary)).map(([name, value]) =>
      '<dt>' + text(name) + '</dt><dd>' + text(value) + '</dd>').join('') + '</dl></details>';
  }
  const [steps, failed, pending] = [counts.steps, counts.failed, counts.pending].map(integer);
  return heading +
    '<p>' + phrase(steps + ' recorded steps · ' + failed + ' failed · ' + pending + ' pending',
      '记录 ' + steps + ' 步 · 失败 ' + failed + ' 步 · ' + pending + ' 步未记录结果') + '</p><dl><dt>' +
    phrase('First observed failure', '首次记录的失败') + '</dt><dd>' + evidence(summary.firstFailure, translator, phrase) +
    '</dd><dt>' + phrase('Last successful step', '最后一个成功步骤') + '</dt><dd>' +
    evidence(summary.lastSuccess, translator, phrase) + '</dd></dl></details>';
}

/** Render only named fields from the normalized collection report. No raw capture is needed. */
export function renderInboxReport({ counts, rows }, { language } = {}) {
  const chinese = language === 'zh-CN';
  const phrase = (english, translated) => chinese ? translated : english;
  const translator = collectionTranslator(chinese ? 'zh-CN' : 'en');
  const title = phrase('Run collection handoff', '运行交接报告');
  const sections = categories.map(([category, heading, translated]) => {
    const entries = rows.filter(row => row.category === category);
    if (!entries.length) return '';
    return '<section class="' + category + '"><h2>' + phrase(heading, translated) + ' <small>(' + entries.length +
      ')</small></h2>' + entries.map(row => renderRow(row, translator, phrase)).join('\n') + '</section>';
  });
  const metrics = [['Files', '文件', counts.files], ['Runs', '运行', counts.runs],
    ['Need attention', '需要检查', counts.attention], ['Other runs', '其他运行', counts.other],
    ['Files needing review', '需要检查的文件', counts.unreadable]];
  return `<!doctype html>
<html lang="${chinese ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${title} · Agent Trace Workbench</title>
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
<h1>${title}</h1><p>${phrase('Open a result to review the evidence recorded in the selected file.', '展开结果查看文件中已记录的证据。')}</p>
<dl class="counts">${metrics.map(([label, translated, n]) => '<div><dt>' + phrase(label, translated) + '</dt><dd>' + integer(n) + '</dd></div>').join('')}</dl>
${rows.length ? sections.join('\n') : '<p>' + phrase('No captures in this collection.', '报告中没有运行记录。') + '</p>'}
</main></body></html>\n`;
}
