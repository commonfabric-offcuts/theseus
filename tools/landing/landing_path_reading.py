from __future__ import annotations

"""Record the installed guard's report beside a piece, then reread it on each release."""

import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid
from tempfile import NamedTemporaryFile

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


class DayCoverConflict(Refused):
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


def _atomic_write(path, data):
    with NamedTemporaryFile(dir=path.parent, prefix="save-", delete=False) as stream:
        draft = Path(stream.name)
        try:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
            draft.replace(path)
        finally:
            draft.unlink(missing_ok=True)


def _keep(path, data):
    if path.exists():
        if path.read_bytes() != data:
            raise Refused("Saved request differs: " + str(path))
    else:
        _atomic_write(path, data)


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
    deferred = {row["piece_id"] for row in report.get("deferred_by_express", [])}
    return {"path": path, "refusal": refusal, "base_commit": base, "candidate_commit": candidate,
            "guarded_paths": report.get("guarded_paths", []), "evidence_required": EVIDENCE.get(classification, []),
            "blocking_waiters": sorted({number for waiter in report.get("observed_waiters", [])
                                        if waiter.get("piece_id") not in deferred for number in waiter["items"]}),
            "observation": observation}


def _read_binding(cli):
    # Exit 75 also covers other temporary failures. Retry only explicit database
    # contention, and only on this read, before any pending write can be opened.
    for delay in (0, 0.5, 1):
        if delay:
            time.sleep(delay)
        result = _run([*cli, "binding"])
        if result.returncode == 75 and not result.stdout.strip():
            refusal = result.stderr.decode("utf-8", "replace").strip()
            if refusal.partition(":")[0] == "DATABASE_BUSY":
                continue
        wrapper = _answer(result)
        error = wrapper.get("error")
        if not result.returncode and error is None:
            return wrapper
        if error is not None and (not isinstance(error, dict) or
                                  any(not isinstance(error.get(key, ""), str) for key in ("code", "message"))):
            raise Refused("The tool returned an invalid binding error")
        refusal = _refusal(wrapper)
        if result.returncode != 75 or (error or {}).get("code") != "DATABASE_BUSY":
            raise Refused(refusal)
    raise Refused(refusal)


def reserve_landing(recorder, spec, observed, admission, *, identity):
    """Pin the preflight decision at the last read before a non-group merge."""
    gate = observed.get("landing_gate")
    revision = gate["plan_revision"] if gate else observed.get("release_plan_revision", 0)
    mark = gate.get("express") if gate else observed.get("express_required")
    operation = (mark or {}).get("operation_id")
    if admission.get("judged") and operation != (admission.get("express") or {}).get("operation_id"):
        raise Refused("The Express decision changed after judged preflight")
    args = {key: spec[key] for key in ("base", "source", "pr", "items")}
    args.update(action="admit", piece_id=spec["piece"], piece_revision=observed["piece"]["version"],
                express_operation=operation)
    result = recorder.group("pipeline.release_landing_gate", args, revision, identity=identity)
    return {"operation_id": result["operation_id"], "plan_revision": revision}


def clear_unmerged_landing(recorder, spec, reservation, pr, branch, read_remote):
    """Only fresh proof of an unmoved release branch can release this reservation."""
    if pr.get("state") == "MERGED":
        return
    if (pr.get("number") != spec["pr"] or pr.get("baseRefName") != branch
            or pr.get("headRefOid") != spec["source"] or pr.get("state") not in {"OPEN", "CLOSED"}
            or (pr.get("mergeCommit") or {}).get("oid") or pr.get("baseRefOid") != spec["base"]
            or read_remote() != spec["base"]):
        raise Refused("Verify the unmerged PR and unchanged predecessor before releasing this landing")
    recorder.group("pipeline.release_landing_gate", {"action": "clear", "operation_id": reservation["operation_id"]},
                   reservation["plan_revision"], identity=reservation["operation_id"])


class Recorder:
    def __init__(self, settings):
        self.settings = settings
        self.cli = config.cli(settings)
        wrapper = _read_binding(self.cli)
        self.binding = wrapper.get("binding")
        if (type(wrapper.get("v")) is not int or wrapper["v"] != 1
                or not isinstance(self.binding, dict) or self.binding.get("actor_id") != settings["seat"]):
            raise Refused("The reading needs the configured landing seat binding")
        self.coordinator = Path(settings["coordinator"])
        self.work = Path(settings["work"]) / "landing-path-readings"

    def view(self, name, args):
        request = {"v": 1, "binding": self.binding, "view": {"name": name, "args": args}}
        result = _run([*self.cli, "view", "-"], _json_bytes(request))
        answer = _answer(result)
        if (answer.get("error") or {}).get("code") == "BINDING_MISMATCH":
            raise BindingMismatch(_refusal(answer))
        recorded_operation = name == "operation" and answer.get("recorded") is True
        if result.returncode or answer.get("error") and not recorded_operation:
            raise Refused(_refusal(answer))
        if answer.get("instance_id") != self.binding["instance_id"]:
            raise Refused("The reading was returned for a different instance")
        return answer

    @contextmanager
    def _write_slot(self, piece, *, target=None, continue_after_refusal=False, only_operation=None):
        target = {"piece_id": piece} if target is None else target
        folder = self.work / hashlib.sha256(piece.encode("utf-8")).hexdigest()
        folder.mkdir(parents=True, exist_ok=True)
        with (folder / "lock").open("ab") as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            pending = folder / "pending.json"
            if pending.exists():
                saved = json.loads(pending.read_bytes())
                if saved["binding"] != self.binding:
                    raise BindingMismatch("The pending reading belongs to another binding: " + str(pending))
                if saved["command"]["target"] != target:
                    raise Refused("The pending reading belongs to another piece: " + str(pending))
                operation = saved["command"]["operation_id"]
                if only_operation is None or operation == only_operation:
                    recovered = self.view("operation", {"operation_id": operation})
                    if recovered["status"] == "unknown" and only_operation is None:
                        recovered = self._send(pending, operation)
                    if only_operation is None or recovered["status"] != "unknown":
                        self._settle(pending, operation, recovered)
                        settled_refusal = continue_after_refusal and recovered.get("recorded") is True
                        if (recovered["status"] != "committed" and not settled_refusal
                                and (recovered.get("error") or {}).get("code") != "REVISION_CONFLICT"):
                            raise Refused(_refusal(recovered))
            yield pending

    def record(self, piece, candidate, repo, items, *, refresh_chart=True):
        with self._write_slot(piece) as pending:
            reading = self._record(pending, piece, candidate, repo, items)
        if refresh_chart:
            self.refresh_chart()
        return reading

    @contextmanager
    def _chart_slot(self, cover):
        key = hashlib.sha256(_json_bytes([self.binding["instance_id"], cover])).hexdigest()
        folder = self.work / "chart" / key
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        with (folder / "lock").open("ab") as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            events = folder / hashlib.sha256(_json_bytes(self.binding)).hexdigest()
            events.mkdir(mode=0o700, exist_ok=True)
            yield events

    def _queue_chart(self, operation):
        cover = self.settings.get("release_chart_cover")
        if not cover:
            return
        key = hashlib.sha256(operation.encode("utf-8")).hexdigest()
        with self._chart_slot(cover) as folder:
            pending = folder / (key + ".pending")
            if not pending.exists() and not pending.with_suffix(".done").exists():
                _atomic_write(pending, _json_bytes({"trigger": operation}))

    def _refresh_chart_event(self, cover, pending):
        attempts = pending.with_suffix("")
        attempts.mkdir(mode=0o700, exist_ok=True)
        index = 0
        while (attempts / f"{index}.conflict").exists():
            index += 1
        for attempt in range(index, index + 2):
            outbox = attempts / str(attempt)
            saved = list(outbox.glob("*.request.json"))
            if len(saved) > 1:
                raise Refused(f"More than one chart operation in {outbox}")
            cli = [*self.cli, "--json", "--outbox", str(outbox)]
            if saved:
                # The CLI reconciles its original request before sending any saved bytes.
                command = [*cli, "retry", saved[0].name.removesuffix(".request.json")]
            else:
                command = [*cli, "cover", cover, "--release-chart", self.settings["workspace"],
                           "--release-chart-on-change"]
            result = _run(command)
            if not result.returncode:
                pending.replace(pending.with_suffix(".done"))
                return
            lines = result.stdout.splitlines()
            error = json.loads(lines[-1]).get("error", {}) if lines else {}
            if error.get("code") != "REVISION_CONFLICT":
                detail = error.get("message") or result.stderr.decode("utf-8", errors="replace").strip()
                raise Refused(detail or f"Chart refresh exited {result.returncode}")
            _atomic_write(attempts / f"{attempt}.conflict", _json_bytes(error))
        raise Refused("The release chart changed during both refresh attempts")

    def _refresh_day_cover(self, latest):
        target = {"workspace_id": self.settings["workspace"]}
        with self._write_slot("day-cover:" + target["workspace_id"], target=target,
                              continue_after_refusal=True) as pending:
            release = {key: latest[key] for key in ("release", "commit")}
            chart_cover = self.settings.get("release_chart_cover")
            for attempt in range(2):
                selection = self.view("pipeline_day_cover", target)
                if selection.get("refresh_due") != release:
                    return
                args = dict(release)
                if not chart_cover or chart_cover != selection.get("message_id"):
                    args["chart"] = True
                try:
                    # Recover lost answers in the write slot before preparing a new refresh.
                    return self._write(pending, "pipeline.day_cover_refresh", None, args, target=target,
                                       expected={"day_cover_revision": selection["revision"]}, identity=uuid.uuid4().hex)
                except DayCoverConflict:
                    if attempt == 1:
                        raise

    def refresh_chart(self, *, release=False):
        cover = self.settings.get("release_chart_cover")
        day_ok = True
        try:
            if release:
                releases = self.view("releases", {"order": "deployment", "limit": 1})["items"]
                if not releases:
                    raise Refused("There is no recorded release for the chart")
                latest = releases[0]
                if latest.get("source") == "deploy":
                    try:
                        self._refresh_day_cover(latest)
                    except BindingMismatch:
                        raise
                    except (Refused, OSError, ValueError, subprocess.SubprocessError) as error:
                        print(f"Day cover refresh needs attention: {error}", file=sys.stderr)
                        day_ok = False
                self._queue_chart(f"release:{latest['release']}:{latest['commit']}")
            if cover:
                with self._chart_slot(cover) as folder:
                    for pending in sorted(folder.glob("*.pending")):
                        self._refresh_chart_event(cover, pending)
        except (Refused, OSError, ValueError, subprocess.SubprocessError) as error:
            print(f"Release chart refresh needs attention: {error}", file=sys.stderr)
            return False
        return day_ok

    def path_state(self, piece):
        state = self.view("pipeline_landing_path", {"piece_id": piece})
        if (state.get("workspace_id"), state.get("piece_id")) != (self.settings["workspace"], piece):
            raise Refused("The observation was returned for a different piece or outcome")
        return state

    def _record(self, pending, piece, candidate, repo, items):
        state = self.path_state(piece)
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
        if args["path"] == "ordinary":
            parents = _run(["git", "-C", str(repo), "rev-list", "--parents", "-n", "1", candidate])
            names = parents.stdout.decode("ascii").split()
            if parents.returncode == 0 and len(names) == 3 and names[:2] == [candidate, base]:
                args["carry_commit"] = names[2]
        return self._write(pending, "pipeline.landing_path_record", piece, args, guard_report=guard_result.stdout)

    def compare(self, piece, state, result, receipt_path):
        reading = state["landing_path"]
        args = {key: reading[key] for key in ("base_commit", "carry_commit", "candidate_commit")}
        args.update(observation=state["observation"], **result)
        with self._write_slot(piece) as pending:
            reading = self._write(pending, "pipeline.landing_path_compare", piece, args, identity=str(receipt_path))
        self.refresh_chart()
        return reading

    def offer(self, piece, base, carry, argv):
        result = None
        with self._write_slot(piece) as pending:
            state = self.path_state(piece)
            offer = state["offer"] or {}
            if (offer.get("status") == "ready" and offer.get("base") == base and offer.get("head") == carry
                    and not offer.get("message_id")):
                args = {"base_commit": base, "carry_commit": carry, "audit": offer["audit"], "argv": argv}
                result = self._write(pending, "pipeline.landing_path_offer", piece, args,
                                     piece_revision=state["observation"]["piece_revision"])
        self.refresh_chart()
        return result

    def group(self, kind, args, revision, *, identity=None):
        workspace = self.settings["workspace"]
        target = {"workspace_id": workspace}
        with self._write_slot("release-group:" + workspace, target=target) as pending:
            return self._write(pending, kind, None, args, target=target,
                               expected={"release_plan_revision": revision}, identity=identity)

    def reconcile_group(self, kind, args, revision, *, identity):
        """Settle this saved group operation if Core recorded it."""
        workspace = self.settings["workspace"]
        target = {"workspace_id": workspace}
        request = self._request(kind, args, target, {"release_plan_revision": revision}, identity)
        with self._write_slot("release-group:" + workspace, target=target,
                              only_operation=request["command"]["operation_id"]):
            pass

    def _request(self, kind, args, target, expected, identity):
        authority = {key: self.binding[key] for key in ("authority_id", "authority_epoch")}
        command = {"v": 1, "instance_id": self.binding["instance_id"], "kind": kind, "target": target, "args": args,
                   "expected": dict(expected, authority=authority)}
        inputs = [self.binding, command] if identity is None else [self.binding, command, identity]
        digest = hashlib.sha256(_json_bytes(inputs)).hexdigest()
        command["operation_id"] = "landing-path-" + digest
        return {"v": 1, "binding": self.binding, "command": command}

    def _write(self, pending, kind, piece, args, *, guard_report=None, identity=None, piece_revision=None,
               target=None, expected=None):
        if expected is None:
            if piece_revision is None:
                piece_revision = args["observation"]["piece_revision"]
            expected = {"piece_revision": piece_revision}
        request = self._request(kind, args, {"piece_id": piece} if target is None else target, expected, identity)
        operation = request["command"]["operation_id"]
        receipt = pending.with_name(operation + ".receipt.json")
        if receipt.exists():
            return self._recorded_result(kind, json.loads(receipt.read_bytes()))
        _keep(pending.with_name(operation + ".request.json"), _json_bytes(request))
        guard_evidence = pending.with_name(operation + ".guard.json")
        if guard_report is not None and not guard_evidence.exists():
            _atomic_write(guard_evidence, guard_report)
        # A crash must leave either the complete pending request or no request to send.
        _atomic_write(pending, _json_bytes(request))
        answer = self._send(pending, operation)
        self._settle(pending, operation, answer)
        return self._recorded_result(kind, answer)

    def _send(self, pending, operation):
        try:
            result = _run([*self.cli, "command", str(pending)])
            answer = _answer(result)
        except (Refused, OSError, subprocess.SubprocessError) as error:
            raise Refused(f"Read operation {operation} before retrying saved request {pending}") from error
        return answer

    def _settle(self, pending, operation, answer):
        error = answer.get("error") or {}
        if error.get("code") == "BINDING_MISMATCH":
            raise BindingMismatch(f"{_refusal(answer)} (saved request {pending})")
        if answer.get("status") != "committed" and (error.get("retryable") or not error.get("code")):
            raise Refused(f"{_refusal(answer)} (pending operation {operation})")
        _keep(pending.with_name(operation + ".receipt.json"), _json_bytes(answer))
        if answer.get("status") == "committed" and answer["result"].get("changed") is True:
            self._queue_chart(operation)
        pending.unlink()

    def _recorded_result(self, kind, answer):
        if answer.get("status") != "committed":
            if kind == "pipeline.day_cover_refresh" and (answer.get("error") or {}).get("code") == "REVISION_CONFLICT":
                raise DayCoverConflict(_refusal(answer))
            raise Refused(_refusal(answer))
        if kind in {"pipeline.landing_path_offer", "pipeline.release_group_record", "pipeline.release_group_offer",
                    "pipeline.release_group_merge_gate", "pipeline.release_landing_gate", "pipeline.day_cover_refresh"}:
            return answer["result"]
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
                row = self.record(piece["id"], previous["candidate_commit"], self.settings["clone"], piece["items"],
                                  refresh_chart=False)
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
            chart_ok = recorder.refresh_chart(release=True)
            return int(failures > 0 or not chart_ok)
        result = recorder.record(options.piece, options.candidate, options.repo.resolve(), options.item)
        print(json.dumps(result))
    except (Refused, OSError, ValueError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
