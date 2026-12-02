# Agent Trace Workbench

English · [简体中文](README.zh-CN.md)

See where an agent run failed and what finished before you pick it back up. Open one run for a summary or add a second run to compare behavior after an SDK, tool, or adapter update. Run the same review and comparison from a terminal or in CI.

**[Download the offline run inbox](https://github.com/Presche/agent-trace-workbench/raw/refs/heads/main/offline/run-inbox.html)** and open the saved HTML in Edge or Chrome. The inbox and its downloadable handoffs are available in English and Simplified Chinese. Choose **Try a sample collection** to see a failed command, or drop in your own saved runs. The inbox works without installing Node.js, starting a server or connecting to the internet.

- Codex session files and CLI run files show recorded turns and command outcomes.
- ACP captures expose request outcomes, tool transitions, connection changes and replay markers.
- OTLP traces expose span parentage, outcomes, elapsed time and an allowlist of inference token counts.
- T3 Code thread snapshots show the recorded state and pending requests at export time.
- The browser reads captures locally. The server binds to loopback and serves the application and demo fixtures.

To review the web app an agent built, [Preview Handoff](experiments/preview-handoff/) compares two static builds in a local browser and exports one offline report with screenshots and highlighted changes.
Already have before and after PNGs? Download and open the [offline screenshot comparer](experiments/preview-handoff/image-review.html?raw=1) to see which pixels changed.
For a release with screenshots from several pages, [compare two screenshot folders](experiments/preview-handoff/#compare-two-screenshot-folders) to get a single HTML review or a JSON result for CI.

## Run the workbench

Requires Node.js 22 or later. There are no runtime dependencies to install.

```sh
npm test
npm start
```

Open the loopback URL printed by the server. Choose **Codex session** under **Try a sample** to see a completed turn with a failed command. The overview links to the first recorded failure, shows the last successful step and exports a Markdown handoff. A capture that stops before a terminal event is marked incomplete. Add a second run of the same format to inspect comparison changes or download a JSON report.

### Pick up work across several sessions

Open the offline inbox, or choose **Review a collection of runs** on the local server's home page. Select up to 32 saved Codex, ACP, OpenTelemetry or T3 Code files. You can mix formats, and one capture can contain several runs. Filter by recorded failure, waiting, active at export, finished, stopped, unclear or unreadable. Only an explicit T3 Code snapshot can tell the inbox that the thread was active or waiting when it was exported. Search by filename or group and expand the row for evidence and a Markdown handoff.

Add captures as they arrive. Each new batch joins the open inbox, up to 32 files total. Your filters, expanded entries, and report selections stay in place. Each real file has a source number. If two projects both use `run.jsonl`, give their files different labels in the inbox and search by label. The labels stay in the current tab and are excluded from exported handoffs. Clear the inbox to start a fresh collection. The first batch of your own files replaces the demo.

Choose **Inspect steps** to open the selected run at its first recorded failure. Page through 40 steps at a time to see what happened before and after it. When the capture records a source line or exit code, the timeline includes it. Each step uses the reader's normalized activity label. Close the timeline to return to the same collection.

![Simplified Chinese offline inbox with two separately imported files named build.jsonl, each identified by its source number and label](docs/run-inbox-preview.png)

**Download collection report** saves the full collection as a standalone HTML file. To share only particular runs, expand each row, add it to the report and download the selection. Selections persist while you search and filter. A teammate can open the report offline and expand the evidence. Review the included filenames and group names before sharing.

[Market comparison and scope](docs/product-research.zh-CN.md) (Simplified Chinese).

To rebuild the downloadable inbox from this checkout, run `npm run build:inbox`. Open `offline/run-inbox.html` directly from disk. The parser, background worker, styles and demo files are included in that one file.

You can run the same review in a terminal:

```sh
node src/cli.mjs inbox fixtures/history-candidate.jsonl fixtures/acp-baseline.jsonl fixtures/otlp-candidate.json --json
node src/cli.mjs inbox fixtures/history-candidate.jsonl fixtures/codex-baseline.jsonl --html handoff.html
node src/cli.mjs timeline fixtures/history-candidate.jsonl
```

For a capture containing multiple groups, use `inspect` to list their IDs, then pass `--group ID` to `timeline`. Use `--page 1` to start at the beginning or `--json` for structured output. The HTML export requires a fresh filename. You can combine `--html` and `--json` to save the report and send JSON to standard output.

The inbox describes the events in the selected files. A capture that ends mid-turn can tell you where recording stopped. Check the agent itself for its current status. A collection holds up to 20,000 run groups. A file that would exceed the remaining space is listed for separate review, so each accepted file keeps all its groups. If a file cannot be included, the other results remain available and the CLI exits 2. Recorded task failures are valid review results.

## Use in CI

```sh
node src/cli.mjs inspect fixtures/acp-baseline.jsonl
node src/cli.mjs review fixtures/history-candidate.jsonl
node src/cli.mjs compare fixtures/acp-baseline.jsonl fixtures/acp-candidate.jsonl
node src/cli.mjs compare fixtures/otlp-baseline.json fixtures/otlp-candidate.json --json
```

Both example comparisons exit 1. The ACP candidate takes 200 ms longer to acknowledge a prompt, reports a failed tool and drops a replay marker. The OTLP candidate adds a successful tool and regresses two durations and one tool outcome. Comparing a fixture to itself exits 0. `review` exits 0 when a summary can be produced, including a summary of a failed run. Use `compare` to enforce a regression policy.

| Exit | Meaning |
| --- | --- |
| 0 | Inspection succeeded or the comparison passed |
| 1 | A comparison reported a regression or no available checkout contained the requested commit |
| 2 | An input, graph, or command error prevented a valid comparison |

Set `--max-increase-ms` and `--max-increase-percent` to change the default latency limits of 100 ms and 25%. A regression must exceed both limits. A positive increase over a zero-duration baseline has unbounded relative growth. Use `--baseline-group` and `--candidate-group` with identifiers from `inspect` for multi-group files.

## Input formats

### T3 Code thread snapshot

From a project with several T3 Code threads, export the project list once and drop it into the run inbox:

```powershell
t3 thread list --json | Out-File -Encoding utf8 t3-threads.json
```

Each row shows a thread's recorded state and item count. Thread numbers are the positions in the saved JSON array, starting at 1, even when the inbox sorts failures first. You can look up the matching title and ID in your original file. The project list leaves the run count, pending request count and error indicator unknown. Use a detailed snapshot when you need those fields.

From the project containing your T3 thread, replace `THREAD_ID` with its ID. Capture the state you want to review:

```sh
t3 thread show THREAD_ID --messages 0 --json > t3-thread.json
node src/cli.mjs review t3-thread.json
node src/cli.mjs inbox t3-thread.json fixtures/history-candidate.jsonl --html team-handoff.html
```

Use a shell that redirects output as UTF-8. With Windows PowerShell 5.1, use `t3 thread show THREAD_ID --messages 0 --json | Out-File -Encoding utf8 t3-thread.json`.

Open the JSON in the Workbench or include it alongside other captures in the run inbox. A snapshot records the thread's status and its reported counts at export time. For example, a waiting thread with one pending request tells a teammate where an answer may be needed. T3's `--messages 0` omits message bodies from the export. The original JSON can still include thread identifiers, a title and error text. The Workbench handoff retains only the reviewed status, counts and whether the export reported an error.

Use a Codex, ACP or OTLP capture to inspect individual steps. A T3 state snapshot has no step-by-step execution history. The adapter follows the [official T3 Code CLI at the December 1 nightly revision](https://github.com/pingdotgg/t3code/blob/eca5cb0c0f51c33faeb75d7fc7115729a7f20e28/apps/server/src/cli/thread.ts#L1123-L1162).

### Codex interactive history

Open a `rollout-*.jsonl` file from a dated folder under `~/.codex/sessions`. On a default Windows install, enter `%USERPROFILE%\.codex\sessions` in File Explorer. The file picker reads the file you select. You can review an existing session without sending a new prompt.

The browser imports the file in a background worker and shows progress. Use **Cancel import** or select another file to stop reading. The CLI uses the same streaming parser for session files.

The timeline and comparison show up to 50 rows at a time. Use **Find steps** with a value like `line:7205` to find an exact source or outcome line in a Codex or ACP capture. Evidence links take you to the matching step and page.

The importer recognizes recorded turn transitions and known command outcomes. A recorded aborted turn is shown as stopped. If there is no observed terminal event, the overview shows an incomplete capture. A truncated last JSON record can be reviewed up to the last valid line. Comparisons require a complete last record. Standard rollouts can omit approval requests, so the overview leaves their status unknown. Synthetic tests cover legacy and paginated records. See the [Codex rollout recorder](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/rollout/src/recorder.rs) and [persistence policy](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/rollout/src/policy.rs).

### Codex CLI JSONL

Use the event stream from [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive). Run the command in the project you want to review and open the resulting `run.jsonl`. PowerShell writes UTF-8 explicitly.

```powershell
codex exec --json "Summarize this repository." | Set-Content -Encoding utf8 run.jsonl
```

On macOS or Linux, use `codex exec --json "Summarize this repository." > run.jsonl`. For comparisons, pair this event stream with another CLI event stream. Pair interactive histories with other interactive histories.

When a command fails and Codex still completes the turn, the overview preserves both outcomes. It lists the relevant event line and exit code if available. Token counts reflect the usage reported at the last completed turn. Dedicated Codex fixtures are synthetic and follow the [upstream event](https://github.com/openai/codex/blob/main/sdk/typescript/src/events.ts) and [item](https://github.com/openai/codex/blob/main/sdk/typescript/src/items.ts) definitions.

### ACP JSONL

One JSON object per line. Capture the two stream directions at your client or adapter boundary, with one connection tag per transport instance. A transition can be recorded by a separate connection event.

```jsonl
{"connection":"first","from":"client","timestampMs":1000,"message":{"jsonrpc":"2.0","id":1,"method":"session/new","params":{}}}
{"connection":"first","from":"agent","timestampMs":1040,"message":{"jsonrpc":"2.0","id":1,"result":{"sessionId":"example"}}}
{"connection":"first","event":"disconnect","timestampMs":1100}
```

`timestampMs` is an optional nonnegative integer. Untimed frames retain their capture order. Duration for a request is time to its matching response. For ACP v2, a prompt response acknowledges insertion, while later session updates describe execution and completion. The two can therefore show different kinds of slowdown. See the [ACP v2 migration notes](https://agentclientprotocol.com/protocol/v2/migration).

The envelopes are compatible with captures used by [ACP Reconnect Lab](https://github.com/Presche/acp-reconnect-lab). Transcript recording is a separate milestone. Inspection does not start the agent or re-execute the captured calls.

### OTLP/HTTP JSON

Supply a trace export request with `resourceSpans`, `scopeSpans` and `spans`, using the [OTLP JSON encoding](https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding). Each trace gets its own group. Timestamps are parsed as integers before differences are converted to milliseconds. Unset span status is treated as neutral. An absent parent is surfaced as a diagnostic because sampled or partial exports can omit parents.

Token fields are read from recognized model operations and kept as per-span metadata. For the GenAI cache write rename, the current field takes precedence and conflicting dual emission is reported. Parent aggregates are left out. See [GenAI semantic conventions v0.1.0](https://github.com/open-telemetry/semantic-conventions-genai/releases/tag/v0.1.0).

## Find a checkout with the agent's changes

If an agent's worktree or branch has been removed, select the local repository and use the commit the agent created. This command requires Git 2.45 or later to disable lazy fetching.

```sh
node src/cli.mjs locate-worktree --repo "/path/to/project" --commit FULL_COMMIT_ID
node src/cli.mjs locate-worktree path/to/rollout-example.jsonl --repo "/path/to/project"
```

The second command uses the recorded **starting** commit when present. Use `--commit` to locate a specific result from the run. The output lists checkout paths and marks whether each HEAD is exactly at the commit, contains it in its Git ancestry, or is unavailable. The lookup reads the chosen repository and never checks out a branch or resumes an agent.

If cherry-pick, rebase, or squash changed the commit ID, ask for an equivalent patch. The original commit object must still exist locally. With `--match-patch` alone, the source is the requested commit's diff against its single parent. Use `--base` with an ancestor before the original series to find a single commit with the same combined diff, such as a squash merge.

```sh
node src/cli.mjs locate-worktree --repo "/path/to/project" --commit ORIGINAL_SHA --match-patch
node src/cli.mjs locate-worktree --repo "/path/to/project" --commit ORIGINAL_TIP_SHA --base ORIGINAL_BASE_SHA
```

The report retains the ancestry status and adds matching commit IDs. For checkouts where the original commit is unreachable, the lookup scans up to 50 recent first-parent commits and reports when the limit or a scan error leaves part of history unsearched. Matching uses [Git's verbatim patch ID](https://git-scm.com/docs/git-patch-id), which checks the full diff and preserves whitespace. An equivalent patch in history can later have been reverted or changed. Working tree edits and uncommitted content are outside the scan.

Use `--json` for scripting. These explicit local Git reports include paths and commit IDs. Browser summaries and handoffs continue to omit them.

Run `node --test test/git-location.test.mjs` to reproduce the merged-and-removed worktree case in a temporary repository.

## Comparison and data handling

Match captures of the same format by parent, kind, allowlisted label, direction where applicable, and sibling occurrence. Raw session, request and span identifiers can change between runs. Repeated siblings with the same structural label are paired by occurrence, so an inserted identical sibling can shift later pairings.

The gate fails on missing baseline steps, new failed or unanswered steps, a matched step becoming failed or newly unanswered, ACP relative-order changes, or a duration increase over both limits. Added healthy steps and structural metadata changes are visible in the report. Capture diagnostics accompany the results.

The comparison report and handoff use generated identifiers or fixed labels, observed outcomes, and selected numeric fields. Comparison reports include relative times when available and source lines for ACP and Codex. Raw prompts, commands, tool arguments and output, trace IDs, paths, arbitrary span names, and arbitrary attribute values are excluded. Local file names can be displayed in the browser. Original capture files retain whatever data the recorder collected.

Codex interactive history files can be up to 64 MiB, with up to 200,000 physical lines and 40,000 normalized steps. The other capture formats remain limited to 10 MiB. ACP supports up to 40,000 rows and 40,000 normalized steps. OTLP supports up to 20,000 spans.

## Reproduce upstream ACP verification

The optional Python integration script exercises actual public ACP TCK fixture processes over stdio. It requires the pinned fixture files and the accompanying ACP Reconnect Lab capture helper described in the script.

```sh
python -B scripts/check_acp_upstream.py ../acp-reconnect-lab/.upstream-work
```

The Windows run captured 24 rows for persisted reconnect, 45 for healthy child replay and 44 with the child replay marker missing. Comparing the equivalent parent sessions passed. Comparing child sessions identified the removed `replay_complete` and exited 1. The OTLP example pair is synthetic. The parser was also exercised against the [upstream OTLP trace example](https://github.com/open-telemetry/opentelemetry-proto/blob/3a6e438003e673112efd4a00e9836c00672eae3c/examples/trace.json).

## Development roadmap

| Milestone | Deliverable |
| --- | --- |
| Local review and comparison | Codex, ACP and OTLP import, single-run overview and handoff, timeline, structural comparison and CI gate |
| Checkout investigation | Direct Codex session import and read-only lookup of commits across local worktrees |
| Repeatable capture | Purpose-built ACP recorder, comparison presets and independently reproducible fixtures from multiple adapters |
| Telemetry migration | Compare paired exports of the same run, track field provenance, validate token totals and test Collector transformations |
| Run collections | Saved baselines, reproducible batches and reviewable CI artifacts that summarize recurring regressions |

See the [initial project comparison](CANDIDATES.md) and the [research behind multi-session review](RESEARCH-SESSION-REVIEW.md) for the dated release signals, user requests and repository baselines.
