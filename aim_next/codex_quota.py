from __future__ import annotations

"""Bounded, private state for the hosted Codex quota readings in Health."""

import hashlib
import json

MINUTE_MS = 60_000
DAY_MS = 24 * 60 * MINUTE_MS
POLL_SECONDS = 30 * 60
RECHECK_SECONDS = 60
STALE_MS = 90 * MINUTE_MS
WINDOWS = ("primary", "secondary")
PREFIX = "codex_quota.v1:"


def fingerprint(value):
    return hashlib.sha256(value.encode("utf-8", "surrogatepass")).hexdigest()


def _identity_field(value):
    return value if isinstance(value, str) and 0 < len(value) <= 320 and value.strip() else None


def account_identity(result, child_id):
    account = result.get("account") if isinstance(result, dict) else None
    if not isinstance(account, dict) or account.get("type") != "chatgpt":
        return None
    email = _identity_field(account.get("email"))
    if email is None:
        # A valid ChatGPT login can keep its identity private. Collect readings
        # for this child without assuming its successor uses the same account.
        return fingerprint("child:" + child_id)
    plan = _identity_field(account.get("planType"))
    workspace = _identity_field(account.get("workspaceName"))
    return fingerprint(json.dumps([email.strip().casefold(), plan, workspace]))


def snapshot_account(payload):
    value = _identity_field(payload.get("accountId")) if isinstance(payload, dict) else None
    return fingerprint(value) if value is not None else None


def snapshot(payload):
    if not isinstance(payload, dict):
        return None
    buckets = payload.get("rateLimitsByLimitId")
    limits = buckets.get("codex") if isinstance(buckets, dict) else None
    if limits is None:
        limits = payload.get("rateLimits")
    if not isinstance(limits, dict) or limits.get("limitId") not in (None, "codex"):
        return None
    windows = {}
    for name in WINDOWS:
        row = limits.get(name)
        if name in limits and row is None:
            windows[name] = None
            continue
        if not isinstance(row, dict):
            continue
        used, minutes, resets = (row.get(key) for key in ("usedPercent", "windowDurationMins", "resetsAt"))
        if type(used) not in (float, int) or not 0 <= used <= 100:
            continue
        sample = {"used_percent": used}
        if type(minutes) is int and 0 < minutes <= 525_600:
            sample["minutes"] = minutes
        if type(resets) is int and 0 < resets <= 4_102_444_800:
            sample["resets_ms"] = resets * 1000
        windows[name] = sample
    return windows or None


def _load(db, key):
    row = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else {}


def record(db, home, account, windows, now, *, partial=False, preserve=(), snapshot_id=None):
    key = PREFIX + fingerprint(home)
    old = _load(db, key)
    if account is None:
        return bool(db.execute("DELETE FROM metadata WHERE key=?", (key,)).rowcount), [], []
    old_id = old.get("snapshot_id")
    same_account = old.get("account") == account and (snapshot_id is None or old_id in (None, snapshot_id))
    # An identity change discards stored readings. A newer event still
    # takes precedence over an outstanding poll issued by this child.
    previous = old.get("windows", {}) if same_account else {}
    if windows is None:
        if same_account:
            return False, [], []
        windows = {}

    current = {name: row for name, row in previous.items() if partial or name in preserve}
    accepted, invalidated = [], []
    for name, row in windows.items():
        if name in preserve:
            continue
        if row is None:
            if not partial:
                current.pop(name, None)
            continue
        prior = previous.get(name)
        time_fields = ("minutes", "resets_ms")
        if any(key not in row for key in time_fields):
            if (not prior or prior["resets_ms"] <= now
                    or any(key in row and row[key] != prior[key] for key in time_fields)):
                current.pop(name, None)
                invalidated.append(name)
                continue
            row = {**{key: prior[key] for key in time_fields}, **row}
        if row["resets_ms"] <= now:
            continue
        if prior and now < prior["observed_ms"]:
            current[name] = prior
            continue
        accepted.append(name)
        same_window = (prior and prior["resets_ms"] == row["resets_ms"] and prior["minutes"] == row["minutes"]
                       and row["used_percent"] >= prior["used_percent"])
        # Notifications often repeat both windows after a turn. Keep the
        # latest change, and record unchanged readings at most once a minute.
        if same_window and row["used_percent"] == prior["used_percent"] and now - prior["observed_ms"] < MINUTE_MS:
            current[name] = prior
            continue
        current[name] = dict(row, observed_ms=now,
                             since_ms=prior["since_ms"] if same_window else now,
                             since_percent=prior["since_percent"] if same_window else row["used_percent"])

    current_id = snapshot_id if snapshot_id is not None else old_id if same_account else None
    if same_account and current == previous and current_id == old_id:
        return False, accepted, invalidated
    value = {"account": account, "snapshot_id": current_id, "windows": current}
    db.execute("INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)", (key, json.dumps(value)))
    return True, accepted, invalidated


def _estimate(row, observed):
    used = row["used_percent"]
    if used == 100:
        return None
    elapsed = observed - row["since_ms"]
    increase = used - row["since_percent"]
    if elapsed < POLL_SECONDS * 1000 or increase <= 0:
        return None
    remaining = (100 - used) * elapsed
    if remaining >= (row["resets_ms"] - observed) * increase:
        return None
    return observed + round(remaining / increase)


def view(db, homes, now):
    accounts = []
    for home, seats in sorted(homes.items(), key=lambda pair: tuple(sorted(pair[1]))):
        value = _load(db, PREFIX + fingerprint(home))
        samples = value.get("windows", {}).values()
        observed = max((sample["observed_ms"] for sample in samples), default=None)
        windows = [
            {key: sample[key] for key in ("minutes", "used_percent", "resets_ms", "observed_ms")}
            | {"runs_out_ms": _estimate(sample, sample["observed_ms"])}
            for sample in samples if 0 <= now - sample["observed_ms"] <= STALE_MS and sample["resets_ms"] > now
        ]
        resumes = max((window["resets_ms"] for window in windows if window["used_percent"] == 100), default=None)
        forecasts = [window["runs_out_ms"] for window in windows if window["runs_out_ms"] is not None]
        runs_out = min(forecasts, default=None) if resumes is None else None
        status = ("reached" if resumes is not None else "unavailable" if not windows else "observing" if runs_out is None
                  else "warning" if runs_out - now <= DAY_MS else "forecast")
        accounts.append({"seats": sorted(seats), "observed_ms": observed, "windows": windows,
                         "status": status, "runs_out_ms": runs_out, "resumes_ms": resumes})
    return accounts
