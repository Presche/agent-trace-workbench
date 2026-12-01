import { MAX_COLLECTION_FILES, MAX_COLLECTION_GROUPS } from '/src/collection.mjs';
import { formatHandoff, snapshotFacts } from '/src/review.mjs';
import { renderInboxReport } from '/src/inbox-report.mjs';

const element = id => document.getElementById(id);
const pageSize = 40;
let worker = null;
let report = null;
let page = 0;
let sourceFiles = null;
let detailWorker = null;
let detailPage = null;
let jumpToFailure = false;

function node(tag, value, className) {
  const item = document.createElement(tag);
  if (value != null) item.textContent = value;
  if (className) item.className = className;
  return item;
}

function setStatus(message, error = false) {
  const status = element('status');
  status.textContent = message;
  status.classList.toggle('status-error', error);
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
    setStatus('Select up to ' + MAX_COLLECTION_FILES + ' files at a time. This selection was not imported.', true);
    return;
  }
  endImport();
  const selectedFiles = demo ? null : Array.from(inputs);
  let current;
  const failed = () => {
    if (worker !== current) return;
    endImport();
    setStatus('Could not finish the import. Choose the files again or try a smaller collection.', true);
  };
  try {
    current = new Worker('/collection-worker.mjs', { type: 'module' });
    worker = current;
    element('cancel').hidden = false;
    setStatus(demo ? 'Opening the sample collection…' : 'Opening the selected captures…');
    current.onerror = failed;
    current.onmessageerror = failed;
    current.onmessage = ({ data }) => {
      if (worker !== current) return;
      if (data.type === 'progress') {
        setStatus('Reading file ' + (data.index + 1) + ' of ' + data.total + '…');
      } else if (data.type === 'loaded') {
        endImport();
        closeTimeline();
        sourceFiles = selectedFiles;
        report = data.report;
        element('search').value = '';
        element('filter').value = 'all';
        page = 0;
        for (const [key, value] of Object.entries(report.counts)) element('count-' + key).textContent = value;
        element('results').hidden = false;
        renderRows();
        const { files, runs, unreadable } = report.counts;
        const limitNote = report.rows.some(row => row.reason === 'group-limit')
          ? ' At least one capture would exceed the ' + MAX_COLLECTION_GROUPS.toLocaleString('en-US') +
            '-group limit. Review skipped files in smaller batches.' : '';
        setStatus('Reviewed ' + files + (files === 1 ? ' file' : ' files') + ' · ' + runs +
          (runs === 1 ? ' run' : ' runs') + (unreadable ? ' · ' + unreadable + ' unreadable.' : '.') + limitNote);
      } else if (data.type === 'failed') failed();
    };
    current.postMessage(demo ? { demo } : { files: selectedFiles });
  } catch {
    if (current) failed();
    else setStatus('Could not open the local reader. Reload this page and try again.', true);
  }
}

function stopTimeline() {
  detailWorker?.terminate();
  detailWorker = null;
  detailPage = null;
}

function closeTimeline() {
  stopTimeline();
  if (element('timeline').open) element('timeline').close();
}

const stateLabels = { ok: 'Successful', error: 'Failed', pending: 'Pending', observed: 'Observed' };

function renderTimeline(view) {
  detailPage = view;
  const list = element('timeline-steps');
  const rows = view.steps.map(step => {
    const row = node('li');
    row.value = step.number;
    row.dataset.step = step.number;
    const title = node('strong', step.label, 'step-label');
    const fields = node('span', null, 'step-fields');
    fields.append(node('span', stateLabels[step.state] || step.state, 'step-state'));
    if (step.line != null) fields.append(node('span', 'Line ' + step.line, 'step-line'));
    if (step.exitCode != null) fields.append(node('span', 'Exit code ' + step.exitCode, 'step-exit'));
    if (step.number === view.firstFailureNumber) {
      row.classList.add('first-failure');
      fields.prepend(node('span', 'First failure', 'failure-mark'));
    }
    row.append(title, fields);
    return row;
  });
  list.replaceChildren(...rows);
  list.hidden = !rows.length;
  list.scrollTop = 0;
  element('timeline-status').textContent = rows.length
    ? 'Steps ' + view.steps[0].number + '–' + view.steps.at(-1).number + ' of ' + view.totalSteps +
      ' · Page ' + view.page + ' of ' + view.pageCount
    : 'No steps recorded in this group.';
  element('timeline-prev').disabled = view.page <= 1;
  element('timeline-next').disabled = view.page >= view.pageCount;
  element('timeline-failure').hidden = view.firstFailureNumber == null;
  if (jumpToFailure) list.querySelector('.first-failure')?.scrollIntoView({ block: 'nearest' });
  jumpToFailure = false;
}

function openTimeline(row) {
  stopTimeline();
  const dialog = element('timeline');
  element('timeline-title').textContent = row.name;
  element('timeline-group').textContent = row.groupLabel + ' · ' + row.groupId;
  element('timeline-status').textContent = 'Reading recorded steps…';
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
    element('timeline-status').textContent = 'Could not read this timeline. Close it and import the capture again.';
    element('timeline-steps').replaceChildren();
    element('timeline-steps').hidden = true;
    element('timeline-prev').disabled = true;
    element('timeline-next').disabled = true;
    element('timeline-failure').hidden = true;
  };
  try {
    current = new Worker('/collection-worker.mjs', { type: 'module' });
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
  if (!element('timeline').open) stopTimeline();
});
element('timeline-prev').addEventListener('click', () => navigateTimeline(-1));
element('timeline-next').addEventListener('click', () => navigateTimeline(1));
element('timeline-failure').addEventListener('click', () => navigateTimeline(0));

function addEvidence(list, title, step, className) {
  const detail = node('dd', step ? step.label : 'None recorded', className);
  if (step?.line != null) detail.append(node('span', 'Line ' + step.line, 'review-location'));
  if (step?.exitCode != null) detail.append(node('span', 'Exit code ' + step.exitCode, 'review-location'));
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
}

element('export-report').addEventListener('click', () => {
  if (report) saveFile(renderInboxReport(report), 'run-collection.html', 'text/html;charset=utf-8');
});

function rowView(row, index) {
  const item = node('details', null, 'run');
  const heading = node('summary');
  const name = node('span', row.name, 'run-name');
  name.append(node('small', row.groupLabel));
  const state = row.summary?.outcomeLabel || (row.reason === 'group-limit' ? 'Skipped file' : 'Unreadable file');
  const tone = row.summary?.outcome || 'invalid';
  heading.append(name, node('span', state, 'review-outcome ' + tone));
  item.append(heading);
  item.addEventListener('toggle', () => {
    if (!item.open || item.querySelector('.run-body')) return;
    const body = node('div', null, 'run-body');
    if (!row.summary) {
      const advice = row.reason === 'group-limit'
        ? 'If this file alone exceeds the limit, export its traces in smaller batches.'
        : 'Check that the file contains a supported UTF-8 Codex, ACP, OTLP or T3 Code capture, then import it again.';
      body.append(node('p', row.groupLabel, 'unavailable'), node('p', advice));
    } else {
      const detail = node('dl', null, 'review-evidence');
      if (row.summary.format === 't3-snapshot') {
        detail.classList.add('snapshot-facts');
        for (const [label, value] of snapshotFacts(row.summary)) detail.append(node('dt', label), node('dd', value));
        body.append(detail);
      } else {
        addEvidence(detail, 'First observed failure', row.summary.firstFailure, 'first-failure');
        addEvidence(detail, 'Last successful step', row.summary.lastSuccess, 'last-success');
        if (row.groupId != null && String(row.groupId) !== row.groupLabel) {
          detail.prepend(node('dt', 'Group ID'), node('dd', String(row.groupId)));
        }
        const inspect = node('button', 'Inspect steps', 'button button-quiet inspect-steps');
        inspect.type = 'button';
        inspect.setAttribute('aria-haspopup', 'dialog');
        inspect.setAttribute('aria-controls', 'timeline');
        inspect.addEventListener('click', () => openTimeline(row));
        body.append(detail, inspect);
      }
      const markdown = formatHandoff(row.summary);
      const handoff = node('pre', markdown, 'handoff');
      const button = node('button', 'Download Markdown handoff', 'button button-quiet download-handoff');
      button.type = 'button';
      button.addEventListener('click', () => download(markdown, row, index));
      body.append(handoff, button);
    }
    item.append(body);
  });
  return item;
}

function renderRows() {
  if (!report) return;
  const query = element('search').value.trim().toLowerCase();
  const filter = element('filter').value;
  const matches = [];
  for (const [index, row] of report.rows.entries()) {
    if (filter !== 'all' && filter !== row.category) continue;
    if (query && ![row.name, row.groupLabel, row.groupId].some(value => value != null && String(value).toLowerCase().includes(query))) continue;
    matches.push(index);
  }
  page = Math.max(0, Math.min(page, Math.ceil(matches.length / pageSize) - 1));
  const start = page * pageSize;
  const end = Math.min(matches.length, start + pageSize);
  const items = matches.slice(start, end).map(index => rowView(report.rows[index], index));
  if (!items.length) items.push(node('p', 'No results match these filters.', 'empty-message'));
  element('rows').replaceChildren(...items);
  element('range').textContent = matches.length ? (start + 1) + '–' + end + ' of ' + matches.length + ' results' : '0 results';
  element('pages').hidden = matches.length <= pageSize;
  element('prev').disabled = page === 0;
  element('next').disabled = end === matches.length;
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
  setStatus(report ? 'Import cancelled. Showing the previous collection.' : 'Import cancelled. Choose files to start again.');
});
element('search').addEventListener('input', () => { page = 0; renderRows(); });
element('filter').addEventListener('change', () => { page = 0; renderRows(); });
element('prev').addEventListener('click', () => { page--; renderRows(); });
element('next').addEventListener('click', () => { page++; renderRows(); });
