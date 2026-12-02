import { readTraceStream } from '/src/capture-reader.mjs';
import { createRunCollection, MAX_COLLECTION_FILES } from '/src/collection.mjs';
import { createRunTimeline } from '/src/run-timeline.mjs';
import { COLLECTION_SAMPLES, T3_SAMPLE } from './collection-catalog.mjs';
import { readCollectionSample } from './collection-resources.mjs';

let readPage;

async function readOne(input, demo) {
  if (!demo) return readTraceStream(input.stream(), { size: input.size });
  const { stream, size } = await readCollectionSample(input);
  return readTraceStream(stream, { size });
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'inspect' || data.type === 'page') {
      if (data.type === 'inspect') {
        const input = data.demo ? COLLECTION_SAMPLES[data.fileIndex] : data.file;
        if (!input) throw new Error('Capture unavailable');
        readPage = createRunTimeline(await readOne(input, data.demo), data.groupId);
      }
      self.postMessage({ type: 'timeline', view: readPage(data.page) });
      return;
    }
    const inputs = data.demo === 't3-snapshot' ? [T3_SAMPLE] : data.demo ? COLLECTION_SAMPLES : data.files;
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
