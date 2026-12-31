from __future__ import annotations

import json
import re
from collections import Counter
from contextlib import contextmanager
from contextvars import ContextVar
from string import punctuation
from unicodedata import category
from urllib.parse import parse_qsl, quote, urlencode, urlsplit

from .contract import READABLE, Refusal, _identifier
from .cover_echo import _fence_end, _fence_open
from .media import INLINE_TYPES


def query_link(params):
    """Build an authored link that opens inside the current instance."""
    return "?" + urlencode(params, quote_via=quote)


_ESCAPE = re.compile(r"\\([" + re.escape(punctuation) + r"])")
_RUN = re.compile(r"`+")
_SCHEME = re.compile(r"https?://", re.IGNORECASE)
# A root query starts with /?, a parameter assignment or a known route flag.
_QUERY_START = re.compile(
    r"/\?(?=[A-Za-z])|\?(?=[A-Za-z][\w.-]*=|(?:health|people|work-through)(?![\w-]))"
)
_ADDRESS_STOPS = frozenset("<>\"'`“”‘’…")
_TRAILING = frozenset(".,;:!?*_~")
_CLOSERS = {")": "(", "]": "[", "}": "{"}
_REVISION = re.compile(r"[1-9][0-9]{0,17}\Z")
_NUMBER = re.compile(r"[1-9][0-9]{0,8}\Z")
_ID_TARGETS = {
    "m": ("message", "messages"),
    "t": ("topic", "topics"),
    "n": ("page", "memory_items"),
    "wiki": ("wiki", "knowledge_wikis"),
    "kp": ("wiki_page", "knowledge_pages"),
    "k": ("fact", "knowledge_facts"),
}
_ID_LINK = re.compile(r"([a-z]{1,4})-([0-9a-f]{8,32})")
_TOPIC_ID = re.compile(r"t-[0-9a-f]{32}\Z")
_CARD_ID = re.compile(r"c-[0-9a-f]{32}\Z")
_SPELLING = ("Use ?topic=TOPIC, ?topic=TOPIC&message=MESSAGE, or a link printed by "
             "aim-next link ID or aim-next note link PAGE.")
_ORIGINS = ContextVar("query_link_origins", default=())
_ORIGIN_KEY = "internal_link_origins"


def _unopenable(reason):
    return Refusal("LINK_UNOPENABLE", reason + " " + _SPELLING)


def _space(char):
    return char in "\t\n\f\r" or category(char) == "Zs"


def _word_before(text, start):
    if not start:
        return False
    previous = text[start - 1]
    return not _space(previous) and category(previous)[0] not in ("P", "S")


def _bare_ends(line, start, escaped):
    # Keep the same autolink boundaries as web/links.mjs. The full run
    # also fences off any second scheme inside the address's own query.
    end = start
    while end < len(line) and not (_space(line[end]) or line[end] in _ADDRESS_STOPS or end + 1 in escaped):
        end += 1
    counts = Counter(line[start:end])
    trimmed = end
    while trimmed > start:
        last = line[trimmed - 1]
        opened = _CLOSERS.get(last)
        if last not in _TRAILING and not (opened and counts[last] > counts[opened]):
            break
        counts[last] -= 1
        trimmed -= 1
    return trimmed, end


def bare_address_spans(line):
    """Bare HTTP(S) spans in a preview line after written links become labels."""
    escaped = {match.start(1) for match in _ESCAPE.finditer(line)}
    end = 0
    for scheme in _SCHEME.finditer(line):
        start = scheme.start()
        if start < end or _word_before(line, start):
            continue
        stop, end = _bare_ends(line, start, escaped)
        if _usable_web_target(line[start:stop]):
            yield start, stop


def bare_query_spans(line):
    """Root-relative query spans, leaving surrounding punctuation in prose."""
    escaped = {match.start(1) for match in _ESCAPE.finditer(line)}
    end = 0
    for match in _QUERY_START.finditer(line):
        start = match.start()
        if start < end or start in escaped or _word_before(line, start):
            continue
        stop, end = _bare_ends(line, start, escaped)
        yield start, stop


def _usable_web_target(target):
    # The reader leaves malformed web links literal. Reuse the browser host
    # rules without imposing a saved workspace link's path or length limits.
    from .workspace_links import _host
    try:
        parts = urlsplit(target)
        # Older urlsplit accepts signed ports and ignores junk after IPv6.
        authority = parts.netloc.rpartition("@")[2]
        if not re.fullmatch(r"(?:\[[0-9a-fA-F]*:[0-9a-fA-F:.]*\]|[^:\[\]]+)(?::[0-9]*)?", authority):
            return False
        return bool(_origin(parts) and _host(parts.hostname))
    except ValueError:
        return False


def _line_targets(line, *, named_only=False):
    """Raw spans of named and bare links, skipping escapes and inline code."""
    ticks = {match.start(): match.end() for match in _RUN.finditer(line)}
    next_run, code_end = {}, {}
    for start, end in reversed(list(ticks.items())):
        length = end - start
        code_end[start] = next_run.get(length)
        next_run[length] = end
    parens, ends, angles, escaped = [], {}, {}, set()
    angle = None
    for n, char in enumerate(line):
        if n in escaped:
            continue
        if char == "\\" and line[n + 1:n + 2] and line[n + 1] in punctuation:
            escaped.add(n + 1)
        elif char == "<":
            angle = n
        elif char == ">" and angle is not None:
            if line[n + 1:n + 2] == ")":
                angles[angle] = n + 1
            angle = None
        elif _space(char):
            parens.clear()
        elif char == "(":
            parens.append(n)
        elif char == ")" and parens:
            ends[parens.pop()] = n
    brackets, named = [], {}
    last_link_end = n = 0
    while n < len(line):
        char = line[n]
        if n in escaped:
            n += 1
            continue
        if n in ticks:
            n = code_end[n] or ticks[n]
            continue
        if char == "[":
            brackets.append(n)
        elif char == "]" and brackets:
            opening = brackets.pop()
            if opening >= last_link_end and n > opening + 1 and line[n + 1:n + 2] == "(":
                angled = line[n + 2:n + 3] == "<"
                end = angles.get(n + 2) if angled else ends.get(n + 1)
                if end is not None:
                    start, stop = n + (3 if angled else 2), end - angled
                    target = _ESCAPE.sub(r"\1", line[start:stop])
                    if (target.startswith(("?", "/?"))
                            or (_SCHEME.match(target) and (not named_only or _usable_web_target(target)))
                            or (angled and target.lower().startswith(("/", "~", "file:")))):
                        named[opening] = (start, stop, angled, end)
                        last_link_end = end
                    n = end
        n += 1

    n = 0
    while n < len(line):
        if n in named:
            start, stop, angled, end = named[n]
            yield start, stop, angled
            n = end + 1
        elif n in ticks and n not in escaped:
            n = code_end[n] or ticks[n]
        elif line[n] in "hH" and _SCHEME.match(line, n) and not _word_before(line, n):
            stop, end = _bare_ends(line, n, escaped)
            if not named_only:
                yield n, stop, False
            n = end
        else:
            n += 1


def _written_targets(body, *, named_only=False):
    """The raw destination spans outside fenced code blocks."""
    offset, fence = 0, None
    lines = body.splitlines(keepends=True)
    for index, raw in enumerate(lines):
        line = raw.rstrip("\r\n")
        if fence is not None:
            if _fence_end(line, fence) >= 0:
                fence = None
        else:
            following = lines[index + 1].rstrip("\r\n") if index + 1 < len(lines) else ""
            marker = _fence_open(line, following)
            if marker is None:
                for start, end, angled in _line_targets(line, named_only=named_only):
                    yield offset + start, offset + end, angled
            else:
                fence = marker or None
        offset += len(raw)


def named_link_overhead(body):
    """Code points hidden by named links, including [](), and <> when present."""
    return sum(end - start + 4 + 2 * angled for start, end, angled in _written_targets(body, named_only=True))


def _might_link(body, start):
    return body.find("](", start) != -1 or _SCHEME.search(body, start) is not None


def _origin(parts):
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    port = parts.port
    return parts.scheme, parts.hostname, port if port is not None else (443 if parts.scheme == "https" else 80)


@contextmanager
def link_origins(addresses):
    """Recognize absolute internal links using trusted listener settings."""
    token = _ORIGINS.set(tuple(_origin(urlsplit(address)) for address in addresses))
    try:
        yield
    finally:
        _ORIGINS.reset(token)


def _internal_route(address, origins=()):
    # The renderer leaves path-shaped text alone, except for root queries.
    relative = address.startswith(("?", "/?"))
    try:
        parts = urlsplit(address)
        own = relative or bool(origins and parts.scheme and _origin(parts) in origins)
    except ValueError:
        if relative:
            raise _unopenable("The destination is not a complete Theseus link.") from None
        return None
    if not own:
        return None
    try:
        pairs = parse_qsl(parts.query, keep_blank_values=True, encoding="utf-8", errors="strict")
        params = dict(pairs)
        clew = parts.path in ("/clew", "/clew/")
        if (clew or parts.path in ("", "/")) and len(pairs) == len(params):
            for value in params.values():
                _identifier(value)
            # Clew calls the workspace summary "outcome". Only translate
            # the lookup, keeping the authored address and fragment intact.
            if clew and params.keys() == {"outcome"}:
                route = _route_target({"workspace": params["outcome"]})
            else:
                route = _route_target(params)
            return _check_fragment(parts.fragment, params) or route
    except (ValueError, Refusal):
        pass
    raise _unopenable("The destination is not a complete Theseus link.")


def _route_target(params):
    """The accessible resource behind one of the reader's written routes."""
    keys = set(params)
    topic, workspace = params.get("topic"), params.get("workspace")
    if not params:
        return ("root", None, None, None)
    if topic and keys <= {"topic", "at"} and params.get("at", "unread") in ("unread", "latest"):
        return ("topic", topic, None, None)
    if topic and params.get("message") and keys <= {"topic", "message", "land"} and params.get("land", "only") in ("only", "dossier", "waiting"):
        return ("message", params["message"], ("topic", topic), None)
    if topic and params.get("wiki"):
        if keys == {"topic", "wiki"}:
            return ("wiki", params["wiki"], ("topic", topic), None)
        if keys in ({"topic", "wiki", "page"}, {"topic", "wiki", "wiki_page"}):
            page = params.get("page", params.get("wiki_page"))
            if page:
                return ("wiki_page", page, (params["wiki"], topic), None)
    if params.get("page") and bool(topic) != bool(workspace) and keys <= {"topic" if topic else "workspace", "page", "revision"}:
        revision = params.get("revision")
        if revision is None or _REVISION.fullmatch(revision):
            return ("page", params["page"], ("topic", topic) if topic else ("workspace", workspace),
                    None if revision is None else int(revision))
    if workspace and keys <= {"workspace", "person"}:
        return ("workspace", workspace, None, None)
    if keys == {"conversation"} and params["conversation"]:
        return ("conversation", params["conversation"], None, None)
    if params.get("pipeline") and keys <= {"pipeline", "item"}:
        item = params.get("item")
        if item is None or _NUMBER.fullmatch(item):
            return ("pipeline", params["pipeline"], None, None if item is None else int(item))
    if params.get("cards") and keys <= {"cards", "write", "view", "card"}:
        if (params.get("write") in (None, "new") and params.get("view") in (None, "text", "cards")
                and ("card" not in params or (_CARD_ID.fullmatch(params["card"]) and "write" not in params and params.get("view") != "text"))):
            return ("page", params["cards"], None, None)
    if keys == {"image", "message"} and all(params.values()):
        return ("image", params["message"], None, params["image"])
    raise _unopenable("The destination is not a complete Theseus link.")


def _check_fragment(fragment, params):
    # Other fragments are ordinary anchors. Only the existing link menu
    # recognizes act and choice, so malformed menu links cannot open.
    pairs = parse_qsl(fragment, keep_blank_values=True)
    menu = dict(pairs)
    if "act" not in menu:
        return
    if len(pairs) != len(menu) or set(menu) - {"act", "choice"}:
        raise _unopenable("The link has an invalid menu action.")
    action, choice = menu["act"], menu.get("choice")
    keys = set(params)
    if keys == {"topic"} and action == "wiki-fact" and choice:
        return ("fact", _identifier(choice, "fact_id"), ("topic", params["topic"]), None)
    if keys == {"topic"} and action in ("topic-rename", "topic-settings", "topic-write") and choice is None:
        return
    if keys == {"workspace"} and action in ("onboarding", "outcome-rename") and choice is None:
        return
    if keys == {"topic", "message", "land"} and params["land"] == "only":
        if action == "rename" and choice is None:
            return
        if action == "menu" and choice and len(choice) <= 200:
            return
        if action == "ui" and choice in ("Move to topic…", "Edit", "Start a topic from this",
                                         "Add to pipeline", "Start a new dossier"):
            return
    raise _unopenable("The link has an invalid menu action.")


class InternalLinks:
    def register_link_origins(self, addresses):
        """Record the listener origins from the local operator's configuration."""
        value = json.dumps(addresses)

        def write(db):
            cursor = db.execute(
                "INSERT INTO metadata(key,value) VALUES (?,?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value",
                (_ORIGIN_KEY, value))
            return cursor.rowcount != 0

        self._operator_write(write, "configured", "link origins")

    def _internal_link_origins(self, db):
        contextual = _ORIGINS.get()
        if contextual:
            return contextual
        saved = db.execute("SELECT value FROM metadata WHERE key=?", (_ORIGIN_KEY,)).fetchone()
        return tuple(_origin(urlsplit(address)) for address in json.loads(saved[0])) if saved else ()

    def _named_link_topic(self, db, reader, label, workspace):
        # The reader looks for a complete title in the current outcome first,
        # then in their other outcomes. Exact IDs are handled before this lookup.
        matches = {}
        for row in db.execute(
            "SELECT t.id,t.workspace_id,t.title FROM workspaces w JOIN topics t ON t.workspace_id=w.id "
            "WHERE (w.owner_id=:actor OR EXISTS (SELECT 1 FROM workspace_members wm "
            "WHERE wm.workspace_id=w.id AND wm.actor_id=:actor)) AND " + READABLE +
            " ORDER BY t.workspace_id=:workspace DESC",
            {"actor": reader, "workspace": workspace},
        ):
            if row["title"].lower() != label.lower():
                continue
            local = row["workspace_id"] == workspace
            if not local and True in matches:
                break
            if local in matches:
                raise _unopenable("The topic name is ambiguous. Use the link printed by aim-next link TOPIC.")
            matches[local] = row["id"]
        ident = matches.get(True, matches.get(False))
        if ident is None:
            raise _unopenable("No readable topic has that name.")
        return ident

    def _link_topic(self, db, reader, ident, workspace, allow_name):
        try:
            return self._topic(db, reader, ident)
        except Refusal as error:
            if error.code != "FORBIDDEN" or not allow_name or _TOPIC_ID.fullmatch(ident):
                raise
        return self._topic(db, reader, self._named_link_topic(db, reader, ident, workspace))

    def _link_destination(self, db, reader, kind, ident, scope=None, revision=None, *,
                          workspace=None, allow_name=False, report_retired=False):
        if kind == "topic":
            topic = self._link_topic(db, reader, ident, workspace, allow_name)
            return query_link({"topic": topic["id"]}), topic["title"]
        if kind in ("message", "image"):
            message = self._message_access(db, reader, ident)
            topic = self._topic(db, reader, message["topic_id"])
            if scope and self._link_topic(db, reader, scope[1], workspace, allow_name)["id"] != topic["id"]:
                raise _unopenable("That message is not in the named topic.")
            if kind == "image":
                media = self._view_media(db, reader, {"media_id": revision, "source_ref": {"kind": "message", "id": ident}})
                if media["state"] != "ready" or not media["inline"] or media["content_type"] not in INLINE_TYPES:
                    raise Refusal("FORBIDDEN", "No readable image")
            name = self._act_value(db, ident, "name", "") or {}
            return query_link({"topic": topic["id"], "message": ident}), name.get("name") or "Message in " + topic["title"]
        if kind == "fact":
            fact = self._knowledge_fact(db, reader, ident)
            topic = self._topic(db, reader, fact["topic_id"])
            if scope and scope != ("topic", topic["id"]):
                raise _unopenable("That fact is not in the named topic.")
            link = query_link({"topic": topic["id"]}) + "#" + urlencode({"act": "wiki-fact", "choice": fact["id"]})
            return link, fact["subject"]
        if kind == "wiki":
            wiki = self._wiki(db, reader, ident)
            topic = self._topic(db, reader, wiki["topic_id"])
            if scope and scope[1] != topic["id"]:
                raise Refusal("FORBIDDEN", "No permission for this Wiki")
            return query_link({"topic": topic["id"], "wiki": ident}), wiki["name"]
        if kind == "wiki_page":
            wiki = self._wiki_page_link_destination(db, reader, ident, scope, report_retired=report_retired)
            return query_link({"topic": wiki["topic_id"], "wiki": wiki["id"], "page": ident}), wiki["page_name"]
        if kind == "page":
            page = self._memory_identity(db, reader, ident)
            actual_scope = (page["scope_kind"], page["scope_id"])
            if scope and scope != actual_scope:
                # A portable page link can carry a topic name as a label. Its
                # owner is authoritative, but an explicit ID must match it.
                symbolic_topic = (allow_name and scope[0] == "topic" and not _TOPIC_ID.fullmatch(scope[1])
                                  and not db.execute("SELECT 1 FROM topics WHERE id=?", (scope[1],)).fetchone())
                if not symbolic_topic:
                    raise _unopenable("That page is not in the named Notebook.")
            latest = db.execute("SELECT title,draft,deleted FROM memory_revisions WHERE item_id=? AND revision=?",
                                (ident, page["current_revision"])).fetchone()
            if latest["deleted"] or (latest["draft"] and self._actor_kind(db, reader) == "agent"):
                raise Refusal("FORBIDDEN", "No readable Notebook page")
            params = {actual_scope[0]: actual_scope[1], "page": ident}
            title = latest["title"]
            if revision is not None:
                selected = db.execute("SELECT title FROM memory_revisions WHERE item_id=? AND revision=?",
                                      (ident, revision)).fetchone()
                if selected is None:
                    raise Refusal("FORBIDDEN", "No readable Notebook revision")
                title = selected["title"]
                params["revision"] = revision
            return query_link(params), title
        if kind in ("workspace", "pipeline", "conversation"):
            workspace = self._workspace(db, reader, ident)
            if kind == "conversation":
                conversation = self._conversation_of(db, ident)
                if conversation is None:
                    raise Refusal("FORBIDDEN", "No readable conversation")
                self._topic(db, reader, conversation["id"])
            if revision is not None and not db.execute(
                    "SELECT 1 FROM pipeline_items WHERE workspace_id=? AND number=?", (ident, revision)).fetchone():
                raise Refusal("FORBIDDEN", "No readable pipeline item")
            return query_link({kind: ident}), workspace["title"]
        return "?", "Outcomes"

    def _view_id_links(self, db, actor, args):
        targets = []
        for ident in args["ids"]:
            match = _ID_LINK.fullmatch(ident)
            if not match or match[1] not in _ID_TARGETS:
                raise Refusal("INVALID_ARGUMENT", "Give a Theseus ID with 8 to 32 lowercase hex digits")
            targets.append((ident, *_ID_TARGETS[match[1]], len(match[2]) == 32))

        items = []
        for ident, kind, table, full in targets:
            full_id = ident
            if not full:
                # The final ASCII hex digit always has a successor in SQLite's binary order.
                upper = ident[:-1] + chr(ord(ident[-1]) + 1)
                rows = db.execute(f"SELECT id FROM {table} WHERE id >= ? AND id < ? LIMIT 2",
                                  (ident, upper)).fetchall()
                # Count all matches before checking access, even if only one is readable.
                if len(rows) != 1:
                    continue
                full_id = rows[0][0]
                if not re.fullmatch(r"[0-9a-f]{32}", full_id.partition("-")[2]):
                    continue
            try:
                link, title = self._link_destination(db, actor, kind, full_id)
            except Refusal as error:
                if error.code != "FORBIDDEN":
                    raise
                continue
            items.append({"id": ident, "full_id": full_id, "kind": kind, "link": link, "title": title})
        return {"instance_id": self.instance_id, "items": items}

    def _view_internal_link(self, db, actor, args):
        kind, ident, revision = args.get("kind"), _identifier(args.get("id")), args.get("revision")
        if kind not in ("topic", "message", "page", "wiki", "wiki_page", "fact"):
            raise Refusal("INVALID_ARGUMENT", "Name a message, topic, Notebook page, Wiki, Wiki page, or fact")
        if "revision" in args and (kind != "page" or type(revision) is not int or not 1 <= revision < 10**18):
            raise Refusal("INVALID_ARGUMENT", "Only a Notebook page can take a revision")
        location = {"topic_id", "wiki_id"} & args.keys()
        scope = None
        if location:
            if kind == "wiki" and location == {"topic_id"}:
                scope = ("topic", _identifier(args["topic_id"], "topic_id"))
            elif kind == "wiki_page" and location == {"topic_id", "wiki_id"}:
                scope = (_identifier(args["wiki_id"], "wiki_id"), _identifier(args["topic_id"], "topic_id"))
            else:
                raise Refusal("INVALID_ARGUMENT", "Give a topic for the Wiki or a topic and Wiki for the page")
        link, title = self._link_destination(db, actor, kind, ident, scope, revision, report_retired=scope is not None)
        return {"instance_id": self.instance_id, "link": link, "title": title}

    def _checked_destination(self, db, writer, recipients, route, *, workspace=None, allow_name=False):
        try:
            link, _ = self._link_destination(db, writer, *route, workspace=workspace, allow_name=allow_name)
        except Refusal as error:
            if error.code == "LINK_UNOPENABLE":
                raise
            raise _unopenable("The destination cannot be opened by the writer.") from error
        if route[0] != "root":
            for recipient in recipients:
                try:
                    other, _ = self._link_destination(db, recipient, *route, workspace=workspace, allow_name=allow_name)
                    if other != link:
                        raise Refusal("FORBIDDEN", "The name opens a different place")
                except Refusal as error:
                    raise _unopenable("Recipient %s cannot open the destination." % recipient) from error
        return link

    def _checked_message_words(self, db, writer, recipients, body, workspace, *, protected=0):
        recipients = tuple(sorted(set(recipients) - {writer}))
        checked, parts, previous = set(), [body[:protected]], protected
        origins = None
        for start, end, _ in _written_targets(body[protected:]):
            start, end = start + protected, end + protected
            raw = body[start:end]
            target = _ESCAPE.sub(r"\1", raw)
            if origins is None and target.lower().startswith(("http://", "https://")):
                origins = self._internal_link_origins(db)
            route = _internal_route(target, origins or ())
            if route is None:
                continue
            portable = target.startswith(("?", "/?"))
            key = route, portable
            if key not in checked:
                self._checked_destination(db, writer, recipients, route, workspace=workspace, allow_name=portable)
                checked.add(key)
            if target.startswith("/?"):
                parts.extend((body[previous:start], raw[2:] if raw.startswith("\\/") else raw[1:]))
                previous = end
        parts.append(body[previous:])
        return "".join(parts)

    def _checked_edited_links(self, db, writer, message, body, protected):
        if not _might_link(body, protected):
            return body
        topic = self._topic(db, writer, message["topic_id"])
        recipients = ()
        if self._actor_kind(db, writer) == "agent":
            if message["private_to"] is not None:
                recipients = (message["private_to"],)
            else:
                # Prefer the original addressees even if they are now disabled.
                # Subscriptions count within the original participation epoch.
                rows = db.execute(
                    "SELECT d.recipient_id,r.reason,a.enabled FROM deliveries d INDEXED BY ordinary_message_delivery "
                    "JOIN actors a ON a.id=d.recipient_id "
                    "JOIN delivery_groups g ON g.id=d.group_id "
                    "JOIN delivery_reasons r ON r.delivery_id=d.id "
                    "LEFT JOIN topic_participants p ON p.topic_id=r.topic_id AND p.actor_id=d.recipient_id "
                    "WHERE d.message_id=? AND d.revision=1 AND d.answer_id IS NULL AND "
                    "(r.reason='addressed' OR (r.reason='dossier' AND g.active=1) "
                    "OR (r.reason='subscription' AND p.active=1 AND p.epoch=r.participant_epoch))",
                    (message["id"],),
                ).fetchall()
                addressed = [row for row in rows if row["reason"] == "addressed"]
                recipients = [row["recipient_id"] for row in (addressed or rows) if row["enabled"]]
        return self._checked_message_words(db, writer, recipients, body, topic["workspace_id"], protected=protected)

    def _payload_link(self, db, actor, link, workspace):
        if link is None:
            return None
        kind = {"m-": "message", "t-": "topic", "n-": "page"}.get(link[:2])
        if kind:
            return self._checked_destination(db, actor, (), (kind, link, None, None))
        origins = self._internal_link_origins(db) if link.startswith(("http://", "https://")) else ()
        route = _internal_route(link, origins)
        if route is not None:
            self._checked_destination(db, actor, (), route, workspace=workspace, allow_name=link.startswith(("?", "/?")))
        return link[1:] if link.startswith("/?") else link
