from __future__ import annotations

"""The file and the command share a closed vocabulary. Only files take wall-clock strings."""

from argparse import ArgumentTypeError

from .contract import Refusal, _body, _identifier, _json
from .invite import name_key
from .knowledge import FACT_KINDS, _knowledge_text
from .knowledge_pages import _label, _wiki_date
from .wiki_views import VIEW_FILTERS, _config


MAX_BYTES = 256 * 1024
MAX_PAGES = 12
MAX_ENTRIES = 300
PAGE = {"name", "kind", "description", "notes", "sections"}
SECTION = {"name", "view", "facts", "tasks"}
VIEW = {"kind", "section", "filter", "order", "columns", "rows", "layout", "expected_unit"}
COMMON = {"subject", "words", "date_ms", "source"}
FACT = COMMON | {"kind", "field", "value", "one", "unchecked", "answers"}
TASK = COMMON | {"owner", "from"}


def too_large(limit):
    raise Refusal("TOO_LARGE", f"Wiki build accepts at most {limit}. Split the file by page.")


def _object(value, keys, path):
    if not isinstance(value, dict):
        raise Refusal("INVALID_ARGUMENT", f"Give an object for {path or 'the Wiki build'}")
    for key in value:
        if key not in keys:
            location = f"{path}.{key}" if path else key
            raise Refusal("INVALID_ARGUMENT", f"Unknown Wiki build key at {location}")


def _list(item, key, prefix):
    values = item.get(key, [])
    if not isinstance(values, list):
        raise Refusal("INVALID_ARGUMENT", f"Give an array for {prefix}{key}")
    return values


def _view(view, section, path):
    _object(view, VIEW, path)
    if "section" in view and _label(view["section"], "Section") != section:
        raise Refusal("INVALID_ARGUMENT", f"{path}.section must match its section name")
    kind = view.get("kind")
    if "filter" in view and isinstance(kind, str):
        _object(view["filter"], VIEW_FILTERS.get(kind, ()), path + ".filter")
    _config(kind, view)


def _entry(entry, path, task, parse_date):
    keys = TASK if task else FACT
    if parse_date:
        keys = keys | {"date"}
    elif not task:
        keys = keys | {"cardinality"}
    _object(entry, keys, path)
    row = dict(entry)
    for key in ("subject", "words"):
        _knowledge_text(row.get(key), path + "." + key, required=True)
    if "source" in row:
        _identifier(row["source"], path + ".source")
    if "date" in row:
        if "date_ms" in row or not isinstance(row["date"], str):
            raise Refusal("INVALID_ARGUMENT", f"Give a date string or date_ms at {path}")
        try:
            row["date_ms"] = parse_date(row.pop("date"))
        except ArgumentTypeError as error:
            raise Refusal("INVALID_ARGUMENT", f"{path}.date: {error}") from error
    _wiki_date(row.get("date_ms"))
    if task:
        if "from" in row:
            _label(row["from"], path + ".from")
        if row.get("owner") is not None:
            _identifier(row["owner"], path + ".owner")
    else:
        if row.get("kind", "fact") not in (*FACT_KINDS, "question") or row.get("kind") == "task":
            raise Refusal("INVALID_ARGUMENT", f"Choose a fact kind at {path}.kind or put a task in tasks")
        if "answers" in row:
            _identifier(row["answers"], path + ".answers")
        _label(row.get("field", "Note"), path + ".field")
        if row.get("value") is not None:
            _knowledge_text(row["value"], path + ".value")
        _knowledge_text(row.get("unchecked", ""), path + ".unchecked")
        if "one" in row:
            if type(row["one"]) is not bool or "cardinality" in row:
                raise Refusal("INVALID_ARGUMENT", f"Give a boolean for {path}.one without cardinality")
            if row.pop("one"):
                row["cardinality"] = "one"
        if "cardinality" in row and row["cardinality"] not in ("one", "many"):
            raise Refusal("INVALID_ARGUMENT", f"Give one or many for {path}.cardinality")
    return row


def build_args(spec, *, parse_date=None):
    """Validate the whole tree, without changing the request used for replay."""
    if len(_json(spec).encode("utf-8")) > MAX_BYTES:
        too_large("256 KiB")
    _object(spec, {"source", "pages"}, "")
    pages = _list(spec, "pages", "")
    if len(pages) > MAX_PAGES:
        too_large(f"{MAX_PAGES} pages")
    if not pages:
        raise Refusal("INVALID_ARGUMENT", "Give at least one page in pages")
    source = _identifier(spec.get("source"), "source message ID")
    count = 0
    result = []
    seen = set()
    for i, page in enumerate(pages):
        path = f"pages[{i}]"
        _object(page, PAGE, path)
        name = _label(page.get("name"), path + ".name")
        if name_key(name) in seen:
            raise Refusal("INVALID_ARGUMENT", f"Repeated page name at {path}.name")
        seen.add(name_key(name))
        _label(page.get("kind", "Guide"), path + ".kind")
        if "description" in page:
            _knowledge_text(page["description"], path + ".description")
        if "notes" in page:
            _body(page["notes"])
        sections = []
        names = set()
        for j, section in enumerate(_list(page, "sections", path + ".")):
            address = f"{path}.sections[{j}]"
            _object(section, SECTION, address)
            title = _label(section.get("name"), address + ".name")
            if title in names:
                raise Refusal("INVALID_ARGUMENT", f"Repeated section name at {address}.name")
            names.add(title)
            if "view" in section:
                _view(section["view"], title, address + ".view")
            saved = dict(section, name=title)
            for key in ("facts", "tasks"):
                entries = _list(section, key, address + ".")
                count += len(entries)
                if count > MAX_ENTRIES:
                    too_large(f"{MAX_ENTRIES} facts and tasks combined")
                if entries:
                    saved[key] = [_entry(entry, f"{address}.{key}[{k}]", key == "tasks", parse_date)
                                  for k, entry in enumerate(entries)]
            sections.append(saved)
        result.append(dict(page, name=name, sections=sections))
    return {"source": source, "pages": result}
