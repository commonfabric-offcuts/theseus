from __future__ import annotations

import json
from datetime import datetime, timezone
from shlex import quote

from .contract import _json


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

    wiki = verb("wiki").add_subparsers(dest="wiki_action", required=True)
    wiki.add_parser("show").add_argument("wiki_id")
    ran = wiki.add_parser("ran")
    ran.add_argument("wiki_id")
    ran.add_argument("--operation")


    pages = verb("page").add_subparsers(dest="wiki_page_action", required=True)
    new = pages.add_parser("new")
    new.add_argument("topic_id")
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
    value = place.add_mutually_exclusive_group()
    value.add_argument("--value")
    value.add_argument("--clear-value", action="store_true")
    place.add_argument("--cardinality", choices=("one", "many"))
    place.add_argument("--expected", type=int, required=True)
    place.add_argument("--operation")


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
        target = {"wiki_id": self.options.wiki_id}
        if self.options.wiki_action == "show":
            wiki = self.view("knowledge_wiki", target)["wiki"]
            self.out.plain(f"{wiki['id']} · {wiki['name']} · {wiki['purpose']}")
            if wiki["keeps"]:
                self.out.plain(wiki["keeps"])
            return
        result = self.command("wiki.ran", target, {}, operation=self.operation_of())
        self.out.plain(f"Recorded run for {result['wiki_id']}")

    def do_know(self):
        options = self.options
        action = options.knowledge_action
        if action == "search":
            return self._recall_knowledge()
        if action == "research":
            return self._read_research_wiki()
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
        if action == "show":
            args = {"page_id": options.page_id, "history": options.history}
            for key in ("cursor", "limit"):
                if getattr(options, key) is not None:
                    args[key] = getattr(options, key)
            answer = self.view("knowledge_page", args)
            page = answer["page"]
            self.out.plain("%s · %s (%s, %s)" % (page["id"], page["name"], page["kind"], page["state"]))
            for fact in answer["items"]:
                self.out.plain("%s · %s · %s" % (fact["fact_id"], fact["field"],
                                                fact["words"] if fact["value"] is None else fact["value"]))
            if answer["next_cursor"] is not None:
                self.out.plain("More values with --cursor " + _json(answer["next_cursor"]))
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

    def do_fact(self):
        options = self.options
        args = {"page_id": options.page_id, "field": options.field, "section": options.section}
        if options.cardinality is not None:
            args["cardinality"] = options.cardinality
        if options.value is not None or options.clear_value:
            args["value"] = options.value
        result = self.command("knowledge.place", {"fact_id": options.fact_id}, args,
                              {"fact_revision": options.expected}, operation=self.operation_of())
        self.out.plain("%s %s revision %d" % ("Placed" if result["changed"] else "Already placed",
                                              result["fact_id"], result["fact_revision"]))
