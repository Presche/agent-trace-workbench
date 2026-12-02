import { COLLECTION_SAMPLE_FILES } from './collection-catalog.mjs';

export function createCollectionWorker() {
  return new Worker('/collection-worker.mjs', { type: 'module' });
}

export async function readCollectionSample(name) {
  if (!Object.hasOwn(COLLECTION_SAMPLE_FILES, name)) throw new Error('Unknown sample.');
  const response = await fetch('/fixtures/' + name, { credentials: 'omit', redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('Sample unavailable.');
  return { stream: response.body, size: Number(response.headers.get('Content-Length')) || undefined };
}
