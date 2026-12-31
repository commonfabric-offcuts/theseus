"""Numeric Build samples in, entirely synthetic Markdown and media out."""
from __future__ import annotations

from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import stat
import struct
import zlib

# Files have fixed names. Never interpolate a sample label into a path or a message.
NAMES = {"harbor": "largest", "orchard": "long-tables", "trail": "ordinary"}
AUTHORS = {"agent": "worker", "owner": "owner", "person": "visitor", "other": "visitor"}
FIELDS = set("""whole capped chars lines longest_line table_rows code_blocks quote_lines list_lines
                links bold_runs attachments pictures attachment_bytes ask_open options edited is_reply thread""".split())
HEADER = set("label read_at messages whispers_skipped pages page_size preview_cap_chars made_up_fields rows".split())
WORDS = "A blue boat passed the marker near the green pier. The tide turned at noon. "


def check(row, first):
    if not isinstance(row, dict) or set(row) != FIELDS | {"kind", "intent", "gap_s"}:
        raise ValueError("Unexpected sample fields")
    if row["kind"] not in AUTHORS or row["intent"] not in ("ask", "tell", "none"):
        raise ValueError("Unexpected participant kind or intent")
    if any(type(row[k]) is not int or not 0 <= row[k] <= 64 * 1024 * 1024 for k in FIELDS):
        raise ValueError("A sample count is out of range")
    if any(row[k] > 1 for k in ("ask_open", "edited", "is_reply")) or row["whole"] != 1 or row["capped"]:
        raise ValueError("Incomplete shape or invalid flags")
    gap = row["gap_s"]
    if not (first and gap is None or type(gap) is int and 0 <= gap <= 31536000):
        raise ValueError("Missing or invalid interval")
    if not (row["lines"] <= row["chars"] + 1 <= 200001 and row["lines"] >= 1 and
            row["longest_line"] <= row["chars"] and row["options"] <= 4 and
            row["pictures"] <= row["attachments"] <= 32 and
            bool(row["attachments"]) == bool(row["attachment_bytes"])):
        raise ValueError("Inconsistent shape counts")
    return row


def load_sample(directory: Path, topic: str):
    name = NAMES[topic] + ".json"
    with os.fdopen(os.open(directory / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 2_000_000:
            raise ValueError("Expected a small regular JSON sample")
        data = json.loads(source.read(2_000_001))
    if (not isinstance(data, dict) or set(data) != HEADER or not isinstance(data["rows"], list)
            or not 1 <= len(data["rows"]) <= 1200 or data["messages"] != len(data["rows"])):
        raise ValueError("Unexpected sample header or message count")
    return [check(row, i == 0) for i, row in enumerate(data["rows"])]


def filler(size):
    return (WORDS * (size // len(WORDS) + 1))[:size].rstrip().ljust(size, ".")


def extend(line, count):
    if line.startswith("|"):
        return line[:-1] + filler(count) + "|"
    return line + filler(count)


def markdown(row):
    """Keep lengths and line breaks, reserving room for actual Markdown syntax."""
    size = row["chars"] - row["lines"] + 1
    tables = row["table_rows"]
    if max(tables, row["quote_lines"], row["list_lines"], row["code_blocks"]) > row["lines"]:
        raise ValueError("More structural rows than lines")
    lines = ["> "] * row["quote_lines"]
    if tables:
        lines.extend(["| Pier | Boats |", "| --- | --- |"][:tables])
        lines.extend(["| Bay | 8 |"] * (tables - 2))
    lines.extend(["- "] * row["list_lines"])
    for _ in range(row["code_blocks"]):
        lines.extend(["```", "```"])
    for _ in range(min(row["lines"] - len(lines), row["code_blocks"])):
        lines.insert(len(lines) - 1 - 3 * _, "x")
    if len(lines) > row["lines"] or sum(map(len, lines)) > size:
        raise ValueError("Not enough text for the specified Markdown")
    # Put prose before the table, and leave fences on their own lines.
    lines[row["quote_lines"]:row["quote_lines"]] = [""] * (row["lines"] - len(lines))
    slots = [i for i, line in enumerate(lines) if line not in ("```", "| --- | --- |")]
    if size and not slots:
        raise ValueError("No space for text")
    slots.sort(key=lambda i: (bool(lines[i]), len(lines[i])))
    remaining = size - sum(map(len, lines))
    if row["links"] + row["bold_runs"] > size:
        raise ValueError("Invalid inline Markdown count")
    for token, count in (("[map](#bay) ", row["links"]), ("**Bay** ", row["bold_runs"])):
        for i in range(count):
            if len(token) > remaining:
                break
            chosen = next((j for j in slots if not lines[j].startswith("|")
                           and len(lines[j]) + len(token) <= row["longest_line"]), None)
            if chosen is None:
                break
            lines[chosen] += token
            remaining -= len(token)
    if remaining:
        lead = slots[0]
        n = min(remaining, max(0, row["longest_line"] - len(lines[lead])))
        lines[lead] = extend(lines[lead], n)
        remaining -= n
        for left, i in zip(range(max(1, len(slots)-1), 0, -1), slots[1:] or slots):
            n = remaining // left
            lines[i] = extend(lines[i], n)
            remaining -= n
    return "\n".join(lines)


def picture(size, width=1, height=1):
    """Valid, RGB PNG, with an ancillary padding chunk of known length."""
    def chunk(name, payload):
        return struct.pack(">I", len(payload)) + name + payload + struct.pack(">I", zlib.crc32(name + payload))
    head = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
    tail = chunk(b"IDAT", zlib.compress((b"\0" + b"\x20\x60\x90" * width) * height)) + chunk(b"IEND", b"")
    pad = size - len(head) - len(tail)
    if pad < 12:
        raise ValueError("The picture is too small for a synthetic PNG")
    return head + chunk(b"fiLl", bytes(pad - 12)) + tail


def attachments(board, row, actor, extra_pictures=None):
    count = row["attachments"]
    size, extra = divmod(row["attachment_bytes"], count or 1)
    refs = []
    for n in range(count + (0 if extra_pictures is None else 1 + int(extra_pictures % 4 == 0))):
        length = size + int(n < extra)
        image = n < row["pictures"]
        data = picture(length) if image else b"x" * length
        mid = f"sample-{board.serial}"
        if n >= count:
            width, height = (270, 900) if (extra_pictures + n - count) % 2 else (960, 320)
            length, image = 8192, True
            data = picture(length, width, height)
            if extra_pictures % 3 == 0:
                mid = "late-" + mid
        target = {"media_id": mid}
        op = "upload-" + mid
        board.command("media.begin", {
            "name": mid + (".png" if image else ".txt"),
            "content_type": "image/png" if image else "text/plain",
            "size_bytes": length, "sha256": sha256(data).hexdigest(), "publish_operation_id": op,
        }, target, {"media_revision": 0}, actor=actor)
        receipt = board.store.publish_media(actor, {
            "v": 1, "instance_id": board.instance, "operation_id": op, "kind": "media.publish",
            "target": target, "args": {}, "expected": {"media_revision": 1, "authority": {
                k: board.binding[k] for k in ("authority_id", "authority_epoch")}},
        }, BytesIO(data))
        if receipt.get("status") != "committed" or receipt["result"]["state"] != "ready":
            raise RuntimeError("Synthetic media was not published")
        refs.append({"id": mid})
    return refs


def samples(directory, sample_only):
    for topic in NAMES:
        rows = load_sample(directory, topic)
        if topic == "orchard":
            # Measured outlier outside the supplied slice. Keep it in a
            # separate dossier so the long table can be opened independently.
            outlier = dict.fromkeys(FIELDS, 0)
            outlier.update(kind="agent", intent="none", whole=1, chars=116623,
                           lines=450, longest_line=300, table_rows=434, gap_s=40,
                           thread=max(r["thread"] for r in rows) + 1)
            rows.insert(0, outlier)
        count = len(rows) if sample_only or topic != "harbor" else 11230
        # Put the incomplete cycle first. In the opening window the newest
        # messages must match the end of the supplied sample, even at scale.
        cycles, partial = divmod(count, len(rows))
        batch = [(0, row) for row in rows[:partial]]
        start = 1 if partial else 0
        for cycle in range(start, start + cycles):
            batch.extend((cycle, row) for row in rows)
        if sum(row["attachment_bytes"] for _, row in batch) > 4 * 1024**3:
            raise ValueError("Synthetic media exceeds the per-topic budget")
        if sum(row["chars"] for _, row in batch) > 100_000_000:
            raise ValueError("Synthetic text exceeds the per-topic budget")
        yield topic, batch


def reply_text(row):
    # Core prepends the quoted reason and a blank line. Reserve that space
    # rather than charging the page for a second quote on every reply.
    other = row["lines"] - row["quote_lines"] - 2 * row["code_blocks"] - row["table_rows"] - row["list_lines"]
    if row["lines"] < 3 or other < 1 or row["chars"] < 6:
        raise ValueError("Agent reply lacks space for its provenance")
    spare = row["chars"] - row["longest_line"] - row["lines"] + 1
    n = max(1, min(row['longest_line'] - 2, spare - 2 if row['lines'] == 3 else min(20, spare - 2)))
    reason = filler(n)
    prefix = "> " + reason + "\n\n"
    body = markdown(dict(row, chars=row["chars"] - len(prefix), lines=row["lines"] - 2,
                         quote_lines=max(0, row["quote_lines"] - 1)))
    return reason, body, prefix + body


def populate(board, topic, batch, end_ms):
    from unittest.mock import patch
    from aim_next import conversation

    threads = {}
    opening = {"opening_id": topic}
    title = topic if topic != "trail" else "Trail · made-up pictures, some delayed one second"
    board.command("opening.save", {"workspace_id": "w", "topic_id": topic, "title": title,
                  "participants": ["reader", "worker", "mate", "visitor"], "body": "", "attachments": []},
                  opening, {"opening_revision": 0})
    board.command("opening.publish", {}, opening, {"opening_revision": 1})
    sent = end_ms - sum((r["gap_s"] or 0) * 1000 for _, r in batch)
    # Only construction uses a synthetic sent clock. No HTTP server exists yet.
    with patch.object(conversation, "_now_ms", lambda: sent):
        for i, (cycle, row) in enumerate(batch):
            sent += (row["gap_s"] or 0) * 1000
            actor = AUTHORS[row["kind"]]
            key = cycle, row["thread"]
            parent = threads.get(key)
            body = markdown(row)
            extra = i // 10 if topic == "trail" and i % 10 == 4 else None
            fields = {"body": body, "reply_to": parent, "attachments": attachments(board, row, actor, extra)}
            if actor == "worker":
                if parent:
                    reason, fields["body"], body = reply_text(row)
                    fields.update(reply_without_quote=reason,
                                  no_exchange="No exchange labels in the sample.")
                else:
                    fields["divergence_reason"] = "A separate field report."
                if len(body) > 600:
                    fields["long_reason"] = "Preserve the length of the field report."
            if row["intent"] != "none":
                ask = row["intent"] == "ask"
                agent_question = ask and actor == "worker" and not row["options"]
                fields.update(intent=row["intent"], addressees=["mate" if agent_question else "reader"])
                if ask and actor == "worker" and row["options"]:
                    rev = board.view("dossier_cover", {"message_id": parent})["cover_revision"] if parent else 0
                    options = ["East", "West", "North", "South"][:row["options"]]
                    fields["ask_wait"] = {"root_id": parent, "cover_revision": rev, "questions": [
                        {"actor_id": "reader", "text": "Which pier?", "options": options,
                         "default": options[0], "reason": None}]}
            if row["edited"] and body:
                fields["body"] = "Earlier field report."
            result = board.command("message.post", fields, {"topic_id": topic}, actor=actor)
            mid = board.remember(topic, body, result, parent)
            if parent is None:
                threads[key] = mid
            if row["edited"] and body:
                # The original text is not in a shape. Give the made-up
                # report a real revision while keeping the final length.
                edit = {"body": body}
                if "long_reason" in fields:
                    edit["long_reason"] = fields["long_reason"]
                board.command("message.edit", edit, {"message_id": mid}, {"message_revision": 1}, actor=actor)
            if row["intent"] == "ask" and not row["ask_open"]:
                board.command("message.resolve", {}, {"message_id": mid}, actor=actor)
            if i % 40 == 0:
                board.command("message.star", {"starred": True}, {"message_id": mid},
                              {"star_revision": 0}, actor="reader")
    return threads[key]
