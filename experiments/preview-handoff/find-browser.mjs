import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, isAbsolute, join, resolve } from 'node:path';

function installedLocations() {
  if (process.platform === 'win32') {
    const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles,
      process.env.ProgramW6432, process.env.LOCALAPPDATA].filter(path => path && isAbsolute(path));
    const browsers = ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe',
      'Chromium/Application/chrome.exe'];
    return browsers.flatMap(browser => roots.map(root => join(root, browser)));
  }
  if (process.platform === 'darwin') {
    const roots = ['/Applications', join(homedir(), 'Applications')];
    const browsers = ['Microsoft Edge', 'Google Chrome', 'Chromium'];
    return browsers.flatMap(browser => roots.map(root => join(root, browser + '.app', 'Contents', 'MacOS', browser)));
  }
  if (process.platform === 'linux') {
    return ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium',
      '/opt/google/chrome/chrome', '/opt/microsoft/msedge/msedge'];
  }
  return [];
}

async function executable(path) {
  try {
    const selected = resolve(path);
    const target = await realpath(selected);
    if (process.platform === 'win32' && extname(target).toLowerCase() !== '.exe') return null;
    if (!(await stat(target)).isFile()) return null;
    await access(target, constants.X_OK);
    // Snap uses the invocation name to select the app. Validate the target, then launch via the selected path.
    return selected;
  } catch {
    return null;
  }
}

export async function findBrowser(explicit) {
  const selected = explicit ?? process.env.PREVIEW_BROWSER;
  if (explicit !== undefined || selected) {
    const path = selected?.trim() && await executable(selected);
    if (path) return path;
    const option = explicit === undefined ? 'PREVIEW_BROWSER' : '--browser';
    throw new Error('The path supplied by ' + option + ' must name an executable browser file.');
  }
  for (const candidate of new Set(installedLocations())) {
    const path = await executable(candidate);
    if (path) return path;
  }
  throw new Error('Could not find an installed Edge, Chrome, or Chromium browser. Set PREVIEW_BROWSER or pass --browser with its executable path.');
}
