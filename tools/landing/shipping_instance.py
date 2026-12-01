from __future__ import annotations

import json
import os
from pathlib import Path


def configured_instance(config, *, required=True):
    """Read the instance in a selected shipping configuration."""
    try:
        values = json.loads(Path(config).read_text())
    except (OSError, ValueError) as error:
        raise ValueError("Cannot read the shipping configuration at %s: %s" % (config, error)) from error
    if not isinstance(values, dict):
        raise ValueError("The shipping configuration at %s must be a JSON object" % config)
    if required and not values.get("instance"):
        raise ValueError("The shipping configuration at %s needs an instance" % config)
    return values.get("instance")


def select_instance(*configured):
    """Agree on one explicit instance without probing an instance directory."""
    supplied = os.environ.get("THESEUS_INSTANCE")
    choices = [value for value in configured if value is not None]
    if supplied:
        choices.append(supplied)
    if not choices:
        raise ValueError("Select a shipping instance in the configuration or set THESEUS_INSTANCE")
    if any(not isinstance(value, str) or not os.path.isabs(value) or "\0" in value for value in choices):
        raise ValueError("The shipping instance must be an absolute path")
    locations = {Path(value) for value in choices}
    if len(locations) != 1:
        raise ValueError("Conflicting shipping instances in the selected configuration or THESEUS_INSTANCE")
    return locations.pop()
