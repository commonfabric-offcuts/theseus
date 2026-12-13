from __future__ import annotations

"""The release pipeline's current day dossier and its automatic cover updates."""

import json

from . import machine_health, queue_wake
from .contract import Refusal, _json
from .cover_echo import has_cover_steps, write_cover_steps
from .cover_values import STANDS_CHARS, has_cover_words, stored_value
from .delivery import _now_ms
from .health import HEALTH_ACTOR, MINUTE_MS, RELEASE_GAP_MS
from .release_chart import HEALTH_WARNING, RELEASE_STATUS, WAIT_WORDS, _schema_step, snapshot, update_stands
from .releases import COMMIT, DEPLOYMENT_ORDER
from .stacks import StackRoots


GAP_INTERVAL_MS = 20 * MINUTE_MS
EDIT_GRACE_MS = 15 * MINUTE_MS


def _key(workspace_id):
    return "release_day_cover.v1:" + workspace_id


def _selection(db, workspace_id):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (_key(workspace_id),)).fetchone()
    return json.loads(row[0]) if row else {"revision": 0}


def _save(db, workspace_id, selection):
    db.execute("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (_key(workspace_id), _json(selection)))


def _item(number, title):
    return f"#{number} {' '.join((title or '').split())}".rstrip()


def _status_line(stands, status):
    lines = stands.split("\n") if stands else []
    index = int(bool(lines and lines[0].startswith("Next: ")))
    position = index
    while position < len(lines) and not lines[position].strip():
        position += 1
    if position < len(lines) and lines[position].startswith(RELEASE_STATUS):
        lines[position] = RELEASE_STATUS + status
    else:
        lines.insert(index, RELEASE_STATUS + status)
    return "\n".join(lines)


def _refresh_stands(stands, status, steps):
    if status is not None:
        stands = _status_line(stands or "", status)
    if steps is not None and has_cover_steps(stands or ""):
        try:
            stands = write_cover_steps(stands, *steps)
        except ValueError as error:
            raise Refusal("DAY_COVER_BLOCKED", str(error)) from error
    return stands


def _health_line(stands, warning):
    lines = stands.split("\n") if stands else []
    index = int(bool(lines and lines[0].startswith("Next: ")))
    while index < len(lines) and (not lines[index].strip() or lines[index].startswith(RELEASE_STATUS)):
        index += 1
    if index < len(lines) and lines[index].startswith(HEALTH_WARNING):
        if warning:
            lines[index] = HEALTH_WARNING + warning
        else:
            lines.pop(index)
    elif warning:
        lines.insert(index, HEALTH_WARNING + warning)
    else:
        return stands
    return "\n".join(lines)


class DayCover:
    def _day_cover_latest_release(self, db):
        # Release records are immutable. Count also detects a backfill below max(number).
        count = db.execute("SELECT count(*) FROM releases").fetchone()[0]
        cached = getattr(self, "_day_cover_release", None)
        if cached is None or cached[0] != count:
            release = db.execute("SELECT number,commit_sha,deployed_ms,source FROM releases"
                                 + DEPLOYMENT_ORDER + " LIMIT 1").fetchone()
            self._day_cover_release = cached = (count, release)
        return cached[1]

    def _day_cover_observed_release(self, db, runner, recorded):
        routes = queue_wake._record(db, queue_wake.ROUTES_KEY)
        if not routes or routes.get("runner_token") != runner["runner_token"] or not routes.get("live_revision"):
            return None
        # A web-only deploy can keep a runner that started on the preceding
        # release. Only a newer acquisition can establish a code-only rollback.
        if recorded is not None and runner["runner_started_ms"] <= recorded["deployed_ms"]:
            return recorded
        return db.execute("SELECT number,commit_sha,deployed_ms,source FROM releases WHERE commit_sha=?",
                          (routes["live_revision"],)).fetchone()

    def _day_cover_pipeline(self, db, actor, workspace_id, *, steer=False):
        workspace = (self._steerer if steer else self._workspace)(db, actor, workspace_id)
        if not self._pipeline_on(db, workspace_id)["ships_in_releases"] or self._closed(db, workspace_id):
            raise Refusal("FORBIDDEN", "The day cover belongs to an open release pipeline")
        return workspace

    def _day_cover_root(self, db, actor, root_id, workspace):
        message, topic = self._acted_message(db, actor, {"message_id": root_id})
        if (topic["owner_id"] != workspace["owner_id"] or actor not in (topic["owner_id"], topic["coordinator_id"])):
            raise Refusal("FORBIDDEN", "Register as the day outcome's owner or coordinator, with the same owner as the pipeline")
        if (message["private_to"] is not None or topic["kind"] != "topic" or topic["archived"]
                or topic["state"] == "done" or self._closed(db, topic["workspace_id"])
                or StackRoots(db, actor).root(root_id) != root_id):
            raise Refusal("INVALID_ARGUMENT", "Register the first message of an open dossier on the record")
        return message

    def _bound_day_cover(self, db, workspace, selection):
        if not selection.get("message_id"):
            return None
        actor = selection["registered_by"]
        try:
            self._actor(db, actor)
            self._workspace(db, actor, workspace["id"])
            message = self._day_cover_root(db, actor, selection["message_id"], workspace)
        except Refusal:
            return None
        return message if message["topic_id"] == selection["topic_id"] else None

    def _view_pipeline_day_cover(self, db, actor, args):
        workspace_id = args.get("workspace_id")
        workspace = self._day_cover_pipeline(db, actor, workspace_id)
        selection = _selection(db, workspace_id)
        message = self._bound_day_cover(db, workspace, selection)
        root_id = None
        if message:
            try:
                self._acted_message(db, actor, {"message_id": message["id"]})
            except Refusal:
                pass
            else:
                root_id = message["id"]
        result = {"instance_id": self.instance_id, "workspace_id": workspace_id,
                  "message_id": root_id, "revision": selection["revision"]}
        if self._steers(workspace, actor):
            release = self._day_cover_latest_release(db) if message else None
            due = (release is not None and release["source"] == "deploy"
                   and selection.get("last_refresh") != release["number"])
            result["refresh_due"] = {"release": release["number"], "commit": release["commit_sha"]} if due else None
        return result

    def _command_pipeline_day_cover_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"workspace_id"} or set(args) != {"message_id"}:
            raise Refusal("INVALID_ARGUMENT", "Name a release pipeline and its day dossier, or clear the selection")
        workspace_id = target["workspace_id"]
        root_id = args["message_id"]
        workspace = self._day_cover_pipeline(db, actor, workspace_id, steer=root_id is None)
        previous = _selection(db, workspace_id)
        if envelope["expected"]["day_cover_revision"] != previous["revision"]:
            raise Refusal("REVISION_CONFLICT", "The day selection changed. Read its current revision.")
        revision = previous["revision"] + 1
        selection = {"revision": revision}
        if root_id is not None:
            root = self._day_cover_root(db, actor, root_id, workspace)
            binding = {"message_id": root_id, "topic_id": root["topic_id"], "registered_by": actor}
            same_root = (previous.get("message_id"), previous.get("topic_id")) == (root_id, root["topic_id"])
            if same_root:
                if previous["registered_by"] == actor:
                    return {"message_id": root_id, "revision": previous["revision"]}, []
                selection = dict(previous, revision=revision)
            selection.update(binding)
        elif not previous.get("message_id"):
            return {"message_id": None, "revision": previous["revision"]}, []
        _save(db, workspace_id, selection)
        return {"message_id": root_id, "revision": revision}, []

    def _day_cover_forecast(self, db, workspace, selection):
        pipeline, _, releases, _, pieces, _, _ = self._pipeline_context(db, selection["registered_by"], workspace)
        item, _, _ = self._next_startable(db, pipeline, releases)
        next_step = _item(item["number"], item["title"]) if item else None
        active = {}
        for piece in pieces:
            if not piece["stage"]:
                continue
            stage = " ".join(piece["stage"]["name"].split())
            waiting_on = piece.get("forecast", {}).get("waiting_on")
            wait = WAIT_WORDS.get(waiting_on) if waiting_on is not None else None
            for number in piece["items"]:
                if number in releases or number in active:
                    continue
                words = [_item(number, piece["titles"].get(str(number))), stage]
                if wait:
                    words.append(wait)
                active[number] = " · ".join(words)
        if active:
            return list(active.values()), next_step
        unstarted = next(self._unshipped_section_items(db, pipeline, "now", releases), None)
        if unstarted:
            return [_item(unstarted["number"], unstarted["title"]) + " · Waiting to start"], next_step
        return [], next_step

    def _write_day_cover(self, db, message, status, steps=None, *, workspace_id, chart=None, chart_actor=None, warning=None):
        root = message["id"]
        before = stored_value(self._act_value(db, root, "cover", ""))
        value = dict(before)
        if chart is not None:
            stands, asks = chart
            value["stands"] = stands
            release_by_workspace = {}
            refs = [ref for ref in asks if self._chart_ask_ref(db, chart_actor, ref, release_by_workspace)]
            if refs:
                value["chart_asks"] = refs
            else:
                value.pop("chart_asks", None)
        else:
            value["stands"] = _refresh_stands(before["stands"], status, steps)
        if warning is not None:
            value["stands"] = _health_line(value["stands"], warning)
        if steps is not None:
            sections = dict(before.get("sections", {}))
            stands = value["stands"] or ""
            inline = has_cover_steps(stands)
            fields = [key for key, words in sections.items() if has_cover_steps(words)]
            try:
                for key in fields or ([] if inline else ["how"]):
                    sections[key] = write_cover_steps(sections.get(key, ""), *steps)
            except ValueError as error:
                raise Refusal("DAY_COVER_BLOCKED", str(error)) from error
            if sum(map(len, sections.values())) > STANDS_CHARS:
                raise Refusal("DAY_COVER_BLOCKED", "The forecast does not fit in the day cover sections")
            value["sections"] = sections
        from .audit_handoff import day_cover_line
        value["stands"] = day_cover_line(db, workspace_id, root, value["stands"], STANDS_CHARS)
        if len(value["stands"] or "") > STANDS_CHARS:
            raise Refusal("DAY_COVER_BLOCKED", "The release status does not fit on the day cover")
        if not has_cover_words(before) and not before.get("birth", {}).get("nature"):
            value["birth"] = dict(before.get("birth", {}), nature="Tracking")
        if value != before:
            if not self._health_author(db):
                raise Refusal("FORBIDDEN", "The reserved Theseus author is unavailable")
            revision = self._act_revision(db, root, "cover", "") + 1
            self._record_cover(db, HEALTH_ACTOR, message, before, value, revision)

    def _day_cover_refresh_target(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if (set(target) != {"workspace_id"} or not {"release", "commit"} <= args.keys()
                or args.keys() - {"release", "commit", "chart"} or type(args.get("chart", False)) is not bool
                or type(args["release"]) is not int or not isinstance(args["commit"], str)
                or not COMMIT.fullmatch(args["commit"])):
            raise Refusal("INVALID_ARGUMENT", "Name the latest deployment's release and full commit")
        workspace_id = target["workspace_id"]
        workspace = self._day_cover_pipeline(db, actor, workspace_id, steer=True)
        release = self._day_cover_latest_release(db)
        if (release is None or release["source"] != "deploy"
                or (release["number"], release["commit_sha"]) != (args["release"], args["commit"])):
            return "superseded"
        selection = _selection(db, workspace_id)
        if envelope["expected"]["day_cover_revision"] != selection["revision"]:
            raise Refusal("REVISION_CONFLICT", "The day selection changed. Read its current revision.")
        message = self._bound_day_cover(db, workspace, selection)
        if message is None:
            return "unavailable"
        if selection.get("last_refresh") == release["number"]:
            return "already refreshed"
        return workspace, release, selection, message

    def _day_cover_live_words(self, db, workspace, release, selection):
        now_steps, next_step = self._day_cover_forecast(db, workspace, selection)
        runner = self._runner_state(db)
        if runner["state"] == "running" and runner["lease_until_ms"] > _now_ms():
            release = self._day_cover_observed_release(db, runner, release) or release
        last_gap = selection.get("last_gap")
        # A delayed landing refresh updates the forecast and keeps a later gap observation.
        newer_status = last_gap and last_gap[0] == release["number"] and last_gap[2]
        status = None if newer_status else f"Release {release['number']} is Live."
        return status, (" • ".join(now_steps) or "No work is active", next_step or "No startable item in Next")

    def _day_chart_revision(self, db, workspace, root):
        pipeline = self._pipeline_row(db, workspace["id"])
        return (root, self._act_revision(db, root, "cover", ""), workspace["version"],
                self._pipeline_snapshot_versions(db, pipeline))

    def _read_day_cover_chart(self, db, actor, envelope):
        target = self._day_cover_refresh_target(db, actor, envelope)
        if isinstance(target, str):
            return ()
        workspace, release, selection, message = target
        root = message["id"]
        revision = self._day_chart_revision(db, workspace, root)
        status, steps = self._day_cover_live_words(db, workspace, release, selection)
        stands = stored_value(self._act_value(db, root, "cover", ""))["stands"] or ""
        registrant = selection["registered_by"]
        evidence = {}

        def view(name, args):
            return getattr(self, "_view_" + name)(db, registrant, args)

        def historical_item(args):
            try:
                return view("pipeline_item", args)
            except Refusal as error:
                if error.code != "NOT_FOUND":
                    raise
                return {"error": {"code": "NOT_FOUND"}}

        def collect_evidence(record):
            evidence[record["release"]] = record

        try:
            chart = snapshot(view, workspace["id"], version=6, previous_stands=stands,
                             historical_item=historical_item, schema_step=collect_evidence)
            stands = _refresh_stands(stands, status, steps)
        except (ValueError, Refusal) as error:
            if isinstance(error, Refusal) and error.code != "DAY_COVER_BLOCKED":
                raise
            return revision, status, steps, stands, None, evidence, str(error)
        return revision, status, steps, stands, chart, evidence, None

    def _refresh_day_cover_with_chart(self, actor, envelope):
        prepared = self._execute_command(actor, envelope, preflight=self._read_day_cover_chart)
        if isinstance(prepared, dict):
            return prepared  # An existing receipt or a refusal from the common command path.
        chart_effect = None
        if prepared:
            revision, status, steps, stands, chart, evidence, error = prepared
            words, asks = None, []
            if error is None:
                # Read the deploy receipt files after releasing the database snapshot.
                for row in chart["releases"]:
                    step = _schema_step(evidence[row["release"]])
                    if step is not None:
                        row["schema_step"] = step
                try:
                    words = update_stands(stands, chart, advance_anchor=False, preserve_authored_next=True)
                    asks = chart.get("chart_asks", [])
                except ValueError as failed:
                    error = str(failed)
            chart_effect = (revision, status, steps, words, asks, error)

        def commit(db, actor, envelope):
            return self._command_pipeline_day_cover_refresh(db, actor, envelope, chart_effect=chart_effect)

        return self._execute_command(actor, envelope, effect=commit)

    def _command_pipeline_day_cover_refresh(self, db, actor, envelope, *, chart_effect=None):
        target = self._day_cover_refresh_target(db, actor, envelope)
        if isinstance(target, str):
            return {"status": target}, []
        workspace, release, selection, message = target
        status, steps = self._day_cover_live_words(db, workspace, release, selection)
        chart = None
        if envelope["args"].get("chart"):
            observed = self._day_chart_revision(db, workspace, message["id"]), status, steps
            if chart_effect is None or chart_effect[:3] != observed:
                raise Refusal("REVISION_CONFLICT", "The day cover or pipeline changed while preparing its chart")
            _, _, _, stands, asks, error = chart_effect
            if error is not None:
                raise Refusal("DAY_COVER_BLOCKED", error)
            chart = stands, asks
        self._write_day_cover(db, message, status, steps, workspace_id=workspace["id"],
                              chart=chart, chart_actor=selection["registered_by"])
        if status is not None:
            # A status written by the landing refresh gets checked against the next runner observation.
            selection.pop("running_release", None)
        _save(db, workspace["id"], dict(selection, last_refresh=release["number"]))
        return {"status": "refreshed"}, []

    def _refresh_audit_waits(self, db, workspace):
        selection = _selection(db, workspace["id"])
        if not selection.get("message_id"):
            return
        message = self._bound_day_cover(db, workspace, selection)
        if message is not None:
            try:
                self._write_day_cover(db, message, None, workspace_id=workspace["id"])
            except Refusal:
                # The pending handoff is still retained for the next cover refresh.
                pass

    def _tick_day_cover(self, db, now, refused=0, *, runner):
        self._day_cover_pruning = False
        row = db.execute("SELECT workspace_id FROM pipelines WHERE enabled=1 AND ships_in_releases=1").fetchone()
        if row is None:
            return
        workspace_id = row["workspace_id"]
        previous = _selection(db, workspace_id)
        if not previous.get("message_id") or self._closed(db, workspace_id):
            return
        self._day_cover_pruning = True
        selection = dict(previous)
        disk = machine_health.disk_warning(machine_health.read(db), now, include_cleanup=True)
        busy = "The database was busy in the past minute, so some pages may not have loaded." if refused else None
        warning = " ".join(words for words in (disk, busy) if words is not None)
        recorded = self._day_cover_latest_release(db)
        running = self._day_cover_observed_release(db, runner, recorded)
        release = running or recorded
        changed_release = running is not None and running["number"] != selection.get("running_release")
        rolled_back = running is not None and running["number"] != recorded["number"]
        last_gap = selection.get("last_gap")
        elapsed = 0 if release is None else now - release["deployed_ms"]
        gap_possible = elapsed > RELEASE_GAP_MS and not rolled_back
        if not (changed_release or gap_possible or warning or selection.get("health_warning") or last_gap):
            return
        workspace = db.execute("SELECT * FROM workspaces WHERE id=?", (workspace_id,)).fetchone()
        message = self._bound_day_cover(db, workspace, selection)
        if message is None:
            return
        gap = self._release_gap(db, workspace_id, elapsed) if gap_possible else None
        status = None
        gap_due = gap is not None and (
            not last_gap or last_gap[0] != release["number"] or now - last_gap[1] >= GAP_INTERVAL_MS)
        if changed_release:
            status = f"Release {running['number']} is Live."
            selection["running_release"] = running["number"]
            if rolled_back or (last_gap and last_gap[0] != running["number"]):
                selection.pop("last_gap", None)
        elif gap_due:
            recent_edit = db.execute(
                "SELECT 1 FROM message_acts WHERE message_id=? AND kind='cover' AND owner='' AND at_ms>? AND actor_id<>? LIMIT 1",
                (message["id"], now - EDIT_GRACE_MS, HEALTH_ACTOR),
            ).fetchone()
            if not recent_edit:
                now_steps, next_step = self._day_cover_forecast(db, workspace, selection)
                now_step = next(iter(now_steps), None)
                status = f"{gap}. {now_step or (next_step and 'Next up · ' + next_step) or 'Waiting for startable work'}."
        elif gap is None and last_gap:
            stands = stored_value(self._act_value(db, message["id"], "cover", ""))["stands"] or ""
            if release is not None and any(line.startswith(RELEASE_STATUS + "No release in ") for line in stands.splitlines()):
                status = f"Release {release['number']} is Live."
            selection.pop("last_gap", None)
        if status is None and not warning and not selection.get("health_warning"):
            if selection != previous:
                _save(db, workspace_id, selection)
            return
        try:
            self._write_day_cover(db, message, status, workspace_id=workspace_id, warning=warning)
        except Refusal:
            # A blocked cover backs off on the same cadence without holding the runner's lease.
            if gap_due and not changed_release and status is not None:
                _save(db, workspace_id, dict(selection, last_gap=[release["number"], now, False]))
            return
        if warning:
            selection["health_warning"] = True
        else:
            selection.pop("health_warning", None)
        if gap_due and not changed_release and status is not None:
            selection["last_gap"] = [release["number"], now, True]
        if selection != previous:
            _save(db, workspace_id, selection)
