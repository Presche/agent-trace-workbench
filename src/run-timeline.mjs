import { summarizeRun } from './review.mjs';

export const TIMELINE_PAGE_SIZE = 40;

function compactStep(step, index) {
  // Capture readers generate the display label and state. Raw payloads, IDs and
  // unselected details stay out of the worker response and CLI output.
  const result = { number: index + 1, label: step.label, state: step.state };
  const line = step.endLine ?? step.line;
  if (Number.isSafeInteger(line) && line > 0) result.line = line;
  if (Number.isSafeInteger(step.details?.exitCode)) result.exitCode = step.details.exitCode;
  return result;
}

function pager(steps, firstFailureNumber) {
  const totalSteps = steps.length;
  const pageCount = Math.max(1, Math.ceil(totalSteps / TIMELINE_PAGE_SIZE));
  const defaultPage = Math.ceil((firstFailureNumber ?? 1) / TIMELINE_PAGE_SIZE);
  return (page = defaultPage) => {
    if (!Number.isSafeInteger(page) || page < 1 || page > pageCount) {
      throw new RangeError('Choose a page between 1 and ' + pageCount + '.');
    }
    const start = (page - 1) * TIMELINE_PAGE_SIZE;
    return { page, pageCount, totalSteps, firstFailureNumber,
      steps: steps.slice(start, start + TIMELINE_PAGE_SIZE) };
  };
}

// The pager retains only display records from the selected normalized group.
export function assertTimelineAvailable(trace) {
  if (trace?.format === 't3-snapshot') throw new Error('Step timeline unavailable for a T3 Code thread snapshot.');
}

export function createRunTimeline(trace, groupId) {
  assertTimelineAvailable(trace);
  const group = typeof groupId === 'string' && groupId.length > 0 && Array.isArray(trace?.groups)
    ? trace.groups.find(candidate => candidate?.id === groupId) : undefined;
  if (!Array.isArray(group?.steps)) throw new Error('The selected run group is unavailable.');
  const { firstFailure } = summarizeRun(trace.format, group);
  const firstFailureNumber = firstFailure
    ? group.steps.findIndex(step => step.id === firstFailure.id) + 1 : null;
  return pager(group.steps.map(compactStep), firstFailureNumber);
}

export function readRunTimeline(trace, groupId, page) {
  return createRunTimeline(trace, groupId)(page);
}
