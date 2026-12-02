#!/usr/bin/env node
import { open, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { readHistoryAnchorStream, readTraceStream } from './capture-reader.mjs';
import { createRunCollection, MAX_COLLECTION_FILES } from './collection.mjs';
import { renderInboxReport } from './inbox-report.mjs';
import { assertComparableTraces, compareTraces, DEFAULT_POLICY, selectGroup } from './workbench.mjs';
import { locateWorktrees } from './git-location.mjs';
import { formatHandoff, snapshotFacts, summarizeRun } from './review.mjs';
import { assertTimelineAvailable, readRunTimeline } from './run-timeline.mjs';
import { startServer } from './server.mjs';

const usage = `Agent Trace Workbench (requires Node.js 22+)

  node src/cli.mjs serve [--port 0]
  node src/cli.mjs inspect CAPTURE [--group ID] [--json]
  node src/cli.mjs review CAPTURE [--group ID] [--json]
  node src/cli.mjs timeline CAPTURE [--group ID] [--page N] [--json]
  node src/cli.mjs inbox FILE... [--json] [--html FILE]   (1–32 captures)
  node src/cli.mjs compare BASELINE CANDIDATE [--baseline-group ID] [--candidate-group ID]
    [--max-increase-ms 100] [--max-increase-percent 25] [--json]
  node src/cli.mjs locate-worktree SESSION --repo DIR [--json]
  node src/cli.mjs locate-worktree --repo DIR --commit FULL_SHA [--match-patch] [--base FULL_SHA] [--json]

Exit codes: 0 success, 1 comparison regressions or no matching checkout, 2 input or usage error.`;

async function readCapture(path, read = readTraceStream) {
  let handle;
  try {
    handle = await open(path);
  } catch {
    throw new Error('Could not open the capture file.');
  }
  let stream;
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('Capture must be a regular file.');
    stream = handle.createReadStream({ autoClose: false });
    return await read(stream, { size: info.size });
  } finally {
    stream?.destroy();
    await handle.close();
  }
}

async function collectFiles(paths) {
  if (paths.length < 1 || paths.length > MAX_COLLECTION_FILES) {
    throw new Error('Select between 1 and ' + MAX_COLLECTION_FILES + ' capture files.');
  }
  const collection = createRunCollection();
  for (const path of paths) {
    let trace;
    try {
      trace = await readCapture(path);
    } catch {
      collection.add({ name: path, error: true });
      continue;
    }
    collection.add({ name: path, trace });
  }
  return collection.finish();
}

function formatStepEvidence(step) {
  const line = step.line === undefined ? '' : ' (line ' + step.line + ')';
  const exit = step.exitCode === undefined ? '' : ', exit code ' + step.exitCode;
  return step.label + line + exit;
}

function printInbox({ counts, rows }) {
  console.log(counts.files + ' files · ' + counts.runs + ' runs · ' + counts.attention +
    ' need attention · ' + counts.unreadable + ' unreadable');
  for (const row of rows) {
    const file = '[' + (row.fileIndex + 1) + '] ' + JSON.stringify(row.name);
    if (!row.summary) {
      const reason = row.reason === 'group-limit' ? ' · ' + row.groupLabel : '';
      console.log(file + ' · Unreadable capture' + reason);
      continue;
    }
    const { format, outcomeLabel, firstFailure, lastSuccess } = row.summary;
    console.log(file + ' · ' + format + ' · ' + row.groupLabel + ' · ' + outcomeLabel);
    for (const [label, value] of snapshotFacts(row.summary)) console.log('  ' + label + ': ' + value);
    if (firstFailure) console.log('  First observed failure: ' + formatStepEvidence(firstFailure));
    if (lastSuccess) console.log('  Last successful step: ' + formatStepEvidence(lastSuccess));
  }
}

function numberOption(value, label, fallback) {
  if (value === undefined) return fallback;
  if (value.trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0) {
    throw new Error(label + ' must be a finite nonnegative number.');
  }
  return Number(value);
}

function timelinePage(value) {
  if (value === undefined) return undefined;
  const page = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(page) || page < 1) {
    throw new Error('Page must be a positive whole number.');
  }
  return page;
}

function captureDiagnostics(items) {
  const counts = { errors: 0, warnings: 0 };
  for (const item of items) {
    const error = item.severity === 'error';
    counts[error ? 'errors' : 'warnings'] += item.count ?? 1;
    const first = error ? 'firstError' : 'firstWarning';
    if (!(first in counts)) {
      counts[first] = { code: item.code };
      if (Number.isSafeInteger(item.line)) counts[first].line = item.line;
    }
  }
  return counts;
}

function printTimeline(report) {
  const { groupLabel, groupId, format, page, pageCount, totalSteps, firstFailureNumber, steps } = report;
  console.log(format + ' · ' + groupLabel + ' (' + groupId + ') · page ' + page + '/' + pageCount + ' · ' + totalSteps + ' steps');
  if (firstFailureNumber !== null) console.log('First observed failure: step ' + firstFailureNumber);
  for (const step of steps) {
    console.log((step.number === firstFailureNumber ? '> ' : '  ') + step.number + '  ' + step.state + '  ' + formatStepEvidence(step));
  }
  const { errors, warnings, firstError, firstWarning } = report.captureDiagnostics;
  if (errors || warnings) {
    console.log('Capture diagnostics: ' + errors + ' errors, ' + warnings + ' warnings');
    for (const item of [firstError, firstWarning]) {
      if (item) console.log('  ' + item.code + (item.line === undefined ? '' : ' (line ' + item.line + ')'));
    }
  }
}

function comparisonGroup(trace, id) {
  if (id !== undefined) return selectGroup(trace, id);
  if (trace.groups.length === 1) return trace;
  throw new Error('Capture contains multiple groups. Use inspect to list IDs, then select a group explicitly.');
}

function printDiagnostics(diagnostics, prefix) {
  for (const item of diagnostics) {
    const location = item.line ? ' (line ' + item.line + ')' : '';
    console.log(prefix + item.severity + ' ' + item.code + location + ': ' + item.message);
  }
}

const string = { type: 'string' };
const json = { type: 'boolean' };
const help = { type: 'boolean', short: 'h' };
const commands = {
  serve: { 'port': string, help },
  inspect: { 'group': string, json, help },
  review: { 'group': string, json, help },
  timeline: { group: string, page: string, json, help },
  inbox: { json, html: string, help },
  'locate-worktree': { repo: string, commit: string, 'match-patch': json, base: string, json, help },
  compare: {
    'baseline-group': string, 'candidate-group': string, 'max-increase-ms': string,
    'max-increase-percent': string, json, help,
  },
};

async function main([command, ...args]) {
  if (command === undefined || command === '--help' || command === '-h') {
    console.log(usage);
    return 0;
  }
  if (!Object.hasOwn(commands, command)) throw new Error('Unknown command. Run with --help.');
  const { values, positionals } = parseArgs({ args, options: commands[command], allowPositionals: true });
  if (values.help) {
    console.log(usage);
    return 0;
  }

  if (command === 'serve' && positionals.length === 0) {
    const port = numberOption(values.port, 'Port', 0);
    const server = await startServer(port);
    console.log('Open http://127.0.0.1:' + server.address().port + '/');
    return 0;
  }

  if (command === 'inspect' && positionals.length === 1) {
    const trace = await readCapture(positionals[0]);
    const selected = values.group === undefined ? trace : selectGroup(trace, values.group);
    if (values.json) {
      console.log(JSON.stringify(selected, null, 2));
    } else {
      console.log(selected.format.toUpperCase() + ' capture');
      for (const group of selected.groups) {
        console.log(group.id + '  ' + group.label + '  ' + group.steps.length + ' steps');
        if (selected.format === 't3-snapshot') {
          const summary = summarizeRun(selected.format, group, selected.diagnostics);
          for (const [label, value] of snapshotFacts(summary)) console.log('  ' + label + ': ' + value);
        }
        if (values.group !== undefined) {
          for (const step of group.steps) console.log('  ' + step.state + '  ' + step.label);
        }
      }
      printDiagnostics(selected.diagnostics, '');
    }
    return selected.diagnostics.some(item => item.severity === 'error') ? 2 : 0;
  }

  if (command === 'review' && positionals.length === 1) {
    const trace = await readCapture(positionals[0]);
    const selected = comparisonGroup(trace, values.group);
    const summary = summarizeRun(selected.format, selected.groups[0], selected.diagnostics);
    console.log(values.json ? JSON.stringify(summary, null, 2) : formatHandoff(summary).trimEnd());
    return summary.outcome === 'invalid' ? 2 : 0;
  }

  if (command === 'inbox') {
    const report = await collectFiles(positionals);
    if (values.html !== undefined) {
      if (!values.html.trim()) throw new Error('Provide an output filename with --html.');
      try {
        await writeFile(values.html, renderInboxReport(report), { flag: 'wx' });
      } catch (error) {
        if (error.code === 'EEXIST') throw new Error('The output file exists. Choose a new HTML report filename.');
        throw error;
      }
    }
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else printInbox(report);
    return report.counts.unreadable || report.rows.some(row => row.summary?.outcome === 'invalid') ? 2 : 0;
  }

  if (command === 'timeline' && positionals.length === 1) {
    const page = timelinePage(values.page);
    const trace = await readCapture(positionals[0]);
    assertTimelineAvailable(trace);
    if (!trace.groups.length) throw new Error('No readable run group in this capture.');
    const selected = comparisonGroup(trace, values.group);
    const group = selected.groups[0];
    const report = {
      format: trace.format, groupId: group.id, groupLabel: group.label,
      ...readRunTimeline(selected, group.id, page),
      captureDiagnostics: captureDiagnostics(trace.diagnostics),
    };
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else printTimeline(report);
    return report.captureDiagnostics.errors ? 2 : 0;
  }

  if (command === 'locate-worktree') {
    const explicit = values.commit !== undefined;
    const matchPatch = values['match-patch'] || values.base !== undefined;
    if (!values.repo?.trim() || positionals.length !== (explicit ? 0 : 1)) {
      throw new Error('Select a Git repository with --repo and supply a session file or --commit.');
    }
    if (matchPatch && !explicit) throw new Error('Patch search requires an explicit --commit.');
    const commit = explicit ? values.commit : (await readCapture(positionals[0], readHistoryAnchorStream)).commit;
    if (!commit) throw new Error('No starting commit was recorded. Supply a full commit ID with --commit.');
    const located = await locateWorktrees(values.repo, commit, matchPatch ? { matchPatch, base: values.base } : undefined);
    const { checkouts, patchSearch } = located;
    const matched = checkouts.some(entry =>
      entry.relationship === 'exact' || entry.relationship === 'contains' || entry.patchMatches?.length > 0);
    if (values.json) {
      console.log(JSON.stringify({ source: explicit ? 'explicit' : 'session-start', ...located }, null, 2));
    } else {
      console.log((explicit ? 'Requested commit' : 'Recorded starting commit') + ': ' + located.commit);
      if (patchSearch) {
        console.log('Patch base ' + patchSearch.base + '. Search limit: ' + patchSearch.limit +
          ' recent first-parent commits per checkout where the commit is unreachable.');
      }
      for (const entry of checkouts) {
        const branch = entry.branch === null ? 'detached' : JSON.stringify(entry.branch);
        console.log('  ' + entry.relationship + '  ' + branch + '  ' + JSON.stringify(entry.path));
        for (const sha of entry.patchMatches ?? []) console.log('    patch match ' + sha);
      }
      if (patchSearch?.truncatedCheckouts) {
        console.log('History beyond the search limit in ' + patchSearch.truncatedCheckouts + ' checkout(s).');
      }
      if (patchSearch?.incompleteCheckouts) {
        console.log('Incomplete search in ' + patchSearch.incompleteCheckouts + ' checkout(s), with ' +
          patchSearch.skippedCandidates + ' distinct candidate commit(s) skipped.');
      }
      if (!matched) console.log(patchSearch ? 'No matching evidence in the searched history.' :
        'No available checkout was verified to contain this commit.');
      if (!explicit) console.log('Supply --commit to look for a commit made during the session.');
    }
    return matched ? 0 : 1;
  }

  if (command === 'compare' && positionals.length === 2) {
    const [baseline, candidate] = await Promise.all(positionals.map(path => readCapture(path)));
    assertComparableTraces(baseline, candidate);
    const report = compareTraces(comparisonGroup(baseline, values['baseline-group']),
      comparisonGroup(candidate, values['candidate-group']), {
        maxIncreaseMs: numberOption(values['max-increase-ms'], 'Millisecond limit', DEFAULT_POLICY.maxIncreaseMs),
        maxIncreasePercent: numberOption(values['max-increase-percent'], 'Percentage limit', DEFAULT_POLICY.maxIncreasePercent),
      });
    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      const { counts } = report;
      console.log((report.passed ? 'PASS' : 'FAIL') + '  ' + counts.regressions + ' regressions, ' +
        counts.changed + ' changed, ' + counts.added + ' added, ' + counts.removed + ' removed');
      for (const change of report.changes) {
        console.log((change.regression ? '! ' : '  ') + change.path + ' — ' + change.reasons.join('; '));
      }
      printDiagnostics(report.diagnostics.baseline, 'Baseline ');
      printDiagnostics(report.diagnostics.candidate, 'Candidate ');
    }
    if (Object.values(report.diagnostics).some(items => items.some(item => item.severity === 'error'))) return 2;
    return report.passed ? 0 : 1;
  }
  throw new Error('Incorrect number of arguments. Run with --help.');
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const userMessage = error.code?.startsWith('ERR_PARSE_ARGS')
    ? 'Invalid command options. Run with --help.'
    : error.code ? 'Could not complete the operation (' + error.code + ').' : error.message;
  console.error(userMessage);
  process.exitCode = 2;
}
