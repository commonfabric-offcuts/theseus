# The passkey helper on the Mac

The helper runs in its own Homebrew CPython 3.13 environment on macOS arm64.
Put that environment beside the database identified by the server profile.
Set `INSTANCE_DB_DIR` to that directory from the instance configuration.

```sh
python3.13 -m venv "$INSTANCE_DB_DIR/passkey-helper"
"$INSTANCE_DB_DIR/passkey-helper/bin/python" -m pip --isolated install \
  --index-url https://pypi.org/simple --only-binary=:all: --require-hashes \
  -r helpers/passkey-requirements-macos-arm64.txt
printf '%s\n' '{"operation":"check"}' | \
  "$INSTANCE_DB_DIR/passkey-helper/bin/python" -I -B helpers/passkey_verify.py
```

The install downloads only the wheels in the lock. The probe reports the
installed `webauthn` version. Check it against the candidate lock before the
first deployment, and use the deploy preflight and Health on subsequent
releases. Deploy checks that the candidate contains the helper and compares its
lock against the installed environment before stopping the live processes.
Health starts the installed helper and shares the result across reads for up to
15 seconds.

When the lock changes, create a fresh environment separately using the same
commands and the candidate lock. Probe it then replace the configured
environment while the people listener is stopped. A verified wheel directory
can supply an offline install with `--no-index --find-links` and the same
`--require-hashes` flag. The core server continues to run on its own Python.

Requests use one bounded JSON message on stdin and one JSON response on
stdout. The Core call has a three-second timeout and treats missing helpers,
wrong versions, unsuccessful exits and invalid responses as refusals. Operator
probes report a short status and version without including request contents.
