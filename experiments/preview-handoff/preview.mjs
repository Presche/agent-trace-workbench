import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, basename, join, relative, isAbsolute, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { capturePage } from './browser.mjs';
import { renderReport } from './report.mjs';
import { serveSite, snapshotSite } from './site.mjs';

const usage = `Preview Handoff (Node.js 22+)

node experiments/preview-handoff/preview.mjs --site DIRECTORY --browser EXECUTABLE
  --output FILE.html --selector CSS --expect TEXT [--path /] [--commit SHA]

Exit 0: page check passed. Exit 1: page check failed and a report was created.
Exit 2: input, browser, or output error.`;

async function main() {
  const string = { type: 'string' };
  const { values } = parseArgs({
    options: { site: string, browser: string, output: string, selector: string,
      expect: string, path: string, commit: string, help: { type: 'boolean' } },
  });
  if (values.help) {
    console.log(usage);
    return 0;
  }
  if (!values.site || !values.browser || !values.output?.toLowerCase().endsWith('.html') ||
      !values.selector?.trim() || values.selector.length > 200 || !values.expect?.trim() || values.expect.length > 200) {
    throw new Error('Supply a build directory, browser executable, HTML output path, selector and expected text. See --help.');
  }
  if (values.commit !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(values.commit)) {
    throw new Error('Supply a full Git commit ID.');
  }
  const path = values.path ?? '/';
  if (!path.startsWith('/') || path.startsWith('//') || /[\\\x00-\x20\x7f]/.test(path) || path.length > 500) {
    throw new Error('Supply a local URL path such as / or /settings/. Encode spaces as %20.');
  }

  const root = await realpath(values.site);
  const browser = await realpath(values.browser);
  const output = join(await realpath(dirname(values.output)), basename(values.output));
  const fromSite = relative(root, output);
  if (!isAbsolute(fromSite) && fromSite !== '..' && !fromSite.startsWith('..' + sep)) {
    throw new Error('Write the report outside the build directory.');
  }
  const site = await snapshotSite(root);
  const scratch = await realpath(tmpdir());
  const profile = await mkdtemp(join(scratch, 'preview-browser-'));
  let server;
  let result;
  try {
    server = await serveSite(site);
    const url = new URL(path, 'http://127.0.0.1:' + server.address().port).href;
    result = await capturePage({ browser, url, selector: values.selector, expected: values.expect, profile });
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    const resolved = await realpath(profile);
    if (resolved !== profile || dirname(resolved) !== scratch) throw new Error('Unexpected browser profile directory.');
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  const report = renderReport({ path, selector: values.selector, expected: values.expect,
    commit: values.commit, digest: site.digest, result });
  await writeFile(output, report, { encoding: 'utf8', flag: 'wx' });
  console.log((result.passed ? 'PASS' : 'FAIL') + '  Report: ' + output);
  return result.passed ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error.code ? 'Could not complete the preview (' + error.code + ').' : error.message);
  process.exitCode = 2;
}
