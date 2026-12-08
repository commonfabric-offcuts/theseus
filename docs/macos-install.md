# Prepare a Mac for Theseus

Use a checkout of the Theseus release you’re preparing. Its version pins
apply to this machine.

| Tool | Install and select |
| --- | --- |
| Xcode Python | Select Xcode or its Command Line Tools in Xcode Settings or with `xcode-select`. The selected developer directory needs CPython 3.9 at `usr/bin/python3`. [Apple’s Command Line Tools instructions](https://developer.apple.com/documentation/xcode/installing-the-command-line-tools/) |
| Node.js | Put Node 22 or later on `PATH`. Hosted Checks uses major 26. [Node.js downloads](https://nodejs.org/en/download/) |
| Chrome for Testing | Install the exact `CHROME_VERSION` from [Checks](../.github/workflows/checks.yml). Use the Apple silicon cache layout below or point the checker at your executable. [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) |
| GitHub CLI | Put `gh` version 2 or later on `PATH`. The check reads its installed version. [GitHub CLI installation](https://cli.github.com/) |
| Codex | Use the reviewed binary listed in [Codex broker](codex-broker.md#reviewed-version). Point the checker at the same executable you’ll configure for hosting. The pin comes from `VERSION` in [the broker](../aim_next/codex_broker.py). [Official OpenAI CLI documentation](https://learn.chatgpt.com/docs/cli) |

From the repository root, install the versioned Chrome for Testing bundle on
Apple silicon using the recipe from hosted Checks.

```sh
chrome_version=$(awk '$1 == "CHROME_VERSION:" { print $2 }' .github/workflows/checks.yml)
npx --yes @puppeteer/browsers install "chrome@$chrome_version" \
  --path "$HOME/Library/Caches/aim-chrome-for-testing"
```

Run the checker with the reviewed Codex executable.

```sh
tools/check_mac_install.sh --codex-executable /absolute/path/to/reviewed/codex
```

Use `--chrome /absolute/path/to/Google Chrome for Testing` with the path
quoted, or set `AIM_CHROME_FOR_TESTING`. The checker uses that selection before
looking for a single bundle in the cache. With several bundles, select the one
for this release. Without a Codex override, the checker uses `codex` from
`PATH`. Compare the path it reports with the path in your hosting configuration.

For the hosted runtime, run `--version` on the bundled executable named in
the broker’s reviewed-version record. If the installed app has a different
version, use the provisioned copy of the reviewed binary. Set
`codex_executable` in the [hosting configuration](codex-hosting.md) to that
absolute path and pass the same path to this checker.

Each tool reports `present`, `missing`, or `wrong version`. Exit 0 means all five
checks passed. Exit 1 means at least one tool needs attention. Exit 2 means the
arguments or the checkout’s version pins could not be read. The command checks
local executables and Chrome’s bundle metadata. It needs no GitHub or Codex
sign-in and does not install software.
