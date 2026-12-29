import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { Editor, noWriting } from '../web/editor.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';
import { CardDesignPicker } from '../web/card-design-picker.mjs';
import { WritingInput } from '../web/writing-input.mjs';
import { openingCheck } from '../web/upload-state.mjs';
import { paintChoice } from '../web/whisper-choice.mjs';

// Count setter calls, including writes of the same value. Observing just
// the final markup misses an enable followed by a disable in one paint.
function page(t) {
  const doc = miniDocument(), writes = [];
  const old = globalThis.document, observer = globalThis.ResizeObserver;
  globalThis.document = doc;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  t.after(() => { globalThis.document = old; globalThis.ResizeObserver = observer; });
  doc.defaultView = { matchMedia: () => ({ matches: false, addEventListener() {} }) };
  doc.getElementById = doc.byId;
  const create = doc.createElement;
  doc.createElement = tag => {
    const node = create(tag);
    const record = key => writes.push((node.id || tag) + '.' + key);
    const watch = object => new Proxy(object, {
      set(target, key, value) { record(key); target[key] = value; return true; },
      deleteProperty(target, key) { record(key); return delete target[key]; },
    });
    node.dataset = watch(node.dataset);
    node.style = watch({});
    node.hasAttribute = key => node.getAttribute(key) !== null;
    for (const key of ['hidden', 'disabled', 'inert', 'readOnly', 'ariaLabel', 'tabIndex', 'value', 'title', 'className']) {
      let value = node[key];
      Object.defineProperty(node, key, { get: () => value, set(next) { record(key); value = next; } });
    }
    const text = value => typeof value === 'string' ? doc.createTextNode(value) : value;
    Object.defineProperties(node, {
      ownerDocument: { value: doc }, parentElement: { get: () => node.parent },
      childNodes: { get: () => node.children }, firstChild: { get: () => node.children[0] },
      lastChild: { get: () => node.children.at(-1) },
      firstElementChild: { get: () => node.children.find(child => child.nodeType !== 3) },
      textContent: { get: () => node.children.map(child => child.textContent).join(''),
        set(value) { record('textContent'); node.replaceChildren(...(value ? [String(value)] : [])); } },
    });
    node.replaceWith = next => { node.parent.insertBefore(next, node); node.remove(); };
    for (const key of ['append', 'remove', 'setAttribute', 'removeAttribute', 'toggleAttribute', 'replaceChildren', 'insertBefore']) {
      const original = node[key].bind(node);
      node[key] = (...args) => { record(key); return original(...(key === 'append' ? args.map(text) : args)); };
    }
    return node;
  };
  const quiet = paint => {
    writes.length = 0;
    paint();
    assert.deepEqual(writes, []);
  };
  return { doc, writes, quiet };
}

function fixture(t) {
  const { doc, writes, quiet } = page(t);
  const $ = name => doc.byId('inline-' + name);
  const field = $('writing-body'), root = $('composer'), status = $('save-state');
  field.after = element => root.append(element);
  const word = doc.createElement('span');
  word.id = 'send-label';
  word.className = 'send-word';
  $('send').append(word);
  $('post-destination').append(doc.createElement('span'));
  $('save-host').append(status);
  $('center-dossier-reply').hidden = true;
  const flags = { active: true, writable: true, message: 'Saved', sign: 'saved', time: 123456, person: 'human' };
  status.closest = selector => selector === '#new-message-sheet' ? root : flags.docked ? root : null;
  const editor = new Editor({ instanceId: 'local', topicId: 'one', actor: 'writer', kind: 'reply',
    sourceRef: { kind: 'topic', id: 'one' } }, { ...noWriting(), id: 'd', generation: 'g', revision: 1, body: 'Draft' });
  const presentation = { editors: { reply: editor }, topic: { id: 'one', title: 'First' } };
  const callbacks = {
    admits: () => flags.active, writable: () => flags.writable,
    sign: () => flags.sign, status: () => flags.message, savedAt: () => flags.time,
    reviewState: () => flags.review, needsReview: () => false, renderPending() {},
    notebook: { mayWrite: true }, headerNote: $('header-note'), uploads: () => ({ current: () => [] }),
    people: () => ({ kindOf: () => flags.person, everyone: ['jo'], members: () => [] }),
    actorLabel: id => id.toUpperCase(),
  };
  const designPicker = new CardDesignPicker({ toggle: $('design'), panel: $('design-panel'),
    mobile: $('mobile'), preview: $('preview') });
  const c = Object.assign(Object.create(InlineComposer.prototype), {
    $, field, root, callbacks, designPicker, presentation, kind: 'message', mode: 'message',
    notebookJobs: new WeakMap(), noteTarget: '', notePages: [], kinds: ['message', 'note-card', 'search', 'dossier-reply'],
    wikiSubjectChip: $('subject'), bar: { writes() {}, expand() {} }, useLayout() {}, paintRecipients() {},
    drawEditor() { field.value = editor.draft.body; },
    input: new WritingInput({ field, editor: () => editor, members: () => [] }),
  });
  for (const kind of c.kinds) $('kind-' + kind).textContent = kind;
  const repeat = () => {
    quiet(() => c.paintStatus());
    c.paintKind();
    quiet(() => c.paintKind());
    c.paintChoice();
    quiet(() => c.paintChoice());
    c.paintStatus();
    quiet(() => c.paintStatus());
  };
  return { c, $, doc, field, root, word, status, flags, editor, presentation, callbacks, repeat, quiet, writes };
}

test('1880 show paints choice and kind once, steady activity leaves the composer and save time alone', t => {
  const { c, $, presentation, status, flags, writes, repeat } = fixture(t);
  const calls = { paintChoice: 0, paintKind: 0 };
  for (const name of Object.keys(calls)) {
    const method = c[name].bind(c);
    c[name] = (...args) => { calls[name]++; return method(...args); };
  }
  c.show(presentation);
  assert.deepEqual(calls, { paintChoice: 1, paintKind: 1 });
  assert.ok(writes.includes('inline-composer.inert') && writes.includes('inline-note-page.replaceChildren'));
  const time = $('save-host').querySelector('time'), audience = $('who-sentence').querySelector('strong');
  assert.equal(time.dataset.ms, String(flags.time));
  assert.equal(status.textContent, 'Saved');
  assert.ok(audience);
  repeat();
  assert.equal($('save-host').querySelector('time'), time);
  assert.equal($('who-sentence').querySelector('strong'), audience);
  flags.time++;
  c.paintStatus();
  assert.notEqual($('save-host').querySelector('time'), time);
  repeat();
  c.presentation = null;
  c.paintStatus();
  assert.equal(calls.paintChoice, calls.paintKind);
  c.paintStatus({ clearChoiceWithoutEditor: true });
  assert.equal($('design').hidden, true);
  assert.equal(calls.paintChoice, calls.paintKind + 1);
  c.paintAgentDayTo([]);
  assert.equal($('writing-to').textContent, 'To ');
  writes.length = 0;
  c.paintAgentDayTo([]);
  assert.deepEqual(writes, []);
});

test('1880 show, input and activity keep their own settled send words without intermediate writes', t => {
  const { c, $, word, editor, presentation, quiet, writes } = fixture(t);
  const target = { outcome: 'Harbor', topic: 'Pier' }, send = $('send');
  const step = (paint, label, name = null) => {
    const changesWord = word.textContent !== label, changesName = send.getAttribute('aria-label') !== name;
    writes.length = 0;
    paint();
    assert.equal(word.textContent, label);
    assert.equal(send.getAttribute('aria-label'), name);
    assert.equal(send.getAttribute('aria-label') ?? word.textContent, name ?? label);
    assert.equal(writes.filter(key => key === 'send-label.textContent').length, Number(changesWord));
    assert.equal(writes.filter(key => key === 'inline-send.setAttribute').length, Number(changesName));
  };
  const typed = () => c.paintStatus({ clearChoiceWithoutEditor: true });
  const activity = () => c.paintStatus();
  const choose = () => c.paintChoice();
  editor.edit({ addressees: ['jo'], intent: 'ask' });
  for (const [route, pending, busy, label] of [
    [null, null, null, 'Ask'],
    [target, null, null, 'Ask'],
    [target, { target }, null, 'Retry send'],
    [target, { target }, 'sending', 'Ask'],
    [target, { target }, 'checking', 'Ask'],
    [target, { target }, 'posting', 'Ask'],
  ]) {
    c.conversation = { pending, sending: busy === 'sending', checking: busy === 'checking' };
    c.postingSelected = busy === 'posting' ? editor : null;
    c.defaultDestination = route;
    step(() => c.show(presentation), label);
    quiet(typed);
    step(() => c.show(presentation), label);
    if (pending && !busy) {
      editor.peopleSignedOut = true;
      step(activity, 'Sign in to send');
      assert.equal(send.disabled, true);
      editor.peopleSignedOut = false;
      step(activity, 'Retry send');
    }
    if (!pending) editor.edit({ body: editor.draft.body + '!' });
    step(typed, label);
    step(activity, label);
    quiet(activity);
    step(choose, label);
    quiet(choose);
  }
  c.conversation = null;
  c.defaultDestination = null;
  c.postingSelected = null;
  editor.edit({ addressees: ['jo'], intent: 'tell' });
  step(choose, 'Tell');
  editor.edit({ addressees: [], intent: null });
  step(activity, 'Send');
  presentation.topic.workspace_id = 'w-people';
  editor.peopleSignedOut = true;
  step(activity, 'Sign in to send');
  assert.equal(send.disabled, true);
  editor.peopleSignedOut = false;
  step(activity, 'Send');
  step(() => c.dockDirect($('dm-host'), 'Jo'), 'Send', 'Send message');
  editor.peopleSignedOut = true;
  step(activity, 'Sign in to send', 'Sign in to send');
  assert.equal(send.disabled, true);
  quiet(typed);
  step(typed, 'Sign in to send', 'Sign in to send');
  step(choose, 'Sign in to send', 'Sign in to send');
  quiet(activity);
  editor.peopleSignedOut = false;
  step(activity, 'Send', 'Send message');
});

test('1880 mode changes preserve the selected page, tab semantics and a missing destination', async t => {
  const { c, $, word, field, root, callbacks, editor, repeat, quiet } = fixture(t);
  const select = $('note-page'), panel = $('mode-panel'), note = $('kind-note-card');
  c.mode = c.kind = 'note-card';
  c.notePages = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }];
  c.noteTarget = 'a';
  let paints = 0;
  const paint = c.paintKind.bind(c);
  c.paintKind = (...args) => { paints++; paint(...args); };
  c.paintStatus();
  assert.equal(paints, 1);
  assert.deepEqual([root.dataset.kind, panel.getAttribute('role'), panel.getAttribute('aria-labelledby'),
    note.getAttribute('aria-selected'), note.tabIndex, $('kind-message').tabIndex, field.getAttribute('aria-label'),
    select.hidden, select.value, word.textContent], ['note-card', 'tabpanel', note.id, 'true', 0, -1, 'Note', false, 'a', 'Add card']);
  const beta = select.children[2];
  c.notePages = c.notePages.map(page => ({ ...page }));
  repeat();
  c.noteTarget = 'b';
  c.paintStatus();
  assert.equal(select.value, 'b');
  assert.equal(select.children[2], beta);
  select.value = '';
  c.paintKind();
  assert.equal(select.value, 'b');
  c.notePages[1].name = 'Renamed';
  c.paintKind();
  assert.equal(select.children[2].textContent, 'Renamed');
  c.notePages.reverse();
  c.paintKind();
  assert.equal(select.children[1].value, 'b');
  c.notePages.shift();
  c.paintStatus();
  assert.deepEqual([select.value, select.children.at(-1).textContent], ['b', 'Unavailable page']);
  repeat();
  const targets = [];
  callbacks.notebook.append = async id => { targets.push(id); throw Error('Page unavailable'); };
  await c.startPage();
  assert.deepEqual(targets, ['b']);
  assert.equal(editor.draft.body, 'Draft');
  assert.equal($('notice').textContent, 'Page unavailable');
  repeat();
  c.noteTarget = '';
  c.notebookJobs.set(editor, [{ busy: true }]);
  c.paintStatus();
  assert.deepEqual([select.disabled, note.disabled, field.readOnly, $('send').disabled, word.textContent],
    [true, true, true, true, 'Start page']);
  repeat();
  c.notebookJobs.delete(editor);
  c.search = { setActive(active) { this.active = active; } };
  c.mode = 'search';
  c.paintStatus();
  assert.deepEqual([root.hasAttribute('data-searching'), c.search.active, select.hidden, panel.getAttribute('aria-labelledby'),
    $('kind-search').tabIndex, $('mode-status').textContent], [true, true, true, note.id, 0, 'search mode']);
  repeat();
  c.kind = c.mode = 'message';
  c.paintStatus();
  assert.equal(root.hasAttribute('data-searching'), false);
  c.search = null;
  callbacks.notebook.mayWrite = false;
  c.paintStatus();
  assert.deepEqual([panel.getAttribute('role'), panel.getAttribute('aria-labelledby'), note.hidden, note.disabled,
    $('mode-status').hidden, $('header-note').hidden, $('who-chip').hidden], [null, null, true, true, true, true, false]);
  quiet(() => c.paintStatus());
});

test('1880 private recipient waiting, signed-out and routed send each own the final button state', t => {
  const { c, $, word, editor, field, flags, repeat } = fixture(t);
  const send = $('send'), row = $('intent-row');
  const chip = name => row.querySelector('[data-intent="' + name + '"]');
  editor.edit({ addressees: ['jo'], intent: 'ask' });
  c.paintStatus();
  assert.equal(word.textContent, 'Ask');
  assert.equal(chip('ask').getAttribute('aria-pressed'), 'true');
  repeat();
  editor.edit({ intent: 'tell', whisper: false });
  c.paintStatus();
  assert.equal(word.textContent, 'Tell');
  assert.equal(chip('tell').getAttribute('aria-pressed'), 'true');
  repeat();
  editor.edit({ intent: null, whisper: true });
  flags.person = null;
  c.paintStatus();
  assert.deepEqual([word.textContent, field.classList.contains('whispering'), send.disabled,
    chip('whisper').disabled, $('recipient-everyone').hidden], ['Whisper', true, true, true, true]);
  assert.match(chip('whisper').getAttribute('aria-label'), /Checking the recipient/);
  repeat();
  flags.person = 'human';
  c.paintStatus();
  assert.deepEqual([send.disabled, chip('whisper').disabled, chip('whisper').getAttribute('aria-label')], [false, false, null]);
  repeat();
  editor.peopleSignedOut = true;
  c.paintStatus();
  assert.deepEqual([send.disabled, word.textContent], [true, 'Sign in to send']);
  repeat();
  editor.peopleSignedOut = false;
  flags.person = null;
  c.conversation = { pending: { target: { outcome: 'Harbor', topic: 'Pier' } } };
  c.paintStatus();
  assert.deepEqual([word.textContent, send.disabled, $('post-destination').getAttribute('aria-label')],
    ['Retry send', false, 'Clear destination Harbor › Pier']);
  repeat();
  c.conversation.sending = true;
  c.paintStatus();
  assert.deepEqual([word.textContent, send.disabled, field.readOnly], ['Whisper', true, true]);
  repeat();
});

test('1880 saves, opening checks, warnings and receipts update their own live text without replacing a focused link', t => {
  const { c, $, status, editor, presentation, flags, repeat, doc } = fixture(t);
  flags.sign = 'saving';
  flags.message = 'Saving — waiting for confirmation';
  c.paintStatus();
  assert.equal(status.ariaLabel, flags.message);
  assert.equal(status.lastChild.textContent, ' — waiting for confirmation');
  repeat();
  flags.sign = 'saved';
  c.paintStatus();
  assert.equal(status.firstElementChild, undefined);
  assert.equal(status.textContent, flags.message);
  editor.restoredVersion = editor.localVersion;
  editor.submissions.push({ restoredVersion: editor.localVersion, receipt: { error: { code: 'SEND_NOT_RECEIVED' } } });
  c.paintStatus();
  assert.equal(status.dataset.retrySend, 'yes');
  repeat();
  flags.docked = true;
  editor.openingRecovery = 'checking';
  c.paintStatus();
  assert.equal(status.firstChild.textContent, openingCheck);
  assert.equal(status.lastChild.getAttribute('aria-hidden'), 'true');
  assert.equal(status.lastChild.textContent, 'Checking…');
  assert.equal($('review-versions').disabled, true);
  repeat();
  editor.openingRecovery = 'retry';
  c.paintStatus();
  assert.deepEqual([status.dataset.openingCheck, $('retry').hidden, $('retry').textContent, $('send').disabled],
    [undefined, false, 'Retry recovery', true]);
  assert.match(status.textContent, /Retry before sending/);
  repeat();
  editor.openingRecovery = null;
  presentation.availabilityUnconfirmed = true;
  c.paintStatus();
  assert.equal(status.dataset.retrySend, '');
  assert.equal($('retry').textContent, 'Retry access');
  assert.match(status.textContent, /Topic access unconfirmed/);
  assert.equal($('save-host').querySelector('time'), null);
  repeat();
  presentation.availabilityUnconfirmed = false;
  flags.review = { warning: 'Review this copy', text: 'Review', hidden: false };
  editor.edit({ body: '' });
  c.paintStatus();
  assert.deepEqual([status.dataset.save, status.textContent, $('review-versions').hidden], ['attention', 'Review this copy', false]);
  const receipt = { target: { outcome: 'Harbor', topic: 'Pier' }, href: '/?topic=pier' };
  c.showRoutedReceipt(receipt);
  t.after(() => c.clearRoutedReceipt());
  c.paintStatus();
  const link = receipt.link;
  link.focus();
  assert.deepEqual([status.dataset.save, $('recovery-warning').hidden, $('recovery-warning').textContent],
    ['sent', false, 'Review this copy']);
  repeat();
  assert.equal(status.querySelector('a'), link);
  assert.equal(doc.activeElement, link);
  c.clearRoutedReceipt();
  flags.review = null;
  c.paintStatus();
  assert.equal(status.querySelector('a'), null);
  assert.equal($('recovery-warning').hidden, true);
  repeat();
});

test('1880 a read-only paint closes mentions once and updates design, wiki subject and image controls', t => {
  const { c, $, root, field, editor, flags, repeat, doc } = fixture(t);
  editor.edit({ wiki_subject: { wiki_id: 'wiki' } });
  c.wikiSubjectTarget = { id: 'wiki', name: 'Harbor' };
  c.paintStatus();
  assert.equal($('subject').getAttribute('aria-label'), 'Remove subject: Harbor');
  assert.equal($('design').getAttribute('aria-label'), 'Design this message');
  editor.edit({ body: '@missing Draft' });
  c.paintStatus();
  assert.equal(c.input.mentionStatus.hidden, false);
  repeat();
  editor.edit({ body: 'Draft' });
  c.paintStatus();
  assert.equal(c.input.mentionStatus.hidden, true);
  const picker = c.designPicker;
  // Native layout and art are exercised separately. Keep real controls and selection.
  picker.paint = (host, design, key) => Object.assign(host, { design, key });
  picker.flip();
  assert.equal(picker.panel.hidden, false);
  repeat();
  const list = c.input.mentions.list = doc.createElement('div');
  list.id = 'options';
  list.append(doc.createElement('span'));
  field.setAttribute('aria-controls', list.id);
  flags.writable = false;
  c.pasteReady = true;
  c.paintStatus();
  assert.deepEqual([field.readOnly, root.inert, $('recipient-input').disabled, $('subject').disabled, $('design').disabled,
    picker.crop.disabled, $('add-image').textContent, list.hidden, list.children.length, field.getAttribute('aria-controls')],
    [true, false, true, true, true, true, 'Paste image', true, 0, null]);
  repeat();
  flags.active = false;
  c.paintStatus();
  assert.deepEqual([root.inert, $('send').disabled, $('add-image').disabled, $('choose-image').disabled], [true, true, true, true]);
  repeat();
  flags.active = flags.writable = true;
  editor.imageReservation = { id: 'picker' };
  c.paintStatus();
  assert.deepEqual([root.inert, field.readOnly, $('choose-image').hidden, $('cancel-image').hidden, $('send').disabled],
    [false, false, true, false, true]);
  repeat();
});

test('1880 a hosted reply opens once and its own paint leaves the outer reply tab selected', t => {
  const { c, $, root, field, callbacks, repeat } = fixture(t);
  let opens = 0;
  c.dossierReply = { show: () => { opens++; } };
  c.mode = 'dossier-reply';
  c.paintStatus();
  repeat();
  assert.equal(opens, 1);
  assert.equal($('center-dossier-reply').hidden, false);
  assert.equal($('kind-dossier-reply').getAttribute('aria-selected'), 'true');
  c.cardReply = true;
  c.mode = 'message';
  callbacks.replyLabel = 'Reply to Jo';
  c.paintStatus();
  assert.equal(root.dataset.kind, 'dossier-reply');
  assert.equal(field.getAttribute('aria-label'), 'Reply to Jo');
  repeat();
});

test('1880 shared choice keeps a wake line stable and uses the latest handler and recipient information', t => {
  const { doc, quiet } = page(t);
  const row = doc.byId('row'), chip = doc.byId('chip'), to = doc.byId('to'), send = doc.byId('send');
  const word = doc.createElement('span');
  word.className = 'send-word';
  send.append(word);
  const args = { send, chip, to, names: ['jo'], kindOf: () => 'agent', everyone: [], nameOf: id => id,
    draft: { intent: 'ask' }, wake: { agents: ['rae'] }, onChoose: () => assert.fail('stale action') };
  paintChoice(row, args);
  const tell = row.querySelector('[data-intent="tell"]');
  tell.focus();
  let chosen;
  quiet(() => paintChoice(row, { ...args, onChoose: value => { chosen = value; } }));
  assert.equal(doc.activeElement, tell);
  tell.onclick();
  assert.equal(chosen, 'tell');
  assert.deepEqual([chip.dataset.dossierWake, to.dataset.dossierWake, word.textContent], ['', '', 'Ask']);
  args.wake = null;
  args.names = [];
  paintChoice(row, args);
  assert.deepEqual([chip.dataset.dossierWake, to.dataset.dossierWake, word.textContent], [undefined, undefined, 'Send']);
  assert.equal(row.querySelector('[data-intent="ask"]').disabled, true);
  quiet(() => paintChoice(row, args));
});
