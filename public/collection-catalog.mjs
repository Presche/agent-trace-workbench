export const T3_SAMPLE = 't3-thread-snapshot.json';

// Public sample names also appear in the user's inbox and exported handoff.
export const COLLECTION_SAMPLE_FILES = Object.freeze({
  'codex-baseline.jsonl': 'fixtures/codex-baseline.jsonl',
  'acp-candidate.jsonl': 'fixtures/acp-candidate.jsonl',
  'codex-history-candidate.jsonl': 'fixtures/history-candidate.jsonl',
  [T3_SAMPLE]: 'fixtures/t3-thread-snapshot.json',
});

export const COLLECTION_SAMPLES = Object.freeze(
  Object.keys(COLLECTION_SAMPLE_FILES).filter(name => name !== T3_SAMPLE),
);
