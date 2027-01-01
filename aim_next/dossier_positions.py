from __future__ import annotations

"""Lossless response-local wire packing for authorized message rows."""

FORMAT = "root-table-v1"


def pack_positions(answer, args):
    if args.get("position_format") != FORMAT:
        return answer
    rows, positions = [], {}
    for item in answer["items"]:
        position = item["stack_position"]
        root = position["root_id"]
        positions[root] = position
        row = dict(item)
        del row["stack_position"]
        row["stack_position_ref"] = root
        acts = row.get("acts")
        if (row.get("id") == root and acts is not None and position["cover"] is not None
                and acts.get("cover") == position["cover"]):
            row["acts"] = dict(acts)
            del row["acts"]["cover"]
            row["acts"]["cover_ref"] = root
        rows.append(row)
    return dict(answer, items=rows, position_format=FORMAT, positions=positions)


def position_of(page, item):
    # A sparse page may fit more rows inline, even when packing was requested.
    if "positions" in page:
        return page["positions"][item["stack_position_ref"]]
    return item["stack_position"]


def remove_preview_items(page, ids):
    page["items"] = [item for item in page["items"] if item["id"] not in ids]
    if "positions" in page:
        positions = page["positions"]
        page["positions"] = {item["stack_position_ref"]: positions[item["stack_position_ref"]]
                             for item in page["items"]}
