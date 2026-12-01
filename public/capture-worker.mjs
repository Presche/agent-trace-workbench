import { readTraceStream } from '/src/capture-reader.mjs';

self.onmessage = async ({ data: file }) => {
  try {
    let lastUpdate = 0;
    const trace = await readTraceStream(file.stream(), {
      size: file.size,
      onProgress({ bytesRead }) {
        const time = performance.now();
        if (bytesRead < file.size && time - lastUpdate < 100) return;
        lastUpdate = time;
        self.postMessage({ type: 'progress', bytesRead });
      },
    });
    self.postMessage({ type: 'loaded', trace });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to read the capture.';
    self.postMessage({ type: 'failed', message });
  }
};
