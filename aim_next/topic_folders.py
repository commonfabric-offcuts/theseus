from __future__ import annotations

"""Storage for the folder tree and each topic's home and aliases."""


FOLDER_SCHEMA = [
    "CREATE TABLE topic_folders ("
    "id TEXT NOT NULL PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id),"
    " parent_id TEXT, name TEXT NOT NULL, position INTEGER NOT NULL,"
    " revision INTEGER NOT NULL CHECK(revision>0), created_by TEXT NOT NULL REFERENCES actors(id),"
    " created_ms INTEGER NOT NULL, UNIQUE(workspace_id,id),"
    " FOREIGN KEY(workspace_id,parent_id) REFERENCES topic_folders(workspace_id,id))",
    "CREATE INDEX topic_folder_children ON topic_folders(workspace_id,parent_id,position,id)",
    "CREATE TABLE folder_entries ("
    "folder_id TEXT NOT NULL REFERENCES topic_folders(id), topic_id TEXT NOT NULL REFERENCES topics(id),"
    " alias INTEGER NOT NULL CHECK(alias IN (0,1)), PRIMARY KEY(folder_id,topic_id))",
    "CREATE INDEX topic_folder_entries ON folder_entries(topic_id)",
    "CREATE UNIQUE INDEX topic_home_folder ON folder_entries(topic_id) WHERE alias=0",
]
FOLDER_DOWN = ("DROP TABLE folder_entries", "DROP TABLE topic_folders")
FOLDER_OCCUPIED = "SELECT EXISTS (SELECT 1 FROM topic_folders) OR EXISTS (SELECT 1 FROM folder_entries)"
