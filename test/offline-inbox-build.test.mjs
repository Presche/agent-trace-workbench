import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { on } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { Worker } from 'node:worker_threads';
import { COLLECTION_SAMPLE_FILES, COLLECTION_SAMPLES, T3_SAMPLE } from '../public/collection-catalog.mjs';
import { buildOfflineInbox } from '../scripts/build-offline-inbox.mjs';
import { readTraceStream } from '../src/capture-reader.mjs';
import { collectRuns, MAX_COLLECTION_FILES, MAX_COLLECTION_GROUPS } from '../src/collection.mjs';
import { readRunTimeline } from '../src/run-timeline.mjs';

const root = new URL('../', import.meta.url);
const artifact = new URL('offline/run-inbox.html', root);

test('the checked-in inbox matches a fresh build and passes the command-line freshness check', async () => {
  assert.deepEqual(await readFile(artifact), Buffer.from(await buildOfflineInbox(), 'utf8'));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('scripts/build-offline-inbox.mjs', root)), '--check'],
    { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('the portable file authorizes exactly its inline entry, style and Blob workers', async () => {
  const html = await readFile(artifact, 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  const withoutScript = html.replace(scripts[0][0], '');
  const styles = [...withoutScript.matchAll(/<style>([\s\S]*?)<\/style>/gi)];
  assert.equal(styles.length, 1);
  assert.doesNotThrow(() => new Script(scripts[0][1]));
  const hash = value => "'sha256-" + createHash('sha256').update(value).digest('base64') + "'";
  const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)[1];
  assert.deepEqual(new Set(policy.split('; ')), new Set([
    "default-src 'none'", 'script-src ' + hash(scripts[0][1]), 'style-src ' + hash(styles[0][1]),
    'worker-src blob:', "connect-src 'none'", "base-uri 'none'", "form-action 'none'",
  ]));
  const markup = withoutScript.replace(styles[0][0], '');
  assert.doesNotMatch(markup, /<(?:script|link|iframe|object|embed|base)\b|\s(?:src|srcset|on\w+)\s*=/i);
  for (const [, target] of markup.matchAll(/href="([^"]+)"/g)) {
    assert.ok(target.startsWith('#') && markup.includes('id="' + target.slice(1) + '"'), target);
  }
});

test('the shipped worker matches the source readers for every built-in sample and its timelines', { timeout: 15_000 }, async t => {
  const html = await readFile(artifact, 'utf8');
  const workerSource = JSON.parse(html.match(/^const workerSource = (.*);$/m)[1]);
  const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent([
    "import { parentPort } from 'node:worker_threads';",
    'globalThis.self = { postMessage: value => parentPort.postMessage(value) };',
    workerSource,
    "parentPort.on('message', data => self.onmessage({ data }));",
  ].join('\n'))));
  t.after(() => worker.terminate());
  async function request(payload) {
    const messages = on(worker, 'message');
    try {
      worker.postMessage(payload);
      for await (const [message] of messages) {
        if (message.type !== 'progress') return message;
      }
    } finally {
      await messages.return();
    }
  }
  assert.deepEqual(new Set([...COLLECTION_SAMPLES, T3_SAMPLE]), new Set(Object.keys(COLLECTION_SAMPLE_FILES)));
  for (const [demo, names] of [[true, COLLECTION_SAMPLES], ['t3-snapshot', [T3_SAMPLE]]]) {
    const items = [];
    for (const name of names) {
      const bytes = await readFile(new URL(COLLECTION_SAMPLE_FILES[name], root));
      items.push({ name, trace: await readTraceStream([bytes], { size: bytes.length }) });
    }
    const report = collectRuns(items);
    assert.deepEqual(await request({ demo }), { type: 'loaded', report });
    for (const { fileIndex, groupId, summary } of report.rows) {
      if (summary?.format === 't3-snapshot' || groupId == null) continue;
      const view = readRunTimeline(items[fileIndex].trace, groupId);
      assert.deepEqual(await request({ type: 'inspect', demo, fileIndex, groupId }), { type: 'timeline', view });
    }
  }

  const bytes = await readFile(new URL('fixtures/codex-baseline.jsonl', root));
  const file = new Blob([bytes]);
  // Only one file can be added, and the earlier batch used the whole group budget.
  const previousCounts = { files: MAX_COLLECTION_FILES - 1, runs: MAX_COLLECTION_GROUPS };
  assert.deepEqual(await request({ files: [file, file], previousCounts }), { type: 'failed' });
  const response = await request({ files: [file], previousCounts });
  assert.equal(response.type, 'loaded');
  assert.deepEqual(response.report.counts, { files: 1, runs: 0, attention: 0, other: 0, unreadable: 1 });
  assert.deepEqual(response.report.rows.map(row => [row.fileIndex, row.reason]), [[0, 'group-limit']]);
});
