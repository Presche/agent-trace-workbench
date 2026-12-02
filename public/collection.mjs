import { classifyRun, selectReportRows, MAX_COLLECTION_FILES, MAX_COLLECTION_GROUPS } from '/src/collection.mjs';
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
  element('cancel').hidden = true;
}

function importFiles(inputs, demo = false) {
  if (!demo && !inputs?.length) return;
  if (!demo && inputs.length > MAX_COLLECTION_FILES) {
    endImport();
    setStatus('tooMany', true, MAX_COLLECTION_FILES);
    return;
  }
  endImport();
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
    element('cancel').hidden = false;
    setStatus(demo ? 'loadingDemo' : 'loadingFiles');
    current.onerror = failed;
    current.onmessageerror = failed;
    current.onmessage = ({ data }) => {
      if (worker !== current) return;
      if (data.type === 'progress') {
        setStatus('readingFile', false, data.index + 1, data.total);
      } else if (data.type === 'loaded') {
        endImport();
        closeTimeline();
        sourceFiles = selectedFiles;
        report = data.report;
        displayedRows = report.rows.map((row, index) => ({ row, index, state: classifyRun(row.summary) }))
          .sort((a, b) => stateOrder.get(a.state) - stateOrder.get(b.state));
        selected.clear();
        element('search').value = '';
        element('filter').value = 'all';
        page = 0;
        element('results').hidden = false;
        renderOverview();
        renderRows();
        status = ['reviewed', false];
        element('status').textContent = showReviewStatus();
        element('status').classList.remove('status-error');
      } else if (data.type === 'failed') failed();
    };
    current.postMessage(demo ? { demo } : { files: selectedFiles });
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

function openTimeline(row) {
  stopTimeline();
  timelineRow = row;
  const dialog = element('timeline');
  element('timeline-title').textContent = row.name;
  element('timeline-group').textContent = translator.group(row.groupLabel) + ' · ' + row.groupId;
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

function rowView({ row, index, state }, open) {
  const item = node('details', null, 'run');
  item.dataset.index = index;
  item.dataset.state = state;
  item.open = open;
  const heading = node('summary');
  const name = node('span', row.name, 'run-name');
  name.append(node('small', translator.group(row.groupLabel)));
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
  item.addEventListener('toggle', fill);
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

function renderRows(keepOpen = false) {
  if (!report) return;
  const query = element('search').value.trim().toLowerCase();
  const filter = element('filter').value;
  const matches = [];
  const open = new Set(keepOpen ? [...element('rows').querySelectorAll('details[open]')].map(row => Number(row.dataset.index)) : []);
  for (const display of displayedRows) {
    const { row, state } = display;
    if (filter !== 'all' && filter !== state) continue;
    if (query && ![row.name, row.groupLabel, translator.group(row.groupLabel), row.groupId]
      .some(value => value != null && String(value).toLowerCase().includes(query))) continue;
    matches.push(display);
  }
  page = Math.max(0, Math.min(page, Math.ceil(matches.length / pageSize) - 1));
  const start = page * pageSize;
  const end = Math.min(matches.length, start + pageSize);
  const items = matches.slice(start, end).map(display => rowView(display, open.has(display.index)));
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
  endImport();
  setStatus(report ? 'cancelExisting' : 'cancelNew');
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
  if (status[0] === 'reviewed') element('status').textContent = showReviewStatus();
  else setStatus(...status);
  if (report) {
    renderOverview();
    renderRows(true);
  }
  if (timelineRow) {
    element('timeline-group').textContent = translator.group(timelineRow.groupLabel) + ' · ' + timelineRow.groupId;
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
