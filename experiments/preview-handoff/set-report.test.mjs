import assert from 'node:assert/strict';
import test from 'node:test';
import { installSetFilters } from './set-report-client.mjs';
import { renderSetReport } from './set-report.mjs';

test('the overview counts every status and matching paths stay collapsed after findings', () => {
  const rows = [
    { path: 'stable/path.png', status: 'unchanged' },
    { path: 'unsupported.png', status: 'unsupported' },
    { path: 'old/path.png', status: 'removed' },
    { path: 'new/path.png', status: 'added' },
    { path: 'resized.png', status: 'resized' },
    { path: 'changed.png', status: 'changed' },
  ];
  const counts = Object.fromEntries(rows.map(row => [row.status, 1]));
  const html = renderSetReport({ rows, counts });
  for (const label of ['Changed', 'Resized', 'Added', 'Removed', 'Unsupported', 'Unchanged']) {
    assert.ok(html.includes('<dt>' + label + '</dt><dd>1</dd>'));
  }
  assert.equal(html.match(/<details class="entry">/g).length, 5);
  assert.match(html, /<details class="stable"><summary>Unchanged screenshots \(1\)<\/summary>/);
  for (const row of rows.filter(row => row.status !== 'unchanged')) {
    assert.ok(html.indexOf(row.path) < html.indexOf('stable/path.png'));
  }
  assert.match(html, /Image samples were omitted for this entry/);
});

test('changed rows embed all supplied evidence and report precise bounds and ratio', () => {
  const row = {
    path: 'settings/profile.png', status: 'changed',
    beforeSize: { width: 50, height: 40 }, afterSize: { width: 50, height: 40 },
    changedPixels: 4, totalPixels: 2000, bounds: { x: 5, y: 8, width: 2, height: 2 },
    beforeImage: Buffer.from([1]), afterImage: Uint8Array.of(2), overlay: Buffer.from([3]),
  };
  const html = renderSetReport({ rows: [row], counts: { changed: 1 } });
  assert.match(html, /<dt>Before size<\/dt><dd>50 × 40 px<\/dd>/);
  assert.match(html, /<dt>After size<\/dt><dd>50 × 40 px<\/dd>/);
  assert.match(html, /4 of 2,000 \(0\.2%\)/);
  assert.match(html, /x 5, y 8 · 2 × 2 px/);
  for (const bytes of [row.beforeImage, row.afterImage, row.overlay]) {
    assert.ok(html.includes('src="data:image/png;base64,' + Buffer.from(bytes).toString('base64') + '"'));
  }
  const trustedScript = '<script>(' + installSetFilters.toString().replace(/\r\n?/g, '\n') + ')();</script>';
  assert.ok(html.includes(trustedScript));
  assert.doesNotMatch(html.replace(trustedScript, ''), /Image samples were omitted|<script|src="https?:/);
});

test('untrusted file names and image metadata remain text in every placement', () => {
  const unsafe = '<img src=x onerror="alert(1)">\'&';
  const escaped = '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;';
  const rows = [
    { path: unsafe, status: 'unsupported', reason: unsafe, afterSize: { width: unsafe, height: 1 }, afterImage: Buffer.of(1) },
    { path: unsafe, status: 'unchanged' },
  ];
  const html = renderSetReport({ rows, counts: { unsupported: 1, unchanged: 1 } });
  assert.ok(!html.includes(unsafe));
  assert.ok(html.includes('<bdi>' + escaped + '</bdi>'));
  assert.ok(html.includes('alt="After · ' + escaped + '"'));
  assert.ok(html.includes('<dd>' + escaped + ' × 1 px</dd>'));
  assert.ok(html.includes('<dt>Details</dt><dd>' + escaped + '</dd>'));
  assert.ok(html.includes('<li><bdi>' + escaped + '</bdi></li>'));
});

test('empty and all-matching sets have distinct outcomes and zero categories remain visible', () => {
  const empty = renderSetReport({ rows: [], counts: {} });
  assert.match(empty, /No screenshots found in either set/);
  assert.equal(empty.match(/<dd>0<\/dd>/g).length, 6);
  assert.doesNotMatch(empty, /<details/);
  const matched = renderSetReport({ rows: [{ path: 'match.png', status: 'unchanged' }], counts: { unchanged: 1 } });
  assert.match(matched, /All screenshots matched/);
  assert.match(matched, /<li><bdi>match\.png<\/bdi><\/li>/);
});
