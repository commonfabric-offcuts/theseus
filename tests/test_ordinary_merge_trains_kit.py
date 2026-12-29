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
from unittest.mock import Mock, patch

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
            self.assertEqual(release_group.verify_carry(repo, created3["candidate"], base, three), (created3["tree"], None))

            # 8-way octopus candidate (upper bound)
            eight = carries[:8]
            created8 = release_group.create_octopus_candidate(repo, base, eight, "Group 8")
            self.assertFalse(created8["archive_regenerated"])
            self.assertIsNone(created8["group_startup_archive"])
            self.assertEqual(len(created8["parents"]), 8)
            self.assertEqual(release_group.verify_carry(repo, created8["candidate"], base, eight), (created8["tree"], None))

            # Clean group must refuse a spurious group_startup_archive receipt
            with self.assertRaisesRegex(release_group.Refused, "does not bind the checked startup archive"):
                release_group.require_group_archive({"group_startup_archive": {"base_commit": base}}, None)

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
                self.assertEqual(proof["base_commit"], base)
                self.assertEqual(proof["candidate_commit"], created["candidate"])
                self.assertEqual(proof["tree"], created["tree"])
                self.assertEqual(proof["carries"], [s["carry"] for s in sources])
                self.assertEqual(proof["bundler_tree"], _git(repo, "rev-parse", f"{base}:tools/web-bundle"))

                # Verified carry succeeds and matches candidate tree and proof
                verified_tree, verified_proof = release_group.verify_carry(
                    repo, created["candidate"], base, sources
                )
                self.assertEqual(verified_tree, created["tree"])
                self.assertEqual(verified_proof, proof)

                # Missing, null, or tampered receipt is refused by require_group_archive
                with self.assertRaisesRegex(release_group.Refused, "does not bind the checked startup archive"):
                    release_group.require_group_archive({}, verified_proof)
                with self.assertRaisesRegex(release_group.Refused, "does not bind the checked startup archive"):
                    release_group.require_group_archive({"group_startup_archive": None}, verified_proof)
                with self.assertRaisesRegex(release_group.Refused, "does not bind the checked startup archive"):
                    release_group.require_group_archive(
                        {"group_startup_archive": dict(proof, archive_sha256="0" * 64)},
                        verified_proof,
                    )

                # Tampered source outside archive with freshly built valid bundle is refused
                _git(repo, "checkout", "-q", "--detach", created["candidate"])
                (repo / "web" / "app.mjs").write_text("export const tampered = true;\n", encoding="utf-8")
                subprocess.run(["node", "bundle.mjs"], cwd=repo / "tools" / "web-bundle", env=env, check=True)
                _git(repo, "add", "web/app.mjs", "web/startup-modules.json.gz")
                tampered_tree = _git(repo, "write-tree")
                parent_args = [arg for s in sources for arg in ("-p", s["carry"])]
                tampered_cand = _git(repo, "commit-tree", tampered_tree, *parent_args, "-m", "Tampered")
                with self.assertRaisesRegex(release_group.Refused, "changes source outside"):
                    release_group.verify_carry(repo, tampered_cand, base, sources)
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
                with self.assertRaisesRegex(release_group.Refused, "distinct exact carries"):
                    release_group.verify_carry(repo, "not-a-sha", base, sources)
                _git(repo, "checkout", "-q", "--detach", created["candidate"])
                os.chmod(repo / "web" / "app.mjs", 0o755)
                _git(repo, "add", "web/app.mjs")
                mode_tree = _git(repo, "write-tree")
                parent_args = [arg for s in sources for arg in ("-p", s["carry"])]
                mode_cand = _git(repo, "commit-tree", mode_tree, *parent_args, "-m", "Mode flip")
                _git(repo, "reset", "--hard", "-q")
                with self.assertRaisesRegex(release_group.Refused, "changes source outside"):
                    release_group.verify_carry(repo, mode_cand, base, sources)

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
                with self.assertRaisesRegex(verify_published_release.Refused, "does not bind the checked startup archive"):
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
    def test_transient_failure_keeps_the_parent_and_records_one_confirmation(self):
        sources = [{"number": i} for i in range(1, 5)]
        probe = Mock(return_value=True)
        result = release_group.bisect_sources(sources, probe)
        self.assertEqual([c.args[0] for c in probe.call_args_list], [sources[:2], sources[2:], sources])
        self.assertEqual(result["passing"], sources)
        self.assertEqual(result["culprits"], [])
        self.assertEqual(result["probes"][-1], {"items": [1, 2, 3, 4], "passed": True, "recheck": True, "flake": True})

    def test_nested_recheck_replaces_a_cached_failure_but_preserves_both_observations(self):
        sources = [{"number": i} for i in range(1, 5)]
        for recovered in (True, False):
            with self.subTest(recovered=recovered):
                seen = []

                def probe(sub):
                    seen.append(sub)
                    if sub == sources[:2]:
                        return recovered and seen.count(sub) == 2
                    return True

                result = release_group.bisect_sources(sources, probe)
                parent = [row for row in result["probes"] if row["items"] == [1, 2]]
                self.assertEqual([row["passed"] for row in parent], [False, recovered])
                self.assertEqual(parent[-1]["flake"], recovered)
                self.assertEqual(seen.count(sources), int(recovered))
                self.assertEqual(result["passing"], sources if recovered else sources[:1] + sources[2:])
                self.assertEqual(result["culprits"], [] if recovered else sources[1:2])

    def test_a_missing_or_refused_confirmation_cannot_count_as_a_flake(self):
        for refusal in (None, release_group.Refused("predecessor changed")):
            probe = Mock(side_effect=[True, True, refusal])
            with self.assertRaises(release_group.Refused):
                release_group.bisect_sources([{"number": 1}, {"number": 2}], probe)
            self.assertEqual(probe.call_count, 3)

    def test_only_complete_node_comparisons_may_be_bisected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for code in (0, 1, 2, -9, 3, 4, 5):
                proc = subprocess.CompletedProcess([], code, b"failed check\n")
                with patch.object(release_group.subprocess, "run", return_value=proc) as command:
                    if code in (3, 4, 5):
                        result, _ = release_group.run_suite(root, root, root, root, fresh=True)
                        self.assertEqual(result["status"], "failed")
                    else:
                        with self.assertRaisesRegex(release_group.Refused, "Incomplete Node comparison"):
                            release_group.run_suite(root, root, root, root, fresh=True)
                        self.assertEqual(json.loads((root / "comparison.json").read_bytes())["exit"], code)
                    self.assertEqual(command.call_args.args[0][-1], "--fresh")
                    self.assertEqual((root / "comparison.out").read_bytes(), proc.stdout)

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
        self.assertEqual(len(inter["probes"]), 3)
        self.assertEqual(inter["probes"][-1], {"items": [101, 102, 103, 104], "passed": False,
                                               "recheck": True, "flake": False})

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

    def test_land_preflight_refuses_missing_none_or_blank_review_before_merge(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            live = root / "live"
            live.mkdir()
            (live / "bin").mkdir()
            coord = root / "coord"
            coord.mkdir()
            instance_dir = root / "instance"
            instance_dir.mkdir()
            (coord / "deploy-trains.json").write_text(json.dumps({"instance": str(instance_dir)}), encoding="utf-8")
            ship = root / "ship.py"
            ship.write_text("# ship\n", encoding="utf-8")
            work = root / "work"
            folder = work / "101-102-land"
            folder.mkdir(parents=True)
            posts = root / "posts"
            posts.mkdir()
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
                "live": str(live), "work": str(work), "worktrees": str(root / "worktrees"),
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
            env["THESEUS_LANDING_CONFIG"] = str(config_path)
            kit = ROOT / "tools" / "landing"

            base_spec = {
                "items": [101, 102],
                "source_piece_ids": ["p-101", "p-102"],
                "piece": "p-101",
                "topic": "t-101",
                "release": 806,
                "title": "Train 101-102",
                "source": "a" * 40,
                "base": "b" * 40,
                "tree": "c" * 40,
                "pr": 999,
                "wt": str(root / "unused-wt"),
                "guard": "guard.json",
                "kind": "ordinary",
                "files": 2,
                "execution_changes": [],
            }
            for variant in ("missing", None, "", "   \t\n"):
                spec = dict(base_spec)
                if variant != "missing":
                    spec["review"] = variant
                (folder / "SPEC.json").write_text(json.dumps(spec), encoding="utf-8")
                stop_path = folder / "STOP.json"
                stop_path.unlink(missing_ok=True)
                res = subprocess.run(
                    [sys.executable, "-I", str(kit / "land.py"), str(folder), "--preflight"],
                    env=env, capture_output=True, text=True,
                )
                self.assertNotEqual(res.returncode, 0, f"expected refusal for review={variant!r}")
                combined = res.stdout + res.stderr
                self.assertIn("STOP preflight", combined)
                self.assertIn('SPEC["review"] must be a non-empty string', combined)
                self.assertTrue(stop_path.exists() and stop_path.stat().st_size > 0, f"expected STOP.json for review={variant!r}")


class CompareAutoBisectTest(unittest.TestCase):
    def _build_train_fixture(self, root, item_specs, *, rebuild_archive=False):
        repo, base, env = _init_repo_with_bundler(root)
        # Commit aim_next/judgment.py and .gitignore for fake bin/aim-next into base so live_wt stays clean.
        (repo / "aim_next").mkdir(exist_ok=True)
        (repo / "aim_next" / "judgment.py").write_text("PLANNING_PATHS = ()\n", encoding="utf-8")
        (repo / ".gitignore").write_text("bin/aim-next\n", encoding="utf-8")
        _git(repo, "add", "aim_next/judgment.py", ".gitignore")
        _git(repo, "commit", "-qm", "Add judgment planning paths", env=env)
        base = _git(repo, "rev-parse", "HEAD")

        remote = root / "remote.git"
        _git(repo, "init", "--bare", "-q", str(remote))
        _git(repo, "remote", "add", "origin", str(remote))
        _git(repo, "push", "-q", "origin", f"{base}:refs/heads/release")

        live_wt = root / "live"
        _git(repo, "worktree", "add", "--detach", "-q", str(live_wt), base)
        (live_wt / "bin").mkdir(parents=True, exist_ok=True)
        sources = []
        work = root / "work"
        work.mkdir(parents=True, exist_ok=True)
        for num, changes in item_specs:
            sha = _make_carry(repo, base, f"item-{num}", changes, rebuild_archive=rebuild_archive, env=env)
            source = {
                "number": num,
                "piece_id": f"p-{num}",
                "base": base,
                "carry": sha,
                "frozen_head": sha,
                "audit": {"message_id": f"m-aud-{num}", "at_ms": 1700000000000},
            }
            sources.append(source)
            single_dir = work / f"{num}-land"
            single_dir.mkdir(parents=True, exist_ok=True)
            (single_dir / "SPEC.json").write_text(json.dumps({
                "kind": "ordinary",
                "items": [num],
                "piece": f"p-{num}",
                "base": base,
                "source": sha,
                "wt": str(single_dir),
                "execution_changes": [],
            }), encoding="utf-8")
        with patch.dict(os.environ, PATH=env["PATH"]):
            created = release_group.create_octopus_candidate(repo, base, sources, "Train candidate")
        carry_wt = root / "carry-wt"
        _git(repo, "worktree", "add", "--detach", "-q", str(carry_wt), created["candidate"])
        items = [s["number"] for s in sources]
        piece_ids = [s["piece_id"] for s in sources]
        spec = {
            "kind": "ordinary",
            "items": items,
            "source_piece_ids": piece_ids,
            "piece": piece_ids[0],
            "topic": "t-train",
            "release": 810,
            "title": "Train candidate",
            "review": "m-rev-train",
            "review_head": sources[0]["frozen_head"],
            "approved_head": sources[0]["frozen_head"],
            "pr": 998,
            "base": base,
            "source": created["candidate"],
            "tree": created["tree"],
            "wt": str(carry_wt),
            "guard": "guard.json",
            "files": len(_git(repo, "diff", "--name-only", base, created["candidate"]).splitlines()),
            "execution_changes": [],
        }
        if created["group_startup_archive"] is not None:
            spec["group_startup_archive"] = created["group_startup_archive"]
        folder = release_group.group_folder(work, spec)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "SPEC.json").write_text(json.dumps(spec), encoding="utf-8")

        coord = root / "coord"
        coord.mkdir(parents=True, exist_ok=True)
        instance_dir = root / "instance"
        instance_dir.mkdir(parents=True, exist_ok=True)
        (coord / "deploy-trains.json").write_text(json.dumps({"instance": str(instance_dir)}), encoding="utf-8")

        guard_co = root / "guard-co"
        (guard_co / "tools").mkdir(parents=True, exist_ok=True)
        (guard_co / "tools" / "__init__.py").write_text("", encoding="utf-8")
        guard_train_src = (
            "MAX_ORDINARY_GROUP_ITEMS = 8\n"
            "def guarded(paths): return []\n"
        )
        guard_releases_src = (
            "def shipped_group(*a, **kw): return ([], [])\n"
            "def trailer_items(text): return [int(p.strip()) for p in text.split(',') if p.strip()]\n"
        )
        guard_deploy_src = (
            "from pathlib import Path\n"
            "class _Space:\n"
            "    class InsufficientSpace(RuntimeError):\n"
            "        def __init__(self, reading): self.reading = reading\n"
            "    @staticmethod\n"
            "    def guard(inst, database=None, backup_root=None, cleanup=False): return {'ok': True}\n"
            "class _RC:\n"
            "    @staticmethod\n"
            "    def chrome_path(): return '/fake/chrome'\n"
            "backup_space = _Space()\n"
            "release_check = _RC()\n"
            "class _Cfg:\n"
            "    def __init__(self, inst): self.instance = Path(inst)\n"
            "def load_config(path):\n"
            "    import json\n"
            "    return _Cfg(json.loads(Path(path).read_text())['instance'])\n"
            "def backup_database(cfg): return cfg.instance / 'data.sqlite3'\n"
            "def runner_policy(cfg, commit): return {'kind': 'keep', 'reason': 'fixture'}\n"
            "def shipped_between(cfg, base, pre, group=None): return (list(group[2]), None)\n"
            "def admit(cfg, pre, **kw): return {'admitted': True}\n"
        )
        (guard_co / "tools" / "train.py").write_text(guard_train_src, encoding="utf-8")
        (guard_co / "tools" / "releases.py").write_text(guard_releases_src, encoding="utf-8")
        (guard_co / "tools" / "deploy.py").write_text(guard_deploy_src, encoding="utf-8")
        guard_tool = guard_co / "tools" / "deploy.py"
        (coord / "guard.json").write_text(json.dumps({
            "head": "g" * 40,
            "checkout": str(guard_co),
            "tool": str(guard_tool),
            "tool_sha256": hashlib.sha256(guard_deploy_src.encode("utf-8")).hexdigest(),
            "verified_file_sha256": {
                "tools/train.py": hashlib.sha256(guard_train_src.encode("utf-8")).hexdigest(),
                "tools/releases.py": hashlib.sha256(guard_releases_src.encode("utf-8")).hexdigest(),
                "tools/deploy.py": hashlib.sha256(guard_deploy_src.encode("utf-8")).hexdigest(),
            },
        }), encoding="utf-8")

        ship = root / "ship.py"
        ship.write_text("STOPS = ()\ndef open_turns(): return (0, [])\n", encoding="utf-8")
        posts = root / "posts"
        posts.mkdir(parents=True, exist_ok=True)
        profile = root / "seat.profile.json"
        profile.write_text(json.dumps({
            "v": 2, "instance_id": "inst-1", "actor_id": "bisect-fixture",
            "db_path": str(instance_dir / "data.sqlite3"),
            "authority_path": str(instance_dir / "authority.json"),
            "authority_id": "auth-1", "authority_epoch": "ep-1",
        }), encoding="utf-8")
        profile.chmod(0o600)

        settings = {
            "work": str(work),
            "live": str(live_wt),
            "worktrees": str(root / "worktrees"),
            "posts": str(posts),
            "profile": str(profile),
            "workspace": "first-steps",
            "remote": "origin",
            "repo": "org/repo",
            "release_branch": "release",
            "clone": str(repo),
            "seat": "bisect-fixture",
            "guard": "guard.json",
            "coordinator": str(coord),
            "ship": str(ship),
            "cards_note": "n-cards",
            "releases_topic": "t-rel",
            "dossier_tells": "owner",
            "instance": str(instance_dir),
            "scratch": str(root / "scratch"),
            "python": sys.executable,
        }
        config_path = root / "config.json"
        config_path.write_text(json.dumps(settings), encoding="utf-8")
        return repo, base, env, settings, config_path, work, live_wt, carry_wt, folder, spec, sources, created

    def test_parent_recovery_keeps_exact_candidate_fresh_receipt_and_original_observation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            items = [101, 102, 103]
            data = [(n, {f"item-{n}.txt": f"change {n}\n"}) for n in items]
            _, base, env, settings, _, _, live, carry, folder, spec, sources, _ = self._build_train_fixture(root, data)
            original = (folder / "SPEC.json").read_bytes()
            states = {s["piece_id"]: {"release_group_source": s} for s in sources}
            recorder = Mock()
            recorder.path_state.side_effect = states.__getitem__
            recorder.group.return_value = {"changed": True}
            calls = []

            def suite(where, out, wt, predecessor, *, fresh=False):
                tested = json.loads((where / "SPEC.json").read_text())
                self.assertEqual(predecessor, live)
                self.assertEqual(_git(wt, "rev-parse", "HEAD"), tested["source"])
                calls.append((tested["items"], fresh, tested["source"]))
                if tested["items"] == items:
                    self.assertEqual((where, wt), (folder, carry))
                    self.assertEqual(fresh, len(calls) > 1)
                # The original group and its right child each fail once.
                failed = tested["items"] in (items, [102, 103]) and not fresh
                return ({"status": "failed" if failed else "passed", "reason": "flaky" if failed else None,
                         "started_ms": 100, "finished_ms": 200}, f"node-{len(calls)}")

            receipts = root / "receipts"
            receipts.mkdir()
            with patch.dict(os.environ, PATH=env["PATH"], THESEUS_LOCK_DIR=str(root / "locks")), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value={"revision": 11}), \
                    patch.object(release_group, "inside_admission", return_value=False), \
                    patch.object(release_group, "run_suite", side_effect=suite), \
                    patch.object(release_group, "_prepare_survivor_folder", side_effect=AssertionError("extra survivor")):
                result = release_group.compare(folder, receipts, 9000)

            self.assertEqual([x[:2] for x in calls], [(items, False), ([101], False), ([102, 103], False),
                                                       ([102], False), ([103], False), ([102, 103], True), (items, True)])
            self.assertEqual(calls[2][2], calls[5][2])
            self.assertEqual((folder / "SPEC.json").read_bytes(), original)
            summary = result["bisect"]
            self.assertEqual((summary["passing_items"], summary["culprit_items"]), (items, []))
            self.assertEqual([p["items"] for p in summary["probes"] if p.get("flake")], [[102, 103], items])
            initial = json.loads((receipts / "comparison.json").read_bytes())
            self.assertEqual(initial["comparison_sha256"], summary["original_comparison_sha256"])
            self.assertEqual((initial["status"], initial["node_output_sha256"]), ("failed", "node-1"))
            recorder.group.assert_called_once()
            args = recorder.group.call_args.args[1]
            self.assertEqual((args["sources"], args["candidate_commit"]), (sources, spec["source"]))
            digest = args["comparison_sha256"]
            evidence = (folder / f"GROUP-COMPARISON-{digest}.json").read_bytes()
            self.assertEqual(hashlib.sha256(evidence).hexdigest(), digest)
            self.assertEqual(json.loads(evidence)["node_output_sha256"], "node-7")
            self.assertFalse(summary["needs_pr"])

    def test_compare_3_item_combined_failure_bisects_under_lane_and_passes_offered_worker_preflight(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            lock_dir = root / "locks"
            item_specs = [
                (101, {"web/p101.mjs": "export const p101 = 1;\n"}),
                (102, {"web/p102.mjs": "export const p102 = 2;\n", "culprit-102.txt": "bad\n"}),
                (103, {"web/p103.mjs": "export const p103 = 3;\n"}),
            ]
            repo, base, env, settings, config_path, work, live_wt, _, folder, spec, sources, created = (
                self._build_train_fixture(root, item_specs, rebuild_archive=True)
            )
            receipts = root / "receipts"
            receipts.mkdir()
            states = {s["piece_id"]: {"release_group_source": s} for s in sources}
            recorder = Mock()
            recorder.path_state.side_effect = states.__getitem__
            recorder.group.return_value = {"changed": True, "message_id": "m-recorded"}

            def fake_suite(probe_folder, probe_receipts, probe_wt, live):
                has_culprit = (Path(probe_wt) / "culprit-102.txt").exists()
                status = "failed" if has_culprit else "passed"
                reason = "culprit 102 failed" if has_culprit else None
                return {"status": status, "reason": reason, "started_ms": 100, "finished_ms": 200}, f"digest-{status}"

            env_patch = {
                "PATH": env["PATH"],
                "THESEUS_LOCK_DIR": str(lock_dir),
                "THESEUS_LANDING_CONFIG": str(config_path),
            }
            with patch.dict(os.environ, env_patch), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value={"revision": 11}), \
                    patch.object(release_group, "inside_admission", return_value=False), \
                    patch.object(release_group, "run_suite", side_effect=fake_suite), \
                    patch.object(release_group.lane_lock, "admit", wraps=release_group.lane_lock.admit) as admit_spy:
                result = release_group.compare(folder, receipts, 9000)

            self.assertTrue(result["bisected"])
            bisect_info = result["bisect"]
            self.assertEqual(bisect_info["mode"], "group")
            self.assertEqual(bisect_info["passing_items"], [101, 103])
            self.assertEqual(bisect_info["culprit_items"], [102])
            self.assertTrue(bisect_info["needs_pr"])
            self.assertEqual(admit_spy.call_count, len(bisect_info["probes"]))
            self.assertGreaterEqual(admit_spy.call_count, 3)
            self.assertTrue((receipts / "bisect.json").is_file())

            # Verify recorder.group received the exact verified [101, 103] passing subset
            recorder.group.assert_called_once()
            kind, args, rev = recorder.group.call_args.args
            self.assertEqual((kind, rev), ("pipeline.release_group_record", 11))
            self.assertEqual(args["piece_ids"], ["p-101", "p-103"])
            self.assertEqual(args["sources"], [sources[0], sources[2]])
            self.assertEqual(args["base_commit"], base)
            sub_candidate = bisect_info["subset_candidate"]
            sub_tree = bisect_info["subset_tree"]
            sub_digest = bisect_info["subset_comparison_sha256"]
            self.assertEqual(args["candidate_commit"], sub_candidate)
            self.assertEqual(args["comparison_sha256"], sub_digest)

            # Verify ordinary folder preparation created INPUTS.json, MERGE-BODY.txt, SPEC.json, and worktree
            sub_folder = Path(bisect_info["subset_folder"])
            sub_wt = Path(bisect_info["subset_wt"])
            self.assertEqual(sub_folder, work / "101-103-land")
            self.assertEqual(sub_wt, Path(settings["worktrees"]) / "bisect-fixture-land-101-103")
            self.assertTrue((sub_folder / "INPUTS.json").is_file())
            self.assertTrue((sub_folder / "MERGE-BODY.txt").is_file())
            self.assertTrue((sub_folder / "SPEC.json").is_file())
            self.assertTrue((sub_folder / f"GROUP-COMPARISON-{sub_digest}.json").is_file())
            self.assertFalse((sub_wt / "culprit-102.txt").exists())
            self.assertTrue((sub_wt / "web" / "p101.mjs").is_file())
            self.assertTrue((sub_wt / "web" / "p103.mjs").is_file())

            # Set up fake CLI and fake gh for offer() and the offered worker's preflight
            offer_options = {
                "revision": 12,
                "selected": {
                    "option": "group",
                    "status": "ready",
                    "group": {
                        "comparison_sha256": sub_digest,
                        "sources": [sources[0], sources[2]],
                    },
                },
                "selected_offer": {
                    "status": "ready",
                    "plan_revision": 12,
                    "message_id": "m-offer-101-103",
                    "items": [101, 103],
                    "source_piece_ids": ["p-101", "p-103"],
                    "base": base,
                    "head": sub_candidate,
                },
            }
            fake_cli = live_wt / "bin" / "aim-next"
            fake_cli.write_text(
                f"#!{sys.executable}\n"
                "import json, sys\n"
                "args = sys.argv[1:]\n"
                "if 'releases' in args:\n"
                f"    print(json.dumps({{'items': [{{'release': 809, 'commit': {base!r}}}]}}))\n"
                "elif 'binding' in args:\n"
                "    print(json.dumps({'v': 1, 'binding': {'instance_id': 'inst-1', 'actor_id': 'bisect-fixture'}}))\n"
                "elif 'view' in args:\n"
                f"    print(json.dumps({{'instance_id': 'inst-1', 'workspace_id': 'first-steps', 'facts': {{'release_options': {offer_options!r}}}}}))\n"
                "elif 'item' in args:\n"
                "    print(json.dumps({'item': {'piece': {'id': 'p-101', 'kind': 'piece', 'topic': {'id': 't-train'}}, 'stage': {'stage_id': 'wait'}}}))\n"
                "else:\n"
                "    print(json.dumps({}))\n",
                encoding="utf-8",
            )
            fake_cli.chmod(0o700)

            fake_bin = root / "fakebin"
            fake_bin.mkdir(parents=True, exist_ok=True)
            fake_gh = fake_bin / "gh"
            fake_gh.write_text(
                f"#!{sys.executable}\n"
                "import json, sys\n"
                "args = sys.argv[1:]\n"
                "if args[:2] == ['pr', 'view']:\n"
                "    num = int(args[2])\n"
                "    if num == 999:\n"
                f"        print(json.dumps({{'number': 999, 'state': 'OPEN', 'headRefOid': {sub_candidate!r}, 'baseRefName': 'release', 'baseRefOid': {base!r}, 'mergeable': 'MERGEABLE', 'mergeCommit': None}}))\n"
                "    else:\n"
                f"        print(json.dumps({{'number': num, 'state': 'OPEN', 'headRefOid': {created['candidate']!r}, 'baseRefName': 'release', 'baseRefOid': {base!r}}}))\n"
                "else:\n"
                "    sys.exit('unexpected gh call: ' + repr(args))\n",
                encoding="utf-8",
            )
            fake_gh.chmod(0o700)

            offer_env = dict(os.environ)
            offer_env.pop("THESEUS_INSTANCE", None)
            offer_env["PATH"] = f"{fake_bin}:{env['PATH']}"
            offer_env["THESEUS_LOCK_DIR"] = str(lock_dir)
            offer_env["THESEUS_LANDING_CONFIG"] = str(config_path)

            # Offer MUST refuse while survivor SPEC.json has pr=None
            recorder.group.reset_mock()
            with patch.dict(os.environ, offer_env, clear=True), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value=offer_options):
                with self.assertRaisesRegex(release_group.Refused, "open pull request bound to this exact commit"):
                    release_group.offer(sub_folder)
            recorder.group.assert_not_called()

            # Helper to update SPEC.json pr without test-side file reads (preserving ci_input_reads)
            with patch.dict(os.environ, PATH=env["PATH"]):
                _, sub_group_archive = release_group.verify_carry(repo, sub_candidate, base, [sources[0], sources[2]])
            sub_spec_base = {
                "kind": "ordinary",
                "items": [101, 103],
                "source_piece_ids": ["p-101", "p-103"],
                "piece": "p-101",
                "topic": "t-train",
                "release": 810,
                "title": "Combine ordinary items 101 and 103",
                "review": "m-rev-train",
                "review_head": sources[0]["frozen_head"],
                "approved_head": sources[0]["frozen_head"],
                "base": base,
                "source": sub_candidate,
                "tree": sub_tree,
                "wt": str(sub_wt),
                "guard": "guard.json",
                "files": len(_git(repo, "diff", "--name-only", base, sub_candidate).splitlines()),
                "execution_changes": [],
                "cleanup": {"worktrees": [], "evidence": []},
                "group_startup_archive": sub_group_archive,
            }

            # Offer MUST refuse when PR points at the old full-train head instead of sub_candidate
            (sub_folder / "SPEC.json").write_text(json.dumps(dict(sub_spec_base, pr=998)), encoding="utf-8")
            with patch.dict(os.environ, offer_env, clear=True), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value=offer_options):
                with self.assertRaisesRegex(release_group.Refused, f"at exact head {sub_candidate}"):
                    release_group.offer(sub_folder)
            recorder.group.assert_not_called()

            # Bind survivor's own OPEN PR #999 at exact sub_candidate: offer() succeeds
            (sub_folder / "SPEC.json").write_text(json.dumps(dict(sub_spec_base, pr=999)), encoding="utf-8")
            recorder.group.return_value = {"changed": True, "message_id": "m-offer-101-103"}
            with patch.dict(os.environ, offer_env, clear=True), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value=offer_options):
                offer_res = release_group.offer(sub_folder)
            self.assertEqual(offer_res, {"changed": True, "message_id": "m-offer-101-103"})
            offer_kind, offer_args, offer_rev = recorder.group.call_args.args
            self.assertEqual((offer_kind, offer_rev), ("pipeline.release_group_offer", 12))
            self.assertEqual(offer_args["topic_id"], "t-train")
            self.assertEqual(offer_args["argv"][-1], str(sub_folder))

            # Run the offered worker's real check_inputs.py and land.py --preflight end-to-end
            inputs_res = subprocess.run(
                [sys.executable, "-I", str(LANDING_KIT / "check_inputs.py"), str(sub_folder)],
                env=offer_env, capture_output=True, text=True,
            )
            self.assertEqual(inputs_res.returncode, 0, inputs_res.stdout + inputs_res.stderr)
            self.assertIn("INPUTS OK", inputs_res.stdout)

            preflight_res = subprocess.run(
                [sys.executable, "-I", str(LANDING_KIT / "land.py"), str(sub_folder), "--preflight"],
                env=offer_env, capture_output=True, text=True,
            )
            self.assertEqual(preflight_res.returncode, 0, preflight_res.stdout + preflight_res.stderr)
            self.assertIn("PREFLIGHT OK", preflight_res.stdout)

    def test_compare_3_item_bisect_to_single_survivor_advances_through_single_offer_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            item_specs = [
                (201, {"notes/ok201.txt": "ok\n"}),
                (202, {"notes/bad202.txt": "bad\n"}),
                (203, {"notes/bad203.txt": "bad\n"}),
            ]
            _, base, env, settings, config_path, work, _, _, folder, spec, sources, _ = self._build_train_fixture(
                root, item_specs, rebuild_archive=False
            )
            receipts = root / "receipts"
            receipts.mkdir()
            solo = sources[0]
            states = {
                s["piece_id"]: {
                    "release_group_source": s,
                    "observation": {"piece_revision": 5, "approval": {"at_ms": 1700000000000}},
                    "landing_path": {
                        "path": "ordinary",
                        "needs_checking_again": False,
                        "base_commit": base,
                        "carry_commit": s["carry"],
                        "candidate_commit": s["carry"],
                    },
                }
                for s in sources
            }
            recorder = Mock()
            recorder.path_state.side_effect = states.__getitem__
            recorder.compare.return_value = {"status": "passed"}
            recorder.offer.return_value = {"changed": True, "message_id": "m-solo-201"}

            def fake_suite(probe_folder, probe_receipts, probe_wt, live):
                bad = (Path(probe_wt) / "notes" / "bad202.txt").exists() or (Path(probe_wt) / "notes" / "bad203.txt").exists()
                status = "failed" if bad else "passed"
                return {"status": status, "reason": "bad item" if bad else None, "started_ms": 100, "finished_ms": 200}, f"d-{status}"

            with patch.dict(os.environ, {"PATH": env["PATH"], "THESEUS_LANDING_CONFIG": str(config_path)}), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value={"revision": 21}), \
                    patch.object(release_group, "inside_admission", return_value=True), \
                    patch.object(release_group, "run_suite", side_effect=fake_suite):
                result = release_group.compare(folder, receipts, 9000)

            self.assertTrue(result["bisected"])
            self.assertEqual(result["bisect"]["mode"], "single")
            self.assertEqual(result["bisect"]["passing_items"], [201])
            self.assertEqual(result["bisect"]["culprit_items"], [202, 203])
            recorder.group.assert_not_called()
            recorder.compare.assert_called_once()
            self.assertEqual(recorder.compare.call_args.args[0], "p-201")
            self.assertEqual(recorder.compare.call_args.args[2], {"status": "passed", "reason": None})
            recorder.offer.assert_called_once()
            offer_piece, offer_base, offer_carry, offer_argv = recorder.offer.call_args.args
            self.assertEqual((offer_piece, offer_base, offer_carry), ("p-201", base, solo["carry"]))
            self.assertEqual(offer_argv[-1], str(work / "201-land"))

    def test_compare_3_item_all_failing_raises_refused_with_bisect_receipt_and_no_offer(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            item_specs = [
                (301, {"notes/f301.txt": "bad\n"}),
                (302, {"notes/f302.txt": "bad\n"}),
                (303, {"notes/f303.txt": "bad\n"}),
            ]
            _, base, env, settings, config_path, _, _, _, folder, _, sources, _ = self._build_train_fixture(
                root, item_specs, rebuild_archive=False
            )
            receipts = root / "receipts"
            receipts.mkdir()
            states = {s["piece_id"]: {"release_group_source": s} for s in sources}
            recorder = Mock()
            recorder.path_state.side_effect = states.__getitem__

            def all_fail(probe_folder, probe_receipts, probe_wt, live):
                return {"status": "failed", "reason": "broken", "started_ms": 100, "finished_ms": 200}, "d-fail"

            with patch.dict(os.environ, {"PATH": env["PATH"], "THESEUS_LANDING_CONFIG": str(config_path)}), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value={"revision": 31}), \
                    patch.object(release_group, "inside_admission", return_value=True), \
                    patch.object(release_group, "run_suite", side_effect=all_fail):
                with self.assertRaisesRegex(release_group.Refused, "no passing subset"):
                    release_group.compare(folder, receipts, 9000)

            self.assertTrue((receipts / "bisect.json").is_file())
            recorder.group.assert_not_called()
            recorder.compare.assert_not_called()
            recorder.offer.assert_not_called()

    def test_compare_bisect_preserves_existing_folder_and_worktree_on_collision_and_reuses_exact_match(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            item_specs = [
                (101, {"notes/ok101.txt": "ok 101\n"}),
                (102, {"notes/bad102.txt": "bad 102\n"}),
                (103, {"notes/ok103.txt": "ok 103\n"}),
            ]
            repo, base, env, settings, config_path, work, live_wt, _, folder, spec, sources, _ = (
                self._build_train_fixture(root, item_specs, rebuild_archive=False)
            )
            fake_cli = live_wt / "bin" / "aim-next"
            fake_cli.write_text("#!/bin/sh\necho '{}'\n", encoding="utf-8")
            fake_cli.chmod(0o700)
            states = {s["piece_id"]: {"release_group_source": s} for s in sources}
            recorder = Mock()
            recorder.path_state.side_effect = states.__getitem__
            recorder.group.return_value = {"changed": True, "message_id": "m-reused"}

            suite_calls = []

            def fake_suite(probe_folder, probe_receipts, probe_wt, live):
                head = _git(probe_wt, "rev-parse", "HEAD")
                suite_calls.append((Path(probe_folder), Path(probe_wt), head))
                bad = (Path(probe_wt) / "notes" / "bad102.txt").exists()
                status = "failed" if bad else "passed"
                return (
                    {"status": status, "reason": "bad 102" if bad else None, "started_ms": 100, "finished_ms": 200},
                    f"d-{status}-{head}",
                )

            def file_sig(path):
                st = path.stat()
                return (st.st_ino, st.st_size, st.st_mtime_ns)

            env_patch = {"PATH": env["PATH"], "THESEUS_LANDING_CONFIG": str(config_path)}
            sub_folder = work / "101-103-land"
            sub_wt = Path(settings["worktrees"]) / "bisect-fixture-land-101-103"

            # Case 1: Pre-existing 101-103-land (different landing) + worktree with uncommitted draft -> refuse & preserve
            sub_folder.mkdir(parents=True)
            (sub_folder / "SPEC.json").write_text(json.dumps({
                "kind": "ordinary", "items": [101, 103], "source_piece_ids": ["p-101", "p-103"],
                "base": base, "source": "0" * 40, "tree": "1" * 40, "wt": str(sub_wt),
            }), encoding="utf-8")
            (sub_folder / "INPUTS.json").write_text('{"sentinel": true}\n', encoding="utf-8")
            (sub_folder / "MERGE-BODY.txt").write_text("Earlier landing body\n\nPipeline: 101, 103\n", encoding="utf-8")
            _git(repo, "worktree", "add", "--detach", "-q", str(sub_wt), base)
            draft_file = sub_wt / "uncommitted-draft.txt"
            draft_file.write_text("do not delete this draft\n", encoding="utf-8")
            before_sigs = {
                name: file_sig(sub_folder / name) for name in ("SPEC.json", "INPUTS.json", "MERGE-BODY.txt")
            }
            draft_sig = file_sig(draft_file)

            receipts1 = root / "receipts-1"
            receipts1.mkdir()
            with patch.dict(os.environ, env_patch), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value={"revision": 41}), \
                    patch.object(release_group, "inside_admission", return_value=True), \
                    patch.object(release_group, "run_suite", side_effect=fake_suite):
                with self.assertRaisesRegex(release_group.Refused, "preserving existing folder and worktree unchanged"):
                    release_group.compare(folder, receipts1, 9000)
            recorder.group.assert_not_called()
            self.assertTrue((receipts1 / "bisect.json").is_file())
            for name, sig in before_sigs.items():
                self.assertEqual(file_sig(sub_folder / name), sig, f"{name} must not be modified on collision")
            self.assertTrue(draft_file.is_file())
            self.assertEqual(file_sig(draft_file), draft_sig)
            self.assertIn("uncommitted-draft.txt", _git(sub_wt, "status", "--porcelain"))

            # Case 2: No 101-103-land folder, but pre-existing seat-land-101-103 worktree -> refuse before creating folder
            shutil.rmtree(sub_folder)
            receipts2 = root / "receipts-2"
            receipts2.mkdir()
            with patch.dict(os.environ, env_patch), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value={"revision": 42}), \
                    patch.object(release_group, "inside_admission", return_value=True), \
                    patch.object(release_group, "run_suite", side_effect=fake_suite):
                with self.assertRaisesRegex(release_group.Refused, "collides with survivor"):
                    release_group.compare(folder, receipts2, 9000)
            recorder.group.assert_not_called()
            self.assertFalse(sub_folder.exists())
            self.assertTrue(draft_file.is_file())
            self.assertEqual(file_sig(draft_file), draft_sig)

            # Clear the colliding draft worktree so fresh creation succeeds
            _git(repo, "worktree", "remove", "--force", str(sub_wt))
            receipts3 = root / "receipts-3"
            receipts3.mkdir()
            fresh_env = dict(
                env_patch,
                GIT_AUTHOR_DATE="2026-12-13T18:00:00Z",
                GIT_COMMITTER_DATE="2026-12-13T18:00:00Z",
            )
            with patch.dict(os.environ, fresh_env), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value={"revision": 43}), \
                    patch.object(release_group, "inside_admission", return_value=True), \
                    patch.object(release_group, "run_suite", side_effect=fake_suite):
                fresh = release_group.compare(folder, receipts3, 9000)
            self.assertFalse(fresh["bisect"]["reused_existing"])
            self.assertTrue(fresh["bisect"]["needs_pr"])
            recorder.group.assert_called_once()
            existing_commit = fresh["bisect"]["subset_candidate"]
            existing_tree = fresh["bisect"]["subset_tree"]

            # Case 3: Matching survivor folder, but worktree has an uncommitted draft -> refuse & preserve draft
            recorder.group.reset_mock()
            fresh_sigs = {
                name: file_sig(sub_folder / name) for name in ("SPEC.json", "INPUTS.json", "MERGE-BODY.txt")
            }
            dirty_draft = sub_wt / "wip.txt"
            dirty_draft.write_text("wip\n", encoding="utf-8")
            dirty_sig = file_sig(dirty_draft)
            receipts4 = root / "receipts-4"
            receipts4.mkdir()
            with patch.dict(os.environ, env_patch), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value={"revision": 44}), \
                    patch.object(release_group, "inside_admission", return_value=True), \
                    patch.object(release_group, "run_suite", side_effect=fake_suite):
                with self.assertRaisesRegex(release_group.Refused, "not a clean checkout"):
                    release_group.compare(folder, receipts4, 9000)
            recorder.group.assert_not_called()
            self.assertTrue(dirty_draft.is_file())
            self.assertEqual(file_sig(dirty_draft), dirty_sig)
            for name, sig in fresh_sigs.items():
                self.assertEqual(file_sig(sub_folder / name), sig)

            # Case 4: Exact verified clean matching survivor with distinct probe commit SHA ->
            # reuse folder/worktree without overwriting, run matched comparison directly on sub_wt,
            # and seal the comparison digest bound to existing_commit (NOT the probe commit's digest).
            dirty_draft.unlink()
            wt_sig = file_sig(sub_wt)
            suite_calls.clear()
            receipts5 = root / "receipts-5"
            receipts5.mkdir()
            reuse_env = dict(
                env_patch,
                GIT_AUTHOR_DATE="2026-12-13T19:00:00Z",
                GIT_COMMITTER_DATE="2026-12-13T19:00:00Z",
            )
            with patch.dict(os.environ, reuse_env), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value={"revision": 45}), \
                    patch.object(release_group, "inside_admission", return_value=True), \
                    patch.object(release_group, "run_suite", side_effect=fake_suite):
                reused = release_group.compare(folder, receipts5, 9000)
            self.assertTrue(reused["bisected"])
            self.assertTrue(reused["bisect"]["reused_existing"])
            self.assertEqual(reused["bisect"]["passing_items"], [101, 103])
            self.assertEqual(reused["bisect"]["subset_candidate"], existing_commit)
            # Confirm the probe created a distinct commit SHA and reuse ran run_suite directly on existing_commit
            self.assertEqual(suite_calls[-1], (sub_folder, sub_wt, existing_commit))
            probe_101_103_heads = [
                head for p_folder, p_wt, head in suite_calls[:-1]
                if p_wt != sub_wt and p_folder != folder and head not in (sources[0]["carry"], sources[1]["carry"], sources[2]["carry"])
            ]
            self.assertTrue(probe_101_103_heads)
            probe_commit = probe_101_103_heads[-1]
            self.assertNotEqual(probe_commit, existing_commit)
            expected_receipt = {
                "base_commit": base,
                "candidate_commit": existing_commit,
                "tree": existing_tree,
                "sources": [sources[0], sources[2]],
                "node_output_sha256": f"d-passed-{existing_commit}",
                "status": "passed",
                "reason": None,
            }
            wrong_probe_receipt = dict(expected_receipt, node_output_sha256=f"d-passed-{probe_commit}")
            expected_digest = hashlib.sha256(release_group._json_bytes(expected_receipt)).hexdigest()
            wrong_probe_digest = hashlib.sha256(release_group._json_bytes(wrong_probe_receipt)).hexdigest()
            self.assertNotEqual(expected_digest, wrong_probe_digest)
            self.assertEqual(reused["bisect"]["subset_comparison_sha256"], expected_digest)
            self.assertTrue((sub_folder / f"GROUP-COMPARISON-{expected_digest}.json").is_file())
            self.assertFalse((sub_folder / f"GROUP-COMPARISON-{wrong_probe_digest}.json").is_file())
            recorder.group.assert_called_once()
            recorded_args = recorder.group.call_args.args[1]
            self.assertEqual(recorded_args["candidate_commit"], existing_commit)
            self.assertEqual(recorded_args["comparison_sha256"], expected_digest)
            self.assertEqual(file_sig(sub_wt), wt_sig)
            for name, sig in fresh_sigs.items():
                self.assertEqual(file_sig(sub_folder / name), sig, f"{name} must not be overwritten on exact reuse")

            # Case 5: Reused survivor matched comparison fails -> refuse cleanly without recording or mutating folder
            recorder.group.reset_mock()

            def fail_on_reused(probe_folder, probe_receipts, probe_wt, live):
                if Path(probe_wt) == sub_wt:
                    return (
                        {"status": "failed", "reason": "reused survivor check failed", "started_ms": 100, "finished_ms": 200},
                        f"d-failed-{existing_commit}",
                    )
                return fake_suite(probe_folder, probe_receipts, probe_wt, live)

            receipts6 = root / "receipts-6"
            receipts6.mkdir()
            with patch.dict(os.environ, reuse_env), \
                    patch.object(release_group.config, "load", return_value=settings), \
                    patch.object(release_group, "Recorder", return_value=recorder), \
                    patch.object(release_group, "current_options", return_value={"revision": 46}), \
                    patch.object(release_group, "inside_admission", return_value=True), \
                    patch.object(release_group, "run_suite", side_effect=fail_on_reused):
                with self.assertRaisesRegex(release_group.Refused, "Matched comparison failed on reused survivor"):
                    release_group.compare(folder, receipts6, 9000)
            recorder.group.assert_not_called()
            self.assertEqual(file_sig(sub_wt), wt_sig)
            for name, sig in fresh_sigs.items():
                self.assertEqual(file_sig(sub_folder / name), sig)


if __name__ == "__main__":
    unittest.main()
