from __future__ import annotations


def archive_for(request, store, command, reader):
    """Send the agent's Archive or Done command at the current request revision."""
    sender, request_id = request["sender"], request["request_id"]
    source = store.view(sender, "source", {"source_ref": {"kind": "message", "id": request_id}})
    args = {"request_id": request_id}
    if "done" in request:
        args["done"] = request["done"]
    return command("stack.archive_for", request["operation_id"], args,
                   {"message_id": request["root"], "reader_id": reader},
                   {"request_revision": source["revision"]}, sender=sender, refusable=True)
