import { appendRunReports, classifyRun, selectReportRows, MAX_COLLECTION_FILES, MAX_COLLECTION_GROUPS } from '/src/collection.mjs';
import { formatHandoff, snapshotFacts } from '/src/review.mjs';
import { renderInboxReport } from '/src/inbox-report.mjs';
import { collectionTranslator } from '/src/collection-language.mjs';
import { createCollectionWorker } from './collection-resources.mjs';

const element = id => document.getElementById(id);
const pageSize = 40;
let worker = null;
let report = null;
let displayedRows = [];
let page = 0;
let sourceFiles = null;
let detailWorker = null;
let detailPage = null;
let jumpToFailure = false;
const selected = new Set();
const expanded = new Set();
const sourceLabels = new Map();
let status = ['localReading', false];
let timelineStatus = null;
let timelineRow = null;
let language;
let translator;

const states = new Map([
  ['failed', 'failed'], ['waiting', 'waiting'], ['recorded-active', 'recordedActive'],
  ['finished', 'finished'], ['stopped', 'stopped'], ['unclear', 'unclear'], ['unreadable', 'unreadable'],
]);
const stateOrder = new Map([...states.keys()].map((state, index) => [state, index]));
const stepStates = { ok: 'stepOk', error: 'stepError', pending: 'stepPending', event: 'stepEvent', observed: 'stepEvent' };
const text = (key, ...args) => translator.text(key, ...args);

function node(tag, value, className) {
  const item = document.createElement(tag);
  if (value != null) item.textContent = value;
  if (className) item.className = className;
  return item;
}

function setStatus(key, error = false, ...args) {
  status = [key, error, ...args];
  element('status').textContent = text(key, ...args);
  element('status').classList.toggle('status-error', error);
}

function showReviewStatus() {
  const skipped = report.rows.some(row => row.reason === 'group-limit');
  return text('reviewed', reviewTotals(), skipped ? text('groupLimit', MAX_COLLECTION_GROUPS) : '');
}

function reviewTotals() {
  const { files, runs, unreadable } = report.counts;
  const parts = [files + ' ' + text('filesUnits', files), runs + ' ' + text('runsUnits', runs)];
  if (unreadable) parts.push(unreadable + ' ' + text('unreadableUnits'));
  return parts.join(' · ');
}

function endImport() {
  worker?.terminate();
  worker = null;
  updateImportControls();
}

function updateImportControls() {
  const local = sourceFiles !== null;
  const remaining = MAX_COLLECTION_FILES - (sourceFiles?.length ?? 0);
  element('choose-files').textContent = text(local ? 'chooseMore' : 'choose');
  element('file-limit').textContent = local ? text('fileSlots', remaining) : text('limits');
  element('files').disabled = !!worker || remaining === 0;
  for (const id of ['sample', 't3-sample']) {
    element(id).hidden = local;
    element(id).disabled = !!worker;
  }
  element('cancel').hidden = !worker;
  element('clear-inbox').hidden = !report;
  element('clear-inbox').disabled = !!worker;
}

function resetView() {
  selected.clear();
  expanded.clear();
  sourceLabels.clear();
  element('search').value = '';
  element('filter').value = 'all';
  element('rows').replaceChildren();
  element('range').textContent = '';
  element('source-items').replaceChildren();
  element('inbox-sources').open = false;
  for (const id of ['timeline-title', 'timeline-group', 'timeline-status', 'timeline-steps']) element(id).replaceChildren();
  page = 0;
}

function importFiles(inputs, demo = false) {
  if (worker || (demo ? sourceFiles !== null : !inputs?.length)) return;
  const remaining = MAX_COLLECTION_FILES - (sourceFiles?.length ?? 0);
  if (!demo && inputs.length > remaining) {
    setStatus(sourceFiles === null ? 'tooMany' : 'tooManyToAdd', true, remaining);
    return;
  }
  const previous = sourceFiles === null ? null : report;
  const selectedFiles = demo ? null : Array.from(inputs);
  let current;
  const failed = () => {
    if (worker !== current) return;
    endImport();
    setStatus('importError', true);
  };
  try {
    current = createCollectionWorker();
    worker = current;
    updateImportControls();
    setStatus(demo ? 'loadingDemo' : 'loadingFiles');
    current.onerror = failed;
    current.onmessageerror = failed;
    current.onmessage = ({ data }) => {
      if (worker !== current) return;
      if (data.type === 'progress') {
        setStatus('readingFile', false, data.index + 1, data.total);
      } else if (data.type === 'loaded') {
        let combined;
        try {
          combined = previous ? appendRunReports(previous, data.report) : data.report;
        } catch {
          failed();
          return;
        }
        if (!previous) {
          closeTimeline();
          resetView();
        }
        sourceFiles = previous ? sourceFiles.concat(selectedFiles) : selectedFiles;
        report = combined;
        endImport();
        displayedRows = report.rows.map((row, index) => ({ row, index, state: classifyRun(row.summary) }))
          .sort((a, b) => stateOrder.get(a.state) - stateOrder.get(b.state));
        element('results').hidden = false;
        renderSources();
        renderOverview();
        renderRows();
        status = ['reviewed', false];
        element('status').textContent = showReviewStatus();
        element('status').classList.remove('status-error');
      } else if (data.type === 'failed') failed();
    };
    current.postMessage(demo ? { demo } : { files: selectedFiles, previousCounts: previous?.counts });
  } catch {
    if (current) failed();
    else setStatus('readerError', true);
  }
}

function stopTimeline() {
  detailWorker?.terminate();
  detailWorker = null;
  detailPage = null;
}

function closeTimeline() {
  stopTimeline();
  timelineRow = null;
  if (element('timeline').open) element('timeline').close();
}

function renderTimeline(view) {
  detailPage = view;
  timelineStatus = null;
  const list = element('timeline-steps');
  const rows = view.steps.map(step => {
    const row = node('li');
    row.value = step.number;
    row.dataset.step = step.number;
    const title = node('strong', translator.step(step.label), 'step-label');
    const fields = node('span', null, 'step-fields');
    const stateKey = stepStates[step.state];
    fields.append(node('span', stateKey ? text(stateKey) : step.state, 'step-state'));
    if (step.line != null) fields.append(node('span', text('stepLine', step.line), 'step-line'));
    if (step.exitCode != null) fields.append(node('span', text('stepExit', step.exitCode), 'step-exit'));
    if (step.number === view.firstFailureNumber) {
      row.classList.add('first-failure');
      fields.prepend(node('span', text('firstFailure'), 'failure-mark'));
    }
    row.append(title, fields);
    return row;
  });
  list.replaceChildren(...rows);
  list.hidden = !rows.length;
  list.scrollTop = 0;
  element('timeline-status').textContent = rows.length
    ? text('stepPage', view.steps[0].number, view.steps.at(-1).number, view.totalSteps, view.page, view.pageCount)
    : text('noSteps');
  element('timeline-prev').disabled = view.page <= 1;
  element('timeline-next').disabled = view.page >= view.pageCount;
  element('timeline-failure').hidden = view.firstFailureNumber == null;
  if (jumpToFailure) list.querySelector('.first-failure')?.scrollIntoView({ block: 'nearest' });
  jumpToFailure = false;
}

function sourceDescription(fileIndex) {
  const number = text('sourceFile', fileIndex + 1);
  const label = sourceLabels.get(fileIndex);
  return label ? number + ' · ' + label : number;
}

function timelineGroup(row) {
  return [translator.group(row.groupLabel), row.groupId, sourceDescription(row.fileIndex)].join(' · ');
}

function openTimeline(row) {
  stopTimeline();
  timelineRow = row;
  const dialog = element('timeline');
  element('timeline-title').textContent = row.name;
  element('timeline-group').textContent = timelineGroup(row);
  timelineStatus = 'readingSteps';
  element('timeline-status').textContent = text(timelineStatus);
  element('timeline-steps').replaceChildren();
  element('timeline-steps').hidden = true;
  element('timeline-prev').disabled = true;
  element('timeline-next').disabled = true;
  element('timeline-failure').hidden = true;
  dialog.showModal();
  let current;
  const failed = () => {
    if (current && detailWorker !== current) return;
    stopTimeline();
    timelineStatus = 'timelineError';
    element('timeline-status').textContent = text(timelineStatus);
    element('timeline-steps').replaceChildren();
    element('timeline-steps').hidden = true;
    element('timeline-prev').disabled = true;
    element('timeline-next').disabled = true;
    element('timeline-failure').hidden = true;
  };
  try {
    current = createCollectionWorker();
    detailWorker = current;
    jumpToFailure = true;
    current.onerror = failed;
    current.onmessageerror = failed;
    current.onmessage = ({ data }) => {
      if (detailWorker !== current || !dialog.open) return;
      if (data.type === 'timeline') renderTimeline(data.view);
      else failed();
    };
    current.postMessage({
      type: 'inspect', demo: sourceFiles === null, file: sourceFiles?.[row.fileIndex],
      fileIndex: row.fileIndex, groupId: row.groupId,
    });
  } catch {
    failed();
  }
}

function navigateTimeline(offset) {
  if (!detailWorker || !detailPage) return;
  const next = offset === 0 ? undefined : detailPage.page + offset;
  if (next < 1 || next > detailPage.pageCount) return;
  jumpToFailure = offset === 0;
  detailPage = null;
  detailWorker.postMessage({ type: 'page', page: next });
}

element('timeline-close').addEventListener('click', closeTimeline);
element('timeline').addEventListener('close', () => {
  if (!element('timeline').open) closeTimeline();
});
element('timeline-prev').addEventListener('click', () => navigateTimeline(-1));
element('timeline-next').addEventListener('click', () => navigateTimeline(1));
element('timeline-failure').addEventListener('click', () => navigateTimeline(0));

function addEvidence(list, title, step, className) {
  const detail = node('dd', step ? translator.step(step.label) : text('noEvidence'), className);
  if (step?.line != null) detail.append(node('span', text('stepLine', step.line), 'review-location'));
  if (step?.exitCode != null) detail.append(node('span', text('stepExit', step.exitCode), 'review-location'));
  list.append(node('dt', title), detail);
}

function saveFile(content, filename, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = node('a');
  anchor.download = filename;
  anchor.href = url;
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function download(markdown, row, index) {
  // Stable numeric suffix distinguishes groups from the same file.
  const stem = row.name.replace(/\.(?:json|jsonl|ndjson)$/i, '').replace(/[^a-z0-9_-]+/gi, '-').slice(0, 60) || 'capture';
  saveFile(markdown, stem + '-handoff-' + (index + 1) + '.md', 'text/markdown;charset=utf-8');
  setStatus('handoffSaved');
}

element('export-report').addEventListener('click', () => {
  if (!report) return;
  saveFile(renderInboxReport(report, { language }), 'run-collection.html', 'text/html;charset=utf-8');
  setStatus('reportSaved');
});
element('export-selected').addEventListener('click', () => {
  if (!report || !selected.size) return;
  saveFile(renderInboxReport(selectReportRows(report, selected), { language }), 'selected-runs.html', 'text/html;charset=utf-8');
  setStatus('selectedSaved');
});

function updateSelection() {
  element('selected-count').textContent = text('selectedCount', selected.size);
  element('export-selected').disabled = !selected.size;
}

function selectControl(index) {
  const input = node('input', null, 'share-run');
  input.type = 'checkbox';
  input.checked = selected.has(index);
  input.addEventListener('change', () => {
    if (input.checked) selected.add(index);
    else selected.delete(index);
    updateSelection();
  });
  const label = node('label', null, 'share-control');
  label.append(input, node('span', text('chooseRun')));
  return label;
}

function rowView({ row, index, state }) {
  const item = node('details', null, 'run');
  item.dataset.index = index;
  item.dataset.fileIndex = row.fileIndex;
  item.dataset.state = state;
  item.open = expanded.has(index);
  const heading = node('summary');
  const name = node('span', row.name, 'run-name');
  const description = node('span', null, 'run-meta');
  description.append(node('small', translator.group(row.groupLabel)),
    node('span', sourceDescription(row.fileIndex), 'run-source'));
  name.append(description);
  const outcome = node('span', text(row.reason === 'group-limit' ? 'skipped' : states.get(state)), 'review-outcome');
  if (row.summary) outcome.title = translator.outcome(row.summary);
  heading.append(name, outcome);
  item.append(heading);
  function fill() {
    if (!item.open || item.querySelector('.run-body')) return;
    const body = node('div', null, 'run-body');
    if (!row.summary) {
      const advice = text(row.reason === 'group-limit' ? 'limitAdvice' : 'unreadableAdvice');
      body.append(node('p', translator.group(row.groupLabel), 'unavailable'), node('p', advice));
    } else {
      body.append(node('p', translator.outcome(row.summary), 'record-outcome'));
      const detail = node('dl', null, 'review-evidence');
      const facts = snapshotFacts(row.summary);
      if (row.summary.format === 't3-snapshot') {
        detail.classList.add('snapshot-facts');
        for (const [label, value] of translator.snapshotFacts(facts)) detail.append(node('dt', label), node('dd', value));
        body.append(detail);
      } else {
        addEvidence(detail, text('firstObservedFailure'), row.summary.firstFailure, 'first-failure');
        addEvidence(detail, text('lastSuccess'), row.summary.lastSuccess, 'last-success');
        if (row.groupId != null && String(row.groupId) !== row.groupLabel) {
          detail.prepend(node('dt', text('groupId')), node('dd', String(row.groupId)));
        }
        const inspect = node('button', text('inspect'), 'button button-quiet inspect-steps');
        inspect.type = 'button';
        inspect.setAttribute('aria-haspopup', 'dialog');
        inspect.setAttribute('aria-controls', 'timeline');
        inspect.addEventListener('click', () => openTimeline(row));
        body.append(detail, inspect);
      }
      const markdown = translator.handoff(row.summary, () => formatHandoff(row.summary), facts);
      const handoff = node('pre', markdown, 'handoff');
      const button = node('button', text('downloadHandoff'), 'button button-quiet download-handoff');
      button.type = 'button';
      button.addEventListener('click', () => download(markdown, row, index));
      body.append(handoff, button);
    }
    body.append(selectControl(index));
    item.append(body);
  }
  item.addEventListener('toggle', () => {
    if (!item.isConnected) return;
    if (item.open) expanded.add(index);
    else expanded.delete(index);
    fill();
  });
  fill();
  return item;
}

function renderOverview() {
  const { files, runs, unreadable } = report.counts;
  element('count-files').textContent = files;
  element('count-runs').textContent = runs;
  element('count-unreadable').textContent = unreadable;
  element('unit-files').textContent = text('filesUnits', files);
  element('unit-runs').textContent = text('runsUnits', runs);
  const counts = new Map();
  for (const { state } of displayedRows) {
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  for (const button of document.querySelectorAll('.inbox-state')) {
    button.querySelector('strong').textContent = counts.get(button.dataset.filter) ?? 0;
  }
  updateSelection();
}

function renderSources(rebuild = false) {
  const panel = element('inbox-sources');
  panel.hidden = sourceFiles === null;
  if (panel.hidden) return;
  const items = element('source-items');
  if (rebuild) items.replaceChildren();
  if (items.childElementCount === report.counts.files) return;
  const names = new Map(report.rows.map(row => [row.fileIndex, row.name]));
  for (let fileIndex = items.childElementCount; fileIndex < report.counts.files; fileIndex++) {
    const name = names.get(fileIndex);
    const input = node('input');
    input.type = 'text';
    input.id = 'source-label-' + fileIndex;
    input.maxLength = 80;
    input.value = sourceLabels.get(fileIndex) ?? '';
    input.placeholder = text('sourcePlaceholder');
    input.setAttribute('aria-label', text('sourceLabelInput', fileIndex + 1));
    input.addEventListener('change', () => {
      const label = input.value.trim().slice(0, input.maxLength);
      input.value = label;
      if (label) sourceLabels.set(fileIndex, label);
      else sourceLabels.delete(fileIndex);
      renderRows();
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) input.blur();
    });
    const caption = node('span', null, 'inbox-source-name');
    caption.append(node('span', text('sourceFile', fileIndex + 1), 'run-source'), node('span', name));
    const row = node('label', null, 'inbox-source');
    row.append(caption, input);
    items.append(row);
  }
}

function renderRows() {
  if (!report) return;
  const query = element('search').value.trim().toLowerCase();
  const filter = element('filter').value;
  const matches = [];
  // A native details toggle can be queued after another view action.
  for (const item of element('rows').querySelectorAll('details.run')) {
    const index = Number(item.dataset.index);
    if (item.open) expanded.add(index);
    else expanded.delete(index);
  }
  for (const display of displayedRows) {
    const { row, state } = display;
    if (filter !== 'all' && filter !== state) continue;
    if (query && ![row.name, row.groupLabel, translator.group(row.groupLabel), row.groupId,
      sourceDescription(row.fileIndex)]
      .some(value => value != null && String(value).toLowerCase().includes(query))) continue;
    matches.push(display);
  }
  page = Math.max(0, Math.min(page, Math.ceil(matches.length / pageSize) - 1));
  const start = page * pageSize;
  const end = Math.min(matches.length, start + pageSize);
  const items = matches.slice(start, end).map(rowView);
  if (!items.length) items.push(node('p', text('noMatches'), 'empty-message'));
  element('rows').replaceChildren(...items);
  element('range').textContent = text('range', start + 1, end, matches.length);
  element('pages').hidden = matches.length <= pageSize;
  element('prev').disabled = page === 0;
  element('next').disabled = end === matches.length;
  for (const button of document.querySelectorAll('.inbox-state')) {
    button.setAttribute('aria-pressed', String(filter === button.dataset.filter));
  }
}

element('files').addEventListener('change', event => {
  importFiles(event.target.files);
  event.target.value = '';
});
for (const type of ['dragover', 'dragleave', 'drop']) {
  element('drop').addEventListener(type, event => {
    event.preventDefault();
    element('drop').classList.toggle('is-dragged', type === 'dragover');
    if (type === 'drop') importFiles(event.dataTransfer?.files);
  });
}
element('sample').addEventListener('click', () => importFiles(null, true));
element('t3-sample').addEventListener('click', () => importFiles(null, 't3-snapshot'));
element('cancel').addEventListener('click', () => {
  if (!worker) return;
  endImport();
  setStatus(report ? 'cancelExisting' : 'cancelNew');
});
element('clear-inbox').addEventListener('click', () => {
  if (!report || worker) return;
  closeTimeline();
  sourceFiles = null;
  report = null;
  displayedRows = [];
  resetView();
  element('results').hidden = true;
  element('inbox-sources').hidden = true;
  for (const key of ['files', 'runs', 'unreadable']) element('count-' + key).textContent = '0';
  updateSelection();
  updateImportControls();
  setStatus('cleared');
  element('files').focus();
});
element('search').addEventListener('input', () => { page = 0; renderRows(); });
element('filter').addEventListener('change', () => { page = 0; renderRows(); });
element('prev').addEventListener('click', () => { page--; renderRows(); });
element('next').addEventListener('click', () => { page++; renderRows(); });
for (const button of document.querySelectorAll('.inbox-state')) {
  button.addEventListener('click', () => {
    const filter = element('filter');
    filter.value = filter.value === button.dataset.filter ? 'all' : button.dataset.filter;
    page = 0;
    renderRows();
  });
}

function applyLanguage(value) {
  language = value === 'zh-CN' ? 'zh-CN' : 'en';
  translator = collectionTranslator(language);
  document.documentElement.lang = language;
  document.title = text('title') + ' · Agent Trace Workbench';
  element('language').value = language;
  for (const item of document.querySelectorAll('[data-text]')) item.textContent = text(item.dataset.text);
  for (const item of document.querySelectorAll('[data-label]')) item.setAttribute('aria-label', text(item.dataset.label));
  for (const item of document.querySelectorAll('[data-placeholder]')) item.placeholder = text(item.dataset.placeholder);
  updateImportControls();
  if (status[0] === 'reviewed') element('status').textContent = showReviewStatus();
  else setStatus(...status);
  if (report) {
    renderSources(true);
    renderOverview();
    renderRows();
  }
  if (timelineRow) {
    element('timeline-group').textContent = timelineGroup(timelineRow);
    if (detailPage) renderTimeline(detailPage);
    else if (timelineStatus) element('timeline-status').textContent = text(timelineStatus);
  }
}

const languageKey = 'run-inbox-language';
let startingLanguage = /^zh(?:-|$)/i.test(navigator.language) ? 'zh-CN' : 'en';
try {
  startingLanguage = localStorage.getItem(languageKey) ?? startingLanguage;
} catch {
  // Some browsers restrict storage for local files. The switch still works per tab.
}
applyLanguage(startingLanguage);
element('language').addEventListener('change', event => {
  applyLanguage(event.target.value);
  try { localStorage.setItem(languageKey, language); } catch { /* Local files may restrict storage. */ }
});
