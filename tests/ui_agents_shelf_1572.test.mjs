import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { TopicAgentRoster, topicHasNoDossiers } from '../web/topic-agent-roster.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';
import { unfoldMotion } from '../web/fold-motion.mjs';

function device() {
  const saved = new Map();
  return { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value), saved };
}

function shelf(storage, { empty = false, reader = 'one', topicId = 'topic', instanceId = 'instance' } = {}) {
  const doc = miniDocument();
  const make = doc.createElement;
  doc.createElement = tag => {
    const el = make(tag);
    Object.defineProperty(el, 'firstElementChild', { get: () => el.children[0] });
    el.hasAttribute = key => el.getAttribute(key) !== null;
    return el;
  };
  doc.getElementById = doc.byId;
  const pencil = make('svg');
  pencil.cloneNode = () => make('svg');
  doc.byId('new-message').append(pencil);
  doc.defaultView = { localStorage: storage, matchMedia: () => ({ matches: false }) };
  const roster = new TopicAgentRoster({ doc, back: make('button'),
    topicAgents: { topicId, roster: { instanceId, reader, empty: () => empty } } });
  roster.others.append(roster.otherHeading);
  roster.hereCount = 2;
  roster.paintFirst();
  return { roster, update(value) { empty = value; roster.paintFirst(); } };
}

test('A closed or archived dossier counts even when the loaded Feed has no messages', () => {
  const empty = { messageTarget: null, messages: new Map() };
  assert.ok(topicHasNoDossiers(empty));
  for (const counts of [{ open: 0, archived: 1 }, { open: 0, open_dossiers: 1 }, { open: 1 }])
    assert.ok(!topicHasNoDossiers({ ...empty, dossierPaging: { counts } }));
  assert.ok(!topicHasNoDossiers({ ...empty, messageTarget: 'pending' }));
  assert.ok(!topicHasNoDossiers({ ...empty, messages: new Map([['id', {}]]) }));
});

test('A live first dossier preserves the pencil opener for Cancel until this visit ends', () => {
  const storage = device();
  const { roster, update } = shelf(storage, { empty: true });
  const opener = roster.button('Write to Sam');
  roster.grid.append(opener);
  roster.pencilOpener = () => opener;
  update(false);
  roster.pencilOpener = () => null;
  update(false);
  assert.equal(roster.fold.hidden || roster.fold.inert, false);
  assert.equal(shelf(storage).roster.fold.hidden, true);
  assert.equal(storage.saved.size, 0);
});

test('Only an explicit shelf choice persists, scoped to the reader, topic and instance', () => {
  const storage = device();
  const { roster, update } = shelf(storage, { empty: true });
  assert.equal(roster.fold.hidden, false);
  roster.other.focus();
  update(false);
  assert.equal(roster.toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(roster.fold.hidden, true);
  assert.equal(roster.hint.textContent, '· 2 here');
  assert.equal(storage.saved.size, 0);
  roster.toggle.onclick();
  assert.equal(shelf(storage).roster.fold.hidden, false);
  for (const key of ['reader', 'topicId', 'instanceId'])
    assert.equal(shelf(storage, { [key]: 'other' }).roster.fold.hidden, true, key);
  roster.toggle.onclick();
  update(true);
  assert.equal(roster.fold.hidden, true);
  roster.reveal();
  update(true);
  assert.equal(roster.fold.hidden, false);
  assert.equal(shelf(storage, { empty: true }).roster.fold.hidden, true);
});

test('A link during a closing glide opens the shelf before focus, including with device storage blocked', () => {
  const deny = () => { throw Error('storage blocked'); };
  const { roster } = shelf({ getItem: deny, setItem: deny }, { empty: true });
  const { fold, other, doc } = roster;
  fold.getBoundingClientRect = () => ({ height: fold.hidden ? 0 : 280 });
  let closing, cancelled = false;
  fold.animate = (frames, options) => {
    assert.equal(options, unfoldMotion);
    assert.deepEqual(frames.map(frame => frame.height), ['280px', '0px']);
    return closing = { cancel() { cancelled = true; } };
  };
  other.focus();
  roster.toggle.onclick();
  assert.equal(doc.activeElement, roster.toggle);
  assert.equal(fold.inert, true);
  roster.focus();
  assert.ok(cancelled);
  closing.onfinish();
  assert.equal(doc.activeElement, other);
  assert.equal(fold.hidden || fold.inert, false);
});

test('An addressed pencil follows a send only when it opened and accepted the offer', () => {
  const follow = () => {};
  const editor = { draft: { body: '', attachments: [], addressees: [] }, offerAddressing(ids, intent) {
    assert.deepEqual([ids, intent], [['agent'], 'ask']);
  } };
  let canOpen = true;
  const composer = Object.assign(Object.create(InlineComposer.prototype), {
    presentation: { editors: { reply: editor } }, admits: () => true, pop() { if (canOpen) { this.resourceSent = null; return true; } },
    state: () => ({}), paintRecipients() {}, paintStatus() {}, paintChoice() {},
  });
  const open = () => composer.popAgentCardAsk('agent', {}, follow);
  assert.ok(open());
  assert.equal(composer.resourceSent, follow);
  canOpen = false;
  composer.popAddressed('other', 'tell', {});
  assert.equal(composer.resourceSent, follow);
  canOpen = true;
  editor.conflict = true;
  open();
  assert.equal(composer.resourceSent, null);
  editor.conflict = false;
  composer.names = current => current.draft.addressees;
  const notices = [];
  composer.notice = words => notices.push(words);
  Object.assign(editor.draft, { body: 'Private', intent: 'tell', whisper: 'other', addressees: ['other'] });
  const original = structuredClone(editor.draft);
  open();
  assert.deepEqual(editor.draft, original);
  assert.equal(composer.resourceSent, null);
  assert.equal(notices.length, 1);
  Object.assign(editor.draft, { intent: 'ask', whisper: null, addressees: ['agent'] });
  open();
  assert.equal(composer.resourceSent, follow);
});
