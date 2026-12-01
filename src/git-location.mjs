import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { findPatchMatches } from './git-patch.mjs';

const objectIdLength = { sha1: 40, sha256: 64 };
const commonDirArgs = ['--path-format=absolute', '--git-common-dir'];
const lineEnding = process.platform === 'win32' ? /\r?\n$/ : /\n$/;

function isObjectId(value) {
  return typeof value === 'string' && (value.length === 40 || value.length === 64)
    && !/[^0-9a-f]/i.test(value);
}

function createGitReader(cwd) {
  // Git environment overrides can redirect a command away from its working directory.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  env.GIT_ALLOW_PROTOCOL = '';
  const deadline = performance.now() + 30_000;

  return (args, { input, binary = false } = {}) => new Promise((resolveCommand, reject) => {
    const timeout = Math.min(10_000, Math.floor(deadline - performance.now()));
    if (timeout <= 0) {
      reject(new Error('Git worktree lookup timed out.'));
      return;
    }
    const child = execFile('git', ['--no-lazy-fetch', '--no-optional-locks', '--no-replace-objects', ...args], {
      cwd, env, timeout, encoding: binary ? null : 'utf8', maxBuffer: 1024 * 1024, windowsHide: true,
    }, (error, stdout) => {
      if (!error || typeof error.code === 'number') {
        resolveCommand({ code: error?.code ?? 0, stdout });
      } else if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        reject(new Error('Git worktree lookup exceeded its output limit.'));
      } else if (error.killed) {
        reject(new Error('Git worktree lookup timed out.'));
      } else if (error.code === 'ENOENT') {
        reject(new Error('Could not run Git. Check that Git is installed and the repository directory is still available.'));
      } else {
        reject(new Error('Could not run Git for worktree lookup.'));
      }
    });
    if (input !== undefined) {
      child.stdin.on('error', () => reject(new Error('Could not supply input to Git for worktree lookup.')));
      child.stdin.end(input);
    }
  });
}

function parseWorktrees(output) {
  const checkouts = [];
  for (const record of output.split('\0\0')) {
    if (!record) continue;
    const fields = new Map(record.split('\0').map((field) => {
      const space = field.indexOf(' ');
      return space === -1 ? [field, ''] : [field.slice(0, space), field.slice(space + 1)];
    }));
    if (fields.has('bare')) continue;
    const path = fields.get('worktree');
    if (!path) throw new Error('Git returned an invalid worktree listing.');
    const head = fields.get('HEAD')?.toLowerCase();
    checkouts.push({
      path,
      branch: fields.get('branch')?.replace(/^refs\/heads\//, '') ?? null,
      head: isObjectId(head) && !/^0+$/.test(head) ? head : null,
      relationship: 'unavailable',
      prunable: fields.has('prunable'),
    });
  }
  return checkouts;
}

export async function locateWorktrees(repository, commit, { matchPatch = false, base } = {}) {
  if (!isObjectId(commit)) throw new Error('Provide a full 40- or 64-character hexadecimal commit ID.');
  if (base !== undefined) {
    if (!matchPatch) throw new Error('Patch matching must be enabled to supply a base.');
    if (!isObjectId(base) || base.length !== commit.length) {
      throw new Error('Provide a full hexadecimal base commit ID in the same object format as the commit.');
    }
    base = base.toLowerCase();
  }
  if (typeof repository !== 'string' || !repository.trim() || repository.includes('\0')) {
    throw new Error('Provide a Git repository directory.');
  }
  const cwd = resolve(repository);
  const directory = await stat(cwd).catch(() => null);
  if (!directory?.isDirectory()) throw new Error('Could not open the Git repository directory.');

  commit = commit.toLowerCase();
  const git = createGitReader(cwd);
  const repositoryInfo = await git(['rev-parse', '--show-object-format=storage', ...commonDirArgs]);
  if (repositoryInfo.code === 129) throw new Error('Worktree lookup requires Git 2.45 or newer.');
  if (repositoryInfo.code !== 0) throw new Error('Could not read a Git repository from the selected directory.');
  const formatEnd = repositoryInfo.stdout.indexOf('\n');
  const format = repositoryInfo.stdout.slice(0, formatEnd).trim();
  const listedCommonDir = repositoryInfo.stdout.slice(formatEnd + 1).replace(lineEnding, '');
  if (commit.length !== objectIdLength[format]) {
    throw new Error('Commit ID length does not match the repository’s object format.');
  }
  const commonDir = await realpath(listedCommonDir).catch(() => null);
  if (!commonDir) throw new Error('Could not resolve the selected repository’s Git directory.');
  const object = await git(['cat-file', '-t', commit]);
  if (object.code !== 0 || object.stdout.trim() !== 'commit') {
    throw new Error(`Commit ${commit} is not available as a local Git commit.`);
  }

  const listing = await git(['worktree', 'list', '--porcelain', '-z']);
  if (listing.code !== 0) throw new Error('Could not list Git worktrees for the selected repository.');
  const checkouts = parseWorktrees(listing.stdout);
  const relationships = new Map([[commit, 'exact']]);
  for (const checkout of checkouts) {
    if (checkout.prunable || !checkout.head) continue;
    const marker = await stat(join(checkout.path, '.git')).catch(() => null);
    if (!marker?.isFile() && !marker?.isDirectory()) continue;
    // A registered path can be reused by a different repository or move since listing.
    const current = await git(['-C', checkout.path, 'rev-parse', ...commonDirArgs, '--verify', 'HEAD']);
    if (current.code !== 0) continue;
    const currentInfo = current.stdout.replace(lineEnding, '');
    const currentHeadStart = currentInfo.lastIndexOf('\n') + 1;
    const currentHead = currentInfo.slice(currentHeadStart);
    if (currentHead !== checkout.head) continue;
    const listedCurrentDir = currentInfo.slice(0, currentHeadStart).replace(lineEnding, '');
    const currentDir = await realpath(listedCurrentDir).catch(() => null);
    if (!currentDir || relative(commonDir, currentDir)) continue;
    if (!relationships.has(checkout.head)) {
      const ancestry = await git(['merge-base', '--is-ancestor', commit, checkout.head]);
      const relationship = ancestry.code === 0 ? 'contains' : ancestry.code === 1 ? 'not-reachable' : 'unavailable';
      relationships.set(checkout.head, relationship);
    }
    checkout.relationship = relationships.get(checkout.head);
  }
  const result = { commit, checkouts };
  if (matchPatch) result.patchSearch = await findPatchMatches(git, commit, base, checkouts);
  return result;
}
