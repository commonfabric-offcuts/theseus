from __future__ import annotations

"""Outcome-owned Links and title/removal overrides for message previews (1021)."""

import json
from ipaddress import IPv4Address, IPv6Address
import stringprep
import unicodedata
from urllib.parse import quote, unquote, urlsplit

from .contract import LIMITS, Refusal, _bounded_page, _identifier, _page_size, _revision
from .delivery import _now_ms
from .dossier_tags import _act_version, _tag_name
from .resource_tags import set_resource_tag, settle_resource_tag


LINK_SCHEMA = [
    "CREATE TABLE workspace_links (seq INTEGER PRIMARY KEY AUTOINCREMENT, "
    "workspace_id TEXT NOT NULL REFERENCES workspaces(id), url TEXT NOT NULL, title TEXT NOT NULL, "
    "revision INTEGER NOT NULL CHECK(revision>0), removed INTEGER NOT NULL CHECK(removed IN (0,1)), "
    "by_actor TEXT NOT NULL REFERENCES actors(id), ms INTEGER NOT NULL, UNIQUE(workspace_id,url))",
    "CREATE INDEX workspace_link_pages ON workspace_links(workspace_id,seq DESC)",
]
LINK_DOWN = ("DROP TABLE workspace_links",)
LINK_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM workspace_links)"


LINK_TAG_UP = [
    "CREATE INDEX resource_link_held ON resource_tags (workspace_id,target_id,actor_id) "
    "WHERE target_kind='link' AND state!='cleared'",
    "CREATE INDEX resource_link_reader ON resource_tags (workspace_id,actor_id,target_id) "
    "WHERE target_kind='link' AND state!='cleared'",
]
LINK_TAG_DOWN = ("DROP INDEX resource_link_reader", "DROP INDEX resource_link_held")
LINK_TAG_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM resource_tags WHERE target_kind='link')"


def unsafe_text(value):
    return any(unicodedata.category(c) == "Cc" or c in "\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069" for c in value)


def _ipv4_number(part):
    if not part:
        return None
    radix = 10
    if part.lower().startswith("0x"):
        radix, part = 16, part[2:]
    elif len(part) > 1 and part.startswith("0"):
        radix, part = 8, part[1:]
    if any(c not in "0123456789abcdef"[:radix] for c in part.lower()):
        return None
    return int(part, radix) if part else 0


def _host(value, *, navigation=False):
    # WHATWG special-host forbidden-domain and ends-in-a-number rules.
    # IPv6 has its own grammar; zone identifiers are not browser URL hosts.
    if ":" in value:
        if "%" in value:
            raise ValueError()
        return "[" + IPv6Address(value).compressed + "]"
    value = unquote(value, errors="strict")
    host = value.lower() if value.isascii() else value.encode("idna").decode("ascii").lower()
    if not host or any(ord(c) <= 32 or ord(c) == 127 or c in "#/:<>?@[\\]^|%" for c in host):
        raise ValueError()
    # Saved addresses have already been serialized to ASCII. The URL
    # Standard's non-strict domain parser keeps those labels even if strict
    # IDNA validation reports an error. Keep stricter entry validation for
    # newly written addresses. https://url.spec.whatwg.org/#idna
    for label in (() if navigation else host.split(".")):
        if label.startswith("xn--"):
            decoded = label[4:].encode("ascii").decode("punycode")
            if not decoded or unsafe_text(decoded) or unicodedata.combining(decoded[0]):
                raise ValueError()
            # Keep prohibited scalars out, without IDNA2003's obsolete rule
            # requiring a right-to-left letter at both ends. RFC5893 section2
            # allows an RTL label to end in either family of digits (not both).
            prohibited = (stringprep.in_table_c12, stringprep.in_table_c22, stringprep.in_table_c3,
                          stringprep.in_table_c4, stringprep.in_table_c5, stringprep.in_table_c6,
                          stringprep.in_table_c7, stringprep.in_table_c8, stringprep.in_table_c9)
            if any(check(c) for c in decoded for check in prohibited):
                raise ValueError()
            bidi = [unicodedata.bidirectional(c) for c in decoded]
            if any(kind in ("R", "AL", "AN") for kind in bidi):
                last = next(kind for kind in reversed(bidi) if kind != "NSM")
                if (bidi[0] not in ("R", "AL") or last not in ("R", "AL", "EN", "AN")
                        or any(kind not in ("R", "AL", "AN", "EN", "ES", "CS", "ET", "ON", "BN", "NSM") for kind in bidi)
                        or "EN" in bidi and "AN" in bidi):
                    raise ValueError()
    parts = host.split(".")
    if parts[-1] == "":
        parts.pop()
    last = parts[-1] if parts else ""
    if last and (all(c in "0123456789" for c in last) or _ipv4_number(last) is not None):
        numbers = [_ipv4_number(part) for part in parts]
        if (len(numbers) > 4 or any(n is None for n in numbers)
                or any(n > 255 for n in numbers[:-1]) or numbers[-1] >= 256 ** (5 - len(numbers))):
            raise ValueError()
        return str(IPv4Address(numbers[-1] + sum(n * 256 ** (3 - i) for i, n in enumerate(numbers[:-1]))))
    return host


def _url_part(value, excluded):
    # URL Standard component sets preserve existing '%' escapes and every
    # printable character its browser serializer leaves literal.
    return quote(value, safe="".join(chr(n) for n in range(33, 127) if chr(n) not in excluded))


def canonical_url(value, *, navigation=False, preserve_path_caret=False):
    if (not isinstance(value, str) or not value or len(value.encode("utf-8")) > LIMITS["link_url_utf8_bytes"]
            or unsafe_text(value) or any(c.isspace() or c == "\\" for c in value)):
        raise Refusal("INVALID_ARGUMENT", "Use a bounded HTTP or HTTPS address without spaces or control characters")
    try:
        parsed = urlsplit(value)
        if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname or parsed.username is not None or parsed.password is not None:
            raise ValueError()
        try:
            host = _host(parsed.hostname, navigation=navigation)
        except (ValueError, UnicodeError):
            raise Refusal("INVALID_ARGUMENT", "Use a valid host name. Names containing invisible joiners are not supported yet")
        port = parsed.port
        scheme = parsed.scheme.lower()
        netloc = host + (":" + str(port) if port is not None and (scheme, port) not in (("http", 80), ("https", 443)) else "")
        path_excluded = '"#<>?`{}'
        if not preserve_path_caret:
            path_excluded += "^"
        result = scheme + "://" + netloc + _url_part(parsed.path or "/", path_excluded)
        if "?" in value.partition("#")[0]:
            result += "?" + _url_part(parsed.query, '\"#<>\'')
        if "#" in value:
            result += "#" + _url_part(parsed.fragment, '\"<>`')
    except (ValueError, UnicodeError):
        raise Refusal("INVALID_ARGUMENT", "Use an HTTP or HTTPS address without a username or password")
    # An older stored URL fits the input limit. Its navigation key can
    # expand when a browser normalizes the host or an encoded path.
    if not navigation and len(result.encode("utf-8")) > LIMITS["link_url_utf8_bytes"]:
        raise Refusal("INVALID_ARGUMENT", "The address is too long")
    return result


def comparison_url(url, *, preserve_path_caret=False):
    """Return the navigation key for a stored URL, including older spellings."""
    try:
        url = canonical_url(url, navigation=True, preserve_path_caret=preserve_path_caret)
    except Refusal:
        return None
    parsed = urlsplit(url)
    # Keep the original row key for writes. Only the navigation comparison
    # removes dot segments, including percent-escaped dots.
    parts = parsed.path.split("/")[1:]
    path = []
    for index, part in enumerate(parts):
        dots = part.lower().replace("%2e", ".")
        if dots == "..":
            if path:
                path.pop()
        elif dots != ".":
            path.append(part)
            continue
        if index == len(parts) - 1:
            path.append("")
    start = url.index("/", len(parsed.scheme) + 3)
    return url[:start] + "/" + "/".join(path) + url[start + len(parsed.path):]


def saved_link_groups(db, workspace, keys=None):
    rows = db.execute("SELECT seq,url,removed FROM workspace_links WHERE workspace_id=? ORDER BY ms DESC,seq DESC", (workspace,))
    groups = {}
    for row in rows:
        key = comparison_url(row["url"])
        if key is not None and (keys is None or key in keys):
            groups.setdefault(key, []).append(row)
    return groups


def link_item(row):
    return {"seq": row["seq"], "url": row["url"], "title": row["title"], "revision": row["revision"],
            "removed": bool(row["removed"]), "by": row["by_actor"], "ms": row["ms"]}


class WorkspaceLinks:
    def _view_workspace_links(self, db, actor, args):
        workspace = self._workspace(db, actor, args.get("workspace_id"))
        limit = _page_size(args)
        cursor = args.get("cursor")
        rows = db.execute("SELECT * FROM workspace_links WHERE workspace_id=?" +
                          (" AND seq<?" if cursor is not None else "") + " ORDER BY seq DESC LIMIT ?",
                          (workspace["id"],) + ((cursor,) if cursor is not None else ()) + (limit + 1,)).fetchall()
        return self._workspace_link_page(db, actor, workspace, rows, limit)

    def _view_topic_links_by_tag(self, db, actor, args):
        self._tag_reader(db, actor)
        topic = self._topic(db, actor, args.get("topic_id"))
        workspace = self._workspace(db, actor, topic["workspace_id"])
        _, key = _tag_name(args.get("name"))
        limit = _page_size(args)
        visible = [group[0]["seq"] for group in saved_link_groups(db, workspace["id"]).values() if not group[0]["removed"]]
        rows = db.execute(
            "SELECT l.*,count(*) OVER () AS total FROM resource_tags g INDEXED BY resource_tags_shown"
            " CROSS JOIN workspace_links l ON l.seq=CAST(g.target_id AS INTEGER)"
            " WHERE g.actor_id=:actor AND g.workspace_id=:workspace AND g.topic_id IS NULL"
            " AND g.name_key=:tag AND g.target_kind='link' AND g.state='applied'"
            " AND l.workspace_id=:workspace AND l.seq IN (SELECT value FROM json_each(:visible))"
            " AND (:before IS NULL OR l.seq<:before) ORDER BY l.seq DESC LIMIT :limit",
            dict(actor=actor, workspace=workspace["id"], tag=key, visible=json.dumps(visible),
                 before=args.get("cursor"), limit=limit + 1),
        ).fetchall()
        fields = {"key": key, "topic_id": topic["id"]}
        if "cursor" not in args:
            fields["total"] = rows[0]["total"] if rows else 0
        return self._workspace_link_page(db, actor, workspace, rows, limit, **fields)

    def _workspace_link_page(self, db, actor, workspace, rows, limit, **fields):
        marks = None
        if self._actor_kind(db, actor) == "human":
            marks = {}
            for target, key, name, revision in db.execute(
                "SELECT g.target_id,g.name_key,n.name,g.revision FROM json_each(?) i "
                "CROSS JOIN resource_tags g ON g.target_kind='link' AND g.target_id=i.value AND g.file_topic_id='' "
                "JOIN tag_names n USING(actor_id,workspace_id,name_key) "
                "WHERE g.actor_id=? AND g.workspace_id=? AND g.state='applied' ORDER BY g.name_key",
                (json.dumps([str(row["seq"]) for row in rows]), actor, workspace["id"]),
            ):
                marks.setdefault(target, []).append(dict(key=key, name=name, tag_revision=revision))

        def project(row):
            item = link_item(row)
            if marks is not None:
                item["tags"] = marks.get(str(row["seq"]), [])
            return item

        return _bounded_page({"instance_id": self.instance_id, "workspace_id": workspace["id"],
                              "reader_may_write": self._closed(db, workspace["id"]) is None,
                              "relevant_versions": {"workspace": workspace["version"]}, **fields},
                             rows, limit, project, "seq")

    def _tag_link(self, db, actor, workspace, seq):
        self._workspace(db, actor, workspace)
        if type(seq) is not int or not 1 <= seq <= 9223372036854775807:
            raise Refusal("INVALID_ARGUMENT", "Name a saved Link's sequence")
        row = db.execute("SELECT * FROM workspace_links WHERE workspace_id=? AND seq=?", (workspace, seq)).fetchone()
        if row is not None and not row["removed"]:
            key = comparison_url(row["url"])
            group = saved_link_groups(db, workspace, {key}).get(key, [])
            if group and group[0]["seq"] == seq:
                return row
        raise Refusal("FORBIDDEN", "No readable saved Link with that sequence")

    def _command_link_tag(self, db, actor, envelope):
        target = envelope["target"]
        workspace = target["workspace_id"]
        row = self._tag_link(db, actor, workspace, target["link_seq"])
        self._refuse_if_closed(db, actor, workspace)
        return set_resource_tag(
            self, db, actor, envelope, kind="link", target_id=str(row["seq"]), workspace=workspace, topic=None,
            seq=row["seq"], event="link_tags", limit_words="A saved Link holds up to 20 tags. Remove one to add another.",
        )

    def _refresh_link_tags(self, db, workspace, *, actor=None, urls=None):
        params = {"workspace": workspace, "actor": actor}
        if actor is not None:
            index = "resource_link_reader"
            selected = " AND g.actor_id=:actor"
        else:
            index = "resource_link_held"
            selected = ""
        scope = (
            " FROM resource_tags g INDEXED BY " + index +
            " WHERE g.target_kind='link' AND g.state!='cleared' AND g.workspace_id=:workspace" + selected
        )
        if db.execute("SELECT 1" + scope + " LIMIT 1", params).fetchone() is None:
            return
        keys = {comparison_url(url) for url in urls} if urls is not None else None
        groups = saved_link_groups(db, workspace, keys)
        if keys is not None:
            params["targets"] = json.dumps([str(row["seq"]) for group in groups.values() for row in group])
            scope += " AND g.target_id IN (SELECT value FROM json_each(:targets))"
        rows = db.execute(
            "SELECT g.*, EXISTS (SELECT 1 FROM workspaces w WHERE w.id=g.workspace_id AND (w.owner_id=g.actor_id "
            "OR EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=w.id AND m.actor_id=g.actor_id))) "
            "AS reachable" + scope, params,
        ).fetchall()
        visible = {str(group[0]["seq"]) for group in groups.values() if not group[0]["removed"]}
        now, touched = _now_ms(), set()
        for row in rows:
            wanted = "applied" if row["reachable"] and row["target_id"] in visible else "resting"
            if settle_resource_tag(db, row, wanted, now):
                touched.add(row["actor_id"])
        if touched:
            version = _act_version(db)
            for reader in sorted(touched):
                self._change(db, "actor", reader, "link_tags", workspace, version)

    def _command_workspace_link_set(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        if set(target) != {"workspace_id"} or set(args) != {"url", "title", "removed"}:
            raise Refusal("INVALID_ARGUMENT", "Name one outcome, address, title and removal choice")
        workspace = self._workspace(db, actor, target["workspace_id"])
        self._refuse_if_closed(db, actor, workspace["id"])
        url = self._link_write_key(db, workspace["id"], args["url"])
        title = args["title"]
        if isinstance(title, str) and unsafe_text(title):
            raise Refusal("INVALID_ARGUMENT", "The link title contains a control or invisible direction character; remove it and try again")
        if (not isinstance(title, str) or not title.strip()
                or len(title.encode("utf-8")) > LIMITS["link_title_utf8_bytes"] or type(args["removed"]) is not bool):
            raise Refusal("INVALID_ARGUMENT", "A link needs a bounded title and a true or false removal choice")
        title = title.strip()
        old = self._stored_link(db, workspace["id"], url)
        revision = old["revision"] if old else 0
        _revision(envelope["expected"], "link_revision", revision)
        if old and (old["title"], bool(old["removed"])) == (title, args["removed"]):
            return {"workspace_id": workspace["id"], "link": link_item(old), "changed": False}, []
        self._check_link_capacity(db, workspace["id"], int(old is None))
        row, change = self._store_link(db, actor, workspace["id"], url, title, args["removed"], revision + 1)
        self._refresh_link_tags(db, workspace["id"], urls=[url])
        return {"workspace_id": workspace["id"], "link": link_item(row), "changed": True}, [change]

    def _link_write_key(self, db, workspace, raw):
        try:
            url = canonical_url(raw)
        except Refusal:
            # A historical row can have an address supported by the browser
            # and excluded by today's more restrictive write validator.
            if comparison_url(raw) is None or self._stored_link(db, workspace, raw) is None:
                raise
            return raw
        if raw != url and self._stored_link(db, workspace, raw) is not None:
            return raw
        return url

    def _stored_link(self, db, workspace_id, url):
        return db.execute("SELECT * FROM workspace_links WHERE workspace_id=? AND url=?", (workspace_id, url)).fetchone()

    def _check_link_capacity(self, db, workspace_id, added):
        if added:
            count = db.execute("SELECT count(*) FROM workspace_links WHERE workspace_id=?", (workspace_id,)).fetchone()[0]
            if count + added > LIMITS["workspace_links"]:
                raise Refusal("TOO_MANY_LINKS", "This outcome has reached its saved Links limit, including removed preview overrides")

    def _link_change(self, db, workspace_id, seq, revision):
        self._change(db, "workspace", workspace_id, "workspace_link", str(seq), revision)
        return {"kind": "workspace_link", "id": str(seq), "version": revision}

    def _store_link(self, db, actor, workspace_id, url, title, removed, revision):
        db.execute("INSERT INTO workspace_links(workspace_id,url,title,revision,removed,by_actor,ms) VALUES (?,?,?,?,?,?,?) "
                   "ON CONFLICT(workspace_id,url) DO UPDATE SET title=excluded.title,revision=excluded.revision,"
                   "removed=excluded.removed,by_actor=excluded.by_actor,ms=excluded.ms",
                   (workspace_id, url, title, revision, int(removed), actor, _now_ms()))
        row = self._stored_link(db, workspace_id, url)
        return row, self._link_change(db, workspace_id, row["seq"], revision)

    def _command_workspace_link_batch_remove(self, db, actor, envelope):
        target, args = envelope["target"], envelope["args"]
        targets = args.get("targets")
        if (set(target) != {"workspace_id"} or set(args) != {"targets"} or not isinstance(targets, list)
                or not 1 <= len(targets) <= LIMITS["dossier_batch_targets"]):
            raise Refusal("INVALID_ARGUMENT", "Choose a bounded set of Links to remove from one outcome")
        workspace_id = self._workspace(db, actor, target["workspace_id"])["id"]
        self._refuse_if_closed(db, actor, workspace_id)
        unique = {}
        for each in targets:
            if not isinstance(each, dict) or set(each) != {"url", "revision"}:
                raise Refusal("INVALID_ARGUMENT", "Supply each Link address and revision")
            url, revision = self._link_write_key(db, workspace_id, each["url"]), each["revision"]
            if type(revision) is not int or revision < 0:
                raise Refusal("INVALID_ARGUMENT", "An expected Link revision is required")
            if unique.setdefault(url, revision) != revision:
                raise Refusal("INVALID_ARGUMENT", "One Link address has two expected revisions")

        plans, unchanged = [], []
        for url, revision in unique.items():
            old = self._stored_link(db, workspace_id, url)
            _revision({"link_revision": revision}, "link_revision", old["revision"] if old else 0)
            if old and old["removed"]:
                unchanged.append(url)
            else:
                plans.append((url, revision, old))
        self._check_link_capacity(db, workspace_id, sum(old is None for _, _, old in plans))

        changes, affected = [], []
        for url, revision, old in plans:
            title = old["title"] if old else "Removed preview"
            row, change = self._store_link(db, actor, workspace_id, url, title, True, revision + 1)
            changes.append({"url": url, "seq": row["seq"], "revision": row["revision"], "created": old is None})
            affected.append(change)
        if changes:
            self._refresh_link_tags(db, workspace_id, urls=[url for url, _, _ in plans])
        return {"workspace_id": workspace_id, "changes": changes, "unchanged": unchanged, "changed": bool(changes)}, affected

    def _command_workspace_link_batch_undo(self, db, actor, envelope):
        target = envelope["target"]
        if set(target) != {"workspace_id", "operation_id"} or envelope["args"]:
            raise Refusal("INVALID_ARGUMENT", "Name one outcome and the Links removal to undo")
        workspace_id = self._workspace(db, actor, target["workspace_id"])["id"]
        self._refuse_if_closed(db, actor, workspace_id)
        forward_id = _identifier(target["operation_id"], "operation_id")
        operation = db.execute("SELECT outcome FROM operations WHERE actor_id=? AND id=? AND kind='workspace.link_batch_remove'",
                               (actor, forward_id)).fetchone()
        receipt = json.loads(operation["outcome"]) if operation else {}
        forward = receipt.get("result") or {}
        if receipt.get("status") != "committed" or forward.get("workspace_id") != workspace_id:
            raise Refusal("FORBIDDEN", "No committed Links removal of yours in this outcome")
        plans = []
        for each in forward["changes"]:
            old = self._stored_link(db, workspace_id, each["url"])
            if old is None or old["seq"] != each["seq"] or not old["removed"]:
                raise Refusal("REVISION_CONFLICT", "The removed Links changed. Nothing was restored.")
            _revision({"link_revision": each["revision"]}, "link_revision", old["revision"])
            plans.append((each, old))

        affected = []
        for each, old in plans:
            revision = old["revision"] + 1
            if each["created"]:
                db.execute("DELETE FROM workspace_links WHERE seq=?", (old["seq"],))
                change = self._link_change(db, workspace_id, old["seq"], revision)
            else:
                _, change = self._store_link(db, actor, workspace_id, old["url"], old["title"], False, revision)
            affected.append(change)
        if affected:
            self._refresh_link_tags(db, workspace_id, urls=[old["url"] for _, old in plans])
        return {"workspace_id": workspace_id, "undo_of": forward_id, "urls": [each["url"] for each, _ in plans]}, affected
