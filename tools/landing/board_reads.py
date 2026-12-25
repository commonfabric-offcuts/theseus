"""Bound retries for read-only landing CLI calls. Writes use their own receipts."""
import json
import subprocess
import sys
import time


def _text(data):
    return data.decode("utf-8", "replace") if isinstance(data, bytes) else data


def report_failure(result):
    # Keep both streams in the step log, never in a successful read's data.
    print(f"Board exit {result.returncode}\nstdout: {_text(result.stdout)}\nstderr: {_text(result.stderr)}",
          file=sys.stderr, flush=True)


def _json_records(text):
    # Only LF separates records. Unicode line separators can occur in JSON strings.
    return [json.loads(line) for line in text.split("\n") if line.strip(" \t\r")]


def _topic_header(row, instance_id, topic_id):
    return (isinstance(row, dict) and row.get("instance_id") == instance_id
            and isinstance(row.get("topic"), dict) and row["topic"].get("id") == topic_id
            and not {"error", "items", "recorded", "source_ref"} & row.keys())


def _busy(result, instance_id, topic_id):
    # Exit 75 also covers other temporary and unconfirmed failures.
    if result.returncode != 75:
        return False
    diagnostic = _text(result.stderr).strip()
    if not result.stdout.strip():
        return len(diagnostic.splitlines()) == 1 and diagnostic.startswith("DATABASE_BUSY:")
    if diagnostic:
        return False
    try:
        if topic_id:
            # CLI read emits a topic header before it queries the message page.
            # A page or any unrelated output makes the refusal ambiguous.
            rows = _json_records(result.stdout)
            if len(rows) == 2:
                header, refusal = rows
                if (not _topic_header(header, instance_id, topic_id)
                        or not isinstance(refusal, dict) or refusal.get("instance_id") != instance_id):
                    return False
            elif len(rows) != 1:
                return False
            answer = rows[-1]
        else:
            answer = json.loads(result.stdout)
    except ValueError:
        return False
    if not isinstance(answer, dict) or answer.keys() - {"error", "recorded", "instance_id", "v"}:
        return False
    if answer.get("recorded", False) is not False:
        return False
    if "v" in answer and (type(answer["v"]) is not int or answer["v"] != 1):
        return False
    if "instance_id" in answer and (not instance_id or answer["instance_id"] != instance_id):
        return False
    error = answer.get("error")
    # Older binding failures omit retryable. Exit 75 is required in both forms.
    return (isinstance(error, dict) and error.get("code") == "DATABASE_BUSY"
            and error.get("retryable", True) is True and isinstance(error.get("message", ""), str))


def retry_read(read, *, instance_id=None, topic_id=None, delays=(0.25, 0.5, 1, 1.5, 2)):
    """Start no retry after eight seconds, including time spent inside the CLI."""
    deadline = time.monotonic() + 8
    for delay in (*delays, None):
        result = read()
        if not result.returncode:
            return result
        report_failure(result)
        if delay is None or not _busy(result, instance_id, topic_id) or time.monotonic() + delay >= deadline:
            return result
        time.sleep(delay)
        if time.monotonic() >= deadline:
            return result


def read_cli(cli, args, instance_id):
    if args[0] not in ("item", "releases", "read") and args[:2] != ["note", "read"]:
        raise ValueError("Only landing board reads can be retried")
    argv = cli + args
    return retry_read(lambda: subprocess.run(argv, capture_output=True, text=True),
                      instance_id=instance_id, topic_id=args[1] if args[0] == "read" else None)


def read_json(cli, args, instance_id):
    """Check each response before a caller can use or save its evidence."""
    if not isinstance(instance_id, str) or not instance_id:
        raise ValueError("The selected profile needs an instance identity")
    result = read_cli(cli, args, instance_id)
    if result.returncode:
        raise ValueError(f"{args[0]} exited {result.returncode}: {result.stdout}{result.stderr}")
    try:
        rows = _json_records(result.stdout)
        if not rows or any(not isinstance(row, dict) or row.get("error") for row in rows):
            raise ValueError(f"{args[0]} returned no usable board response")
        # The CLI can append a work-context record after the actual view(s).
        # Its identity is inside that wrapper, never a substitute for a view's.
        if len(rows) > 1 and rows[-1].keys() == {"work_context"}:
            context = rows.pop()["work_context"]
            if not isinstance(context, dict) or context.get("instance_id") != instance_id:
                raise ValueError("The work context did not confirm the selected instance")
        if any(row.get("instance_id") != instance_id for row in rows):
            raise ValueError(f"{args[0]} did not confirm the selected instance")
        if args[0] == "read" and "topic" in rows[0] and not _topic_header(rows[0], instance_id, args[1]):
            raise ValueError("The read did not confirm the requested topic")
    except ValueError:
        report_failure(result)
        raise
    return result.stdout, rows
