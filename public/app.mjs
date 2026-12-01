import { compareTraces, normalizeTrace } from '/src/workbench.mjs';
import { formatHandoff, snapshotFacts, summarizeRun } from '/src/review.mjs';

const element = (id) => document.getElementById(id);
const sides = ['baseline', 'candidate'];
const titles = { baseline: 'Baseline', candidate: 'Candidate' };
const formatLabels = { acp: 'ACP', codex: 'Codex CLI', 'codex-history': 'Codex session', otlp: 'OTLP', 't3-snapshot': 'T3 Code snapshot' };
const pageSize = 50;
const number = new Intl.NumberFormat('en', { maximumFractionDigits: 3 });
const state = {
  runs: { baseline: null, candidate: null },
  imports: { baseline: null, candidate: null },
  loadNotes: { baseline: '', candidate: '' },
  comparison: null,
  policy: null,
  selection: null,
  changePage: 0,
  stepPage: 0,
  demoRequest: null,
};
const runControls = Object.fromEntries(sides.map((side) => [side, {
  card: element(side + '-card'),
  input: element(side + '-file'),
  zone: element(side + '-zone'),
  clear: element(side + '-clear'),
  filename: element(side + '-filename'),
  fileinfo: element(side + '-fileinfo'),
  field: element(side + '-group-field'),
  select: element(side + '-group'),
  progress: element(side + '-progress'),
  progressBar: element(side + '-progress-bar'),
  progressPercent: element(side + '-progress-percent'),
}]));

function node(tag, value, className) {
  const result = document.createElement(tag);
  if (value !== null && value !== undefined) result.textContent = value;
  if (className) result.className = className;
  return result;
}

function action(label, listener) {
  const button = node('button', label, 'text-button');
  button.type = 'button';
  button.addEventListener('click', listener);
  return button;
}

function time(value, signed = false) {
  if (!Number.isFinite(value)) return '—';
  const sign = signed && value > 0 ? '+' : '';
  const display = value !== 0 && Math.abs(value) < 0.001 ? value.toPrecision(2) : number.format(value);
  return sign + display + ' ms';
}

function status(message, error = false) {
  const line = element('status');
  line.textContent = message;
  line.classList.toggle('status-error', error);
}

function badge(value) {
  const label = ['ok', 'error', 'pending', 'event', 'warning', 'added', 'removed', 'changed']
    .includes(value) ? value : 'event';
  return node('span', label === 'ok' ? 'OK' : label, 'badge badge-' + label);
}

function selectedGroup(side) {
  const run = state.runs[side];
  return run?.trace.groups[run.groupIndex] ?? null;
}

function renderImportProgress(side) {
  const job = state.imports[side];
  const controls = runControls[side];
  controls.progress.hidden = !job;
  if (job) {
    const percent = job.size > 0 ? Math.min(100, Math.floor(job.bytesRead / job.size * 100)) : 0;
    controls.progressBar.value = percent;
    controls.progressPercent.textContent = percent + '%';
  }
}

function renderRun(side) {
  const run = state.runs[side];
  const job = state.imports[side];
  const controls = runControls[side];
  const group = selectedGroup(side);
  controls.card.classList.toggle('is-loaded', Boolean(run));
  controls.clear.hidden = !run && !job && !state.loadNotes[side];
  controls.clear.textContent = job ? 'Cancel import' : 'Remove';
  controls.clear.setAttribute('aria-label', job ? 'Cancel ' + side + ' import' : 'Remove ' + side + ' capture');
  controls.zone.querySelector('.drop-icon').textContent = run ? '✓' : '+';
  const filename = run?.name ?? job?.name;
  controls.filename.textContent = filename ?? (side === 'baseline' ? 'Choose a run file' : 'Choose a second run');
  controls.filename.title = filename ?? '';
  const snapshot = run?.trace.format === 't3-snapshot';
  controls.fileinfo.textContent = group
    ? formatLabels[run.trace.format] + (snapshot ? '' : ' · ' + number.format(group.steps.length) + ' steps') + ' · choose to replace'
    : job ? 'Choose another file to replace this import' : 'Drop a Codex, ACP, OTLP or T3 Code file';
  controls.field.hidden = !run || run.trace.groups.length < 2;
  controls.select.replaceChildren(...(run?.trace.groups ?? []).map((item, index) => {
    const option = node('option', snapshot ? item.label : item.label + ' · ' + item.steps.length + ' steps');
    option.value = String(index);
    return option;
  }));
  if (run) controls.select.value = String(run.groupIndex);
  renderImportProgress(side);
}

function renderRunReview() {
  const overview = element('run-review');
  const populated = sides.filter((side) => selectedGroup(side));
  overview.hidden = populated.length === 0;
  element('review-cards').replaceChildren(...populated.map((side) => {
    const { trace } = state.runs[side];
    const group = selectedGroup(side);
    const summary = summarizeRun(trace.format, group, trace.diagnostics);
    const card = node('article', null, 'review-card');
    const heading = node('div', null, 'review-heading');
    const name = titles[side] + ' · ' + formatLabels[trace.format] + ' · ' + group.label;
    heading.append(node('h3', name), node('span', summary.outcomeLabel, 'review-outcome ' + summary.outcome));
    const handoff = action('Download handoff', () => downloadFile(formatHandoff(summary),
      'text/markdown', 'agent-run-handoff.md'));
    handoff.setAttribute('aria-label', 'Download handoff for ' + titles[side].toLowerCase());
    if (trace.format === 't3-snapshot') {
      const list = node('dl', null, 'review-evidence snapshot-facts');
      for (const [label, value] of snapshotFacts(summary)) list.append(node('dt', label), node('dd', value));
      card.append(heading, list, handoff);
      return card;
    }
    const counts = node('p', [
      number.format(summary.counts.successful) + ' successful',
      number.format(summary.counts.failed) + ' failed',
      number.format(summary.counts.pending) + ' awaiting an outcome',
    ].join(' · '), 'review-counts');
    const list = node('dl', null, 'review-evidence');
    for (const [title, finding] of [
      ['First observed failure', summary.firstFailure],
      ['Last successful step', summary.lastSuccess],
    ]) {
      if (!finding) continue;
      const row = node('dd');
      const original = group.steps.find((step) => step.id === finding.id);
      row.append(action(finding.label, () => selectStep(side, original, true)));
      if (Number.isInteger(finding.line)) row.append(node('span', 'Line ' + finding.line, 'review-location'));
      if (Number.isInteger(finding.exitCode)) row.append(node('span', 'Exit code ' + finding.exitCode, 'review-location'));
      list.append(node('dt', title), row);
    }

    if (summary.usage.inputTokens !== undefined && summary.usage.outputTokens !== undefined) {
      list.append(node('dt', 'Last reported usage'), node('dd',
        number.format(summary.usage.inputTokens) + ' input · ' + number.format(summary.usage.outputTokens) + ' output tokens'));
    }
    card.append(heading, counts);
    if (list.children.length) card.append(list);
    card.append(handoff);
    return card;
  }));
}

function changeSettings() {
  const milliseconds = element('increase-ms');
  const percent = element('increase-pct');
  const fields = [milliseconds, percent];
  const valid = fields.map((field) => Number.isFinite(field.valueAsNumber) && field.valueAsNumber >= 0);
  fields.forEach((field, i) => field.setAttribute('aria-invalid', String(!valid[i])));
  if (!valid.every(Boolean)) return null;
  return { maxIncreaseMs: milliseconds.valueAsNumber, maxIncreasePercent: percent.valueAsNumber };
}

function renderDiagnostics() {
  const values = sides.flatMap((side) => (state.runs[side]?.trace.diagnostics ?? [])
    .map((entry) => ({ side, entry })));
  element('diagnostics').hidden = values.length === 0;
  const rows = values.slice(0, pageSize).map(({ side, entry }) => {
    const row = node('li');
    const location = Number.isInteger(entry.line) ? ' · line ' + entry.line : '';
    row.append(badge(entry.severity), node('strong', titles[side] + location + ' · '),
      document.createTextNode(entry.message));
    return row;
  });
  if (values.length > pageSize) {
    rows.push(node('li', number.format(values.length - pageSize) + ' more diagnostics available in the JSON report.'));
  }
  element('diagnostic-list').replaceChildren(...rows);
}

function renderComparison() {
  const result = state.comparison;
  element('comparison').hidden = !result;
  if (!result) return;
  const verdict = element('verdict');
  verdict.textContent = result.passed ? 'Policy passed' : 'Policy failed';
  verdict.className = 'verdict ' + (result.passed ? 'pass' : 'fail');
  const metrics = [
    ['Baseline steps', result.counts.baseline],
    ['Candidate steps', result.counts.candidate],
    ['Matched', result.counts.matched],
    ['Changed', result.counts.changed],
    ['Added', result.counts.added],
    ['Removed', result.counts.removed],
    ['Regressions', result.counts.regressions],
  ].map(([name, value]) => {
    const metric = node('div', null, 'metric' + (name === 'Regressions' && value ? ' regression' : ''));
    metric.append(node('dt', name), node('dd', number.format(value)));
    return metric;
  });
  element('metrics').replaceChildren(...metrics);
  renderChanges();
}

function displayPage(items, key, prefix, countId) {
  const pages = Math.ceil(items.length / pageSize);
  const page = Math.max(0, Math.min(state[key], pages - 1));
  state[key] = page;
  const start = page * pageSize;
  const end = Math.min(start + pageSize, items.length);
  const range = !items.length || start + 1 === end ? number.format(end) :
    number.format(start + 1) + '–' + number.format(end);
  element(countId).textContent = range + ' of ' + number.format(items.length);
  element(prefix + '-pages').hidden = pages < 2;
  const previous = element(prefix + '-prev');
  const next = element(prefix + '-next');
  const focused = document.activeElement;
  previous.disabled = page === 0;
  next.disabled = page + 1 >= pages;
  if (pages > 1 && focused === previous && previous.disabled) next.focus({ preventScroll: true });
  if (pages > 1 && focused === next && next.disabled) previous.focus({ preventScroll: true });
  return items.slice(start, end);
}

function renderChanges() {
  const result = state.comparison;
  if (!result) return;
  const filter = element('change-filter').value;
  const changes = result.changes.filter((change) =>
    filter === 'all' || (filter === 'regression' ? change.regression : change.change === filter));
  const visible = displayPage(changes, 'changePage', 'change', 'change-count');
  element('change-table').hidden = changes.length === 0;
  element('change-empty').hidden = changes.length !== 0;
  element('change-empty').textContent = filter === 'all' ? 'The captures have no changes.' : 'No changes match this filter.';
  const rows = visible.map((change) => {
    const row = node('tr');
    const category = node('td');
    category.append(badge(change.change));
    const step = node('td');
    step.append(node('strong', change.label, 'step-label'), node('span', change.path ?? change.kind, 'step-subtitle'));
    const links = node('div', null, 'step-buttons');
    for (const side of sides) {
      if (change[side]) {
        const button = action('Inspect ' + side, () => selectStep(side, change[side], true));
        button.setAttribute('aria-label', 'Inspect ' + change.label + ' in ' + side);
        links.append(button);
      }
    }
    step.append(links);
    const reasonCell = node('td');
    if (change.reasons.length > 1) {
      const reasons = node('ul', null, 'reasons');
      reasons.append(...change.reasons.map((reason) => node('li', reason)));
      reasonCell.append(reasons);
    } else {
      reasonCell.textContent = change.reasons[0] ?? '—';
    }
    row.append(category, step, node('td', time(change.deltaMs, true), 'numeric-cell'), reasonCell);
    return row;
  });
  element('change-rows').replaceChildren(...rows);
}

function renderInspector(side, group) {
  const panel = element('step-details');
  const step = state.selection?.side === side
    ? group?.steps.find((item) => item.id === state.selection.id) : null;
  if (!step) {
    panel.replaceChildren(node('p', 'Select a step to see its metadata.', 'muted'));
    return;
  }
  const parent = group.steps.find((item) => item.id === step.parentId);
  const values = [
    ['Run', titles[side]],
    ['Kind', step.kind],
    ['State', step.state],
  ];
  if (state.runs[side].trace.format !== 'codex') {
    values.push(['Start', time(step.startMs)], ['Duration', time(step.durationMs)]);
  }
  if (Number.isInteger(step.details?.exitCode)) values.push(['Exit code', step.details.exitCode]);
  if (Number.isInteger(step.line)) values.push(['Capture line', step.line]);
  if (Number.isInteger(step.endLine) && step.endLine !== step.line) values.push(['Outcome line', step.endLine]);
  if (parent) values.push(['Parent step', parent.label]);
  const metadata = node('dl');
  for (const [term, value] of values) metadata.append(node('dt', term), node('dd', value));
  panel.replaceChildren(node('p', step.label, 'step-label'), metadata);
  if (step.details && Object.keys(step.details).length) {
    panel.append(node('pre', JSON.stringify(step.details, null, 2)));
  }
}

function filteredSteps(group, side) {
  const filter = element('step-filter').value;
  const query = element('step-query').value.trim().toLowerCase();
  const format = state.runs[side].trace.format;
  const lineQuery = format === 'otlp' ? null : /^(?:line\s*:?\s*)?([0-9]+)$/.exec(query);
  const sourceLine = lineQuery ? Number(lineQuery[1]) : null;
  return group.steps.filter((step) => {
    if (filter !== 'all' && step.state !== filter) return false;
    if (sourceLine !== null) return sourceLine === step.line || sourceLine === step.endLine;
    return !query || step.label.toLowerCase().includes(query) || step.kind.toLowerCase().includes(query);
  });
}

function renderTimeline(keepFocusId = null) {
  const sideSelect = element('timeline-side');
  const historical = sides.filter(side => selectedGroup(side) && state.runs[side].trace.format !== 't3-snapshot');
  for (const option of sideSelect.options) option.disabled = !historical.includes(option.value);
  element('timeline').hidden = !historical.length;
  if (!historical.length) return;
  if (!historical.includes(sideSelect.value)) sideSelect.value = historical[0];
  const side = sideSelect.value;
  const group = selectedGroup(side);
  const format = state.runs[side].trace.format;
  const cli = format === 'codex';
  const lineBased = cli || format === 'codex-history';
  element('step-query').placeholder = format === 'otlp' ? 'Label or kind' : 'Label, kind, or line';
  element('step-start-heading').textContent = lineBased ? 'Line' : 'Start';
  element('step-duration-heading').textContent = cli ? 'Exit code' : 'Duration';
  const steps = filteredSteps(group, side);
  const visible = displayPage(steps, 'stepPage', 'step', 'timeline-count');
  const maxDuration = group.steps.reduce((maximum, step) => Math.max(maximum, step.durationMs ?? 0), 0);
  element('timeline-table').hidden = steps.length === 0;
  element('timeline-empty').hidden = steps.length !== 0;
  element('timeline-empty').textContent = 'No steps match these filters.';
  let focusTarget;
  const rows = visible.map((step) => {
    const row = node('tr');
    const label = node('td', null, 'step-label');
    const button = action(step.label, () => selectStep(side, step));
    const selected = state.selection?.side === side && state.selection.id === step.id;
    if (selected) row.classList.add('step-selected');
    button.setAttribute('aria-pressed', String(selected));
    if (step.id === keepFocusId) focusTarget = button;
    label.append(button, node('span', step.kind, 'step-subtitle'));
    const phase = node('td');
    phase.append(badge(step.state));
    const duration = node('td', null, 'numeric-cell duration-cell');
    if (Number.isFinite(step.durationMs) && maxDuration > 0) {
      const marker = node('progress');
      marker.max = maxDuration;
      marker.value = step.durationMs;
      marker.setAttribute('aria-hidden', 'true');
      duration.append(marker);
    }
    duration.append(document.createTextNode(cli ? String(step.details?.exitCode ?? '—') : time(step.durationMs)));
    const start = lineBased ? String(step.endLine ?? step.line ?? '—') : time(step.startMs);
    row.append(label, phase, node('td', start, 'numeric-cell'), duration);
    return row;
  });
  element('step-rows').replaceChildren(...rows);
  renderInspector(side, group);
  if (focusTarget) focusTarget.focus();
}

function selectStep(side, step, jump = false) {
  if (element('timeline-side').value !== side) {
    element('timeline-side').value = side;
    state.stepPage = 0;
  }
  if (jump) {
    const group = selectedGroup(side);
    const matchesStep = (item) => item.id === step.id;
    let index = filteredSteps(group, side).findIndex(matchesStep);
    if (index < 0) {
      element('step-filter').value = 'all';
      element('step-query').value = '';
      index = group.steps.findIndex(matchesStep);
    }
    state.stepPage = Math.floor(Math.max(index, 0) / pageSize);
  }
  state.selection = { side, id: step.id };
  renderTimeline(jump ? null : step.id);
  if (jump || globalThis.matchMedia('(max-width: 680px)').matches) {
    document.querySelector('.inspector').focus();
  }
}

function refreshAnalysis() {
  state.comparison = null;
  state.policy = changeSettings();
  renderRunReview();
  renderTimeline();
  renderDiagnostics();
  const both = sides.every((side) => selectedGroup(side));
  const sameFormat = both && state.runs.baseline.trace.format === state.runs.candidate.trace.format;
  const hasSnapshot = sides.some(side => state.runs[side]?.trace.format === 't3-snapshot');
  element('policy').hidden = !sameFormat || hasSnapshot;
  if (state.demoRequest) {
    status('Loading sample captures…');
  } else if (sides.some((side) => state.loadNotes[side])) {
    const note = sides.filter((side) => state.loadNotes[side])
      .map((side) => titles[side] + ' · ' + state.loadNotes[side]).join('  ');
    status(note, true);
  } else if (sides.some((side) => state.imports[side])) {
    status('Reading selected files locally…');
  } else if (hasSnapshot) {
    status('T3 Code snapshots record a thread at export time. Step timelines and run comparisons require event captures.');
  } else if (!both) {
    const hasRun = sides.some((side) => selectedGroup(side));
    status(hasRun ? 'Add a second run of the same format to compare.' : 'Choose a run file or try the Codex session sample.');
  } else if (!sameFormat) {
    status('Choose two runs of the same format to compare.', true);
  } else if (!state.policy) {
    status('Enter a non-negative number for each latency threshold.', true);
  } else {
    try {
      const inputs = sides.map((side) => ({ ...state.runs[side].trace, groups: [selectedGroup(side)] }));
      state.comparison = compareTraces(...inputs, state.policy);
      const format = formatLabels[state.comparison.format];
      status(format + ' comparison ready. Browse the changes or download the report.');
    } catch (error) {
      status(error instanceof Error ? error.message : 'Unable to compare these captures.', true);
    }
  }
  renderComparison();
}

function restartViews() {
  state.selection = null;
  state.stepPage = 0;
  state.changePage = 0;
}

function cancelDemo() {
  if (!state.demoRequest) return;
  state.demoRequest.abort();
  state.demoRequest = null;
  document.querySelectorAll('[data-demo]').forEach((button) => { button.disabled = false; });
}

function cancelImport(side) {
  const job = state.imports[side];
  if (!job) return;
  state.imports[side] = null;
  job.worker.terminate();
}

function completeImport(side, job, { trace, message }) {
  // Clearing, replacing, or selecting a demo invalidates an in-flight job.
  if (state.imports[side] !== job) return;
  cancelImport(side);
  if (trace?.groups.length) {
    state.runs[side] = { name: job.name, trace, groupIndex: 0 };
  } else {
    state.loadNotes[side] = message ?? 'No sessions or traces found in this capture.';
  }
  renderRun(side);
  refreshAnalysis();
}

function readFile(side, file) {
  cancelDemo();
  cancelImport(side);
  state.runs[side] = null;
  state.loadNotes[side] = '';
  restartViews();
  try {
    const worker = new Worker('/capture-worker.mjs', { type: 'module' });
    const job = { worker, name: file.name, size: file.size, bytesRead: 0 };
    state.imports[side] = job;
    worker.onmessage = ({ data }) => {
      if (state.imports[side] !== job) return;
      if (data.type === 'progress') {
        job.bytesRead = data.bytesRead;
        renderImportProgress(side);
      } else {
        completeImport(side, job, data);
      }
    };
    worker.onerror = event => {
      event.preventDefault();
      completeImport(side, job, { message: 'Unable to run the local file reader.' });
    };
    worker.postMessage(file);
  } catch {
    cancelImport(side);
    state.loadNotes[side] = 'Unable to start the local file reader.';
  }
  renderRun(side);
  refreshAnalysis();
}

async function sample(format) {
  cancelDemo();
  const controller = new AbortController();
  state.demoRequest = controller;
  document.querySelectorAll('[data-demo]').forEach((button) => { button.disabled = true; });
  for (const side of sides) {
    cancelImport(side);
    state.loadNotes[side] = '';
    renderRun(side);
  }
  refreshAnalysis();
  try {
    const extension = format === 'otlp' ? 'json' : 'jsonl';
    const fixtureSides = format === 'acp' || format === 'otlp' ? sides : ['candidate'];
    const names = format === 't3-snapshot' ? ['t3-thread-snapshot.json']
      : fixtureSides.map(side => format + '-' + side + '.' + extension);
    const runs = await Promise.all(names.map(async (name) => {
      const response = await fetch('/fixtures/' + name, { signal: controller.signal });
      if (!response.ok) throw new Error('The sample capture could not be loaded.');
      const trace = normalizeTrace(await response.text());
      if (!trace.groups.length) throw new Error('The sample has no sessions or traces.');
      return { name, trace, groupIndex: 0 };
    }));
    if (state.demoRequest !== controller) return;
    state.runs = { baseline: runs[0], candidate: runs[1] ?? null };
    restartViews();
    element('timeline-side').value = runs[1] ? 'candidate' : 'baseline';
    element('step-filter').value = 'all';
    element('step-query').value = '';
    element('change-filter').value = 'all';
    for (const side of sides) {
      runControls[side].input.value = '';
      renderRun(side);
    }
  } catch (error) {
    if (state.demoRequest !== controller) return;
    state.demoRequest = null;
    document.querySelectorAll('[data-demo]').forEach((button) => { button.disabled = false; });
    refreshAnalysis();
    status(error instanceof Error ? error.message : 'Unable to load the sample.', true);
    return;
  }
  state.demoRequest = null;
  document.querySelectorAll('[data-demo]').forEach((button) => { button.disabled = false; });
  refreshAnalysis();
}

function downloadReport() {
  if (!state.comparison) return;
  downloadFile(JSON.stringify(state.comparison, null, 2) + '\n', 'application/json',
    'agent-trace-' + state.comparison.format + '-report.json');
}

function downloadFile(content, type, filename) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = node('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

for (const side of sides) {
  const controls = runControls[side];
  controls.input.addEventListener('change', () => {
    const file = controls.input.files?.[0];
    controls.input.value = '';
    if (file) void readFile(side, file);
  });
  controls.zone.addEventListener('dragover', (event) => {
    event.preventDefault();
    controls.zone.classList.add('is-dragged');
  });
  controls.zone.addEventListener('dragleave', (event) => {
    if (!controls.zone.contains(event.relatedTarget)) controls.zone.classList.remove('is-dragged');
  });
  controls.zone.addEventListener('drop', (event) => {
    event.preventDefault();
    controls.zone.classList.remove('is-dragged');
    const file = event.dataTransfer?.files[0];
    if (file) void readFile(side, file);
  });
  controls.clear.addEventListener('click', () => {
    cancelDemo();
    cancelImport(side);
    state.runs[side] = null;
    state.loadNotes[side] = '';
    controls.input.value = '';
    restartViews();
    renderRun(side);
    refreshAnalysis();
    controls.input.focus();
  });
  controls.select.addEventListener('change', () => {
    state.runs[side].groupIndex = Number(controls.select.value);
    renderRun(side);
    restartViews();
    refreshAnalysis();
  });
}

for (const button of document.querySelectorAll('[data-demo]')) {
  button.addEventListener('click', () => { void sample(button.dataset.demo); });
}
function applyPolicy() {
  state.changePage = 0;
  refreshAnalysis();
}
element('policy').addEventListener('submit', (event) => {
  event.preventDefault();
  applyPolicy();
});
element('policy').addEventListener('change', applyPolicy);
element('change-filter').addEventListener('change', () => {
  state.changePage = 0;
  renderChanges();
});
element('timeline-side').addEventListener('change', () => {
  state.selection = null;
  state.stepPage = 0;
  renderTimeline();
});
element('step-filter').addEventListener('change', () => {
  state.stepPage = 0;
  renderTimeline();
});
element('step-query').addEventListener('input', () => {
  state.stepPage = 0;
  renderTimeline();
});
for (const [prefix, key, render] of [
  ['change', 'changePage', renderChanges],
  ['step', 'stepPage', renderTimeline],
]) {
  element(prefix + '-prev').addEventListener('click', () => {
    state[key]--;
    render();
  });
  element(prefix + '-next').addEventListener('click', () => {
    state[key]++;
    render();
  });
}
element('download').addEventListener('click', downloadReport);
