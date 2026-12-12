from __future__ import annotations

import gzip
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
LANDING_KIT = ROOT / "tools" / "landing"
if str(LANDING_KIT) not in sys.path:
    sys.path.insert(0, str(LANDING_KIT))

from tools import backup_retention, releases, train  # noqa: E402
from tools.landing import (  # noqa: E402
    cause_compare,
    cleanup_released_work,
    release_group,
    startup_archive_carry,
    verify_published_release,
)


FAKE_BUNDLER = """
import gzip, hashlib, json, sys
from pathlib import Path
web = Path(__file__).resolve().parents[2] / 'web'
archive = web / 'startup-modules.json.gz'
parts = sorted(p for p in web.rglob('*.mjs'))
digest = hashlib.sha256()
files = {}
for p in parts:
    rel = p.relative_to(web).as_posix()
    raw = p.read_bytes()
    digest.update((rel + '\\0' + str(len(raw)) + '\\0').encode())
    digest.update(raw)
    files[rel] = raw.decode('utf-8')
packed = json.dumps({'version': 1, 'source': digest.hexdigest(), 'files': files}, sort_keys=True).encode('utf-8')
if '--check' in sys.argv[1:]:
    if gzip.decompress(archive.read_bytes()) != packed:
        sys.stderr.write('fixture bundle check failed\\n')
        sys.exit(1)
else:
    archive.write_bytes(gzip.compress(packed, mtime=0))
""".lstrip()


def _git(repo, *args, env=None):
    completed = subprocess.run(
        ["git", "-C", str(repo), *args],
        env=env,
        capture_output=True,
        text=True,
    )
    if completed.returncode != 0:
        raise AssertionError(f"git {' '.join(args)} failed: {completed.stderr}")
    return completed.stdout.strip()


def _init_repo_with_bundler(root):
    repo = root / "repo"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "release")
    _git(repo, "config", "user.name", "Merge Train Fixture")
    _git(repo, "config", "user.email", "merge-train@example.invalid")
    _git(repo, "config", "commit.gpgsign", "false")

    bundler = repo / "tools" / "web-bundle"
    bundler.mkdir(parents=True)
    (bundler / "bundle.mjs").write_text(FAKE_BUNDLER, encoding="utf-8")
    (bundler / "package.json").write_text('{"name":"fixture-bundler"}\n', encoding="utf-8")

    web = repo / "web"
    web.mkdir()
    (web / "app.mjs").write_text("export const base = true;\n", encoding="utf-8")
    (repo / "shared.txt").write_text("base-line\n", encoding="utf-8")

    binaries = root / "bin"
    binaries.mkdir()
    npm = binaries / "npm"
    npm.write_text('#!/bin/sh\ntest "$1" = ci && test "$2" = --ignore-scripts\n', encoding="utf-8")
    npm.chmod(0o700)
    node = binaries / "node"
    node.write_text("#!/bin/sh\nexec " + shlex.quote(sys.executable) + ' "$@"\n', encoding="utf-8")
    node.chmod(0o700)

    env = dict(os.environ, PATH=str(binaries) + os.pathsep + os.environ.get("PATH", ""))
    subprocess.run(["node", "bundle.mjs"], cwd=bundler, env=env, check=True)
    _git(repo, "add", ".")
    _git(repo, "commit", "-qm", "Base release")
    base = _git(repo, "rev-parse", "HEAD")
    return repo, base, env


def _make_carry(repo, base, branch, files, *, rebuild_archive=False, env=None, message=None, date=None):
    _git(repo, "checkout", "-q", "-B", branch, base)
    for rel, content in files.items():
        target = repo / rel
        if content is None:
            target.unlink()
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            if isinstance(content, bytes):
                target.write_bytes(content)
            else:
                target.write_text(content, encoding="utf-8")
    if rebuild_archive:
        subprocess.run(["node", "bundle.mjs"], cwd=repo / "tools" / "web-bundle", env=env, check=True)
    _git(repo, "add", "-A")
    commit_env = dict(env or os.environ)
    if date:
        commit_env["GIT_AUTHOR_DATE"] = date
        commit_env["GIT_COMMITTER_DATE"] = date
    _git(repo, "commit", "-qm", message or f"Carry {branch}", env=commit_env)
    return _git(repo, "rev-parse", "HEAD")


class OctopusFoldAndArchiveTest(unittest.TestCase):
    def test_fold_and_verify_3_and_8_clean_carries_and_refuse_invalid_counts(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo, base, env = _init_repo_with_bundler(Path(tmp).resolve())
            carries = []
            for idx in range(1, 10):
                sha = _make_carry(repo, base, f"item-{idx}", {f"notes/item-{idx}.txt": f"item {idx}\n"}, env=env)
                carries.append({"number": 100 + idx, "piece_id": f"p-{idx}", "base": base, "carry": sha, "frozen_head": sha})

            # 3-way octopus candidate
            three = carries[:3]
            created3 = release_group.create_octopus_candidate(repo, base, three, "Group 3")
            self.assertFalse(created3["archive_regenerated"])
            self.assertIsNone(created3["group_startup_archive"])
            self.assertEqual(created3["parents"], [c["carry"] for c in three])
            self.assertEqual(release_group.verify_carry(repo, created3["candidate"], base, three), created3["tree"])

            # 8-way octopus candidate (upper bound)
            eight = carries[:8]
            created8 = release_group.create_octopus_candidate(repo, base, eight, "Group 8")
            self.assertFalse(created8["archive_regenerated"])
            self.assertIsNone(created8["group_startup_archive"])
            self.assertEqual(len(created8["parents"]), 8)
            self.assertEqual(release_group.verify_carry(repo, created8["candidate"], base, eight), created8["tree"])

            # Clean group must refuse a spurious group_startup_archive receipt
            with self.assertRaisesRegex(release_group.Refused, "must not carry a regenerated"):
                release_group.verify_carry(repo, created3["candidate"], base, three, group_startup_archive={"base": base})

            # Wrong parent order refused
            with self.assertRaisesRegex(release_group.Refused, "parents, in order"):
                release_group.verify_carry(repo, created3["candidate"], base, [three[1], three[0], three[2]])

            # 9 carries refused, 1 carry refused, duplicate carry refused
            with self.assertRaisesRegex(release_group.Refused, "2 to 8 distinct"):
                release_group.fold_carries(repo, base, [c["carry"] for c in carries])
            with self.assertRaisesRegex(release_group.Refused, "2 to 8 distinct"):
                release_group.fold_carries(repo, base, [carries[0]["carry"]])
            with self.assertRaisesRegex(release_group.Refused, "2 to 8 distinct"):
                release_group.fold_carries(repo, base, [carries[0]["carry"], carries[0]["carry"]])

    def test_fold_5_carries_with_startup_archive_conflicts_regenerates_once_and_verifies(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo, base, env = _init_repo_with_bundler(Path(tmp).resolve())
            s1 = _make_carry(repo, base, "m1", {"web/m1.mjs": "export const m1 = 1;\n"}, rebuild_archive=True, env=env)
            s2 = _make_carry(repo, base, "m2", {"web/m2.mjs": "export const m2 = 2;\n"}, rebuild_archive=True, env=env)
            s3 = _make_carry(repo, base, "m3", {"web/m3.mjs": "export const m3 = 3;\n"}, rebuild_archive=True, env=env)
            s4 = _make_carry(repo, base, "doc", {"docs/guide.md": "Guide\n"}, rebuild_archive=False, env=env)
            s5 = _make_carry(repo, base, "m5", {"web/m5.mjs": "export const m5 = 5;\n"}, rebuild_archive=True, env=env)
            sources = [
                {"number": 201 + i, "piece_id": f"p-{i}", "base": base, "carry": sha, "frozen_head": sha}
                for i, sha in enumerate((s1, s2, s3, s4, s5))
            ]

            with patch.dict(os.environ, PATH=env["PATH"]):
                created = release_group.create_octopus_candidate(repo, base, sources, "5-way archive group")
                self.assertTrue(created["archive_regenerated"])
                proof = created["group_startup_archive"]
                self.assertIsInstance(proof, dict)
                self.assertEqual(proof["base"], base)
                self.assertEqual(proof["bundler_tree"], _git(repo, "rev-parse", f"{base}:tools/web-bundle"))

                # Verified carry succeeds and matches candidate tree
                verified_tree = release_group.verify_carry(
                    repo, created["candidate"], base, sources, group_startup_archive=proof
                )
                self.assertEqual(verified_tree, created["tree"])

                # Missing receipt is refused
                with self.assertRaisesRegex(release_group.Refused, "without a group_startup_archive receipt"):
                    release_group.verify_carry(repo, created["candidate"], base, sources, group_startup_archive=None)

                # Tampered receipt digest is refused
                with self.assertRaisesRegex(release_group.Refused, "differs from its saved receipt"):
                    release_group.verify_carry(
                        repo, created["candidate"], base, sources,
                        group_startup_archive=dict(proof, archive_sha256="0" * 64),
                    )

                # Tampered source outside archive with freshly built valid bundle & forged receipt is refused
                _git(repo, "checkout", "-q", "--detach", created["candidate"])
                (repo / "web" / "app.mjs").write_text("export const tampered = true;\n", encoding="utf-8")
                subprocess.run(["node", "bundle.mjs"], cwd=repo / "tools" / "web-bundle", env=env, check=True)
                _git(repo, "add", "web/app.mjs", "web/startup-modules.json.gz")
                tampered_tree = _git(repo, "write-tree")
                parent_args = [arg for s in sources for arg in ("-p", s["carry"])]
                tampered_cand = _git(repo, "commit-tree", tampered_tree, *parent_args, "-m", "Tampered")
                archive_bytes = subprocess.check_output(
                    ["git", "-C", str(repo), "cat-file", "blob", f"{tampered_tree}:web/startup-modules.json.gz"]
                )
                forged_proof = dict(
                    proof,
                    archive_sha256=hashlib.sha256(archive_bytes).hexdigest(),
                    modules_sha256=json.loads(gzip.decompress(archive_bytes))["source"],
                )
                with self.assertRaisesRegex(release_group.Refused, "changes source outside"):
                    release_group.verify_carry(
                        repo, tampered_cand, base, sources, group_startup_archive=forged_proof
                    )
                _git(repo, "reset", "--hard", "-q")

                # Deleted startup archive in a carry cannot auto-regenerate
                deleted = _make_carry(repo, base, "del-arch", {"web/startup-modules.json.gz": None}, env=env)
                with self.assertRaises(release_group.FoldConflict):
                    release_group.fold_carries(repo, base, [s1, deleted])

                # Bundler tree modified in a carry is refused during build
                bad_bundler = _make_carry(
                    repo, base, "bad-bundler",
                    {"web/mb.mjs": "export const b = 1;\n", "tools/web-bundle/extra.txt": "x\n"},
                    rebuild_archive=True, env=env,
                )
                with self.assertRaisesRegex(release_group.FoldConflict, "bundler pinned by the live base"):
                    release_group.fold_carries(repo, base, [s1, bad_bundler], build_archive=True)

                # M1.1: 4+ web carries keep ARCHIVE pinned to base across intermediate steps so Carry 4
                # conflicting on shared.txt reports ONLY ["shared.txt"], never a spurious archive conflict.
                c1 = _make_carry(repo, base, "w1", {"web/w1.mjs": "export const w1 = 1;\n", "shared.txt": "one\n"},
                                 rebuild_archive=True, env=env)
                c2 = _make_carry(repo, base, "w2", {"web/w2.mjs": "export const w2 = 2;\n"},
                                 rebuild_archive=True, env=env)
                c3 = _make_carry(repo, base, "w3", {"web/w3.mjs": "export const w3 = 3;\n"},
                                 rebuild_archive=True, env=env)
                c4_conflict = _make_carry(
                    repo, base, "w4",
                    {"web/w4.mjs": "export const w4 = 4;\n", "shared.txt": "four\n"},
                    rebuild_archive=True, env=env,
                )
                with self.assertRaises(release_group.FoldConflict) as caught:
                    release_group.fold_carries(repo, base, [c1, c2, c3, c4_conflict], build_archive=False)
                self.assertEqual(caught.exception.conflicts, ["shared.txt"])

                # m1: Non-40-hex candidate/base SHAs and mode-flipped non-archive files are refused
                with self.assertRaisesRegex(release_group.Refused, "40-character"):
                    release_group.verify_carry(repo, "not-a-sha", base, sources)
                _git(repo, "checkout", "-q", "--detach", created["candidate"])
                os.chmod(repo / "web" / "app.mjs", 0o755)
                _git(repo, "add", "web/app.mjs")
                mode_tree = _git(repo, "write-tree")
                parent_args = [arg for s in sources for arg in ("-p", s["carry"])]
                mode_cand = _git(repo, "commit-tree", mode_tree, *parent_args, "-m", "Mode flip")
                _git(repo, "reset", "--hard", "-q")
                with self.assertRaisesRegex(release_group.Refused, "changes source outside"):
                    release_group.verify_carry(repo, mode_cand, base, sources, group_startup_archive=proof)

    def test_verify_published_release_accepts_3_item_group_with_group_archive_and_rejects_tamper(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve().resolve()
            repo, base, env = _init_repo_with_bundler(root)
            s1 = _make_carry(repo, base, "g1", {"web/g1.mjs": "export const g1 = 1;\n"}, rebuild_archive=True, env=env)
            s2 = _make_carry(repo, base, "g2", {"web/g2.mjs": "export const g2 = 2;\n"}, rebuild_archive=True, env=env)
            s3 = _make_carry(repo, base, "g3", {"docs/g3.md": "Third\n"}, rebuild_archive=False, env=env)
            sources = [
                {"number": 301, "piece_id": "p-301", "base": base, "carry": s1, "frozen_head": s1},
                {"number": 302, "piece_id": "p-302", "base": base, "carry": s2, "frozen_head": s2},
                {"number": 303, "piece_id": "p-303", "base": base, "carry": s3, "frozen_head": s3},
            ]
            rows = [{"item": s["number"], "approved_head": s["frozen_head"]} for s in sources]

            with patch.dict(os.environ, PATH=env["PATH"]):
                created = release_group.create_octopus_candidate(repo, base, sources, "3-item group")
                proof = created["group_startup_archive"]
                folder = root / "301-302-303-land"
                folder.mkdir()
                spec = {
                    "base": base,
                    "source": created["candidate"],
                    "tree": created["tree"],
                    "source_piece_ids": [s["piece_id"] for s in sources],
                }
                comparison = {
                    "status": "passed",
                    "base_commit": base,
                    "candidate_commit": created["candidate"],
                    "tree": created["tree"],
                    "sources": sources,
                    "group_startup_archive": proof,
                }
                digest = hashlib.sha256(verify_published_release._json_bytes(comparison)).hexdigest()
                (folder / "GROUP-PREMERGE.json").write_text(
                    json.dumps({"comparison": comparison, "offer": {"comparison_sha256": digest}}),
                    encoding="utf-8",
                )
                result = verify_published_release.check_approved_tree(
                    repo, folder, spec, rows, created["candidate"], None, None
                )
                self.assertEqual(result, {"group_startup_archive": proof})

                # Tampering with group_startup_archive in packet refuses
                tampered_comp = dict(comparison, group_startup_archive=dict(proof, archive_sha256="f" * 64))
                tampered_digest = hashlib.sha256(verify_published_release._json_bytes(tampered_comp)).hexdigest()
                (folder / "GROUP-PREMERGE.json").write_text(
                    json.dumps({"comparison": tampered_comp, "offer": {"comparison_sha256": tampered_digest}}),
                    encoding="utf-8",
                )
                with self.assertRaisesRegex(verify_published_release.Refused, "differs from its saved receipt"):
                    verify_published_release.check_approved_tree(
                        repo, folder, spec, rows, created["candidate"], None, None
                    )

                # Mismatched member base in GROUP-PREMERGE.json is refused
                bad_sources = [dict(sources[0], base="1" * 40), sources[1], sources[2]]
                bad_comp = dict(comparison, sources=bad_sources)
                bad_digest = hashlib.sha256(verify_published_release._json_bytes(bad_comp)).hexdigest()
                (folder / "GROUP-PREMERGE.json").write_text(
                    json.dumps({"comparison": bad_comp, "offer": {"comparison_sha256": bad_digest}}),
                    encoding="utf-8",
                )
                with self.assertRaisesRegex(verify_published_release.Refused, "live predecessor"):
                    verify_published_release.check_approved_tree(
                        repo, folder, spec, rows, created["candidate"], None, None
                    )

                # M4: spec["group_startup_archive"] mismatch against saved comparison is refused
                (folder / "GROUP-PREMERGE.json").write_text(
                    json.dumps({"comparison": comparison, "offer": {"comparison_sha256": digest}}),
                    encoding="utf-8",
                )
                mismatch_spec = dict(spec, group_startup_archive=dict(proof, archive_sha256="1" * 64))
                with self.assertRaisesRegex(verify_published_release.Refused, "startup archive differs"):
                    verify_published_release.check_approved_tree(
                        repo, folder, mismatch_spec, rows, created["candidate"], None, None
                    )

                # M4: Clean 3-item group with tampered GROUP-PREMERGE.json (failed status + offer) is refused
                d1 = _make_carry(repo, base, "clean1", {"d1.txt": "1\n"}, env=env)
                d2 = _make_carry(repo, base, "clean2", {"d2.txt": "2\n"}, env=env)
                d3 = _make_carry(repo, base, "clean3", {"d3.txt": "3\n"}, env=env)
                c_sources = [
                    {"number": 401, "piece_id": "p-401", "base": base, "carry": d1, "frozen_head": d1},
                    {"number": 402, "piece_id": "p-402", "base": base, "carry": d2, "frozen_head": d2},
                    {"number": 403, "piece_id": "p-403", "base": base, "carry": d3, "frozen_head": d3},
                ]
                c_rows = [{"item": s["number"], "approved_head": s["frozen_head"]} for s in c_sources]
                c_created = release_group.create_octopus_candidate(repo, base, c_sources, "Clean 3")
                c_spec = {
                    "base": base, "source": c_created["candidate"], "tree": c_created["tree"],
                    "source_piece_ids": [s["piece_id"] for s in c_sources],
                }
                failed_comp = {
                    "status": "failed", "base_commit": base, "candidate_commit": c_created["candidate"],
                    "tree": c_created["tree"], "sources": c_sources,
                }
                failed_digest = hashlib.sha256(verify_published_release._json_bytes(failed_comp)).hexdigest()
                (folder / "GROUP-PREMERGE.json").write_text(
                    json.dumps({"comparison": failed_comp, "offer": {"comparison_sha256": failed_digest}}),
                    encoding="utf-8",
                )
                with self.assertRaisesRegex(verify_published_release.Refused, "no longer matches"):
                    verify_published_release.check_approved_tree(
                        repo, folder, c_spec, c_rows, c_created["candidate"], None, None
                    )


class PackCarriesTest(unittest.TestCase):
    def test_greedy_packing_handles_archive_conflicts_real_conflicts_duplicates_and_cap(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve().resolve()
            repo, base, env = _init_repo_with_bundler(root)
            c1 = _make_carry(repo, base, "c1", {"web/p1.mjs": "export const p1 = 1;\n", "shared.txt": "lead\n"},
                             rebuild_archive=True, env=env)
            c2 = _make_carry(repo, base, "c2", {"web/p2.mjs": "export const p2 = 2;\n"}, rebuild_archive=True, env=env)
            c_conflict = _make_carry(repo, base, "c-conf", {"shared.txt": "conflicting\n"}, env=env)
            c_extra = [
                _make_carry(repo, base, f"ok-{i}", {f"mod_{i}.txt": f"{i}\n"}, env=env)
                for i in range(3, 11)
            ]
            sources = [
                {"number": 1, "piece_id": "p-1", "base": base, "carry": c1},
                {"number": 2, "piece_id": "p-2", "base": base, "carry": c2},
                {"number": 3, "piece_id": "p-3", "base": base, "carry": c_conflict},
                {"number": 4, "piece_id": "p-4", "base": "0" * 40, "carry": c_extra[0]},
                {"number": 5, "piece_id": "p-5", "base": base, "carry": c2},
                {"number": 1, "piece_id": "p-dup-num", "base": base, "carry": c_extra[1]},
                *[
                    {"number": 10 + i, "piece_id": f"p-{10 + i}", "base": base, "carry": sha}
                    for i, sha in enumerate(c_extra)
                ],
            ]

            with patch.dict(os.environ, PATH=env["PATH"]):
                packed = release_group.pack_carries(repo, base, sources, max_size=8, build_archive=True)
                self.assertEqual([s["number"] for s in packed["packed"]], [1, 2, 10, 11, 12, 13, 14, 15])
                self.assertTrue(packed["archive_regenerated"])
                self.assertIsNotNone(packed["group_startup_archive"])

                reasons = [(d["source"]["number"], d["reason"], d["conflicts"]) for d in packed["deferred"]]
                self.assertEqual(
                    reasons,
                    [
                        (3, "conflict", ["shared.txt"]),
                        (4, "different_base", []),
                        (5, "duplicate_carry", []),
                        (1, "duplicate_carry", []),
                        (16, "batch_cap", []),
                        (17, "batch_cap", []),
                    ],
                )

                # Single surviving lead returns 1-item pack cleanly
                solo = release_group.pack_carries(
                    repo, base,
                    [sources[0], sources[2]],
                    max_size=8,
                )
                self.assertEqual([s["number"] for s in solo["packed"]], [1])
                self.assertFalse(solo["archive_regenerated"])
                self.assertEqual(solo["tree"], _git(repo, "rev-parse", f"{c1}^{{tree}}"))

                # CLI `pack` subcommand
                sources_file = root / "sources.json"
                sources_file.write_text(json.dumps(sources[:4]), encoding="utf-8")
                cli = subprocess.run(
                    [
                        sys.executable, "-I", str(LANDING_KIT / "release_group.py"),
                        "pack", "--repo", str(repo), "--base", base,
                        "--sources", str(sources_file), "--max-size", "4", "--build-archive",
                    ],
                    env=env, capture_output=True, text=True, check=True,
                )
                parsed = json.loads(cli.stdout)
                self.assertEqual([s["number"] for s in parsed["packed"]], [1, 2])
                self.assertTrue(parsed["archive_regenerated"])

            # Fail closed on out-of-range max_size and malformed sources
            for bad_cap in (0, 9, True, "4"):
                with self.assertRaisesRegex(release_group.Refused, "max_size"):
                    release_group.pack_carries(repo, base, sources[:2], max_size=bad_cap)
            for bad_sources in ({}, ["not-a-dict"], [{"number": [1], "base": base, "carry": c1}]):
                with self.assertRaises(release_group.Refused):
                    release_group.pack_carries(repo, base, bad_sources)

    def test_pack_defers_bundler_change_symlink_non_ancestor_noop_and_null_number_dups(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve().resolve()
            repo, base, env = _init_repo_with_bundler(root)
            c1 = _make_carry(repo, base, "pk1", {"web/pk1.mjs": "export const k = 1;\n"}, rebuild_archive=True, env=env)
            c_bundler = _make_carry(
                repo, base, "pk-bundler",
                {"web/pkb.mjs": "export const b = 1;\n", "tools/web-bundle/extra.txt": "x\n"},
                rebuild_archive=True, env=env,
            )
            # Symlink under web/ alongside archive conflict
            _git(repo, "checkout", "-q", "-B", "pk-sym", base)
            (repo / "web" / "pks.mjs").write_text("export const s = 1;\n", encoding="utf-8")
            subprocess.run(["node", "bundle.mjs"], cwd=repo / "tools" / "web-bundle", env=env, check=True)
            os.symlink("app.mjs", repo / "web" / "link.mjs")
            _git(repo, "add", "-A")
            _git(repo, "commit", "-qm", "Symlink in web")
            c_symlink = _git(repo, "rev-parse", "HEAD")

            # Unrelated orphan commit (not descending from base)
            _git(repo, "checkout", "-q", "--orphan", "pk-orphan")
            _git(repo, "rm", "-rf", "-q", ".")
            (repo / "orphan.txt").write_text("orphan\n", encoding="utf-8")
            _git(repo, "add", "orphan.txt")
            _git(repo, "commit", "-qm", "Orphan")
            c_orphan = _git(repo, "rev-parse", "HEAD")

            c_ok = _make_carry(repo, base, "pk-ok", {"web/pk2.mjs": "export const k2 = 2;\n"}, rebuild_archive=True, env=env)
            c_dup_null = _make_carry(repo, base, "pk-dup", {"ok.txt": "ok\n"}, env=env)
            sources = [
                {"number": 10, "piece_id": "p-10", "base": base, "carry": c1},
                {"number": 11, "piece_id": "p-11", "base": base, "carry": c_bundler},
                {"number": 12, "piece_id": "p-12", "base": base, "carry": c_symlink},
                {"number": 13, "piece_id": "p-13", "base": base, "carry": c_orphan},
                {"number": 14, "piece_id": "p-14", "base": base, "carry": base},
                {"number": None, "item": 10, "piece_id": "p-15", "base": base, "carry": c_dup_null},
                {"number": 16, "piece_id": "p-16", "base": base, "carry": c_ok},
            ]
            with patch.dict(os.environ, PATH=env["PATH"]):
                packed = release_group.pack_carries(repo, base, sources, max_size=8, build_archive=True)
                self.assertEqual([s["number"] for s in packed["packed"]], [10, 16])
                self.assertTrue(packed["archive_regenerated"])
                self.assertIsNotNone(packed["group_startup_archive"])
                reasons = [(d["source"].get("number") or d["source"].get("item"), d["reason"], d["conflicts"])
                           for d in packed["deferred"]]
                self.assertEqual(
                    reasons,
                    [
                        (11, "conflict", ["tools/web-bundle"]),
                        (12, "conflict", ["web/link.mjs"]),
                        (13, "not_based_on_live", []),
                        (14, "not_based_on_live", []),
                        (10, "duplicate_carry", []),
                    ],
                )
                # Malformed CLI pack JSON exits 2 cleanly (no raw traceback)
                bad_file = root / "bad.json"
                bad_file.write_text('{"not": "a list"}\n', encoding="utf-8")
                bad_cli = subprocess.run(
                    [sys.executable, "-I", str(LANDING_KIT / "release_group.py"),
                     "pack", "--repo", str(repo), "--base", base, "--sources", str(bad_file)],
                    env=env, capture_output=True, text=True,
                )
                self.assertEqual(bad_cli.returncode, 2)
                self.assertNotIn("Traceback", bad_cli.stderr)


class BisectSourcesTest(unittest.TestCase):
    def test_single_culprit_in_8_items_has_no_duplicate_probes_and_exact_partition(self):
        sources = [{"number": 100 + i} for i in range(1, 9)]
        seen = set()

        def runner(sub):
            key = tuple(s["number"] for s in sub)
            self.assertNotIn(key, seen, f"duplicate probe for {key}")
            seen.add(key)
            return 106 not in key

        result = release_group.bisect_sources(sources, runner)
        self.assertEqual([s["number"] for s in result["passing"]], [101, 102, 103, 104, 105, 107, 108])
        self.assertEqual([s["number"] for s in result["culprits"]], [106])
        self.assertLessEqual(len(result["probes"]), 8)

    def test_multiple_culprits_and_all_failing_and_single_refused(self):
        sources = [{"number": 200 + i} for i in range(1, 9)]
        result = release_group.bisect_sources(sources, lambda sub: not ({202, 207} & {s["number"] for s in sub}))
        self.assertEqual([s["number"] for s in result["passing"]], [201, 203, 204, 205, 206, 208])
        self.assertEqual([s["number"] for s in result["culprits"]], [202, 207])

        # Two failing items: exactly 2 probes, zero duplicates
        two = [{"number": 1}, {"number": 2}]
        both_bad = release_group.bisect_sources(two, lambda _sub: False)
        self.assertEqual(both_bad["passing"], [])
        self.assertEqual([s["number"] for s in both_bad["culprits"]], [1, 2])
        self.assertEqual(len(both_bad["probes"]), 2)

        with self.assertRaisesRegex(release_group.Refused, "at least two"):
            release_group.bisect_sources([{"number": 1}], lambda _sub: True)

    def test_cross_half_and_secondary_interactions_preserve_verified_passing_and_partition(self):
        # Pure cross-half interaction: 101 + 103 fails together, each half passes
        four = [{"number": 101}, {"number": 102}, {"number": 103}, {"number": 104}]
        inter = release_group.bisect_sources(
            four,
            lambda sub: not ({101, 103} <= {s["number"] for s in sub}),
        )
        self.assertEqual([s["number"] for s in inter["passing"]], [101, 102])
        self.assertEqual([s["number"] for s in inter["culprits"]], [103, 104])
        self.assertEqual(len(inter["probes"]), 2)

        # Single culprit (103) + secondary cross-half interaction (101 + 104)
        def combined_bad(sub):
            nums = {s["number"] for s in sub}
            return 103 not in nums and not ({101, 104} <= nums)

        res = release_group.bisect_sources(four, combined_bad)
        self.assertEqual([s["number"] for s in res["passing"]], [101, 102])
        self.assertEqual([s["number"] for s in res["culprits"]], [103, 104])
        self.assertTrue(combined_bad(res["passing"]))

        # Odd sizes (3, 5, 7) and {"number": None, "item": N}
        for size, bad in ((3, 2), (5, 4), (7, 6)):
            odd = [{"number": None, "item": i} for i in range(1, size + 1)]
            out = release_group.bisect_sources(odd, lambda sub, b=bad: b not in {s["item"] for s in sub})
            self.assertEqual([s["item"] for s in out["culprits"]], [bad])
            self.assertEqual([s["item"] for s in out["passing"]], [i for i in range(1, size + 1) if i != bad])
            self.assertTrue(all(None not in p["items"] for p in out["probes"]))
        with self.assertRaises(release_group.Refused):
            release_group.bisect_sources(["not-a-dict", {}], lambda _sub: True)


class TrainAndReleasesMultiItemTest(unittest.TestCase):
    def _build_octopus_merge(self, repo, base, items, *, collapse_last_two=False, drop_claim_idx=None):
        carries = []
        for idx, number in enumerate(items):
            date = f"2026-01-{20 - idx:02d}T12:00:00Z"
            claim = "Docs only" if idx == drop_claim_idx else f"Pipeline: {number}"
            sha = _make_carry(
                repo, base, f"item-{number}",
                {f"aim_next/m_{number}.py": f"VALUE = {number}\n"},
                message=f"Item {number}\n\n{claim}",
                date=date,
            )
            carries.append(sha)
        folded = release_group.fold_carries(repo, base, carries, build_archive=False, write_to_repo=True)
        if collapse_last_two:
            # Collapse carries[1] and carries[2] into one nested merge so all 3 approved_heads
            # remain ancestors of the final merge, yet the octopus candidate only has 2 parents!
            sub_fold = release_group.fold_carries(repo, base, carries[1:], build_archive=False, write_to_repo=True)
            nested = _git(repo, "commit-tree", sub_fold["tree"], "-p", carries[1], "-p", carries[2], "-m", "Nested")
            parents = [carries[0], nested]
        else:
            parents = carries
        parent_args = [arg for sha in parents for arg in ("-p", sha)]
        candidate = _git(repo, "commit-tree", folded["tree"], *parent_args, "-m", "Octopus candidate")
        trailer = "Pipeline: " + ", ".join(map(str, items))
        merge = _git(repo, "commit-tree", folded["tree"], "-p", base, "-p", candidate, "-m", f"Merge group\n\n{trailer}")
        return carries, candidate, merge, folded["tree"]

    def test_train_load_judge_and_shipped_group_support_3_and_8_items_and_reject_9_or_bad_parents(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve().resolve()
            repo, base, _ = _init_repo_with_bundler(root)
            git_fn = lambda *args: subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)

            for count in (3, 8):
                items = [500 + i for i in range(count)]
                carries, candidate, merge, tree = self._build_octopus_merge(repo, base, items)
                train_path = root / f"train-{count}.json"
                train_doc = {
                    "pr": 99,
                    "merge_commit": merge,
                    "merged_tree": tree,
                    "kind": "ordinary",
                    "ordinary_group": True,
                    "items": [{"item": n, "approved_head": sha, "review": f"m-rev-{n}"} for n, sha in zip(items, carries)],
                    "hosted_run": None,
                    "judgment": None,
                }
                train_path.write_text(json.dumps(train_doc), encoding="utf-8")

                class FakeGitHub:
                    def get(self, path):
                        if path == "repos/org/repo/pulls/99":
                            return {
                                "number": 99,
                                "state": "closed",
                                "merged": True,
                                "merge_commit_sha": merge,
                                "base": {"ref": "release", "sha": base},
                                "head": {"ref": "group", "sha": candidate},
                                "html_url": "https://example.invalid/pr/99",
                            }
                        if path == f"repos/org/repo/compare/{merge}...release":
                            return {
                                "status": "identical",
                                "ahead_by": 0,
                                "behind_by": 0,
                                "base_commit": {"sha": merge},
                                "merge_base_commit": {"sha": merge},
                            }
                        if path.startswith("repos/org/repo/actions/runs"):
                            return {"workflow_runs": []}
                        raise train.Unreadable(f"unexpected path {path}")

                judged = train.judge(train_path, merge, base, "release", "org/repo", git_fn, FakeGitHub())
                self.assertEqual(judged["group_head"], candidate)
                self.assertEqual(judged["group_carries"], carries)
                self.assertEqual([row["item"] for row in judged["items"]], items)

                # shipped_group preserves exact approved order despite reverse commit timestamps
                merge_log = subprocess.check_output(releases.log_argv(repo, base, merge), text=True)
                source_logs = [
                    subprocess.check_output(releases.log_argv(repo, base, carry, topo_order=True), text=True)
                    for carry in carries
                ]
                shipped_items, _ = releases.shipped_group(merge_log, merge, candidate, items, source_logs)
                self.assertEqual(shipped_items, items)

            # 9-item ordinary_group refused by train.load
            nine = root / "train-9.json"
            nine.write_text(json.dumps({
                "pr": 100, "merge_commit": "a" * 40, "merged_tree": "b" * 40,
                "kind": "ordinary", "ordinary_group": True,
                "items": [{"item": 600 + i, "approved_head": "c" * 40, "review": "m-r"} for i in range(9)],
                "hosted_run": None, "judgment": None,
            }), encoding="utf-8")
            with self.assertRaisesRegex(train.Refused, "2 to 8 distinct"):
                train.load(nine)

            # Duplicate item in 3-item ordinary_group refused by train.load
            dup = root / "train-dup.json"
            dup.write_text(json.dumps({
                "pr": 101, "merge_commit": "a" * 40, "merged_tree": "b" * 40,
                "kind": "ordinary", "ordinary_group": True,
                "items": [
                    {"item": 701, "approved_head": "c" * 40, "review": "m-1"},
                    {"item": 702, "approved_head": "d" * 40, "review": "m-2"},
                    {"item": 701, "approved_head": "e" * 40, "review": "m-3"},
                ],
                "hosted_run": None, "judgment": None,
            }), encoding="utf-8")
            with self.assertRaisesRegex(train.Refused, "2 to 8 distinct"):
                train.load(dup)

            # 3-item ordinary_group whose octopus candidate has only 2 parents (nesting 2 carries) refused by train.judge
            items3 = [801, 802, 803]
            carries3, cand_short, merge_short, tree_short = self._build_octopus_merge(
                repo, base, items3, collapse_last_two=True
            )
            short_path = root / "train-short.json"
            short_path.write_text(json.dumps({
                "pr": 102, "merge_commit": merge_short, "merged_tree": tree_short,
                "kind": "ordinary", "ordinary_group": True,
                "items": [{"item": n, "approved_head": sha, "review": f"m-{n}"} for n, sha in zip(items3, carries3)],
                "hosted_run": None, "judgment": None,
            }), encoding="utf-8")

            class ShortGitHub:
                def get(self, path):
                    if path == "repos/org/repo/pulls/102":
                        return {
                            "number": 102,
                            "state": "closed",
                            "merged": True,
                            "merge_commit_sha": merge_short,
                            "base": {"ref": "release", "sha": base},
                            "head": {"ref": "group-short", "sha": cand_short},
                            "html_url": "https://example.invalid/pr/102",
                        }
                    if path == f"repos/org/repo/compare/{merge_short}...release":
                        return {
                            "status": "identical",
                            "ahead_by": 0,
                            "behind_by": 0,
                            "base_commit": {"sha": merge_short},
                            "merge_base_commit": {"sha": merge_short},
                        }
                    if path.startswith("repos/org/repo/actions/runs"):
                        return {"workflow_runs": []}
                    raise train.Unreadable(f"unexpected path {path}")

            with self.assertRaisesRegex(train.Refused, "join all approved sources"):
                train.judge(short_path, merge_short, base, "release", "org/repo", git_fn, ShortGitHub())

            # C2: Duplicate carry parents [C1, C1, C2] refused by train.judge
            dup_cand = _git(repo, "commit-tree", tree_short, "-p", carries3[0], "-p", carries3[0], "-p", carries3[2],
                            "-m", "Dup parent")
            dup_merge = _git(repo, "commit-tree", tree_short, "-p", base, "-p", dup_cand,
                             "-m", "Merge dup\n\nPipeline: 801, 802, 803")
            dup_train = root / "train-dup-parents.json"
            dup_train.write_text(json.dumps({
                "pr": 103, "merge_commit": dup_merge, "merged_tree": tree_short,
                "kind": "ordinary", "ordinary_group": True,
                "items": [
                    {"item": 801, "approved_head": carries3[0], "review": "m-1"},
                    {"item": 802, "approved_head": carries3[0], "review": "m-2"},
                    {"item": 803, "approved_head": carries3[2], "review": "m-3"},
                ],
                "hosted_run": None, "judgment": None,
            }), encoding="utf-8")

            class DupGitHub:
                def get(self, path):
                    if path == "repos/org/repo/pulls/103":
                        return {
                            "number": 103, "state": "closed", "merged": True, "merge_commit_sha": dup_merge,
                            "base": {"ref": "release", "sha": base}, "head": {"ref": "dup", "sha": dup_cand},
                            "html_url": "https://example.invalid/pr/103",
                        }
                    if path == f"repos/org/repo/compare/{dup_merge}...release":
                        return {"status": "identical", "ahead_by": 0, "behind_by": 0,
                                "base_commit": {"sha": dup_merge}, "merge_base_commit": {"sha": dup_merge}}
                    if path.startswith("repos/org/repo/actions/runs"):
                        return {"workflow_runs": []}
                    raise train.Unreadable(path)

            with self.assertRaisesRegex(train.Refused, "join all approved sources"):
                train.judge(dup_train, dup_merge, base, "release", "org/repo", git_fn, DupGitHub())

            # C2: Stale-base carries (not descending from newer `live`) refused by train.judge
            newer_live = _make_carry(repo, base, "release-newer", {"live_only.txt": "must not revert\n"})
            # Build clean 3-parent octopus on OLD `base` and force-merge onto `newer_live`
            carries_stale, cand_stale, _, tree_stale = self._build_octopus_merge(repo, base, [901, 902, 903])
            stale_merge = _git(repo, "commit-tree", tree_stale, "-p", newer_live, "-p", cand_stale,
                               "-m", "Stale revert\n\nPipeline: 901, 902, 903")
            stale_train = root / "train-stale.json"
            stale_train.write_text(json.dumps({
                "pr": 104, "merge_commit": stale_merge, "merged_tree": tree_stale,
                "kind": "ordinary", "ordinary_group": True,
                "items": [{"item": n, "approved_head": sha, "review": f"m-{n}"}
                          for n, sha in zip((901, 902, 903), carries_stale)],
                "hosted_run": None, "judgment": None,
            }), encoding="utf-8")

            class StaleGitHub:
                def get(self, path):
                    if path == "repos/org/repo/pulls/104":
                        return {
                            "number": 104, "state": "closed", "merged": True, "merge_commit_sha": stale_merge,
                            "base": {"ref": "release", "sha": newer_live}, "head": {"ref": "stale", "sha": cand_stale},
                            "html_url": "https://example.invalid/pr/104",
                        }
                    if path == f"repos/org/repo/compare/{stale_merge}...release":
                        return {"status": "identical", "ahead_by": 0, "behind_by": 0,
                                "base_commit": {"sha": stale_merge}, "merge_base_commit": {"sha": stale_merge}}
                    if path.startswith("repos/org/repo/actions/runs"):
                        return {"workflow_runs": []}
                    raise train.Unreadable(path)

            with self.assertRaisesRegex(train.Refused, "live predecessor and the unchanged pull request tree"):
                train.judge(stale_train, stale_merge, newer_live, "release", "org/repo", git_fn, StaleGitHub())


class LandingScriptsMultiItemTest(unittest.TestCase):
    def _setup_seat(self, root):
        kit = root / "kit"
        shutil.copytree(LANDING_KIT, kit)
        (root / "lane_lock.py").write_text("# stub\n", encoding="utf-8")
        (root / "with_comparison.py").write_text("# stub\n", encoding="utf-8")
        aim_next = root / "aim_next"
        aim_next.mkdir()
        (aim_next / "host_work.py").write_text("# stub\n", encoding="utf-8")
        # Keep the relative layout expected by check_inputs.py:
        # KIT = root/tools/landing, ../lane_lock.py = root/tools/lane_lock.py, ../../aim_next/host_work.py
        tools_dir = root / "tools"
        tools_dir.mkdir()
        actual_kit = tools_dir / "landing"
        kit.rename(actual_kit)
        (root / "lane_lock.py").rename(tools_dir / "lane_lock.py")
        (root / "with_comparison.py").rename(tools_dir / "with_comparison.py")

        work = root / "work"
        posts = root / "posts"
        live = root / "live"
        coord = root / "coord"
        for d in (work, posts, live / "bin", coord):
            d.mkdir(parents=True, exist_ok=True)
        (live / "bin" / "aim-next").write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        (live / "bin" / "aim-next").chmod(0o700)
        ship = root / "ship.py"
        ship.write_text("# ship\n", encoding="utf-8")
        (coord / "deploy-trains.json").write_text("{}\n", encoding="utf-8")
        (coord / "guard.json").write_text("{}\n", encoding="utf-8")

        instance_dir = root / "instance"
        instance_dir.mkdir(parents=True, exist_ok=True)
        profile = root / "profile.json"
        profile.write_text(json.dumps({
            "v": 2,
            "db_path": str((instance_dir / "data.sqlite3").resolve()),
            "actor_id": "neon",
        }) + "\n", encoding="utf-8")
        profile.chmod(0o600)
        cfg = root / "landing.json"
        cfg.write_text(json.dumps({
            "seat": "neon",
            "work": str(work),
            "worktrees": str(root / "wts"),
            "scratch": str(root / "scratch"),
            "posts": str(posts),
            "live": str(live),
            "clone": str(root / "clone"),
            "coordinator": str(coord),
            "ship": str(ship),
            "guard": "guard.json",
            "instance": str(root / "instance"),
            "profile": str(root / "profile.json"),
            "workspace": "w1",
            "remote": "origin",
            "repo": "org/repo",
            "release_branch": "release",
            "cards_note": "n-cards",
            "releases_topic": "t-releases",
            "dossier_tells": "build-master",
        }), encoding="utf-8")
        cfg.chmod(0o600)
        env = dict(os.environ, THESEUS_LANDING_CONFIG=str(cfg))
        env.pop("THESEUS_INSTANCE", None)
        return actual_kit, work, posts, env

    def test_new_folder_and_cleanup_and_land_ordinary_support_3_to_8_items(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve().resolve()
            kit, work, posts, env = self._setup_seat(root)

            # 3-item and 8-item folders succeed
            ok3 = subprocess.run(["/bin/bash", str(kit / "new_folder.sh"), "101-102-103"],
                                 env=env, capture_output=True, text=True)
            self.assertEqual(ok3.returncode, 0, ok3.stdout + ok3.stderr)
            ok8 = subprocess.run(["/bin/bash", str(kit / "new_folder.sh"), "1-2-3-4-5-6-7-8"],
                                 env=env, capture_output=True, text=True)
            self.assertEqual(ok8.returncode, 0, ok8.stdout + ok8.stderr)

            # 9-item, duplicate, and missing-arg folders are refused cleanly
            bad9 = subprocess.run(["/bin/bash", str(kit / "new_folder.sh"), "1-2-3-4-5-6-7-8-9"],
                                  env=env, capture_output=True, text=True)
            self.assertEqual(bad9.returncode, 2)
            bad_dup = subprocess.run(["/bin/bash", str(kit / "new_folder.sh"), "101-102-101"],
                                     env=env, capture_output=True, text=True)
            self.assertEqual(bad_dup.returncode, 2)
            bad_empty = subprocess.run(["/bin/bash", str(kit / "new_folder.sh")],
                                       env=env, capture_output=True, text=True)
            self.assertEqual(bad_empty.returncode, 2)

            # Malformed / duplicate folders are skipped safely by cleanup_released_work.read_specs (M6)
            bad_spec_dir = work / "201-202-203-land"
            bad_spec_dir.mkdir()
            (bad_spec_dir / "SPEC.json").write_text(json.dumps({"source_piece_ids": [], "items": 123}), encoding="utf-8")
            dup_spec_dir = work / "201-201-land"
            dup_spec_dir.mkdir()
            (dup_spec_dir / "SPEC.json").write_text(json.dumps({"source_piece_ids": [], "items": [201, 201]}), encoding="utf-8")

            # cleanup_released_work.read_specs recognizes 3-item and 8-item group folders
            specs = cleanup_released_work.read_specs(work, include_undeclared=True)
            names = sorted(folder.name for folder, _ in specs)
            self.assertEqual(names, ["1-2-3-4-5-6-7-8-land", "101-102-103-land"])

            # C1: backup_retention recognizes and protects 3-to-8-item landing folders and rejects 9-item
            self.assertIsNotNone(backup_retention.LANDING_NAME.fullmatch("101-102-103-land"))
            self.assertIsNotNone(backup_retention.LANDING_NAME.fullmatch("1-2-3-4-5-6-7-8-land"))
            self.assertIsNone(backup_retention.LANDING_NAME.fullmatch("1-2-3-4-5-6-7-8-9-land"))
            backups_dir = root / "backups"
            backups_dir.mkdir()
            bundle = backups_dir / "pre-merge-20261211T170000"
            bundle.mkdir()
            (work / "101-102-103-land" / "BACKUP-VERIFIED.json").write_text(
                json.dumps({"bundle_path": str(bundle)}), encoding="utf-8"
            )
            self.assertIn(bundle, backup_retention._landing_bundles(work, backups_dir))

            # m3: cause_compare normalizes multi-item worktree names
            self.assertEqual(
                cause_compare.normalize("warp-land-101-102-103/web/app.mjs:42"),
                "<tree>/web/app.mjs:<line>",
            )

            # land_ordinary.sh verifies EVERY member's card draft, ITEM == items[0], and IFS safety (M5)
            folder3 = work / "101-102-103-land"
            (folder3 / "MERGE-BODY.txt").write_text("Pipeline: 101, 102, 103\n", encoding="utf-8")
            (posts / "dossier-101.txt").write_text("Evidence: EVIDENCE_TO_FILL\n", encoding="utf-8")
            (posts / "card-101.md").write_text("card 101\n", encoding="utf-8")
            (posts / "card-102.md").write_text("card 102\n", encoding="utf-8")
            missing = subprocess.run(
                ["/bin/bash", str(kit / "land_ordinary.sh"), "101", str(root / "wt-101"), str(folder3)],
                env=dict(env, IFS="\n"), capture_output=True, text=True,
            )
            self.assertEqual(missing.returncode, 2)
            self.assertIn("card-103.md", missing.stdout)
            wrong_lead = subprocess.run(
                ["/bin/bash", str(kit / "land_ordinary.sh"), "999", str(root / "wt-999"), str(folder3)],
                env=env, capture_output=True, text=True,
            )
            self.assertEqual(wrong_lead.returncode, 2)

    def test_dossier_evidence_formats_3_item_group_proofs_with_all_members(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve().resolve()
            kit, work, posts, env = self._setup_seat(root)
            base, cand, merge, tree = "a" * 40, "b" * 40, "c" * 40, "d" * 40
            items = [101, 102, 103]
            piece_ids = ["p-101", "p-102", "p-103"]
            heads = ["1" * 40, "2" * 40, "3" * 40]
            folder = work / "101-102-103-land"
            attempt = folder / "attempts" / "a1"
            attempt.mkdir(parents=True)
            (attempt / "node-suite.exit").write_text("0\n", encoding="utf-8")
            (attempt / "node-suite.out").write_text(
                "carry: tests 10 pass 10 fail 0\n"
                "live: tests 10 pass 10 fail 0\n"
                "no new node failure\n"
                "every case that passed on live runs on the carry (10 cases, 0 stopped with a named reason)\n",
                encoding="utf-8",
            )
            (attempt / "land.out").write_text(
                '06-migrate {"skipped": true, "schema": "12", "why": "ordinary"}\n'
                f"DEPLOY EXIT0 {merge}\n",
                encoding="utf-8",
            )
            sources = [
                {
                    "number": n, "piece_id": p, "frozen_head": h, "carry": h, "base": base,
                    "observation": {"approval": {"at_ms": 1_700_000_000_000}},
                }
                for n, p, h in zip(items, piece_ids, heads)
            ]
            comparison = {
                "status": "passed", "base_commit": base, "candidate_commit": cand, "tree": tree, "sources": sources
            }
            comp_bytes = (json.dumps(comparison, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8")
            offer = {
                "message_id": "m-offer", "plan_revision": 4,
                "comparison_sha256": hashlib.sha256(comp_bytes).hexdigest(),
            }
            spec = {
                "items": items, "piece": piece_ids[0], "source_piece_ids": piece_ids,
                "base": base, "source": cand, "tree": tree, "release": 750, "topic": "t-1",
            }
            (folder / "SPEC.json").write_text(json.dumps(spec), encoding="utf-8")
            (folder / "GROUP-PREMERGE.json").write_text(
                json.dumps({"offer": offer, "comparison": comparison}), encoding="utf-8"
            )
            (folder / "ORDINARY-GROUP.json").write_text(
                json.dumps({"merge_commit": merge, "parents": [base, cand],
                            "offer_message_id": "m-offer", "plan_revision": 4}),
                encoding="utf-8",
            )
            predeploy = {
                "item": {
                    "piece": {
                        "id": "r-750", "kind": "release", "release_number": 750, "commit": merge,
                        "items": items, "topic": {"id": "t-1"},
                        "landing_offer": {
                            "status": "ready", "head": cand, "base": base, "items": items,
                            "source_piece_ids": piece_ids, "message_id": "m-offer",
                            "plan_revision": 4, "merge_commit": merge,
                        },
                    }
                }
            }
            (folder / "ITEM-STAGE-PREDEPLOY.json").write_text(json.dumps(predeploy), encoding="utf-8")

            # Fake aim-next CLI returning each item's build piece + the release piece
            fake_cli = root / "live" / "bin" / "aim-next"
            fake_cli.write_text(
                f"#!{sys.executable}\n"
                "import json, sys\n"
                "num = int(sys.argv[sys.argv.index('item') + 2])\n"
                f"items = {items!r}\n"
                f"heads = {dict(zip(items, heads))!r}\n"
                "pieces = [{'id': f'p-{num}', 'kind': 'piece', 'freeze': {'head_commit': heads[num], 'at_ms': 1699999999000},"
                " 'approval': {'at_ms': 1700000000000}},"
                f" {{'id': 'r-750', 'kind': 'release', 'items': items, 'commit': {merge!r}}}]\n"
                "print(json.dumps({'item': {'title': f'Title {num}', 'pieces': pieces}}))\n",
                encoding="utf-8",
            )
            fake_cli.chmod(0o700)

            dossier = posts / "dossier-101.txt"
            dossier.write_text("Header\n\nEvidence: EVIDENCE_TO_FILL\n\nFooter\n", encoding="utf-8")
            result = subprocess.run(
                [sys.executable, "-I", str(kit / "dossier_evidence.py"), "101", str(dossier), str(attempt)],
                env=env, capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("101 (Title 101)", result.stdout)
            self.assertIn("102 (Title 102)", result.stdout)
            self.assertIn(", and 103 (Title 103)", result.stdout)

            # M3: malformed items: null exits 2 with REFUSED (no TypeError traceback)
            (folder / "SPEC.json").write_text(json.dumps(dict(spec, items=None)), encoding="utf-8")
            bad = subprocess.run(
                [sys.executable, "-I", str(kit / "dossier_evidence.py"), "101", str(dossier), str(attempt)],
                env=env, capture_output=True, text=True,
            )
            self.assertEqual(bad.returncode, 2)
            self.assertIn("REFUSED:", bad.stdout)
            self.assertNotIn("Traceback", bad.stderr)

    def test_land_preflight_refuses_three_item_group_on_stale_two_item_guard(self):
        """M1: land.py refuses a 3-8 item ordinary group before merging if installed guard supports only 2 items."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            live, base, _ = _init_repo_with_bundler(root)
            (live / "bin").mkdir(exist_ok=True)
            worktrees = root / "worktrees"
            worktrees.mkdir()
            wt = worktrees / "seat-land-101-102-103"
            _git(live, "clone", str(live), str(wt))
            _git(wt, "config", "user.name", "Test")
            _git(wt, "config", "user.email", "test@example.com")
            _git(wt, "config", "commit.gpgsign", "false")
            items = [101, 102, 103]
            carries = []
            for n in items:
                c = _make_carry(wt, base, f"item-{n}", {f"f{n}.txt": f"{n}\n"},
                                message=f"Item {n}\n\nPipeline: {n}")
                carries.append(c)
            sources = [{"number": n, "carry": c, "base": base} for n, c in zip(items, carries)]
            cand = release_group.create_octopus_candidate(
                wt, base, sources, "Ordinary train 101, 102, 103\n\nPipeline: 101, 102, 103"
            )
            _git(wt, "checkout", "--detach", cand["candidate"])

            # Fake installed guard checkout (stale Release 723: has shipped_group, no MAX_ORDINARY_GROUP_ITEMS)
            guard_co = root / "guard-co"
            (guard_co / "tools").mkdir(parents=True)
            guard_deploy_src = "def admit(*a, **kw): return {'judged': False}\n"
            guard_train_src = "def guarded(paths): return []\n"
            (guard_co / "tools" / "__init__.py").write_text("", encoding="utf-8")
            (guard_co / "tools" / "deploy.py").write_text(guard_deploy_src, encoding="utf-8")
            (guard_co / "tools" / "releases.py").write_text(
                "def shipped_group(*a, **kw): return ([], [])\n", encoding="utf-8"
            )
            (guard_co / "tools" / "train.py").write_text(guard_train_src, encoding="utf-8")
            guard_tool = guard_co / "tools" / "deploy.py"
            coord = root / "coord"
            coord.mkdir()
            manifest = coord / "guard.json"
            manifest.write_text(json.dumps({
                "checkout": str(guard_co),
                "tool": str(guard_tool),
                "tool_sha256": hashlib.sha256(guard_deploy_src.encode("utf-8")).hexdigest(),
                "verified_file_sha256": {
                    "tools/train.py": hashlib.sha256(guard_train_src.encode("utf-8")).hexdigest(),
                },
            }), encoding="utf-8")
            ship = root / "ship.py"
            ship.write_text("# ship\n", encoding="utf-8")
            instance_dir = root / "instance"
            instance_dir.mkdir()
            (coord / "deploy-trains.json").write_text(json.dumps({"instance": str(instance_dir)}), encoding="utf-8")

            work = root / "work"
            folder = work / "101-102-103-land"
            folder.mkdir(parents=True)
            posts = root / "posts"
            posts.mkdir()
            spec = {
                "items": items,
                "source_piece_ids": ["p-101", "p-102", "p-103"],
                "piece": "p-101",
                "topic": "t-101",
                "release": 750,
                "title": "Train 101-102-103",
                "review": "m-rev",
                "review_head": carries[0],
                "approved_head": carries[0],
                "source": cand["candidate"],
                "base": base,
                "tree": cand["tree"],
                "pr": 999,
                "wt": str(wt),
                "guard": "guard.json",
                "kind": "ordinary",
                "files": ["f101.txt", "f102.txt", "f103.txt"],
                "execution_changes": [],
            }
            (folder / "SPEC.json").write_text(json.dumps(spec), encoding="utf-8")
            group_sources = [
                {"piece_id": f"p-{n}", "number": n, "frozen_head": c, "carry": c, "base": base,
                 "audit": {"message_id": f"m-aud-{n}", "at_ms": 1700000000000},
                 "comparison": None}
                for n, c in zip(items, carries)
            ]
            comparison = {
                "status": "passed", "base_commit": base, "candidate_commit": cand["candidate"],
                "tree": cand["tree"], "sources": group_sources,
            }
            comp_bytes = (json.dumps(comparison, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8")
            comp_sha = hashlib.sha256(comp_bytes).hexdigest()
            (folder / f"GROUP-COMPARISON-{comp_sha}.json").write_bytes(comp_bytes)

            fake_bin = root / "fakebin"
            fake_bin.mkdir()
            fake_gh = fake_bin / "gh"
            fake_gh.write_text(
                f"#!{sys.executable}\n"
                "import json, sys\n"
                "args = sys.argv[1:]\n"
                "if args[:2] == ['pr', 'view']:\n"
                f"    print(json.dumps({{'number': 999, 'state': 'OPEN', 'headRefOid': {cand['candidate']!r}, 'baseRefName': 'release'}}))\n"
                "elif args[:1] == ['api'] and any('git/ref/heads/release' in a for a in args):\n"
                f"    print({base!r})\n"
                "else:\n"
                "    sys.exit('unexpected gh call: ' + repr(args))\n",
                encoding="utf-8",
            )
            fake_gh.chmod(0o700)
            fake_cli = live / "bin" / "aim-next"
            release_options = {
                "revision": 1,
                "selected": {
                    "option": "group", "status": "ready",
                    "group": {"comparison_sha256": comp_sha, "sources": group_sources},
                },
                "selected_offer": {
                    "status": "ready", "plan_revision": 1, "message_id": "m-offer",
                    "items": items, "source_piece_ids": ["p-101", "p-102", "p-103"],
                    "base": base, "head": cand["candidate"],
                },
            }
            fake_cli.write_text(
                f"#!{sys.executable}\n"
                "import json, sys\n"
                "args = sys.argv[1:]\n"
                "if 'releases' in args:\n"
                f"    print(json.dumps({{'items': [{{'release': 749, 'commit': {base!r}}}]}}))\n"
                "elif 'binding' in args:\n"
                "    print(json.dumps({'v': 1, 'binding': {'instance_id': 'inst-1', 'actor_id': 'seat'}}))\n"
                "elif 'view' in args:\n"
                f"    print(json.dumps({{'instance_id': 'inst-1', 'workspace_id': 'first-steps', 'facts': {{'release_options': {release_options!r}}}}}))\n"
                "else:\n"
                "    print(json.dumps({}))\n",
                encoding="utf-8",
            )
            fake_cli.chmod(0o700)
            profile = root / "seat.profile.json"
            profile.write_text(json.dumps({
                "v": 2, "instance_id": "inst-1", "actor_id": "seat",
                "db_path": str(instance_dir / "data.sqlite3"),
                "authority_path": str(instance_dir / "authority.json"),
                "authority_id": "auth-1", "authority_epoch": "ep-1",
            }), encoding="utf-8")
            profile.chmod(0o600)
            config_path = root / "config.json"
            config_path.write_text(json.dumps({
                "live": str(live), "work": str(work), "worktrees": str(worktrees),
                "posts": str(posts), "profile": str(profile), "workspace": "first-steps",
                "remote": "origin", "repo": "org/repo", "release_branch": "release",
                "clone": str(root), "seat": "seat", "guard": "guard.json",
                "coordinator": str(coord), "ship": str(ship),
                "cards_note": "n-cards", "releases_topic": "t-rel", "dossier_tells": "owner",
                "instance": str(instance_dir), "scratch": str(root / "scratch"),
                "python": sys.executable,
            }), encoding="utf-8")
            env = dict(os.environ)
            env.pop("THESEUS_INSTANCE", None)
            env["PATH"] = f"{fake_bin}:{env.get('PATH', '')}"
            env["THESEUS_LANDING_CONFIG"] = str(config_path)
            kit = ROOT / "tools" / "landing"
            res = subprocess.run(
                [sys.executable, "-I", str(kit / "land.py"), str(folder), "--preflight"],
                env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(res.returncode, 0)
            combined = res.stdout + res.stderr
            self.assertIn("Install a release guard supporting 3-item ordinary groups", combined)
            self.assertIn("supports at most 2", combined)


if __name__ == "__main__":
    unittest.main()
