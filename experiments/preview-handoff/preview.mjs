import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, basename, join, relative, isAbsolute, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { capturePage } from './browser.mjs';
import { findBrowser } from './find-browser.mjs';
import { compareScreenshots } from './pixel-diff.mjs';
import { renderComparison, renderReport } from './report.mjs';
import { serveSite, snapshotSite } from './site.mjs';

const usage = `Preview Handoff (Node.js 22+)

node experiments/preview-handoff/preview.mjs --site DIRECTORY [--browser EXECUTABLE]
  --output FILE.html --selector CSS --expect TEXT [--path /] [--commit SHA]
  [--baseline-site DIRECTORY [--baseline-commit SHA]] [--viewport WIDTHxHEIGHT]

Exit 0: candidate passed. Exit 1: candidate failed and a report was created.
Exit 2: input, browser, or output error.`;

function parseViewport(value = '1280x800') {
  const dimensions = /^(\d{1,4})x(\d{1,4})$/i.exec(value);
  const width = Number(dimensions?.[1]);
  const height = Number(dimensions?.[2]);
  if (!dimensions || width < 1 || height < 1 || width > 4096 || height > 4096 || width * height > 4_000_000) {
    throw new Error('Use --viewport WIDTHxHEIGHT, up to 4,096 per side and 4 million pixels.');
  }
  return { width, height };
}

async function captureBuild(root, commit, { path, selector, expected, browser, viewport }) {
  const site = await snapshotSite(root);
  const scratch = await realpath(tmpdir());
  const profile = await mkdtemp(join(scratch, 'preview-browser-'));
  let server;
  try {
    server = await serveSite(site);
    const url = new URL(path, 'http://127.0.0.1:' + server.address().port).href;
    const result = await capturePage({ browser, url, selector, expected, profile, viewport });
    return { commit, digest: site.digest, result };
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    const resolved = await realpath(profile);
    if (resolved !== profile || dirname(resolved) !== scratch) throw new Error('Unexpected browser profile directory.');
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function main() {
  const string = { type: 'string' };
  const { values } = parseArgs({
    options: { site: string, 'baseline-site': string, 'baseline-commit': string, browser: string, output: string, selector: string,
      expect: string, path: string, commit: string, viewport: string, help: { type: 'boolean' } },
  });
  if (values.help) {
    console.log(usage);
    return 0;
  }
  if (!values.site || !values.output?.toLowerCase().endsWith('.html') ||
      !values.selector?.trim() || values.selector.length > 200 || !values.expect?.trim() || values.expect.length > 200) {
    throw new Error('Supply a build directory, HTML output path, selector and expected text. See --help.');
  }
  const baselineSite = values['baseline-site'];
  const baselineCommit = values['baseline-commit'];
  if (baselineSite !== undefined && !baselineSite.trim()) throw new Error('Supply a baseline build directory.');
  if (baselineCommit !== undefined && !baselineSite) throw new Error('--baseline-commit requires --baseline-site.');
  for (const commit of [values.commit, baselineCommit]) {
    if (commit !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(commit)) {
      throw new Error('Supply a full Git commit ID.');
    }
  }
  const path = values.path ?? '/';
  if (!path.startsWith('/') || path.startsWith('//') || /[\\\x00-\x20\x7f]/.test(path) || path.length > 500) {
    throw new Error('Supply a local URL path such as / or /settings/. Encode spaces as %20.');
  }

  const viewport = parseViewport(values.viewport);
  const root = await realpath(values.site);
  const baselineRoot = baselineSite ? await realpath(baselineSite) : undefined;
  const output = join(await realpath(dirname(values.output)), basename(values.output));
  for (const directory of [root, baselineRoot].filter(Boolean)) {
    const fromSite = relative(directory, output);
    if (!isAbsolute(fromSite) && fromSite !== '..' && !fromSite.startsWith('..' + sep)) {
      throw new Error('Write the report outside the build directories.');
    }
  }
  const browser = await findBrowser(values.browser);
  const settings = { path, selector: values.selector, expected: values.expect, browser, viewport };
  const baseline = baselineRoot ? await captureBuild(baselineRoot, baselineCommit, settings) : null;
  const candidate = await captureBuild(root, values.commit, settings);
  const report = baseline
    ? renderComparison({ ...settings, baseline, candidate,
      visual: compareScreenshots(baseline.result.screenshot, candidate.result.screenshot) })
    : renderReport({ ...settings, ...candidate });
  await writeFile(output, report, { encoding: 'utf8', flag: 'wx' });
  if (baseline) console.log('Baseline ' + (baseline.result.passed ? 'PASS' : 'FAIL') +
    ' / Candidate ' + (candidate.result.passed ? 'PASS' : 'FAIL'));
  console.log((candidate.result.passed ? 'PASS' : 'FAIL') + '  Report: ' + output);
  return candidate.result.passed ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error.code ? 'Could not complete the preview (' + error.code + ').' : error.message);
  process.exitCode = 2;
}
