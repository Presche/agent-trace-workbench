import { MAX_COLLECTION_FILES, MAX_COLLECTION_GROUPS } from '/src/collection.mjs';
import { formatHandoff } from '/src/review.mjs';

const element = id => document.getElementById(id);
const pageSize = 40;
let worker = null;
let report = null;
let page = 0;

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
    current.postMessage(demo ? { demo: true } : { files: Array.from(inputs) });
  } catch {
    if (current) failed();
    else setStatus('Could not open the local reader. Reload this page and try again.', true);
  }
}

function addEvidence(list, title, step, className) {
  const detail = node('dd', step ? step.label : 'None recorded', className);
  if (step?.line != null) detail.append(node('span', 'Line ' + step.line, 'review-location'));
  if (step?.exitCode != null) detail.append(node('span', 'Exit code ' + step.exitCode, 'review-location'));
  list.append(node('dt', title), detail);
}

function download(markdown, row, index) {
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
  const anchor = node('a');
  // Stable numeric suffix distinguishes groups from the same file.
  const stem = row.name.replace(/\.(?:json|jsonl|ndjson)$/i, '').replace(/[^a-z0-9_-]+/gi, '-').slice(0, 60) || 'capture';
  anchor.download = stem + '-handoff-' + (index + 1) + '.md';
  anchor.href = url;
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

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
        : 'Check that the file contains a supported UTF-8 Codex, ACP or OTLP capture, then import it again.';
      body.append(node('p', row.groupLabel, 'unavailable'), node('p', advice));
    } else {
      const detail = node('dl', null, 'review-evidence');
      addEvidence(detail, 'First observed failure', row.summary.firstFailure, 'first-failure');
      addEvidence(detail, 'Last successful step', row.summary.lastSuccess, 'last-success');
      const markdown = formatHandoff(row.summary);
      const handoff = node('pre', markdown, 'handoff');
      const button = node('button', 'Download Markdown handoff', 'button button-quiet download-handoff');
      button.type = 'button';
      button.addEventListener('click', () => download(markdown, row, index));
      if (row.groupId != null && String(row.groupId) !== row.groupLabel) {
        detail.prepend(node('dt', 'Group ID'), node('dd', String(row.groupId)));
      }
      body.append(detail, handoff, button);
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
element('cancel').addEventListener('click', () => {
  endImport();
  setStatus(report ? 'Import cancelled. Showing the previous collection.' : 'Import cancelled. Choose files to start again.');
});
element('search').addEventListener('input', () => { page = 0; renderRows(); });
element('filter').addEventListener('change', () => { page = 0; renderRows(); });
element('prev').addEventListener('click', () => { page--; renderRows(); });
element('next').addEventListener('click', () => { page++; renderRows(); });
