from __future__ import annotations

"""The pipeline's agent verbs (item 84; docs/agent-cli.md, "The pipeline").

A mixin of do_* methods for cli.Agent, and register(verb), which cli._parser
calls to add their arguments. Times are absolute local times.
"""

import json
from datetime import datetime
from pathlib import Path
import subprocess
import time
from . import audit_copies, work_copies
from .design_approval import compare_design, design_receipt
from .judgment import source_diff, source_test_bodies
from .team_calendar import HISTORY_ZONE

# What an excerpt or line of a held message shows in place of its words (docs/message-edit.md): its author has it open
# in Edit. Every printer of an entry that carries `withheld` prints it through _words.
HELD = "(held)"


def _words(entry, key):
    return HELD if entry.get("withheld") else entry[key]


def _at(ms):
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(ms / 1000.0)) if isinstance(ms, int) else "(time unknown)"


def _numbers(value):
    return [int(part) for part in value.split(",") if part.strip()]


def _and(numbers):
    words = [str(number) for number in numbers]
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


def _duration(ms):
    minutes = int(round(ms / 60000.0))
    hours, minutes = divmod(minutes, 60)
    return ("%d h %d min" % (hours, minutes) if minutes else "%d h" % hours) if hours else "%d min" % minutes


def register(verb):
    audit_copy = verb("audit-copy")
    audit_copy.add_argument("outcome")
    audit_copy.add_argument("number", type=int)
    audit_copy.add_argument("--repo", required=True, type=Path)
    pipeline = verb("pipeline")
    pipeline.add_argument("outcome")
    pipeline.add_argument("--section", choices=("now", "next", "later", "candidates", "shipped", "dropped"))
    report = verb("pipeline-report")
    report.add_argument("report_outcome", metavar="OUTCOME")
    report.add_argument("--day", required=True)
    report.add_argument("--window", metavar="HH:MM-HH:MM")
    item = verb("item")
    item.add_argument("outcome")
    item.add_argument("number", type=int)
    edit = verb("item-edit")
    edit.add_argument("outcome")
    edit.add_argument("number", type=int)
    edit.add_argument("--title")
    edit.add_argument("--size", choices=("small", "medium", "large", "none"))
    edit.add_argument("--group")
    edit.add_argument("--needs", type=_numbers)
    slices = edit.add_mutually_exclusive_group()
    slices.add_argument("--bundle-slices", type=_numbers)
    slices.add_argument("--track-slices", type=_numbers)
    edit.add_argument("--work-kind", choices=("code", "hands-on"))
    edit.add_argument("--words", dest="file")
    on = verb("pipeline-on")
    on.add_argument("outcome")
    on.add_argument("--title")
    on.add_argument("--unit")
    on.add_argument("--unsized", action="store_true")
    on.add_argument("--releases", action="store_true")
    on.add_argument("--off", action="store_true")
    approver = verb("move-approver")
    approver.add_argument("outcome")
    choice = approver.add_mutually_exclusive_group()
    choice.add_argument("approver", nargs="?")
    choice.add_argument("--clear", action="store_true")
    choice.add_argument("--day")
    approver.add_argument("--because")
    stages = verb("stages")
    stages.add_argument("outcome")
    stages.add_argument("--set", dest="stages_file")
    watch = verb("watch-checks")
    watch.add_argument("outcome")
    watch.add_argument("run_id", type=int)
    watch.add_argument("--repo", required=True)
    watch.add_argument("--head", required=True)
    watch.add_argument("--timeout", type=int, default=7200)
    watch.add_argument("--check-run", action="store_true")
    watch.add_argument("--attempt", type=int, default=1)
    watch.add_argument("--operation")
    audit_window = verb("audit-window")
    audit_window.add_argument("outcome")
    audit_window.add_argument("state", nargs="?", choices=("open", "closed"))
    audit_window.add_argument("--expected", type=int)
    add = verb("add")
    add.add_argument("outcome")
    add.add_argument("--title", required=True)
    add.add_argument("--size")
    add.add_argument("--section", default="candidates")
    add.add_argument("--work-kind", choices=("code", "hands-on"))
    add.add_argument("--group", default="")
    add.add_argument("--needs", type=_numbers)
    add.add_argument("--from", dest="sources")
    add.add_argument("--note")
    add.add_argument("--raised-by")
    add.add_argument("--part", action="store_true")
    add.add_argument("text")
    source = verb("add-source")
    source.add_argument("outcome")
    source.add_argument("number", type=int)
    source.add_argument("--from", dest="sources")
    source.add_argument("--page")
    source.add_argument("--note")
    source.add_argument("--part", action="store_true")
    move = verb("move")
    move.add_argument("outcome")
    move.add_argument("number", type=int)
    move.add_argument("--above", type=int)
    move.add_argument("--below", type=int)
    move.add_argument("--to")
    move.add_argument("--undo", type=int)
    move.add_argument("--underway", action="store_true")
    move.add_argument("--because")
    move.add_argument("--note")
    piece = verb("piece")
    piece.add_argument("outcome")
    piece.add_argument("numbers")
    piece.add_argument("--topic")
    piece.add_argument("--stage", required=True)
    piece.add_argument("--size")
    piece.add_argument("--ask")
    piece.add_argument("--from-release", action="store_true")
    piece.add_argument("--clock", dest="clock_file")
    piece.add_argument("--take-next", action="store_true")
    piece.add_argument("--operation")
    freeze = verb("freeze")
    freeze.add_argument("piece")
    freeze.add_argument("--repo", required=True)
    freeze.add_argument("--base", required=True)
    freeze.add_argument("--head", required=True)
    freeze.add_argument("--check-design", action="store_true")
    freeze.add_argument("--work-copy", action="append", default=[])
    freeze.add_argument("--keep-evidence", action="append", default=[])
    move_piece = verb("move-piece")
    move_piece.add_argument("piece")
    move_piece.add_argument("--topic", required=True)
    move_piece.add_argument("--expected", type=int, required=True)
    enter = verb("enter-stage")
    enter.add_argument("piece")
    enter.add_argument("stage")
    enter.add_argument("--round", type=int, default=1)
    enter.add_argument("--left", default="passed", choices=("approved", "sent-back", "passed", "held"))
    enter.add_argument("--note", default="")
    enter.add_argument("--left-note", default="")
    enter.add_argument("--ask")
    note = verb("stage-note")
    note.add_argument("piece")
    note.add_argument("text")
    note.add_argument("--progress")
    for name in ("express-set", "express-clear"):
        express = verb(name)
        express.add_argument("outcome")
        express.add_argument("--expected", type=int, required=True)
        express.add_argument("--authority")
        if name == "express-set":
            express.add_argument("item", type=int)
            express.add_argument("--reason", required=True)
    combine = verb("combine")
    combine.add_argument("outcome")
    combine.add_argument("--release", type=int)
    combine.add_argument("--pieces", required=True)
    combine.add_argument("--topic", required=True)
    combine.add_argument("--commit")
    combine.add_argument("--ordinary-merge")
    combine.add_argument("--ordinary-group")
    combine.add_argument("--ask")
    verb("finish").add_argument("piece")


class PipelineVerbs:
    """cli.Agent's pipeline verbs (4.1 and 5.1 of the outcome-page plan)."""

    def _item_lines(self, item):
        state = item["glyph"].replace("building", "being built").replace("decide", "waiting on you").replace("idle", "not started")
        self.out.plain("%-4d %s  [%s · %s]" % (item["number"], item["title"], item["section"], state))
        who = ("raised by " + item["raised_by"]) if item.get("raised_by") else (item.get("raised_note") or "")
        kind = "hands-on" if item.get("hands_on") else None
        line = " · ".join(part for part in (item.get("size"), kind, who) if part)
        if line:
            self.out.plain("     " + line)
        stage = item.get("stage")
        if stage:
            words = "%s since %s" % (stage["name"], _at(stage["entered_ms"]))
            typical = stage.get("typical") or {}
            if "ms" in typical:
                words += " · past items took %s here (median of %d%s)" % (_duration(typical["ms"]), typical["of"], "; few" if typical["loose"] else "")
            self.out.plain("     " + words)
        for held in (item.get("piece") or {}).get("held") or []:
            # An ask that holds the piece this item is in, until it is answered (item 259).
            self.out.plain("     held: waiting on %s — %s (%s)" % (", ".join(held["waiting_on"]), _words(held, "line"), held["message_id"]))
        sources = item.get("sources") or {}
        shown = []
        for source in sources.get("shown", [])[:6]:
            if source["kind"] == "message" and source.get("readable"):
                shown.append("%s #%s%s" % (source["topic_title"], source["seq"], " (%s)" % source["author"] if source["author"] == self.actor else ""))
            elif source["kind"] == "note":
                shown.append(source["text"])
            elif source["kind"] == "page":
                shown.append("page “%s”" % source["title"])
            else:
                shown.append("a message you can't open")
        if shown:
            more = sources.get("count", 0) - len(shown)
            self.out.plain("     from " + "; ".join(shown) + (" and %d more" % more if more > 0 else ""))
        for ask in item.get("asks") or []:
            self.out.plain("     %s asked you %s in %s: %s" % (ask["by"], _at(ask["since_ms"]), ask["topic_title"], _words(ask, "excerpt")[:120]))

    def do_pipeline_report(self):
        args = {"workspace_id": self.options.report_outcome, "day": self.options.day}
        if self.options.window is not None:
            args["window"] = self.options.window
        answer = self.view("pipeline_report", args)
        counts = answer["counts"]

        def stamp(ms, *, show_date=False):
            try:
                moment = datetime.fromtimestamp(ms / 1000, HISTORY_ZONE)
            except (OverflowError, OSError, ValueError):
                return f"{ms} ms since epoch"
            return moment.strftime("%Y-%m-%d %H:%M:%S %Z" if show_date else "%H:%M:%S %Z")

        def minutes(ms):
            return f"{ms / 60000:.2f} min"

        window = f" · {answer['window']}" if answer["window"] is not None else ""
        self.out.plain(f"{answer['workspace_id']} · {answer['day']}{window} ({answer['time_zone']})")
        self.out.plain(f"Shipped {counts['shipped_items']} items")
        for release in answer["shipments"]:
            if release["items"]:
                self.out.plain(f"  Release {release['release']} at {stamp(release['deployed_ms'])} · {_and(release['items'])}")
        drift = answer.get("speed_window_card_drift")
        if drift is not None:
            def release_range(cohort):
                first, last = cohort["first_release"], cohort["last_release"]
                if first is None:
                    return "no measured releases"
                span = f"R{first}" if first == last else f"R{first}–R{last}"
                count = cohort["count"]
                return f"{span} ({count} measured)"

            recent = release_range(drift["recent"])
            baseline = release_range(drift["baseline"])
            label = "Load-adjusted speed-window-card drift"
            if drift["status"] == "insufficient_data":
                self.out.plain(f"{label} · insufficient data · recent {recent} · baseline {baseline}")
            else:
                warning = "WARNING · " if drift["status"] == "warning" else ""
                self.out.plain(f"{warning}{label} {drift['drift_ms']:+.2f} ms · "
                               f"SE {drift['standard_error_ms']:.2f} ms · {recent} vs {baseline} · "
                               f"warning threshold +{drift['threshold_ms']} ms")
        self.out.plain(f"Wait arrivals {counts['wait_arrivals']}")
        for wait in answer["wait_arrivals"]:
            self.out.plain(f"  {stamp(wait['entered_ms'])} · round {wait['round']} · {_and(wait['items'])}")
        self.out.plain(f"First Wait arrivals {len(answer['first_wait_arrivals'])}")
        for first in answer["first_wait_arrivals"]:
            self.out.plain(f"  {stamp(first['entered_ms'])} · {first['number']}")
        self.out.plain(f"Build starts {counts['build_starts']}")
        for start in answer["build_starts"]:
            live = start["live_release"]
            release = f"Release {live}" if live is not None else "no earlier release"
            self.out.plain(f"  {stamp(start['started_ms'])} · {release} · {start['by'] or 'unknown actor'}")
            for item in start["items"]:
                if item["requires"] is None:
                    self.out.plain(f"    {item['number']} · prerequisites uncertain because an edit shares the Build timestamp")
                    continue
                needs = ", ".join(
                    f"{need['number']} in R{need['release']}" if need["release"] is not None
                    else f"{need['number']} unshipped" for need in item["requires"])
                lag = item["start_minus_ready_ms"]
                if lag is not None:
                    relation = "before" if lag < 0 else "after"
                    needs += f" · {minutes(abs(lag))} {relation} the last prerequisite"
                self.out.plain(f"    {item['number']}" + (f" · needs {needs}" if needs else ""))
        self.out.plain("Stage times")
        for stage in answer["stages"]:
            self.out.plain(f"  {stage['name']} · {stage['count']} closed · "
                           f"median {minutes(stage['median_ms'])} · worst {minutes(stage['worst_ms'])} · "
                           f"{minutes(stage['inside_audit_ms'])} inside Audit · "
                           f"{minutes(stage['outside_audit_ms'])} outside Audit")
        cycle = answer["build_to_live"]
        unit = "item" if cycle["count"] == 1 else "items"
        self.out.plain(f"Build to Live · {cycle['count']} {unit} · median {minutes(cycle['median_ms'])}")
        stage_names = {row["stage_id"]: row["name"] for row in answer["stages"]}
        for stage in cycle["stages"]:
            name = stage_names.get(stage["stage_id"], stage["stage_id"])
            self.out.plain(f"  {name} · {stage['share']:.1%} · {minutes(stage['duration_ms'])}")
        if cycle["unrecorded_ms"]:
            share = cycle["unrecorded_ms"] / cycle["total_ms"]
            self.out.plain(f"  Unrecorded stage time · {share:.1%} · {minutes(cycle['unrecorded_ms'])}")
        self.out.plain(f"Forecasts {counts['forecasts_scored']} scored · {counts['original_forecast_misses']} "
                       f"original misses · {counts['latest_forecast_misses']} latest misses")
        for forecast in answer["forecasts"]:
            original = stamp(forecast["original_deadline_ms"], show_date=True)
            latest = stamp(forecast["latest_deadline_ms"], show_date=True)
            self.out.plain(f"  {forecast['piece_id']} · {forecast['milestone']} · {forecast['id']} · "
                           f"actual {stamp(forecast['actual_ms'])} · original {original} "
                           f"({minutes(forecast['original_error_ms'])} error) · latest {latest} "
                           f"({minutes(forecast['latest_error_ms'])} error)")

    def do_pipeline(self):
        options = self.options
        sections = [options.section] if options.section else ["now", "next", "later", "candidates"]
        for section in sections:
            if section == "shipped":
                cursor = None
                while True:
                    page = self.view("pipeline", dict({"workspace_id": options.outcome, "section": section}, **({} if cursor is None else {"cursor": cursor})))
                    if page.get("pipeline") is None:
                        self.out.plain("%s has no pipeline" % options.outcome)
                        return
                    for group in page.get("groups") or []:
                        self.out.plain("%s · %d items" % (group["label"], len(group["items"])))
                        for item in group["items"]:
                            self.out.plain("  %-4d %s" % (item["number"], item["title"]))
                    cursor = page.get("next_cursor")
                    if cursor is None:
                        break
                continue
            items = self.pages("pipeline", {"workspace_id": options.outcome, "section": section})
            if self.last_page.get("pipeline") is None:
                self.out.plain("%s has no pipeline" % options.outcome)
                return
            if section == "now":
                # As the page draws Now: the release being put together, then each piece in the order the view gives
                # them (nearest to live first, item 567), then the items not in a piece, in their placed order.
                head = self.last_page
                plan = (head.get("facts") or {}).get("release_options") or {}
                if plan.get("express"):
                    mark = plan["express"]
                    self.out.plain("Express %d · %s · %s · %s" % (mark["item"], mark["status"], mark["by"], mark["reason"]))
                if plan.get("revision"):
                    self.out.plain("Release plan revision %d" % plan["revision"])
                pieces = ([head["release_piece"]] if head.get("release_piece") else []) + list(head.get("pieces") or [])
                at = {number: (rank, index) for rank, piece in enumerate(pieces) for index, number in enumerate(piece["items"])}
                items = sorted(items, key=lambda item: at.get(item["number"], (len(pieces), 0)))
            self.out.plain(section.upper())
            for item in items:
                self._item_lines(item)

    def do_audit_copy(self):
        options = self.options
        if getattr(options, "for_actor", None):
            self.refuse("INVALID_ARGUMENT", "Only the acting seat can own its Audit copy")
        answer = self.view("pipeline_item", {"workspace_id": options.outcome, "number": options.number})
        try:
            path = audit_copies.create(self.binding["instance_id"], self.actor, answer, options.repo)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            self.refuse("AUDIT_COPY_UNAVAILABLE", str(error))
        self.out.plain(str(path))

    def sweep_audit_departures(self, piece):
        instance = self.binding["instance_id"]
        if not audit_copies.root_for(instance).is_dir():
            return
        try:
            audit_copies.retire(instance, lambda saved: saved["piece"] == piece and
                                audit_copies.departure(lambda name, args: self.store.view(self.actor, name, args), saved))
        except (OSError, ValueError) as error:
            self.out.problem("The pipeline change was recorded. Audit copy cleanup: %s" % error)

    def do_item(self):
        answer = self.view("pipeline_item", {"workspace_id": self.options.outcome, "number": self.options.number})
        self._print_item(answer)

    def do_item_edit(self):
        options = self.options
        args = {}
        if options.title is not None:
            args["title"] = options.title
        if options.size is not None:
            args["size"] = None if options.size == "none" else options.size
        if options.group is not None:
            args["candidate_group"] = options.group
        if options.needs is not None:
            args["needs"] = options.needs
        if options.bundle_slices is not None:
            args["slices"] = {"mode": "bundle", "children": options.bundle_slices}
        if options.track_slices is not None:
            args["slices"] = {"mode": "tracking", "children": options.track_slices}
        if options.file is not None:
            args["description"] = self.page_words()
        if options.work_kind is not None:
            args["hands_on"] = options.work_kind == "hands-on"
        if not args:
            self.refuse("INVALID_ARGUMENT", "Give --title, --size, --group, --needs, --bundle-slices, --track-slices, --work-kind or --words to edit this item")
        target = {"workspace_id": options.outcome, "number": options.number}
        item = self.view("pipeline_item", target)["item"]
        self.command("pipeline.item_edit", target, args, {"item_revision": item["version"]})
        answer = self.read_back("pipeline_item", target, {
            "what": "the edit to item %d in %s was recorded" % (options.number, options.outcome),
            "kind": "pipeline.item_edit", "it": "the edit"},
            "`item %s %d` shows the item" % (options.outcome, options.number))
        self._print_item(answer)

    def _print_item(self, answer):
        item = answer["item"]
        self._item_lines(item)
        if item.get("description"):
            self.out.plain("     " + item["description"])
        for piece in item.get("pieces") or []:
            if piece.get("build_base"):
                self._print_build_base(piece["build_base"])
            for entry in piece.get("stages_so_far") or []:
                left = entry.get("left_outcome") or ""
                if left == "set aside":
                    left = entry["left_note"][:1].lower() + entry["left_note"][1:]
                self.out.plain("     %s: %s to %s%s" % (entry["name"], _at(entry["entered_ms"]), _at(entry["left_ms"]), " · " + left if left else ""))
        for event in item.get("events") or []:
            # A set-aside says so with its note (183); a move made on the owner's word says so, with the message when the
            # reader can open it (170).
            payload, because = event.get("payload") or {}, event.get("because") or {}
            if event["kind"] == "edited" and "express" in payload.get("after", {}):
                mark = payload["after"]["express"]
                action = "set" if mark else "cleared"
                self.out.plain("     event %d: Express %s by %s%s · %s" % (
                    event["seq"], action, event["by"], ": " + mark["reason"] if mark else "", _at(event["ms"])))
                continue
            aside = payload.get("set_aside") if event["kind"] == "moved" else None
            what = "set aside to %s" % payload["after"]["section"] if aside else event["kind"]
            word = (" on %s's word%s" % (payload["go_ahead"], " (%s)" % because["message_id"] if because.get("readable") else "")
                    if payload.get("go_ahead") else "")
            if payload.get("because_grant_seq"):
                word += " under grant event %d" % payload["because_grant_seq"]
                if payload.get("because_approval_message_id"):
                    word += " (%s)" % payload["because_approval_message_id"]
            self.out.plain("     event %d: %s by %s %s%s%s" % (event["seq"], what, event["by"], _at(event["ms"]), word,
                                                          ": " + aside["note"] if aside else ""))
            advance = payload.get("lane_advance")
            if advance:
                for passed in advance["passed"]:
                    self.out.plain("       Passed item %d while it waits for %s." %
                                   (passed["number"], _and(passed["unfinished_needs"])))

    def do_move_approver(self):
        options = self.options
        if options.because is not None and options.approver is None:
            self.refuse("INVALID_ARGUMENT", "--because accompanies a grant to a named member")
        target = {"workspace_id": options.outcome}
        if options.day is not None:
            from .pipeline_report import report_bounds
            from .team_calendar import calendar_date
            start, end = report_bounds(calendar_date(options.day), None)
            query = dict(target, window=dict(from_ms=start, until_ms=end), include_move_approvals=True)
            while True:
                page = self.view("pipeline_events", query)
                for event in page["items"]:
                    if "because_grant_seq" in event:
                        self.out.plain("Item %d to %s by %s (event %d) on %s's word under grant event %d" % (
                            event["items"][0], event["section"], event["by"], event["move_event"],
                            event["because_author_id"], event["because_grant_seq"]))
                if not page["has_more"]:
                    return
                query = dict(target, cursor=page["cursor"])
        current = self.view("pipeline", dict(target, limit=1)).get("pipeline")
        if not current:
            self.refuse("PIPELINE_OFF", "This outcome has no pipeline")
        if options.approver is None and not options.clear:
            grant = current.get("move_approver")
            if not grant:
                self.out.plain("No move approver")
                return
            citation = (grant.get("approval") or {}).get("message_id")
            self.out.plain("Move approver %s under grant event %d%s" % (
                grant["approver_id"], grant["event"], " (%s)" % citation if citation else ""))
            return
        args = {"approver_id": options.approver}
        if options.because is not None:
            args["approval_message_id"] = options.because
        result = self.command("pipeline.move_approver", target, args, {"pipeline_revision": current["version"]})
        self.out.plain("Move approver %s (event %d)" % (result["approver_id"] or "cleared", result["event"]))

    def do_pipeline_on(self):
        options = self.options
        current = self.view("pipeline", {"workspace_id": options.outcome, "limit": 1}).get("pipeline")
        args = {"enabled": not options.off}
        if options.title:
            args["title"] = options.title
        if options.unit:
            one, _, many = options.unit.partition(",")
            args.update(unit_one=one, unit_many=many or one + "s")
        if options.unsized:
            args["sized"] = False
        if options.releases:
            args["ships_in_releases"] = True
        result = self.command("pipeline.configure", {"workspace_id": options.outcome}, args,
                              {"pipeline_revision": current["version"] if current else 0})
        self.out.plain("pipeline %s %s" % (options.outcome, "on" if result["enabled"] else "off"))

    def do_stages(self):
        options = self.options
        answer = self.view("pipeline", {"workspace_id": options.outcome, "limit": 1})
        if options.stages_file:
            stages = json.loads(Path(options.stages_file).read_text(encoding="utf-8"))
            self.command("pipeline.stages_set", {"workspace_id": options.outcome}, {"stages": stages},
                         {"pipeline_revision": answer["pipeline"]["version"]})
            answer = self.read_back("pipeline", {"workspace_id": options.outcome, "limit": 1}, {
                "what": "the stages of %s's pipeline were recorded" % options.outcome, "kind": "pipeline.stages_set", "it": "them"},
                "`stages %s` lists them" % options.outcome)
        for position, stage in enumerate((answer.get("pipeline") or {}).get("stages", []), 1):
            self.out.plain("%d %s (%s, %s): %s" % (position, stage["name"], stage["stage_id"], stage["rounds"], stage["done_when"]))

    def do_watch_checks(self):
        options = self.options
        receipt = self.command("pipeline.checks_watch", {"workspace_id": options.outcome}, {
            "repo": options.repo, "run_id": options.run_id, "head": options.head,
            "run_attempt": options.attempt, "timeout": options.timeout, "kind": "check" if options.check_run else "workflow",
        }, {}, operation=self.operation_of())
        status = receipt.get("conclusion") or "watching until " + _at(receipt["deadline_ms"])
        self.out.plain(f"Checks run {receipt['run_id']} at {receipt['head']} · {status}")

    def do_audit_window(self):
        options = self.options
        target = {"workspace_id": options.outcome}
        current = self.view("pipeline_audit_window", target)
        if options.state is not None:
            expected = current["revision"] if options.expected is None else options.expected
            current = self.command("pipeline.audit_window_set", target, {"open": options.state == "open"},
                                   {"audit_window_revision": expected})
        state = "open" if current["open"] else "closed"
        qualifier = ", inferred" if current["inferred"] else ""
        self.out.plain(f"Judged window {state} (revision {current['revision']}{qualifier})")

    def _sources(self):
        options = self.options
        sources = [{"message_id": message} for message in (options.sources or "").split(",") if message.strip()]
        if getattr(options, "page", None):
            sources.append({"memory_item_id": options.page})
        if options.note:
            sources.append({"note": options.note})
        return sources

    def do_add(self):
        options = self.options
        args = {"title": options.title, "description": self.text(), "section": options.section, "sources": self._sources()}
        if options.size:
            args["size"] = options.size
        if options.needs is not None:
            args["needs"] = options.needs
        if options.work_kind is not None:
            args["hands_on"] = options.work_kind == "hands-on"
        if options.section == "candidates":
            args["candidate_group"] = options.group
        if options.raised_by:
            args["raised_by"] = options.raised_by
        if options.part:
            args["part"] = True
        result = self.command("pipeline.item_add", {"workspace_id": options.outcome}, args)
        self.out.plain("added %d to %s" % (result["number"], options.outcome))

    def do_add_source(self):
        options = self.options
        item = self.view("pipeline_item", {"workspace_id": options.outcome, "number": options.number})["item"]
        args = {"sources": self._sources()}
        if options.part:
            args["part"] = True
        self.command("pipeline.source_add", {"workspace_id": options.outcome, "number": options.number}, args, {"item_revision": item["version"]})
        self.out.plain("added %d source%s to %d" % (len(args["sources"]), "" if len(args["sources"]) == 1 else "s", options.number))

    def do_move(self):
        options = self.options
        item = self.view("pipeline_item", {"workspace_id": options.outcome, "number": options.number})["item"]
        args = {}
        if options.undo is not None:
            args["undo_of"] = options.undo
        else:
            if options.to:
                args["section"] = options.to
            if options.above is not None:
                args["above"] = options.above
            if options.below is not None:
                args["below"] = options.below
        if options.underway:
            args["underway_confirmed"] = True
        if options.because:
            args["because_message_id"] = options.because
        if options.note is not None:
            # An item being built moved out of Now with a note sets its whole piece aside.
            args["note"] = options.note
        result = self.command("pipeline.item_move", {"workspace_id": options.outcome, "number": options.number}, args,
                              {"item_revision": item["version"]})
        aside = result.get("set_aside")
        self.out.plain("moved %d to %s (event %d)%s" % (options.number, result["section"], result["event"], ", setting aside piece %s with %s"
                                                       % (aside["piece_id"], _and(aside["numbers"])) if aside else ""))

    def do_piece(self):
        options = self.options
        if options.topic is None and not options.take_next:
            self.refuse("INVALID_ARGUMENT", "Use --topic to start a piece without --take-next")
        args = {"numbers": _numbers(options.numbers), "stage_id": options.stage}
        if options.topic is not None:
            args["topic_id"] = options.topic
        if options.size:
            args["size"] = options.size
        if options.ask:
            args["ask_message_id"] = options.ask
        if options.from_release:
            args["from_release"] = True
        if options.take_next:
            args["take_next"] = True
        if options.clock_file:
            try:
                args["clock"] = json.loads(self.read_file(options.clock_file, 65536))
            except (ValueError, UnicodeError):
                self.refuse("INVALID_ARGUMENT", "The initial clock is one JSON object")
        result = self.command("pipeline.piece_start", {"workspace_id": options.outcome}, args, operation=self.operation_of())
        self.out.plain("started piece %s with %s in %s" % (result["piece_id"], ", ".join(map(str, result["numbers"])), result["stage_id"]))
        if result.get("opening_message_id"):
            self.out.plain("     Build topic %s with opening %s." % (result["topic_id"], result["opening_message_id"]))
        if result.get("build_base"):
            self._print_build_base(result["build_base"])

    def _print_build_base(self, base):
        numbers = [need["number"] for need in base["needs"]]
        self.out.plain("     Build base %s from Audit-approved %s." % (base["head_commit"], _and(numbers)))
        if base.get("needs_recheck"):
            self.out.plain("     Approved base needs rechecking after changes to %s." % _and(base["needs_recheck"]))
        if base.get("waiting_for_live"):
            self.out.plain("     Landing waits for %s to go Live." % _and(base["waiting_for_live"]))

    def do_freeze(self):
        options = self.options
        observed = self.view('pipeline_freeze', {'piece_id': options.piece, 'include_design': True})
        try:
            files = source_diff(options.repo, options.base, options.head)
        except ValueError as error:
            self.refuse('INVALID_ARGUMENT', str(error))
        comparison = compare_design(options.repo, options.base, options.head, observed['design_source'])
        if options.check_design:
            approval = (design_receipt(comparison, options.base, options.head) if comparison is not None
                        else {'status': 'review_needed'})
            self.out.raw({'design_approval': approval})
            self._show_design_approval(approval)
            return
        try:
            test_sources = source_test_bodies(options.repo, options.head, files)
        except ValueError as error:
            self.refuse('INVALID_ARGUMENT', str(error))
        prepared = None
        try:
            seat_dir = (self.profile.outbox_path.resolve().parent if options.broker else
                        Path(options.profile).resolve().parent if options.profile else None)
            prepared = work_copies.prepare_source(self.profile.db_path.parent, self.binding, observed["workspace_id"],
                                                 options.piece, options.repo, options.head, options.work_copy,
                                                 options.keep_evidence, seat_dir=seat_dir)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            if options.work_copy or options.keep_evidence:
                self.refuse('INVALID_ARGUMENT', str(error))
            self.out.plain(f'Could not record this hosted work copy: {error}')
        args = {'base_commit': options.base, 'head_commit': options.head, 'files': files, 'test_sources': test_sources}
        if comparison is not None:
            args['design_comparison'] = comparison
        result = self.command('pipeline.freeze', {'piece_id': options.piece}, args,
                              {'piece_revision': observed['piece_revision']})
        try:
            work_copies.save_source(prepared, result['freeze']['piece_revision'])
        except (OSError, ValueError, KeyError) as error:
            self.out.plain(f'The source is frozen. Could not record its hosted work copies: {error}')
        self.out.plain('froze %s at %s · %s' % (options.piece, options.head,
            'judged' if result['freeze']['judged'] else 'ordinary'))
        if comparison is not None:
            self._show_design_approval(design_receipt(comparison, options.base, options.head))
        elif result['freeze'].get('design_approval') or observed['design_source'] is not None:
            self._show_design_approval({'status': 'review_needed'})

    def _show_design_approval(self, approval):
        if approval['status'] == 'carried':
            self.out.plain('Design approval carries from %s to %s' %
                           (approval['source']['head_commit'], approval['head_commit']))
        elif approval['status'] == 'approved':
            self.out.plain('Design approved %s' % approval['head_commit'])
        else:
            self.out.plain('Design review needed')

    def do_enter_stage(self):
        options = self.options
        args = {"stage_id": options.stage, "round": options.round, "left_outcome": options.left.replace("-", " ")}
        if options.note:
            args["note"] = options.note
        if options.left_note:
            args["left_note"] = options.left_note
        if options.ask:
            args["ask_message_id"] = options.ask
        result = self.command("pipeline.stage_enter", {"piece_id": options.piece}, args)
        self.out.plain("%s entered %s, round %d" % (options.piece, result["stage_id"], result["round"]))
        self.sweep_audit_departures(options.piece)

    def do_move_piece(self):
        options = self.options
        result = self.command("pipeline.piece_move", {"piece_id": options.piece}, {"topic_id": options.topic},
                              {"piece_revision": options.expected})
        self.out.plain("piece %s moved from %s to %s (revision %d)" %
                       (options.piece, result["from_topic_id"], result["topic_id"], result["piece_revision"]))

    def do_stage_note(self):
        options = self.options
        args = {"note": self.text()}
        if options.progress:
            args["progress"] = json.loads(Path(options.progress).read_text(encoding="utf-8"))
        self.command("pipeline.stage_note", {"piece_id": options.piece}, args)
        self.out.plain("noted on %s" % options.piece)

    def do_express_set(self):
        self._express("set", {"item": self.options.item, "reason": self.options.reason})

    def do_express_clear(self):
        self._express("clear", {})

    def _express(self, action, args):
        options = self.options
        if options.authority is not None:
            args["authority_message_id"] = options.authority
        result = self.command("pipeline.express_" + action, {"workspace_id": options.outcome}, args,
                              {"release_plan_revision": options.expected})
        self.out.plain("Express %s · release plan revision %d" % (
            "set" if action == "set" else "cleared", result["release_plan"]["revision"]))

    def do_combine(self):
        options = self.options
        args = {"piece_ids": [part for part in options.pieces.split(",") if part], "topic_id": options.topic}
        if options.release is not None:
            args["release_number"] = options.release
        if options.commit:
            args["commit_sha"] = options.commit
        if options.ordinary_merge:
            args["ordinary_merge"] = json.loads(Path(options.ordinary_merge).read_text(encoding="utf-8"))
        if options.ordinary_group:
            args["ordinary_group"] = json.loads(Path(options.ordinary_group).read_text(encoding="utf-8"))
        if options.ask:
            args["ask_message_id"] = options.ask
        result = self.command("pipeline.combine", {"workspace_id": options.outcome}, args)
        self.out.plain("release %d combined as %s with %s" % (result["release_number"], result["piece_id"], ", ".join(map(str, result["numbers"]))))

    def do_finish(self):
        self.command("pipeline.piece_finish", {"piece_id": self.options.piece}, {})
        self.out.plain("%s finished" % self.options.piece)
        self.sweep_audit_departures(self.options.piece)
