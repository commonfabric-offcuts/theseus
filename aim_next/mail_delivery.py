from __future__ import annotations

import json
import re

from . import delegation
from .contract import Refusal, _json


WATCHER = "mail"
PREFIX = "mail_delivery.v1:"
REQUEST_NOTE_LIMIT = 4096
REQUEST_SUBJECT_LIMIT = 512
ATTACHMENT_BYTES = 25 * 1024 * 1024
EMAIL_ATTACHMENT_BYTES = 100 * 1024 * 1024
# Compact refs for this many files fit the mailbox cursor with its preview.
ATTACHMENT_COUNT = 1024
DOT_ATOM = r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+"
DOMAIN_LABEL = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
ADDRESS = re.compile(rf"({DOT_ATOM}(?:\.{DOT_ATOM})*)@({DOMAIN_LABEL}(?:\.{DOMAIN_LABEL})*)")


def normalized_address(value):
    if len(value) > 254:
        return None
    match = ADDRESS.fullmatch(value)
    if match is None or len(match[1]) > 64:
        return None
    local, domain = match.groups()
    domain = domain.lower()
    return (local.lower() if domain == "gmail.com" else local) + "@" + domain


def validate(actor, actor_kind, args):
    if actor != WATCHER or actor_kind != "agent" or delegation.writer_for(actor) is not None:
        raise Refusal("FORBIDDEN", "Only the bound mail watcher records delivery metadata")
    recipients = args.get("addressees")
    if (args.get("intent") != "tell" or not isinstance(recipients, list) or len(recipients) != 1
            or set(args) - {"body", "intent", "addressees", "divergence_reason", "mail_delivery", "attachments"}):
        raise Refusal("INVALID_ARGUMENT", "Mail delivery metadata belongs to an addressed watcher Tell")
    delivery = args["mail_delivery"]
    if not isinstance(delivery, dict) or set(delivery) - {"request"} != {"admission_path", "approved_from"}:
        raise Refusal("INVALID_ARGUMENT", "Mail delivery metadata needs an admission path and matched From")
    path, sender, request = delivery["admission_path"], delivery["approved_from"], delivery.get("request")
    if path == "forwarded" and sender is None and request is None:
        return dict(delivery, instruction_eligible=False)
    if path != "dmarc_allowlist" or not isinstance(sender, str) or normalized_address(sender) != sender:
        raise Refusal("INVALID_ARGUMENT", "Mail delivery metadata needs a consistent DMARC allowlist or forwarding path")
    if request is not None:
        if not isinstance(request, dict) or set(request) != {"subject", "note"}:
            raise Refusal("INVALID_ARGUMENT", "A Mail request needs a subject and note")
        subject, note = request["subject"], request["note"]
        if (not isinstance(subject, str) or not isinstance(note, str) or not (subject.strip() or note.strip())
                or len(subject) > REQUEST_SUBJECT_LIMIT or len(note) > REQUEST_NOTE_LIMIT):
            raise Refusal("INVALID_ARGUMENT", "A Mail request needs bounded subject and note text")
    return dict(delivery, instruction_eligible=request is not None)


def record(db, message_id, delivery):
    db.execute("INSERT INTO metadata (key,value) VALUES (?,?)", (PREFIX + message_id, _json(delivery)))


def add_to_read(db, actor, message_id, item):
    if (actor not in item["addressees"] or item["revision"] != 1 or item["withheld"]
            or item.get("withdrawal") or item.get("removal")):
        return
    row = db.execute("SELECT value FROM metadata WHERE key=?", (PREFIX + message_id,)).fetchone()
    if row is not None:
        item["mail_delivery"] = json.loads(row[0])
