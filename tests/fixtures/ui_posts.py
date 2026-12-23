"""Post fields for the browser fixture's whole_topic control."""


def whole_topic_fields(request, sender, actors):
    """Pass through post_args, supplying the one-off choice for synthetic agent replies."""
    fields = dict(request.get("post_args") or {}, body=request["body"])
    # Positive setup for unlabelled replies in long synthetic dossiers.
    # Preserve explicit exchange choices, including invalid combinations.
    if (fields.get("reply_to") and not fields.get("whisper")
            and any(a["id"] == sender and a["kind"] == "agent" for a in actors)
            and ("reply_passage" in fields or "reply_without_quote" in fields)
            and not {"exchange", "no_exchange", "continues"}.intersection(fields)):
        fields["no_exchange"] = "Exercise an unlabelled fixture reply."
    return fields
