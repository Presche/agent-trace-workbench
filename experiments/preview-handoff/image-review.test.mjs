import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { buildImageReview } from './build-image-review.mjs';
import { capturePage } from './browser.mjs';
import { serveSite } from './site.mjs';

const artifact = new URL('./image-review.html', import.meta.url);

test('the distributed image reviewer matches the reproducible offline build', async () => {
  const built = await buildImageReview();
  assert.ok((await readFile(artifact, 'utf8')) === built, 'Rebuild image-review.html from its current sources.');
  assert.ok(!built.includes('/*__PIXEL_REVIEW_SCRIPT__*/'));
  assert.doesNotMatch(built, /<(?:script|link|img)\b[^>]*\b(?:src|href)=["'](?:https?:|\/\/)/i);
});

// This test driver runs in the delivered page. The application's inputs receive
// real PNG files, using the same change events as a file-picker selection.
async function exerciseReviewer() {
  const get = id => document.getElementById(id);
  const visible = id => Boolean(get(id).getClientRects().length);
  function check(value, message) {
    if (!value) throw new Error(message);
  }
  async function until(predicate, message) {
    const deadline = performance.now() + 1500;
    while (!predicate() && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 12));
    }
    check(predicate(), message + ' / ' + get('status').textContent);
  }
  async function png(width, height, rectangle) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, width, height);
    if (rectangle) {
      context.fillStyle = 'black';
      context.fillRect(...rectangle);
    }
    return new File([await new Promise(resolve => canvas.toBlob(resolve))], 'example.png', { type: 'image/png' });
  }
  function select(side, file) {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = get(side + '-file');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function changedCount(count) {
    return visible('metrics') && get('metrics').textContent.startsWith(count + ' of 128 pixels changed');
  }
  function unavailable() {
    check(!visible('download') && !visible('visual'), 'stale result or download');
  }
  const outcome = document.createElement('p');
  outcome.id = 'test-outcome';
  document.body.append(outcome);
  try {
    const before = await png(16, 8);
    const one = await png(16, 8, [11, 5, 1, 1]);
    const rectangle = await png(16, 8, [2, 3, 4, 3]);
    const differentSize = await png(17, 8);
    unavailable();
    select('before', before);
    select('after', one);
    await until(() => changedCount(1) && visible('download'), 'one changed pixel');
    const canvas = get('diff');
    const overlay = canvas.getContext('2d');
    check(canvas.width === 16 && canvas.height === 8, 'overlay dimensions');
    check(overlay.getImageData(11, 5, 1, 1).data.join() === '214,0,102,255', 'changed pixel location');
    check(overlay.getImageData(10, 5, 1, 1).data.join() === '255,255,255,255', 'neighbor pixel');

    const dropped = new DataTransfer();
    dropped.items.add(rectangle);
    get('after-drop').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dropped }));
    await until(() => changedCount(12) && visible('download'), '12 changed pixels');
    check(get('bounds').textContent.match(/\d+/g)?.join() === '2,3,4,3', 'rectangle coordinates');
    check(overlay.getImageData(5, 5, 1, 1).data.join() === '214,0,102,255', 'rectangle boundary');
    // Capture the browser-created Blob and the anchor activated by the real
    // Download button without writing to the user's download directory.
    const objects = new Map();
    const createObjectURL = URL.createObjectURL.bind(URL);
    const clickAnchor = HTMLAnchorElement.prototype.click;
    let saved;
    try {
      URL.createObjectURL = blob => {
        const url = createObjectURL(blob);
        objects.set(url, blob);
        return url;
      };
      HTMLAnchorElement.prototype.click = function () { saved = { href: this.href, name: this.download }; };
      get('download').click();
      await until(() => Boolean(saved), 'overlay download');
      const blob = objects.get(saved.href);
      check(blob?.type === 'image/png' && /^[^\\/]+\.png$/i.test(saved.name), 'portable PNG download');
      const bitmap = await createImageBitmap(blob);
      check(bitmap.width === 16 && bitmap.height === 8, 'downloaded overlay dimensions');
      bitmap.close();
    } finally {
      URL.createObjectURL = createObjectURL;
      HTMLAnchorElement.prototype.click = clickAnchor;
    }
    select('after', before);
    await until(() => changedCount(0), 'identical image');
    check(!visible('diff') && !visible('download'), 'identical images expose old overlay');

    select('after', differentSize);
    await until(() => /size|dimension/i.test(get('status').textContent) && !visible('visual'), 'size mismatch');
    unavailable();
    select('after', new File(['invalid'], 'corrupt.png', { type: 'image/png' }));
    await until(() => /valid PNG|could not decode/i.test(get('status').textContent), 'decode error');
    unavailable();
    select('after', one);
    await until(() => changedCount(1) && visible('download'), 'recovered file selection');
    check(!document.body.innerText.toLowerCase().includes('fakepath'), 'local path in result');
    outcome.textContent = 'FINISHED all scenarios passed';
  } catch (error) {
    outcome.textContent = 'FINISHED ' + error.message;
  }
}

test('local PNG selection, pixel comparisons, failure states and recovery work in an actual browser', {
  skip: !process.env.PREVIEW_BROWSER,
}, async t => {
  const parent = await realpath(tmpdir());
  const profile = await mkdtemp(join(parent, 'image-review-test-'));
  t.after(async () => {
    const target = await realpath(profile);
    assert.equal(dirname(target), parent);
    await rm(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  });
  const delivered = await readFile(artifact, 'utf8');
  const page = delivered.replace('</body>', () => '<script>(' + exerciseReviewer.toString() + ')();</script></body>');
  const server = await serveSite({ files: new Map([['/index.html', Buffer.from(page)]]) });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const result = await capturePage({ browser: process.env.PREVIEW_BROWSER, profile,
    url: 'http://127.0.0.1:' + server.address().port, selector: '#test-outcome', expected: 'FINISHED' });
  assert.equal(result.observed, 'FINISHED all scenarios passed');
  assert.equal(result.passed, true);
});
