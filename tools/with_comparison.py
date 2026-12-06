from __future__ import annotations

"""Run the complete local comparison with owned temp space and a disk-reading lease."""

from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from aim_next import host_work  # noqa: E402


def main(command):
    with host_work.comparison() as comparison, host_work.test_environment() as (env, descriptors):
        env["THESEUS_COMPARISON_WRAPPED"] = "1"
        child = subprocess.run(command, env=env, pass_fds=(comparison, *descriptors))
        return child.returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
