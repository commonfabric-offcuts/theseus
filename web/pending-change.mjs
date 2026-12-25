import { bindingOf } from './freshness.mjs';

export const checkPendingChange = "Not sure it went through. Checking won't do it twice.";

// app.mjs runs again for each in-place move. Its dependencies stay in this
// document. Only a validated bootstrap may select the current reader here.
// Keep old callbacks on their original maps, even after a change of reader.
let active;
const wikiRequests = new WeakMap();

export function bindPendingChanges(bootstrap) {
  const identity = JSON.stringify([bindingOf(bootstrap), bootstrap.actor_kind,
    Boolean(bootstrap.person), bootstrap.outline_session]);
  if (active?.identity !== identity || (bootstrap.person && !bootstrap.outline_session)) {
    active?.clear();
    active = {
      identity, people: new Map(), facts: new Map(), wiki: new Map(),
      clear() {
        this.people.clear();
        this.facts.clear();
        this.wiki.clear();
        if (active === this) active = null;
      },
    };
  }
  wikiRequests.set(bootstrap, active.wiki);
  return active;
}

// Standalone sheets without a bound app session share only their own bootstrap.
export function pendingWikiRequests(bootstrap) {
  if (!wikiRequests.has(bootstrap)) wikiRequests.set(bootstrap, new Map());
  return wikiRequests.get(bootstrap);
}
