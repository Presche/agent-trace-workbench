const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value) => String(value).replace(/[&<>"']/g, character => entities[character]);

function checkFields(path, selector, expected) {
  return [['Route', path], ['Selector', selector], ['Expected text', expected]];
}

function buildFields({ commit, digest, result }) {
  const findings = [
    ['Observed text', result.observed ?? 'Element absent'],
    ['HTTP status', result.status ?? 'Unavailable'], ['Page exceptions', result.errors],
    ['Build fingerprint (SHA-256)', digest],
  ];
  if (commit) findings.push(['Commit supplied by author', commit]);
  return findings;
}

function properties(fields) {
  return fields.map(([name, value]) =>
    '<div><dt>' + escape(name) + '</dt><dd>' + escape(value) + '</dd></div>').join('\n');
}

function screenshot(png, alt) {
  return '<img alt="' + alt + '" src="data:image/png;base64,' + Buffer.from(png).toString('base64') + '">';
}

function badge(passed, label) {
  return '<strong class="' + (passed ? 'pass' : 'fail') + '">' + label + '</strong>';
}

function documentHtml(title, verdict, body, layout) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${title}</title>
<style>
  :root { color-scheme: light; font-family: system-ui, sans-serif; color: #172439; background: #edf1f5; }
  body { margin: 0 auto; padding: 1.5rem; max-width: 76rem; }
  header { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: .5rem 1rem; margin-bottom: 1rem; }
  h1 { margin: .3rem 0; font-size: clamp(1.8rem, 4vw, 2.7rem); letter-spacing: -.04em; }
  strong { border-radius: .45rem; padding: .4rem .75rem; color: white; background: #26644f; }
  .fail { background: #972e40; }
  main { display: grid; grid-template-columns: minmax(0, 21rem) minmax(0, 1fr); gap: 1rem; }
  .comparison { grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
  .check-parameters, .visual-comparison { grid-column: 1 / -1; }
  .check-parameters dl, .visual-comparison dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(13rem, 100%), 1fr)); gap: 0 1rem; }
  .visual-comparison img { margin-top: .8rem; }
  .build header h2 { margin: 0; }
  section { border: 1px solid #cdd8e3; border-radius: .75rem; padding: 1rem; background: white; }
  h2 { margin: 0 0 .9rem; font-size: 1.05rem; }
  dl { margin: 0; }
  dl > div { padding: .48rem 0; border-bottom: 1px solid #e0e8ef; }
  dt { color: #465871; font-size: .8rem; }
  dd { margin: .2rem 0 0; overflow-wrap: anywhere; font-family: ui-monospace, monospace; font-size: .86rem; }
  img { display: block; box-sizing: border-box; width: 100%; height: auto; border: 1px solid #d9e0e8; border-radius: .35rem; }
  p { color: #465871; font-size: .85rem; }
  @media (max-width: 690px) { body { padding: 1rem; } main, .comparison { grid-template-columns: minmax(0, 1fr); } }
</style>
</head>
<body>
<header><h1>${title}</h1>${verdict}</header>
<main class="${layout}">${body}</main>
</body>
</html>
`;
}

export function renderReport({ path, selector, expected, viewport, ...build }) {
  const { result } = build;
  const fields = [...checkFields(path, selector, expected), ...buildFields(build)];
  if (viewport) fields.push(['Viewport', viewport.width + ' × ' + viewport.height + ' px']);
  const body = `
  <section aria-labelledby="check"><h2 id="check">Page check</h2><dl>${properties(fields)}</dl>
    <p>To reproduce, use the same static build and run Preview Handoff with the route, selector and expected text above. Compare the build fingerprint and check result.</p></section>
  <section aria-labelledby="preview"><h2 id="preview">Browser capture</h2>
    ${screenshot(result.screenshot, 'Screenshot of the tested page')}</section>`;
  return documentHtml('Preview Handoff', badge(result.passed, result.passed ? 'Passed' : 'Failed'), body, 'single');
}

function buildPanel(label, build) {
  const { result } = build;
  const id = label.toLowerCase();
  return `<section class="build" aria-labelledby="${id}">
    <header><h2 id="${id}">${label}</h2>${badge(result.passed, result.passed ? 'Passed' : 'Failed')}</header>
    ${screenshot(result.screenshot, label + ' screenshot of the tested page')}
    <dl>${properties(buildFields(build))}</dl>
  </section>`;
}

function visualPanel(visual) {
  if (visual === undefined) return '';
  const heading = '<section class="visual-comparison" aria-labelledby="visual"><h2 id="visual">Screenshot changes</h2>';
  if (visual === null) return heading + '<p>Pixel comparison unavailable.</p></section>';
  const { width, height, changedPixels, totalPixels, bounds, overlay } = visual;
  const count = new Intl.NumberFormat('en-US');
  const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 8 });
  const fields = [
    ['Capture size', width + ' × ' + height + ' px'],
    ['Changed pixels', count.format(changedPixels) + ' of ' + count.format(totalPixels) +
      ' (' + percent.format(changedPixels / totalPixels) + ')'],
  ];
  if (bounds) {
    fields.push(['Changed bounds (origin at top left)', 'x ' + bounds.x + ', y ' + bounds.y +
      ' · ' + bounds.width + ' × ' + bounds.height + ' px']);
  }
  const image = changedPixels ? screenshot(overlay, 'Screenshot with changed pixels highlighted') : '';
  return heading + '<dl>' + properties(fields) + '</dl>' + image + '</section>';
}

export function renderComparison({ path, selector, expected, baseline, candidate, visual }) {
  const before = baseline.result.passed;
  const after = candidate.result.passed;
  const label = before === after
    ? (after ? 'Both passed' : 'Both failed')
    : (after ? 'Newly passing' : 'Regression');
  const body = `
  <section class="check-parameters" aria-labelledby="check"><h2 id="check">Page check</h2>
    <dl>${properties(checkFields(path, selector, expected))}</dl></section>
  ${buildPanel('Baseline', baseline)}
  ${buildPanel('Candidate', candidate)}
  ${visualPanel(visual)}`;
  return documentHtml('Preview Handoff comparison', badge(after, label), body, 'comparison');
}
