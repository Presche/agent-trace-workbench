import { spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function findPage(profile, processState) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (processState.stopped) throw new Error('The headless browser could not start.');
    const file = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    const port = file.split('\n')[0].trim();
    if (/^\d{1,5}$/.test(port) && Number(port) <= 65535) {
      const origin = '127.0.0.1:' + port;
      const targets = await fetch('http://' + origin + '/json/list', {
        signal: AbortSignal.timeout(800), redirect: 'error',
      }).then(response => response.json()).catch(() => []);
      const page = targets.find(target => target.type === 'page' && target.url === 'about:blank');
      if (page?.webSocketDebuggerUrl?.startsWith('ws://' + origin + '/devtools/page/')) {
        return page.webSocketDebuggerUrl;
      }
    }
    await delay(75);
  }
  throw new Error('Timed out starting the headless browser.');
}

function connect(endpoint, onEvent) {
  const socket = new WebSocket(endpoint);
  const pending = new Map();
  let sequence = 0;
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out connecting to the browser.')), 3000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('Could not connect to the browser.'));
    }, { once: true });
  });

  function close() {
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error('The browser connection closed.'));
    }
    pending.clear();
    if (socket.readyState < WebSocket.CLOSING) socket.close();
  }
  socket.addEventListener('close', close);
  socket.addEventListener('message', ({ data }) => {
    // A four-megapixel PNG can exceed 8 MiB when transported as base64.
    if (typeof data !== 'string' || data.length > 24 * 1024 * 1024) return close();
    const message = JSON.parse(data);
    const item = pending.get(message.id);
    if (item) {
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (message.error) item.reject(new Error('Browser command failed: ' + item.method));
      else item.resolve(message.result);
    } else if (message.method) {
      onEvent(message.method, message.params);
    }
  });

  function call(method, params = {}, timeout = 4000) {
    if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('The browser disconnected.'));
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Browser command timed out: ' + method));
      }, timeout);
      pending.set(id, { resolve, reject, timer, method });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  return { ready, call, close };
}

// This function is serialized and runs inside the page. Only the short excerpt leaves the browser.
function inspectText(selector, expected) {
  const element = document.querySelector(selector);
  if (!element || document.readyState === 'loading') return { matched: false, observed: null };
  const text = (element.innerText ?? element.textContent ?? '').replace(/\s+/g, ' ').trim();
  return { matched: text.includes(expected), observed: text.slice(0, 300) };
}

export async function capturePage({ browser, url, selector, expected, profile, viewport = { width: 1280, height: 800 } }) {
  const target = new URL(url);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.username || target.password) {
    throw new Error('The preview URL must use HTTP on 127.0.0.1.');
  }
  if (!isAbsolute(profile) || (await readdir(profile)).length) {
    throw new Error('The browser requires an empty private profile directory.');
  }
  const needle = expected.replace(/\s+/g, ' ').trim();
  const expression = '(' + inspectText.toString() + ')(' + JSON.stringify(selector) + ',' + JSON.stringify(needle) + ')';
  const child = spawn(browser, [
    '--headless=new', '--disable-background-networking', '--disable-extensions', '--disable-sync',
    '--no-first-run', '--no-default-browser-check', '--disable-quic',
    // A nonresolving proxy covers additional targets such as workers and new windows.
    '--proxy-server=http://preview-disabled.invalid:80', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--proxy-bypass-list=<-loopback>;127.0.0.1:' + (target.port || '80'),
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  const processState = { stopped: false };
  const stopped = new Promise(resolve => {
    const finish = () => { processState.stopped = true; resolve(); };
    child.once('error', finish);
    child.once('exit', finish);
  });
  let client;
  let frameId;
  let status = null;
  let errors = 0;
  let networkFailure = false;
  try {
    client = connect(await findPage(profile, processState), (method, params) => {
      if (method === 'Runtime.exceptionThrown') errors++;
      if (method === 'Network.responseReceived' && params.type === 'Document' && params.frameId === frameId) {
        status = params.response.status;
      }
      if (method === 'Fetch.requestPaused') {
        const { requestId, request } = params;
        const sameOrigin = new URL(request.url).origin === target.origin;
        const action = sameOrigin ? client.call('Fetch.continueRequest', { requestId })
          : client.call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
        action.catch(() => { networkFailure = true; });
      }
    });
    await client.ready;
    await client.call('Page.enable');
    await client.call('Runtime.enable');
    await client.call('Network.enable');
    await client.call('Network.setBlockedURLs', { urls: ['ws://*', 'wss://*'] });
    await client.call('Fetch.enable', { patterns: [{ urlPattern: 'http://*' }, { urlPattern: 'https://*' }] });
    await client.call('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
    frameId = (await client.call('Page.getFrameTree')).frameTree.frame.id;
    const navigation = await client.call('Page.navigate', { url: target.href }, 12000);
    if (navigation.errorText) {
      const code = /^net::ERR_[A-Z_]{1,64}$/.test(navigation.errorText) ? ' (' + navigation.errorText + ')' : '';
      throw new Error('The preview document could not be loaded' + code + '.');
    }

    let check;
    const deadline = Date.now() + 2500;
    do {
      const evaluation = await client.call('Runtime.evaluate', { expression, returnByValue: true });
      if (evaluation.exceptionDetails) throw new Error('The browser could not evaluate the CSS selector.');
      check = evaluation.result.value;
      if (check.matched && status !== null) break;
      await delay(100);
    } while (Date.now() < deadline);
    const { data } = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 12000);
    if (networkFailure) throw new Error('The browser could not apply the preview network rules.');
    return {
      passed: check.matched && errors === 0 && status >= 200 && status < 300,
      observed: check.observed, errors, screenshot: Buffer.from(data, 'base64'), status,
    };
  } finally {
    if (client) {
      await Promise.race([client.call('Browser.close').catch(() => {}), delay(400, null, { ref: false })]);
      client.close();
      await Promise.race([stopped, delay(1000, null, { ref: false })]);
    }
    if (!processState.stopped) {
      child.kill('SIGKILL');
      await Promise.race([stopped, delay(1500, null, { ref: false })]);
    }
  }
}
