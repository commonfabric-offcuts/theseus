#!/usr/bin/python3 -I
from __future__ import annotations

"""Make or score a weekly Designer worksheet for the first phone viewport of active covers."""

import argparse
from datetime import date
import json
from pathlib import Path
import sys
from urllib.parse import urlencode

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from aim_next.cover_echo import cover_step_words
from aim_next.profile import ProfileError, load_profile


VIEWPORT = [390, 844]
OPTIONS = ("none", "chart", "timeline", "status-table")


def worksheet(profile, topics):
    """Sample one Feed page per topic. Do not export message text, waits or pictures."""
    store = profile.store()

    def read(name, **args):
        answer = store.view(profile.actor_id, name, args)
        if "error" in answer:
            code = answer["error"]["code"]
            if name == "visual_parts" and code == "FORBIDDEN":
                return None  # Another writer's counts require the owner or coordinator.
            raise ValueError(f"{name} refused ({code})")
        return answer

    rows, usage, more = [], {}, []
    for topic_id in dict.fromkeys(topics):
        topic = read("topic", topic_id=topic_id)["topic"]
        if topic["archived"]:
            continue
        workspace = topic["workspace_id"]
        page = read("topic_dossiers", topic_id=topic_id, limit=8)
        if page["next_cursor"]:
            more.append(topic_id)
        roots = {entry["root_id"] for entry in page["dossiers"]}
        for item in page["items"]:
            if item["id"] not in roots or item["whisper"] or item.get("withheld") or item.get("removal"):
                continue
            cover = item["acts"].get("cover")
            if not cover or not cover.get("writer"):
                continue
            writer = cover["writer"]
            counts = usage.setdefault(workspace, {})
            if writer not in counts:
                parts = read("visual_parts", workspace_id=workspace, actor_id=writer)
                counts[writer] = parts["usage"]["counts"] if parts else None
            target = "wait" if cover["waiting"] else "Now"
            if target == "Now" and not cover_step_words(cover).get("now"):
                target = "missing"
            rows.append({"workspace": workspace, "writer": writer, "topic": topic_id,
                         "root": item["id"], "revision": cover["revision"],
                         "link": "?" + urlencode({"topic": topic_id, "message": item["id"]}),
                         "target": target, "visible": False if target == "missing" else None,
                         "plain_english": None, "faster_part": None})
    return {"instance": profile.instance_id, "date": date.today().isoformat(), "viewport": VIEWPORT,
            "topics_with_more": more, "usage": usage, "reviews": rows}


def score(current, filled):
    """Bind human observations to current revisions and authoritative writer counts."""
    if (not isinstance(filled, dict) or filled.get("instance") != current["instance"]
            or filled.get("viewport") != VIEWPORT or not isinstance(filled.get("reviews"), list)):
        raise ValueError("Use the worksheet for this instance at 390 × 844")
    available = {row["root"]: row for row in current["reviews"]}
    reviews = []
    for observation in filled["reviews"]:
        if not isinstance(observation, dict) or not isinstance(observation.get("root"), str):
            raise ValueError("Expected a review with a root")
        row = available.pop(observation["root"], None)
        if not row or any(observation.get(k) != row[k] for k in ("revision", "topic", "workspace", "writer", "target")):
            raise ValueError("A cover changed, left the sample or appears twice. Refresh the worksheet.")
        visible, plain, part = (observation.get(k) for k in ("visible", "plain_english", "faster_part"))
        if (type(visible) is not bool or type(plain) is not bool or part not in OPTIONS
                or (row["target"] == "missing" and visible)):
            raise ValueError(f"Check visibility, plain English and faster part {OPTIONS} for {row['root']}")
        reviews.append(dict(row, visible=visible, plain_english=plain, faster_part=part,
                            score=int(visible) + int(plain) + int(part == "none")))
    return dict(current, reviews=sorted(reviews, key=lambda row: (row["score"], row["writer"])))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--profile", type=Path)
    source.add_argument("--broker")
    parser.add_argument("--topic", action="append", required=True, help="Repeat to sample more topics")
    parser.add_argument("--scores", type=Path, help="Completed JSON worksheet from the 390 × 844 review")
    args = parser.parse_args()
    try:
        if args.broker:
            from aim_next.hosted_cli import RemoteProfile
            profile = RemoteProfile.connect(args.broker)
        else:
            profile = load_profile(args.profile)
        report = worksheet(profile, args.topic)
        if args.scores:
            report = score(report, json.loads(args.scores.read_text(encoding="utf-8")))
        print(json.dumps(report, indent=2))
    except (ProfileError, OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
