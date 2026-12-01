# Which coding-agent workflow to build next?

**December 2, 2026 (China Standard Time).** We selected a read-only inbox for saved runs. The clearest request came from a developer who runs Codex from scripts and then returns to the desktop app to inspect the results. These persisted runs can be absent from desktop history and search. The developer asked for a source filter and a way to open the transcript. [Codex issue #59024](https://github.com/openai/codex/issues/59024)

| Candidate | Direct comparisons | Adjacent comparisons | First question the product should answer |
|---|---|---|---|
| Saved-run inbox | CASS, Agent Deck | T3 Code, Codex | Which run needs a second look, and what happened immediately before it stopped? |
| Parallel worktree review | Paradev, Daintree | Worktrunk, T3 Code | Which checkout produced this diff, and which other work touched the same path? |
| Cross-provider handoff review | Agent Airlift, session-convert, T3 Code | OpenCode | Which completed messages and unresolved tasks will the next provider actually receive? |

## Saved-run inbox

In a second report, a T3 user had to open a thread to discover that its goal was blocked. The sidebar still showed it under ongoing work. On November 29, Agent Deck v1.16.42 changed its dashboard to handle thousands of remote sessions and stopped reporting an active remote as offline during slow polling. On December 1, a T3 nightly added direct navigation to older search matches within a thread. Users already have both live dashboards and transcript search. An inbox for exported captures gives someone returning to a project a queue of recorded failures and unfinished runs they can inspect without reconnecting to each agent. [T3 issue #34814](https://github.com/pingdotgg/t3code/issues/34814) · [Agent Deck release](https://github.com/asheshgoplani/agent-deck/releases/tag/v1.16.42) · [T3 nightly](https://github.com/pingdotgg/t3code/releases/tag/v0.1.14-nightly.20261201.5550)

The first milestone uses the Workbench's existing Codex, ACP and OpenTelemetry readers. A user selects captures, finds a recorded failure or an unfinished run, inspects the last successful step and opens a handoff. A file ending mid-turn supports an *unfinished capture* label. Determining whether the agent is still running requires live information. A useful adoption test is whether someone can find the right run from a mixed collection faster than opening the files individually.

## Parallel worktree review

T3 v0.1.13, released November 26, fixed a case where cancelling worktree setup could discard a side chat's edits in the shared checkout. Separately, a user reported that two chats showed overlapping diff counters and artifacts. Their report does not establish whether the chats used separate worktrees. A useful first milestone would compare two read-only worktree snapshots, identify each checkout and base commit, and flag paths touched in both. Git can establish which checkout differs. Attributing a change to an individual agent also requires evidence from the run. [T3 release](https://github.com/pingdotgg/t3code/releases/tag/v0.1.13) · [Diff attribution report](https://github.com/pingdotgg/t3code/issues/22315)

## Cross-provider handoff review

On November 23, a T3 user reported that steering a Codex turn left an abandoned reply in the handoff as if it had completed. The replacement reply also appeared. Two days later T3 v0.1.12 shipped a separate fix preserving the inline handoff when a failed Cursor turn lost its prompt. A promising first milestone is to preview completed messages, superseded replies and pending questions before exporting a handoff. The two dedicated comparators below have 12 and 1 stars. Demand for a standalone tool is the biggest open question. [Handoff report](https://github.com/pingdotgg/t3code/issues/41564) · [T3 release](https://github.com/pingdotgg/t3code/releases/tag/v0.1.12) · [Included Cursor fix](https://github.com/pingdotgg/t3code/pull/40670)

## Repository baseline

Totals, creation dates and the latest push come from GitHub REST on December 1 UTC. Age is elapsed calendar days since creation. Growth is the dated third-party net-star series from AwesomeRepos. The 7-day and 30-day windows both end on the date in the last column. Unknown means that a comparable dated series could not be verified. The total then serves as the baseline for the next measurement. A repository may serve several comparisons above.

| Repository | Stars | 7d | 30d | Created (age in days) | Last push (UTC) | Growth through (UTC) |
|---|---:|---:|---:|---|---|---|
| [CASS](https://api.github.com/repos/Dicklesworthstone/coding_agent_session_search) | 1,242 | Unknown | Unknown | 2025-11-21 (375) | 2026-12-01 | Unknown |
| [Agent Deck](https://api.github.com/repos/asheshgoplani/agent-deck) | 1,342 | +43 | +153 | 2025-12-03 (363) | 2026-12-01 | [2026-11-30](https://awesomerepos.com/asheshgoplani/agent-deck) |
| [T3 Code](https://api.github.com/repos/pingdotgg/t3code) | 85,921 | +10,371 | +49,527 | 2026-02-08 (296) | 2026-12-01 | [2026-11-30](https://awesomerepos.com/pingdotgg/t3code) |
| [Codex](https://api.github.com/repos/openai/codex) | 136,993 | +642 | +5,133 | 2025-04-13 (597) | 2026-12-01 | [2026-11-28](https://awesomerepos.com/openai/codex) |
| [Paradev](https://api.github.com/repos/ParadevAI/Paradev) | 17,036 | +457 | +1,176 | 2025-10-21 (406) | 2026-12-01 | [2026-11-28](https://awesomerepos.com/ParadevAI/Paradev) |
| [Daintree](https://api.github.com/repos/daintreehq/daintree) | 90 | Unknown | Unknown | 2025-11-28 (368) | 2026-12-01 | Unknown |
| [Worktrunk](https://api.github.com/repos/max-sixty/worktrunk) | 12,873 | +140 | +3,185 | 2025-10-17 (410) | 2026-12-01 | [2026-11-30](https://awesomerepos.com/max-sixty/worktrunk) |
| [Agent Airlift](https://api.github.com/repos/AgentAirlift/AgentAirlift) | 12 | Unknown | Unknown | 2026-05-30 (185) | 2026-06-30 | Unknown |
| [session-convert](https://api.github.com/repos/megamen32/session-convert) | 1 | Unknown | Unknown | 2026-07-13 (141) | 2026-08-12 | Unknown |
| [OpenCode](https://api.github.com/repos/anomalyco/opencode) | 230,423 | +1,357 | +7,238 | 2025-04-30 (580) | 2026-12-01 | [2026-11-25](https://awesomerepos.com/anomalyco/opencode) |
