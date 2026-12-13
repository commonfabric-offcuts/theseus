from __future__ import annotations

import json


def register(verb):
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

    wiki = verb("wiki").add_subparsers(dest="wiki_action", required=True)
    wiki.add_parser("show").add_argument("wiki_id")
    ran = wiki.add_parser("ran")
    ran.add_argument("wiki_id")
    ran.add_argument("--operation")


class KnowledgeVerbs:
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
