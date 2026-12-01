import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../src/server.mjs';

async function until(read, description) {
  const end = Date.now() + 15_000;
  do {
    const result = await read();
    if (result) return result;
    await delay(50);
  } while (Date.now() < end);
  throw new Error('Timed out waiting for ' + description);
}

// Capture network events in both the page and its dedicated import workers.
function openBrowser(profile, onEvent) {
  const child = spawn(process.env.PREVIEW_BROWSER, ['--headless=new', '--disable-background-networking',
    '--disable-extensions', '--disable-sync', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'],
    { stdio: 'ignore', windowsHide: true });
  const pending = new Map();
  let sequence = 0, socket, closed;
  const exited = new Promise(resolve => child.once('close', resolve));
  function disconnect(error) {
    if (closed) return;
    closed = error;
    for (const response of pending.values()) response.reject(error);
    pending.clear();
  }
  child.once('error', disconnect);
  child.once('close', (code, signal) => disconnect(new Error('Browser closed (' + (signal ?? code) + ').')));
  const ready = (async () => {
    const endpoint = await until(async () => {
      if (closed) throw closed;
      const file = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
      const [port, path] = file.trim().split(/\r?\n/);
      if (/^\d{1,5}$/.test(port) && /^\/devtools\/browser\/[\w-]+$/.test(path)) return 'ws://127.0.0.1:' + port + path;
    }, 'private browser endpoint');
    socket = new WebSocket(endpoint);
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
    socket.addEventListener('close', () => disconnect(new Error('Browser disconnected.')));
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      const response = pending.get(message.id);
      if (response) {
        pending.delete(message.id);
        if (message.error) response.reject(new Error(message.error.message));
        else response.resolve(message.result);
      } else if (message.method) onEvent(message);
    });
  })();
  async function call(method, params = {}, sessionId) {
    await ready;
    if (closed) throw closed;
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('Timed out: ' + method)); }, 15_000);
      pending.set(id, {
        resolve(value) { clearTimeout(timer); resolve(value); },
        reject(error) { clearTimeout(timer); reject(error); },
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  async function close() {
    if (socket?.readyState === WebSocket.OPEN) {
      await Promise.race([call('Browser.close').catch(() => {}), delay(500)]);
      socket.close();
    }
    if (child.exitCode === null) await Promise.race([exited, delay(1500)]);
    if (child.exitCode === null) { child.kill(); await Promise.race([exited, delay(1500)]); }
  }
  return { call, close };
}

async function createSameNameCaptures(scratch, baseline, canary) {
  const left = join(scratch, 'left'), right = join(scratch, 'right');
  await Promise.all([mkdir(left), mkdir(right)]);
  const name = 'shared.jsonl';
  const lines = [
    { type: 'thread.started', thread_id: 'private-secondary-thread' },
    { type: 'turn.started' },
    ...Array.from({ length: 48 }, (_, index) => ({
      type: 'item.completed',
      item: { id: 'item_' + index, type: 'command_execution', command: canary,
        aggregated_output: canary, status: index === 44 ? 'failed' : 'completed', exit_code: index === 44 ? 17 : 0 },
    })),
    { type: 'turn.completed' },
  ];
  const paths = [join(left, name), join(right, name)];
  await Promise.all([writeFile(paths[0], baseline),
    writeFile(paths[1], baseline.trimEnd() + '\n' + lines.map(line => JSON.stringify(line)).join('\n'))]);
  return paths;
}

async function checkSnapshot({ browser, call, click, evaluate, waitForPage, selectFiles, scratch, healthy, origin }) {
  const canary = 'snapshot-private-canary';
  const snapshot = JSON.parse(await readFile(new URL('../fixtures/t3-thread-snapshot.json', import.meta.url), 'utf8'));
  Object.assign(snapshot.thread, {
    threadId: canary + '-id', title: canary + '-title', worktreePath: '/users/' + canary + '/project',
  });
  snapshot.messages = [{ role: 'user', runId: null, text: canary + '-message' }];
  const file = join(scratch, 'snapshot.json');
  const downloads = join(scratch, 'snapshot-downloads');
  await writeFile(file, JSON.stringify(snapshot));
  await mkdir(downloads);
  await browser.call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  const facts = () => evaluate('Object.fromEntries([...document.querySelectorAll(".snapshot-facts dt")].map(n => [n.textContent,n.nextElementSibling.textContent]))');
  const checkFacts = async () => {
    const values = await facts();
    assert.equal(values['Thread state at export'], 'waiting');
    assert.equal(values['Pending requests'], '1');
  };
  await selectFiles([healthy, file]);
  await waitForPage('document.querySelector("#rows").innerText.includes("snapshot.json") && document.querySelector("#count-runs").textContent === "2"', 'T3 snapshot alongside a Codex session');
  const row = '[...document.querySelectorAll("#rows details")].find(r => r.querySelector("summary").textContent.includes("snapshot.json"))';
  await evaluate(row + '.querySelector("summary").click()');
  await waitForPage('!!document.querySelector("#rows details[open] .snapshot-facts")', 'snapshot details');
  await checkFacts();
  assert.equal(await evaluate(row + '.querySelector(".inspect-steps") === null'), true);
  assert.ok(!(await evaluate('document.querySelector("#rows").innerText')).includes(canary));
  await evaluate(row + '.querySelector(".download-handoff").click()');
  const handoff = await until(async () => {
    const name = (await readdir(downloads)).find(n => n.endsWith('.md'));
    return name && await readFile(join(downloads, name), 'utf8');
  }, 'T3 snapshot handoff');
  assert.match(handoff, /Pending requests: 1/);
  assert.match(handoff, /Thread state at export: waiting/);
  assert.doesNotMatch(handoff, /First observed failure|Last successful step/);
  assert.ok(!handoff.includes(canary));
  await click('#export-report');
  const html = await until(async () => {
    const text = await readFile(join(downloads, 'run-collection.html'), 'utf8').catch(() => '');
    return text.includes('</html>') && text;
  }, 'HTML report containing both formats');
  assert.match(html, /snapshot\.json/);
  assert.match(html, /waiting/);
  assert.match(html, /normal\.jsonl/);
  assert.ok(!html.includes(canary));

  await call('Page.navigate', { url: origin + '/' });
  await waitForPage('document.readyState === "complete" && !!document.querySelector("[data-demo=t3-snapshot]")', 'single-run T3 sample');
  await click('[data-demo=t3-snapshot]');
  await waitForPage('!!document.querySelector("#run-review .snapshot-facts")', 'single-run snapshot facts');
  await checkFacts();
  assert.ok(await evaluate('document.querySelector("#timeline").hidden && document.querySelector("#comparison").hidden'));
}

test('multi-file review filters, downloads handoffs and inspects the exact selected run', {
  skip: !process.env.PREVIEW_BROWSER, timeout: 90_000,
}, async t => {
  const temp = resolve(tmpdir());
  const scratch = await mkdtemp(join(temp, 'collection-browser-'));
  const profile = join(scratch, 'profile'), downloads = join(scratch, 'downloads');
  let browser, server;
  t.after(async () => {
    try { await browser?.close(); } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      assert.equal(dirname(resolve(scratch)), temp);
      await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
  const healthy = join(scratch, 'normal.jsonl'), failed = join(scratch, 'failed.jsonl'), invalid = join(scratch, 'invalid.jsonl');
  const fixture = name => readFile(new URL('../fixtures/codex-' + name + '.jsonl', import.meta.url), 'utf8');
  const canary = 'private-browser-fixture-text';
  await Promise.all([mkdir(profile), mkdir(downloads), writeFile(healthy, await fixture('baseline')),
    writeFile(failed, (await fixture('candidate')).replace('One example check failed.', canary)),
    writeFile(invalid, '{malformed ' + canary)]);
  const sameNameFiles = await createSameNameCaptures(scratch, await fixture('baseline'), canary);

  server = await startServer();
  const origin = 'http://127.0.0.1:' + server.address().port;
  const requests = [], errors = [], serverRequests = [];
  server.on('request', request => serverRequests.push({
    method: request.method, path: request.url,
    hasBody: !!request.headers['transfer-encoding'] || Number(request.headers['content-length']) > 0,
  }));
  browser = openBrowser(profile, ({ method, params }) => {
    if (method === 'Network.requestWillBeSent') requests.push([params.request.method, params.request.url]);
    if (method === 'Network.webSocketCreated') requests.push(['WS', params.url]);
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.text);
    if (method === 'Target.attachedToTarget' && params.waitingForDebugger) {
      (async () => {
        await browser.call('Network.enable', {}, params.sessionId);
        await browser.call('Runtime.enable', {}, params.sessionId);
        await browser.call('Runtime.runIfWaitingForDebugger', {}, params.sessionId);
      })().catch(error => errors.push(error.message));
    }
  });

  const { targetId } = await browser.call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.call('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => browser.call(method, params, sessionId);
  await Promise.all(['Page.enable', 'Runtime.enable', 'Network.enable', 'DOM.enable'].map(method => call(method)));
  await call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  await browser.call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'Evaluation failed');
    return result.result.value;
  }
  const waitForPage = (expression, label) => until(() => evaluate(expression), label);
  await call('Page.navigate', { url: origin + '/collection.html' });
  await waitForPage('document.readyState === "complete" && !!document.querySelector("#sample")', 'collection page');
  await evaluate('document.querySelector("#sample").click()');
  await waitForPage('Number(document.querySelector("#count-files").textContent) === 3 && document.querySelectorAll("#rows details").length >= 3', 'three demo captures');
  const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
  const timelineHas = number => '!!document.querySelector(\'#timeline[open] #timeline-steps > li[data-step="' + number + '"]\')';
  const openSteps = async selector => {
    await click(selector + ' > summary');
    await waitForPage('!!document.querySelector(' + JSON.stringify(selector + ' .inspect-steps') + ')', 'inspect steps button');
    await click(selector + ' .inspect-steps');
  };
  await openSteps('#rows > details:first-child');
  await waitForPage(timelineHas(1), 'sample timeline');
  await click('#timeline-close');
  const samplePaths = new Set(serverRequests.map(request => request.path));

  const { root } = await call('DOM.getDocument');
  const { nodeId } = await call('DOM.querySelector', { nodeId: root.nodeId, selector: '#files' });
  const selectFiles = files => call('DOM.setFileInputFiles', { nodeId, files });
  await selectFiles([healthy, failed]);
  const rows = '[...document.querySelectorAll("#rows details")].filter(x => x.getClientRects().length)';
  await waitForPage(rows + '.length === 2 && document.querySelector("#rows").innerText.includes("failed.jsonl")', 'two selected files');
  assert.equal(await evaluate('document.querySelector("#count-attention").textContent.trim()'), '1');
  assert.equal(await evaluate('document.querySelector("#count-other").textContent.trim()'), '1');
  await evaluate('const search=document.querySelector("#search"); search.value="fAiLeD"; search.dispatchEvent(new Event("input", {bubbles:true}))');
  await waitForPage(rows + '.length === 1 && ' + rows + '[0].innerText.includes("failed.jsonl")', 'filename filter');
  await evaluate('const filter=document.querySelector("#filter"); filter.value="other"; filter.dispatchEvent(new Event("change"))');
  assert.equal(await evaluate(rows + '.length'), 0);
  await evaluate('filter.value="attention"; filter.dispatchEvent(new Event("change"))');
  assert.equal(await evaluate(rows + '.length'), 1);
  await evaluate(rows + '[0].querySelector("summary").click()');
  await waitForPage('!!document.querySelector("#rows details[open] .handoff")', 'selected handoff');
  const handoff = await evaluate(rows + '[0].querySelector(".handoff").textContent');
  assert.match(handoff, /First observed failure/);
  assert.match(handoff, /exit code 1/);
  assert.ok(!handoff.includes(canary));
  assert.ok(!handoff.includes(scratch));
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth && innerWidth === 390'), true);
  await evaluate(rows + '[0].querySelector(".download-handoff").click()');
  const markdown = () => readdir(downloads).then(names => names.filter(name => name.endsWith('.md')));
  const filename = await until(async () => (await markdown())[0], 'Markdown download');
  assert.equal((await readFile(join(downloads, filename), 'utf8')).trim(), handoff.trim());
  await click('#export-report');
  const exported = await until(async () => {
    const html = await readFile(join(downloads, 'run-collection.html'), 'utf8').catch(() => '');
    return html.includes('</html>') && html;
  }, 'complete collection report');
  assert.match(exported, /failed\.jsonl/);
  assert.match(exported, /normal\.jsonl/);
  assert.ok(!exported.includes(canary) && !exported.includes(scratch) && !exported.includes('npm test'));
  await evaluate('search.value=""; search.dispatchEvent(new Event("input", {bubbles:true}))');

  await selectFiles(sameNameFiles);
  await waitForPage(rows + '.length === 3 && document.querySelector("#rows").innerText.includes("shared.jsonl")', 'three runs from two identically named files');
  await evaluate('filter.value="attention"; filter.dispatchEvent(new Event("change"))');
  assert.equal(await evaluate(rows + '.length'), 1);
  await openSteps('#rows > details:first-child');
  await waitForPage(timelineHas(46), 'page containing first failed command in the second file and thread');
  assert.equal(await evaluate('document.querySelector("#timeline-title").textContent.includes("shared.jsonl")'), true);
  assert.match(await evaluate('document.querySelector("#timeline-group").textContent'), /Thread 2/i);
  assert.equal(await evaluate('document.querySelector("#timeline-steps > .first-failure").dataset.step'), '46');
  assert.match(await evaluate('document.querySelector("#timeline-steps > .first-failure .step-exit").textContent'), /\b17\b/);
  assert.match(await evaluate('document.querySelector("#timeline-steps > .first-failure .step-line").textContent'), /\b54\b/);
  assert.ok(!(await evaluate('document.querySelector("#timeline").textContent')).includes(canary));
  assert.equal(await evaluate('document.querySelector("#timeline").scrollWidth <= document.querySelector("#timeline").clientWidth'), true);
  await click('#timeline-prev');
  await waitForPage(timelineHas(1), 'first page of timeline');
  assert.equal(await evaluate('document.querySelectorAll("#timeline-steps > li").length'), 40);
  await click('#timeline-next');
  await waitForPage(timelineHas(46), 'next page of timeline');
  await click('#timeline-prev');
  await waitForPage(timelineHas(1), 'first page before jumping');
  await click('#timeline-failure');
  await waitForPage(timelineHas(46), 'jump to first failure across pages');
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitForPage('!document.querySelector("#timeline").open', 'dismiss timeline');

  // Cancel from the actual file input's change event, before this replacement worker returns.
  await evaluate('document.querySelector("#files").addEventListener("change", () => document.querySelector("#cancel").click(), { once: true })');
  await selectFiles([invalid]);
  await waitForPage('document.querySelector("#status").textContent.includes("cancelled")', 'cancel replacement');
  await click('#rows details[open] .inspect-steps');
  await waitForPage(timelineHas(46), 'same selected file is still available after cancellation');
  await click('#timeline-close');

  await selectFiles([invalid]);
  await waitForPage('Number(document.querySelector("#count-unreadable").textContent) === 1 && document.querySelector("#rows").innerText.includes("invalid.jsonl")', 'unreadable capture');
  await evaluate(rows + '[0].querySelector("summary").click()');
  await waitForPage('!!document.querySelector("#rows details[open] .unavailable")', 'unreadable file details');
  assert.equal(await evaluate('document.querySelectorAll("#rows .download-handoff:not(:disabled)").length'), 0);
  assert.equal(await evaluate('document.querySelectorAll("#rows .inspect-steps").length'), 0);
  assert.deepEqual(await markdown(), [filename]);

  assert.deepEqual(errors, []);
  assert.ok(samplePaths.has('/collection-worker.mjs'));
  assert.ok(requests.some(([, url]) => url === origin + '/collection.html'));
  assert.ok(requests.some(([, url]) => url === origin + '/fixtures/codex-baseline.jsonl'));
  for (const { method, path, hasBody } of serverRequests) {
    assert.equal(method, 'GET');
    assert.equal(hasBody, false);
    assert.ok(samplePaths.has(path), 'Local capture import requested unexpected URL ' + path);
    assert.ok(!path.includes('?') && !path.includes(canary));
  }
  const beforeSnapshot = serverRequests.length;
  await checkSnapshot({ browser, call, click, evaluate, waitForPage, selectFiles, scratch, healthy, origin });
  assert.deepEqual(errors, []);
  for (const request of serverRequests.slice(beforeSnapshot)) {
    assert.equal(request.method, 'GET');
    assert.equal(request.hasBody, false);
    assert.ok(!request.path.includes('?') && !request.path.includes('snapshot-private-canary'));
  }
  for (const [method, url] of requests.filter(([, url]) => /^(?:https?|wss?):/.test(url))) {
    assert.deepEqual([method, new URL(url).origin], ['GET', origin]);
  }
});
