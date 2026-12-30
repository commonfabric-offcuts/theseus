from __future__ import annotations

"""Read module addresses from the test document, independently of the URL generator."""

import json
import re


def page_imports(page, stamp):
    marker = f'<meta name="aim-next-build" content="{stamp}">'.encode()
    assert marker in page, "the page must identify the selected build"
    text, = re.findall(rb'<script type="importmap">(.*?)</script>', page, re.S)
    imports = json.loads(text)["imports"]
    entry = imports["/app.mjs"]
    assert f'<script type="module" src="{entry}"></script>'.encode() in page
    return imports


def served_path(build, name):
    return page_imports(build.index, build.stamp)["/" + name]
