import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { startServer } from '../src/server.mjs';

async function until(read, description, timeout = 15_000) {
  const end = Date.now() + timeout;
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
    }, 'private browser endpoint', 30_000);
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

function monitoredBrowser(profile) {
  const requests = [], errors = [], workers = [];
  const browser = openBrowser(profile, ({ method, params }) => {
    if (method === 'Network.requestWillBeSent') requests.push([params.request.method, params.request.url]);
    if (method === 'Network.webSocketCreated') requests.push(['WS', params.url]);
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.text);
    if (method === 'Target.attachedToTarget' && params.waitingForDebugger) {
      (async () => {
        await browser.call('Network.enable', {}, params.sessionId);
        await browser.call('Runtime.enable', {}, params.sessionId);
        if (params.targetInfo.type === 'worker') workers.push(params.targetInfo.url);
        await browser.call('Runtime.runIfWaitingForDebugger', {}, params.sessionId);
      })().catch(error => errors.push(error.message));
    }
  });
  return { browser, requests, errors, workers };
}

async function attachPage(browser, downloads, locale = 'en-US') {
  const { targetId } = await browser.call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.call('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => browser.call(method, params, sessionId);
  await Promise.all(['Page.enable', 'Runtime.enable', 'Network.enable', 'DOM.enable'].map(method => call(method)));
  await call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  await call('Page.addScriptToEvaluateOnNewDocument', {
    source: 'Object.defineProperty(navigator, "language", { value: ' + JSON.stringify(locale) + ' });' +
      'Object.defineProperty(navigator, "languages", { value: [' + JSON.stringify(locale) + '] });',
  });
  await browser.call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'Evaluation failed');
    return result.result.value;
  }
  const waitForPage = (expression, label) => until(() => evaluate(expression), label);
  const click = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
  return { call, evaluate, waitForPage, click };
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

async function createTriageCaptures(scratch, canary) {
  const readFixture = name => readFile(new URL('../fixtures/' + name, import.meta.url), 'utf8');
  const baseline = await readFixture('codex-baseline.jsonl');
  const snapshot = JSON.parse(await readFixture('t3-thread-snapshot.json'));
  snapshot.thread.title = canary + '-title';
  snapshot.thread.worktreePath = '/local/' + canary;
  snapshot.messages = [{ role: 'user', runId: null, text: canary + '-question' }];
  const entries = [
    ['finished.jsonl', baseline],
    ['needs-fix.jsonl', (await readFixture('codex-candidate.jsonl')).replaceAll('npm test', canary)],
    ['recording-ended.jsonl', baseline.trimEnd().split('\n').slice(0, -1).join('\n')],
    ['needs-response.json', JSON.stringify(snapshot)],
    ['was-working.json', JSON.stringify({
      ...snapshot, thread: { ...snapshot.thread, status: 'running', pendingRequestCount: 0 },
    })],
  ];
  return Promise.all(entries.map(async ([name, content]) => {
    const file = join(scratch, name);
    await writeFile(file, content);
    return file;
  }));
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

async function changeSelect(evaluate, selector, value) {
  await evaluate('(() => { const select = document.querySelector(' + JSON.stringify(selector) +
    '); select.value = ' + JSON.stringify(value) + '; select.dispatchEvent(new Event("change", { bubbles: true })); })()');
}

async function setBrowserFiles(call, files, selector = '#files') {
  const { root } = await call('DOM.getDocument');
  const { nodeId } = await call('DOM.querySelector', { nodeId: root.nodeId, selector });
  await call('DOM.setFileInputFiles', { nodeId, files });
}

async function checkBilingualTriage({ click, evaluate, waitForPage, selectFiles, scratch, downloads }) {
  const canary = 'private-bilingual-triage';
  await selectFiles(await createTriageCaptures(scratch, canary));
  await waitForPage('document.querySelector("#count-runs").textContent === "5"', 'mixed captured run states');
  assert.equal(await evaluate('document.querySelector("#export-selected").disabled'), true);
  const rowsText = () => evaluate('document.querySelector("#rows").innerText');
  const actionHeadings = await evaluate('[...document.querySelectorAll("#rows details > summary")].slice(0, 2).map(node => node.textContent)');
  assert.match(actionHeadings[0], /needs-fix\.jsonl/);
  assert.match(actionHeadings[1], /needs-response\.json/);
  const categories = [
    ['failed', 'needs-fix.jsonl'],
    ['finished', 'finished.jsonl'],
    ['unclear', 'recording-ended.jsonl'],
    ['recorded-active', 'was-working.json'],
    ['waiting', 'needs-response.json'],
  ];
  for (const [category, filename] of categories) {
    await changeSelect(evaluate, '#filter', category);
    const headings = await evaluate('[...document.querySelectorAll("#rows details > summary")].map(node => node.textContent)');
    assert.equal(headings.length, 1, category + ' should isolate a single run');
    assert.ok(headings[0].includes(filename), category + ': ' + headings[0]);
  }

  await click('#rows details > summary');
  await waitForPage('!!document.querySelector("#rows details[open] input.share-run")', 'waiting run details and sharing control');
  assert.match(await rowsText(), /Pending requests/);
  await click('#rows details[open] input.share-run');
  await changeSelect(evaluate, '#language', 'zh-CN');
  await waitForPage('document.documentElement.lang === "zh-CN"', 'Chinese selected during review');
  assert.match(await evaluate('document.querySelector("h1").textContent'), /[\u3400-\u9FFF]/u);
  assert.equal(await evaluate('document.querySelector("#filter").value'), 'waiting');
  assert.equal(await evaluate('document.querySelector("#rows details[open] input.share-run").checked'), true);
  assert.match(await evaluate('document.querySelector("#selected-count").textContent'), /已选\s*1\s*条/u);
  assert.match(await rowsText(), /待处理请求\s*1/u);
  assert.match(await rowsText(), /等待中/u);
  assert.doesNotMatch(await rowsText(), /Pending requests/);
  assert.ok(!(await rowsText()).includes(canary));
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);

  // Filter to a different run. Only the explicitly checked run goes into the downloaded report.
  await click('[data-filter=recorded-active]');
  assert.equal(await evaluate('document.querySelector("[data-filter=recorded-active]").getAttribute("aria-pressed")'), 'true');
  assert.match(await rowsText(), /was-working\.json/);
  assert.doesNotMatch(await rowsText(), /needs-response\.json/);
  assert.equal(await evaluate('document.querySelector("#export-selected").disabled'), false);
  await click('#export-selected');
  const report = await until(async () => {
    const html = await readFile(join(downloads, 'selected-runs.html'), 'utf8').catch(() => '');
    return html.includes('</html>') && html;
  }, 'selected-run report');
  assert.match(report, /<html lang="zh-CN">/);
  assert.match(report, /<dt>运行<\/dt><dd>1<\/dd>/u);
  assert.equal([...report.matchAll(/<details[\s>]/g)].length, 1);
  assert.match(report, /needs-response\.json/);
  for (const [, name] of categories.filter(([name]) => name !== 'waiting')) assert.ok(!report.includes(name));
  assert.ok(!report.includes(canary) && !report.includes(scratch));

  await changeSelect(evaluate, '#filter', 'failed');
  await click('#rows details > summary');
  await waitForPage('!!document.querySelector("#rows details[open] .inspect-steps")', 'Chinese timeline control');
  await click('#rows details[open] .inspect-steps');
  await waitForPage('!!document.querySelector("#timeline[open] .first-failure")', 'Chinese failure evidence');
  assert.match(await evaluate('document.querySelector("#timeline .first-failure").textContent'), /首次失败.*退出码\s*1/su);
  await click('#timeline-close');
  await changeSelect(evaluate, '#filter', 'recorded-active');
  await changeSelect(evaluate, '#language', 'en');
  assert.equal(await evaluate('document.documentElement.lang'), 'en');
  assert.equal(await evaluate('document.querySelector("#filter").value'), 'recorded-active');
  await click('#clear-inbox');
  await click('#sample');
  await waitForPage('document.querySelector("#count-runs").textContent === "3"', 'fresh sample collection');
  assert.equal(await evaluate('document.querySelector("#export-selected").disabled'), true);
}

async function checkT3ProjectList({ click, evaluate, waitForPage, selectFiles, scratch }) {
  const list = JSON.parse(await readFile(new URL('../fixtures/t3-thread-list.json', import.meta.url), 'utf8'));
  const canary = 'private-t3-project-list';
  for (const [index, thread] of list.entries()) {
    thread.threadId = canary + '-thread-' + index;
    thread.projectId = canary + '-project';
    thread.title = canary + '-title';
    thread.link = 'https://example.invalid/' + canary;
  }
  const path = join(scratch, 't3-project.json');
  await writeFile(path, JSON.stringify(list));
  await changeSelect(evaluate, '#language', 'zh-CN');
  await selectFiles([path]);
  await waitForPage('document.querySelector("#count-runs").textContent === "4"', 'four threads from one T3 project capture');
  assert.equal(await evaluate('document.querySelector("#count-files").textContent'), '1');
  const labels = await evaluate('[...document.querySelectorAll("#rows details > summary .run-name small")].map(node => node.textContent)');
  assert.deepEqual(labels, ['T3 线程 3', 'T3 线程 2', 'T3 线程 1', 'T3 线程 4']);
  await click('[data-filter=waiting]');
  assert.equal(await evaluate('document.querySelectorAll("#rows details").length'), 1);
  await click('#rows details > summary');
  await waitForPage('!!document.querySelector(".snapshot-facts")', 'waiting thread details');
  const facts = await evaluate('Object.fromEntries([...document.querySelectorAll(".snapshot-facts dt")].map(node => [node.textContent, node.nextElementSibling.textContent]))');
  assert.equal(facts['待处理请求'], '未知');
  assert.ok(Object.values(facts).includes('等待中'));
  assert.ok(Object.values(facts).includes('5'));
  assert.equal(await evaluate('document.querySelector("#rows .inspect-steps") === null'), true);
  const display = await evaluate('document.body.innerText');
  assert.ok(!display.includes(canary) && !display.includes('example.invalid') && !display.includes(scratch));
}

async function checkAccumulatedImports({ browser, call, click, evaluate, waitForPage, selectFiles, scratch }) {
  const downloads = join(scratch, 'append-downloads');
  const directories = ['release', 'preview'].map(name => join(scratch, name));
  await Promise.all([downloads, ...directories].map(path => mkdir(path)));
  await browser.call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  const files = directories.map(path => join(path, 'build.jsonl'));
  const canary = 'private-append-input';
  const alias = 'Release review private alias';
  await Promise.all(files.map(async (file, index) => {
    const events = [
      { type: 'thread.started', thread_id: canary + index },
      { type: 'turn.started' },
      ...Array.from({ length: index * 3 }, (_, step) => ({
        type: 'item.completed', item: { id: 'step' + step, type: 'agent_message', text: canary },
      })),
      { type: 'item.completed', item: { id: 'build', type: 'command_execution', command: canary,
        aggregated_output: canary, status: 'failed', exit_code: index === 0 ? 1 : 17 } },
      { type: 'turn.completed' },
    ];
    await writeFile(file, events.map(event => JSON.stringify(event)).join('\n'));
  }));

  await changeSelect(evaluate, '#language', 'en');
  await click('#clear-inbox');
  await selectFiles([files[0]]);
  await waitForPage('document.querySelector("#count-files").textContent === "1" && document.querySelector("#rows").innerText.includes("build.jsonl")',
    'first real file in an empty inbox');
  assert.equal(await evaluate('document.querySelector("#sample").getClientRects().length'), 0);
  const first = '#rows .run[data-file-index="0"]', second = '#rows .run[data-file-index="1"]';
  await changeSelect(evaluate, '#filter', 'failed');
  await click(first + ' > summary');
  await waitForPage('!!document.querySelector("#rows details[open] input.share-run")', 'first run sharing control');
  await click(first + ' input.share-run');
  await click('#inbox-sources > summary');
  const editLabel = 'const field=document.querySelector("#source-label-0"); field.focus(); field.value=' +
    JSON.stringify(alias) + ';field.dispatchEvent(new Event("change",{bubbles:true}));field.blur()';
  await evaluate('(() => {' + editLabel + '})()');
  const setSearch = value => evaluate('(() => { const search = document.querySelector("#search"); search.value = ' +
    JSON.stringify(value) + '; search.dispatchEvent(new Event("input", { bubbles: true })); })()');
  await setSearch('rElEaSe');
  await waitForPage('document.querySelector("#rows").innerText.includes(' + JSON.stringify(alias) + ')', 'alias in the inbox and search');

  // Feed a second real file through the drop handler. A temporary input supplies the native File object.
  await evaluate('(() => { const input = document.createElement("input"); input.id = "test-drop-file"; ' +
    'input.type = "file"; input.hidden = true; document.body.append(input); })()');
  await setBrowserFiles(call, [files[1]], '#test-drop-file');
  await evaluate('(() => { const source = document.querySelector("#test-drop-file"); const data = new DataTransfer(); ' +
    'data.items.add(source.files[0]); document.querySelector("#drop").dispatchEvent(new DragEvent("drop", ' +
    '{bubbles:true,cancelable:true,dataTransfer:data})); source.remove(); })()');
  await waitForPage('document.querySelector("#count-files").textContent === "2" && document.querySelector("#count-runs").textContent === "2"',
    'second batch added through drag and drop');
  assert.equal(await evaluate('document.querySelector("#filter").value'), 'failed');
  assert.equal(await evaluate('document.querySelector("#search").value'), 'rElEaSe');
  assert.equal(await evaluate('document.querySelectorAll("#rows details").length'), 1);
  assert.equal(await evaluate('document.querySelector("#rows details[open] input.share-run")?.checked'), true);
  assert.equal(await evaluate('document.querySelector("#source-label-0").value'), alias);
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth && innerWidth === 390'), true);
  await setSearch('');
  assert.equal(await evaluate('document.querySelectorAll("#rows details").length'), 2);

  for (const [row, line, code] of [[first, 3, 1], [second, 6, 17]]) {
    const selector = JSON.stringify(row);
    if (!await evaluate('document.querySelector(' + selector + ').open')) await click(row + ' > summary');
    await waitForPage('!!document.querySelector(' + JSON.stringify(row + ' .inspect-steps') + ')', 'same-name file details');
    await click(row + ' .inspect-steps');
    await waitForPage('!!document.querySelector("#timeline[open] .first-failure")', 'same-name file timeline');
    assert.equal(await evaluate('document.querySelector("#timeline .first-failure .step-line").textContent'), 'Line ' + line);
    assert.equal(await evaluate('document.querySelector("#timeline .first-failure .step-exit").textContent'), 'Exit code ' + code);
    await click('#timeline-close');
  }

  // Cancel before the worker can return. The original filter, alias and checked row remain.
  await setSearch('rElEaSe');
  await evaluate('document.querySelector("#files").addEventListener("change", () => document.querySelector("#cancel").click(), { once: true })');
  await selectFiles([files[1]]);
  await waitForPage('document.querySelector("#status").textContent.includes("cancelled")', 'cancelled append');
  assert.equal(await evaluate('document.querySelector("#count-files").textContent'), '2');
  assert.equal(await evaluate('document.querySelector("#search").value'), 'rElEaSe');
  assert.equal(await evaluate('document.querySelector("#rows details[open] input.share-run")?.checked'), true);
  await click('#export-selected');
  const report = await until(async () => {
    const html = await readFile(join(downloads, 'selected-runs.html'), 'utf8').catch(() => '');
    return html.includes('</html>') && html;
  }, 'selected report after append and cancel');
  assert.equal([...report.matchAll(/<details[\s>]/g)].length, 1);
  assert.match(report, /build\.jsonl/);
  assert.match(report, /exit code 1\b/);
  assert.doesNotMatch(report, /exit code 17|private alias/i);
  assert.ok(!report.includes(canary) && !report.includes(scratch));

  await click('#clear-inbox');
  assert.equal(await evaluate('document.querySelector("#results").hidden'), true);
  assert.equal(await evaluate('document.querySelector("#rows").textContent'), '');
  assert.equal(await evaluate('document.querySelector("#export-selected").disabled'), true);
  assert.ok(await evaluate('document.querySelector("#sample").getClientRects().length > 0'));
  await click('#sample');
  await waitForPage('document.querySelector("#count-runs").textContent === "3"', 'demos available again after clearing');
  assert.ok(!(await evaluate('document.querySelector("#rows").innerText')).includes(alias));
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
  const serverRequests = [];
  server.on('request', request => serverRequests.push({
    method: request.method, path: request.url,
    hasBody: !!request.headers['transfer-encoding'] || Number(request.headers['content-length']) > 0,
  }));
  const monitor = monitoredBrowser(profile);
  browser = monitor.browser;
  const { requests, errors } = monitor;
  const { call, evaluate, waitForPage, click } = await attachPage(browser, downloads);
  await call('Page.navigate', { url: origin + '/collection.html' });
  await waitForPage('document.readyState === "complete" && !!document.querySelector("#sample")', 'collection page');
  await evaluate('document.querySelector("#sample").click()');
  await waitForPage('Number(document.querySelector("#count-files").textContent) === 3 && document.querySelectorAll("#rows details").length >= 3', 'three demo captures');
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

  const selectFiles = files => setBrowserFiles(call, files);
  await selectFiles([healthy, failed]);
  const rows = '[...document.querySelectorAll("#rows details")].filter(x => x.getClientRects().length)';
  await waitForPage(rows + '.length === 2 && document.querySelector("#rows").innerText.includes("failed.jsonl")', 'two selected files');
  assert.equal(await evaluate('document.querySelector("[data-filter=failed] strong").textContent.trim()'), '1');
  assert.equal(await evaluate('document.querySelector("[data-filter=finished] strong").textContent.trim()'), '1');
  await evaluate('const search=document.querySelector("#search"); search.value="fAiLeD"; search.dispatchEvent(new Event("input", {bubbles:true}))');
  await waitForPage(rows + '.length === 1 && ' + rows + '[0].innerText.includes("failed.jsonl")', 'filename filter');
  await changeSelect(evaluate, '#filter', 'finished');
  assert.equal(await evaluate(rows + '.length'), 0);
  await changeSelect(evaluate, '#filter', 'failed');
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

  await click('#clear-inbox');
  await selectFiles(sameNameFiles);
  await waitForPage(rows + '.length === 3 && document.querySelector("#rows").innerText.includes("shared.jsonl")', 'three runs from two identically named files');
  await changeSelect(evaluate, '#filter', 'failed');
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

  // Cancel from the actual file input's change event, before this append worker returns.
  await evaluate('document.querySelector("#files").addEventListener("change", () => document.querySelector("#cancel").click(), { once: true })');
  await selectFiles([invalid]);
  await waitForPage('document.querySelector("#status").textContent.includes("cancelled")', 'cancel append');
  await click('#rows details[open] .inspect-steps');
  await waitForPage(timelineHas(46), 'same selected file is still available after cancellation');
  await click('#timeline-close');

  await click('#clear-inbox');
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
  await click('#clear-inbox');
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

test('the standalone file reviews embedded samples and imported files without network access', {
  skip: !process.env.PREVIEW_BROWSER, timeout: 70_000,
}, async t => {
  const scratch = await mkdtemp(join(resolve(tmpdir()), 'offline-inbox-'));
  const downloads = join(scratch, 'downloads');
  const file = join(scratch, 'Portable run inbox.html');
  const address = pathToFileURL(file).href;
  let browser;
  t.after(async () => {
    try { await browser?.close(); } finally {
      assert.equal(dirname(scratch), resolve(tmpdir()));
      await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
  await mkdir(downloads);
  // Copy only the distributable. Relative imports and local fixture fetches must fail here.
  await copyFile(new URL('../offline/run-inbox.html', import.meta.url), file);
  const monitor = monitoredBrowser(join(scratch, 'profile'));
  browser = monitor.browser;
  const { call, click, evaluate, waitForPage } = await attachPage(browser, downloads, 'zh-CN');
  await call('Page.navigate', { url: address });
  await waitForPage('document.readyState === "complete" && !!document.querySelector("#sample")', 'offline inbox');
  assert.equal(await evaluate('document.documentElement.lang'), 'zh-CN');
  await changeSelect(evaluate, '#language', 'en');
  assert.equal(await evaluate('document.documentElement.lang'), 'en');
  const policy = await evaluate('document.querySelector(\'meta[http-equiv="Content-Security-Policy"]\').content');
  for (const directive of ["default-src 'none'", "connect-src 'none'", "worker-src blob:", "base-uri 'none'"]) {
    assert.ok(policy.split(';').map(value => value.trim()).includes(directive));
  }
  assert.match(policy, /script-src 'sha256-[a-zA-Z0-9+/=]+'/);
  assert.match(policy, /style-src 'sha256-[a-zA-Z0-9+/=]+'/);
  assert.doesNotMatch(policy, /unsafe-eval|unsafe-inline/);

  await click('#sample');
  await waitForPage('document.querySelector("#count-runs").textContent === "3"', 'three embedded trace samples');
  assert.equal(await evaluate('document.querySelector("#count-unreadable").textContent'), '0');
  const failedRow = '[...document.querySelectorAll("#rows details")].find(row => row.querySelector("summary").textContent.includes("codex-history-candidate.jsonl"))';
  await evaluate(failedRow + '.querySelector("summary").click()');
  await waitForPage('!!document.querySelector("#rows details[open] .inspect-steps")', 'offline timeline control');
  await click('#rows details[open] .inspect-steps');
  await waitForPage('!!document.querySelector("#timeline[open] .first-failure")', 'embedded failure evidence');
  assert.match(await evaluate('document.querySelector("#timeline .first-failure .step-exit").textContent'), /\b2\b/);
  await click('#timeline-close');
  await click('#t3-sample');
  await waitForPage('document.querySelector("#rows").innerText.includes("t3-thread-snapshot.json")', 'embedded T3 sample');
  await click('#rows details > summary');
  await waitForPage('!!document.querySelector(".snapshot-facts")', 'embedded T3 state');
  assert.match(await evaluate('document.querySelector(".snapshot-facts").textContent'), /Pending requests1/);

  const input = join(scratch, 'unpublished-run.jsonl');
  const fixture = await readFile(new URL('../fixtures/codex-candidate.jsonl', import.meta.url), 'utf8');
  const canary = 'private-offline-inbox-command';
  await writeFile(input, fixture.replaceAll('npm test', canary));
  const selectFiles = files => setBrowserFiles(call, files);
  await selectFiles([input]);
  await waitForPage('document.querySelector("#rows").innerText.includes("unpublished-run.jsonl")', 'local capture import');
  await click('#export-report');
  const report = await until(async () => {
    const html = await readFile(join(downloads, 'run-collection.html'), 'utf8').catch(() => '');
    return html.includes('</html>') && html;
  }, 'offline HTML export');
  assert.match(report, /unpublished-run\.jsonl/);
  assert.ok(!report.includes(canary) && !report.includes(scratch));
  await click('#clear-inbox');
  await checkBilingualTriage({
    click, evaluate, waitForPage, scratch, downloads, selectFiles,
  });
  await checkT3ProjectList({
    click, evaluate, waitForPage, scratch, selectFiles,
  });
  await checkAccumulatedImports({
    browser, call, click, evaluate, waitForPage, scratch, selectFiles,
  });
  assert.deepEqual(monitor.errors, []);
  assert.ok(monitor.workers.length >= 4 && monitor.workers.every(url => url.startsWith('blob:')));
  assert.ok(monitor.requests.some(([, url]) => url === address));
  const unapproved = monitor.requests.filter(([, url]) => url !== address && !url.startsWith('blob:') && url !== 'about:blank');
  assert.deepEqual(unapproved, []);
});
