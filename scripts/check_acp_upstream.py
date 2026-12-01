"""Check Agent Trace Workbench against pinned ACP TCK v2 stdio fixtures."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from types import ModuleType


ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "src" / "cli.mjs"
DEFAULT_HARNESS = ROOT.parent / "acp-reconnect-lab" / "scripts" / "check_upstream_fixtures.py"
# Presche/acp-reconnect-lab at f789c73222debe59e44f2f287e9036cf72b59403.
HARNESS_SHA256 = "709fb96f4d5f238b0c5cbb084a1161d66159475f891ef2b9e11b275c0641ded6"
REPLAY = "replay_complete"


def require(condition, explanation):
    if not condition:
        raise ValueError(explanation)


def load_capture_harness(path):
    source = path.read_bytes().replace(b"\r\n", b"\n")
    require(hashlib.sha256(source).hexdigest() == HARNESS_SHA256,
            "Capture helper does not match the pinned ACP Reconnect Lab version")
    # Execute the verified bytes directly. This also avoids writing __pycache__
    # to the sibling checkout or importing any adjacent unverified code.
    helper = ModuleType("_pinned_acp_capture")
    helper.__file__ = str(path)
    exec(compile(source, str(path), "exec"), helper.__dict__)
    return helper


def stage_fixtures(helper, source, target):
    target.mkdir()
    # Copy the allowlist only. Extra files in a supplied checkout cannot shadow
    # standard-library imports inside the subprocess.
    for name in helper.FIXTURE_BLOBS:
        (target / name).write_bytes((source / name).read_bytes())
    helper.verify_fixtures(target)


def capture_to_file(helper, source, folder, label, fixture, *, reconnect=False):
    workspace = folder / label
    workspace.mkdir()
    messages = helper.capture(source, workspace, fixture, reconnect)
    target = folder / (label + ".jsonl")
    target.write_text("".join(json.dumps(message) + "\n" for message in messages), encoding="utf-8")
    return target, len(messages)


def run_cli(*arguments, expected_exit=0):
    result = subprocess.run(
        ["node", str(CLI), *map(str, arguments), "--json"],
        cwd=ROOT, capture_output=True, encoding="utf-8", timeout=15, check=False,
    )
    require(result.returncode == expected_exit,
            f"{arguments[0]}: expected exit {expected_exit}, got {result.returncode}"
            + (f": {result.stderr.strip()}" if result.stderr.strip() else ""))
    return json.loads(result.stdout)


def inspect(capture, session_ids, *, diagnostic_codes=()):
    result = run_cli("inspect", capture)
    expected = {*session_ids, "protocol"}
    groups = {group["id"]: group["steps"] for group in result["groups"]}
    require(result["format"] == "acp" and len(result["groups"]) == len(expected) and set(groups) == expected,
            f"{capture.stem}: expected ACP groups {sorted(expected)}")
    actual = [item["code"] for item in result["diagnostics"]]
    require(actual == list(diagnostic_codes), f"{capture.stem}: unexpected normalization diagnostics {actual}")
    for group in groups.values():
        require(all(step["startMs"] is None and step["durationMs"] is None for step in group),
                f"{capture.stem}: stdio capture without timestamps gained timing")
    return groups


def count(steps, label, *, kind, state):
    return sum((item["kind"], item["label"], item["state"]) == (kind, label, state) for item in steps)


def comparison(before, after, group, expected_exit):
    return run_cli("compare", before, after, "--baseline-group", group, "--candidate-group", group,
                   expected_exit=expected_exit)


def check(helper, fixture_dir, folder):
    pinned = folder / "pinned"
    stage_fixtures(helper, fixture_dir, pinned)
    reconnect, reconnect_frames = capture_to_file(helper, pinned, folder, "reconnect", "conforming.py",
                                                   reconnect=True)
    healthy, healthy_frames = capture_to_file(helper, pinned, folder, "complete", "replays_subagent_history.py")
    missing, missing_frames = capture_to_file(helper, pinned, folder, "missing-marker",
                                               "child_missing_replay_complete.py")

    groups = inspect(reconnect, ["session-1"])
    require(count(groups["protocol"], "initialize", kind="request", state="ok") == 2,
            "Reconnect must contain two negotiated ACP processes")
    require(count(groups["session-1"], "session/prompt", kind="request", state="ok") == 2,
            "Reconnect must retain both completed prompt requests")
    require(count(groups["session-1"], "session/resume", kind="request", state="ok") == 1,
            "Reconnect must retain its completed resume request")
    require(count(groups["session-1"], REPLAY, kind="update", state="event") == 1,
            "Reconnect must retain the parent replay marker")
    require(count(groups["session-1"], "Connection closed", kind="connection", state="event") == 2,
            "Reconnect must retain both disconnect boundaries")

    for capture, child_markers in ((healthy, 1), (missing, 0)):
        # The capture client leaves the fixture's two child permission requests unanswered.
        groups = inspect(capture, ["session-1", "session-2"], diagnostic_codes=("acp_incomplete_requests",))
        require(count(groups["session-1"], REPLAY, kind="update", state="event") == 1,
                f"{capture.stem}: expected one parent replay marker")
        require(count(groups["session-2"], REPLAY, kind="update", state="event") == child_markers,
                f"{capture.stem}: unexpected child replay marker count")
        pending_permissions = [
            count(steps, "session/request_permission", kind="request", state="pending")
            for steps in groups.values()
        ]
        require(sum(pending_permissions) == 2 and
                count(groups["session-2"], "session/request_permission", kind="request", state="pending") == 2,
                f"{capture.stem}: expected two unanswered permission requests on the child only")

    parent = comparison(healthy, missing, "session-1", expected_exit=0)
    require(parent["passed"] and parent["changes"] == [], "Parent sessions should compare equal")

    child = comparison(healthy, missing, "session-2", expected_exit=1)
    changes = [(item["change"], item["kind"], item["label"], item["regression"]) for item in child["changes"]]
    require(not child["passed"] and changes == [("removed", "update", REPLAY, True)],
            "Child comparison should identify exactly the missing replay marker")

    print(f"Persisted reconnect: {reconnect_frames} frames, one session across two stdio processes.")
    print(f"Parent and child replay: {healthy_frames} conforming frames, {missing_frames} without the child marker.")
    print("Comparison: parent unchanged, child replay marker removed (exit 1).")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture_dir", type=Path, help="pinned ACP TCK tests/fixtures/agents/v2 folder")
    parser.add_argument("--harness", type=Path, default=DEFAULT_HARNESS,
                        help="pinned ACP Reconnect Lab check_upstream_fixtures.py")
    args = parser.parse_args()
    try:
        require(CLI.is_file(), "Agent Trace Workbench CLI is missing")
        helper = load_capture_harness(args.harness.resolve())
        with TemporaryDirectory(prefix="agent-trace-acp-tck-") as directory:
            check(helper, args.fixture_dir.resolve(), Path(directory))
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"ACP integration failed: {error}\n")


if __name__ == "__main__":
    main()
