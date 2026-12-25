from __future__ import annotations

"""Agent commands for an outcome's shared folders."""


def register(verb, parser_class):
    folder = verb("folder", trailing_options=False)
    actions = folder.add_subparsers(dest="folder_verb", parser_class=parser_class)
    actions.required = True

    def action(name):
        parser = actions.add_parser(name, add_help=False)
        parser.add_argument("outcome")
        parser.add_argument("--operation")
        parser.add_argument("--json", dest="json_after", action="store_true")
        parser.add_argument("--outbox", dest="outbox_after")
        return parser

    new = action("new")
    new.add_argument("name")
    new.add_argument("--parent")
    new.add_argument("--topic", action="append")

    rename = action("rename")
    rename.add_argument("folder_id")
    rename.add_argument("name")
    rename.add_argument("--expected", type=int, required=True)
    delete = action("delete")
    delete.add_argument("folder_id")
    delete.add_argument("--expected", type=int, required=True)

    move = action("move")
    move.add_argument("topic_ids", nargs="*")
    move.add_argument("--folder", dest="folder_id")
    move.add_argument("--before")
    move.add_argument("--expected", type=int)
    destination = move.add_mutually_exclusive_group(required=True)
    destination.add_argument("--to", dest="destination")
    destination.add_argument("--root", dest="destination", action="store_const", const=None)
    action("undo-move").add_argument("move_operation_id")
    for name, flag in (("alias", "--to"), ("unalias", "--from")):
        placement = action(name)
        placement.add_argument("topic_ids", nargs="+")
        placement.add_argument(flag, dest="destination", required=True)


class FolderVerbs:
    def do_folder(self):
        options = self.options
        verb = options.folder_verb
        target = {"workspace_id": options.outcome}
        operation = self.operation_of()
        if verb == "new":
            args = {"name": options.name}
            if options.parent is not None:
                args["parent_id"] = options.parent
            if options.topic is not None:
                args["topic_ids"] = options.topic
            folder = self.command("folder.create", target, args, operation=operation)["folder"]
            self.out.plain("created folder %(id)s at revision %(revision)s" % folder)
        elif verb in ("rename", "delete"):
            target["folder_id"] = options.folder_id
            args = {"name": options.name} if verb == "rename" else {}
            result = self.command("folder." + verb, target, args, {"folder_revision": options.expected},
                                  operation=operation)
            if verb == "rename":
                self.out.plain("renamed folder %(id)s at revision %(revision)s" % result["folder"])
            else:
                self.out.plain("deleted folder %(folder_id)s and moved %(topics_moved)d home topics "
                               "and %(children_moved)d child folders up" % result)
        elif verb == "undo-move":
            target["operation_id"] = options.move_operation_id
            folder = self.command("folder.move_undo", target, {}, operation=operation)["folder"]
            self.out.plain("restored folder %(id)s at revision %(revision)s" % folder)
        elif verb == "move" and options.folder_id is not None:
            if options.topic_ids or options.expected is None:
                self.refuse("INVALID_ARGUMENT", "Move one folder with --expected and no topic IDs")
            target["folder_id"] = options.folder_id
            args = {"parent_id": options.destination}
            if options.before is not None:
                args["before_id"] = options.before
            result = self.command("folder.move", target, args, {"folder_revision": options.expected}, operation=operation)
            folder = result["folder"]
            self.out.plain("moved folder %s at revision %d (Undo operation %s)" %
                           (folder["id"], folder["revision"], result["undo"]["operation_id"]))
        else:
            if verb == "move" and (not options.topic_ids or options.before is not None or options.expected is not None):
                self.refuse("INVALID_ARGUMENT", "Move topic IDs, or use --folder with the folder's revision")
            args = {"topic_ids": options.topic_ids, "dest": options.destination, "mode": verb}
            result = self.command("folder.place", target, args, operation=operation)
            self.out.plain("%s: %d topics changed, %d unchanged" % (verb, len(result["changes"]), len(result["unchanged"])))
