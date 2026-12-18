from __future__ import annotations

"""The derived shared-link index for a message's latest words (item 655)."""

import json
import re
from urllib.parse import parse_qs, unquote, urlsplit

from .contract import LIMITS, Refusal, _bounded_page


def _link_schema(suffix, kinds):
    table = "message_links" + suffix
    return [
        f"CREATE TABLE {table} (topic_id TEXT NOT NULL REFERENCES topics(id), "
        "message_id TEXT NOT NULL REFERENCES messages(id), url TEXT NOT NULL, title TEXT, "
        f"kind TEXT NOT NULL CHECK(kind IN ({kinds})), "
        "position INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(message_id,url)) WITHOUT ROWID",
        f"CREATE INDEX topic_message_links{suffix} ON {table}(topic_id,message_id)",
        f"CREATE INDEX topic_links_in_order{suffix} ON {table}(topic_id,seq DESC,position)",
        f"CREATE INDEX topic_links_by_url{suffix} ON {table}(topic_id,url,seq DESC,position)",
        f"CREATE TRIGGER move_message_links{suffix} AFTER UPDATE OF topic_id ON messages "
        "WHEN OLD.topic_id!=NEW.topic_id BEGIN "
        f"UPDATE {table} SET topic_id=NEW.topic_id WHERE message_id=NEW.id; END",
    ]


_ORIGINAL_KINDS = "'ARTIFACT','PR','PREVIEW','PAGE'"
MESSAGE_LINK_SCHEMA = _link_schema("", _ORIGINAL_KINDS)
MESSAGE_LINK_DOWN = ["DROP TRIGGER move_message_links", "DROP TABLE message_links"]
MESSAGE_LINK_SCHEMA_V2 = _link_schema("_v2", _ORIGINAL_KINDS + ",'WEB'")
MESSAGE_LINK_DOWN_V2 = ["DROP TRIGGER move_message_links_v2", "DROP TABLE message_links_v2"]

# Match the opener of a named link or the whole run of a bare address.
_LINK = re.compile(
    r"""\[([^\]\n]{1,200})\]\((?=<?(?ai:https?://)|[^\s\ufeff)#]*\?)"""
    r"""|((?ai:https?://)[^\s\ufeff<>"'`]+|(?<![^\s\ufeff(<])[^\s\ufeff<>"'`()?#]*\?[^\s\ufeff<>"'`]+)"""
)
# Feed allows spaces and escaped brackets up to the first unescaped >).
# On a malformed boundary skip the address run so it cannot reappear as a bare prefix.
_ANGLE = re.compile(r"<(?:((?:[^\\<>\r\n]|\\[^\r\n])+)>\)|[^\s\ufeff<>]*)")
_HTTP = re.compile(r"https?://", re.IGNORECASE | re.ASCII)
_ESCAPE = re.compile(r"\\([!-/:-@\[-`{-~])")
_PR = re.compile(r"(https://github\.com/[^/]+/[^/]+/pull/[0-9]+)(?:[/?#]|$)")
_PREVIEW = re.compile(r"/(?:previews?|mockups?)(?:/|$)", re.IGNORECASE | re.ASCII)
_ARTIFACT = re.compile(r"/(?:code/)?artifact/[^/]")
_TOPIC = re.compile(r"t-[0-9a-f]{32}")
_PAGE = re.compile(r"n-[0-9a-f]{32}")


def _kind(raw):
    from .workspace_links import canonical_url, comparison_url, unsafe_text

    if not raw or unsafe_text(raw) or any(char.isspace() or char in "\\\ufeff" for char in raw):
        return None

    explicit = _HTTP.match(raw) is not None
    absolute = explicit or raw.startswith("//")
    authored = re.sub(r"^(https?:)/+", r"\1//", "https:" + raw if raw.startswith("//") else raw,
                      flags=re.IGNORECASE | re.ASCII)
    url, authority = raw, ""
    if absolute:
        try:
            authority = urlsplit(authored).netloc
            if any(joiner in unquote(authority) for joiner in ("\u200c", "\u200d")):
                return None
            url = comparison_url(canonical_url(authored))
        except (Refusal, ValueError):
            return None
    if url is None or len(url.encode("utf-8")) > LIMITS["link_url_utf8_bytes"]:
        return None
    parsed = urlsplit(url)
    if parsed.scheme and not absolute:
        return None
    query = parse_qs(parsed.query, keep_blank_values=True)
    topic = query.get("topic", [""])[0]
    pr = _PR.match(url) if absolute else None
    if absolute:
        if not unquote(authority).isascii():
            # Python's older IDNA mapping may change a valid browser host
            # (for example ß to ss). Keep the authored authority in that case.
            url = parsed.scheme + "://" + authority + url[len(parsed.scheme) + len(parsed.netloc) + 3:]
    if _TOPIC.fullmatch(topic):
        page = query.get("page", [""])[0]
        if _PAGE.fullmatch(page):
            return "PAGE", url
        return None
    if not absolute:
        return None
    if pr:
        return "PR", pr[1]
    host = parsed.hostname
    if host == "claude.ai" and _ARTIFACT.match(parsed.path):
        return "ARTIFACT", url
    if host != "github.com" and (host.endswith(".ts.net") or host in ("localhost", "127.0.0.1", "::1")
                                 or _PREVIEW.search(parsed.path)):
        return "PREVIEW", url
    if explicit:
        return "WEB", url
    return None


def _written_end(body, start):
    # Match the Feed's Markdown rules, including escaped parentheses.
    depth = 1
    i = start
    while i < len(body):
        char = body[i]
        if char.isspace() or char == "\ufeff":
            break
        if char == "\\" and _ESCAPE.match(body, i):
            i += 2
            continue
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if not depth:
                return i
        i += 1
    return None


def _raw_links(body):
    pos = 0
    while match := _LINK.search(body, pos):
        pos = match.end()
        if match[1] is not None:
            if body[pos] == "<":
                angle = _ANGLE.match(body, pos)
                pos = angle.end()
                if angle[1]:
                    yield _ESCAPE.sub(r"\1", angle[1]).rstrip(" ").replace(" ", "%20"), match[1]
                continue
            end = _written_end(body, pos)
            if end is not None:
                yield _ESCAPE.sub(r"\1", body[pos:end]), match[1]
                pos = end + 1
            # Without a closing delimiter the URL can still be a bare link.
            continue
        raw = match[2].rstrip(".,;:!?…")
        trim = min(raw.count(")") - raw.count("("), len(raw) - len(raw.rstrip(")")))
        yield raw[:-trim] if trim > 0 else raw, None


def message_links(body):
    """Canonical URL, explicit title if present, kind, and position in the message."""
    # The backfill visits every message. Only explicit HTTP(S) addresses
    # and query routes can match the shared-link pattern.
    if "://" not in body and "?" not in body:
        return []
    found = {}
    for raw, label in _raw_links(body):
        link = _kind(raw)
        if not link:
            continue
        kind, url = link
        title = re.sub(r"^[\s\ufeff]+|[\s\ufeff]+$", "", label or "") or None
        if url not in found:
            found[url] = (url, title, kind, len(found))
        elif title and found[url][1] is None:
            found[url] = (url, title, kind, found[url][3])
    return list(found.values())


def _original_links(rows):
    # The original index numbers only the four specialized kinds, without gaps.
    kept = (row for row in rows if row[2] != "WEB")
    return [(url, title, kind, pos) for pos, (url, title, kind, _) in enumerate(kept)]


def _write_rows(db, table, message_id, rows, replace=False):
    if replace:
        prior = [tuple(row) for row in db.execute(
            f"SELECT url,title,kind,position FROM {table} WHERE message_id=? ORDER BY position", (message_id,))]
        if prior == rows:
            return False
        db.execute(f"DELETE FROM {table} WHERE message_id=?", (message_id,))
    if rows:
        db.executemany(f"INSERT INTO {table}(topic_id,message_id,url,title,kind,position,seq) "
                       "SELECT topic_id,id,?,?,?,?,seq FROM messages WHERE id=?",
                       [(*link, message_id) for link in rows])
    return bool(rows) or replace


def write_message_links(db, message_id, words, *, replace=False):
    """Keep rollback current in the same transaction. Only the full index drives refreshes."""
    rows = message_links(words)
    changed = _write_rows(db, "message_links_v2", message_id, rows, replace)
    if changed:
        _write_rows(db, "message_links", message_id, _original_links(rows), replace)
    return changed


def _latest_links(db):
    from .message_edit import words

    for message_id, body in db.execute("SELECT m.id," + words(plain=True) + " FROM messages m"):
        yield message_id, message_links(body)


def backfill_message_links(db):
    for message_id, rows in _latest_links(db):
        if rows:
            _write_rows(db, "message_links", message_id, _original_links(rows))


def backfill_message_links_v2(db):
    for message_id, rows in _latest_links(db):
        if rows:
            _write_rows(db, "message_links_v2", message_id, rows)


def cursor_key(value):
    if value is None:
        return 2 ** 63 - 1, -1
    if (not isinstance(value, list) or len(value) != 2 or
            any(type(part) is not int or not 0 <= part < 2 ** 63 for part in value) or value[0] == 0):
        raise Refusal("INVALID_ARGUMENT", "Use the link cursor returned by the previous page")
    return tuple(value)


def _read_sql():
    from . import removal, whispers
    from .message_edit import revision

    return ("SELECT l.url,l.title,l.kind,l.position,m.id,l.seq,m.author_id,m.private_to,m.sent_ms,"
            + revision() + " AS revision FROM "), (whispers.VISIBLE + " AND " + removal.ACTIVE +
            " AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id=m.id)")


def _page_target(store, db, actor, url):
    from .query_links import _internal_route

    try:
        route = _internal_route(url, store._internal_link_origins(db) if not url.startswith(("?", "/?")) else ())
        if route is None or route[0] != "page":
            return None
        return store._link_destination(db, actor, *route)
    except Refusal:
        return None


def link_page(store, db, actor, topic, limit, cursor):
    from .message_edit import mark, withheld
    from .stacks import StackRoots

    seq, position = cursor_key(cursor)
    select, eligible = _read_sql()
    scope = dict(actor=actor, topic=topic, seq=seq, position=position)
    pending = db.execute(select + "message_links_v2 l INDEXED BY topic_links_in_order_v2 "
                         "CROSS JOIN messages m ON m.id=l.message_id AND m.topic_id=l.topic_id "
                         "WHERE l.topic_id=:topic AND l.seq<=:seq AND (l.seq<:seq OR l.position>:position) AND "
                         + eligible + " ORDER BY l.seq DESC,l.position", scope)
    roots = StackRoots(db, actor)
    rows = []
    first, titled, topic_first, topic_titled = {}, {}, {}, {}
    pages = {}
    while len(rows) <= limit:
        batch = pending.fetchmany(max(16, limit + 1))
        if not batch:
            break
        urls = sorted({row["url"] for row in batch
                       if row["url"] not in topic_first and not withheld(row["id"])})
        # A link's newer copy can sit on a previous page. Use only these URLs
        # to find each winner and the first explicit words in either scope.
        if urls:
            copies = db.execute(
                select + "json_each(:urls) u CROSS JOIN message_links_v2 l INDEXED BY topic_links_by_url_v2 "
                "ON l.topic_id=:topic AND l.url=u.value CROSS JOIN messages m ON m.id=l.message_id AND m.topic_id=l.topic_id "
                "WHERE " + eligible + " ORDER BY l.url,l.seq DESC,l.position",
                dict(scope, urls=json.dumps(urls)))
            while True:
                occurrences = copies.fetchmany(128)
                if not occurrences:
                    break
                available = [row for row in occurrences if not withheld(row["id"])]
                roots.prefetch(row["id"] for row in available)
                for row in available:
                    url, mid = row["url"], row["id"]
                    key = (roots.root(mid), url)
                    first.setdefault(key, mid)
                    topic_first.setdefault(url, mid)
                    if row["title"] is not None:
                        titled.setdefault(key, row)
                        topic_titled.setdefault(url, row)
        for row in batch:
            mid, url = row["id"], row["url"]
            if withheld(mid):
                continue
            root = roots.root(mid)
            key = (root, url)
            if first[key] != mid:
                continue
            addr = urlsplit(url)
            short = (addr.netloc + addr.path).rstrip("/") or url

            def title(named):
                return mark(named["id"], named["revision"], named["title"]) if named is not None else short

            item = dict(message_id=mid, root_id=root, seq=row["seq"], author_id=row["author_id"],
                        sent_ms=row["sent_ms"], whisper=row["private_to"] is not None,
                        kind=row["kind"], url=mark(mid, row["revision"], url), title=title(titled.get(key)),
                        position=row["position"], topic_first=topic_first[url] == mid)
            named = titled.get(key)
            if named is not None and named["id"] != mid:
                item["title_source_id"] = named["id"]
                if named["private_to"] is not None:
                    item["title_whisper"] = True
            if item["topic_first"]:
                named = topic_titled.get(url)
                item["topic_title"] = title(named)
                if named is not None and named["id"] != mid:
                    item["topic_title_source_id"] = named["id"]
                    if named["private_to"] is not None:
                        item["topic_title_whisper"] = True
            if row["kind"] == "PAGE":
                if url not in pages:
                    pages[url] = _page_target(store, db, actor, url)
                page = pages[url]
                if page is not None:
                    item["page_target"], item["title"] = page
                    item.pop("title_source_id", None)
                    item.pop("title_whisper", None)
                    if item["topic_first"]:
                        item["topic_title"] = item["title"]
                        item.pop("topic_title_source_id", None)
                        item.pop("topic_title_whisper", None)
            rows.append(item)
            if len(rows) > limit:
                break
    return _bounded_page({"instance_id": store.instance_id, "topic_id": topic}, rows, limit, lambda row: row,
                         lambda row: [row["seq"], row["position"]])
