import { readTraceStream } from '/src/capture-reader.mjs';
import { createRunCollection, MAX_COLLECTION_FILES } from '/src/collection.mjs';
import { createRunTimeline } from '/src/run-timeline.mjs';

const samples = ['codex-baseline.jsonl', 'acp-candidate.jsonl', 'codex-history-candidate.jsonl'];
let readPage;

async function readOne(input, demo) {
  if (!demo) return readTraceStream(input.stream(), { size: input.size });
  const response = await fetch('/fixtures/' + input, { credentials: 'omit', redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('Sample unavailable');
  return readTraceStream(response.body, { size: Number(response.headers.get('Content-Length')) || undefined });
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'inspect' || data.type === 'page') {
      if (data.type === 'inspect') {
        const input = data.demo ? samples[data.fileIndex] : data.file;
        if (!input) throw new Error('Capture unavailable');
        readPage = createRunTimeline(await readOne(input, data.demo), data.groupId);
      }
      self.postMessage({ type: 'timeline', view: readPage(data.page) });
      return;
    }
    const inputs = data.demo === 't3-snapshot' ? ['t3-thread-snapshot.json'] : data.demo ? samples : data.files;
    if (!Array.isArray(inputs) || !inputs.length || inputs.length > MAX_COLLECTION_FILES) throw new Error('Invalid collection');
    const collection = createRunCollection();
    for (let index = 0; index < inputs.length; index++) {
      const input = inputs[index];
      const name = data.demo ? input : input.name;
      self.postMessage({ type: 'progress', index, total: inputs.length });
      let trace;
      try {
        trace = await readOne(input, data.demo);
      } catch {
        collection.add({ name, error: true });
        continue;
      }
      collection.add({ name, trace });
    }
    self.postMessage({ type: 'loaded', report: collection.finish() });
  } catch {
    self.postMessage({ type: 'failed' });
  }
};
