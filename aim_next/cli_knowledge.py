from __future__ import annotations

import json
from argparse import ArgumentTypeError, SUPPRESS
from bisect import bisect_right
from datetime import datetime, timezone
from itertools import accumulate
from shlex import quote
from zoneinfo import ZoneInfo

from .contract import Refusal, StoreError, _json
from .wiki_authoring import GUIDE, iso_day, shown_day
from .wiki_build_input import MAX_BYTES, build_args
from .wiki_cadence import PACIFIC, WALL_TIME
from .wiki_quality import FINDINGS, page_quality_counts
from .wiki_records import CADENCES


def _wiki_days(text):
    days = text.split(",")
    if any(day not in ("1", "2", "3", "4", "5", "6", "7") for day in days):
        raise ArgumentTypeError("Use comma-separated weekdays from 1 (Monday) through 7 (Sunday)")
    return [int(day) for day in days]


def _wiki_schedule_args(options):
    args = {}
    if options.cadence is not None:
        args["cadence"] = options.cadence
    if any(value is not None for value in (options.at, options.tz, options.aim, options.days)):
        schedule = {"at": options.at if options.at is not None else WALL_TIME[:5],
                    "timezone": options.tz if options.tz is not None else PACIFIC,
                    "aim": options.aim or "start"}
        if options.days is not None:
            schedule["days"] = options.days
        args["schedule"] = schedule
    return args


def register(verb):
    research_agent = verb("research-agent")
    research_agent.add_argument("workspace_id")
    choice = research_agent.add_mutually_exclusive_group(required=True)
    choice.add_argument("agent_id", nargs="?")
    choice.add_argument("--clear", action="store_true")
    research_agent.add_argument("--operation")

    commands = verb("know").add_subparsers(dest="knowledge_action", required=True)
    for action, key in (("add", "topic_id"), ("supersede", "fact_id")):
        parser = commands.add_parser(action)
        parser.add_argument(key)
        if action == "supersede":
            parser.add_argument("--expected", type=int, required=True)
        else:
            parser.add_argument("--answers", metavar="QUESTION", help="Link this new answer to a question")
        parser.add_argument("--subject", required=True)
        parser.add_argument("--sources", default="[]", help="JSON array of source pointers")
        parser.add_argument("--kind")
        parser.add_argument("--dossier", dest="dossier_id")
        parser.add_argument("--unchecked")
        parser.add_argument("--operation")
        parser.add_argument("text")
    retire = commands.add_parser("retire")
    retire.add_argument("fact_id")
    retire.add_argument("--expected", type=int, required=True)
    retire.add_argument("--operation")
    search = commands.add_parser("search")
    search.add_argument("query")
    scope = search.add_mutually_exclusive_group()
    scope.add_argument("--outcome", dest="workspace_id")
    scope.add_argument("--all", dest="everywhere", action="store_true", default=None)
    search.add_argument("--limit", type=int)
    search.add_argument("--operation")

    questions = commands.add_parser("questions")
    questions.add_argument("wiki_id")
    questions.add_argument("--question", action="append", required=True)
    questions.add_argument("--operation")
    research = commands.add_parser("research")
    research.add_argument("wiki_id")
    research.add_argument("--section", choices=("open_questions", "frontier", "concepts", "reading_list"))
    research.add_argument("--cursor", type=json.loads)
    link = commands.add_parser("link")
    link.add_argument("fact_id")
    target = link.add_mutually_exclusive_group(required=True)
    target.add_argument("--answers")
    target.add_argument("--find-out")
    link.add_argument("--off", action="store_true")
    link.add_argument("--expected", type=int)
    link.add_argument("--operation")

    propose = commands.add_parser("propose")
    propose.add_argument("wiki_id")
    propose.add_argument("topic_id")
    mode = propose.add_mutually_exclusive_group()
    mode.add_argument("--question", action="store_true")
    mode.add_argument("--move", metavar="FACT")
    source = propose.add_mutually_exclusive_group(required=True)
    source.add_argument("--message", metavar="MESSAGE")
    source.add_argument("--note", metavar="ITEM")
    proposal_page = propose.add_mutually_exclusive_group()
    proposal_page.add_argument("--page", metavar="PAGE")
    proposal_page.add_argument("--new-page", metavar="NAME")
    for flag in ("--subject", "--quote", "--page-kind", "--field", "--section", "--value",
                 "--owner", "--answers", "--aside", "--operation"):
        propose.add_argument(flag)
    propose.add_argument("--why", required=True)
    propose.add_argument("--task", action="store_true")
    proposal_date = propose.add_mutually_exclusive_group()
    proposal_date.add_argument("--date", metavar="YYYY-MM-DD[THH:MM]")
    proposal_date.add_argument("--date-ms", type=int)
    propose.add_argument("--words", dest="text", metavar="TEXT|-")

    wiki = verb("wiki").add_subparsers(dest="wiki_action", required=True)
    wiki.add_parser("show", help="Read the recording mode and Wiki instructions").add_argument("wiki_id")
    check = wiki.add_parser("check", help="Check Wiki page quality or the first Research opening answer")
    check.add_argument("wiki_id", metavar="PAGE|WIKI")
    check.add_argument("--wiki", dest="check_wiki_id", metavar="WIKI")
    wiki.add_parser("guide", help="How to record sourced facts directly or offer them for approval")
    build = wiki.add_parser("build", help="Record a Wiki from one JSON file in one transaction")
    build.add_argument("wiki_id")
    build.add_argument("file", metavar="FILE|-")
    build.add_argument("--operation")
    create = wiki.add_parser("create")
    create.add_argument("topic_id")
    create.add_argument("--name", required=True)
    create.add_argument("--purpose", choices=("keeps", "learns"), required=True)
    create.add_argument("--keeps")
    create.add_argument("--keeper", dest="keeper_id")
    create.add_argument("--asked-in", metavar="MESSAGE")
    # Keep old invocations readable so Core can explain how to record directly.
    create.add_argument("--approve-first", action="store_true", help=SUPPRESS)
    create.add_argument("--operation")
    update = wiki.add_parser("update", help="Set or pause a Wiki schedule")
    update.add_argument("wiki_id")
    update.add_argument("--resume", action="store_true", help="Resume the saved schedule")
    update.add_argument("--expected", type=int, metavar="TOPIC_REVISION")
    update.add_argument("--operation")
    for command in (create, update):
        command.add_argument("--cadence", choices=CADENCES)
        command.add_argument("--at", metavar="HH:MM", help="Replace the schedule using this local time")
        command.add_argument("--tz", metavar="IANA", help="Time zone (default America/Los_Angeles)")
        command.add_argument("--days", type=_wiki_days, metavar="1,2,3,4,5", help="Monday 1 to Sunday 7")
        aim = command.add_mutually_exclusive_group()
        aim.add_argument("--start", dest="aim", action="store_const", const="start")
        aim.add_argument("--ready-by", dest="aim", action="store_const", const="ready")
    for action in ("ran", "tell"):
        command = wiki.add_parser(action)
        command.add_argument("wiki_id")
        command.add_argument("--operation")
        if action == "tell":
            command.add_argument("--finish-setup", action="store_true")
    listing = wiki.add_parser("list", help="List current Wikis across the outcome's topics")
    listing.add_argument("workspace_id", metavar="OUTCOME")
    # Omitted flags mean walk every page. Forward an explicit JSON null
    # to Core for cursor validation instead of restarting at the first page.
    listing.add_argument("--cursor", type=json.loads, default=SUPPRESS)
    listing.add_argument("--limit", type=int, default=SUPPRESS)
    mine = wiki.add_parser("mine")
    mine.add_argument("--section", choices=("wikis", "topics"))
    contents = wiki.add_parser("contents")
    contents.add_argument("wiki_id")
    proposed = wiki.add_parser("proposed")
    proposed.add_argument("wiki_id")
    proposed.add_argument("--set-aside", action="store_true")
    for parser in (mine, contents, proposed):
        parser.add_argument("--cursor", type=json.loads)
        parser.add_argument("--limit", type=int)

    pages = verb("page").add_subparsers(dest="wiki_page_action", required=True)
    new = pages.add_parser("new")
    destination = new.add_mutually_exclusive_group(required=True)
    destination.add_argument("topic_id", nargs="?")
    destination.add_argument("--wiki", dest="wiki_id")
    new.add_argument("--name", required=True)
    new.add_argument("--kind", required=True)
    new.add_argument("--operation")
    rename = pages.add_parser("rename")
    rename.add_argument("page_id")
    rename.add_argument("--name", required=True)
    rename.add_argument("--operation")
    for action in ("retire", "done"):
        parser = pages.add_parser(action)
        parser.add_argument("page_id")
        parser.add_argument("--operation")
        if action == "done":
            parser.add_argument("--clear", action="store_true")
    show = pages.add_parser("show")
    show.add_argument("page_id")
    show.add_argument("--history", action="store_true")
    show.add_argument("--cursor", type=json.loads)
    show.add_argument("--limit", type=int)
    picture = pages.add_parser("picture")
    picture.add_argument("page_id")
    picture.add_argument("--wiki", dest="wiki_id")
    picture.add_argument("--message", dest="message_id", metavar="MESSAGE")
    picture.add_argument("--file", dest="media_id", metavar="FILE")
    picture.add_argument("--alt")
    picture.add_argument("--noun", choices=("map", "plan", "diagram", "picture"))
    picture.add_argument("--pins", type=json.loads, metavar="JSON")
    picture.add_argument("--legend", type=json.loads, metavar="JSON")
    picture.add_argument("--source", type=json.loads, metavar="JSON")
    picture.add_argument("--remove", action="store_true")
    picture.add_argument("--expected", type=int)
    picture.add_argument("--operation")
    view = pages.add_parser("view")
    view.add_argument("page_id")
    view.add_argument("--section", required=True)
    view.add_argument("--kind", choices=("timeline", "table", "checklist", "chart"))
    view.add_argument("--field", dest="chart_field")
    view.add_argument("--expected-unit")
    view.add_argument("--expected", type=int, default=0)
    view.add_argument("--rows", choices=("pages", "records"))
    view.add_argument("--column", action="append", dest="columns")
    view.add_argument("--wiki", dest="wiki_id")
    view.add_argument("--cursor", type=json.loads)
    view.add_argument("--limit", type=int)
    view.add_argument("--operation")
    duplicates = pages.add_parser("duplicates")
    duplicates.add_argument("workspace_id")
    duplicates.add_argument("name")
    duplicates.add_argument("--limit", type=int)
    kinds = pages.add_parser("kinds")
    kinds.add_argument("workspace_id")
    kinds.add_argument("--cursor")
    kinds.add_argument("--limit", type=int)

    facts = verb("fact").add_subparsers(dest="wiki_fact_action", required=True)
    place = facts.add_parser("place")
    place.add_argument("fact_id")
    place.add_argument("--page", dest="page_id", required=True)
    place.add_argument("--field", required=True)
    place.add_argument("--section", required=True)
    place.add_argument("--replace", action="store_true")
    value = place.add_mutually_exclusive_group()
    value.add_argument("--value")
    value.add_argument("--clear-value", action="store_true")
    place.add_argument("--cardinality", choices=("one", "many"))
    place.add_argument("--date", metavar="YYYY-MM-DD[THH:MM]")
    place.add_argument("--expected", type=int, required=True)
    place.add_argument("--operation")

    tasks = verb("task").add_subparsers(dest="wiki_task_action", required=True)
    add = tasks.add_parser("add")
    add.add_argument("page_id")
    add.add_argument("--section", required=True)
    add.add_argument("--subject", required=True)
    add.add_argument("--date", metavar="YYYY-MM-DD[THH:MM]")
    add.add_argument("--from", dest="from_name")
    add.add_argument("--owner", dest="owner_id")
    add.add_argument("--sources", default="[]", type=json.loads)
    add.add_argument("--operation")
    add.add_argument("text")


class KnowledgeVerbs:
    def do_research_agent(self):
        workspace = self.options.workspace_id
        result = self.command("knowledge.research_agent", {"workspace_id": workspace},
                              {"agent_id": self.options.agent_id}, operation=self.operation_of())
        if result["agent_id"] is None:
            self.out.plain(f"Cleared the research agent for {workspace}")
        else:
            self.out.plain(f"Research agent for {workspace} is {result['agent_id']}")

    def do_wiki(self):
        options = self.options
        if options.wiki_action == "guide":
            self.out.raw({"guide": GUIDE})
            for line in GUIDE.splitlines():
                self.out.plain(line)
            return
        if options.wiki_action == "create":
            args = {"name": options.name, "purpose": options.purpose, "approve_first": options.approve_first}
            args.update(_wiki_schedule_args(options))
            for key in ("keeper_id", "keeps", "asked_in"):
                value = getattr(options, key)
                if value is not None:
                    args[key] = value
            result = self.command("wiki.create", {"topic_id": options.topic_id}, args, operation=self.operation_of())
            self.out.plain(f"Created Wiki {result['wiki_id']}")
            return
        if options.wiki_action == "list":
            paging = {key: getattr(options, key) for key in ("limit", "cursor") if hasattr(options, key)}
            return self._list_outcome_wikis(options.workspace_id, paging)
        if options.wiki_action in ("mine", "contents", "proposed"):
            return self._read_keeper_wiki()
        target = {"wiki_id": self.options.wiki_id}
        if options.wiki_action == "update":
            args = _wiki_schedule_args(options)
            if options.resume:
                args["resume_cadence"] = True
            revision = options.expected
            if revision is None:
                if options.operation is not None:
                    self.refuse("INVALID_ARGUMENT", "Give --expected TOPIC_REVISION with --operation")
                revision = self.view("knowledge_wiki", target, emit=False)["topic_revision"]
            result = self.command("wiki.update", target, args, {"topic_revision": revision},
                                  operation=self.operation_of())
            self.out.plain(f"Saved schedule for {result['wiki_id']}")
            return
        if options.wiki_action == "build":
            return self._build_wiki(target)
        if self.options.wiki_action == "show":
            wiki = self.view("knowledge_wiki", target)["wiki"]
            self.out.plain(f"{wiki['id']} · {wiki['name']} · {wiki['purpose']}")
            if wiki["approve_first"]:
                self.out.plain(f"Recording: ask first · Offer with `know propose {wiki['id']} {wiki['topic_id']} …`. "
                               "If proposed, a person records the offer.")
                self.out.plain("For `--message`, use the source message's topic in this outcome.")
            else:
                self.out.plain("Recording: the keeper records directly")
                self.out.plain(f"Use `know add {wiki['topic_id']} …` then `fact place FACT …` for sourced facts.")
            self._show_wiki_schedule(wiki)
            if wiki["keeps"]:
                self.out.plain(wiki["keeps"])
            return
        if self.options.wiki_action == "check":
            if options.wiki_id.startswith("kp-"):
                return self._check_wiki_page(options.wiki_id, options.check_wiki_id)
            if options.check_wiki_id is not None:
                self.refuse("INVALID_ARGUMENT", "Use --wiki when checking a page")
            return self._check_wiki(target)
        if self.options.wiki_action == "tell":
            args = {"finish_setup": True} if self.options.finish_setup else {}
            result = self.command("wiki.tell_keeper", target, args, operation=self.operation_of())
            receipt = result["keeper_tell"]
            if receipt:
                words = "Told" if result["changed"] else "Already told"
                self.out.plain(f"{words} {receipt['keeper_id']} about {result['wiki_id']} · {receipt['message_id']}")
            else:
                self.out.plain(f"No available keeper to tell about {result['wiki_id']}")
            return
        result = self.command("wiki.ran", target, {}, operation=self.operation_of())
        self.out.plain(f"Recorded run for {result['wiki_id']}")
        # Replaying a run recorded before counts were added has no nudge.
        remaining = result.get("open_questions")
        if remaining:
            self.out.plain("1 opening question still has no answer" if remaining == 1 else
                           f"{remaining} opening questions still have no answer")

    def _show_wiki_schedule(self, wiki):
        schedule = wiki.get("schedule")
        if not schedule:
            self.out.plain(f"Schedule · {wiki['cadence'] or 'unscheduled'}")
            return
        zone = ZoneInfo(schedule["timezone"])
        days = ", ".join(("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")[day - 1]
                         for day in schedule.get("days", []))
        aim = "ready by" if schedule["aim"] == "ready" else "starts at"
        cadence = wiki["cadence"] or "nightly"
        if days:
            cadence += " " + days
        self.out.plain(f"Schedule · {cadence} · {aim} {schedule['at']} {zone.key}")
        if wiki["next_due_ms"] is not None:
            start = datetime.fromtimestamp(wiki["next_due_ms"] / 1000, zone)
            line = f"Next · starts {start:%Y-%m-%d %H:%M %Z}"
            if wiki["ready_by_ms"] is not None:
                ready = datetime.fromtimestamp(wiki["ready_by_ms"] / 1000, zone)
                line += f" · ready by {ready:%Y-%m-%d %H:%M %Z}"
            self.out.plain(line)

    def _build_wiki(self, target):
        spec = self.json_input(self.options.file, MAX_BYTES,
                               "Wiki build accepts at most 256 KiB. Split the file by page.")
        try:
            args = build_args(spec, parse_date=iso_day)
        except Refusal as error:
            self.refuse(error.code, error.message)
        result = self.command("wiki.build", target, args, operation=self.operation_of())
        for page in result["pages"]:
            verb = "Created" if page["created"] else "Reused"
            notes = "updated" if page["notes_changed"] else "unchanged"
            self.out.plain(f"{verb} {page['name']} ({page['page_id']}) · views set {page['views_set']} · "
                           f"facts {page['facts_added']} added, {page['facts_kept']} kept · "
                           f"tasks {page['tasks_added']} added, {page['tasks_kept']} kept · Notes {notes}")
        totals = result["totals"]
        counts = [f"{totals[key]} {key[:-1] if totals[key] == 1 else key}" for key in ("pages", "facts", "tasks")]
        self.out.plain("Wiki total · " + " · ".join(counts) + f" · {totals['proposed']} waiting in Proposed")

    def _check_wiki(self, target):
        result = self.view("knowledge_wiki_check", target)
        opening = result["opening_answer"]
        if result["purpose"] != "learns":
            self.out.plain("The opening answer check applies to Research Wikis.")
        elif opening is None:
            self.out.plain("No opening question recorded.")
        elif opening["fact_id"] is None:
            self.out.plain(f"Opening question {opening['question_id']} has no recorded answer.")
        else:
            length, limit = opening["first_line_characters"], opening["limit"]
            self.out.plain(f"Opening answer {opening['fact_id']} · first line {length} characters · limit {limit}")
            if not opening["fits"]:
                self.out.plain("Put the one-sentence answer on the first line, details below.")

    def _check_wiki_page(self, page_id, wiki_id):
        target = {"page_id": page_id}
        if wiki_id is not None:
            target["wiki_id"] = wiki_id
        header = self.view("knowledge_page", dict(target, limit=1), emit=False)
        page = header["page"]
        wiki = (self.view("knowledge_wiki_contents", {"wiki_id": wiki_id, "limit": 1}, emit=False)["wiki"]
                if wiki_id is not None else self._wiki_for_check(page))
        if wiki is None:
            self.refuse("INVALID_ARGUMENT", "Choose a page that belongs to a Wiki, or give --wiki WIKI for a linked page.")
        target["wiki_id"] = wiki["id"]
        facts = self.pages("knowledge_page", target, emit=False)
        questions = (self._wiki_opening_questions(wiki["id"])
                     if wiki["purpose"] == "learns" and wiki["home_page_id"] == page_id else None)
        counts = page_quality_counts(facts, wiki, questions)
        self.out.raw({"instance_id": header["instance_id"], "page_id": page_id,
                      "wiki_id": wiki["id"], "counts": counts})
        self.out.plain(f"{page['name']} · {page_id}")
        for key, count in counts.items():
            self.out.plain(f"{FINDINGS[key]} · {count}")

    def _wiki_for_check(self, page):
        matches = []
        for wiki in self.pages("knowledge_wikis", {"topic_id": page["topic_id"]}, emit=False):
            args = {"wiki_id": wiki["id"]}
            while True:
                contents = self.view("knowledge_wiki_contents", args, emit=False)
                if any(item["id"] == page["id"] for item in contents["items"]):
                    matches.append(contents["wiki"])
                    break
                if contents["next_cursor"] is None:
                    break
                args["cursor"] = contents["next_cursor"]
        if len(matches) > 1:
            self.refuse("INVALID_ARGUMENT", "This page belongs to several Wikis. Choose one with --wiki WIKI.")
        return matches[0] if matches else None

    def _wiki_opening_questions(self, wiki_id):
        section = "open_questions"
        args = {"wiki_id": wiki_id, "section": section}
        while True:
            research = self.view("knowledge_research", args, emit=False)
            yield from research[section]
            cursor = research["next_cursor"][section]
            if cursor is None:
                return
            if cursor == args.get("cursor"):
                self.refuse("VIEW_TOO_LARGE", "An opening question could not fit in a page of results.")
            args["cursor"] = cursor

    def _wiki_more(self, cursor, section=None):
        if cursor is not None:
            continuation = f"--section {section} " if section else ""
            self.out.plain("More · " + continuation + "--cursor " + quote(_json(cursor)))

    def _list_outcome_wikis(self, workspace_id, paging):
        args = dict(paging, workspace_id=workspace_id)
        while True:
            page = self.view("outcome_knowledge_wikis", args, emit=False)
            # The outcome cards give the effective keeper, but only the Wiki
            # settings say whether an agent must offer changes for approval.
            for item in page["items"]:
                settings = self.view("knowledge_wiki", {"wiki_id": item["id"]}, emit=False)
                item["approve_first"] = settings["wiki"]["approve_first"]
            self.out.raw(page)
            if not page["items"]:
                self.out.plain("No more Wikis." if "cursor" in args else f"No Wikis in {workspace_id}.")
            for item in page["items"]:
                keeper = item["keeper"]
                who = f"Keeper {keeper['name']} ({keeper['id']})" if keeper else "No available keeper"
                mode = "Ask before recording" if item["approve_first"] else "Direct recording"
                self.out.plain(f"{item['id']} · {item['name']} · Topic {item['topic_id']} · {who} · {mode}")
            cursor = page["next_cursor"]
            if paging or cursor is None:
                return self._wiki_more(cursor)
            args["cursor"] = cursor

    def _read_keeper_wiki(self):
        options = self.options
        args = {key: getattr(options, key) for key in ("limit", "cursor") if getattr(options, key) is not None}
        action = options.wiki_action
        if action == "mine":
            if options.section is not None:
                args["section"] = options.section
            result = self.view("knowledge_kept", args)
            if "wikis" in result:
                self.out.plain("Wikis I keep")
                for wiki in result["wikis"]["items"]:
                    self.out.plain(f"  {wiki['id']} · {wiki['name']} · {wiki['purpose']} · "
                                   f"{wiki['workspace_id']} / {wiki['topic_id']} · {wiki['cadence'] or 'cadence unset'}")
                    if wiki["keeps"]:
                        self.out.plain("    " + wiki["keeps"])
                    if wiki["last_run_ms"] is not None:
                        self.out.plain(f"    Last run · {wiki['last_run_ms']} ms since epoch")
                self._wiki_more(result["wikis"]["next_cursor"], "wikis")
            if "topics" in result:
                self.out.plain("Topics I read")
                for topic in result["topics"]["items"]:
                    self.out.plain(f"  {topic['topic_id']} · {topic['title']} · {topic['mode']} · {topic['workspace_id']}")
                self._wiki_more(result["topics"]["next_cursor"], "topics")
            return
        args["wiki_id"] = options.wiki_id
        if action == "contents":
            result = self.view("knowledge_wiki_contents", args)
            self.out.plain(f"{result['wiki']['name']} · Contents")
            for page in result["items"]:
                self.out.plain(f"  {page['id']} · {page['name']} · {page['kind']}")
        else:
            args["set_aside"] = options.set_aside
            result = self.view("knowledge_proposed", args)
            queue = "Set aside" if options.set_aside else "Proposed"
            self.out.plain(f"{queue} · {result['count']} offers" if result["count"] is not None else queue)
            for group in result["groups"]:
                for fact in group["facts"]:
                    kind = "task" if "task" in fact else fact.get("kind", "fact")
                    self.out.plain(f"  {fact['fact_id']} · {kind} · {fact['subject']}")
                    destination = fact["page_id"] or fact.get("new_page", {}).get("name")
                    if destination is not None:
                        self.out.plain(f"    {destination} · {fact['section']} · {fact['field']}")
                    self.out.plain(f"    {fact['words']}")
                    reason = fact["aside_reason"] or fact["why"]
                    if reason:
                        self.out.plain(f"    {reason}")
        self._wiki_more(result["next_cursor"])

    def _proposal_notebook_source(self, item_id, words):
        # Read through the bound store without emitting the full note in --json.
        saved = self.store.view(self.actor, "memory_current", {"item_id": item_id})
        if "error" in saved:
            self.out.raw(saved)
            self.fail(saved["error"])
        if saved["draft"] or saved["withheld"] or saved["deleted"]:
            self.refuse("FORBIDDEN", "Choose a readable published Notebook page")
        body = saved["body"]
        start = body.find(words)
        if start == -1 or body.find(words, start + 1) != -1:
            self.refuse("INVALID_ARGUMENT", "The exact --quote must appear once in the saved Notebook page")
        line_ends = list(accumulate(len(line) for line in body.splitlines(keepends=True)))
        return {"kind": "page", "ref": item_id, "revision": saved["source_ref"]["revision"],
                "line_start": bisect_right(line_ends, start) + 1,
                "line_end": bisect_right(line_ends, start + len(words) - 1) + 1}

    def _wiki_date_ms(self):
        # The top-level argument parser hides diagnostics that could echo private input.
        if self.options.date is None:
            return getattr(self.options, "date_ms", None)
        try:
            return iso_day(self.options.date)
        except ArgumentTypeError as error:
            self.refuse("INVALID_ARGUMENT", str(error))

    def _proposal_command(self):
        options = self.options
        date_ms = self._wiki_date_ms()
        args = {"why": options.why}
        if options.move is not None:
            if options.subject is not None or options.text is not None:
                self.refuse("INVALID_ARGUMENT", "A move takes the original fact's subject and words")
            args.update(kind="move", move={"fact_id": options.move})
        else:
            if options.subject is None or options.text is None:
                self.refuse("INVALID_ARGUMENT", "Give --subject and --words (or --words - for stdin)")
            args.update(kind="question" if options.question else "fact", subject=options.subject, words=self.text())
        if (options.new_page is None) != (options.page_kind is None):
            self.refuse("INVALID_ARGUMENT", "Use --new-page and --page-kind together")
        if options.page is not None or options.new_page is not None:
            if options.field is None or options.section is None:
                self.refuse("INVALID_ARGUMENT", "Give --field and --section for the destination page")
            placement = {"field": options.field, "section": options.section}
            if options.page is not None:
                placement["page_id"] = options.page
            else:
                placement["new_page"] = {"name": options.new_page, "kind": options.page_kind}
            if options.value is not None:
                placement["value"] = options.value
            args["placement"] = placement
        elif any(value is not None for value in (options.field, options.section, options.value)):
            self.refuse("INVALID_ARGUMENT", "Choose --page or --new-page for a placement")
        if options.task or options.owner is not None:
            args["task"] = {key: value for key, value in (("date_ms", date_ms), ("owner_id", options.owner))
                            if value is not None}
        elif date_ms is not None:
            args["date_ms"] = date_ms
        if options.answers is not None:
            args["answers"] = {"fact_id": options.answers}
        if options.aside is not None:
            args["aside"] = options.aside
        operation = self.operation_of()
        if options.note is not None:
            if options.quote is None or not options.quote.strip():
                self.refuse("INVALID_ARGUMENT", "Use --note with a nonblank --quote")
            args["source"] = self._proposal_notebook_source(options.note, options.quote)
        else:
            if options.quote is not None:
                self.refuse("INVALID_ARGUMENT", "--quote takes a Notebook passage with --note")
            args["source"] = {"kind": "message", "ref": options.message}
        result = self.command("knowledge.propose", {"wiki_id": options.wiki_id, "topic_id": options.topic_id},
                              args, operation=operation)
        self.out.plain(f"{result['fact_id']} · {result['state']} · revision {result['fact_revision']}")

    def do_know(self):
        options = self.options
        action = options.knowledge_action
        if action == "search":
            return self._recall_knowledge()
        if action == "research":
            return self._read_research_wiki()
        if action == "propose":
            return self._proposal_command()
        if action == "questions":
            result = self.command("knowledge.wiki_questions", {"wiki_id": options.wiki_id},
                                  {"questions": options.question}, operation=self.operation_of())
            for fact in result["facts"]:
                self.out.plain(f"Added question {fact['fact_id']} on {result['home_page_id']}")
            return
        if action == "link":
            return self._link_knowledge()
        if action == "add":
            target, expected = {"topic_id": options.topic_id}, None
        else:
            target = {"fact_id": options.fact_id}
            expected = {"fact_revision": options.expected}
        args = {}
        if action != "retire":
            try:
                sources = json.loads(options.sources)
            except ValueError:
                self.refuse("INVALID_ARGUMENT", "--sources takes a JSON array of source pointers")
            args = {"subject": options.subject, "words": self.text(), "sources": sources}
            if action == "add" and options.answers is not None:
                args["answers"] = options.answers
            for key in ("kind", "dossier_id", "unchecked"):
                value = getattr(options, key)
                if value is not None:
                    args[key] = value
        result = self.command("knowledge." + action, target, args, expected, operation=self.operation_of())
        self.out.plain("%s %s revision %d" % (
            {"add": "Added", "supersede": "Replacement", "retire": "Retired"}[action],
            result["fact_id"], result["fact_revision"]))

    def _read_research_wiki(self):
        request = {"wiki_id": self.options.wiki_id}
        if self.options.section is not None:
            request["section"] = self.options.section
        if self.options.cursor is not None:
            request["cursor"] = self.options.cursor
        home = self.view("knowledge_research", request)
        if "header" in home:
            header = home["header"]
            self.out.plain(f"{home['wiki_id']} · keeper {header['keeper_id'] or 'unset'} · "
                           f"{header['cadence'] or 'cadence unset'} · {header['recorded_last_week']} facts this week")
            if home["home_page_id"]:
                self.out.plain(f"Home · {home['home_page_id']}")
            counts = header["question_counts"]
            self.out.plain(f"{counts['answered']} of {counts['total']} opening questions answered")
            researcher = header["research_agent_name"]
            if researcher:
                self.out.plain(f"Research agent · {researcher} ({header['research_agent_id']})")
            if header["approve_first"]:
                self.out.plain("Approval required before recording")
            last_run = header["last_run_ms"]
            if last_run:
                self.out.plain(f"Last run · {datetime.fromtimestamp(last_run / 1000, timezone.utc).isoformat()}")
        for key, title in (("open_questions", "Open questions"), ("frontier", "Frontier"),
                           ("concepts", "What we know"), ("reading_list", "Reading list")):
            if key not in home:
                continue
            self.out.plain(title)
            for item in home[key]:
                self.out.plain(f"  {item['id']} · {item.get('subject', item.get('name'))}")
                for field in ("status", "words", "why", "year", "summary"):
                    if item.get(field):
                        self.out.plain(f"    {field.replace('_', ' ')} · {item[field]}")
                if item.get("find_out"):
                    self.out.plain(f"    Find out · {item['find_out']['id']}")
                answer = item.get("answer")
                if answer is not None:
                    self.out.plain(f"    Answer {answer['id']} · {answer['words']}")
                    for source in answer["sources"]:
                        carrier = source.get("source_ref")
                        via = f" via {carrier['id']}" if carrier else ""
                        self.out.plain(f"      {source['number']}. {source['kind']} · {source['ref']}{via}")
            if home["partial"][key]:
                cursor = quote(_json(home["next_cursor"][key]))
                self.out.plain(f"  More · --section {key} --cursor {cursor}")

    def _link_knowledge(self):
        options = self.options
        target = {"fact_id": options.fact_id}
        expected = options.expected
        if expected is None:
            fact = self.store.view(self.actor, "knowledge_fact", target)
            if "error" in fact:
                self.fail(fact["error"])
            expected = fact["fact"]["fact_revision"]
        if options.answers is not None:
            rel, kind, target_id = "answers", "fact", options.answers
        else:
            rel, kind, target_id = "find_out", "dossier", options.find_out
        result = self.command("knowledge.link", target, {
            "rel": rel, "target_kind": kind, "target_id": target_id, "linked": not options.off,
        }, {"fact_revision": expected}, operation=self.operation_of())
        self.out.plain(f"{result['fact_id']} revision {result['fact_revision']}")

    def _recall_knowledge(self):
        args = {key: getattr(self.options, key) for key in ("query", "workspace_id", "everywhere", "limit")
                if getattr(self.options, key) is not None}
        self.command("knowledge.recall", {}, args, operation=self.operation_of())
        result = self.read_back("knowledge_recall", {"operation_id": self.operation},
                                {"what": "Knowledge recall was recorded", "kind": "knowledge.recall",
                                 "it": "the recall"},
                                "read knowledge_recall with the saved operation_id")
        for item in result["items"]:
            self.out.plain("%s revision %d · %s · %s" % (
                item["id"], item["revision"], item["workspace_id"], item["subject"]))
            self.out.plain("  " + item["words"])
        if not result["items"]:
            self.out.plain("No matching current facts.")
        if result["partial"]:
            self.out.plain("Partial results. Narrow the query or scope for a smaller recall.")

    def do_page(self):
        options = self.options
        action = options.wiki_page_action
        if action == "picture":
            return self._write_page_picture()
        if action == "view":
            return self._wiki_page_view()
        if action == "show":
            args = {"page_id": options.page_id, "history": options.history, "sources": True}
            for key in ("cursor", "limit"):
                if getattr(options, key) is not None:
                    args[key] = getattr(options, key)
            answer = self.view("knowledge_page", args)
            page = answer["page"]
            self.out.plain("%s · %s (%s, %s)" % (page["id"], page["name"], page["kind"], page["state"]))
            if answer.get("picture"):
                picture = answer["picture"]
                self.out.plain(f"{picture['noun'].capitalize()} · {picture['alt']}")
            for fact in answer["items"]:
                section = fact["section"] or "About"
                field = fact["field"] or ("Task" if fact["kind"] == "task" else "Fact")
                value = fact["words"] if fact["value"] is None else fact["value"]
                source = fact["source"]
                attribution = f"{source['kind']} {source['ref']}" if source else "No readable source"
                if source and source.get("label"):
                    attribution += f" ({source['label']})"
                if source and "revision" in source:
                    attribution += f" revision {source['revision']}"
                if source and "line_start" in source:
                    attribution += f" lines {source['line_start']}–{source['line_end']}"
                self.out.plain(f"{fact['fact_id']} · {field} · {value}")
                self.out.plain(f"  {section} · {shown_day(fact['date_ms'])} · {attribution}")
            if answer["next_cursor"] is not None:
                more = " more" if options.cursor is not None else ""
                cursor = quote(_json(answer["next_cursor"]))
                self.out.plain(f"Showing {len(answer['items'])}{more} of {answer['total_count']}. "
                               f"Continue with --cursor {cursor}")
            return
        if action == "duplicates":
            args = {"workspace_id": options.workspace_id, "name": options.name}
            if options.limit is not None:
                args["limit"] = options.limit
            answer = self.view("knowledge_page_duplicates", args)
            for page in answer["pages"]:
                self.out.plain("%s · %s (%s)" % (page["id"], page["name"], page["state"]))
            for fact in answer["facts"]:
                self.out.plain("%s · %s" % (fact["fact_id"], fact["words"]))
            if answer["partial"]:
                self.out.plain("Partial results.")
            return
        if action == "kinds":
            args = {"workspace_id": options.workspace_id}
            for key in ("cursor", "limit"):
                if getattr(options, key) is not None:
                    args[key] = getattr(options, key)
            answer = self.view("knowledge_page_kinds", args)
            for kind in answer["items"]:
                self.out.plain(kind)
            if answer["next_cursor"] is not None:
                self.out.plain("More kinds with --cursor " + _json(answer["next_cursor"]))
            return
        if action == "new":
            if options.wiki_id is not None:
                args = {"name": options.name, "kind": options.kind, "allow_duplicate": False,
                        "instructions": "", "attachments": [], "photo_ref": None}
                result = self.command("knowledge.wiki_page_create", {"wiki_id": options.wiki_id}, args,
                                      operation=self.operation_of())
                self.out.plain(f"Added {result['page_id']} to Wiki {result['wiki_id']} Contents")
                return
            target = {"topic_id": options.topic_id}
            args = {"name": options.name, "kind": options.kind}
        else:
            target = {"page_id": options.page_id}
            args = {}
            if action == "rename":
                args["name"] = options.name
            elif action == "done":
                args["done"] = not options.clear
        kind = "knowledge.page_" + ("create" if action == "new" else action)
        result = self.command(kind, target, args, operation=self.operation_of())
        self.out.plain("%s %s" % ("Saved" if result["changed"] else "Already current", result["page_id"]))
        if action == "new" and not self.out.as_json:
            try:
                wikis = self.store.view(self.actor, "knowledge_wikis", {"topic_id": options.topic_id, "limit": 1})
            except (StoreError, OSError):
                return
            if wikis.get("items"):
                self.out.warning("This topic has a Wiki. The saved page is topic-only. "
                                 "Use page new --wiki WIKI to put a page in Wiki Contents.")

    def _wiki_page_view(self):
        options = self.options
        target = {"page_id": options.page_id}
        read = dict(target, section=options.section, settings_only=True)
        if options.kind != "chart" and (options.chart_field is not None or options.expected_unit is not None):
            self.refuse("INVALID_ARGUMENT", "Use --field and --expected-unit with --kind chart")
        if options.kind is None:
            if any(getattr(options, key) is not None for key in ("rows", "columns")):
                self.refuse("INVALID_ARGUMENT", "Use --kind when setting view options")
            if options.wiki_id is not None:
                read = dict(target, section=options.section, wiki_id=options.wiki_id)
                for key in ("cursor", "limit"):
                    value = getattr(options, key)
                    if value is not None:
                        read[key] = value
            elif options.cursor is not None or options.limit is not None:
                self.refuse("INVALID_ARGUMENT", "Use --wiki when reading view rows")
            answer = self.view("knowledge_page_view", read)
        else:
            if any(getattr(options, key) is not None for key in ("wiki_id", "cursor", "limit")):
                self.refuse("INVALID_ARGUMENT", "Use --wiki, --cursor and --limit when reading view rows")
            args = {"section": options.section, "kind": options.kind}
            if options.kind == "chart":
                if options.chart_field is None or options.expected_unit is None:
                    self.refuse("INVALID_ARGUMENT", "Give --field and --expected-unit for a Chart")
                args.update(filter={"field": options.chart_field}, expected_unit=options.expected_unit)
            if options.rows is not None or options.columns is not None:
                if options.kind != "table":
                    self.refuse("INVALID_ARGUMENT", "Use --rows and --column with --kind table")
                if options.rows is not None:
                    args["rows"] = options.rows
                if options.columns is not None:
                    args["columns"] = options.columns
            result = self.command("knowledge.page_view_set", target, args,
                                  {"view_revision": options.expected}, operation=self.operation_of())
            recorded = {"what": f"Saved {result['section']}", "kind": "knowledge.page_view_set", "it": "the view"}
            command = f"read page view {quote(options.page_id)} --section {quote(options.section)}"
            answer = self.read_back("knowledge_page_view", read, recorded, command)
            saved = result["view"]["view_revision"]
            observed = answer["view"]["view_revision"] if answer["view"] else 0
            if saved != observed:
                self.out.plain(f"The saved operation returned revision {saved}. The setting has changed since then.")
        setting = answer["view"]
        if setting is None:
            self.out.plain(f"{answer['section']} · No saved view · revision 0")
        else:
            self.out.plain(f"{answer['section']} · {setting['kind']} · revision {setting['view_revision']}")
            if setting["kind"] == "chart":
                unit = setting["expected_unit"] or "unitless"
                self.out.plain(f"Field {setting['filter']['field']} · Unit {unit}")
        for fact in answer["items"]:
            self.out.plain(_json(fact))
        self._wiki_more(answer["next_cursor"])

    def _write_page_picture(self):
        options = self.options
        target = {"page_id": options.page_id}
        if options.wiki_id is not None:
            target["wiki_id"] = options.wiki_id
        args = {key: getattr(options, key) for key in ("message_id", "media_id", "alt", "noun", "pins", "legend", "source")
                if getattr(options, key) is not None}
        if options.remove and args:
            self.refuse("INVALID_ARGUMENT", "--remove does not take picture details")
        if not options.remove:
            if not {"message_id", "media_id", "alt"} <= args.keys():
                self.refuse("INVALID_ARGUMENT", "Give --message, --file and --alt for the Wiki picture")
            args.setdefault("pins", [])
        operation = self.operation_of()
        revision = options.expected
        if revision is None:
            if operation is not None:
                self.refuse("INVALID_ARGUMENT", "Use --expected with --operation so a repeat uses the same revision")
            current = self.view("knowledge_page", dict(target, limit=1))
            revision = current.get("picture_revision", 0)
        action = "remove" if options.remove else "set"
        result = self.command("knowledge.page_picture_" + action, target, args,
                              {"picture_revision": revision}, operation=operation)
        status = "Removed" if options.remove else "Offered" if result.get("offered") else "Saved"
        if not result["changed"]:
            status = "Already current"
        self.out.plain(f"{status} {result['page_id']} · picture revision {result['picture_revision']}")

    def do_fact(self):
        options = self.options
        args = {"page_id": options.page_id, "field": options.field, "section": options.section}
        if options.replace:
            args["replace"] = True
        if options.cardinality is not None:
            args["cardinality"] = options.cardinality
        if options.value is not None or options.clear_value:
            args["value"] = options.value
        date_ms = self._wiki_date_ms()
        if date_ms is not None:
            args["date_ms"] = date_ms
        result = self.command("knowledge.place", {"fact_id": options.fact_id}, args,
                              {"fact_revision": options.expected}, operation=self.operation_of())
        self.out.plain("%s %s revision %d" % ("Placed" if result["changed"] else "Already placed",
                                              result["fact_id"], result["fact_revision"]))
        for old in result.get("displaced", ()):
            self.out.plain(f"Replaced {old['subject']}: {old['words']}")

    def do_task(self):
        options = self.options
        date_ms = self._wiki_date_ms()
        args = dict(section=options.section, subject=options.subject, words=self.text(), sources=options.sources)
        for name, value in (("date_ms", date_ms), ("from_name", options.from_name), ("owner_id", options.owner_id)):
            if value is not None:
                args[name] = value
        result = self.command("knowledge.task_add", {"page_id": options.page_id}, args,
                              operation=self.operation_of())
        self.out.plain(f"Added {result['fact_id']} revision {result['fact_revision']}")
        if result.get("from_name"):
            self.out.plain(f"  From · {result['from_name']}")
