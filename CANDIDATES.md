# Project research — 2026-12-01

Snapshot date is December 1, 2026, Asia/Shanghai. Repository totals are same-day baselines from GitHub. Approximate totals retain GitHub's displayed precision. Last maintenance refers to a visible push, commit or release. Same-window historical Stars were unavailable unless stated otherwise.

## User workflow check — recover after an interruption

[T3 Code's November 27 nightly](https://github.com/pingdotgg/t3code/releases/tag/v0.1.14-nightly.20261127.5345) addressed lost history after retrying a rewind and runs stranded during worktree preparation. A [user report](https://github.com/pingdotgg/t3code/issues/19124) describes being unable to resume after a worktree was merged and removed. [CodexMonitor #612](https://github.com/Dimillian/CodexMonitor/issues/612) describes a run appearing stuck when approval was out of view. These reports support starting with a single-run overview. The current importer can show recorded failures and incomplete captures. An incomplete capture alone does not locate a missing approval.

| Repository | Relationship | Stars | Created | Verified release | 7-day / 30-day change |
| --- | --- | ---: | --- | --- | --- |
| [cc-sessions-viewer](https://github.com/jerrywu001/cc-sessions-viewer) | Direct. Search, resume and export session history | 420 | May 20, 2026 | Nov 2, v0.6.3 | Unknown / Unknown |
| [CodexMonitor](https://github.com/Dimillian/CodexMonitor) | Direct. Session view and workspace management | ≈4,400 | Jan 11, 2026 | Mar 24, v0.7.67 | Unknown / Unknown |
| [T3 Code](https://github.com/pingdotgg/t3code) | Adjacent. Multi-agent workspace for web, desktop and mobile | ≈85,500 | Feb 8, 2026 | Nov 27 nightly | +10,705 in the Nov 30 snapshot / Unknown |
| [ccusage](https://github.com/ccusage/ccusage) | Adjacent. Token and cost reports across sessions | ≈19,700 | May 29, 2025 | Nov 25, v20.1.2 | Unknown / Unknown |

[Repocharts](https://www.repocharts.com/repo/github/pingdotgg/t3code/) recorded 84,802 T3 Code Stars and +10,705 over the preceding seven days on November 30. Its observation window is separate from the current displayed GitHub total. Stars reflect interest in the overall workspace, while specific issues identify work users get stuck on. An independent worktree recovery prototype should first prove it can help a developer find prior edits and the correct checkout after a move or merge.

Workbench v0.3 adds the first read-only lookup. It identifies checkouts containing a given commit even after a merged feature worktree has been removed. A Codex session can supply its recorded starting commit. Follow-up work needs evidence for squash merges, uncommitted edits, and an editor or agent's requirements for resuming.

## Selected — Agent Trace Workbench

[Codex ACP 2.12.0](https://github.com/agentclientprotocol/codex-acp/blob/main/CHANGELOG.md#2120-2026-11-24) introduced session cursors and in-place rewind on November 24. The initial independent [OpenTelemetry GenAI semantic conventions release](https://github.com/open-telemetry/semantic-conventions-genai/releases/tag/v0.1.0) changed cache fields and workflow span definitions. [OpenInference announced dual emission](https://openinf.dev/news/js-genai-semconv.html) around the same time. Both ecosystems surface a need for comparing before and after behavior during upgrades. The first milestone is a shared offline comparison engine plus a local review interface for ACP and OTLP.

| Repository | Relationship | Stars | Created | Last observed activity | 7-day / 30-day change |
| --- | --- | ---: | --- | --- | --- |
| [agent-replay](https://github.com/clay-good/agent-replay) | Direct. Imports multiple OTLP dialects and compares recorded steps | 17 | Feb 2026 | Nov 22 commit | Unknown / Unknown |
| [OpenTelemetry Weaver](https://github.com/open-telemetry/weaver) | Direct. Registry changes and single-stream validation | 544 | Feb 2024 | Nov 27 commit | Unknown / Unknown |
| [Collector Contrib GenAI normalizer](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/genainormalizerprocessor/README.md) | Direct. Transform spans to a known attribute convention | ≈5,100 | Q3 2019 | Nov 24 release | Unknown / Unknown |
| [OpenInference](https://github.com/Arize-ai/openinference) | Adjacent. Instrumentation and dual emission | ≈1,300 | Dec 2023 | Nov 25 commit | Unknown / Unknown |
| [GenAI Semantic Conventions](https://github.com/open-telemetry/semantic-conventions-genai) | Adjacent. Upstream semantics | 575 | May 2026 | Nov 25 commit | Unknown / Unknown |

[LLMRepos' November 30 snapshot](https://llmrepos.com/repos/Arize-ai/openinference) displayed +10 for its weekly window and +3.6% for its monthly window for OpenInference. Exact same-window deltas remain unknown. Existing products cover substantial adjacent functionality. The release tests the workflow of comparing ACP reconnect behavior and OTLP span structure independently through the same offline interface. Adoption is unmeasured.

## Deferred — Browser ONNX Regression Lab

The [November 20 WebNN draft](https://www.w3.org/TR/2026/CRD-webnn-20261120/) and [LSTM dimension change](https://github.com/webmachinelearning/webnn/pull/975) supply spec-based cases. Transformer.js reports [backend failures](https://github.com/huggingface/transformers.js/issues/1972) and [persistent-worker resource issues](https://github.com/huggingface/transformers.js/issues/1967). A sizeable project can record browser backend and worker conditions, recreate a deterministic failure, and shrink the ONNX graph while rerunning the same failure predicate. Prove the end-to-end actual browser reproducer before expanding the framework.

| Repository | Relationship | Stars | Created | Last observed push | 7-day / 30-day change |
| --- | --- | ---: | --- | --- | --- |
| [ORT Toolkit](https://github.com/webgfx/ort-toolkit) | Direct. Browser parity and profiling | 1 | Sep 2023 | Apr 22 | Unknown / Unknown |
| [TensorRT Polygraphy](https://github.com/NVIDIA/TensorRT/tree/main/tools/Polygraphy) | Direct technical reference. Native ONNX failure reduction | 13,496 | May 2019 | Nov 18 | Unknown / Unknown |
| [ONNX](https://github.com/onnx/onnx) | Adjacent. Shape inference and subgraph extraction | 21,790 | Sep 2017 | Nov 30 | Unknown / Unknown |
| [Transformers.js](https://github.com/huggingface/transformers.js) | Adjacent. Browser runtime consumer | 16,461 | Feb 2023 | Nov 30 | Unknown / Unknown |
| [WebNN](https://github.com/webmachinelearning/webnn) | Adjacent. Standard and capability introspection | 574 | Oct 2018 | Nov 20 | Unknown / Unknown |

## Deferred — Model Promotion Check

[AngelSlim](https://github.com/Tencent/AngelSlim) published paired low-precision variants in November. [llama.cpp v1.1.0](https://github.com/ggml-org/llama.cpp/releases/tag/v1.1.0) introduced per-tensor quantization under a budget. A [Hugging Face issue](https://github.com/huggingface/huggingface_hub/issues/4725) shows the gap between reading a SafeTensors index and verifying every referenced tensor is present. A possible release tool would verify that GGUF or SafeTensors shards plus their tokenizer, configuration, and projection files arrived intact as a versioned bundle. It could reuse GGUF Budget Check's format knowledge. Evaluate how far existing multi-format integrity tools already handle the bundle before implementing.

| Repository | Relationship | Stars | Created | Last observed activity | 7-day / 30-day change |
| --- | --- | ---: | --- | --- | --- |
| [weightlint](https://github.com/thisbejim/weightlint) | Direct. SafeTensors file and manifest checks | 0 | Sep 2026 | Sep 10 commit | Unknown / Unknown |
| [assay](https://github.com/mlab-sh/assay) | Direct. Model format analysis and tensor diff | 2 | Q2 2026 | Aug 20 commit | Unknown / Unknown |
| [llmman](https://github.com/llmmanorg/llmman) | Direct. Model validation, registry migration and signing | 609 | Q1 2026 | Dec 1 commit | Unknown / Unknown |
| [KitOps](https://github.com/kitops-ml/kitops) | Adjacent. OCI packaging | ≈1,500 | H1 2024 | Nov 20 commit | Unknown / Unknown |
| [Hugging Face Hub](https://github.com/huggingface/huggingface_hub) | Adjacent. Download, cache and checksums | ≈4,100 | H2 2020 | Nov 30 commit | Unknown / Unknown |
