import { writeFile } from 'node:fs/promises';
import { compareScreenshotSets } from './screenshot-set.mjs';
import { renderSetReport } from './set-report.mjs';

const usage = 'Usage: node compare-folders.mjs BEFORE AFTER [--json] [--html REPORT]';

function parse(args) {
  const dirs = [];
  let json = false;
  let html;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json' && !json) json = true;
    else if (arg === '--html' && !html && args[i + 1] && !args[i + 1].startsWith('--')) html = args[++i];
    else if (arg.startsWith('--')) throw new Error(usage);
    else dirs.push(arg);
  }
  if (dirs.length !== 2) throw new Error(usage);
  return { dirs, json, html };
}

async function run(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return 0;
  }
  const { dirs, json, html } = parse(args);
  const report = await compareScreenshotSets(...dirs, { includeImages: Boolean(html) });
  const { counts, skippedSymlinks } = report;
  if (html) await writeFile(html, renderSetReport(report), { flag: 'wx' });
  if (json) {
    const rows = report.rows.map(({ beforeImage, afterImage, overlay, evidenceOmitted, ...metadata }) => metadata);
    console.log(JSON.stringify({ counts, skippedSymlinks, rows }, null, 2));
  } else {
    console.log(Object.entries(counts).map(([status, n]) => n + ' ' + status).join(' · '));
    for (const row of report.rows) {
      if (row.status !== 'unchanged') console.log(row.status + '  ' + JSON.stringify(row.path));
    }
    if (skippedSymlinks.before || skippedSymlinks.after) {
      console.log('Skipped symbolic links: ' + skippedSymlinks.before + ' before, ' + skippedSymlinks.after + ' after.');
    }
    if (html) console.log('HTML report: ' + html);
  }
  if (counts.unsupported) return 2;
  return counts.changed || counts.resized || counts.added || counts.removed ? 1 : 0;
}

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (error) {
  console.error(error.code === 'EEXIST' ? 'The report already exists. Choose a new output filename.' : error.message);
  process.exitCode = 2;
}
