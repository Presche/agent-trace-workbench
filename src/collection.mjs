import { summarizeRun } from './review.mjs';

export const MAX_COLLECTION_FILES = 32;
export const MAX_COLLECTION_GROUPS = 20_000;
const limitMessage = 'Select up to 32 capture files.';
const formats = new Set(['codex', 'codex-history', 'acp', 'otlp', 't3-snapshot']);
const ordinaryOutcomes = new Set(['finished', 'observed', 'snapshot']);

function displayName(name, index) {
  const leaf = typeof name === 'string' ? name.split(/[\\/]/).at(-1) : '';
  const safe = leaf.replace(/^[a-z]:/i, '').replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '\ufffd');
  return !safe || safe === '.' || safe === '..' ? 'Capture ' + (index + 1) : safe;
}

// Accept normalized traces from the capture readers. Retain only the same bounded
// evidence summary used by the single-run review, including its redacted display labels.
export function createRunCollection() {
  const counts = { files: 0, runs: 0, attention: 0, other: 0, unreadable: 0 };
  const failures = [], attention = [], unreadable = [], other = [];

  function add(item) {
    if (counts.files >= MAX_COLLECTION_FILES) throw new RangeError(limitMessage);
    const fileIndex = counts.files++;
    const name = displayName(item?.name, fileIndex);
    const trace = item?.trace;
    const groups = trace?.groups;
    const usable = !item?.error && formats.has(trace?.format) && Array.isArray(groups) && groups.length > 0;
    const overLimit = usable && groups.length > MAX_COLLECTION_GROUPS - counts.runs;
    let fileNotice = !usable || overLimit;
    if (usable && !overLimit) {
      const diagnostics = Array.isArray(trace.diagnostics) ? trace.diagnostics : [];
      // Current readers attach parser diagnostics to the capture. A file-level error
      // cannot identify a particular group when there is more than one.
      const scoped = groups.length === 1 ? diagnostics : [];
      if (groups.length > 1 && diagnostics.some(note => note?.severity === 'error' || note?.code === 'history_truncated')) {
        fileNotice = true;
      }
      for (const group of groups) {
        if (typeof group?.id !== 'string' || typeof group.label !== 'string' || !Array.isArray(group.steps)) {
          fileNotice = true;
          continue;
        }
        let summary;
        try {
          summary = summarizeRun(trace.format, group, scoped);
        } catch {
          fileNotice = true;
          continue;
        }
        const category = ordinaryOutcomes.has(summary.outcome) && summary.counts.pending === 0 ? 'other' : 'attention';
        const row = { fileIndex, name, groupId: group.id, groupLabel: group.label, category, summary };
        if (category === 'other') other.push(row);
        else if (summary.counts.failed > 0 || summary.outcome === 'snapshotError') failures.push(row);
        else attention.push(row);
        counts.runs++;
        counts[category]++;
      }
    }
    if (fileNotice) {
      const row = { fileIndex, name, groupId: null, groupLabel: 'Capture could not be reviewed',
        category: 'unreadable', summary: null };
      if (overLimit) {
        row.groupLabel = 'Collection group limit reached; review this file separately.';
        row.reason = 'group-limit';
      }
      unreadable.push(row);
      counts.unreadable++;
    }
  }

  function finish() {
    return { counts: { ...counts }, rows: failures.concat(attention, unreadable, other) };
  }

  return { add, finish };
}

export function collectRuns(items) {
  if (items.length > MAX_COLLECTION_FILES) throw new RangeError(limitMessage);
  const collection = createRunCollection();
  for (const item of items) collection.add(item);
  return collection.finish();
}
