from __future__ import annotations

import io
import json
import sqlite3
from types import SimpleNamespace
import uuid
from unittest.mock import patch

from aim_next import cli
from aim_next.contract import LIMITS, _json
from aim_next.hosted_cli import HEADER_LIMIT, HostedCLI
from aim_next.profile import load_profile
from aim_next.route_pins import HOSTED_KIND

from reader_fixture import ReaderCase
import test_agent_cli
import test_outline_order


class WorkspaceTopicFoldersCase(ReaderCase):
    open_topic = test_outline_order.OutlineOrderCase.topic

    def folder(self, name, *, workspace="w1", **args):
        return self.committed(self.command("folder.create", dict(args, name=name),
                                           target={"workspace_id": workspace}))["folder"]

    def topics(self, actor="owner", **args):
        answer = self.store.view(actor, "workspace_topics", dict(args, workspace_id="w1"))
        self.assertNotIn("error", answer, answer)
        return answer

    def ids(self, **args):
        return [item["id"] for item in self.topics(**args)["items"]]

    def update(self, topic, **args):
        version = self.store.view("owner", "topic", {"topic_id": topic})["topic"]["version"]
        self.committed(self.command("topic.update", args, target={"topic_id": topic},
                                    expected={"topic_revision": version}))

    def test_flat_and_root_paging_and_counts_have_separate_membership(self):
        for topic in ("t2", "t3", "t4", "t5", "t6", "t7"):
            self.open_topic(topic)
        home = self.folder("Home", topic_ids=["t7", "t4", "t2"])
        child = self.folder("Child", parent_id=home["id"])
        self.update("t2", state="done")
        self.update("t3", state="done")
        self.update("t4", archived=True)
        self.update("t5", archived=True)
        flat = self.topics(limit=1)
        root = self.topics(scope="root", limit=1)
        fields = ("id", "parent_id", "name", "position", "revision")
        self.assertEqual(root["folders"], [{key: row[key] for key in fields} for row in (home, child)])
        self.assertFalse(root["folders_truncated"])
        self.assertNotIn("folders", flat)
        self.assertEqual(flat["groups"], {"done": 2, "archived": 2})
        self.assertEqual(root["groups"], {"done": 1, "archived": 1})
        self.assertEqual(flat["items"][0]["id"], "t7")
        self.assertEqual(flat["items"][0]["home"], home["id"])
        self.assertEqual(flat["items"][0]["aliases"], [])
        self.assertEqual(root["items"][0]["id"], "t6")
        self.assertIsNone(root["items"][0]["home"])
        self.assertEqual(self.ids(limit=1, cursor=flat["next_cursor"]), ["t6"])
        next_root = self.topics(limit=1, scope="root", cursor=root["next_cursor"])
        self.assertEqual([row["id"] for row in next_root["items"]], ["t1"])
        self.assertNotIn("folders", next_root)
        self.assertNotIn("folders_truncated", next_root)
        self.assertEqual(next_root["groups"], root["groups"])
        self.assertEqual(self.ids(scope="root", done=True), ["t3"])
        self.assertEqual(self.ids(scope="root", archived=True), ["t5"])
        self.assertEqual(self.ids(folder_id=home["id"], done=True), ["t2"])
        self.assertEqual(self.ids(folder_id=home["id"], archived=True), ["t4"])

    def test_selected_home_is_scoped_to_the_first_open_root_page(self):
        self.open_topic("t2")
        self.open_topic("t3")
        parent = self.folder("Parent")["id"]
        home = self.folder("Home", parent_id=parent, topic_ids=["t1"])["id"]
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO folder_entries VALUES (?,?,1)", (parent, "t1"))
        self.committed(self.command("workspace.create", {"id": "other", "title": "Other", "purpose": ""}))
        self.open_topic("elsewhere", workspace="other")
        self.folder("Private", workspace="other", topic_ids=["elsewhere"])
        root = self.topics(scope="root", limit=1, build=False)
        self.assertNotIn("selected_home", root)
        self.assertTrue(root["next_cursor"])
        for topic, expected in (("t1", home), ("t2", None), ("missing", None), ("elsewhere", None)):
            selected = self.topics(scope="root", limit=1, build=False, selected_topic_id=topic)
            self.assertEqual(selected.pop("selected_home"), {"topic_id": topic, "home": expected})
            self.assertEqual(selected, root)
        for args in ({}, {"folder_id": home}, {"scope": "root", "cursor": root["next_cursor"]},
                     {"scope": "root", "done": True}, {"scope": "root", "archived": True},
                     {"scope": "root", "selected_topic_id": None}):
            answer = self.store.view("owner", "workspace_topics",
                                     {"workspace_id": "w1", "selected_topic_id": "t1", **args})
            self.assertEqual(answer.get("error", {}).get("code"), "INVALID_ARGUMENT", answer)

    def test_open_aliases_leave_done_and_archive_counts_to_the_home(self):
        for topic in ("t2", "t3"):
            self.open_topic(topic)
        home = self.folder("Home", topic_ids=["t1"])
        other = self.folder("Also here", topic_ids=["t2"])
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO folder_entries VALUES (?,?,1)",
                           [(other["id"], "t1"), (other["id"], "t3")])
            db.execute("UPDATE topics SET list_position=100 WHERE id IN ('t1','t2','t3')")
        self.committed(self.command("outline.order_set", {"ids": ["t1", "t3", "t2"]},
                                    {"workspace_id": "w1"}, {"order_revision": 0}))
        first = self.topics(folder_id=other["id"], limit=2)
        self.assertEqual([row["id"] for row in first["items"]], ["t3", "t2"])
        self.assertEqual(first["items"][0]["aliases"], [other["id"]])
        self.assertIsNone(first["items"][0]["home"])
        self.assertEqual(first["order"], {"ids": ["t1", "t3", "t2"], "revision": 1})
        self.assertEqual(self.topics("agent-a", folder_id=other["id"])["order"]["ids"], [])
        self.assertEqual(self.ids(folder_id=other["id"], cursor=first["next_cursor"]), ["t1"])
        self.assertEqual(self.ids(scope="root"), ["t3"])

        self.update("t1", state="done")
        self.assertEqual(self.ids(folder_id=other["id"]), ["t3", "t2"])
        self.assertEqual(self.ids(folder_id=other["id"], done=True), [])
        self.assertEqual(self.topics(folder_id=other["id"])["groups"]["done"], 0)
        done, = self.topics(folder_id=home["id"], done=True)["items"]
        self.assertEqual((done["home"], done["aliases"]), (home["id"], [other["id"]]))
        self.update("t1", archived=True)
        self.assertEqual(self.ids(folder_id=other["id"], archived=True), [])
        self.assertEqual(self.topics(folder_id=other["id"])["groups"]["archived"], 0)
        self.assertEqual(self.ids(folder_id=home["id"], archived=True), ["t1"])
        self.update("t1", archived=False)
        self.send("Reopened by writing")
        self.assertEqual(self.ids(folder_id=other["id"]), ["t3", "t2", "t1"])
        self.assertEqual(self.topics(folder_id=home["id"])["groups"], {"done": 0, "archived": 0})

    def test_tree_and_placements_reflect_rename_and_delete_on_the_next_read(self):
        parent = self.folder("First name")
        child = self.folder("Child", parent_id=parent["id"], topic_ids=["t1"])
        target = {"workspace_id": "w1", "folder_id": parent["id"]}
        self.committed(self.command("folder.rename", {"name": "Renamed"}, target=target,
                                    expected={"folder_revision": 1}))
        renamed, nested = self.topics(scope="root")["folders"]
        self.assertEqual((renamed["name"], renamed["revision"]), ("Renamed", 2))
        self.assertEqual(nested["parent_id"], parent["id"])
        self.committed(self.command("folder.delete", {}, target=target, expected={"folder_revision": 2}))
        lifted, = self.topics(scope="root")["folders"]
        self.assertEqual((lifted["id"], lifted["parent_id"], lifted["revision"]), (child["id"], None, 2))
        self.assertEqual(self.ids(folder_id=child["id"]), ["t1"])
        self.committed(self.command("folder.delete", {}, target=dict(target, folder_id=child["id"]),
                                    expected={"folder_revision": 2}))
        root = self.topics(scope="root")
        self.assertEqual(root["folders"], [])
        topic, = root["items"]
        self.assertEqual((topic["id"], topic["home"], topic["aliases"]), ("t1", None, []))

    def test_scope_validation_and_tree_cap(self):
        self.committed(self.command("workspace.create", {"id": "other", "title": "Other", "purpose": ""}))
        outside = self.folder("Other folder", workspace="other")
        for actor, args, code in (
            ("owner", {"folder_id": outside["id"]}, "FOLDER_NOT_FOUND"),
            ("owner", {"folder_id": "missing"}, "FOLDER_NOT_FOUND"),
            ("outsider", {"folder_id": outside["id"]}, "FORBIDDEN"),
            ("outsider", {"scope": "root"}, "FORBIDDEN"),
            ("owner", {"scope": "other"}, "INVALID_ARGUMENT"),
            ("owner", {"scope": None}, "INVALID_ARGUMENT"),
            ("owner", {"folder_id": None}, "INVALID_ARGUMENT"),
            ("owner", {"folder_id": outside["id"], "scope": "root"}, "INVALID_ARGUMENT"),
            ("owner", {"scope": "root", "build": True}, "INVALID_ARGUMENT"),
        ):
            with self.subTest(actor=actor, args=args):
                answer = self.store.view(actor, "workspace_topics", dict(args, workspace_id="w1"))
                self.assertEqual(answer.get("error", {}).get("code"), code, answer)
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO topic_folders VALUES (?,'w1',NULL,?, ?,1,'owner',0)",
                           [(f"folder-{n:03}", f"Folder {n}", n) for n in range(501)])
        root = self.topics(scope="root", build=False)
        self.assertEqual([row["id"] for row in root["folders"]], [f"folder-{n:03}" for n in range(500)])
        self.assertTrue(root["folders_truncated"])
        self.assertIn("conversation_topic", root)
        self.assertNotIn("conversation_topic", self.topics(folder_id="folder-000", build=False))
        self.assertNotIn("folders", self.store.view("owner", "topic", {"topic_id": "t1"}))

    def test_capped_tree_keeps_ancestors_and_flags_escaped_name_bytes(self):
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO topic_folders VALUES (?,'w1',NULL,?, ?,1,'owner',0)",
                           [(f"r-{n:03}", "Root", n) for n in range(499)])
            db.execute("INSERT INTO topic_folders VALUES ('child','w1','r-498','Child',0,1,'owner',0)")
            db.execute("INSERT INTO topic_folders VALUES ('grandchild','w1','child','Grandchild',0,1,'owner',0)")
        root = self.topics(scope="root")
        self.assertTrue(root["folders_truncated"])
        self.assertEqual(len(root["folders"]), 500)
        self.assertEqual(root["folders"][-1]["id"], "child")
        self.assertNotIn("grandchild", {row["id"] for row in root["folders"]})

        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE topic_folders SET name=?", ('"' * LIMITS["folder_name_utf8_bytes"],))
        root = self.topics(scope="root")
        self.assertTrue(root["folders_truncated"])
        self.assertGreater(len(root["folders"]), 1)
        self.assertLess(len(root["folders"]), 500)
        self.assertLessEqual(len(_json(root["folders"]).encode("utf-8")), LIMITS["summary_utf8_bytes"])
        self.assertEqual(self.ids(), ["t1"], "the fallback flat list is complete")

    def test_tree_leaves_room_for_large_topic_rows_in_the_hosted_envelope(self):
        self.open_topic("t2")
        for topic in ("t1", "t2"):
            self.update(topic, title="x" * 1020000)
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO topic_folders VALUES (?,'w1',NULL,?, ?,1,'owner',0)",
                           [(f"f-{n:03}", '"' * LIMITS["folder_name_utf8_bytes"], n) for n in range(40)])
        with patch("aim_next.store.HOSTED_JSON_FRAME_BYTES", 16384):
            root = self.topics(scope="root", limit=2)
        self.assertEqual([item["id"] for item in root["items"]], ["t2", "t1"])
        self.assertTrue(root["folders_truncated"])
        self.assertGreater(len(root["folders"]), 0)
        self.assertLessEqual(len(_json({"result": root}).encode("utf-8")), 16384)


class HostedFolderPagesCase(test_agent_cli.AgentCLIBase):
    open_topic = test_outline_order.OutlineOrderCase.topic
    update = WorkspaceTopicFoldersCase.update
    frame_limit = HEADER_LIMIT

    def setUp(self):
        super().setUp()
        self.open_topic("t2")
        home = self.path.parent / "seat"
        home.mkdir(mode=0o700)
        destination = {"kind": HOSTED_KIND, "protocol_version": 1,
                       "codex_home": str(home.resolve()), "thread_id": str(uuid.uuid4())}
        with self.store.runner_guard("folder-list-broker-fixture") as guard:
            self.store.provision_route_pin(guard, "agent-a", destination, owner_id="owner")
        profile_path = self.profiles["agent-a"]
        self.broker = HostedCLI(SimpleNamespace(profile=load_profile(profile_path), profile_path=str(profile_path),
                                                destination=destination))
        self.addCleanup(self.broker.close)
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE topics SET list_position=8 WHERE id IN ('t1','t2')")

    def add_aliases(self, count, topics):
        aliases = [f"f-{index:032x}" for index in range(count)]
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO topic_folders VALUES (?,'w1',NULL,'Alias',?,1,'owner',0)",
                           [(identity, index) for index, identity in enumerate(aliases)])
            db.executemany("INSERT INTO folder_entries VALUES (?,?,1)",
                           [(folder, topic) for folder in aliases for topic in topics])
        return aliases

    def run_cli(self, *argv, payload=b""):
        out, err = io.StringIO(), io.StringIO()
        code = cli.main(["--broker", self.broker.path, *argv],
                        stdin=io.BytesIO(payload), stdout=out, stderr=err)
        self.assertEqual((code, err.getvalue()), (0, ""), out.getvalue()[:300])
        return out.getvalue()

    def page(self, **args):
        request = self.request("view", {"name": "workspace_topics", "args": dict(args, workspace_id="w1")})
        page = json.loads(self.run_cli("view", "-", payload=_json(request).encode("utf-8")))
        self.assertLessEqual(len(_json({"result": page}).encode("utf-8")), self.frame_limit)
        return page

    def set_frame_limit(self, size):
        self.frame_limit = size
        for target in ("aim_next.store.HOSTED_JSON_FRAME_BYTES", "aim_next.hosted_cli.HEADER_LIMIT"):
            bound = patch(target, size)
            bound.start()
            self.addCleanup(bound.stop)

    def test_topic_pages_fit_long_titles_and_aliases_through_the_broker(self):
        self.set_frame_limit(12000)
        title = "é" * 1000
        for identity in ("t1", "t2"):
            self.update(identity, title=title)
        aliases = self.add_aliases(120, ("t1", "t2"))

        first = self.page(limit=2)
        self.assertEqual(first["next_cursor"], "0:8:t2")
        second = self.page(limit=2, cursor=first["next_cursor"])
        self.assertIsNone(second["next_cursor"])
        for page, identity in ((first, "t2"), (second, "t1")):
            item, = page["items"]
            self.assertEqual(item["id"], identity)
            self.assertEqual(item["title"], title)
            self.assertEqual(item["aliases"], aliases)
            self.assertNotIn("aliases_truncated", item)
        self.assertEqual(first["groups"], second["groups"])
        out = self.run_cli("topics", "w1")
        self.assertEqual([line.split()[0] for line in out.splitlines() if line.startswith(("t1 ", "t2 "))],
                         ["t2", "t1"])

    def test_one_oversized_alias_list_keeps_its_topic_and_advances(self):
        self.set_frame_limit(12000)
        title = "The complete topic title"
        self.update("t2", title=title)
        home = self.committed(self.command("folder.create", {"name": "Home", "topic_ids": ["t2"]},
                                           target={"workspace_id": "w1"}))["folder"]["id"]
        aliases = self.add_aliases(400, ("t2",))

        first = self.page(limit=2)
        row, = first["items"]
        self.assertEqual((row["id"], row["title"], row["home"]), ("t2", title, home))
        self.assertTrue(row["aliases_truncated"])
        self.assertGreater(len(row["aliases"]), 0)
        self.assertLess(len(row["aliases"]), len(aliases))
        self.assertEqual(row["aliases"], aliases[:len(row["aliases"])])
        self.assertEqual(first["next_cursor"], "0:8:t2")
        next_page = self.page(limit=2, cursor=first["next_cursor"])
        following, = next_page["items"]
        self.assertEqual(following["id"], "t1")
        self.assertNotIn("aliases_truncated", following)
        self.assertIsNone(next_page["next_cursor"])
        self.assertEqual([item["id"] for item in self.page(folder_id=aliases[-1], limit=1)["items"]], ["t2"])

    def seed_saved_order(self):
        # Legal multibyte identifiers keep the legacy saved order large enough
        # to exercise the exact frame edge with a valid title.
        ids = [str(n) + "😀" * 170 for n in range(14)]
        with sqlite3.connect(self.path) as db:
            db.executemany("INSERT INTO topics(id,workspace_id,title,creator_id,version,state) "
                           "VALUES (?,'w1','Previously done','owner',0,'done')", [(identity,) for identity in ids])
        return ids

    def fill_frame_with_title(self, actor, topic, **args):
        initial = 100
        self.update(topic, title='"' * initial)
        measured = self.store.view(actor, "workspace_topics", dict(args, workspace_id="w1"))
        used = len(_json({"result": measured}).encode("utf-8"))
        self.set_frame_limit(used + 1000)
        title = '"' * (initial + (self.frame_limit - 10 - used) // 2)
        self.update(topic, title=title)
        return title

    def test_legacy_row_stays_readable_when_the_truncation_flag_cannot_fit(self):
        order = self.seed_saved_order()
        self.committed(self.command("outline.order_set", {"ids": order}, {"workspace_id": "w1"},
                                    {"order_revision": 0}, actor="agent-a"))
        title = self.fill_frame_with_title("agent-a", "t2", limit=1)
        baseline = self.page(limit=1)
        self.assertLessEqual(self.frame_limit - len(_json({"result": baseline}).encode("utf-8")), 11)
        self.assertEqual(baseline["items"][0]["aliases"], [])

        alias, = self.add_aliases(1, ("t2",))
        first = self.page(limit=1)
        topic, = first["items"]
        self.assertEqual((topic["id"], topic["title"]), ("t2", title))
        self.assertFalse({"home", "aliases", "aliases_truncated"} & topic.keys())
        self.assertEqual((first["order"], first["next_cursor"]), (baseline["order"], baseline["next_cursor"]))
        next_page = self.page(limit=1, cursor=first["next_cursor"])
        self.assertEqual([item["id"] for item in next_page["items"]], ["t1"])
        self.assertEqual([item["id"] for item in self.page(folder_id=alias, limit=1)["items"]], ["t2"])

    def test_page_that_fits_keeps_its_short_cursor(self):
        order = self.seed_saved_order()
        newest = "😀" * 200
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT INTO topics(id,workspace_id,title,creator_id,version,list_position) "
                       "VALUES (?,'w1','Newest','owner',0,9)", (newest,))
            db.execute("INSERT INTO topic_summaries(topic_id,message_count) VALUES (?,0)", (newest,))
        self.committed(self.command("outline.order_set", {"ids": order}, {"workspace_id": "w1"},
                                    {"order_revision": 0}, actor="agent-a"))
        self.fill_frame_with_title("agent-a", newest, limit=2)
        page = self.page(limit=2)
        self.assertLessEqual(self.frame_limit - len(_json({"result": page}).encode("utf-8")), 11)
        self.assertEqual([item["id"] for item in page["items"]], [newest, "t2"])
        self.assertEqual(page["next_cursor"], "0:8:t2")
        self.assertEqual([item["id"] for item in self.page(limit=2, cursor=page["next_cursor"])["items"]], ["t1"])

    def test_quote_heavy_long_titles_keep_their_placements_and_following_row(self):
        title = '"' * 1047000 + " distantmarker"
        self.update("t2", title=title)
        aliases = self.add_aliases(400, ("t2",))

        page = self.page(limit=2)
        newest, following = page["items"]
        self.assertEqual((newest["id"], following["id"]), ("t2", "t1"))
        self.assertEqual(newest["title"], '"' * 999 + "…")
        self.assertTrue(newest["title_truncated"])
        self.assertEqual(newest["aliases"], aliases)
        self.assertIsNone(newest["home"])
        self.assertNotIn("aliases_truncated", newest)
        self.assertNotIn("title_truncated", following)
        self.assertIsNone(page["next_cursor"])
        self.assertEqual(self.page(scope="root", limit=1)["items"][0]["title"], newest["title"])
        self.assertEqual(self.page(folder_id=aliases[-1], limit=1)["items"][0]["title"], newest["title"])

        output = self.run_cli("topics", "w1")
        self.assertIn('t2  ' + '"' * 119 + "…", output)
        self.assertIn("t1  Topic", output)
        request = self.request("view", {"name": "topic", "args": {"topic_id": "t2"}})
        opened = json.loads(self.run_cli("view", "-", payload=_json(request).encode("utf-8")))
        self.assertEqual(opened["topic"]["title"], title)
        search = self.store.view("owner", "search", {"workspace_id": "w1", "query": "distantmarker", "kinds": ["topic"]})
        self.assertEqual([item["id"] for item in search["groups"][0]["results"]], ["t2"])

    def test_title_cap_counts_unicode_characters_including_the_ellipsis(self):
        title = "😀" * 1000
        self.update("t1", title=title)
        self.update("t2", title=title + "end")
        newest, following = self.page(limit=2)["items"]
        self.assertEqual(newest["title"], "😀" * 999 + "…")
        self.assertTrue(newest["title_truncated"])
        self.assertEqual(following["title"], title)
        self.assertNotIn("title_truncated", following)
        opening = self.store.view("owner", "topic_opening", {"topic_id": "t2"})
        self.assertEqual(opening["header"]["topic"]["title"], title + "end")
