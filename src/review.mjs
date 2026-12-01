const OUTCOMES = {
  invalid: 'Capture needs review',
  failed: 'Turn failed',
  stopped: 'Turn stopped',
  incomplete: 'Capture incomplete',
  issues: 'Failed steps found',
  finishedWithIssues: 'Finished with failed steps',
  finished: 'Run finished',
  observed: 'Steps captured',
};

const FORMATS = { acp: 'ACP', codex: 'Codex CLI', 'codex-history': 'Codex session', otlp: 'OpenTelemetry' };

function evidence(step) {
  if (!step) return null;
  const result = { id: step.id, label: step.label, state: step.state };
  if (Number.isSafeInteger(step.endLine ?? step.line)) result.line = step.endLine ?? step.line;
  if (Number.isSafeInteger(step.details?.exitCode)) result.exitCode = step.details.exitCode;
  return result;
}

export function summarizeRun(format, group, diagnostics = []) {
  const counts = { steps: group.steps.length, successful: 0, failed: 0, pending: 0 };
  const turns = [];
  const codex = format === 'codex' || format === 'codex-history';
  let firstFailure, lastSuccess;
  let firstOrder = Infinity;
  let lastOrder = -Infinity;
  for (const [index, step] of group.steps.entries()) {
    const order = codex ? step.endLine ?? step.line ?? index + 1 : index;
    if (step.kind === 'turn') turns.push(step);
    if (step.state === 'error') {
      counts.failed++;
      if (order < firstOrder) {
        firstOrder = order;
        firstFailure = step;
      }
    } else if (step.state === 'ok') {
      counts.successful++;
      if (step.kind !== 'turn' && order >= lastOrder) {
        lastOrder = order;
        lastSuccess = step;
      }
    } else if (step.state === 'pending') {
      counts.pending++;
    }
  }

  const completed = turns.filter(step => step.state === 'ok');
  const latest = turns.at(-1);
  const ended = latest?.state === 'ok';
  let outcome = 'observed';
  if (diagnostics.some(item => item.severity === 'error')) outcome = 'invalid';
  else if (diagnostics.some(item => item.code === 'history_truncated')) outcome = 'incomplete';
  else if (latest?.state === 'error') outcome = 'failed';
  else if (latest?.details?.status === 'aborted') outcome = 'stopped';
  else if (codex ? !ended : counts.pending > 0) outcome = 'incomplete';
  else if (counts.failed) outcome = ended ? 'finishedWithIssues' : 'issues';
  else if (ended) outcome = 'finished';

  const usage = {};
  if (completed.length) {
    const latestCompleted = completed.reduce((latest, step) =>
      (step.endLine ?? step.line) > (latest.endLine ?? latest.line) ? step : latest);
    for (const key of ['inputTokens', 'outputTokens', 'cachedInputTokens']) {
      const count = latestCompleted.details?.[key];
      if (Number.isSafeInteger(count) && count >= 0) usage[key] = count;
    }
  }

  return { format, group: group.label, outcome, outcomeLabel: OUTCOMES[outcome], counts,
    firstFailure: evidence(firstFailure), lastSuccess: evidence(lastSuccess), usage };
}

function describeEvidence(step) {
  const line = step.line === undefined ? '' : ' (line ' + step.line + ')';
  const exit = step.exitCode === undefined ? '' : ', exit code ' + step.exitCode;
  return step.label + line + exit;
}

export function formatHandoff(summary) {
  const { format, group, outcomeLabel, counts, firstFailure, lastSuccess, usage } = summary;
  const lines = [
    '# Agent run handoff',
    '',
    '- Run: ' + FORMATS[format] + ' · ' + group,
    '- Outcome: ' + outcomeLabel,
    '- Steps: ' + counts.steps + ' recorded, ' + counts.successful + ' successful, ' +
      counts.failed + ' failed, ' + counts.pending + ' awaiting an observed outcome',
  ];
  if (firstFailure) lines.push('- First observed failure: ' + describeEvidence(firstFailure));
  if (lastSuccess) lines.push('- Last successful step: ' + describeEvidence(lastSuccess));
  if (usage.inputTokens !== undefined && usage.outputTokens !== undefined) {
    lines.push('- Usage reported at last completed turn: ' + usage.inputTokens + ' input, ' +
      usage.outputTokens + ' output tokens');
  }
  return lines.join('\n') + '\n';
}
