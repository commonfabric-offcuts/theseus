#!/usr/bin/env python3
"""A standalone, standard-library client for one Theseus topic."""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import fcntl
import getpass
import hashlib
import http.client
import json
import mimetypes
import os
from pathlib import Path
import re
import sys
import tempfile
from urllib.parse import urlsplit
import uuid


MAX_FRAME = 2 * 1024 * 1024
MAX_FILE = 64 * 1024 * 1024
READ_PAGE = 20
AUTHORITY = ("authority_id", "authority_epoch")
OPERATION = re.compile(r"out-[0-9a-f]{32}\Z")
TERMINAL_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


class Unavailable(Exception):
    def __init__(self, code, message, retryable=False):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.retryable = retryable


@contextmanager
def private_output(path):
    """Reserve and publish an owner-only file beside its final destination."""
    fd, temporary = tempfile.mkstemp(prefix=".outside-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            yield stream
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def write_private(path, data):
    with private_output(path) as stream:
        stream.write(data)


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def address(url):
    parts = urlsplit(url)
    loopback = parts.hostname in ("127.0.0.1", "::1", "localhost")
    if (parts.scheme != "https" and not (parts.scheme == "http" and loopback)
            or not parts.hostname or parts.username is not None or parts.password is not None
            or parts.path not in ("", "/") or parts.query or parts.fragment):
        raise ValueError("Use the HTTPS address from the host, or an explicit loopback HTTP address for fixtures.")
    return parts


class Client:
    def __init__(self, config):
        self.config = config
        self.address = address(config["url"])

    def call(self, method, *, data=b"", **args):
        header = json_bytes(dict(args, method=method))
        if len(header) > MAX_FRAME or len(data) > MAX_FILE:
            raise ValueError("The command or attachment exceeds the server's size limit.")
        connect = http.client.HTTPSConnection if self.address.scheme == "https" else http.client.HTTPConnection
        link = connect(self.address.hostname, self.address.port, timeout=40)
        try:
            link.request("POST", "/api/agent", (len(header).to_bytes(4, "big"), header, data),
                         {"Authorization": "Bearer " + self.config["key"], "Content-Type": "application/octet-stream",
                          "Content-Length": str(4 + len(header) + len(data))})
            reply = link.getresponse()
            length = reply.read(4)
            size = int.from_bytes(length, "big")
            if len(length) != 4 or not 0 < size <= MAX_FRAME:
                raise OSError("The server's response frame is incomplete.")
            raw = reply.read(size)
            if len(raw) != size:
                raise OSError("The server's response header was cut short.")
            try:
                result = json.loads(raw)
            except (ValueError, UnicodeError) as error:
                raise OSError("The server's response header is invalid.") from error
            if not isinstance(result, dict):
                raise OSError("The server's response has no result.")
            if "refusal" in result:
                raise Unavailable(**result["refusal"])
            if reply.status != 200 or not isinstance(result.get("result"), dict):
                raise OSError(f"The server returned HTTP {reply.status} without a receipt.")
            result = result["result"]
            if method == "open_media":
                limit = result.get("size_bytes")
                if type(limit) is not int or not 0 <= limit <= MAX_FILE:
                    raise OSError("The download has no valid size.")
                blob = reply.read(limit + 1)
                if len(blob) != limit or hashlib.sha256(blob).hexdigest() != result.get("sha256"):
                    raise OSError("The downloaded file did not match its receipt.")
                return blob
            return result
        finally:
            link.close()

    def view(self, name, **args):
        result = self.call("view", name=name, args=args)
        if "error" in result:
            error = result["error"]
            raise Unavailable(error["code"], error["message"], error.get("retryable", False))
        return result

    def binding(self):
        return self.call("binding")["binding"]


def onboard(home, url, token):
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    config = {"url": url, "key": token}
    with private_output(home / "key.json") as stream:
        result = Client(config).call("exchange")
        config["key"] = result["key"]
        stream.write(json_bytes(config))
    print(f"Connected to {result['topic_id']} as {result['actor_id']}.")


def save_operation(home, client, kind, target, args, expected=None, filename=None):
    binding = client.binding()
    operation = "out-" + uuid.uuid4().hex
    directory = home / "outbox" / operation

    def command(kind, operation_id, target, args, revision):
        return {"v": 1, "instance_id": binding["instance_id"], "operation_id": operation_id, "kind": kind,
                "target": target, "args": args,
                "expected": dict(revision, authority={key: binding[key] for key in AUTHORITY})}

    steps = []
    blob = None
    if filename is not None:
        with filename.open("rb") as source:
            blob = source.read(MAX_FILE + 1)
        if len(blob) > MAX_FILE:
            raise ValueError("The attachment exceeds the server's size limit.")
        media_id = "media-" + uuid.uuid4().hex
        publish_id = "out-" + uuid.uuid4().hex
        target_media = {"media_id": media_id}
        intent = {"name": filename.name, "content_type": mimetypes.guess_type(filename.name)[0] or "application/octet-stream",
                  "size_bytes": len(blob), "sha256": hashlib.sha256(blob).hexdigest(), "publish_operation_id": publish_id}
        steps.extend([
            {"method": "command", "envelope": command("media.begin", "out-" + uuid.uuid4().hex, target_media, intent, {"media_revision": 0})},
            {"method": "publish", "envelope": command("media.publish", publish_id, target_media, {}, {"media_revision": 1})},
        ])
        args = dict(args, attachments=[{"id": media_id}])
    steps.append({"method": "command", "envelope": command(kind, operation, target, args, expected or {})})
    directory.mkdir(mode=0o700, parents=True)
    (directory / "lock").touch(mode=0o600, exist_ok=False)
    if blob is not None:
        write_private(directory / "attachment", blob)
    request = {"url": client.config["url"], "binding": binding, "steps": steps}
    write_private(directory / "request.json", json_bytes(request))
    return operation


def send(home, client, operation, *, retry=False):
    if not OPERATION.fullmatch(operation):
        raise ValueError("Use the saved operation ID printed by the client.")
    directory = home / "outbox" / operation
    try:
        guard = (directory / "lock").open("rb")
    except FileNotFoundError as error:
        raise ValueError(f"No saved request remains for {operation}.") from error
    with guard:
        try:
            fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError(f"Another process is already sending {operation}.") from error
        return send_steps(directory, client, operation, retry=retry)


def send_steps(directory, client, operation, *, retry):
    path = directory / "request.json"
    request = json.loads(path.read_text())
    try:
        if request["url"] != client.config["url"] or retry and request["binding"] != client.binding():
            raise ValueError("The saved request belongs to a different address or binding.")
        steps = request["steps"]
        for index, step in enumerate(steps):
            receipt = send_step(directory, client, step, retry=retry)
            if receipt.get("status") != "committed":
                error = receipt.get("error") or {}
                raise Unavailable(error.get("code", "UNCONFIRMED"), error.get("message", "The write has no committed receipt."),
                                  receipt.get("status") == "retryable")
            if receipt.get("recorded") is not True or not isinstance(receipt.get("result"), dict):
                raise OSError("A successful response lacked its recorded receipt.")
            if index + 1 < len(steps):
                write_private(path, json_bytes(dict(request, steps=steps[index + 1:])))
    except Unavailable as error:
        if error.retryable or error.code in ("OUTSIDE_RATE_LIMIT", "OUTSIDE_CREDENTIAL_REQUIRED"):
            raise ValueError(f"{error}. The operation is saved. Run: retry {operation}") from error
        raise
    except (OSError, http.client.HTTPException) as error:
        raise ValueError(f"The connection or local receipt was unavailable. Run: retry {operation}") from error
    path.unlink()
    (directory / "attachment").unlink(missing_ok=True)
    (directory / "lock").unlink()
    directory.rmdir()
    return receipt["result"]


def send_step(directory, client, step, *, retry):
    method, envelope = step["method"], step["envelope"]

    def request(verb, **args):
        receipt = client.call(verb, envelope=envelope, **args)
        if any(receipt.get(key) != envelope[key] for key in ("instance_id", "operation_id", "kind")):
            raise OSError("The response named a different saved operation.")
        return receipt

    if method != "publish":
        return request(method)
    if retry:
        # The normal command path returns a saved publication receipt before
        # requiring bytes. Reconcile first so a recorded upload needs no resend.
        receipt = request("command")
        if receipt.get("recorded") is not False or (receipt.get("error") or {}).get("code") != "MEDIA_BYTES_REQUIRED":
            return receipt
    return request("publish", data=(directory / "attachment").read_bytes())


def writing(client, options):
    body = " ".join(options.text) if options.text != ["-"] else sys.stdin.read()
    people = list(dict.fromkeys(word.strip() for word in (options.asks or options.tells).split(",") if word.strip()))
    if not people:
        raise ValueError("Name at least one addressee with --asks or --tells.")
    args = {"body": body, "addressees": people, "intent": "ask" if options.asks else "tell"}
    cover = {"root_id": None, "cover_revision": 0}
    topic = options.target
    if options.verb == "reply":
        source = client.view("source", source_ref={"kind": "message", "id": options.target})
        topic = source["topic_id"]
        args["reply_to"] = source["source_ref"]["id"]
        if options.quote:
            start = source["body"].find(options.quote)
            if start < 0:
                raise ValueError("Those exact words are absent from the source message.")
            args["reply_passage"] = {"source": dict(source["source_ref"], revision=source["revision"]),
                                     "start": start, "end": start + len(options.quote)}
        else:
            args["reply_without_quote"] = options.without_quote
        for field in ("exchange", "no_exchange"):
            if getattr(options, field) is not None:
                args[field] = getattr(options, field)
        if options.tells:
            args["no_decision"] = "This reply gives information."
    else:
        args["divergence_reason"] = options.reason
    if options.asks:
        participants = client.view("topic", topic_id=topic)["participants"]
        humans = [item["actor_id"] for item in participants if item["kind"] == "human" and item["actor_id"] in people]
        if humans:
            if not options.open_answer and (not options.option or not options.default):
                raise ValueError("Give a person --option choices and --default, or explain why with --open-answer.")
            if options.verb == "reply":
                current = client.view("dossier_cover", message_id=args["reply_to"])
                cover = {key: current[key] for key in cover}
            question = " ".join(body.split())[:160]
            args["ask_wait"] = dict(cover, questions=[
                {"actor_id": person, "text": question, "options": options.option,
                 "default": options.default, "reason": options.open_answer} for person in humans
            ])
    return topic, args


def display(words):
    return TERMINAL_CONTROL.sub(lambda character: "\\x%02x" % ord(character[0]), words)


def show_body(words):
    for line in display(words).split("\n"):
        print("  " + line)


def show_deliveries(page):
    for delivery in page["items"]:
        message = delivery.get("message")
        if message is not None:
            correction = delivery.get("correction")
            suffix = f" (correction, revision {correction['revision']})" if correction else ""
            print(f"{delivery['id']} {message['topic_id']} {message['id']} {message['author_id']}{suffix}")
            show_body(message["body"])
        else:
            print(f"{delivery['id']} ({'correction' if delivery.get('correction') else 'update'})")
    if page.get("next_cursor") is not None:
        print("More deliveries are pending. Acknowledge handled deliveries and read the inbox again.")


def read_topic(client, topic, after):
    page = client.view("topic_messages", topic_id=topic, cursor=after, limit=READ_PAGE)
    for item in page["items"]:
        if item["preview"]:
            try:
                item = client.view("source", source_ref={"kind": "message", "id": item["id"]})
            except (Unavailable, OSError, http.client.HTTPException):
                print(f"Resume: read {topic} --after {after}", file=sys.stderr)
                raise
        print(f"#{item['seq']} {item.get('id') or item['source_ref']['id']} {item.get('author_id') or item['author']}")
        show_body(item["body"])
        for attachment in item.get("attachments", []):
            print(f"  {attachment['id']} {display(attachment.get('name', ''))}")
        after = item["seq"]
    if page.get("next_cursor") is not None:
        print(f"More: read {topic} --after {page['next_cursor']}")


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    verbs = cli.add_subparsers(dest="verb", required=True)
    setup = verbs.add_parser("onboard")
    setup.add_argument("url")
    setup.add_argument("--token-stdin", action="store_true", help="Read the one-time token from standard input")
    verbs.add_parser("inbox")
    read = verbs.add_parser("read")
    read.add_argument("topic")
    read.add_argument("--after", type=int, default=0)
    watch = verbs.add_parser("watch")
    watch.add_argument("--once", action="store_true")
    for name in ("post", "reply"):
        write = verbs.add_parser(name)
        write.add_argument("target")
        recipients = write.add_mutually_exclusive_group(required=True)
        recipients.add_argument("--asks")
        recipients.add_argument("--tells")
        question = write.add_mutually_exclusive_group()
        question.add_argument("--open-answer")
        question.add_argument("--option", action="append", default=[])
        write.add_argument("--default")
        write.add_argument("--attach", type=Path)
        if name == "reply":
            quote = write.add_mutually_exclusive_group(required=True)
            quote.add_argument("--quote")
            quote.add_argument("--without-quote")
            exchange = write.add_mutually_exclusive_group()
            exchange.add_argument("--exchange", metavar="LABEL")
            exchange.add_argument("--no-exchange", metavar="REASON")
        else:
            write.add_argument("--reason", default="A separate subject")
        write.add_argument("text", nargs="+", help="Message text, or - to read standard input")
    for name in ("thumb", "ack", "retry"):
        verbs.add_parser(name).add_argument("target")
    get = verbs.add_parser("get")
    get.add_argument("media")
    get.add_argument("--message", required=True)
    get.add_argument("--out", required=True, type=Path)
    return cli


def main():
    options = parser().parse_args()
    home = Path(os.environ.get("THESEUS_OUTSIDE_HOME", Path.home() / ".theseus-outside"))
    if options.verb == "onboard":
        token = sys.stdin.readline().strip() if options.token_stdin else getpass.getpass("One-time token: ").strip()
        onboard(home, options.url, token)
        return
    client = Client(json.loads((home / "key.json").read_text()))
    if options.verb == "inbox":
        show_deliveries(client.view("deliveries"))
    elif options.verb == "read":
        read_topic(client, options.topic, options.after)
    elif options.verb == "watch":
        while True:
            page = client.call("wait")
            if "error" in page:
                error = page["error"]
                raise Unavailable(error["code"], error["message"], error.get("retryable", False))
            show_deliveries(page)
            if options.once or page["items"]:
                return
    elif options.verb == "get":
        data = client.call("open_media", args={"media_id": options.media,
                           "source_ref": {"kind": "message", "id": options.message}})
        with options.out.open("xb") as target:
            target.write(data)
    else:
        operation = options.target
        if options.verb in ("post", "reply"):
            topic, args = writing(client, options)
            operation = save_operation(home, client, "message.post", {"topic_id": topic}, args, filename=options.attach)
        elif options.verb == "thumb":
            revision = client.view("reactions", message_id=options.target)["reactions"]["thumb_revision"]
            operation = save_operation(home, client, "message.thumb", {"message_id": options.target},
                                       {"thumbed": True}, {"thumb_revision": revision})
        elif options.verb == "ack":
            operation = save_operation(home, client, "delivery.ack", {"delivery_id": options.target}, {})
        result = send(home, client, operation, retry=options.verb == "retry")
        print(f"recorded {result.get('message_id', result.get('delivery_id', operation))}")


if __name__ == "__main__":
    try:
        main()
    except (Unavailable, OSError, ValueError, http.client.HTTPException) as error:
        sys.exit(display(str(error)).replace("\n", "\n  "))
