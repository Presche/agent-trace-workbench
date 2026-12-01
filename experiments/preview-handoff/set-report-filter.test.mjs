import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { renderSetReport } from './set-report.mjs';

const rows = [
  { path: 'checkout/Invoice.png', status: 'changed' },
  { path: 'search/Account.png', status: 'added' },
  { path: 'archive/Invoice.png', status: 'unchanged' },
  { path: 'archive/Order.png', status: 'unchanged' },
];
const counts = { changed: 1, added: 1, unchanged: 2 };
const digest = script => 'sha256-' + createHash('sha256').update(script).digest('base64');

test('the full static report is readable before its optional filter is enabled', () => {
  const html = renderSetReport({ rows, counts });
  const staticHtml = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const controls = staticHtml.match(/<[^>]*\bid="review-filters"[^>]*>/)?.[0];
  assert.ok(controls && /\shidden\b/.test(controls), 'inactive controls start hidden');
  for (const { path } of rows) assert.ok(staticHtml.includes('<bdi>' + path + '</bdi>'));
  assert.match(staticHtml, /<details class="stable"[^>]*><summary>Unchanged screenshots \(2\)<\/summary>/);
  assert.doesNotMatch(staticHtml, /<details\b[^>]*\shidden\b|<li\b[^>]*\shidden\b/);
});

test('only the fixed filter script is authorized and file names stay literal text', () => {
  const unsafe = '</script><img src=x onerror="alert(1)">';
  const safe = renderSetReport({ rows, counts });
  const html = renderSetReport({ rows: [{ path: unsafe, status: 'changed' }], counts: { changed: 1 } });
  const scripts = value => [...value.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(match => match[1]);
  assert.deepEqual(scripts(html), scripts(safe));
  assert.equal(scripts(html).length, 1);
  const policy = html.match(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*content="([^"]+)"/i)[1];
  assert.equal(policy.match(/(?:^|;)\s*script-src\s+([^;]+)/)[1].trim(), "'" + digest(scripts(html)[0]) + "'");
  assert.ok(html.includes('&lt;/script&gt;&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
  assert.ok(!html.includes(unsafe));
});

// This driver is embedded in a disposable report copy. Dispatch native input
// events and inspect the screen reader status and visible paths after each one.
function runFilterChecks() {
  const byId = id => document.getElementById(id);
  const input = byId('path-filter'), select = byId('status-filter');
  const stable = document.querySelector('.stable');
  function set(field, value, event) {
    field.value = value;
    field.dispatchEvent(new Event(event, { bubbles: true }));
  }
  function check(expectedCount, expectedPaths) {
    const paths = [...document.querySelectorAll('summary bdi, li bdi')]
      .filter(item => item.getClientRects().length && (!item.closest('li') || stable.open))
      .map(item => item.textContent).sort();
    if (byId('filter-count').textContent !== 'Showing ' + expectedCount + ' of 4 screenshots.') throw Error('count');
    if (paths.join('|') !== expectedPaths.sort().join('|')) throw Error('visible paths ' + paths.join('|'));
  }
  try {
    if (byId('review-filters').hidden || stable.open) throw Error('initial controls');
    set(input, 'INVOIce', 'input');
    check(2, ['checkout/Invoice.png', 'archive/Invoice.png']);
    set(select, 'unchanged', 'change');
    check(1, ['archive/Invoice.png']);
    set(input, '', 'input');
    check(2, ['archive/Invoice.png', 'archive/Order.png']);
    set(input, '[x]*', 'input');
    check(0, []);
    if (!byId('filter-empty').getClientRects().length) throw Error('missing empty state');
    byId('clear-filters').click();
    check(4, ['checkout/Invoice.png', 'search/Account.png']);
    if (input.value || select.value !== 'all' || stable.open || !byId('filter-empty').hidden || document.activeElement !== input) {
      throw Error('clear did not restore view and focus');
    }
    document.body.dataset.testResult = 'passed';
  } catch (error) { document.body.dataset.testResult = error.message; }
}

test('filter interactions work in the standalone local HTML file', { skip: !process.env.PREVIEW_BROWSER }, async t => {
  const root = await realpath(tmpdir());
  const temp = await mkdtemp(join(root, 'set-filter-'));
  t.after(async () => {
    const path = await realpath(temp);
    assert.equal(dirname(path), root);
    await rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
  });
  const driver = 'window.addEventListener("load",' + runFilterChecks.toString() + ');';
  const html = renderSetReport({ rows, counts }).replace("script-src 'sha256-", "script-src '" + digest(driver) + "' 'sha256-")
    .replace('</body>', () => '<script>' + driver + '</script></body>');
  const file = join(temp, 'report.html');
  await writeFile(file, html);
  const { stdout } = await promisify(execFile)(process.env.PREVIEW_BROWSER, ['--headless=new', '--dump-dom',
    '--disable-background-networking', '--disable-extensions', '--disable-sync', '--no-first-run', '--no-default-browser-check',
    '--user-data-dir=' + join(temp, 'profile'), pathToFileURL(file).href], { timeout: 30_000, windowsHide: true });
  assert.equal(stdout.match(/<body\b[^>]*data-test-result="([^"]+)"/i)?.[1], 'passed');
});
