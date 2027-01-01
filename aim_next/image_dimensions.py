from __future__ import annotations

"""Derived image metadata. Never decode pixels or rewrite a saved attachment."""

import json


PREFIX = "image_dimensions.v1:"


def _orientation(data):
    """Read just the primary TIFF directory. Do not follow thumbnail or EXIF pointers."""
    if data[:6] == b"Exif\0\0":
        data = data[6:]
    if data[:4] == b"II*\0":
        order = "little"
    elif data[:4] == b"MM\0*":
        order = "big"
    else:
        return None
    start = int.from_bytes(data[4:8], order)
    if start < 8 or start + 2 > len(data):
        return None
    count = int.from_bytes(data[start:start + 2], order)
    start += 2
    if count > (len(data) - start) // 12:
        return None
    orientation = None
    for pos in range(start, start + 12 * count, 12):
        if int.from_bytes(data[pos:pos + 2], order) == 0x112:
            # A single SHORT fits in the entry's value field.
            if (orientation is not None or int.from_bytes(data[pos + 2:pos + 4], order) != 3
                    or int.from_bytes(data[pos + 4:pos + 8], order) != 1):
                return None
            orientation = int.from_bytes(data[pos + 8:pos + 10], order)
            if not 1 <= orientation <= 8:
                return None
    return orientation or 1


def gif_canvas(data):
    """GIF publication checks only the signature and trailer. Also require image data."""
    def table(packed):
        return 3 << ((packed & 7) + 1) if packed & 128 else 0

    width, height = int.from_bytes(data[6:8], "little"), int.from_bytes(data[8:10], "little")
    pos, image = 13 + table(data[10]), False
    while pos < len(data) - 1:
        if data[pos] == 0x21:  # Extension and label, then length-prefixed blocks.
            pos += 2
        elif data[pos] == 0x2c and pos + 10 < len(data):
            left, top, w, h = (int.from_bytes(data[n:n + 2], "little") for n in range(pos + 1, pos + 9, 2))
            if not w or not h or left + w > width or top + h > height:
                return None
            pos += 10 + table(data[pos + 9])
            if pos + 1 >= len(data) or not 2 <= data[pos] <= 8 or not data[pos + 1]:
                return None
            pos += 1  # LZW minimum code size
            image = True
        else:
            return None
        while pos < len(data) and data[pos]:
            pos += data[pos] + 1
        pos += 1  # block terminator
    return (width, height) if image and pos == len(data) - 1 else None


class Header:
    """Filled during the existing structure walk, before any publication lock."""

    def __init__(self):
        self.canvas = None
        self.orientation = 1
        self.has_exif = False
        self.valid = True

    def exif(self, payload):
        self.orientation = None if self.has_exif else _orientation(payload)
        self.has_exif = True

    def webp(self, kind, payload, *, frame=None):
        if kind == b"VP8X":  # Extended or animated: use the canvas, never a frame.
            self.canvas = (int.from_bytes(payload[4:7], "little") + 1,
                           int.from_bytes(payload[7:10], "little") + 1)
            if self.canvas[0] * self.canvas[1] >= 1 << 32:
                self.valid = False
            return
        if kind == b"VP8L":
            bits = int.from_bytes(payload[1:5], "little")
            pixels = ((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
        else:
            pixels = (int.from_bytes(payload[6:8], "little") & 0x3fff,
                      int.from_bytes(payload[8:10], "little") & 0x3fff)
        if frame is not None:
            x, y, w, h = (int.from_bytes(frame[n:n + 3], "little") for n in range(0, 12, 3))
            if (not self.canvas or pixels != (w + 1, h + 1)
                    or 2 * x + w >= self.canvas[0] or 2 * y + h >= self.canvas[1]):
                self.valid = False
        elif self.canvas is None:
            self.canvas = pixels
        elif pixels != self.canvas:
            self.valid = False

    def fields(self):
        if not self.valid or self.canvas is None or self.orientation is None:
            return {}
        width, height = self.canvas
        if not (0 < width < 1 << 31 and 0 < height < 1 << 31):
            return {}
        if self.orientation >= 5:
            width, height = height, width
        return {"width": width, "height": height}


def key(media_id, digest):
    return PREFIX + digest + ":" + media_id


def record(db, row, fields, *, backfilled=False):
    if not fields:
        return 0
    return db.execute("INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)",
                      (key(row["id"], row["sha256"]), json.dumps([fields["width"], fields["height"], backfilled]))).rowcount


def fields(value, *, publication=False):
    if not value:
        return {}
    try:
        width, height, backfilled = json.loads(value)
    except (TypeError, ValueError):
        return {}
    # Upload recovery compares the media status to the exact original publish
    # result. A later measurement belongs to readers, never to that receipt.
    if publication and backfilled:
        return {}
    if all(type(n) is int and 0 < n < 1 << 31 for n in (width, height)):
        return {"width": width, "height": height}
    return {}


def lookup(db, row, *, publication=False):
    result = db.execute("SELECT value FROM metadata WHERE key=?", (key(row["id"], row["sha256"]),)).fetchone()
    return fields(result[0], publication=publication) if result else {}


def project(db, attachments):
    """One indexed batch for the inline descriptors already visible on this page."""
    pictures = {}
    for item in attachments:
        if (item.get("inline") is True and "width" not in item
                and isinstance(item.get("id"), str) and isinstance(item.get("sha256"), str)):
            pictures.setdefault(key(item["id"], item["sha256"]), []).append(item)
    if pictures:
        for name, value in db.execute(
            "SELECT m.key,m.value FROM json_each(?) ids CROSS JOIN metadata m ON m.key=ids.value",
            (json.dumps(list(pictures)),),
        ):
            pixels = fields(value)
            for item in pictures[name]:
                item.update(pixels)


def measure_page(db, items):
    """Charge dimensions before views trim their rows or choose a cursor."""
    project(db, (item["attachment"] for item in items if item.get("attachment")))
