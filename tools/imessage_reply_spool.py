from __future__ import annotations

"""Hosted half of the dedicated reader's file protocol. No Messages access."""

from contextlib import contextmanager, suppress
import ctypes
from dataclasses import dataclass
import errno
import grp
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import stat
import sys
import unicodedata
import uuid

from aim_next.contract import _json
from aim_next.delivery import _now_ms
from aim_next.imessage_intake import GUID, check_guid, require, valid_alias

SPOOL = Path("/Users/Shared/TheseusMessages")
LIMIT = 16_384
DAY = 86_400_000
READ = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY
if sys.platform == "darwin":
    READ = (READ & ~os.O_NOFOLLOW) | 0x20000000  # O_NOFOLLOW_ANY, including every ancestor
    libc = ctypes.CDLL(None, use_errno=True)
    libc.acl_get_fd_np.restype = ctypes.c_void_p


def _no_acl(fd):
    if sys.platform != "darwin":
        # Non-serving fixtures.
        require("system.posix_acl_access" not in os.listxattr(fd))
        return
    acl = libc.acl_get_fd_np(fd, 0x100)  # ACL_TYPE_EXTENDED
    if not acl:
        require(ctypes.get_errno() == errno.ENOENT)
        return
    try:
        entry = ctypes.c_void_p()
        require(libc.acl_get_entry(ctypes.c_void_p(acl), 0, ctypes.byref(entry)) != 0
                and ctypes.get_errno() == errno.ENOENT)
    finally:
        libc.acl_free(ctypes.c_void_p(acl))


def _check(info, owner, group, mode):
    require(info.st_uid == owner and info.st_gid == group and stat.S_IMODE(info.st_mode) == mode)


def _identity(info):
    return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]


def _record(raw, *shapes):
    value = json.loads(raw.decode("utf-8"))
    require(isinstance(value, dict) and value.keys() in shapes and _json(value).encode("utf-8") == raw)
    return value


def _positive(value):
    return type(value) is int and 0 < value < 2**63


QUIET = re.compile(r"(" + GUID.pattern + r")\.(0|[1-9][0-9]{0,18})\.quiet")
HASH = re.compile("[0-9a-f]{64}")


def _emoji(value):
    # The Swift writer checks character boundaries. Reject additional base
    # characters, control bytes and oversize sequences again at the relay.
    if not isinstance(value, str) or not 0 < len(value.encode()) <= 16:
        return False
    # macOS may send a newer emoji than the system Python knows. Consult
    # the same Unicode data as Core, preserving the exact spelling on wire.
    from aim_next.emoji_reactions import EMOJI
    if value in EMOJI or (len(value) == 2 and all(0x1F1E6 <= ord(c) <= 0x1F1FF for c in value)):
        return True
    return (value[0].isprintable() and not value[0].isspace()
            and all(unicodedata.category(c).startswith("M") or 0x1F3FB <= ord(c) <= 0x1F3FF for c in value[1:]))


def _feedback(raw, guid, generation, order):
    common = {"v", "kind", "guid", "alias", "generation", "sent_ms"}
    reaction = common | {"target_guid", "target_from_me", "target_sent_ms", "target_digest",
                         "reaction", "removed", "emoji", "from"}
    receipt = common | {"digest", "read_ms"}
    event = _record(raw, reaction, receipt)
    now, sent = _now_ms(), event["sent_ms"]
    require(type(event["v"]) is int and event["guid"] == guid and valid_alias(event["alias"])
            and _positive(event["generation"]) and event["generation"] == generation
            and _positive(sent) and sent <= now)
    if order == 0:
        require(event.keys() == receipt and event["v"] == 4 and event["kind"] == "read"
                and isinstance(event["digest"], str) and HASH.fullmatch(event["digest"])
                and _positive(event["read_ms"]) and sent <= event["read_ms"] <= now
                and now - event["read_ms"] < DAY and event["read_ms"] - sent < 7 * DAY)
    else:
        require(event.keys() == reaction and event["v"] == 3 and event["kind"] == "tapback"
                and now - sent < DAY and type(event["removed"]) is bool
                and _positive(event["target_sent_ms"]) and event["target_sent_ms"] <= now
                and type(event["target_from_me"]) is bool and event["target_guid"] != guid
                and (event["from"] is None or valid_alias(event["from"]))
                and event["reaction"] in ("love", "like", "dislike", "laugh", "emphasize", "question", "emoji"))
        check_guid(event["target_guid"])
        digest = event["target_digest"]
        require((isinstance(digest, str) and HASH.fullmatch(digest)) if event["target_from_me"] else digest is None)
        require(_emoji(event["emoji"]) if event["reaction"] == "emoji" else event["emoji"] is None)
    return event


@dataclass(frozen=True)
class Spool:
    root: Path
    admin: int
    host: int
    reader: int
    group: int

    @classmethod
    def hosted(cls):
        require(sys.platform == "darwin")
        group = grp.getgrnam("theseusmessages")
        users = {pwd.getpwnam(name).pw_uid for name in group.gr_mem}
        host = os.geteuid()
        require(len(group.gr_mem) == len(users) == 2 and host in users and 0 not in users)
        return cls(SPOOL, 0, host, (users - {host}).pop(), group.gr_gid)

    @contextmanager
    def directory(self, name):
        require(name in ("replies", "reply-acks", "candidates"))
        root = os.open(self.root, READ | os.O_DIRECTORY)
        try:
            _check(os.fstat(root), self.admin, self.group, 0o750)
            _no_acl(root)
            fd = os.open(name, READ | os.O_DIRECTORY, dir_fd=root)
            try:
                _check(os.fstat(fd), self.host if name == "reply-acks" else self.reader, self.group, 0o2750)
                _no_acl(fd)
                yield fd
            finally:
                os.close(fd)
        finally:
            os.close(root)

    def _file(self, directory, name, owner, limit):
        info = os.stat(name, dir_fd=directory, follow_symlinks=False)
        _check(info, owner, self.group, 0o640)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= limit)
        return _identity(info)

    def _read(self, directory, name, owner, limit, expected=None):
        identity = self._file(directory, name, owner, limit)
        require(expected is None or expected == identity)
        fd = os.open(name, READ, dir_fd=directory)
        try:
            _no_acl(fd)
            require(_identity(os.fstat(fd)) == identity)
            data = os.read(fd, limit + 1)
            require(len(data) == identity[2] and self._file(directory, name, owner, limit) == identity)
            return data
        finally:
            os.close(fd)

    def _lease(self, directory):
        lease = _record(self._read(directory, "status.json", self.reader, 256),
                        {"enabled", "generation", "expires_ms"})
        require(lease["enabled"] is True and _positive(lease["generation"]) and _positive(lease["expires_ms"])
                and 0 < lease["expires_ms"] - _now_ms() <= 90_000)
        return lease["generation"]

    def stamp(self, guid, order=None):
        check_guid(guid)
        with self.directory("replies") as directory:
            generation = self._lease(directory)
            name = guid + ".json" if order is None else f"{guid}.{order}.quiet"
            identity = self._file(directory, name, self.reader, LIMIT)
            stamp = {"generation": generation, "identity": identity}
            if order is not None:
                stamp["order"] = order
            return stamp

    def feedback(self, name):
        match = QUIET.fullmatch(name)
        require(match)
        guid, order = match[1], int(match[2])
        require(order < 2**63)
        stamp = self.stamp(guid, order)
        with self.directory("replies") as directory:
            require(self._lease(directory) == stamp["generation"])
            raw = self._read(directory, name, self.reader, LIMIT, stamp["identity"])
        require(self.stamp(guid, order) == stamp)
        return _feedback(raw, guid, stamp["generation"], order), hashlib.sha256(raw).hexdigest(), stamp

    def generation(self):
        """A committed reply outlives the event file, but never its consent."""
        with self.directory("replies") as directory:
            return self._lease(directory)

    def candidate(self, directory, name, generation):
        from tools.imessage_spool import HANDLES
        require(re.fullmatch(r"[0-9a-f]{64}\.json", name) and self.generation() == generation)
        identity = self._file(directory, name, self.reader, LIMIT)
        data = self._read(directory, name, self.reader, LIMIT, identity)
        item = _record(data, {"digest", "display_name", "first_seen_ms", "guid", "identifier", "members", "v"})
        guid, identifier, members = item["guid"], item["identifier"], item["members"]
        require(type(item["v"]) is int and item["v"] == 1 and _positive(item["first_seen_ms"])
                and item["first_seen_ms"] <= _now_ms()
                and (item["display_name"] is None or isinstance(item["display_name"], str))
                and isinstance(guid, str) and re.fullmatch(r"(?:iMessage|any);\+;[!-~]{1,254}", guid)
                and isinstance(identifier, str) and re.fullmatch(r"[!-~]{1,254}", identifier)
                and isinstance(members, list) and len(members) >= 2
                and all(isinstance(h, str) and len(h) <= 254 and HANDLES.fullmatch(h) for h in members)
                and len(set(h.lower() for h in members)) == len(members) and members == sorted(members))
        digest = hashlib.sha256("\n".join([guid, *members]).encode("ascii")).hexdigest()
        require(digest == name[:-5] == item["digest"])

        def check():
            with self.directory("candidates") as current:
                require(self._file(current, name, self.reader, LIMIT) == identity)
            require(self.generation() == generation)

        check()
        return item, check

    def image_candidate(self, digest, generation):
        """Reject a matching roster even before the relay has seen the twin."""
        name = digest + ".json"
        with self.directory("candidates") as directory:
            snapshot = os.fstat(directory)
            candidate, check = self.candidate(directory, name, generation)
            with os.scandir(directory) as entries:
                for index, entry in enumerate(entries):
                    # A large, incomplete or changing snapshot leaves text alone.
                    require(index < 64)
                    if entry.name != name:
                        other, _ = self.candidate(directory, entry.name, generation)
                        require(other["members"] != candidate["members"])

        def unchanged():
            check()
            with self.directory("candidates") as directory:
                require(_identity(os.fstat(directory)) == _identity(snapshot))

        unchanged()
        return candidate["first_seen_ms"], unchanged

    def queued(self, directory):
        self._lease(directory)
        ids = []
        with os.scandir(directory) as entries:
            for i, entry in enumerate(entries):
                require(i < 144)
                quiet = QUIET.fullmatch(entry.name)
                if quiet or (entry.name.endswith(".json") and GUID.fullmatch(entry.name[:-5])):
                    try:
                        info = entry.stat(follow_symlinks=False)
                    except FileNotFoundError:
                        continue  # The reader consumed a completed receipt.
                    ids.append((info.st_mtime_ns, info.st_ino, entry.name if quiet else entry.name[:-5]))
        require(len(ids) <= 128)
        return [guid for _, _, guid in sorted(ids)]

    def payload(self, guid, stamp):
        check_guid(guid)
        with self.directory("replies") as directory:
            require(self._lease(directory) == stamp["generation"])
            raw = self._read(directory, guid + ".json", self.reader, LIMIT, stamp["identity"])
        require(self.stamp(guid) == stamp)
        direct = {"v", "guid", "generation", "sent_ms", "alias", "text"}
        group = direct | {"from"}
        event = _record(raw, direct, group)
        text = event["text"]
        require(type(event["v"]) is int and ((event["v"] == 1 and event.keys() == direct)
                or (event["v"] == 2 and event.keys() == group and valid_alias(event["from"]))))
        require(event["guid"] == guid
                and _positive(event["generation"]) and event["generation"] == stamp["generation"]
                and _positive(event["sent_ms"]) and 0 <= _now_ms() - event["sent_ms"] < DAY
                and valid_alias(event["alias"])
                and isinstance(text, str) and text.strip() and "\x00" not in text and "\ufffc" not in text
                and "file://" not in text.lower() and not text.lstrip().startswith(("/", "~/")))
        return event, hashlib.sha256(raw).hexdigest()

    def receipt_identity(self, guid):
        check_guid(guid)
        with self.directory("reply-acks") as directory:
            try:
                return self._file(directory, guid, self.host, 36)
            except FileNotFoundError:
                return None

    def cleanup(self):
        """The reader alone removes events. Reap only our finished ID files."""
        with self.directory("reply-acks") as directory, self.directory("replies") as replies:
            with os.scandir(replies) as files:
                quiet = set()
                for i, entry in enumerate(files):
                    require(i < 144)
                    match = QUIET.fullmatch(entry.name)
                    if match:
                        quiet.add(match[1])
            with os.scandir(directory) as entries:
                for entry in entries:
                    name = entry.name
                    if not GUID.fullmatch(name) or name in quiet:
                        continue
                    try:
                        os.stat(name + ".json", dir_fd=replies, follow_symlinks=False)
                    except FileNotFoundError:
                        if self._read(directory, name, self.host, 36) == name.encode("ascii"):
                            os.unlink(name, dir_fd=directory)

    def acknowledge(self, guid, stamp, prior):
        check_guid(guid)
        data = guid.encode("ascii")
        with self.directory("reply-acks") as directory:
            existing = self.receipt_identity(guid)
            if existing is not None:
                require(self._read(directory, guid, self.host, 36) == data)
                # The reader ignores any inode that predates publication.
                if existing != prior:
                    return
            temp = ".writing-" + uuid.uuid4().hex
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
            try:
                require(os.write(fd, data) == len(data))
                os.fchmod(fd, 0o640)
                os.fsync(fd)
                _no_acl(fd)
                _check(os.fstat(fd), self.host, self.group, 0o640)
                current = self.stamp(guid, stamp["order"]) if "order" in stamp else self.stamp(guid)
                require(current == stamp)
                os.replace(temp, guid, src_dir_fd=directory, dst_dir_fd=directory)
                os.fsync(directory)
            finally:
                os.close(fd)
                with suppress(FileNotFoundError):
                    os.unlink(temp, dir_fd=directory)
