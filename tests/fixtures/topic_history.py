from __future__ import annotations

from contextlib import nullcontext
from unittest.mock import patch


def navigation_topics(request, command, actor):
    # Isolated fixture setup through real creation commands; each topic
    # in w1, or in the outcome its "workspace_id" names.
    created = []
    at_ms = request.get("at_ms")
    for item in request["topics"]:
        sender = item.get("sender", actor)
        topic_id, workspace = item["id"], item.get("workspace_id", "w1")
        prefix = "navigation-" + topic_id
        draft_id = prefix + "-draft"
        command("draft.save", prefix + "-save", {
            "source_ref": {"kind": "new_topic", "id": prefix, "workspace_id": workspace},
            "topic_id": topic_id, "generation": prefix + "-generation", "body": "Fixture conversation " + topic_id,
            "opening": {"workspace_id": workspace, "title": item["title"], "participants": item.get("participants", [])}},
            {"draft_id": draft_id}, {"draft_revision": 0}, sender=sender)
        command("submission.prepare", prefix + "-prepare", {
            "draft_id": draft_id, "submission_id": prefix + "-submission", "send_operation_id": prefix + "-send"},
            {"topic_id": topic_id}, {"draft_revision": 1}, sender=sender)
        clock = nullcontext() if at_ms is None else patch("aim_next.conversation._now_ms", return_value=at_ms)
        with clock:
            created.append(command("topic.create_and_send", prefix + "-send",
                                   {"submission_id": prefix + "-submission"}, {"topic_id": topic_id}, sender=sender))
    return created


def archive_history(request, command, path):
    from fixtures.scale_1250 import construction_batch

    # Use real posts, batching fixture construction only. The opening
    # and two subsequent Asks bring this to 657 dossiers / 4298 messages.
    target = {"topic_id": request["topic_id"]}
    with construction_batch(path):
        for n in range(654):
            root_id = command("message.post", "trail-%d" % n,
                              {"body": "Trail report %d" % n}, target)["result"]["message_id"]
            for i in range(6 if n < 371 else 5):
                command("message.post", "trail-%d-%d" % (n, i),
                        {"body": "Field note %d" % i, "reply_to": root_id}, target)
    return True
