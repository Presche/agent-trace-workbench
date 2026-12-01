import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderComparison } from './report.mjs';

const check = { path: '/checkout', selector: 'h1', expected: 'Review your order' };
function build(name, passed) {
  return {
    digest: name.repeat(64),
    result: { passed, status: 200, errors: 0, observed: 'Review your order', screenshot: Buffer.from(name) },
  };
}

for (const [before, after, expected] of [
  [true, false, 'Regression'],
  [false, true, 'Newly passing'],
  [true, true, 'Both passed'],
  [false, false, 'Both failed'],
]) {
  test('comparison reports ' + expected, () => {
    const html = renderComparison({ ...check, baseline: build('a', before), candidate: build('b', after) });
    assert.ok(html.includes('>' + expected + '</strong>'));
    for (const [label, value] of [['Baseline', before], ['Candidate', after]]) {
      const heading = '<h2 id="' + label.toLowerCase() + '">' + label + '</h2>';
      const verdict = value ? '<strong class="pass">Passed' : '<strong class="fail">Failed';
      assert.ok(html.includes(heading + verdict));
    }
  });
}

test('comparison keeps each capture, fingerprint, supplied revision and text with its build', () => {
  const baseline = build('a', true);
  baseline.commit = '1'.repeat(40);
  const candidate = build('b', false);
  candidate.result.observed = '<broken>';
  candidate.result.status = 503;
  candidate.result.errors = 2;
  const html = renderComparison({ ...check, path: '/?q=<script>', baseline, candidate });
  const panels = Array.from(html.matchAll(/<section class="build"[^>]*>([\s\S]*?)<\/section>/g), match => match[1]);
  assert.equal(panels.length, 2);
  const [left, right] = panels;
  assert.ok(left.includes(baseline.commit) && left.includes(baseline.digest));
  assert.ok(right.includes(candidate.digest) && !right.includes(baseline.commit));
  assert.match(left, /src="data:image\/png;base64,YQ=="/);
  assert.match(right, /src="data:image\/png;base64,Yg=="/);
  assert.match(right, /HTTP status<\/dt><dd>503/);
  assert.match(right, /Page exceptions<\/dt><dd>2/);
  assert.match(right, /&lt;broken&gt;/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>|<broken>/);
});

test('one changed pixel stays visible in the percentage and overlay while both text checks pass', () => {
  const visual = {
    width: 1280, height: 800, changedPixels: 1, totalPixels: 1_024_000,
    bounds: { x: 0, y: 799, width: 1, height: 1 }, overlay: Buffer.from('overlay'),
  };
  const html = renderComparison({ ...check, baseline: build('a', true), candidate: build('b', true), visual });
  assert.match(html, />Both passed<\/strong>/);
  assert.match(html, /1 of 1,024,000 \(0\.00009766%\)/);
  assert.match(html, /origin at top left\)<\/dt><dd>x 0, y 799 · 1 × 1 px/);
  assert.match(html, /alt="Screenshot with changed pixels highlighted" src="data:image\/png;base64,b3ZlcmxheQ=="/);
});

test('identical captures and an unavailable visual comparison have distinct reports', () => {
  const comparison = { ...check, baseline: build('a', true), candidate: build('b', false) };
  const unchanged = renderComparison({ ...comparison, visual: {
    width: 1280, height: 800, changedPixels: 0, totalPixels: 1_024_000, bounds: null, overlay: null,
  } });
  const unavailable = renderComparison({ ...comparison, visual: null });
  assert.match(unchanged, /0 of 1,024,000 \(0%\)/);
  assert.doesNotMatch(unchanged, /origin at top left|comparison unavailable/);
  assert.match(unavailable, /Pixel comparison unavailable/);
  for (const html of [unchanged, unavailable]) {
    assert.match(html, />Regression<\/strong>/);
    assert.equal((html.match(/<img alt=/g) ?? []).length, 2);
  }
});
