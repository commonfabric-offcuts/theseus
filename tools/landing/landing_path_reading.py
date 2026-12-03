from __future__ import annotations

"""Record the installed guard's report beside a piece, then reread it on each release."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

KIT = Path(__file__).resolve().parent
sys.path.insert(0, str(KIT))
import config  # noqa: E402

EVIDENCE = {
    "ordinary": ["Whole Node suite comparison"],
    "judged": ["Audited source", "Exact GitHub Checks run", "Protected Verdict", "Release rehearsal"],
}


class Refused(RuntimeError):
    pass


class BindingMismatch(Refused):
    pass


def _json_bytes(value):
    return (json.dumps(value, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8")


def _run(args, input=None):
    return subprocess.run(args, input=input, capture_output=True, timeout=120)


def _answer(result):
    try:
        answer = json.loads(result.stdout)
    except ValueError as error:
        raise Refused("The tool returned no complete JSON (exit %d)" % result.returncode) from error
    if not isinstance(answer, dict):
        raise Refused("The tool returned no JSON object")
    return answer


def _refusal(answer):
    error = answer.get("error") or {}
    return ": ".join(x for x in (error.get("code"), error.get("message")) if x) or "The tool refused"


def _keep(path, data):
    try:
        with path.open("xb") as stream:
            stream.write(data)
        return True
    except FileExistsError:
        if path.read_bytes() != data:
            raise Refused("Saved request differs: " + str(path))
        return False


def reading(report, base, candidate, observation):
    refusal = report.get("refusal") or report.get("snapshot_refusal") or report.get("source_refusal")
    reported_base = report.get("live_commit")
    if reported_base is not None and reported_base != base:
        raise Refused("Live moved while the guard read the proposal")
    classification = {"ordinary": "ordinary", "single": "judged", "bundle": "judged"}.get(report.get("count"))
    if refusal or report.get("status") != "ready for early checks" or classification is None:
        path = "uncertain"
        refusal = refusal or "The installed guard returned no complete admission reading"
    else:
        path = classification
    return {"path": path, "refusal": refusal, "base_commit": base, "candidate_commit": candidate,
            "guarded_paths": report.get("guarded_paths", []), "evidence_required": EVIDENCE.get(classification, []),
            "blocking_waiters": sorted({number for waiter in report.get("observed_waiters", [])
                                        for number in waiter["items"]}), "observation": observation}


class Recorder:
    def __init__(self, settings):
        self.settings = settings
        self.cli = config.cli(settings)
        wrapper = _answer(_run([*self.cli, "binding"]))
        self.binding = wrapper.get("binding")
        if wrapper.get("v") != 1 or not isinstance(self.binding, dict) or self.binding.get("actor_id") != settings["seat"]:
            raise Refused("The reading needs the configured landing seat binding")
        self.coordinator = Path(settings["coordinator"])
        self.work = Path(settings["work"]) / "landing-path-readings"

    def view(self, name, args):
        request = {"v": 1, "binding": self.binding, "view": {"name": name, "args": args}}
        result = _run([*self.cli, "view", "-"], _json_bytes(request))
        answer = _answer(result)
        if (answer.get("error") or {}).get("code") == "BINDING_MISMATCH":
            raise BindingMismatch(_refusal(answer))
        if result.returncode or answer.get("error"):
            raise Refused(_refusal(answer))
        if answer.get("instance_id") != self.binding["instance_id"]:
            raise Refused("The reading was returned for a different instance")
        return answer

    def record(self, piece, candidate, repo, items):
        state = self.view("pipeline_landing_path", {"piece_id": piece})
        if (state.get("workspace_id"), state.get("piece_id")) != (self.settings["workspace"], piece):
            raise Refused("The observation was returned for a different piece or outcome")
        result = _run(["git", "-C", self.settings["live"], "rev-parse", "--verify", "HEAD"])
        if result.returncode:
            raise Refused("Could not read the live predecessor")
        base = result.stdout.decode("ascii").strip()
        preflight = [sys.executable, "-I", "-B", str(KIT / "admission_preflight.py"), candidate,
                     "--guard", str(self.coordinator / self.settings["guard"]),
                     "--config", str(self.coordinator / "deploy-trains.json"), "--repo", str(repo)]
        for number in items:
            preflight.extend(("--item", str(number)))
        guard_result = _run(preflight)
        report = _answer(guard_result)
        if guard_result.returncode not in (0, 1) or guard_result.returncode == 1 and not report.get("refusal"):
            raise Refused("The guard did not return a completed reading")
        observation = state["observation"]
        args = reading(report, base, candidate, observation)
        command = {"v": 1, "instance_id": self.binding["instance_id"], "kind": "pipeline.landing_path_record",
                   "target": {"piece_id": piece}, "args": args,
                   "expected": {"piece_revision": observation["piece_revision"],
                                "authority": {key: self.binding[key] for key in ("authority_id", "authority_epoch")}}}
        digest = hashlib.sha256(_json_bytes([self.binding, command])).hexdigest()
        command["operation_id"] = "landing-path-" + digest
        self.work.mkdir(exist_ok=True)
        request = self.work / (digest + ".request.json")
        new_request = _keep(request, _json_bytes({"v": 1, "binding": self.binding, "command": command}))
        receipt = self.work / (digest + ".receipt.json")
        if receipt.exists():
            return json.loads(receipt.read_bytes())["result"]["landing_path"]
        if not new_request:
            saved = self.view("operation", {"operation_id": command["operation_id"]})
            if saved.get("status") == "committed":
                _keep(receipt, _json_bytes(saved))
                return saved["result"]["landing_path"]
        guard_evidence = self.work / (digest + ".guard.json")
        try:
            with guard_evidence.open("xb") as stream:
                stream.write(guard_result.stdout)
        except FileExistsError:
            pass
        try:
            result = _run([*self.cli, "command", str(request)])
            answer = _answer(result)
        except (Refused, OSError, subprocess.SubprocessError) as error:
            raise Refused(f"Read operation {command['operation_id']} before retrying saved request {request}") from error
        if result.returncode or answer.get("status") != "committed":
            with (self.work / (digest + ".refused.jsonl")).open("ab") as stream:
                stream.write(result.stdout.rstrip(b"\n") + b"\n")
            if (answer.get("error") or {}).get("code") == "BINDING_MISMATCH":
                raise BindingMismatch(f"{_refusal(answer)} (saved request {request})")
            raise Refused(f"{_refusal(answer)} (saved request {request})")
        _keep(receipt, _json_bytes(answer))
        return answer["result"]["landing_path"]

    def refresh(self):
        page = self.view("pipeline", {"workspace_id": self.settings["workspace"], "section": "now", "limit": 1})
        if page.get("workspace_id") != self.settings["workspace"]:
            raise Refused("The waiting pieces belong to a different outcome")
        failed = 0
        for piece in page["pieces"]:
            previous = piece.get("landing_path")
            if not previous or not previous["needs_checking_again"]:
                continue
            try:
                row = self.record(piece["id"], previous["candidate_commit"], self.settings["clone"], piece["items"])
                print(f"{piece['id']} {row['path']}")
            except BindingMismatch:
                raise
            except (Refused, OSError, ValueError, subprocess.SubprocessError) as error:
                print(f"{piece['id']} {error}", file=sys.stderr)
                failed += 1
        return failed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="verb", required=True)
    record = subcommands.add_parser("record")
    record.add_argument("piece")
    record.add_argument("candidate")
    record.add_argument("--repo", type=Path, required=True)
    record.add_argument("--item", type=int, action="append", required=True)
    subcommands.add_parser("refresh")
    options = parser.parse_args()
    try:
        recorder = Recorder(config.load())
        if options.verb == "refresh":
            failures = recorder.refresh()
            print(f"Landing-path refresh complete with {failures} recording failures")
            return int(failures > 0)
        result = recorder.record(options.piece, options.candidate, options.repo.resolve(), options.item)
        print(json.dumps(result))
    except (Refused, OSError, ValueError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
