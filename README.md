# Agent Trace Workbench

Compare Agent runs before and after an SDK, tool, or adapter update. Load two captures in a local browser to inspect the timeline, review changes and export the comparison. Run the same rules in CI.

- ACP captures expose request outcomes, tool transitions, connection changes and replay markers.
- OTLP traces expose span parentage, outcomes, elapsed time and an allowlist of inference token counts.
- The browser reads captures locally. The server binds to loopback and serves the application and demo fixtures.

## Run the workbench

Requires Node.js 22 or later. There are no runtime dependencies to install.

```sh
npm test
npm start
```

Open the loopback URL printed by the server. Choose **ACP session** or **OTLP trace** under **Try a sample**, or select your own two captures. Pick a session or trace on each side when the file has multiple groups. Use the comparison view to inspect a change on the timeline or download a JSON report.

## Use in CI

```sh
node src/cli.mjs inspect fixtures/acp-baseline.jsonl
node src/cli.mjs compare fixtures/acp-baseline.jsonl fixtures/acp-candidate.jsonl
node src/cli.mjs compare fixtures/otlp-baseline.json fixtures/otlp-candidate.json --json
```

Both example comparisons exit 1. The ACP candidate takes 200 ms longer to acknowledge a prompt, reports a failed tool and drops a replay marker. The OTLP candidate adds a successful tool and regresses two durations and one tool outcome. Comparing a fixture to itself exits 0.

| Exit | Meaning |
| --- | --- |
| 0 | Inspection succeeded or the comparison passed |
| 1 | At least one comparison rule reported a regression |
| 2 | An input, graph, or command error prevented a valid comparison |

Set `--max-increase-ms` and `--max-increase-percent` to change the default latency limits of 100 ms and 25%. A regression must exceed both limits. A positive increase over a zero-duration baseline has unbounded relative growth. Use `--baseline-group` and `--candidate-group` with identifiers from `inspect` for multi-group files.

## Input formats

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

## Comparison and data handling

Match captures of the same format by parent, kind, allowlisted label, direction where applicable, and sibling occurrence. Raw session, request and span identifiers can change between runs. Repeated siblings with the same structural label are paired by occurrence, so an inserted identical sibling can shift later pairings.

The gate fails on missing baseline steps, new failed or unanswered steps, a matched step becoming failed or newly unanswered, ACP relative-order changes, or a duration increase over both limits. Added healthy steps and structural metadata changes are visible in the report. Capture diagnostics accompany the results.

The report includes generated identifiers, relative times, observed outcomes, selected numeric fields and ACP line numbers. Raw prompts, tool arguments and output, trace IDs, paths, arbitrary span names, and arbitrary attribute values are excluded. Local file names can be displayed in the browser. Original capture files retain whatever data the recorder collected.

Input limit is 10 MiB per capture. ACP supports up to 40,000 rows and 40,000 normalized steps. OTLP supports up to 20,000 spans.

## Reproduce upstream ACP verification

The optional Python integration script exercises actual public ACP TCK fixture processes over stdio. It requires the pinned fixture files and the accompanying ACP Reconnect Lab capture helper described in the script.

```sh
python -B scripts/check_acp_upstream.py ../acp-reconnect-lab/.upstream-work
```

The Windows run captured 24 rows for persisted reconnect, 45 for healthy child replay and 44 with the child replay marker missing. Comparing the equivalent parent sessions passed. Comparing child sessions identified the removed `replay_complete` and exited 1. The OTLP example pair is synthetic. The parser was also exercised against the [upstream OTLP trace example](https://github.com/open-telemetry/opentelemetry-proto/blob/3a6e438003e673112efd4a00e9836c00672eae3c/examples/trace.json).

## Development roadmap

| Milestone | Deliverable |
| --- | --- |
| Local comparison | ACP and OTLP import, timeline, structural comparison, privacy-filtered artifact and CI gate |
| Repeatable capture | Purpose-built ACP recorder, comparison presets and independently reproducible fixtures from multiple adapters |
| Telemetry migration | Compare paired exports of the same run, track field provenance, validate token totals and test Collector transformations |
| Run collections | Saved baselines, reproducible batches and reviewable CI artifacts that summarize recurring regressions |

Candidate research and December 1 repository baselines are in [CANDIDATES.md](CANDIDATES.md).
