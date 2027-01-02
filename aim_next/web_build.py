from __future__ import annotations

"""The page's files as one build: what the server serves, and the stamp that names it (docs/rails.md, "One build per document").

A server reads web/ once, as it starts, and serves those bytes until it stops,
so the stamp names exactly what it serves. A deploy stops the server, moves the
checkout on and starts it again, so a new release is a new build with a new
stamp.

The import map pins absolute and relative module specifiers to the hashes of
this document's snapshot. A module with unchanged bytes keeps its URL across
releases. The build stamp in the head identifies the whole snapshot, including
stylesheets and their relative assets, which still use /b/<stamp>/.

The page's boot (web/boot.js) is written inline where index.html names it, before
its stylesheets and every module, so it holds up no parsing and needs no
request of its own: a page whose index.html came from one server and whose
modules are asked for of the next one (a deploy between the two), or of none
(the server restarting), loads afresh on the build served, or says so, rather
than stay blank.
"""

import base64
from collections import deque
from dataclasses import dataclass, field
import gzip
import hashlib
import html
import json
import re
import threading
from pathlib import Path
from typing import Callable, Dict, Iterable, Optional, Tuple
from urllib.parse import unquote, urljoin, urlsplit

from tools.steps_for import js_string, tokenize

# What the server serves from web/ (index.html, and these suffixes): the page and what it loads.
PUBLIC = frozenset((".js", ".mjs", ".css", ".svg", ".png", ".ico", ".woff", ".woff2"))
MODULES = frozenset((".js", ".mjs"))
COMPRESSIBLE = MODULES | {".css", ".svg"}
# The entry script as index.html writes it, and the immutable asset namespaces.
ENTRY = b'<script type="module" src="/app.mjs"></script>'
MODULE_TAG = re.compile(rb'(<script type="module" src=")(/[^"?#]+\.(?:js|mjs))("></script>)')
PREFIX = "/b/"
CONTENT_PREFIX = "/c/"
# The page's boot, which index.html names as a script before its stylesheets, and which is written there inline: an
# inline script after a stylesheet would hold the page's parsing until that stylesheet came.
BOOT = "boot.js"
BOOT_TAG = b'<script src="/boot.js"></script>'
STARTUP_ARCHIVE = "startup-modules.json.gz"
STARTUP_CHUNKS = frozenset(("startup-app.mjs", "startup-look.mjs"))
STARTUP_ARCHIVE_LIMIT = 16 * 1024 * 1024  # Expanded JSON bytes, including all module facades.


def public(name: str) -> bool:
    return name in ("index.html", "passkey-sign-in.html", "passkey-setup.html") or Path(name).suffix in PUBLIC


def accepts_gzip(headers: Iterable[str]) -> bool:
    quality = {}
    for value in headers:
        for entry in value.split(","):
            coding, *parameters = entry.lower().split(";")
            coding = coding.strip()
            for parameter in parameters:
                name, _, raw = parameter.partition("=")
                if name.strip() == "q":
                    try:
                        weight = float(raw)
                    except ValueError:
                        weight = 0
                    break
            else:
                weight = 1
            quality[coding] = weight if 0 <= weight <= 1 else 0
    weight = quality.get("gzip", quality.get("*", 0))
    return weight > 0 and weight >= quality.get("identity", 0)


def module_specifiers(source: bytes):
    # The repository's JavaScript lexer skips comments, strings and templates
    # as units. Only top-level module declarations add preload dependencies.
    tokens = tokenize(source.decode("utf-8"))[0]
    depth = 0
    for index, token in enumerate(tokens[:-1]):
        if token.kind == "punc":
            if token.text in ("(", "[", "{"):
                depth += 1
            elif token.text in (")", "]", "}"):
                depth -= 1
        if depth or token.kind != "id" or token.text not in ("import", "export"):
            continue
        tail = index + 1
        first = tokens[tail]
        if token.text == "import":
            if first.kind == "str":
                yield js_string(first)[0]
                continue
            if first.kind == "id":
                tail += 1
                if tail < len(tokens) and tokens[tail].text == ",":
                    tail += 1
        elif first.text not in ("*", "{"):
            continue
        if tail >= len(tokens):
            continue
        if tokens[tail].text == "{":
            tail += 1
            while tail < len(tokens) and tokens[tail].text != "}":
                tail += 1
            tail += 1
        elif tokens[tail].text == "*":
            tail += 1
            if tail < len(tokens) and tokens[tail].text == "as":
                tail += 2
        if tail + 1 < len(tokens) and tokens[tail].text == "from" and tokens[tail + 1].kind == "str":
            yield js_string(tokens[tail + 1])[0]


def modulepreloads(files: Dict[str, bytes], imports: Dict[str, str], entries: Iterable[str]) -> str:
    queued = deque(entries)
    visited = set(queued)
    emitted = []
    while queued:
        parent = queued.popleft()
        name = unquote(urlsplit(parent).path).lstrip("/")
        for specifier in module_specifiers(files.get(name, b"")):
            if not specifier.startswith(("./", "../", "/")) or specifier.startswith("//"):
                continue
            url = urljoin(parent, specifier)
            name = unquote(urlsplit(url).path).lstrip("/")
            if url in visited or name not in files or Path(name).suffix not in MODULES:
                continue
            visited.add(url)
            queued.append(url)
            emitted.append('<link rel="modulepreload" href="%s">' % html.escape(imports['/' + name], quote=True))
    return "".join(emitted)


def _hash_files(digest, files):
    for name, data in sorted(files.items()):
        digest.update(name.encode("utf-8") + b"\0" + str(len(data)).encode("ascii") + b"\0" + data)


def _startup_modules(root, files):
    """Use the compiled graph only with the exact sources that produced it."""
    archive = root / STARTUP_ARCHIVE
    source = {name: data for name, data in files.items() if name.endswith(".mjs")}
    if not archive.is_file() or archive.is_symlink():
        return {}
    try:
        with gzip.open(archive, "rb") as readable:
            contents = readable.read(STARTUP_ARCHIVE_LIMIT + 1)
        if len(contents) > STARTUP_ARCHIVE_LIMIT:
            return {}
        packed = json.loads(contents)
    except (OSError, EOFError, ValueError):
        return {}
    if not isinstance(packed, dict) or packed.get("version") != 1 or not isinstance(packed.get("files"), dict):
        return {}
    digest = hashlib.sha256()
    _hash_files(digest, source)
    if packed.get("source") != digest.hexdigest():
        return {}
    modules = packed["files"]
    names = set(modules)
    if source.keys() - names or names - source.keys() - STARTUP_CHUNKS:
        return {}
    try:
        return {name: code.encode("utf-8") for name, code in modules.items()}
    except (AttributeError, UnicodeError):
        return {}


_UNBUILT = object()


def _content_modules(files: Dict[str, bytes]) -> Dict[str, str]:
    """Map only the current snapshot's exact module paths back to their served names."""
    paths = {}
    for name, data in files.items():
        suffix = Path(name).suffix
        if suffix in MODULES:
            digest = hashlib.sha256(data).hexdigest()[:12]
            paths[f"{CONTENT_PREFIX}{name[:-len(suffix)]}.{digest}{suffix}"] = name
    return paths


def _compress_one(name: str, data: bytes) -> Optional[bytes]:
    if Path(name).suffix in COMPRESSIBLE:
        packed = gzip.compress(data, compresslevel=5, mtime=0)
        if len(packed) < len(data):
            return packed
    return None


@dataclass(frozen=True)
class Build:
    stamp: str
    files: Dict[str, bytes]
    # The hashes of the page's inline scripts (the boot, the import map) for its Content-Security-Policy; none without an entry.
    script_hashes: Tuple[str, ...] = field(default=())
    startup_modules: Dict[str, bytes] = field(default_factory=dict)
    content_modules: Dict[str, str] = field(default_factory=dict, repr=False)
    # index.html with its entry under the build and the import map before it; computed lazily from the immutable startup snapshot.
    _index_value: Optional[bytes] = field(default=None, repr=False, compare=False)
    _index_builder: Optional[Callable[[], bytes]] = field(default=None, repr=False, compare=False)
    _index_cache: list = field(default_factory=list, repr=False, compare=False)
    _gzip_files: Dict[str, Optional[bytes]] = field(default_factory=dict, repr=False, compare=False)
    _gzip_startup_modules: Dict[str, Optional[bytes]] = field(default_factory=dict, repr=False, compare=False)
    _index_lock: threading.Lock = field(default_factory=threading.Lock, repr=False, compare=False)
    _gzip_lock: threading.Lock = field(default_factory=threading.Lock, repr=False, compare=False)

    @property
    def index(self) -> Optional[bytes]:
        if self._index_builder is None:
            return self._index_value
        if not self._index_cache:
            with self._index_lock:
                if not self._index_cache:
                    self._index_cache.append(self._index_builder())
        return self._index_cache[0]

    def immutable(self, path: str) -> bool:
        return path.startswith(PREFIX + self.stamp + "/") or path in self.content_modules

    def asset(self, path: str, query: str = "") -> Optional[bytes]:
        name = self.asset_name(path, query)
        if name in self.startup_modules and self.immutable(path):
            return self.startup_modules[name]
        return self.index if name == "index.html" else self.files.get(name)

    def gzip_asset(self, path: str, query: str = "") -> Optional[bytes]:
        name = self.asset_name(path, query)
        if name is None:
            return None
        if name in self.startup_modules and self.immutable(path):
            cache, source = self._gzip_startup_modules, self.startup_modules
        elif name in self.files:
            cache, source = self._gzip_files, self.files
        else:
            return None
        cached = cache.get(name, _UNBUILT)
        if cached is not _UNBUILT:
            return cached
        with self._gzip_lock:
            cached = cache.get(name, _UNBUILT)
            if cached is _UNBUILT:
                cached = _compress_one(name, source[name])
                cache[name] = cached
            return cached

    def asset_name(self, path: str, query: str) -> Optional[str]:
        """The file for a request's path and query, or None for a refused address.

        /b/<stamp>/<name> is this build's file when the stamp is this build's.
        /c/<stem>.<digest>.<ext> names the bytes served under that stamp.
        A path with no build is a file as it stands, for a document that is not
        a page (a check's own document, a person's console); a module asked for
        with a query is a run of a page already open (app.mjs?place=N), and
        names its build, so one with no build is refused: a page opened before
        builds were stamped loads afresh rather than run this build's code
        beside its own modules.
        """
        if path.startswith(CONTENT_PREFIX):
            return self.content_modules.get(path)
        if path.startswith(PREFIX):
            stamp, _, name = path[len(PREFIX):].partition("/")
            if stamp != self.stamp or not name or name == "index.html":
                return None
            return name
        name = path.lstrip("/") or "index.html"
        if query and Path(name).suffix in MODULES:
            return None
        return name


def load(web_root, *, content_urls: bool = True, shared_modules: Tuple[str, ...] = ()) -> Build:
    """Reads every public file under web_root once and names the build they make."""
    root = Path(web_root).resolve()
    files = {}
    for path in sorted(root.rglob("*")):
        name = path.relative_to(root).as_posix()
        if not path.is_file() or not public(path.name):
            continue
        # A link that leads out of web/ is not the page's.
        try:
            path.resolve().relative_to(root)
        except ValueError:
            continue
        files[name] = path.read_bytes()
    digest = hashlib.sha256()
    _hash_files(digest, files)
    startup = _startup_modules(root, files)
    if startup:
        digest.update(b"startup-modules\0")
        _hash_files(digest, startup)
    stamp = digest.hexdigest()[:20]
    index, script_hashes = files.get("index.html"), ()
    # The archive can replace a source module or add a chunk. Content URLs
    # and preload hints must both describe the bytes the stamped path serves.
    module_sources = {**files, **startup}
    hashed = module_sources if content_urls else {
        name: source for name, source in module_sources.items() if name in shared_modules
    }
    content_modules = _content_modules(hashed)
    index_builder = None
    if index is not None and ENTRY in index:
        if index.count(ENTRY) != 1:
            raise ValueError("index.html names its entry script more than once")
        boot = files.get(BOOT, b"").decode("utf-8")
        if not boot.strip():
            raise ValueError("index.html names its entry script and web/ has no %s to load the page afresh when its build is gone" % BOOT)
        links = index.find(b"<link")
        module_tags = list(MODULE_TAG.finditer(index))
        first_module = module_tags[0].start()
        if index.count(BOOT_TAG) != 1 or 0 <= links < index.index(BOOT_TAG) or first_module < index.index(BOOT_TAG):
            raise ValueError("index.html names its entry script, and must name %s once, before any stylesheet" % BOOT)
        if "</script" in boot.lower():
            raise ValueError("%s cannot be written inline: it holds </script" % BOOT)
        imports = {"/": PREFIX + stamp + "/", PREFIX: PREFIX}
        if content_urls:
            # Import maps do not chain. Both absolute and relative imports
            # beside a content URL must point straight to the same bytes.
            imports[CONTENT_PREFIX] = CONTENT_PREFIX
            imports.update({"/" + name: path for path, name in content_modules.items()})
            imports.update({CONTENT_PREFIX + name: path for path, name in content_modules.items()})
            module_urls = imports
            marker = '<meta name="aim-next-build" content="%s">' % stamp
        else:
            # Keep the entry stamped for opening measurements and lazy
            # modules for their relative styles. Rollup's ./ imports resolve
            # beside the stamped importer before import-map matching.
            module_urls = {"/" + name: imports["/"] + name for name in module_sources if Path(name).suffix in MODULES}
            for path, name in content_modules.items():
                imports[imports["/"] + name] = path
                imports["/" + name] = path
                module_urls["/" + name] = path
            marker = ""
        text = json.dumps({"imports": imports}, separators=(",", ":"), sort_keys=True).replace("<", r"\u003c")
        script_hashes = tuple("sha256-" + base64.b64encode(hashlib.sha256(script.encode("utf-8")).digest()).decode("ascii") for script in (boot, text))
        raw_index = index
        entries = tuple(tag[2].decode("utf-8") for tag in module_tags)

        def build_index() -> bytes:
            hints = modulepreloads(module_sources, module_urls, entries)
            setup = (marker + '<script type="importmap">%s</script>%s' % (text, hints)).encode("utf-8")

            def named_module(tag):
                path = module_urls[tag[2].decode("utf-8")]
                script = tag[1] + html.escape(path, quote=True).encode("utf-8") + tag[3]
                return setup + script if tag.start() == first_module else script

            rendered = MODULE_TAG.sub(named_module, raw_index).replace(BOOT_TAG, ("<script>%s</script>" % boot).encode("utf-8"))
            # Relative CSS assets inherit the stylesheet's stamped namespace.
            return re.sub(rb'(<link\b[^>]*\bhref=")/([^"?#]+\.css)(")',
                          lambda match: match[1] + (PREFIX + stamp + '/').encode() + match[2] + match[3], rendered)

        index = None
        index_builder = build_index
    return Build(stamp=stamp, files=files, script_hashes=script_hashes, startup_modules=startup,
                 content_modules=content_modules,
                 _index_value=index, _index_builder=index_builder)


def load_clew(web_root) -> Optional[Build]:
    """Only the checkout's own web root has a companion page. Never search a caller's sibling directories."""
    checkout = Path(__file__).resolve().parents[1]
    public_root = checkout / "clew" / "public"
    if Path(web_root).resolve() != checkout / "web":
        return None
    if public_root.resolve() != public_root or not (public_root / "index.html").is_file():
        return None
    shared = "clew-shared.mjs"
    build = load(public_root, content_urls=False, shared_modules=(shared,))
    if shared not in build.files and "./" + shared in module_specifiers(build.files.get("app.mjs", b"")):
        raise ValueError("Clew entry imports missing " + shared)
    return build
