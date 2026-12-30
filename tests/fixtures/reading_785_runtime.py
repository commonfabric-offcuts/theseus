from __future__ import annotations

"""Private isolated fixture Build faults; no checkout edits or Core substitution."""
import hashlib
from pathlib import Path

RESTORE = "function restoreListAnchor(saved, { painted = false } = {}) {"
FIRST = "const first = interaction || writing || field || acted ? null : reading ?? firstInView();"
# Keep both style faults on the upper pill. The lower pill shares its shadow.
ABOVE = (".new-above{position:fixed;top:12px;z-index:20;display:inline-flex;align-items:center;"
         "justify-content:center;margin:0;min-height:36px;padding:.35rem .9rem;border:0;border-radius:999px;"
         "background:var(--highlight);color:var(--highlight-ink);font-size:.875rem;font-weight:650;"
         "line-height:1.4;box-shadow:0 4px 16px rgb(0 0 0 / .18)}")
MUTATIONS = {
    "no-hold": ("app.mjs", RESTORE, RESTORE + " return;"),
    "wrong-anchor": ("app.mjs", FIRST, FIRST.replace("reading ?? firstInView()", "entries(list).at(-1)")),
    # Exercise the offset even when the pinned topic header overrides it.
    "pill-top": ("aim.css", ".new-above{position:fixed;top:12px;", ".new-above{position:fixed;top:0px!important;"),
    "pill-centre": ("aim.css", "left:anchor(--message-column center)!important;", "left:calc(anchor(--message-column center) + 40px)!important;"),
    "pill-surface": ("aim.css", ABOVE, ABOVE.replace("background:var(--highlight)", "background:transparent!important")),
    "pill-shadow": ("aim.css", ABOVE, ABOVE.replace("box-shadow:0 4px 16px rgb(0 0 0 / .18)", "box-shadow:none")),
    "fallback": ("aim.css", "left:anchor(--message-column center)!important;transform:translateX(-50%);", ""),
}


def hashes(build):
    return {name: hashlib.sha256(data).hexdigest() for name, data in build.files.items()}


class Reading785Runtime:
    def __init__(self, server, root, load):
        self.server, self.root, self.load = server, Path(root), load
        self.candidate, self.csp = server.build, server.csp
        self.history = []

    def select(self, phase):
        before = hashes(self.candidate)
        if phase == "restored":
            self.server.build, self.server.csp = self.candidate, self.csp
        else:
            name, old, new = MUTATIONS[phase]
            original = self.candidate.files[name]
            assert original.count(old.encode()) == 1, (phase, "unique source target")
            changed = original.replace(old.encode(), new.encode())
            assert changed != original and new.encode() in changed
            destination = self.root / ("reading785-" + phase)
            destination.mkdir(exist_ok=True)
            for filename, data in self.candidate.files.items():
                path = destination / filename
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(changed if filename == name else data)
            self.server.build = self.load(destination)
            # A copy without the startup archive can have a different stamp
            # even when the intended mutation never reached the public file.
            assert self.server.build.files[name] == changed, "copied public mutant has the intended bytes"
            assert self.server.build.stamp != self.candidate.stamp, "copied public mutant changes Build stamp"
            script_src = " ".join(["'self'"] + ["'%s'" % digest for digest in self.server.build.script_hashes])
            first, rest = self.csp.split("script-src ", 1)
            self.server.csp = first + "script-src " + script_src + ";" + rest.split(";", 1)[1]
        receipt = {"phase": phase, "stamp": self.server.build.stamp, "hashes": hashes(self.server.build),
                   "candidate_hashes": before, "restored": self.server.build is self.candidate,
                   "csp_sha256": hashlib.sha256(self.server.csp.encode()).hexdigest()}
        if phase == "restored":
            assert receipt["hashes"] == before and self.server.csp == self.csp, "exact candidate Build and CSP restored"
        self.history.append(receipt)
        return receipt

    def close(self):
        unrestored = self.server.build is not self.candidate
        self.select("restored")
        assert not unrestored, "Item 785 runtime was not restored by its case"
