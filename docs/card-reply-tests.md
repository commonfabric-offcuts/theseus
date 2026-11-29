# Item 721 — approved behavior and test ownership

The checks use the shared addressing row, including its current destinations and answer modes.

`reader_compose_native.mjs` includes `item_721_compose.mjs` in native-compose,
filtered by “item 721”, in both engines. It uses native hover/tap Reply,
keyboard, writing selection, source drags, image choice and real HTTP/Core.
The fixture switches immutable public builds; it never replaces an event
handler with a test call. It archives the actual a958 original and held a7
public source with SHA-256 manifests. Every mutant asserts its source change,
uses the behavioral oracle, and restores all candidate public bytes and CSP.
`tests/acts.json` declares the new acts. Dimensions use named CSS-pixel
rounding tolerances in `ITEM721_TOLERANCE`.

The existing Reader/ComposeBar, EditorRegistry, sessions and uploads own
placement, writing, addressing, destination, drafts and publication. The
request-boundary contracts appended to ui_app.test.mjs exercise the real
registry/HTTP/Core, preserving its editor/session/upload identity, exact words,
source, destination, quotes and caret; an answer lost after real publication
retains newer writing and reconciles one message.

This document declares cases, not results. REPORT.md and ACCEPTANCE.json in
the assigned external evidence folder record exact executed heads, failures,
screens inspected and remaining limits. Unrun states are never marked passed.
Separate native read-only and recovery cases install and read back a scoped,
unsupported saved-copy row in real IndexedDB, then use native writing and
Review controls. Full adoption and recipient/destination permutations outside
these own cases remain explicit evidence gaps until exercised.
