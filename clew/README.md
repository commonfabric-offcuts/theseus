# Clew entry on the isolated branch

Open `/clew/?topic=trail` on the disposable fixture. Piece 4 is deliberately empty.
The server loads `clew/public/` into its own immutable snapshot beside `web/`.
Only the two document addresses `/clew` and `/clew/` select that page. Its
scripts and styles use `/b/<Clew stamp>/`. The default entry and `/api/build`
keep the original page’s stamp. Both listeners use the same session checks and
cache rules as the default entry.

## Build

Use the pinned Rollup installation from the repository root.

```sh
npm ci --prefix tools/web-bundle --ignore-scripts --no-audit --no-fund
node clew/bundle.mjs
node clew/bundle.mjs --check
```

Edit `clew/src/` for JavaScript and commit the generated entry files in
`clew/public/` with the change. Import shared source modules directly from
`../../web/` at build time. Put new files, styles and any adaptations under
`clew/`. Adding modules to `web/` can invalidate the original startup archive.

## Check in a disposable checkout

Use the normal machine admission tool for checks. From the checkout root, run

```sh
(cd tests && PYTHONPATH=.. /usr/bin/python3 -B -m unittest test_web_build test_people_http_352 test_clew_2178)
node clew/check-entry.mjs "$FIXTURE" "$SCRATCH" --shapes "$SHAPES" --sample-only
```

Set `FIXTURE` to the absolute path of the isolated launcher
`tools/clew_fixture.py` from the fixture checkout (2177). `SCRATCH` is an existing
private directory on the external disk. `SHAPES` holds the three synthetic JSON
samples. Omitting both final options uses placeholder topics. Set `AIM_CHROME`
to Chrome for Testing and `AIM_PLAYWRIGHT_CORE` to the Playwright Core directory
matching the installed WebKit.

The browser check opens each page in a fresh context on the same new loopback
instance. It requires the original startup module on the default page and
rejects it on Clew. Each JSON line reports external script and CSS request
counts, decoded body bytes and encoded body bytes from Content-Length.
Headers, inline scripts, HTML and API responses are excluded. These are
cold asset measurements. Opening latency needs the separate paired driver.

The phone interaction uses a stub credential and synthetic responses. The HTTP
tests exercise the real people listener with disposable sessions, including
invalid and duplicate cookies, passive probes and alternating people.
