from __future__ import annotations

import shlex
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


REPO = Path(__file__).resolve().parents[1]
CHROME = "153.0.1000.25"
CODEX = "0.158.0-alpha.1.2"


def executable(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/bash\n" + body + "\n", encoding="utf-8")
    path.chmod(0o755)
    return path


def version(path, words):
    return executable(path, "printf '%s\\n' " + shlex.quote(words))


class MacInstallCheck(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="mac install ")
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        self.checkout = root / "checkout"
        self.check = self.checkout / "tools" / "check_mac_install.sh"
        self.check.parent.mkdir(parents=True)
        shutil.copy2(REPO / "tools" / self.check.name, self.check)
        workflow = self.checkout / ".github" / "workflows" / "checks.yml"
        workflow.parent.mkdir(parents=True)
        workflow.write_text(f"env:\n  CHROME_VERSION: {CHROME}\n", encoding="utf-8")
        self.broker = self.checkout / "aim_next" / "codex_broker.py"
        self.broker.parent.mkdir()
        self.broker.write_text(f"VERSION = {CODEX!r}\n", encoding="utf-8")
        self.path = root / "fixture bin"
        self.path.mkdir()
        self.developer = root / "Xcode test.app" / "Contents" / "Developer"
        contents = root / "Google Chrome for Testing.app" / "Contents"
        self.chrome = contents / "MacOS" / "Google Chrome for Testing"
        self.plist = contents / "Info.plist"
        self.codex = self.path / "codex"
        self.env = {"PATH": str(self.path), "AIM_CHROME_FOR_TESTING": str(self.chrome)}

    def toolchain(self, python="3.9.6", node="22.17.1", chrome=CHROME, gh="2.75.1", codex=CODEX):
        version(self.path / "xcode-select", str(self.developer))
        version(self.developer / "usr" / "bin" / "python3", f"Python {python}")
        version(self.path / "node", f"v{node}")
        version(self.path / "gh", f"gh version {gh} (2025-07-14)")
        version(self.codex, f"codex-cli {codex}")
        # A launched browser would leave a marker. The checker must read Info.plist.
        executable(self.chrome, 'printf "launched\\n" > "$0.launched"\nexit 2')
        self.plist.write_text(f"com.google.chrome.for.testing\n{chrome}\n", encoding="utf-8")
        executable(self.path / "plutil", """
[[ $1 == -extract && $3 == raw && $4 == -o && $5 == - && -f $6 ]] || exit 2
{
    IFS= read -r bundle_id
    IFS= read -r bundle_version
} < "$6"
case $2 in
    CFBundleIdentifier) printf '%s\\n' "$bundle_id" ;;
    CFBundleShortVersionString) printf '%s\\n' "$bundle_version" ;;
    *) exit 2 ;;
esac
""")

    def run_check(self, *args):
        return subprocess.run(
            ["/bin/bash", str(self.check), *map(str, args)], cwd=self.checkout.parent,
            env=self.env, capture_output=True, text=True, timeout=10,
        )

    def statuses(self, result):
        names = ("Xcode Python", "Node", "Chrome for Testing", "gh", "Codex")
        lines = result.stdout.splitlines()
        self.assertEqual(len(lines), len(names), result)
        for line, name in zip(lines, names):
            self.assertEqual(line[:20].rstrip(), name, result)
        return [line[21:35].rstrip() for line in lines]

    def test_all_five_pass_without_launching_chrome(self):
        self.toolchain()
        result = self.run_check()
        self.assertEqual(result.returncode, 0, result)
        self.assertEqual(self.statuses(result), ["present"] * 5)
        self.assertIn(str(self.developer / "usr" / "bin" / "python3"), result.stdout)
        self.assertFalse(Path(str(self.chrome) + ".launched").exists())

    def test_reports_all_missing_independently_of_python_and_node(self):
        result = self.run_check("--codex-executable", self.codex)
        self.assertEqual(result.returncode, 1, result)
        self.assertEqual(self.statuses(result), ["missing"] * 5)

    def test_reports_each_wrong_version(self):
        self.toolchain(python="3.10.1", node="20.2.0", chrome="153.0.1000.24", gh="1.8.0", codex="0.158.0")
        result = self.run_check()
        self.assertEqual(result.returncode, 1, result)
        self.assertEqual(self.statuses(result), ["wrong version"] * 5)
        self.assertIn(f"expected {CHROME}", result.stdout)
        self.assertIn(f"expected {CODEX}", result.stdout)

    def test_explicit_paths_override_the_environment_and_path(self):
        self.toolchain(node="26.0.0")
        self.env["AIM_CHROME_FOR_TESTING"] = str(self.chrome.parent / "wrong")
        pinned = version(self.path / "pinned codex", f"codex-cli {CODEX}")
        version(self.codex, "codex-cli 0.1.0")
        result = self.run_check("--chrome", self.chrome, "--codex-executable", pinned)
        self.assertEqual(result.returncode, 0, result)
        self.assertEqual(self.statuses(result), ["present"] * 5)

    def test_missing_selected_python_does_not_try_path_python(self):
        self.toolchain()
        (self.developer / "usr" / "bin" / "python3").unlink()
        version(self.path / "python3", "Python 3.9.6")
        result = self.run_check()
        self.assertEqual(result.returncode, 1, result)
        self.assertEqual(self.statuses(result), ["missing"] + ["present"] * 4)

    def test_broken_codex_wrapper_reports_the_path(self):
        self.toolchain()
        executable(self.codex, "exit 127")
        result = self.run_check()
        self.assertEqual(result.returncode, 1, result)
        self.assertEqual(self.statuses(result), ["present"] * 4 + ["missing"])
        self.assertIn(f"could not run {self.codex}", result.stdout)

    def test_wrong_bundle_id_cannot_pass_with_the_pinned_version(self):
        self.toolchain()
        self.plist.write_text(f"com.google.Chrome\n{CHROME}\n", encoding="utf-8")
        result = self.run_check()
        self.assertEqual(result.returncode, 1, result)
        self.assertEqual(self.statuses(result), ["present", "present", "wrong version", "present", "present"])
        self.assertFalse(Path(str(self.chrome) + ".launched").exists())

    def test_invalid_args_and_unreadable_pin_exit_two(self):
        result = self.run_check("--chrome", "relative/path")
        self.assertEqual(result.returncode, 2, result)
        self.assertIn("absolute executable path", result.stderr)
        self.broker.write_text("VERSION = get_version()\n", encoding="utf-8")
        result = self.run_check()
        self.assertEqual(result.returncode, 2, result)
        self.assertIn("Could not read the Chrome or Codex pin", result.stderr)


if __name__ == "__main__":
    unittest.main()
