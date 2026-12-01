const limit = 50;
const diffOptions = [
  '--patch', '--binary', '--full-index', '--no-commit-id', '--no-ext-diff', '--no-textconv',
  '--no-renames', '--no-color', '--no-relative', '--submodule=short', '--ignore-submodules=none',
  '--src-prefix=a/', '--dst-prefix=b/', '--diff-algorithm=myers', '--unified=3', '--inter-hunk-context=0',
];

async function history(git, commit, count) {
  const result = await git(['rev-list', '--first-parent', '--parents', '--max-count=' + count, commit, '--']);
  if (result.code !== 0) throw new Error('Could not read local commit history.');
  const rows = result.stdout.trim().split(/\r?\n/).map((line) => line.split(' '));
  if (rows[0][0] !== commit || rows.some((row) =>
    row.some((id) => id.length !== commit.length || /[^0-9a-f]/.test(id)))) {
    throw new Error('Git returned invalid commit history.');
  }
  return rows;
}

async function fingerprint(git, commit, parent) {
  const revisions = parent ? [parent, commit] : ['--root', commit];
  const patch = await git(['diff-tree', '-r', ...diffOptions, ...revisions, '--'], { binary: true });
  if (patch.code !== 0) throw new Error('Could not read the local Git patch.');
  if (!patch.stdout.length) return null;
  // Keep the original bytes, including non-UTF-8 file contents, all the way to Git.
  const result = await git(['patch-id', '--verbatim'], { input: patch.stdout });
  const ids = result.stdout.trim().split(' ');
  if (result.code !== 0 || ids.length !== 2 || ids.some((id) =>
    id.length !== commit.length || /[^0-9a-f]/.test(id))) {
    throw new Error('Could not calculate a Git patch ID.');
  }
  return ids[0];
}

async function sourceBase(git, commit, base) {
  if (!base) {
    const [[, ...parents]] = await history(git, commit, 1);
    if (parents.length !== 1) throw new Error('The source commit needs a single local parent. Supply an explicit ancestor as the base.');
    return parents[0];
  }
  const type = await git(['cat-file', '-t', base]);
  if (type.code !== 0 || type.stdout.trim() !== 'commit') throw new Error('The base must be a locally available Git commit.');
  const ancestor = await git(['merge-base', '--is-ancestor', base, commit]);
  if (ancestor.code !== 0) throw new Error('The base must be a local ancestor of the source commit.');
  return base;
}

export async function findPatchMatches(git, commit, requestedBase, checkouts) {
  const base = await sourceBase(git, commit, requestedBase);
  const target = await fingerprint(git, commit, base).catch((error) => {
    throw new Error('Could not fingerprint the source patch. Check that its objects are local and its diff fits the 1 MiB output and lookup time limits.', { cause: error });
  });
  if (!target) throw new Error('The source patch is empty. Choose a base and commit with different trees.');

  const report = { base, limit, skippedCandidates: 0, truncatedCheckouts: 0, incompleteCheckouts: 0 };
  const fingerprints = new Map();
  let shallow;
  for (const checkout of checkouts) {
    checkout.patchMatches = [];
    if (checkout.relationship !== 'not-reachable') continue;
    const rows = await history(git, checkout.head, limit + 1).catch(() => null);
    if (!rows) {
      report.incompleteCheckouts++;
      continue;
    }
    if (rows.length > limit) report.truncatedCheckouts++;
    let incomplete = false;
    for (const [candidate, parent] of rows.slice(0, limit)) {
      if (!fingerprints.has(candidate)) {
        try {
          // A shallow boundary hides its real parent. Treating it as an initial
          // commit could make the entire checkout appear to be an addition.
          if (!parent) {
            shallow ??= await git(['rev-parse', '--is-shallow-repository']);
            if (shallow.code !== 0 || shallow.stdout.trim() !== 'false') throw new Error('Missing parent history.');
          }
          fingerprints.set(candidate, await fingerprint(git, candidate, parent));
        } catch {
          fingerprints.set(candidate, undefined);
          report.skippedCandidates++;
        }
      }
      const id = fingerprints.get(candidate);
      if (id === undefined) incomplete = true;
      if (id === target) checkout.patchMatches.push(candidate);
    }
    if (incomplete) report.incompleteCheckouts++;
  }
  return report;
}
