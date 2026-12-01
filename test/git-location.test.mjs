import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { locateWorktrees } from '../src/git-location.mjs';

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=Trace Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    cwd,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    },
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  }).trim();
}

async function createRepository(t, format = 'sha1') {
  // Windows runners can expose TEMP through a DOS short path. Git reports the
  // resolved checkout path, so use the same canonical root for test assertions.
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'trace-worktrees-'));
  t.after(async () => {
    assert.equal(dirname(root), temp);
    await rm(root, { recursive: true, force: true });
  });
  const main = join(root, 'main checkout');
  await mkdir(main);
  git(main, 'init', '--quiet', '--template=', '--initial-branch=main', `--object-format=${format}`);
  git(main, 'commit', '--quiet', '--allow-empty', '-m', 'Initial commit');
  return { root, main, initial: git(main, 'rev-parse', 'HEAD') };
}

test('worktree lookup finds a merge after the original checkout is removed', async (t) => {
  const { root, main } = await createRepository(t);
  const feature = join(root, 'feature checkout');
  const detached = join(root, 'detached checkout');
  const stale = join(root, 'stale checkout');
  const locked = join(root, 'locked checkout');
  const missingLocked = join(root, 'missing locked checkout');
  git(main, 'worktree', 'add', '--quiet', '-b', 'feature', feature);
  git(feature, 'commit', '--quiet', '--allow-empty', '-m', 'Feature commit');
  const commit = git(feature, 'rev-parse', 'HEAD');
  git(main, 'merge', '--quiet', '--no-ff', '-m', 'Merge feature', 'feature');
  const merge = git(main, 'rev-parse', 'HEAD');
  git(main, 'worktree', 'remove', feature);
  git(main, 'branch', '--quiet', '-d', 'feature');
  git(main, 'worktree', 'add', '--quiet', '--detach', detached, commit);
  git(main, 'worktree', 'add', '--quiet', '--detach', stale, commit);
  git(main, 'worktree', 'add', '--quiet', '--detach', '--lock', locked, merge);
  git(main, 'worktree', 'add', '--quiet', '--detach', '--lock', missingLocked, commit);
  await rename(stale, join(root, 'moved stale checkout'));
  await rename(locked, join(root, 'moved locked checkout'));
  await rename(missingLocked, join(root, 'moved missing locked checkout'));
  await mkdir(locked);
  git(locked, 'init', '--quiet', '--template=', '--initial-branch=main', '--object-format=sha1');
  await cp(join(main, '.git', 'objects'), join(locked, '.git', 'objects'), { recursive: true });
  git(locked, 'update-ref', 'HEAD', merge);
  assert.equal(git(locked, 'rev-parse', 'HEAD'), merge);

  const result = await locateWorktrees(detached, commit.toUpperCase());
  const checkouts = new Map(result.checkouts.map(({ path, ...details }) => [relative(root, path), details]));
  assert.equal(result.commit, commit);
  assert.equal(checkouts.size, 5);
  assert.deepEqual(checkouts.get('main checkout'), { branch: 'main', head: merge, relationship: 'contains', prunable: false });
  assert.deepEqual(checkouts.get('detached checkout'), { branch: null, head: commit, relationship: 'exact', prunable: false });
  assert.deepEqual(checkouts.get('stale checkout'), { branch: null, head: commit, relationship: 'unavailable', prunable: true });
  assert.deepEqual(checkouts.get('locked checkout'), { branch: null, head: merge, relationship: 'unavailable', prunable: false });
  assert.deepEqual(checkouts.get('missing locked checkout'), { branch: null, head: commit, relationship: 'unavailable', prunable: false });

  function locateWithCli(...args) {
    const json = execFileSync(process.execPath, ['src/cli.mjs', 'locate-worktree', '--repo', detached, '--json', ...args], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, GIT_DIR: join(root, 'missing-override') },
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
    });
    return JSON.parse(json);
  }
  assert.deepEqual(locateWithCli('--commit', commit), { source: 'explicit', ...result });
  const session = join(root, 'rollout fixture.jsonl');
  const header = { type: 'session_meta', payload: {
    id: '00000000-0000-4000-8000-000000000001', cwd: feature, git: { commit_hash: commit },
  } };
  await writeFile(session, `${JSON.stringify(header)}\n`);
  assert.deepEqual(locateWithCli(session), { source: 'session-start', ...result });
});

test('an off-HEAD commit is distinct from an unavailable commit ID', async (t) => {
  const { root, main, initial } = await createRepository(t);
  const side = join(root, 'side checkout');
  git(main, 'worktree', 'add', '--quiet', '-b', 'feature/off-head', side);
  git(side, 'commit', '--quiet', '--allow-empty', '-m', 'Unmerged commit');
  const commit = git(side, 'rev-parse', 'HEAD');
  git(main, 'worktree', 'remove', side);

  const result = await locateWorktrees(main, commit);
  assert.equal(result.commit, commit);
  assert.equal(result.checkouts.length, 1);
  const [{ path, ...details }] = result.checkouts;
  assert.equal(relative(main, path), '');
  assert.deepEqual(details, { branch: 'main', head: initial, relationship: 'not-reachable', prunable: false });
  await assert.rejects(locateWorktrees(main, '1'.repeat(40)), /not available as a local Git commit/);
  await assert.rejects(locateWorktrees(main, git(main, 'rev-parse', 'HEAD^{tree}')), /not available as a local Git commit/);
  await assert.rejects(locateWorktrees(main, `${commit}\n`), /full 40- or 64-character hexadecimal commit ID/);
  await assert.rejects(locateWorktrees(root, commit), /Could not read a Git repository/);
});

test('worktree lookup accepts full SHA-256 IDs and rejects 40-character abbreviations', async (t) => {
  const { main, initial } = await createRepository(t, 'sha256');
  assert.equal(initial.length, 64);
  const result = await locateWorktrees(main, initial);
  assert.equal(result.checkouts[0].relationship, 'exact');
  await assert.rejects(locateWorktrees(main, initial.slice(0, 40)), /does not match the repository/);
});
