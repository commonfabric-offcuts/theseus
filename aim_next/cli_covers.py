from __future__ import annotations

"""A dossier's cover as an agent verb (item 624; docs/agent-cli.md, "A dossier's cover").

`cover MESSAGE` prints the cover of the dossier MESSAGE is in; with any of its options it sets or clears those fields
(`stack.cover` on the dossier's first message, read through `dossier_cover`), fenced on --expected or else on the
revision read now, and prints the cover as Core recorded it. Done is never an option: the outcome's owner gives it, by
a 👍 on the payload's message or by their own reply to it, which the writer names with --done-by; Core refuses a
--done-by that is not the owner's reply to that message. Times are absolute local times.
`cover --parts` reads the visual parts registry from Core.
"""

import argparse
import json
import shlex
import time

from .contract import StoreError
from .cover_echo import COVER_FIRST, cover_echo, cover_heading_warning, cover_next_words
from .cover_runs import RETRY_MS
from .cover_values import COVER_NATURES, COVER_SECTIONS, PAYLOAD_KINDS
from .release_chart import snapshot, update_stands


STARTER_COVERS = (
    ("Question", "The reader has the compared travel dates and prices.",
     "Check the dates and prices", "Put the comparison on the cover"),
    ("Decision", "The owner has chosen a meeting time.",
     "Wait for the owner's choice", "Confirm the selected time"),
)


def _at(ms):
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(ms / 1000.0)) if isinstance(ms, int) else "(time unknown)"


def register(verb):
    trial = verb("cover-trial")
    trial.add_argument("outcome")
    trial.add_argument("agent")
    trial.add_argument("state", nargs="?", choices=("on", "off"))
    trial.add_argument("--operation")

    birth = verb("birth")
    birth.add_argument("reply")
    birth.add_argument("--root")
    birth.add_argument("--expected-name", type=int)
    birth.add_argument("--expected-cover", type=int)
    birth.add_argument("--name")
    birth.add_argument("--nature")
    birth.add_argument("--done-when")
    birth.add_argument("--stands")
    birth.add_argument("--operation")

    day_cover = verb("day-cover")
    day_cover.add_argument("outcome")
    choice = day_cover.add_mutually_exclusive_group()
    choice.add_argument("message", nargs="?")
    choice.add_argument("--clear", action="store_true")
    day_cover.add_argument("--expected", type=int)
    day_cover.add_argument("--operation")

    run = verb("action.run")
    result = verb("action.result")
    for command in (run, result):
        command.add_argument("root")
        command.add_argument("action_id")
        command.add_argument("--operation")
    run.add_argument("--expected", type=int, required=True)
    result.add_argument("run_message_id")
    result.add_argument("reply_message_id")
    result.add_argument("outcome", choices=("done", "failed"))

    cover = verb("cover")
    choice = cover.add_mutually_exclusive_group(required=True)
    choice.add_argument("message", nargs="?")
    choice.add_argument("--parts", action="store_true", help="List the visual parts and examples from Core")
    cover.add_argument("--expected", type=int)
    cover.add_argument("--refresh", action="store_true")
    cover.add_argument("--operation")
    cover.add_argument("--nature", help="Set the card’s kind: " + ", ".join(COVER_NATURES))
    # Where it stands, retaining its lines; "" clears it.
    cover.add_argument("--stands")
    cover.add_argument("--now", help="Set the Now row of the cover's How strip")
    cover.add_argument("--next", dest="next_step", help="Set the Next row of the cover's How strip")
    cover.add_argument("--note", help="Keep a short note with this cover revision")
    cover.add_argument("--release-chart", metavar="OUTCOME", help="Update the Dev release chart for this pipeline")
    cover.add_argument("--release-chart-since", metavar="YYYY-MM-DD",
                       help="Show one local calendar date in the release chart")
    cover.add_argument("--release-chart-on-change", action="store_true",
                       help="Skip a chart refresh when only the forecast clock has advanced")
    cover.add_argument("--rollback-note", action="store_true", help=argparse.SUPPRESS)
    for section in COVER_SECTIONS:
        cover.add_argument("--" + section)
    # What waits on the owner, each with its default: --waits TEXT --default TEXT, once per thing waiting, in order.
    cover.add_argument("--waits", action="append", default=[])
    cover.add_argument("--default", dest="defaults", action="append", default=[])
    cover.add_argument("--no-waits", dest="no_waits", action="store_true")
    actions = cover.add_mutually_exclusive_group()
    actions.add_argument("--actions", metavar="FILE", help="Replace cover actions with a JSON array of up to four definitions")
    actions.add_argument("--no-actions", action="store_true", help="Clear all cover actions")
    hero = cover.add_mutually_exclusive_group()
    hero.add_argument("--hero-from", metavar="MESSAGE", help="Choose the first picture on this dossier message")
    hero.add_argument("--no-hero", action="store_true", help="Clear the cover picture")
    # What the dossier produced, the message that delivered it, and its link and kind.
    # Keep the payload abbreviations that were available before --parts.
    cover.add_argument("--payload", "--p", "--pa")
    cover.add_argument("--from", dest="payload_from")
    cover.add_argument("--link")
    cover.add_argument("--kind", choices=PAYLOAD_KINDS)
    # The owner's own reply to the payload's message that made it done, named by its id.
    cover.add_argument("--done-by", dest="done_by")
    cover.add_argument("--no-payload", dest="no_payload", action="store_true")


def done_words(done, owner):
    """How the payload was done, or that it is proposed, in the words the page says."""
    if not done:
        return "payload proposed: Done when %s gives its message a 👍, or replies to it and the cover names that reply" % owner
    if done["how"] == "release":
        return "Live in Release %d" % done["release"]
    if done["how"] == "thumb":
        return "done: %s's 👍 at %s" % (done["by"], _at(done["at_ms"]))
    if done["how"] == "answer":
        source = done.get("message_id") or done.get("ask_id")
        return "done: %s's %s%s at %s" % (done["by"], "👍 on the question" if done.get("thumb") else "answer",
                                         " (%s)" % source if source else "", _at(done["at_ms"]))
    return "done: %s's word%s at %s" % (done["by"], " (%s)" % done["message_id"] if done.get("message_id") else "", _at(done["at_ms"]))


def cover_lines(root, revision, cover, owner, *, nature=None):
    """The cover as plain lines: where it stands, what waits on the owner and the payload with how it got done."""
    if cover is None:
        lines = ["no cover on the dossier of %s (revision %d)" % (root, revision)]
        if nature:
            lines.append("  nature: " + nature)
        else:
            lines.append("  warning: the card has no kind; set one with --nature")
        return lines
    lines = ["cover of the dossier of %s (revision %d, by %s at %s)" % (root, revision, cover["by"], _at(cover["at_ms"]))]
    birth = cover.get("birth", {})
    if nature := birth.get("nature", nature):
        lines.append("  nature: " + nature)
    else:
        lines.append("  warning: the card has no kind; set one with --nature")
    if "done_when" in birth:
        lines.append("  done when: " + birth["done_when"])
    if cover["stands"]:
        # Output.plain sanitizes embedded controls, including LF. Emit each
        # supplied line separately so the terminal readback retains the breaks.
        lines.extend(("  stands: " + cover["stands"]).split("\n"))
    for section in cover.get("sections", ()):
        peek = section["text"].strip().split("\n", 1)[0].rstrip()
        lines.append("  %s: %s" % (section["key"].title(), peek))
    for wait in cover["waiting"]:
        details = []
        if 'options' in wait:
            details.append('Options: ' + ' | '.join(wait['options']) if wait['options'] else 'No choices')
        details.append('Default: ' + wait['default'] if wait['default'] is not None else 'No default promised')
        if wait.get('reason'):
            details.append(wait['reason'])
        lines.append("  waits on %s: %s (%s)" % (wait.get('actor_id', owner), wait['text'], '; '.join(details)))
    for action in cover.get("actions", ()):
        lines.append("  action %s (%s): %s" % (action["id"], action["owner"], action["text"]))
        if action.get("risky"):
            lines.append("    warning: " + action["risky"])
        if active := action.get("open"):
            status = "Running" if int(time.time() * 1000) - active["at_ms"] < RETRY_MS else "No result yet, can retry"
            lines.append("    %s · %s at %s · %s" % (status, active["by"], _at(active["at_ms"]), active["run_message_id"]))
        for result in action.get("runs", ()):
            if result["outcome"] in ("skipped", "no_result"):
                reason = result.get("reason", "no reply within an hour")
                lines.append("    %s at %s · %s" % (result["outcome"], _at(result["at_ms"]), reason))
                continue
            lines.append("    %s at %s · run %s · reply %s" %
                         (result["outcome"], _at(result["at_ms"]), result["run_message_id"], result["reply_message_id"]))
    if hero := cover.get("hero"):
        lines.append("  hero: %s  [%s]" % (hero["image"]["name"], hero["message_id"]))
    payload = cover["payload"]
    if payload:
        lines.append("  payload%s: %s  [%s #%s]%s" % (" (%s)" % payload["kind"] if payload.get("kind") else "", payload["text"],
                                                    payload["message_id"], payload["seq"], "  " + payload["link"] if payload.get("link") else ""))
        done = payload.get("done")
        shipment = payload.get("shipment")
        if shipment:
            lines.append("    Live in Release %d" % shipment["release"])
        if done or (not shipment and payload.get("kind") != "release"):
            lines.append("    " + done_words(done, owner))
    return lines


class CoverVerbs:
    def do_action_run(self):
        options = self.options
        result = self.command("action.run", {"message_id": options.root}, {"action_id": options.action_id},
                              {"cover_revision": options.expected}, operation=self.operation_of())
        self.out.plain("Running %s · run %s · cover revision %d" %
                       (result["action_id"], result["run_message_id"], result["cover_revision"]))

    def do_action_result(self):
        options = self.options
        args = {key: getattr(options, key) for key in ("action_id", "run_message_id", "reply_message_id", "outcome")}
        result = self.command("action.result", {"message_id": options.root}, args, operation=self.operation_of())
        self.out.plain("Recorded %s · run %s · reply %s · cover revision %d" %
                       (result["outcome"], result["run_message_id"], result["reply_message_id"], result["cover_revision"]))

    def do_cover_trial(self):
        options = self.options
        target = {"workspace_id": options.outcome, "actor_id": options.agent}
        if options.state is None:
            current = self.view("cover_trial", target)
        else:
            self.command("cover_trial.set", target, {"enabled": options.state == "on"},
                         operation=self.operation_of())
            current = self.read_back("cover_trial", target, {
                "what": "the agent's cover trial setting was recorded", "kind": "cover_trial.set",
                "it": "the setting"}, "use `cover-trial OUTCOME AGENT`")
        enabled = "on" if current["enabled"] else "off"
        counts = current["counts"]
        self.out.plain(f"Cover check for {current['actor_id']} is {enabled}.")
        self.out.plain(f"{counts['stopped']} stopped, {counts['updated']} updated, "
                       f"{counts['ok']} confirmed, {counts['given_up']} still without a checked reply.")

    def post_cover_hint(self, message_id, body, sending_at):
        if self.out.as_json:
            return
        try:
            found = self.store.view(self.actor, "dossier_cover", {"message_id": message_id})
        except (StoreError, OSError):
            return
        cover = found.get("cover")
        if cover is None:
            return
        next_words = cover_next_words(cover)
        written = cover.get("at_ms")
        age = max(0, (int(time.time() * 1000) - written) // 1000) if written else 0
        duration = f"{age // 60}m" if age >= 60 else f"{age}s"
        since = f"updated {duration} ago" if written else "no written cover yet"
        self.out.plain(f"Cover next · {next_words or 'No Now or Next row'} · {since}")
        status = any(line.lstrip().lower().startswith(("status:", "progress:", "progress update"))
                     or ("|" in line and "where it stands" in line.lower()) for line in body.splitlines())
        if status or next_words is None or (written and written < sending_at):
            command = ["aim-next", "cover", found["root_id"], "--expected", str(found["cover_revision"]),
                       "--now", "Current step", "--next", "Next step"]
            if found["cover_revision"] == 0 or not (cover.get("stands") or "").strip():
                command.extend(["--stands", "One plain-English sentence on where this stands"])
            if found["cover_revision"] == 0 and not found.get("nature"):
                self.out.plain("Choose the card kind for the first write. Tracking is an example.")
                command.extend(["--nature", "Tracking"])
            self.out.plain("If these words change what is next, update the cover with " + shlex.join(command))

    def birth_hint(self, found):
        hint = found.get("birth_it")
        if hint is None:
            return False
        self.out.plain(COVER_FIRST)
        self.out.plain("Write its first cover in the same turn. Aim for a minute or two.")
        self.out.plain('  aim-next birth %s --root %s --expected-name %d --expected-cover %d%s '
                       '--nature Build --done-when "What counts as done" --stands "Rough first cover"' %
                       (hint["reply_id"], hint["root_id"], hint["name_revision"], hint["cover_revision"],
                        ' --name "Two to five words"' if hint["can_name"] else ''))
        self.out.plain("Card kinds: " + ", ".join(COVER_NATURES))
        if examples := hint.get("examples"):
            self.out.plain("Example dossiers from this outcome")
            for example in examples:
                label = example["name"] or example["topic_title"]
                self.out.plain("  %s · aim-next cover %s" % (label, shlex.quote(example["message_id"])))
        elif "examples" in hint:
            self.out.plain("Starter Example covers")
            for nature, done, now, next_step in STARTER_COVERS:
                self.out.plain(f"  {nature} · Done when {done}")
                self.out.plain("  | Slot | Work |")
                self.out.plain("  | --- | --- |")
                self.out.plain(f"  | Now | {now} |")
                self.out.plain(f"  | Next | {next_step} |")
        return True

    def do_birth(self):
        options = self.options
        args = {field: getattr(options, field) for field in ("name", "nature", "done_when", "stands")
                if getattr(options, field) is not None}
        fences = (options.root, options.expected_name, options.expected_cover)
        if not args and all(value is None for value in fences) and options.operation is None:
            found = self.view("stack_namer", {"message_id": options.reply, "include_examples": True})
            if not self.birth_hint(found):
                self.out.plain("No first cover is due from you for this reply.")
            return
        if not args or any(value is None for value in fences):
            self.refuse("INVALID_ARGUMENT", "A birth write needs --root, --expected-name, --expected-cover and cover facts")
        if args.get("stands") == "-":
            args["stands"] = self.bounded_text(self.stdin)
        args["reply_id"] = options.reply
        result = self.command("stack.birth", {"message_id": options.root}, args,
                              {"name_revision": options.expected_name, "cover_revision": options.expected_cover},
                              operation=self.operation_of())
        if warning := cover_heading_warning(result["cover"], stands_written="stands" in args):
            self.out.warning(warning)
        self.out.plain("wrote the first cover of %s (name revision %d, cover revision %d)" %
                       (result["message_id"], result["name_revision"], result["cover_revision"]))

    def cover_args(self):
        """The fields this run sets or clears, from its options; {} when it only reads."""
        options, args = self.options, {}
        if options.nature is not None:
            args["nature"] = options.nature
        if options.note is not None:
            args["note"] = options.note
        if options.actions is not None:
            raw = self.read_file(options.actions, 65537)
            if len(raw) > 65536:
                self.refuse("INVALID_ARGUMENT", "The actions file must be at most 64 KiB")
            try:
                args["actions"] = json.loads(raw)
            except (ValueError, RecursionError):
                self.refuse("INVALID_ARGUMENT", "The actions file must contain a JSON array")
        elif options.no_actions:
            args["actions"] = []
        if options.hero_from is not None or options.no_hero:
            args["hero_from"] = options.hero_from
        if options.stands is not None:
            args["stands"] = options.stands
        sections = {key: getattr(options, key) for key in COVER_SECTIONS if getattr(options, key) is not None}
        if sections:
            args["sections"] = sections
        if options.no_waits and options.waits:
            self.refuse("INVALID_ARGUMENT", "--no-waits clears what waits on the owner; it takes no --waits; nothing was sent")
        if len(options.waits) != len(options.defaults):
            self.refuse("INVALID_ARGUMENT", "Each --waits names its --default, what holds if the owner says nothing; nothing was sent")
        if options.waits:
            args["waiting"] = [{"text": text, "default": default, "message_id": options.message} for text, default in zip(options.waits, options.defaults)]
        elif options.no_waits:
            args["waiting"] = []
        named = options.payload is not None or options.payload_from or options.link or options.kind or options.done_by
        if options.no_payload and named:
            self.refuse("INVALID_ARGUMENT", "--no-payload clears the payload; it takes no --payload, --from, --link, --kind or --done-by; nothing was sent")
        if named:
            if options.payload is None or not options.payload_from:
                self.refuse("INVALID_ARGUMENT", "A payload is --payload TEXT --from MESSAGE (the message that delivered it), with "
                            "--link, --kind and --done-by as it has them; nothing was sent")
            args["payload"] = dict({"text": options.payload, "message_id": options.payload_from},
                                   **({"link": options.link} if options.link else {}), **({"kind": options.kind} if options.kind else {}),
                                   **({"done_by": options.done_by} if options.done_by else {}))
        elif options.no_payload:
            args["payload"] = None
        return args

    def do_day_cover(self):
        options = self.options
        target = {"workspace_id": options.outcome}
        writing = options.clear or options.message is not None
        if not writing and (options.expected is not None or options.operation):
            self.refuse("INVALID_ARGUMENT", "Use a message or --clear to change the day cover")
        if not writing or options.expected is None:
            selection = self.view("pipeline_day_cover", target)
        if writing:
            expected = options.expected if options.expected is not None else selection["revision"]
            selection = self.command("pipeline.day_cover_set", target, {"message_id": options.message},
                                     {"day_cover_revision": expected}, operation=self.operation_of())
        root = selection["message_id"] or "no visible day dossier"
        self.out.plain(f"{root} (revision {selection['revision']})")

    def do_cover(self):
        options = self.options
        args = self.cover_args()
        now, next_step = options.now, options.next_step
        if now is not None or next_step is not None:
            args["steps"] = {key: words for key, words in (("now", now), ("next", next_step)) if words is not None}
        if options.parts:
            values = (options.expected, options.operation, options.release_chart, options.release_chart_since,
                      options.payload_from, options.link, options.done_by)
            if args or options.refresh or options.release_chart_on_change or any(value is not None for value in values):
                self.refuse("INVALID_ARGUMENT", "--parts lists the registry on its own")
            for part in self.view("visual_parts", {})["parts"]:
                self.out.plain(part["title"])
                self.out.plain("  " + part["when_to_use"])
                self.out.plain("  " + part["example"])
            return
        found = self.view("dossier_cover", {"message_id": options.message})
        if self.options.release_chart_on_change and not self.options.release_chart:
            self.refuse("INVALID_ARGUMENT", "--release-chart-on-change accompanies --release-chart")
        if self.options.release_chart_since is not None and not self.options.release_chart:
            self.refuse("INVALID_ARGUMENT", "--release-chart-since accompanies --release-chart")
        if self.options.rollback_note and not self.options.release_chart:
            self.refuse("INVALID_ARGUMENT", "--rollback-note accompanies --release-chart")
        if self.options.operation and not self.options.refresh:
            self.refuse("INVALID_ARGUMENT", "--operation on cover accompanies --refresh; nothing was sent")
        if self.options.refresh:
            if args or self.options.release_chart:
                self.refuse("INVALID_ARGUMENT", "--refresh requests a new cover; it takes no cover-writing options")
            expected = found["cover_revision"] if self.options.expected is None else self.options.expected
            result = self.command("stack.cover_refresh", {"message_id": found["root_id"]}, {},
                                  {"cover_revision": expected}, operation=self.operation_of())
            refresh = result["refresh"]
            if warning := cover_heading_warning(found["cover"]):
                self.out.warning(warning)
            self.out.plain("awaiting a new cover from %s (request %s, observed revision %d)" %
                           (refresh["recipient"], refresh.get("request_id") or refresh["request_message_id"], refresh["observed_revision"]))
            return
        if self.options.release_chart:
            if set(args) - {"nature"}:
                self.refuse("INVALID_ARGUMENT", "--release-chart updates only the chart and its optional kind")
            expected = self.options.expected
            if expected is not None and expected != found["cover_revision"]:
                self.refuse("REVISION_CONFLICT", "This cover changed since it was read; nothing was changed")
            cover = found["cover"] or {}
            stands = cover.get("stands") or ""
            current_nature = cover.get("birth", {}).get("nature") or found.get("nature")
            if not current_nature:
                args.setdefault("nature", "Tracking")
            try:
                def historical_item(item_args):
                    return self.view("pipeline_item", item_args, allow_missing=True)

                chart = snapshot(self.view, self.options.release_chart, version=6, previous_stands=stands,
                                 release_day=self.options.release_chart_since, historical_item=historical_item)
                automatic = self.options.release_chart_on_change
                updated = update_stands(stands, chart, advance_anchor=not automatic, preserve_authored_next=automatic,
                                        rollback_note=self.options.rollback_note)
            except ValueError as error:
                self.refuse("INVALID_ARGUMENT", str(error))
            asks = chart.get("chart_asks", [])
            if updated == stands and not asks and args.get("nature", current_nature) == current_nature:
                self.out.plain("no change to the cover of the dossier of %s" % found["root_id"])
                return
            if updated != stands or asks:
                args["stands"] = updated
                if asks:
                    args["chart_asks"] = asks
        if not args:
            if found.get("refresh"):
                refresh = found["refresh"]
                self.out.plain("cover refresh %s: %s (request %s, observed revision %d)" %
                               (refresh["state"], refresh["recipient"], refresh.get("request_id") or refresh["request_message_id"], refresh["observed_revision"]))
            for line in cover_lines(found["root_id"], found["cover_revision"], found["cover"], found["owner"], nature=found.get("nature")):
                self.out.plain(line)
            return
        expected = found["cover_revision"] if self.options.expected is None else self.options.expected
        result = self.command("stack.cover", {"message_id": found["root_id"]}, args, {"cover_revision": expected})
        self.out.plain("%s the cover of the dossier of %s" % ("wrote" if result["changed"] else "no change to", result["message_id"]))
        cover = result["cover"]
        if warning := cover_heading_warning(cover, stands_written="stands" in args):
            self.out.warning(warning)
        for line in cover_lines(result["message_id"], result["cover_revision"], cover, found["owner"], nature=result.get("nature")):
            self.out.plain(line)
        if not self.out.as_json:
            for line in cover_echo(cover, self.actor):
                self.out.plain(line)
            if result["changed"] and cover and not (cover.get("stands") or "").strip():
                self.out.plain("  Tip · Add --stands 'One plain-English sentence for people' "
                               "to give readers a clear cover headline.")
            supplied = set(args.get("sections", {}))
            if "steps" in args:
                supplied.add("how")
            untouched = [section["key"].title() for section in (cover or {}).get("sections", ())
                         if section["key"] not in supplied]
            if untouched:
                self.out.plain("  untouched sections: " + ", ".join(untouched))
