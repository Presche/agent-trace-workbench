import { createHash } from 'node:crypto';
import { installSetFilters } from './set-report-client.mjs';

// HTML parsing normalizes line endings before verifying inline script hashes.
const filterScript = '(' + installSetFilters.toString().replace(/\r\n?/g, '\n') + ')();';
const scriptHash = createHash('sha256').update(filterScript).digest('base64');
const statuses = {
  changed: 'Changed', resized: 'Resized', added: 'Added', removed: 'Removed',
  unsupported: 'Unsupported', unchanged: 'Unchanged',
};
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = value => String(value).replace(/[&<>"']/g, character => entities[character]);
const numbers = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 8 });

function dimensions(size) {
  return size.width + ' × ' + size.height + ' px';
}

function evidence(row) {
  const fields = [];
  if (row.beforeSize) fields.push(['Before size', dimensions(row.beforeSize)]);
  if (row.afterSize) fields.push(['After size', dimensions(row.afterSize)]);
  if (Number.isSafeInteger(row.changedPixels) && row.totalPixels > 0) {
    fields.push(['Changed pixels', numbers.format(row.changedPixels) + ' of ' +
      numbers.format(row.totalPixels) + ' (' + percent.format(row.changedPixels / row.totalPixels) + ')']);
  }
  if (row.bounds) fields.push(['Changed bounds (origin at top left)',
    'x ' + row.bounds.x + ', y ' + row.bounds.y + ' · ' + dimensions(row.bounds)]);
  if (row.reason) fields.push(['Details', row.reason]);
  const metadata = fields.map(([label, value]) =>
    '<div><dt>' + label + '</dt><dd>' + escape(value) + '</dd></div>').join('');
  const images = [['Before', row.beforeImage], ['After', row.afterImage], ['Changed pixels highlighted', row.overlay]]
    .filter(([, bytes]) => bytes instanceof Uint8Array && bytes.length > 0)
    .map(([caption, bytes]) => '<figure><figcaption>' + caption + '</figcaption><img loading="lazy" alt="' +
      caption + ' · ' + escape(row.path) + '" src="data:image/png;base64,' +
      Buffer.from(bytes).toString('base64') + '"></figure>').join('');
  return (metadata ? '<dl class="fields">' + metadata + '</dl>' : '') +
    (images ? '<div class="images">' + images + '</div>' : '<p>Image samples were omitted for this entry.</p>');
}

export function renderSetReport({ rows, counts, skippedSymlinks }) {
  const groups = Map.groupBy(rows, row => row.status);
  const overview = Object.entries(statuses).map(([key, label]) =>
    '<div><dt>' + label + '</dt><dd>' + numbers.format(counts[key] ?? 0) + '</dd></div>').join('');
  const options = Object.entries(statuses).map(([key, label]) =>
    '<option value="' + key + '">' + label + '</option>').join('');
  const findings = Object.entries(statuses).filter(([key]) => key !== 'unchanged')
    .flatMap(([key, label]) => (groups.get(key) ?? []).map(row =>
      '<details class="entry"><summary><span class="badge ' + key + '" data-status="' + key + '">' + label + '</span> ' +
      '<bdi>' + escape(row.path) + '</bdi></summary>' + evidence(row) + '</details>')).join('\n');
  const unchanged = groups.get('unchanged') ?? [];
  const unchangedList = unchanged.length ? '<details class="stable"><summary>Unchanged screenshots (' +
    numbers.format(unchanged.length) + ')</summary><ul>' +
    unchanged.map(row => '<li><bdi>' + escape(row.path) + '</bdi></li>').join('') + '</ul></details>' : '';
  const review = findings || '<p>' + (rows.length ? 'All screenshots matched.' : 'No screenshots found in either set.') + '</p>';
  const skipped = skippedSymlinks?.before || skippedSymlinks?.after
    ? '<p>Skipped symbolic links: ' + numbers.format(skippedSymlinks.before) + ' before, ' + numbers.format(skippedSymlinks.after) + ' after.</p>'
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash}'; base-uri 'none'; form-action 'none'">
<title>Screenshot set review · Preview Handoff</title>
<style>
  :root { color-scheme: light; font-family: system-ui, sans-serif; color: #172439; background: #edf1f5; }
  * { box-sizing: border-box; }
  body { margin: 0 auto; padding: 1.5rem; max-width: 76rem; }
  h1 { font-size: clamp(1.8rem, 4vw, 2.7rem); letter-spacing: -.04em; margin: .3rem 0 1rem; }
  h2 { font-size: 1.05rem; margin: 0 0 .75rem; }
  [hidden] { display: none !important; }
  section, .stable { background: white; border: 1px solid #cdd8e3; border-radius: .75rem; padding: 1rem; margin: 0 0 1rem; }
  dl, figure { margin: 0; }
  .counts, .fields, .images { display: grid; gap: .75rem 1rem; grid-template-columns: repeat(auto-fit, minmax(min(9rem, 100%), 1fr)); }
  dt, figcaption, p { font-size: .9rem; color: #465871; }
  dd { margin: .2rem 0 0; overflow-wrap: anywhere; }
  .counts dd { font-weight: 700; font-size: 1.4rem; font-variant-numeric: tabular-nums; }
  .entry { border-top: 1px solid #d9e0e8; }
  summary { padding: .7rem .2rem; cursor: pointer; overflow-wrap: anywhere; }
  :focus-visible { outline: 2px solid #28559b; outline-offset: 2px; }
  .filters { display: grid; grid-template-columns: minmax(12rem, 2fr) minmax(8rem, 1fr) auto;
    gap: .6rem 1rem; align-items: end; margin: 1.25rem 0; }
  .filters label { display: grid; gap: .3rem; font-size: .9rem; font-weight: 650; }
  .filters input, .filters select, .filters button { font: inherit; min-height: 2.6rem;
    padding: .4rem .7rem; border: 1px solid #8493a3; border-radius: .35rem; background: white; color: inherit; }
  .filters button { cursor: pointer; }
  .filters button:disabled { color: #626d7a; cursor: default; }
  #filter-count { grid-column: 1 / -1; margin: 0; font-variant-numeric: tabular-nums; }
  #filter-empty { padding: 1rem; border: 1px solid #cdd8e3; border-radius: .75rem; background: white; }
  .badge { display: inline-block; margin: 0 .35rem 0 .15rem; padding: .15rem .5rem; border-radius: .4rem; font-weight: 650; font-size: .85rem; background: #e3ebf4; color: #364b63; }
  .changed, .removed { background: #f9e5e8; color: #7c2334; }
  .resized, .unsupported { background: #f8ebce; color: #644917; }
  .added { background: #dceee6; color: #24533f; }
  bdi, .fields dd { font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
  .fields, .images { margin: .4rem 0 1rem; }
  .images { grid-template-columns: repeat(auto-fit, minmax(min(19rem, 100%), 1fr)); }
  img { display: block; width: 100%; height: auto; border: 1px solid #d9e0e8; border-radius: .35rem; }
  figcaption { margin-bottom: .4rem; }
  .stable summary { font-weight: 650; }
  .stable ul { padding-left: 1.5rem; line-height: 1.7; }
  @media (max-width: 690px) { body { padding: 1rem; } }
  @media (max-width: 540px) { .filters { grid-template-columns: minmax(0, 1fr) auto; } .filters label:first-child { grid-column: 1 / -1; } }
</style></head><body><main>
<h1>Screenshot set review</h1>
<section aria-labelledby="overview"><h2 id="overview">Comparison overview</h2><dl class="counts">${overview}</dl>${skipped}</section>
<div id="review-filters" role="search" aria-label="Filter screenshots" class="filters" hidden>
<label for="path-filter">Find by path<input id="path-filter" type="search" autocomplete="off" spellcheck="false"></label>
<label for="status-filter">Status<select id="status-filter"><option value="all">All statuses</option>${options}</select></label>
<button type="button" id="clear-filters">Clear filters</button>
<p id="filter-count" role="status" aria-live="polite" aria-atomic="true"></p></div>
<p id="filter-empty" hidden>No screenshots match these filters.</p>
<section id="review-section" aria-labelledby="review"><h2 id="review">Screenshots to review</h2>${review}</section>
${unchangedList}</main><script>${filterScript}</script></body></html>\n`;
}
