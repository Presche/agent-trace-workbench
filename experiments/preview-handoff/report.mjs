const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value) => String(value).replace(/[&<>"']/g, character => entities[character]);

export function renderReport({ path, selector, expected, commit, digest, result }) {
  const findings = [
    ['Route', path], ['Selector', selector], ['Expected text', expected],
    ['Observed text', result.observed ?? 'Element absent'],
    ['HTTP status', result.status ?? 'Unavailable'], ['Page exceptions', result.errors],
    ['Build fingerprint (SHA-256)', digest],
  ];
  if (commit) findings.push(['Commit supplied by author', commit]);
  const properties = findings.map(([name, value]) =>
    '<div><dt>' + escape(name) + '</dt><dd>' + escape(value) + '</dd></div>').join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>Preview Handoff</title>
<style>
  :root { color-scheme: light; font-family: system-ui, sans-serif; color: #172439; background: #edf1f5; }
  body { margin: 0 auto; padding: 1.5rem; max-width: 76rem; }
  header { display: flex; justify-content: space-between; align-items: center; gap: 1rem; }
  h1 { margin: .3rem 0 1.3rem; font-size: clamp(1.8rem, 4vw, 2.7rem); letter-spacing: -.04em; }
  strong { border-radius: .45rem; padding: .4rem .75rem; color: white; background: #26644f; }
  .fail { background: #972e40; }
  main { display: grid; grid-template-columns: minmax(0, 21rem) minmax(0, 1fr); gap: 1rem; }
  section { border: 1px solid #cdd8e3; border-radius: .75rem; padding: 1rem; background: white; }
  h2 { margin: 0 0 .9rem; font-size: 1.05rem; }
  dl { margin: 0; }
  dl > div { padding: .48rem 0; border-bottom: 1px solid #e0e8ef; }
  dt { color: #465871; font-size: .8rem; }
  dd { margin: .2rem 0 0; overflow-wrap: anywhere; font-family: ui-monospace, monospace; font-size: .86rem; }
  img { display: block; width: 100%; height: auto; border: 1px solid #d9e0e8; border-radius: .35rem; }
  p { color: #465871; font-size: .85rem; }
  @media (max-width: 690px) { body { padding: 1rem; } main { grid-template-columns: minmax(0, 1fr); } }
</style>
</head>
<body>
<header><h1>Preview Handoff</h1><strong class="${result.passed ? 'pass' : 'fail'}">${result.passed ? 'Passed' : 'Failed'}</strong></header>
<main>
  <section aria-labelledby="check"><h2 id="check">Page check</h2><dl>${properties}</dl>
    <p>To reproduce, use the same static build and run Preview Handoff with the route, selector and expected text above. Compare the build fingerprint and check result.</p></section>
  <section aria-labelledby="preview"><h2 id="preview">Browser capture</h2>
    <img alt="Screenshot of the tested page" src="data:image/png;base64,${result.screenshot.toString('base64')}"></section>
</main>
</body>
</html>
`;
}
