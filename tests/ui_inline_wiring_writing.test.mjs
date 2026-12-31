// Composition, edits, replies and attachments.
import assert from 'node:assert/strict';
import * as writing from '../web/writing-helpers.mjs';
import { checkedView, Freshness } from '../web/freshness.mjs';
import { currentImages } from '../web/upload-state.mjs';
import { Editor } from '../web/editor.mjs';
import * as times from '../web/times.mjs';
import { Reader as RealReader } from '../web/reader.mjs';
import { MessageEdit as RealMessageEdit } from '../web/message-edit.mjs';
import { MessageEditWriting as RealMessageEditWriting } from '../web/message-edit-writing.mjs';
import { Api as RealApi, AttemptError } from '../web/api.mjs';
import {
  TODAY, defer, drain, entryIn, fixture, fixtureActorNames, focusIn, nameIn, pickerApi, pressFileTile,
  settle, showComposer, test, walk, webSource,
} from './ui_inline_wiring.mjs';

// A name typed in To and not named holds Send (compose-bar.mjs holdSend):
// sending with or without them would reach people the who chip did not say.
test('the New message composer\'s Send with a name typed in To and not named sends nothing and says so; with To cleared it sends as shown', async () => {
  const f = fixture('https://fixture/?topic=t1', { window: { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => 'none' }) } });
  const sent = [];
  f.inline.callbacks.send = editor => { sent.push(JSON.parse(JSON.stringify(editor.draft.addressees))); return Promise.resolve(); };
  f.editor.edit = patch => Object.assign(f.editor.draft, patch);
  f.get('inline-writing-body').style = {};
  f.get('inline-recipient-input').value = 'warp';
  await f.inline.send();
  assert.deepEqual([sent, f.editor.draft.addressees, f.get('inline-notice').textContent],
    [[], [], 'warp is typed in To but not named yet. Return names them; clear it to send without them.'], 'nothing is sent, no one is named, and it says why');
  assert.deepEqual([f.get('inline-who-panel').hidden, f.document.activeElement === f.get('inline-recipient-input')], [false, true], 'To is open on the name');
  f.get('inline-recipient-input').value = '';
  await f.inline.send();
  assert.deepEqual(sent, [[]], 'cleared, it goes to no one by name, as it showed');
});

// What Send said goes as soon as it is no longer true (compose-bar.mjs
// settle), however the name stops being typed and not named: Return in To, a
// tap on them among the topic's people, or To cleared.
for (const [way, act] of [
  ['Return in To names them', f => nameIn(f, 'inline-recipient-input', 'warp')],
  ['a tap on them names them', f => f.inline.addName('warp')],
  ['To is cleared', f => { f.get('inline-recipient-input').value = ''; f.get('inline-recipient-input').handlers.input({}); }],
]) test(`in the New message composer, what Send said about warp typed in To goes when ${way}`, async () => {
  const f = fixture('https://fixture/?topic=t1', { window: { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => 'none' }) } });
  f.inline.callbacks.send = () => { throw Error('sent while a name waited'); };
  f.editor.edit = patch => Object.assign(f.editor.draft, patch);
  f.get('inline-writing-body').style = {};
  f.get('inline-recipient-input').value = 'warp';
  await f.inline.send();
  const notice = () => f.get('inline-notice').hidden ? '' : f.get('inline-notice').textContent;
  assert.equal(notice(), 'warp is typed in To but not named yet. Return names them; clear it to send without them.', 'Send waits, and says why');
  act(f);
  assert.equal(notice(), '', `${way}: nothing says warp is not named`);
});

// Escape with focus outside the open who panel (on +, on Send) is heard by
// the composer itself, on the document, wherever the composer is: at the
// place in the feed, in no dialog, and in the popped New message sheet, whose own
// cancel then never comes. It puts the panel away as the panel's own Escape
// does, naming what was typed in To (docs/reader.md).
for (const on of ['inline-plus-button', 'inline-send']) test(`the New message composer hears Escape with focus on ${on}, outside the open who panel: it puts the panel away and names what was typed in To; with no panel open it leaves Escape to the page`, () => {
  const f = fixture('https://fixture/?topic=t1', { window: { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => 'none' }) } });
  f.editor.edit = patch => Object.assign(f.editor.draft, patch);
  f.get('inline-writing-body').style = {};
  // To's field sits in the who panel, as the page has it.
  f.get('inline-who-panel').append(f.get('inline-recipient-input'));
  const listening = () => f.events.filter(([kind, name]) => kind === 'document-handler' && name === 'keydown').map(([, , fn]) => fn);
  const before = listening();
  f.get('inline-who-chip').handlers.click({});
  assert.equal(f.get('inline-who-panel').hidden, false, 'the who panel is open');
  f.get('inline-recipient-input').value = 'warp';
  f.get(on).focus();
  const escape = () => {
    const event = { type: 'keydown', key: 'Escape', isComposing: false, target: f.get(on), defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
    for (const fn of listening().filter(fn => !before.includes(fn))) fn(event);
    return event.defaultPrevented;
  };
  assert.equal(escape(), true, 'the Escape was the panel\'s');
  assert.deepEqual([JSON.parse(JSON.stringify(f.editor.draft.addressees)), f.get('inline-recipient-input').value, f.get('inline-who-panel').hidden, f.document.activeElement === f.get('inline-who-chip')],
    [['warp'], '', true, true], 'warp is named, To is empty, and focus is back on the who chip');
  assert.equal(escape(), false, 'with no panel open, Escape is the page\'s (the popped sheet\'s, which puts it away)');
  assert.deepEqual(listening(), before, 'and the composer no longer listens');
});

test('a name typed in the New message composer\'s To stays with the topic it was typed in: another topic\'s message starts with To empty and never names it', () => {
  const f = fixture();
  const other = { ...structuredClone(f.editor), key: 'inline-t2', context: { ...f.editor.context, topicId: 't2', sourceRef: { kind: 'topic', id: 't2' } } };
  for (const editor of [f.editor, other]) editor.edit = patch => Object.assign(editor.draft, patch);
  const p2 = { ...f.p, topic: { ...f.topic, id: 't2', title: 'Other' }, editors: { reply: other } };
  f.get('inline-recipient-input').value = 'warp';
  f.inline.show(p2);
  assert.equal(f.get('inline-recipient-input').value, '', 'the other topic\'s To is empty');
  f.get('inline-recipient-input').handlers.keydown({ key: 'Enter', isComposing: false, repeat: false, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(JSON.parse(JSON.stringify([f.editor.draft.addressees, other.draft.addressees])), [[], []], 'Return there names no one');
  f.inline.show(f.p);
  assert.equal(f.get('inline-recipient-input').value, 'warp', 'back in the first topic, warp is typed in To as it was');
  nameIn(f, 'inline-recipient-input', 'warp');
  assert.deepEqual(JSON.parse(JSON.stringify([f.editor.draft.addressees, other.draft.addressees])), [['warp'], []], 'and Return names warp there alone');
});

test('addressing someone outside the topic offers its manager to add them, and the chip clears once they are in', async () => {
  const f = fixture();
  pickerApi(f);
  await f.initialize();
  showComposer(f);
  const address = name => { nameIn(f, 'inline-recipient-input', name); };
  const chip = name => f.get('inline-recipient-chips').children.find(node => node.dataset.name === name);
  address('ally'); address('stranger'); address('fable');
  assert.equal(chip('ally').className, 'chip', 'an outcome member can be sent to');
  assert.deepEqual([chip('fable').className, chip('fable')['aria-pressed']], ['choice-chip', 'true'], 'a participant is a name tapped once, lit when named');
  assert.equal(chip('ally').tagName, 'SPAN', 'someone outside the topic is named in the small field and shown with a ×');
  assert.equal(chip('stranger').className, 'chip unreachable');
  const offer = walk(chip('stranger')).find(node => node.textContent?.startsWith('Add to topic'));
  // The add commits; the next topic view lists the new participant.
  const participants = [{ actor_id: 'fixture-person' }, { actor_id: 'fable' }, { actor_id: 'stranger' }];
  offer.focus();
  await offer.onclick();
  const sent = JSON.parse(JSON.stringify(f.calls.filter(call => call.kind === 'participation.set').map(call => call.envelope.args)));
  assert.deepEqual(sent, [{ actor_id: 'stranger', present: true }]);
  Object.assign(f.views, { topic: { ...f.topic, version: 4, owner_id: 'fixture-person', creator_id: 'other' }, participants, messages: new Map() });
  f.paintViews('topic');
  assert.deepEqual([chip('stranger').className, chip('stranger')['aria-pressed']], ['choice-chip', 'true'], 'once a participant, the mark goes and the name is lit');
  assert.equal(f.document.activeElement, f.get('inline-recipient-input'), 'focus that was on the offer goes to the recipient field');
});

test('a switched-off participant or teammate is marked so, with no add offer, and a refused add is said on its chip', async () => {
  const f = fixture();
  pickerApi(f);
  f.pickers.participants.push({ actor_id: 'idle', kind: 'agent', enabled: false });
  f.pickers.members.push({ actor_id: 'gone', kind: 'agent', name: 'Gone', enabled: false });
  await f.initialize();
  showComposer(f);
  const address = name => { nameIn(f, 'inline-recipient-input', name); };
  const chip = name => f.get('inline-recipient-chips').children.find(node => node.dataset.name === name);
  address('idle'); address('gone'); address('stranger');
  for (const name of ['idle', 'gone']) {
    assert.equal(chip(name).className, 'chip unreachable', `${name} cannot receive`);
    assert.equal(walk(chip(name)).find(node => node.className === 'reach').textContent, ' · switched off');
    assert.equal(walk(chip(name)).some(node => node.textContent?.startsWith('Add to topic')), false);
  }
  f.api.command = async envelope => { f.calls.push({ kind: envelope.kind, envelope }); return { status: 'refused', error: { code: 'FORBIDDEN', message: 'No permission for this topic' } }; };
  const before = f.get('app-status').textContent;
  await walk(chip('stranger')).find(node => node.textContent?.startsWith('Add to topic')).onclick();
  assert.equal(walk(chip('stranger')).find(node => node.className === 'reach-notice').textContent, ' · No permission for this topic');
  assert.equal(f.get('app-status').textContent, before, 'nothing is said behind the reader');
});

test('a change to who is in the topic or the team repaints the open reader\'s recipients, and a closed reader is left alone', async () => {
  const f = fixture();
  pickerApi(f);
  await f.initialize();
  const painted = () => f.events.filter(e => e[0] === 'reader-recipients').length;
  f.reader.paintRecipients = () => f.events.push(['reader-recipients']);
  Object.assign(f.views, { topic: { ...f.pickers.topic }, participants: f.pickers.participants, messages: new Map() });
  f.paintViews('topic');
  assert.equal(painted(), 0, 'no reader is open');
  f.reader.sessions = { reply: { draft: { addressees: [] } } };
  f.paintViews('topic');
  assert.equal(painted(), 1, 'a participant change reaches the open reader');
  f.pickers.members.push({ actor_id: 'newcomer', kind: 'human', name: 'Newcomer', enabled: true });
  focusIn(f, 'addressable-names');
  await drain();
  assert.equal(painted(), 2, 'a team read on focus reaches it too');
});

test('a reader can add an unreachable recipient, and a team that cannot be read leaves reach unknown', async () => {
  const f = fixture();
  pickerApi(f, { topic: { owner_id: 'tony', creator_id: 'tony' } });
  await f.initialize();
  showComposer(f);
  nameIn(f, 'inline-recipient-input', 'stranger');
  const chip = f.get('inline-recipient-chips').children.find(node => node.dataset.name === 'stranger');
  assert.equal(chip.className, 'chip unreachable');
  assert.equal(walk(chip).some(node => node.textContent?.startsWith('Add to topic')), true);
  nameIn(f, 'inline-recipient-input', 'tony');
  assert.equal(f.get('inline-recipient-chips').children.find(node => node.dataset.name === 'tony').className, 'chip',
    'the topic\'s owner can always be sent to, participant or not');

  const hidden = fixture();
  pickerApi(hidden);
  const view = hidden.api.view;
  hidden.api.view = async (name, args) => name === 'workspace_members' ? { error: { code: 'FORBIDDEN', message: 'No permission for this workspace' } } : view(name, args);
  await hidden.initialize();
  showComposer(hidden);
  nameIn(hidden, 'inline-recipient-input', 'stranger');
  assert.equal(hidden.get('inline-recipient-chips').children.find(node => node.dataset.name === 'stranger').className, 'chip');
});

test('a card in the topic log says when its message was sent, and a message from before times were kept says nothing', async () => {
  const f = fixture();
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  fixtureActorNames(f, [['tony', 'human'], ['fable', 'agent']]);
  await f.initialize();
  const sent = new Date(2026, 10, 5, 5, 44).getTime();
  f.views.messages.set('m1', { id: 'm1', seq: 1, author_id: 'tony', body: 'Timed', topic_id: 't1', sent_ms: sent });
  f.views.messages.set('m2', { id: 'm2', seq: 2, author_id: 'fable', body: 'Untimed', topic_id: 't1', sent_ms: null });
  f.views.messages.set('m3', { id: 'm3', seq: 3, author_id: 'fable', body: 'Last night', topic_id: 't1', sent_ms: new Date(2026, 10, 4, 21, 12).getTime() });
  f.views.messages.set('m4', { id: 'm4', seq: 4, author_id: 'fable', body: 'Earlier', topic_id: 't1', sent_ms: new Date(2026, 10, 3, 7, 41).getTime() });
  f.paintViews('messages');
  // The author line follows the card's ⋯ (docs/links.md).
  const author = id => entryIn(f, id).children.find(node => node.className === 'message-author');
  const text = node => typeof node === 'string' ? node : node.textContent || node.children.map(text).join('');
  // The star in the header (item 376) comes after who and when, and is no part of the time.
  const times = id => author(id).querySelector(':scope > .message-header-tail > .message-time');
  const parts = id => [text(author(id).children[0]), ...(times(id) ? [text(times(id))] : [])];
  assert.deepEqual(parts('m1'), ['tony', ' · 5:44 AM'], 'sent today: the time alone');
  assert.deepEqual(times('m1').parentElement.children.map(node => node.className), ['message-time', 'card-star'],
    'the star shares a wrapping group with the time');
  assert.deepEqual(parts('m2'), ['fable']);
  assert.deepEqual(parts('m3'), ['fable', ' · Yesterday 9:12 PM']);
  assert.deepEqual(parts('m4'), ['fable', ' · 7:41 AM Tue Nov 3'], 'earlier: dated as before');
  assert.equal(times('m1').children[1].dateTime, new Date(sent).toISOString());
});

test('the page watches the viewer\'s day once, and at a new day repaints every shown time with the list held in place', async () => {
  const f = fixture();
  assert.equal(f.days.length, 1, 'one watch for the page');
  const [{ doc, win, repaint }] = f.days;
  assert.equal(doc, f.document);
  assert.equal(typeof win.addEventListener, 'function');
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  await f.initialize();
  f.views.messages.set('m1', { id: 'm1', seq: 1, author_id: 'tony', body: 'Timed', topic_id: 't1', sent_ms: new Date(2026, 10, 5, 5, 44).getTime() });
  f.paintViews('messages');
  const time = entryIn(f, 'm1').querySelector(':scope > .message-author > .message-header-tail > .message-time > time');
  assert.equal(time.textContent, '5:44 AM');
  const query = f.document.querySelectorAll, now = times.clock.now;
  f.document.querySelectorAll = selector => selector === 'time[data-ms]' ? [time] : query(selector);
  try {
    times.clock.now = () => new Date(2026, 10, 6, 0, 0).getTime();
    repaint();
    assert.equal(time.textContent, 'Yesterday 5:44 AM', 'a card painted yesterday says so');
  } finally { times.clock.now = now; f.document.querySelectorAll = query; }
});

test('a reply card says quietly which message it answers, and a message answering none says nothing', async () => {
  const f = fixture();
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  fixtureActorNames(f, [['tony', 'human'], ['fable', 'agent']]);
  await f.initialize();
  f.views.messages.set('m1', { id: 'm1', seq: 1, author_id: 'fable', body: 'Ship the table', topic_id: 't1', sent_ms: null, reply_to: null });
  f.views.messages.set('m2', { id: 'm2', seq: 2, author_id: 'tony', body: 'Yes', topic_id: 't1', sent_ms: null,
    reply_to: 'm1', reply_to_author: 'fable', reply_to_excerpt: 'Ship the table' });
  f.paintViews('messages');
  const card = id => entryIn(f, id);
  // This DOM stores appended strings and nested elements separately. Read
  // through the parent-word span and links as a browser's textContent does.
  const words = node => typeof node === 'string' ? node : (node.textContent ?? '') + (node.children ?? []).map(words).join('');
  const lines = id => card(id).children.filter(node => node.className === 'message-reply-to').map(words);
  assert.deepEqual(lines('m2'), ['Replying to fable: Ship the table']);
  assert.deepEqual(lines('m1'), []);
  // The ⋯ is on the one bar over a lit card (message-menu.mjs), not on the card; the words are formatted (message-format.mjs).
  // The first-thumb offer follows the folding header, reply context and words.
  assert.deepEqual(card('m2').children.map(node => node.className), ['message-author message-fold-header', 'message-reply-to', 'message-preview formatted', 'message-header-chevron', 'message-header-fold-glyph', 'message-reactions'], 'the line sits between the author and the words, and the card carries no ⋯ of its own');
  assert.ok(card('m2').querySelector('.reaction-first'));
});

test('a reply to someone else\'s message in this topic is offered to its author, once; one to anything else is not', () => {
  const f = fixture();
  const offers = [];
  const reply = (topicId = 't1') => ({ context: { topicId }, offerAddressees(names) { this.offered = names; offers.push(names.join(',')); } });
  const message = (author, topicId = 't1') => ({ source_ref: { kind: 'message', id: 'm1' }, topic_id: topicId, author });
  const offered = (source, editor = reply(), extra = {}) => { offers.length = 0; f.offerAuthor({ source, editors: { reply: editor }, ...extra }); return [...offers]; };
  assert.deepEqual(offered(message('fable')), ['fable']);
  assert.deepEqual(offered(message('fixture-person')), [], 'never to the person themselves');
  assert.deepEqual(offered(message('fable', 't2')), [], 'not for a message from another topic');
  assert.deepEqual(offered({ source_ref: { kind: 'memory', id: 'n1', revision: 1 }, topic_id: 't1', author: 'fable' }), [], 'not for a Notebook page');
  assert.deepEqual(offered(message('fable'), reply(), { sourceUnavailable: true }), [], 'not for a source that could not be read');
  const kept = reply(); kept.offered = [];
  assert.deepEqual(offered(message('fable'), kept), [], 'an offer the person declined is not made again');
});

test('a reply is offered only to an author a message would reach', () => {
  const f = fixture();
  const offers = [];
  const reply = () => ({ context: { topicId: 't1' }, offerAddressees(names) { this.offered = names; offers.push(names.join(',')); } });
  const offered = author => { offers.length = 0; f.offerAuthor({ source: { source_ref: { kind: 'message', id: 'm1' }, topic_id: 't1', author }, editors: { reply: reply() } }); return [...offers]; };
  f.views.participants = [{ actor_id: 'fixture-person', enabled: true }, { actor_id: 'fable', enabled: true }, { actor_id: 'idle', enabled: false }];
  f.inject({ api: f.api, bootstrap: f.bootstrap, registry: f.registry, reader: f.reader, inline: f.inline, topic: f.topic, views: f.views, freshness: f.fresh,
    outcomeMembers: [{ actor_id: 'fixture-person' }, { actor_id: 'teammate' }] });
  assert.deepEqual(offered('fable'), ['fable'], 'a participant');
  assert.deepEqual(offered('teammate'), ['teammate'], 'a member of the outcome\'s team, who can see the topic');
  assert.deepEqual(offered('idle'), [], 'a switched-off author would make the reply refused');
  assert.deepEqual(offered('gone'), [], 'nor one who left the topic and is not on the team');
});


// This suite's old sheet double only toggled `open`. 1026 waits for the
// browser's queued close event; preserve its installed handler and once waiter.
function closeSheet673(sheet, schedule = queueMicrotask) {
  const installed = sheet.handlers.close, add = sheet.addEventListener.bind(sheet), waiters = [];
  sheet.addEventListener = (type, fn, options) => {
    if (type === 'close' && options?.once) waiters.push(fn); else add(type, fn, options);
  };
  sheet.close = function () {
    this.open = false;
    schedule(() => { installed?.(); for (const fn of waiters.splice(0)) fn(); });
  };
}

test('a queued pencil close keeps a newer opening’s notice', () => {
  const f = fixture('https://fixture/?topic=t1', { window: {
    addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => 'none' }),
  } });
  const sheet = f.get('new-message-sheet');
  const notices = [];
  f.inline.notice = text => { f.inline.noticeVersion = notices.push(text); };
  sheet.open = true;
  const opening = f.inline.opening;
  f.inline.notice('A notice for the current opening.');
  sheet.handlers.close();
  assert.equal(notices.length, 1, 'the delayed close leaves the newer notice visible');
  assert.equal(f.inline.opening, opening, 'the delayed close leaves the newer opening active');
});

for (const ending of ['confirmed', 'refused', 'unknown', 'new writing', 'new opening', 'closed']) test(`item 673: inline send closes only its confirmed unchanged opening: ${ending}`, async () => {
  const f = fixture('https://fixture/?topic=t1', { window: { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => 'none' }) } });
  const answer=defer(), sheet=f.get('new-message-sheet');
  f.inline.popped=true;f.inline.opening=Symbol();sheet.open=true;closeSheet673(sheet);
  f.inline.callbacks.send=()=>answer.promise;
  f.editor.edit=patch=>Object.assign(f.editor.draft,patch);
  const sending=f.inline.send();
  if(ending==='new writing')f.editor.localVersion=(f.editor.localVersion??0)+1;
  if(ending==='new opening')f.inline.opening=Symbol();
  if(ending==='closed')sheet.close();
  answer.resolve({status:['refused','unknown'].includes(ending)?ending:'confirmed'});
  await sending;
  assert.equal(sheet.open,!['confirmed','closed'].includes(ending),ending);
});

// Independent reviewer reproducer: real Editor and Uploads; only transport and DOM are fixtures.
for (const newer of ['text', 'picker', 'capturing image', 'image needing a choice', 'memory-only image', 'image recovery error']) test(`review 673: late confirmation keeps newer ${newer} open`, async () => {
  const { Uploads } = await import('../web/uploads.mjs');
  const f=fixture('https://fixture/?topic=t1',{window:{addEventListener(){},matchMedia:()=>({matches:false,addEventListener(){}}),getComputedStyle:()=>({getPropertyValue:()=> 'none'})}});
  const editor=new Editor({...f.editor.context,instanceId:'fixture',actor:'fixture-person'}, {id:'draft',generation:'g',revision:1,body:'First message.'});
  f.p.editors.reply=editor;
  const answer=defer(), capture=defer(), sheet=f.get('new-message-sheet');
  f.inline.popped=true; f.inline.opening=Symbol(); sheet.open=true; closeSheet673(sheet);
  f.inline.callbacks.send=e=>{e.beginPrepare({prepareOperationId:'prepare',sendOperationId:'send',submissionId:'submission'});return answer.promise;};
  const sending=f.inline.send(), version=editor.localVersion;
  let choosing;
  if(newer==='text')editor.edit({body:'Second message.'});
  else {
    const authority={authority_id:'a',authority_epoch:'e'};
    const session={editor,api:{},authority,snapshot:()=>editor.snapshot(),persist:async()=>{},journal:{writerId:'review',capture:async(_key,_snapshot,_bytes,entry)=>{await capture.promise;if(newer==='memory-only image')throw Error('Fixture device capture refused');entry.bytes_state='durable';entry.bytes_ref='review-bytes';}}};
    const registry={disposed:false,sessions:new Map([[editor.key,session]]),runtime:{current:authority},isCurrent:()=>true,changed(){},bootstrap:{limits:{media_name_utf8_bytes:255,image_bytes:1000000,media_file_bytes:1000000,attachment_count:10,attachment_bytes:10000000}}};
    const uploads=new Uploads(session,registry);
    const token=uploads.reserve(f.p);
    const file=Object.assign(new Blob(['phone photo'],{type:'image/heic'}),{name:'IMG_3307.heic',lastModified:0});
    if(newer==='picker'){
      answer.resolve({status:'confirmed'});await sending;const stayed=sheet.open;uploads.cancel(token);assert.equal(stayed,true,'an older Send must not dismiss the reserved successor picker');return;
    }
    choosing=uploads.choose(token,file);
    if(['image needing a choice','memory-only image','image recovery error'].includes(newer)){capture.resolve();await choosing;}
    if(newer==='memory-only image')assert.equal(uploads.current()[0].bytes_state,'memory-only','actual capture refusal retains the memory-only selection');
    if(newer==='image recovery error')editor.imageStorageError='The image change could not be kept';
    assert.equal(uploads.current().length,1,'a real image selection belongs to the successor writing');
    assert.equal(editor.localVersion,version,'image selection does not advance the text version');
    console.log(JSON.stringify({newer,version,imageVersion:editor.uploadState.revision,bytes:uploads.current()[0].bytes_state}));
  }
  answer.resolve({status:'confirmed'});await sending;
  const stayed=sheet.open;
  capture.resolve();if(choosing)await choosing;
  assert.equal(stayed,true,`an older Send must not dismiss newer ${newer}`);
});

for (const act of ['agent menu', 'image list', 'picker owner', 'new error', 'same error again']) test(`item 673: late confirmation preserves successor presentation ownership: ${act}`, async () => {
  const f=fixture('https://fixture/?topic=t1',{window:{addEventListener(){},matchMedia:()=>({matches:false,addEventListener(){}}),getComputedStyle:()=>({getPropertyValue:()=> 'none'})}});
  const answer=defer(),sheet=f.get('new-message-sheet');
  f.inline.popped=true;f.inline.opening=Symbol();sheet.open=true;closeSheet673(sheet);
  f.inline.callbacks.send=()=>answer.promise;
  f.editor.edit=patch=>Object.assign(f.editor.draft,patch);
  if(act==='same error again')f.inline.notice('The newer image could not be read.');
  const sending=f.inline.send();
  if(act==='agent menu')f.inline.bar.panel='who';
  if(act==='image list')f.inline.images={open:true};
  if(act==='picker owner')f.inline.imagePicker={token:{}};
  if(['new error','same error again'].includes(act))f.inline.notice('The newer image could not be read.');
  answer.resolve({status:'confirmed'});await sending;
  assert.equal(sheet.open,true,`older confirmation retains ${act}`);
});

for (const outcome of ['confirmed', 'refused', 'recovery error']) test(`item 673 final observer: delayed startup and actual send continuation ${outcome}`, async () => {
  const { PENCIL_OBSERVE } = await import('./pencil-states.mjs');
  let notify, disconnected = false;
  const f = fixture('https://fixture/?topic=t1', { MutationObserver: class {
    constructor(fn) { notify = fn; } observe() {} disconnect() { disconnected = true; }
  } });
  // Execute the injected observer in the app's own lexical scope, while begin
  // still waits on initialization. The actual begin and send bodies run.
  const owner = f.inline, initialization = defer(), answer = defer();
  f.runObservation('globalThis.retainedInline=inline; inline=undefined;');
  f.runObservation(PENCIL_OBSERVE);
  assert.equal(f.runObservation('window.pencil.inline'), undefined);
  const original = owner.send;
  const started = f.begin(async () => {
    await initialization.promise;
    f.runObservation('inline=globalThis.retainedInline');
    f.document.body.dataset.ready = 'true'; notify();
  });
  await Promise.resolve(); assert.equal(owner.send, original, 'startup scheduling remains delayed');
  initialization.resolve(); assert.equal(await started, true); assert.equal(disconnected, true);
  assert.notEqual(owner.send, original, 'wrapper installs after initialization');
  owner.callbacks.send = () => answer.promise;
  f.editor.edit = patch => Object.assign(f.editor.draft, patch);
  owner.popped = true; owner.opening = Symbol(); const sheet = f.get('new-message-sheet');
  sheet.open = true; closeSheet673(sheet);
  const sending = owner.send();
  assert.equal(f.runObservation('window.pencilSendSettled'), false);
  assert.equal(sheet.open, true);
  if (outcome === 'recovery error') answer.reject(Error('Real pending send recovery failed'));
  else answer.resolve({ status: outcome });
  await sending; await Promise.resolve();
  assert.equal(f.runObservation('window.pencilSendSettled'), true, 'only the actual send continuation settles observation');
  assert.equal(f.runObservation('window.pencil.calls.length'), 1);
  assert.equal(sheet.open, outcome !== 'confirmed');
  if (outcome === 'recovery error') assert.match(f.get('inline-notice').textContent, /recovery failed/);
});

test('872 app gives New message the verified instance for width preferences even before its editor loads', async () => {
  const f = fixture();
  await f.initialize();
  const inline = f.owners().inline;
  assert.equal(inline.callbacks.instanceId, f.bootstrap.instance_id);
  assert.equal(inline.layoutInstance, f.bootstrap.instance_id);
  assert.equal(inline.layout.widthKeys['new-message'], JSON.stringify(['aim-next', f.bootstrap.instance_id, 'composer-width', 'new-message']));
});

// 890 uses the actual app loader and shared menu descriptor. The final edit
// endpoint is observed here; separate checks execute the Reader edit owner.
test('890 app supplies the bar the same current Edit descriptor and opener as the shared message menu', async () => {
  const f = fixture(); f.bootstrap.actor_kind = 'human'; await f.initialize();
  f.runObservation("globalThis.edits890 = []; editMessage = async (id, opener) => edits890.push([id, opener.id]);");
  const owner = f.runObservation('menu');
  assert.equal(typeof owner.editChoice, 'function', 'the bar receives the shared descriptor owner');
  const item = { id: 'm890', topic_id: 't1', author_id: f.bootstrap.actor, body: 'Exact words' }, anchor = f.get('opener890');
  const choice = owner.editChoice(item, anchor);
  assert.equal(choice?.label, 'Edit'); assert.equal(choice.glyph, 'pencil');
  await choice.act();
  assert.deepEqual(JSON.parse(JSON.stringify(f.runObservation('edits890'))), [['m890', 'opener890']]);
  assert.equal(owner.editChoice({ ...item, author_id: 'another-person' }, anchor), undefined);
  f.runObservation('outcomeReached = true'); assert.equal(owner.editChoice(item, anchor), undefined);
  f.runObservation('outcomeReached = false; topicUnavailable = true'); assert.equal(owner.editChoice(item, anchor), undefined);
  f.runObservation('topicUnavailable = false; messageEdit = {}'); assert.equal(owner.editChoice(item, anchor), undefined);
});

// A DOM event boundary for 890 only. The page's registered document handlers
// run in capture order; a consumed overlay click never reaches its target.
// The source-read adapter is in memory; openSource, menus and card handlers
// are the shipped owners. Native gesture dispatch remains unproven here.
async function editClick890(options = {}) {
  // Native module bindings keep MessageEdit's ENDED distinct from the
  // Notebook writer's same-named export in the broad app VM adapter.
  const f = fixture(undefined, { MessageEdit: RealMessageEdit, MessageEditWriting: RealMessageEditWriting });
  f.runObservation('globalThis.selectionClears890 = 0; window.getSelection = () => ({ removeAllRanges() { selectionClears890++; } });');
  f.registry.initializeInline = async () => f.p;
  Object.assign(f.views, { memory: new Map(), memoryMap: new Map(), olderCursor: null, memoryCursor: null, newest: 1 });
  options.beforeInitialize?.(f);
  await f.initialize(); await settle();
  const item = { id: 'm890', seq: 1, topic_id: 't1', author_id: options.author ?? 'fixture-person', author_kind: 'human', body: 'My exact words', revision: 1 };
  if (options.excerpt) item.preview = true;
  f.views.messages.set(item.id, item); f.paintViews('messages');
  const entry = entryIn(f, item.id), card = f.runObservation('cardIn')(entry), words = card.children.find(child => child.classList?.contains('message-preview'));
  assert.ok(words, 'actual painted message body: ' + card.children.map(child => child.className).join(', '));
  const overlay = f.get('reader'); overlay.tagName = 'DIALOG';
  const closest = function(selector) {
    for (let at = this; at; at = at.parent) for (const part of selector.split(',').map(s => s.trim())) {
      if (part === '[data-designed-words]' && at.hasAttribute('data-designed-words')) return at;
      if (part.startsWith('#') ? at.id === part.slice(1) : part.startsWith('.') ? at.classList.contains(part.slice(1)) : part === '[role="button"]' ? at.getAttribute('role') === 'button' : part === '[contenteditable]' ? at.hasAttribute('contenteditable') : at.tagName?.toLowerCase() === part) return at;
    }
    return null;
  };
  card.closest = words.closest = overlay.closest = closest;
  let opened = 0, edits = [], pending = null;
  const cards = f.runObservation('cardReplies = { sync() {}, paint() {} }');
  let inlineOpens = 0, replyShown = false;
  cards.open = async () => { ++inlineOpens; if (pending) await pending.promise; replyShown = true; return { surface: 'card', source: { source_ref: { kind: 'message', id: item.id } } }; };
  cards.shown = () => replyShown && !overlay.open;
  cards.from = () => ({ wide: false });

  f.registry.generation = 1;
  f.reader.dialog = overlay;
  f.owners().marks.open = async (_registry, ref, { opener }) => {
    opened++;
    const p = { token: 1, surface: 'reader', source: { instance_id: 'fixture', source_ref: ref, author: item.author_id, body: item.body, revision: 1, attachments: [] }, opener, editors: {} };
    if (pending) await pending.promise;
    f.registry.current = p; f.reader.presentation = p; f.reader.source = p.source; overlay.open = true;
    return p;
  };
  f.runObservation('globalThis.edits890 = []; globalThis.cardEdits663 = [];');
  if (!options.realEdit) f.runObservation(`editMessage = async (id, opener) => edits890.push([id, opener]);
    editMessageInCard = async id => cardEdits663.push(id);`);
  edits = f.runObservation('edits890');
  const emit = (type, target = words, props = {}) => {
    const event = { type, target, button: 0, pointerType: 'touch', pointerId: 1, detail: 1, clientX: 20, clientY: 30, timeStamp: 1000,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = this.immediate = true; }, ...props };
    for (const [kind, name, fn, options] of f.events) if (kind === 'document-handler' && name === type && (options === true || options?.capture)) { fn(event); if (event.immediate) break; }
    if (!event.stopped && type === 'click' && target !== card && target !== overlay) target.onclick?.(event);
    if (!event.stopped && target !== overlay && card.contains(target)) { card.handlers[type]?.(event); if (type === 'click') card.onclick(event); }
    if (!event.stopped && type === 'click' && target === overlay) event.overlayAction = true;
    return event;
  };
  const click = (target = words, props = {}) => { emit('pointerdown', target, props); emit('mousedown', target, props); emit('pointerup', target, props); return emit('click', target, props); };
  const control = (tag, host = words, id = '') => { const node = id ? f.get(id) : f.document.createElement(tag); node.tagName = tag.toUpperCase(); node.closest = closest; host.append(node); return node; };
  return { f, card, words, overlay, item, edits, emit, click, control, opened: () => opened, inlineOpens: () => inlineOpens,
    cardEdits: f.runObservation('cardEdits663'), hold() { pending = defer(); return pending; } };
}

test('1731 pointer replies start inside this card’s plain or designed text and skip controls', async () => {
  for (const designed of [false, true]) {
    const x = await editClick890({ author: 'another-person' });
    const body = designed ? x.control('div', x.card) : x.words;
    if (designed) body.setAttribute('data-designed-words', '');
    for (const tag of ['a', 'button', 'select', 'input', 'textarea', 'img']) x.click(x.control(tag, body));
    const editable = x.control('span', body), button = x.control('span', body);
    editable.setAttribute('contenteditable', 'true');
    button.setAttribute('role', 'button');
    x.click(x.control('strong', editable));
    x.click(x.control('em', button));
    assert.equal(x.inlineOpens(), 0, 'interactive text remains independent');
    x.click(x.control('strong', body));
    await settle();
    assert.equal(x.inlineOpens(), 1);
    x.click(x.card, { timeStamp: 1500 });
    await settle();
    assert.equal(x.opened(), 0, 'padding cannot advance an existing reply to Reader');
  }
});

test('1731 the excerpt cue on a truncated card opens the Reader directly', async () => {
  for (const pointerType of ['touch', 'mouse']) {
    const x = await editClick890({ author: 'another-person', excerpt: true });
    const cue = x.card.children.find(child => child.classList?.contains('message-preview-cue'));
    assert.ok(cue);
    cue.closest = x.words.closest;
    x.click(cue, { pointerType });
    await settle();
    assert.equal(x.opened(), 1);
    assert.equal(x.inlineOpens(), 0);
  }
});

test('1731 Ask gaps, card padding and footer clicks do not start a reply', async () => {
  const x = await editClick890({ author: 'another-person' });
  const area = (name, parent = x.card) => {
    const node = x.control('div', parent);
    node.classList.add(name);
    return node;
  };
  const panel = area('ask-choice-panel'), group = area('ask-choice-group', panel);
  const controls = area('ask-choice-controls', group), row = area('ask-choice-row', controls);
  x.control('button', row);
  const nested = area('message-card');
  const foreignDesign = x.control('div', nested);
  foreignDesign.setAttribute('data-designed-words', '');
  for (const target of [x.card, panel, group, controls, row, area('message-reactions'), area('attachments'),
    area('reply-wait'), area('message-preview', nested), foreignDesign]) {
    x.click(target, { pointerType: 'mouse' });
    assert.equal(x.inlineOpens(), 0, target.className);
    assert.equal(x.opened(), 0, target.className);
  }
  x.click(x.words, { pointerType: 'mouse' });
  assert.equal(x.inlineOpens(), 1);
});

test('907 R2 a failed card source read falls back to the Reader without starting Edit', async () => {
  const x=await editClick890({ author: 'another-person' });
  x.f.runObservation('cardReplies').open=async()=>{throw Error('This message is not available to you.');};
  x.click();await settle();assert.equal(x.opened(),1);assert.equal(x.overlay.open,true);assert.equal(x.edits.length,0);
});
test('654 first touch opens its reply and a second opens Reader without Edit', async () => {
  const x = await editClick890({ author: 'another-person' }); x.click();
  assert.equal(x.inlineOpens(), 1); assert.equal(x.opened(), 0); await settle();
  const second = x.click(x.words, { timeStamp: 1400, clientX: 26 }); await settle();
  assert.equal(second.defaultPrevented, true); assert.equal(x.opened(), 1);
  assert.equal(x.edits.length, 0);
});
test('907 double click while the reply read waits opens Reader only after that reply arrives', async () => {
  const x = await editClick890({ author: 'another-person' }), held = x.hold(); x.click();
  const second = x.click(x.words, { timeStamp: 1100, detail: 2 });
  assert.equal(second.defaultPrevented, true); assert.equal(x.opened(), 0);
  held.resolve(); await settle(); assert.equal(x.opened(), 1); assert.equal(x.edits.length, 0);
});
test('907 double-click timing and travel boundaries apply while the first reply read waits', async () => {
  // The old time and distance limits do not split two touches on the same words.
  for (const props of [{ timeStamp: 1400, clientX: 26 }, { timeStamp: 1401 },
    { timeStamp: 1800, detail: 2 }, { clientX: 32 }]) {
    const x = await editClick890({ author: 'another-person' }), held = x.hold(); x.click(); const second = x.click(x.words, props);
    assert.equal(second.defaultPrevented, true); held.resolve(); await settle();
    assert.equal(x.opened(), 1);
  }
});
test('907 another author opens Reader without Edit; touch uses the same click model', async () => {
  for (const author of ['fixture-person', 'another-person']) {
    const x = await editClick890({ author });
    if (author === 'fixture-person') x.item.withdrawal = { withdrawn: true };
    x.click(x.words, { pointerType: 'touch' }); await settle();
    x.click(x.words, { pointerType: 'touch', timeStamp: 1100 }); await settle();
    assert.equal(x.opened(), 1); assert.equal(x.edits.length, 0);
    assert.equal(x.cardEdits.length, 0);
  }
});
test('744 a single desktop click and a touch tap each open only Edit', async () => {
  const x = await editClick890();
  x.f.runObservation("window.matchMedia = () => ({ matches: true }); messageEditPoint = () => ({ text: '', offset: 0 });");
  x.click(x.words, { pointerType: 'mouse' });
  await settle();
  assert.deepEqual(Array.from(x.cardEdits), [x.item.id]);
  x.click();
  await settle();
  assert.deepEqual(Array.from(x.cardEdits), [x.item.id, x.item.id]);
  assert.equal(x.inlineOpens(), 0); assert.equal(x.opened(), 0);
});
test('907 controls retain their actions and a drag never becomes a body click', async () => {
  for (const tag of ['a', 'button', 'img', 'input', 'textarea', 'select']) {
    const x = await editClick890(); x.click(); await settle();
    const control = x.control(tag); let acts = 0; control.onclick = event => { ++acts; event.stopPropagation(); };
    const second = x.click(control, { timeStamp: 1100, detail: 2 }); await settle();
    assert.equal(acts, 1); assert.equal(x.opened(), 0); assert.notEqual(second.defaultPrevented, true);
  }
  const x = await editClick890(); x.emit('pointerdown'); x.emit('pointermove', x.words, { clientX: 25 }); x.emit('pointerup'); x.emit('click');
  await settle(); assert.equal(x.inlineOpens(), 0); assert.equal(x.opened(), 0);
});
test('907 R2 a refused first reply tries Reader; retired or superseded opens cannot open a later Reader', async () => {
  for (const mode of ['failed', 'retired', 'superseded']) {
    const x = await editClick890({ author: 'another-person' }), held = x.hold(); x.click(); x.click(x.words, { timeStamp: 1100 });
    if (mode === 'failed') held.reject(Error('source refused'));
    else if(mode==='retired'){ x.f.runObservation('retired = new Set()'); held.reject(Error('late source refusal')); }
    else { x.f.runObservation('opening++'); held.reject(Error('superseded source refusal')); }
    await settle(); assert.equal(x.opened(), mode==='failed'?1:0);assert.equal(x.edits.length,0);
  }
});

// Build2 executes the actual Reader start/stop/Escape and MessageEdit endings.
// Only transport, source opening and the device journal are in-memory adapters.
async function editFinish890() {
  const x = await editClick890({ realEdit: true }), { f } = x, commands = [];
  f.runObservation(`globalThis.device890 = { held: null, get: async () => null, put: async value => { device890.held = value; }, delete: async () => { device890.held = null; }, close() {} };
    messageEditStore = async () => device890;`);
  Object.assign(f.reader, { $: f.get, sourceBody: f.get('source-body'), disarm() {}, placeEnd() {}, redrawSource() {},
    startEdit: RealReader.prototype.startEdit, stopEdit: RealReader.prototype.stopEdit, escape: RealReader.prototype.escape });
  Object.assign(f.bootstrap.authority, { authority_id: 'a890', authority_epoch: 'e890' });
  let conflict = false;
  const read = f.api.view;
  f.api.view = async (name, args, options) => conflict && name === 'source'
    ? { instance_id: 'fixture', revision: 2, body: 'Saved on another device' } : read(name, args, options);
  f.api.command = async sent => {
    commands.push(sent);
    const receipt = { instance_id: sent.instance_id, operation_id: sent.operation_id, kind: sent.kind, status: 'committed', recorded: true };
    if (sent.kind === 'message.edit_open') return { ...receipt, result: { message_id: 'm890', session_revision: 1, base_revision: 1, base_words: x.item.body, draft: x.item.body } };
    if (sent.kind === 'message.edit') return conflict ? { ...receipt, status: 'rejected', error: { code: 'REVISION_CONFLICT', current_versions: { message_revision: 2 } } }
      : { ...receipt, result: { message_id: 'm890', revision: 2, edited_ms: 42, session_closed: true, session_revision: 2 } };
    assert.equal(sent.kind, 'message.edit_close'); return { ...receipt, result: { message_id: 'm890' } };
  };
  return { ...x, commands, conflict() { conflict = true; } };
}
for (const ending of ['Save', 'Cancel', 'Use saved', 'Escape']) test('890 Build2 ' + ending + ' after Reader More Edit restores focus', async () => {
  {
    const entry = 'Reader More';
    const x = await editFinish890(), { f } = x;
    try {
      await f.owners().marks.open(f.registry, { kind: 'message', id: 'm890' }, { opener: x.card });
      f.runObservation('globalThis.choices890 = null; openMessageMenu = options => { choices890 = options.items; }; openReaderMenu();');
      await f.runObservation("choices890.find(item => item.label === 'Edit').act()");
      await settle();
      const session = f.runObservation('messageEdit'); assert.ok(session, entry + ' starts a real edit');
      const host = f.get('message-edit'), field = host.querySelector(':scope > textarea.message-edit-field');
      assert.ok(field, entry + ' has a Reader edit field');
      assert.equal(f.document.activeElement === field, true); assert.equal(f.reader.dialog.dataset.editing, 'true');
      field.value = 'Exact revised words'; field.handlers.input();
      if (ending === 'Use saved') {
        const conflict = host.querySelector(':scope > .message-edit-conflict');
        assert.equal(conflict.hidden, true);
        x.conflict(); await host.querySelector('[data-act="save"]').onclick(); await settle();
        assert.equal(session.writing.state, 'conflict'); assert.equal(conflict.hidden, false);
        await conflict.querySelector('[data-act="saved"]').onclick();
      } else if (ending === 'Save') await host.querySelector('[data-act="save"]').onclick();
      else if (ending === 'Cancel') await host.querySelector('[data-act="cancel"]').onclick();
      else f.reader.escape();
      await settle();
      assert.equal(f.runObservation('messageEdit'), null, entry + ': the actual finish/leave owner ended Edit');
      assert.equal(f.reader.dialog.open, true); assert.equal(f.reader.editing, null); assert.equal(f.reader.sourceBody.hidden, false);
      assert.equal(f.document.activeElement === f.get('reader-menu'), true, entry + ': focus returns to the Reader More control, not its inert feed card');
      assert.equal(session.writing.closed, true);
      assert.equal(session.writing.state, { Save: 'saved', Cancel: 'cancelled', 'Use saved': 'discarded', Escape: 'editing' }[ending]);
      assert.deepEqual(x.commands.map(sent => sent.kind), ending === 'Save' ? ['message.edit_open', 'message.edit']
        : ending === 'Use saved' ? ['message.edit_open', 'message.edit', 'message.edit_close']
        : ending === 'Cancel' ? ['message.edit_open', 'message.edit_close'] : ['message.edit_open']);
      if (ending === 'Save') assert.equal(f.registry.current.source.body, 'Exact revised words');
      if (ending === 'Use saved') assert.equal(f.registry.current.source.body, 'Saved on another device');
      if (ending === 'Escape') assert.equal(f.runObservation('device890.held.value'), 'Exact revised words');
    } finally { f.runObservation('messageEdit?.writing.close()'); }
  }
});
test('890 Build2 a late outcome_light answer blocks Edit when its shared recheck refuses', async () => {
  const light = defer();
  const x = await editClick890({ beforeInitialize(f) {
    const read = f.api.view; f.api.view = (name, args, options) => name === 'outcome_light' ? light.promise : read(name, args, options);
  } }), { f } = x, menu = f.runObservation('menu');
  try {
    menu.lit = x.card; menu.paintBar(); assert.ok(menu.editChoice(x.item, x.card));
    light.resolve({ instance_id: 'fixture', lead: { kind: 'reached' } }); await settle();
    assert.equal(f.runObservation('outcomeReached'), true, 'actual background read changed shared rights');
    await menu.act('edit'); await settle();
    assert.equal(x.edits.length, 0); assert.equal(x.cardEdits.length, 0);
    assert.ok(!menu.editChoice(x.item, x.card));
  } finally { light.resolve({ instance_id: 'fixture' }); }
});

// 894: actual composer, editor, creation owner and memory command adapter.
function pencil894(answer, { popped = true } = {}) {
  const f = fixture(), requests = [], opened = [], saved = [];
  const editor = new Editor({ ...f.editor.context, instanceId: 'fixture', actor: 'fixture-person' }, { id: 'draft-894', generation: 'g', revision: 1, body: 'Title\nBody' });
  f.p.editors.reply = editor;
  const api = { command: async request => {
    requests.push(structuredClone(request));
    if (answer) return answer(request, requests.length);
    return receipt894(request);
  } };
  f.inline.callbacks.notebook = { api, bootstrap: f.bootstrap, mayWrite: true, open: async (id, options) => opened.push({ id, options }) };
  f.inline.callbacks.edit = e => { saved.push(e.draft.body); return Promise.resolve(); };
  const sheet = f.inline.sheet; sheet.open = false;
  sheet.showModal = () => { sheet.open = true; };
  closeSheet673(sheet, run => run());
  sheet.getBoundingClientRect = () => ({ height: 80 }); sheet.before = () => {};
  sheet.style.removeProperty = name => delete sheet.style[name]; sheet.style.setProperty = (name, value) => { sheet.style[name] = value; };
  f.document.defaultView.getComputedStyle = () => ({ marginTop: '0px', marginBottom: '0px' });
  f.inline.bar.fit = () => {}; // Geometry only; real folding, admission and handlers remain.
  // These selectors must find actual intent descendants, never the generic fixture's id fallback.
  const scoped = node => {
    const one = node.querySelector.bind(node), all = node.querySelectorAll.bind(node);
    node.querySelectorAll = selector => selector === 'button[data-intent]'
      ? walk(node).filter(child => child.tagName === 'BUTTON' && child.dataset.intent !== undefined) : all(selector);
    node.querySelector = selector => ['.intent-choice', '.audience-line'].includes(selector)
      ? walk(node).find(child => child.classList?.contains(selector.slice(1))) ?? null : one(selector);
    return node;
  };
  const create = f.document.createElement; f.document.createElement = tag => scoped(create(tag));
  scoped(f.get('inline-intent-row')); scoped(f.get('inline-who-sentence'));
  f.get('inline-who-panel').append(f.get('inline-intent-row'), f.get('inline-who-sentence'));
  let noticeText = '';
  Object.defineProperty(f.get('inline-notice'), 'textContent', { get: () => noticeText,
    set(value) { noticeText = value; this.replaceChildren(); } });
  // Mount the controls under the real root so ComposeBar owns their focus and fold.
  const root = f.inline.root, group = f.get('inline-kind');
  const fieldBox = f.document.createElement('div'); fieldBox.className = 'field-box'; fieldBox.append(f.inline.field);
  root.append(group, f.get('inline-notice'), f.get('inline-who-chip'), f.get('inline-who-panel'),
    f.get('inline-plus-button'), f.get('inline-plus-panel'), f.get('inline-attachments'), fieldBox, f.get('inline-send'));
  for (const kind of ['message', 'note-card']) group.append(f.get('inline-kind-' + kind));
  for (const node of [f.inline.field, ...group.children]) {
    node.focus = () => { f.document.activeElement = node; root.handlers.focusin({ target: node }); };
    node.blur = () => { if (f.document.activeElement === node) f.document.activeElement = null; };
  }
  f.inline.presentation = null; f.inline.show(f.p); if (popped) f.inline.pop();
  const choose = kind => { const button = f.get('inline-kind-' + kind); button.focus();
    assert.ok(root.contains(button)); assert.equal(typeof button.handlers.click, 'function'); return button.handlers.click(); };
  const write = body => { editor.edit({ body, caret: { start: body.length, end: body.length } }); f.inline.drawEditor(); };
  return { ...f, editor, requests, opened, saved, sheet, choose, write };
}
function receipt894(request) {
  return { instance_id: request.instance_id, operation_id: request.operation_id, kind: request.kind, status: 'committed', recorded: true,
    result: { item_id: request.target.item_id, revision: 1, owner_scope: request.target.owner_scope } };
}

test('1007 supplies a new prefill to an empty Tell and preserves writing already underway', () => {
  const f = pencil894(null, { popped: false });
  f.write('');
  const wiki = { id: 'wiki-records', topic_id: 't1', keeper: { id: 'keeper' } };
  const sam = { id: 'kp-sam', name: 'Sam Rivera', topic_id: 't1' };
  const jordan = { id: 'kp-jordan', name: 'Jordan Rivera', topic_id: 't1' };
  f.inline.popWikiMessage(wiki, { ...sam, topic_id: 'other-topic' });
  assert.equal(f.sheet.open, false, 'a caller cannot open a Tell for a page from another topic');
  f.inline.popWikiMessage(wiki, sam);
  f.inline.popWikiMessage(wiki, jordan, { prefill: 'What should go on this page?' });
  assert.deepEqual(f.editor.draft.wiki_subject, { wiki_id: wiki.id, page_id: jordan.id });
  assert.equal(f.editor.draft.body, 'What should go on this page?');
  f.inline.popWikiMessage(wiki, jordan, { prefill: 'Do not overwrite this draft.' });
  assert.equal(f.editor.draft.body, 'What should go on this page?');
  f.write('');
  f.inline.popWikiMessage(wiki, jordan, { prefill: 'Ask about Jordan.' });
  assert.equal(f.editor.draft.body, 'Ask about Jordan.');
  f.sheet.close();
  assert.equal(f.editor.draft.body, 'Ask about Jordan.');
  assert.deepEqual(f.editor.draft.addressees, [wiki.keeper.id]);
});

test('1404 changing the Wiki subject keeps writing and uses the new keeper instead of a prefill', () => {
  const f = pencil894(null, { popped: false });
  f.write('');
  const wiki = { id: 'wiki-records', name: 'Records', topic_id: 't1', keeper: { id: 'keeper' } };
  f.inline.popWikiMessage(wiki, null);
  f.write('Keep my note about the harbor.');
  const other = { ...wiki, id: 'wiki-maps', keeper: { id: 'maps' } };
  f.inline.popWikiMessage(other, null, { prefill: 'A default question.' });
  assert.deepEqual(f.editor.draft.wiki_subject, { wiki_id: other.id });
  assert.deepEqual(f.editor.draft.addressees, ['maps']);
  assert.equal(f.editor.draft.body, 'Keep my note about the harbor.');
});

test('1237 Tell from a Wiki front page keeps the Wiki subject and existing writing', () => {
  const f = pencil894(null, { popped: false });
  f.write('');
  const wiki = { id: 'wiki-records', name: 'Harbor records', topic_id: 't1', keeper: { id: 'keeper' } };
  f.inline.popWikiMessage({ ...wiki, topic_id: 'other-topic' }, null);
  assert.equal(f.sheet.open, false);
  f.inline.popWikiMessage(wiki, null);
  assert.deepEqual(f.editor.draft.wiki_subject, { wiki_id: wiki.id });
  assert.deepEqual(f.editor.draft.addressees, [wiki.keeper.id]);
  f.write('Keep this message.');
  f.inline.popWikiMessage(wiki, null, { prefill: 'Do not replace the message.' });
  assert.equal(f.editor.draft.body, 'Keep this message.');
});

function target911(f, value) {
  const select = f.get('inline-note-page'); select.value = value;
  select.handlers.change?.({ target: select });
}
function destinations911(f, append = async () => {}) {
  const added = [];
  Object.assign(f.inline.callbacks.notebook, {
    pages: async () => [{ id: 'n-newer', name: 'Newest page' }, { id: 'n-older', name: 'Notebook page' }],
    append: async (id, job) => { added.push({ id, job }); await append(id, job); job.card = 'c-added'; },
  });
  return added;
}
test('911 Note offers rail names with New page first; Message hides the selector', async () => {
  const f = pencil894(); destinations911(f);
  assert.equal(f.get('inline-note-page').hidden, true);
  f.choose('note-card'); await drain();
  const select = f.get('inline-note-page');
  assert.equal(select.hidden, false);
  assert.deepEqual(select.children.map(option => [option.value, option.textContent]), [['', 'New page'], ['n-newer', 'Newest page'], ['n-older', 'Notebook page']]);
  assert.equal(select.value, '');
  f.choose('message'); assert.equal(select.hidden, true);
});
test('911 chosen page appends and opens the confirmed card without creating a page', async () => {
  const f = pencil894(), added = destinations911(f);
  f.choose('note-card'); await drain(); target911(f, 'n-older');
  assert.equal(f.get('inline-send').querySelector('.send-word').textContent, 'Add card');
  await f.inline.send();
  assert.equal(added.length, 1); assert.equal(added[0].id, 'n-older'); assert.equal(added[0].job.body, 'Title\nBody');
  assert.equal(f.requests.length, 0); assert.equal(f.editor.draft.body, '');
  assert.equal(f.opened[0].id, 'n-older'); assert.equal(f.opened[0].options.card, 'c-added');
  assert.equal(f.opened[0].options.mode, 'cards'); assert.equal(f.opened[0].options.beside, true);
});
test('911 vanished page refuses with writing kept and no fallback creation', async () => {
  const f = pencil894(); destinations911(f, async () => { throw Error('This Notebook page is no longer available.'); });
  f.choose('note-card'); await drain(); target911(f, 'n-older'); await f.inline.send();
  assert.equal(f.editor.draft.body, 'Title\nBody'); assert.equal(f.sheet.open, true);
  assert.equal(f.requests.length, 0); assert.equal(f.opened.length, 0);
  assert.match(f.get('inline-notice').textContent, /no longer available/);
});
test('911 each sheet opening resets the target to New page while retaining writing', async () => {
  const f = pencil894(); destinations911(f);
  f.choose('note-card'); await drain(); target911(f, 'n-older');
  f.sheet.close(); f.inline.pop(); f.choose('note-card'); await drain();
  assert.equal(f.get('inline-note-page').value, '');
  await f.inline.send(); assert.equal(f.requests.length, 1); assert.equal(f.requests[0].kind, 'memory.create');
});
test('911 an append answering after another opening cannot consume newer writing', async () => {
  const gate = defer(), f = pencil894(), added = destinations911(f, () => gate.promise);
  f.choose('note-card'); await drain(); target911(f, 'n-older'); const saving = f.inline.send();
  f.sheet.close(); f.inline.pop(); f.write('Later writing'); gate.resolve(); await saving;
  assert.equal(added.length, 1); assert.equal(f.requests.length, 0);
  assert.equal(f.editor.draft.body, 'Later writing'); assert.equal(f.sheet.open, true); assert.equal(f.opened.length, 0);
});
test('911 empty topic keeps only New page and a stale list cannot repaint a later opening', async () => {
  const f = pencil894(null, { popped: false }), gate = defer();
  f.inline.callbacks.notebook.pages = () => gate.promise;
  f.choose('note-card');
  assert.deepEqual(f.get('inline-note-page').children.map(option => option.textContent), ['New page']);
  f.inline.pop(); gate.resolve([{ id: 'stale', name: 'Old opening' }]); await drain();
  assert.equal(f.get('inline-note-page').hidden, true);
  assert.equal(f.inline.notePages.length, 0);
  f.inline.callbacks.notebook.pages = async () => []; f.choose('note-card'); await drain();
  assert.deepEqual(f.get('inline-note-page').children.map(option => option.textContent), ['New page']);
});
test('911 actual app connects the current topic rail and existing Notebook sheet append owner', async () => {
  const added = [], opened = [];
  const f = fixture(undefined, { NotebookSheet: class {
    appendNote(id, job) { added.push({ id, job }); }
    canDock() { return true; } holds() { return false; }
    open(id, options) { opened.push({ id, options }); }
  } });
  const view = f.api.view;
  f.api.view = async (name, args, options) => {
    const result = await view(name, args, options);
    return name === 'memory_items' ? { ...result, items: [{ id: 'p-real', title: 'Rail name' }] } : result;
  };
  f.registry.initializeInline = async () => f.p;
  await f.initialize(); await drain();
  // initialize() starts a page run without begin()'s persistent shell DOM.
  // Supply that shell-owned rail with its actual list methods and page port.
  f.runObservation('panes.things = Object.create(ThingsRail.prototype); panes.things.handles = { topic, view: pipelineView };');
  const notebook = f.owners().inline.callbacks.notebook, job = { words: 'Exact writing' };
  assert.deepEqual(JSON.parse(JSON.stringify(await notebook.pages())), [{ id: 'p-real', name: 'Rail name' }]);
  await notebook.append('p-real', job); assert.equal(added[0].id, 'p-real'); assert.ok(added[0].job === job);
  await notebook.open('p-real', { mode: 'cards', beside: true, card: 'c-target' });
  assert.equal(opened[0].id, 'p-real'); assert.equal(opened[0].options.card, 'c-target');
});

test('925 two choices use one writing field, keep caret and default to Message on every opening', () => {
  const f = pencil894();
  assert.equal(f.get('inline-kind').hidden, false);
  assert.equal(f.get('inline-kind-message').getAttribute('aria-selected'), 'true');
  const words = f.editor.draft.body, caret = f.editor.draft.caret;
  for (const kind of ['note-card', 'message']) {
    f.choose(kind); assert.equal(f.editor.draft.body, words); assert.deepEqual(f.editor.draft.caret, caret);
    assert.equal(f.get('inline-kind-' + kind).getAttribute('aria-selected'), 'true');
  }
  f.choose('note-card'); f.sheet.close(); f.inline.pop();
  assert.equal(f.get('inline-kind-message').getAttribute('aria-selected'), 'true', 'a Note chosen last time does not carry over');
  assert.equal(f.requests.length, 0);
  const html = webSource('index.html');
  assert.match(html, /id="inline-kind"[^>]*role="tablist"[^>]*aria-label="Pencil mode"/);
  assert.equal((html.match(/id="inline-kind-[^"]+"[^>]*role="tab"/g) ?? []).length, 3);
});

test('894 pencil arrows and Home/End select tabs and stop at the ends', () => {
  const f = pencil894();
  const press = (from, key, to) => {
    let stopped = false;
    const startingTab = f.get('inline-kind-' + from);
    startingTab.focus();
    startingTab.handlers.keydown({ key, preventDefault() { stopped = true; }, stopPropagation() {} });
    assert.equal(stopped, true);
    const selectedTab = f.get('inline-kind-' + to);
    assert.equal(f.document.activeElement, selectedTab);
    assert.equal(selectedTab.getAttribute('aria-selected'), 'true');
    assert.equal(selectedTab.tabIndex, 0);
    const otherTab = f.get('inline-kind-' + (to === 'message' ? 'note-card' : 'message'));
    assert.equal(otherTab.getAttribute('aria-selected'), 'false');
    assert.equal(otherTab.tabIndex, -1);
  };
  press('message', 'ArrowLeft', 'message');
  press('message', 'ArrowRight', 'note-card');
  press('note-card', 'ArrowRight', 'note-card');
  press('note-card', 'ArrowLeft', 'message');
  press('message', 'End', 'note-card');
  press('note-card', 'Home', 'message');
});

for (const kind of ['note-card']) test(`894 ${kind} sends only memory.create and opens the intended view after confirmed save`, async () => {
  const f = pencil894(); f.choose(kind);
  await f.inline.send();
  assert.equal(f.requests.length, 1);
  const request = f.requests[0];
  assert.equal(request.kind, 'memory.create'); assert.deepEqual(request.target.owner_scope, { kind: 'topic', id: 't1' });
  assert.equal(request.args.title, 'Title'); assert.equal(request.args.body, kind === 'note-card' ? '## Title\n\nBody\n' : 'Body');
  assert.deepEqual(Object.keys(request.args).sort(), ['attachments', 'body', 'references', 'title']);
  assert.equal(f.editor.draft.body, ''); assert.deepEqual(f.saved, ['']); assert.equal(f.sheet.open, false);
  assert.equal(f.opened.length, 1); assert.equal(f.opened[0].id, request.target.item_id);
  assert.equal(f.opened[0].options.mode, undefined); assert.equal(f.opened[0].options.write, 'first');
  assert.equal(f.opened[0].options.beside, true);
});

for (const kind of ['note-card']) test(`894 empty ${kind} starts Notebook page`, async () => {
  const f = pencil894(); f.write(''); f.choose(kind);
  assert.equal(f.get('inline-send').disabled, false);
  await f.inline.send(); assert.equal(f.requests.length, 1); assert.equal(f.requests[0].args.title, 'Notebook page');
  assert.equal(f.requests[0].args.body, kind === 'note-card' ? '## Notebook page\n' : '');
});

async function commandReturn1507(f) {
  const { pencilKey } = await import('../web/pencil-keys.mjs');
  const query = f.document.querySelector;
  f.document.querySelector = selector =>
    selector === 'dialog[open]:not(#new-message-sheet):not(.notebook-docked)' ? null : query(selector);
  const send = f.inline.sendFromPencil.bind(f.inline);
  let saving;
  f.inline.sendFromPencil = () => { saving = send(); };
  const field = f.inline.field;
  field.focus();
  assert.equal(pencilKey({
    key: 'Enter', metaKey: true, target: field, preventDefault() {}, stopPropagation() {},
  }, f.inline), true);
  await saving;
}

test('1507 Command-Return uses the page default and focuses the editor for an untargeted Note', async () => {
  for (const body of ['Title\nBody', '']) {
    const f = pencil894();
    f.inline.callbacks.notebook.start = () => assert.fail('Command-Return must save directly with the naming draft available');
    f.write(body); f.choose('note-card');
    await commandReturn1507(f);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].kind, 'memory.create');
    assert.equal(f.requests[0].args.title, body ? 'Title' : 'Notebook page');
    assert.equal(f.opened[0].id, f.requests[0].target.item_id);
    assert.equal(f.opened[0].options.mode, undefined);
    assert.equal(f.opened[0].options.write, 'first');
    assert.equal(f.opened[0].options.card, undefined);
  }
});
test('1507 Command-Return with an existing destination opens the added card in Cards', async () => {
  const f = pencil894(), added = destinations911(f);
  f.inline.callbacks.notebook.start = () => assert.fail('Add card must keep its selected destination');
  f.choose('note-card'); await drain(); target911(f, 'n-older');
  await commandReturn1507(f);
  assert.equal(f.requests.length, 0);
  assert.equal(added.length, 1);
  assert.equal(f.opened[0].id, 'n-older');
  assert.equal(f.opened[0].options.mode, 'cards');
  assert.equal(f.opened[0].options.card, 'c-added');
  assert.equal(f.opened[0].options.write, undefined);
});

test('894 Notebook recipient controls stay hidden; 926 image controls remain available', async () => {
  const f = pencil894(); f.editor.edit({ addressees: ['fable'], intent: 'ask' });
  f.choose('note-card'); f.inline.paintStatus();
  for (const name of ['who-chip', 'who-panel', 'writing-to']) assert.equal(f.get('inline-' + name).hidden, true, name);
  for (const name of ['plus-button', 'attachments']) assert.equal(f.get('inline-' + name).hidden, false, name);
  assert.equal(f.get('inline-send').querySelector('.send-word').textContent, 'Start page');
  f.inline.addName('warp'); f.inline.choose('tell');
  assert.deepEqual(f.editor.draft.addressees, ['fable']); assert.equal(f.editor.draft.intent, 'ask');
  assert.equal(f.inline.imagePicker, undefined); assert.equal(f.requests.length, 0);
  f.choose('message'); assert.equal(f.get('inline-who-chip').hidden, false); assert.equal(f.get('inline-plus-button').hidden, false);
});

test('894 refused creation keeps writing, message choices and the sheet, with the reason visible', async () => {
  const f = pencil894(r => ({ ...receipt894(r), status: 'rejected', error: { code: 'FORBIDDEN', message: 'This topic is read-only.' } }));
  f.choose('note-card'); await f.inline.send();
  assert.equal(f.editor.draft.body, 'Title\nBody'); assert.equal(f.sheet.open, true); assert.equal(f.opened.length, 0);
  assert.match(f.get('inline-notice').textContent, /This topic is read-only/);
});

test('894 lost answer retries the exact operation for unchanged writing and kind', async () => {
  const f = pencil894((r, n) => { if (n === 1) throw Error('offline'); return receipt894(r); });
  f.choose('note-card'); await f.inline.send();
  assert.match(f.get('inline-notice').textContent, /Choose Start page to try once more/);
  f.choose('note-card'); await f.inline.send(); assert.equal(f.requests.length, 2); assert.deepEqual(f.requests[1], f.requests[0]);
  assert.equal(f.opened.length, 1);
});

test('894 a late confirmation keeps a reopened sheet and newer writing, and offers the created page without another create', async () => {
  const d = defer(), f = pencil894(r => d.promise.then(() => receipt894(r)));
  f.choose('note-card'); const sending = f.inline.send();
  assert.equal(f.inline.field.readOnly, true); assert.equal(f.get('inline-send').disabled, true);
  await f.inline.send(); assert.equal(f.requests.length, 1);
  f.sheet.close(); f.inline.pop();
  f.editor.edit({ body: 'Newer recovered writing' }); // a recovery owner can replace writing while the DOM is disabled.
  d.resolve(); await sending;
  assert.equal(f.sheet.open, true); assert.equal(f.editor.draft.body, 'Newer recovered writing'); assert.equal(f.opened.length, 0);
  const button = f.get('inline-notice').children.find(n => n.textContent === 'Open started page'); assert.ok(button);
  await button.onclick(); assert.equal(f.requests.length, 1); assert.equal(f.opened.length, 1); assert.equal(f.editor.draft.body, 'Newer recovered writing');
});

test('894 Message retains its publication callback and never creates a Notebook page', async () => {
  const f = pencil894(); f.choose('message'); let sends = 0;
  f.inline.callbacks.send = async () => { sends++; return { status: 'confirmed' }; };
  await f.inline.send(); assert.equal(sends, 1); assert.equal(f.requests.length, 0); assert.equal(f.opened.length, 0);
});

test('894 another opening during the writing save cannot be dismissed by completion', async () => {
  const f = pencil894(), saved = defer();
  f.inline.callbacks.edit = () => saved.promise;
  f.choose('note-card'); const sending = f.inline.send();
  await new Promise(setImmediate); // create confirmed; clearing exact writing now awaits its existing save owner
  f.sheet.close(); f.inline.pop(); f.editor.edit({ body: 'Fresh words' });
  saved.resolve(); await sending;
  assert.equal(f.sheet.open, true); assert.equal(f.editor.draft.body, 'Fresh words'); assert.equal(f.opened.length, 0);
  assert.ok(f.get('inline-notice').children.find(n => n.textContent === 'Open started page'));
});

test('926 changing kind preserves the shared file reservation for the same writing', async () => {
  const f = pencil894(), calls = [];
  const files = [{}];
  f.inline.imagePicker = { token: 'pending', uploads: { cancel: id => calls.push(['cancel', id]),
    chooseFiles: (id, chosen) => calls.push(['choose', id, Array.from(chosen)]) } };
  f.choose('note-card'); await f.get('inline-image-file').onchange({ target: { files } });
  assert.deepEqual(calls, [['choose', 'pending', files]]); assert.equal(f.editor.draft.body, 'Title\nBody');
});

test('894 real app constructor wires the existing command client and bootstrap into Notebook creation', () => {
  const f = fixture(), app = webSource('app.mjs');
  const owner = app.slice(app.indexOf('  inline = new InlineComposer({'), app.indexOf('  reader = new Reader({'));
  const capability = f.runObservation('(() => { here = { conversation: false }; const topicImages = () => {}, imageBytes = () => {}, memoryAnswer = { reader_may_write: true }; ' + owner + '; return inline.callbacks.notebook; })()');
  assert.ok(capability, 'topic pencil receives Notebook creation capability');
  assert.equal(capability.api, f.api); assert.equal(capability.bootstrap, f.bootstrap); assert.equal(typeof capability.open, 'function'); assert.equal(capability.mayWrite, true);
});

test('894 a confirmation for an inactive presentation never clears writing or navigates', async () => {
  const d = defer(), f = pencil894(r => d.promise.then(() => receipt894(r)));
  f.choose('note-card'); const sending = f.inline.send(); f.registry.current = { surface: 'reader' };
  d.resolve(); await sending;
  assert.equal(f.editor.draft.body, 'Title\nBody'); assert.equal(f.opened.length, 0);
  f.registry.current = null; f.inline.show(f.p);
  const open = f.get('inline-notice').children.find(n => n.textContent === 'Open started page'); assert.ok(open);
  await open.onclick(); assert.equal(f.requests.length, 1); assert.equal(f.opened.length, 1);
});

test('894 empty Notebook starts still honor access, recovery, conflict and in-flight message preparation', async () => {
  const f = pencil894(); f.write(''); f.choose('note-card');
  for (const flag of ['adopting', 'unavailable', 'authorityRecovery', 'conflict']) {
    f.editor[flag] = true; await f.inline.send(); assert.equal(f.requests.length, 0, flag); f.editor[flag] = null;
  }
  f.editor.submissions.push({ status: 'preparing' }); await f.inline.send(); assert.equal(f.requests.length, 0);
  f.editor.submissions = []; f.registry.current = {}; await f.inline.send(); assert.equal(f.requests.length, 0);
});

test('894 a reopened unchanged draft is not consumed or closed by its earlier create', async () => {
  const d = defer(), f = pencil894(r => d.promise.then(() => receipt894(r)));
  f.choose('note-card'); const sending = f.inline.send(); f.sheet.close(); f.inline.pop();
  d.resolve(); await sending;
  assert.equal(f.sheet.open, true); assert.equal(f.editor.draft.body, 'Title\nBody'); assert.equal(f.opened.length, 0);
});

test('894 a recovered newer version in the same opening is not dismissed by an older create', async () => {
  const d = defer(), f = pencil894(r => d.promise.then(() => receipt894(r)));
  f.choose('note-card'); const sending = f.inline.send(); f.editor.edit({ body: 'Recovered newer writing' });
  d.resolve(); await sending;
  assert.equal(f.sheet.open, true); assert.equal(f.editor.draft.body, 'Recovered newer writing'); assert.equal(f.opened.length, 0);
});

test('894 openNotebook routes desktop windows, explicit docks and full-screen touch', async () => {
  const app = webSource('app.mjs');
  const body = app.slice(app.indexOf('async function openNotebook(id,'), app.indexOf('// An outcome\'s Notebook page opening'));
  const calls = [], sheet = { canDock: () => true, open: (id, options) => calls.push(['sheet', id, options]) };
  const windows = { current: () => true, desktop: { matches: true }, windows: new Map(), leaving: new Map(),
    close: () => {}, open: (id, options) => calls.push(['window', id, options]),
    openMobile: (id, options) => calls.push(['mobile', id, options]) };
  const open = new Function('notebookSheetOf', 'notebookWindowsOf', 'reader', 'notebookSheet',
    body + '\nreturn openNotebook;')(() => sheet, () => windows, null, null);
  windows.windows.set('existing', {});
  await open('existing'); assert.equal(calls[0][0], 'window');
  await open('new', { mode: 'text' }); assert.deepEqual(calls[1], ['sheet', 'new', { beside: true, mode: 'text' }]);
  sheet.canDock = () => false;
  await open('card', { mode: 'cards' }); assert.deepEqual(calls[2], ['sheet', 'card', { beside: true, mode: 'cards' }]);
  windows.desktop.matches = false;
  await open('phone', { beside: true, mode: 'text' }); assert.equal(calls[3][0], 'mobile');
});

// Build 2: the mounted owner catches folding/blur, and the actual image gate is driven.
test('894 B2 mounted radio clicks preserve writing state, caret, and focus', () => {
  const f = pencil894(); f.editor.edit({ caret: { start: 2, end: 4 } }); f.inline.drawEditor();
  for (const kind of ['note-card', 'message']) {
    f.choose(kind);
    assert.equal(f.inline.root.dataset.compose, 'writing');
    assert.equal(f.document.activeElement, f.get('inline-kind-' + kind));
    assert.equal(f.inline.field.selectionStart, 2); assert.equal(f.inline.field.selectionEnd, 4);
  }
});

test('894 B2 Message restores its label, recipients, intent and images after Note and close', () => {
  const f = pencil894(); f.editor.edit({ addressees: ['fable'], intent: 'ask' });
  const image = { selection_id: 'image', file: { name: 'kept.png' }, attempts: [], choice: 0, bytes_state: 'durable', version: 1 };
  f.inline.callbacks.uploads = () => ({ current: () => [image], running: new Map(), status: () => 'Ready' });
  for (const kind of ['note-card']) {
    f.choose(kind); f.choose('message');
    assert.equal(f.get('inline-attachments').hidden, false);
    assert.ok(f.get('inline-attachments').children.length, 'retained image is painted');
    assert.equal(f.get('send-word').textContent, 'Ask');
    assert.equal(f.get('inline-who-chip').hidden, false); assert.equal(f.get('inline-plus-button').hidden, false);
    assert.deepEqual(f.editor.draft.addressees, ['fable']); assert.equal(f.editor.draft.intent, 'ask');
    const ask = f.get('inline-intent-row').querySelectorAll('button[data-intent]').find(button => button.dataset.intent === 'ask');
    assert.ok(ask); assert.equal(ask.getAttribute('aria-pressed'), 'true'); assert.equal(ask.disabled, false);
  }
  f.choose('note-card'); f.sheet.close();
  // Closing goes back to Message (item 925): the image and the Ask intent are painted again.
  assert.equal(f.get('inline-attachments').hidden, false); assert.equal(f.get('send-word').textContent, 'Ask');
  f.inline.pop(); assert.equal(f.get('inline-attachments').hidden, false); assert.equal(f.get('send-word').textContent, 'Ask');
  f.choose('note-card'); assert.equal(f.get('inline-attachments').hidden, false); assert.equal(f.get('send-word').textContent, 'Start page');
  f.choose('message'); assert.equal(f.get('inline-attachments').hidden, false); assert.equal(f.get('send-word').textContent, 'Ask');
});

test('910 kind selector shows in the resting feed but requires explicit Notebook write access', () => {
  const f = pencil894(); f.sheet.close(); f.inline.paintStatus(); assert.equal(f.get('inline-kind').hidden, false);
  for (const permission of [false, undefined, 'true']) {
    f.inline.callbacks.notebook.mayWrite = permission; f.inline.pop();
    assert.equal(f.get('inline-kind').hidden, true); f.choose('note-card'); assert.equal(f.inline.kind, 'message'); f.sheet.close();
  }
  f.inline.callbacks.notebook.mayWrite = true; f.inline.pop(); assert.equal(f.get('inline-kind').hidden, false);
});

test('926 actual ImagePick admission serves Note and Message', () => {
  const f = pencil894(); f.inline.callbacks.images = async () => []; f.choose('message');
  assert.equal(f.inline.images.admits(), true);
  f.choose('note-card'); assert.equal(f.inline.images.admits(), true);
  f.choose('note-card'); assert.equal(f.inline.images.admits(), true);
  f.choose('message'); assert.equal(f.inline.images.admits(), true);
});

test('894 B2 late refusal reaches the reopened same editor', async () => {
  const d = defer(), f = pencil894(r => d.promise.then(() => ({ ...receipt894(r), status: 'rejected', error: { code: 'FORBIDDEN', message: 'Notebook access was removed.' } })));
  f.choose('note-card'); const sending = f.inline.send(); f.sheet.close(); f.inline.pop();
  d.resolve(); await sending;
  assert.match(f.get('inline-notice').textContent, /Notebook access was removed/); assert.equal(f.sheet.open, true);
  assert.equal(f.editor.draft.body, 'Title\nBody');
});

test('894 B2 a confirmed earlier page does not take over Start page for new writing', async () => {
  const d = defer(), f = pencil894((r, n) => n === 1 ? d.promise.then(() => receipt894(r)) : receipt894(r));
  f.choose('note-card'); const sending = f.inline.send(); f.editor.edit({ body: 'New title\nNew body' });
  d.resolve(); await sending;
  const earlier = f.get('inline-notice').children.find(n => n.textContent === 'Open started page'); assert.ok(earlier);
  await f.inline.send(); assert.equal(f.requests.length, 2); assert.equal(f.requests[1].args.title, 'New title');
  assert.notEqual(f.requests[1].operation_id, f.requests[0].operation_id); assert.equal(f.opened[0].id, f.requests[1].target.item_id);
  f.inline.show(f.p); assert.ok(f.get('inline-notice').children.find(n => n.textContent === 'Open started page'));
  await earlier.onclick(); assert.equal(f.opened[1].id, f.requests[0].target.item_id);
});

test('894 B2 uncertain earlier writing allows a new page and keeps an exact retry action', async () => {
  const f = pencil894((r, n) => { if (n === 1) throw Error('offline'); return receipt894(r); });
  f.choose('note-card'); await f.inline.send();
  f.write('New page\nDifferent words'); f.choose('note-card'); await f.inline.send();
  assert.equal(f.requests.length, 2); assert.equal(f.requests[1].args.title, 'New page');
  f.inline.show(f.p); f.inline.pop(); f.write('Writing after both attempts');
  const retry = f.get('inline-notice').children.find(n => /Retry earlier page/.test(n.textContent)); assert.ok(retry); assert.equal(retry.disabled, false);
  await retry.onclick(); assert.deepEqual(f.requests[2], f.requests[0]); assert.equal(f.opened.length, 1);
  assert.equal(f.editor.draft.body, 'Writing after both attempts'); assert.equal(f.sheet.open, true);
  assert.ok(f.get('inline-notice').children.find(n => n.textContent === 'Open started page'));
});

test('926 image storage barriers hold both Message and Note until recovery', async () => {
  const f = pencil894(); f.choose('message'); f.editor.imageStorageError = Error('image still saving'); f.inline.paintStatus();
  assert.equal(f.get('inline-send').disabled, true);
  f.choose('note-card'); assert.equal(f.get('inline-send').disabled, true);
  await f.inline.send(); assert.equal(f.requests.length, 0);
  f.editor.imageStorageError = null; f.inline.paintStatus();
  await f.inline.send(); assert.equal(f.requests.length, 1); assert.deepEqual(f.requests[0].args.attachments, []);
});

test('894 B2 kind controls occupy a full grid row in normal and retry layouts', () => {
  const css = webSource('aim.css');
  assert.match(css, /\.pencil-kinds\{[^}]*grid-area:kinds/);
  const normal = css.match(/#inline-composer\{([^}]+)\}/)?.[1]; assert.ok(normal);
  const retry = css.match(/#inline-composer:has\(>#inline-retry:not\(\[hidden\]\)\)\{([^}]+)\}/)?.[1]; assert.ok(retry);
  for (const rule of [normal, retry]) assert.match(rule, /"kinds kinds kinds kinds"/);
});

for (const kind of ['note-card']) test(`894 B2 ${kind} uses the card box first-line rule`, async () => {
  const f = pencil894(); f.write('\r\n  \r\n## A title\r\n\r\nSome words\r\n'); f.choose(kind); await f.inline.send();
  assert.equal(f.requests[0].args.title, 'A title');
  assert.equal(f.requests[0].args.body, kind === 'note-card' ? '## A title\n\nSome words\n' : 'Some words');
});

test('894 B2 page refusal reaches the line as the original error object', async () => {
  const f = pencil894(), failure = Object.assign(Error('Refused by Notebook'), { code: 'FORBIDDEN' }), notices = [];
  f.runObservation('NotebookStart.prototype').create = async () => { throw failure; };
  f.inline.notice = what => notices.push(what);
  f.choose('note-card'); await f.inline.send();
  assert.ok(notices.some(parts => Array.isArray(parts) && parts.includes(failure)));
});

test('894 B2 a failed page opening keeps its confirmed result for another Open', async () => {
  const f = pencil894(); let opens = 0;
  f.inline.callbacks.notebook.open = async () => { if (++opens === 1) throw Error('Could not open the page.'); };
  f.choose('note-card'); await f.inline.send();
  const open = f.get('inline-notice').children.find(n => n.textContent === 'Open started page'); assert.ok(open);
  assert.equal(open.disabled, false); await open.onclick(); assert.equal(opens, 2); assert.equal(f.requests.length, 1);
});

for (const retry of [false, true]) test(`894 B3 phone panels have their own row below writing and Send (${retry ? 'retry' : 'normal'})`, () => {
  const css = webSource('aim.css');
  const template = (retry
    ? css.match(/#inline-composer:has\(>#inline-retry:not\(\[hidden\]\)\)\{([^}]+)\}/)
    : css.match(/#inline-composer\{([^}]+)\}/))?.[1];
  assert.ok(template);
  const areas = template.match(/grid-template-areas:([^;}]*)/)?.[1]; assert.ok(areas);
  const rows = [...areas.matchAll(/"([^"]+)"/g)].map(match => match[1].split(/\s+/));
  const common = css.match(/\.composer>\.compose-panel\{([^}]+)\}/)?.[1]; assert.ok(common);
  const pencil = css.match(/#inline-composer>\.compose-panel\{([^}]+)\}/)?.[1] ?? '';
  // The shared phone placement is overridden by the pencil's more specific
  // rule. Interpret grid-area's row reset as well as an explicit grid-row.
  let area, row;
  for (const declaration of (common + ';' + pencil).split(';')) {
    const [property, value] = declaration.split(':').map(part => part.trim());
    if (property === 'grid-area') { area = value; row = undefined; }
    if (property === 'grid-row') row = Number(value) - 1;
  }
  const panelRow = row ?? rows.findIndex(cells => cells.includes(area));
  const writingRow = rows.findIndex(cells => cells.includes('field'));
  const sendRow = rows.findIndex(cells => cells.includes('head'));
  assert.ok(writingRow >= 0 && sendRow >= 0);
  assert.ok(panelRow > Math.max(writingRow, sendRow), `panel row ${panelRow + 1} must follow writing/Send row ${Math.max(writingRow, sendRow) + 1}`);
  assert.ok(rows[panelRow]?.every(cell => cell === area), 'panel owns a named, full-width row');
});

for (const kind of ['note-card']) test(`926 ${kind} and Message share image reservation through working uploads`, async () => {
  const f = pencil894(), reservations = [], choices = [];
  const uploads = { current: () => [], running: new Map(), status: () => 'Ready',
    reserve: presentation => { const token = { presentation }; reservations.push(token); return token; },
    choose: async (token, file) => { choices.push({ token, file }); } };
  f.inline.callbacks.uploads = () => uploads;
  const file = { name: 'fixture.png', type: 'image/png' };
  f.choose(kind); await f.inline.addImages([file]);
  assert.equal(reservations.length, 1, 'Note reserves through the upload owner');
  assert.equal(choices.length, 1, 'Note passes image bytes to the same owner');
  f.choose('message'); await f.inline.addImages([file]);
  assert.equal(reservations.length, 2); assert.equal(choices.length, 2);
  assert.equal(reservations[0].presentation, f.p);
  assert.equal(choices[0].token, reservations[0]); assert.equal(choices[0].file, file);
});

for (const permission of [false, undefined]) test(`894 B3 actual app wiring denies Notebook write when permission is ${String(permission)}`, () => {
  const f = fixture(), app = webSource('app.mjs');
  const owner = app.slice(app.indexOf('  inline = new InlineComposer({'), app.indexOf('  reader = new Reader({'));
  const memoryAnswer = JSON.stringify(permission === undefined ? {} : { reader_may_write: permission });
  const capability = f.runObservation('(() => { here = { conversation: false }; const topicImages = () => {}, imageBytes = () => {}, memoryAnswer = ' + memoryAnswer + '; ' + owner + '; return inline.callbacks.notebook; })()');
  assert.equal(capability.mayWrite, false);
  assert.equal(capability.api, f.api); assert.equal(capability.bootstrap, f.bootstrap);
});

test('894 B3 typing in Note keeps Start page and hides the To line', () => {
  const f = pencil894(); f.write(''); f.choose('note-card');
  const field = f.inline.field; field.focus(); field.value = 'x'; field.setSelectionRange(1, 1);
  assert.equal(typeof field.handlers.input, 'function');
  field.handlers.input({ inputType: 'insertText', data: 'x' });
  assert.equal(f.editor.draft.body, 'x'); assert.equal(f.saved.at(-1), 'x');
  assert.equal(f.get('inline-send').querySelector('.send-word').textContent, 'Start page');
  assert.equal(f.get('inline-writing-to').hidden, true);
});


test('925 resting composer starts on Message; a press on Note starts a new page in Cards without opening the sheet', async () => {
  const f = pencil894(undefined, { popped: false });
  assert.equal(f.sheet.open, false); assert.equal(f.inline.kind, 'message');
  assert.equal(f.get('inline-kind').hidden, false);
  assert.equal(f.get('inline-send').querySelector('.send-word').textContent, 'Send');
  f.choose('note-card');
  assert.equal(f.get('inline-send').querySelector('.send-word').textContent, 'Start page');
  await f.get('inline-send').onclick();
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].kind, 'memory.create');
  assert.equal(f.requests[0].args.body, '## Title\n\nBody\n');
  // The full-suite comparison uses this case's original name. The new page now uses its default view.
  assert.equal(f.opened.length, 1); assert.equal(f.opened[0].options.mode, undefined);
  assert.equal(f.opened[0].options.write, 'first');
  assert.equal(f.editor.draft.body, '');
});

test('910 resting selector keeps exact writing and Message still uses the existing send owner', async () => {
  const f = pencil894(undefined, { popped: false }), sent = [];
  f.inline.callbacks.send = (editor, presentation) => { sent.push({ body: editor.draft.body, presentation }); return Promise.resolve({}); };
  f.editor.edit({ caret: { start: 1, end: 4 } }); f.inline.drawEditor();
  f.choose('message'); f.choose('note-card'); f.choose('message');
  assert.equal(f.inline.field.value, 'Title\nBody'); assert.equal(f.inline.field.selectionStart, 1); assert.equal(f.inline.field.selectionEnd, 4);
  await f.inline.send(); assert.equal(sent.length, 1); assert.equal(sent[0].body, 'Title\nBody'); assert.equal(sent[0].presentation, f.p);
  assert.equal(f.requests.length, 0);
});

test('910 opening the sheet while an inline Note saves keeps the later opening and writing', async () => {
  const d = defer(), f = pencil894(r => d.promise.then(() => receipt894(r)), { popped: false });
  f.choose('note-card');
  const sending = f.inline.send(); f.inline.pop(); d.resolve(); await sending;
  assert.equal(f.sheet.open, true); assert.equal(f.editor.draft.body, 'Title\nBody'); assert.equal(f.opened.length, 0);
  assert.ok(f.get('inline-notice').children.find(n => n.textContent === 'Open started page'));
});

test('910 removed Note page cannot be selected; the title remains a screen-reader label', () => {
  const f = pencil894(); assert.equal(f.inline.chooseKind('note-page'), false); assert.equal(f.inline.kind, 'message');
  const html = webSource('index.html');
  assert.doesNotMatch(html, /id="inline-kind-note-page"/);
  assert.match(html, /<h2 id="inline-writing-title" class="sr-only">New Notebook page<\/h2>/);
  assert.match(html, /id="new-message-sheet"[^>]*aria-labelledby="inline-writing-title"/);
});

// 926: the real upload owner, with only byte storage and transport in memory.
async function imageNote926(answer, options) {
  const f = pencil894(answer, options), { Uploads } = await import('../web/uploads.mjs');
  const pin = { authority_id: 'fixture-authority', authority_epoch: 'fixture-epoch' }, bytes = new Map(), begins = new Map();
  const receipt = (request, result) => ({ ...receipt894(request), result });
  const api = {
    command: async request => { begins.set(request.target.media_id, request.args); return receipt(request, { media_id: request.target.media_id, media_revision: 1, state: 'pending' }); },
    upload: async (request, blob) => { const file = begins.get(request.target.media_id); assert.equal(blob.size, file.size_bytes);
      return receipt(request, { instance_id: 'fixture', media_id: request.target.media_id, media_revision: 2, state: 'ready', ...file, inline: true }); }
  };
  const journal = { writerId: 'fixture-926',
    capture: async (_key, _snapshot, row, entry, current) => { assert.ok(current()); bytes.set(row.id, row); entry.bytes_ref = row.id; entry.bytes_state = 'durable'; },
    readBytes: async (_key, id) => bytes.get(id),
    transition: async (_key, _snapshot, mutate, current) => { assert.ok(current()); mutate(); }
  };
  const session = { editor: f.editor, api, journal, authority: pin, snapshot: () => f.editor.snapshot(), persist: async () => {},
    envelope: (kind, operation_id, target, expected, args) => ({ v: 1, instance_id: 'fixture', kind, operation_id, target, expected, args }) };
  const registry = { sessions: new Map([[f.editor.key, session]]), runtime: { current: pin }, disposed: false,
    isCurrent: p => p === f.p, changed() {}, schedule() {}, bootstrap: { limits: { media_name_utf8_bytes: 255,
      image_bytes: 1000000, media_file_bytes: 1000000, attachment_count: 10, attachment_bytes: 10000000 } } };
  const uploads = new Uploads(session, registry); f.inline.callbacks.uploads = () => uploads;
  const file = Object.assign(new Blob(['fixture image bytes'], { type: 'image/png' }), { name: 'photo.png', lastModified: 0 });
  f.choose('note-card');
  return { ...f, uploads, file, bytes };
}
for (const close of [false, true]) test(`753 a pencil Send waits from image capture${close ? ' and closing cancels it' : ' and sends once'}`, async () => {
  const f = await imageNote926(null, { popped: true });
  f.choose('message');
  const entered = defer(), release = defer();
  const capture = f.uploads.journal.capture;
  f.uploads.journal.capture = async (...args) => {
    entered.resolve();
    await release.promise;
    return capture(...args);
  };
  const drafts = [];
  f.inline.callbacks.send = async editor => { drafts.push(structuredClone(editor.draft)); };
  f.write('');
  const pressingPaste = f.inline.field.handlers.paste({
    clipboardData: { items: [
      { kind: 'string', type: f.file.type, getAsFile: () => null },
      { kind: 'file', type: f.file.type, getAsFile: () => f.file },
    ] },
    preventDefault() {},
  });
  assert.equal(f.uploads.current().length, 1, 'the PNG string entry does not discard the real file');
  await entered.promise;
  f.inline.paintStatus();
  assert.equal(f.get('inline-send').disabled, false);
  assert.equal(f.get('inline-attachments').children[0].hasAttribute('data-needs'), false);
  const sending = f.inline.send();
  assert.equal(f.get('inline-save-state').textContent, 'Sending…');
  await f.inline.send();
  assert.deepEqual(drafts, []);
  if (close) f.sheet.close();
  release.resolve();
  await Promise.all([pressingPaste, sending]);
  assert.equal(f.get('inline-attachments').children[0].hasAttribute('data-needs'), false);
  assert.equal(drafts.length, close ? 0 : 1);
  if (!close) assert.deepEqual(drafts[0].attachments, f.editor.draft.attachments);
  assert.equal(f.editor.draft.attachments.length, 1);
});

for (const change of ['none', 'body', 'offer', 'hide', 'opening', 'failed capture']) {
  test(`1315 sending a picture from the Feed while capture is pending — ${change}`, async () => {
    const f = await imageNote926(null, { popped: false });
    f.choose('message');
    f.write('');
    f.editor.offerAddressing(['station'], 'ask');
    const release = defer(), capture = f.uploads.journal.capture, sent = [];
    f.uploads.journal.capture = async (...args) => {
      await release.promise;
      if (change === 'failed capture') throw Error('No device space');
      return capture(...args);
    };
    f.inline.callbacks.send = async editor => { sent.push(structuredClone(editor.draft)); };
    const paste = f.inline.field.handlers.paste({ clipboardData: { files: [f.file] }, preventDefault() {} });
    const sending = f.inline.send();
    assert.equal(f.inline.waitingImageSend(), true, 'the first keystroke can precede the capture task');
    assert.equal(f.inline.state().sendDisabled, true);
    await f.inline.send();
    assert.deepEqual(sent, []);
    // A late read for another tab does not change this message's recipient.
    f.inline.noteTarget = 'last-notebook-page';
    if (change === 'body') f.editor.edit({ body: 'Updated text' });
    if (change === 'offer') f.editor.offerAddressing(['someone-else'], 'tell');
    if (change === 'hide') f.inline.root.hidden = true;
    if (change === 'opening') f.inline.opening = Symbol();
    release.resolve();
    await Promise.all([paste, sending]);
    assert.equal(f.inline.waitingImageSend(), false);
    assert.equal(sent.length, change === 'none' ? 1 : 0);
    if (sent.length) {
      assert.deepEqual(sent[0].addressees, ['station']);
      assert.equal(sent[0].intent, 'ask');
      assert.equal(sent[0].attachments.length, 1);
    }
  });
}

test('1561 the first pencil shortcut can precede the upload notification repaint', async () => {
  const f = await imageNote926(), sent = [];
  f.choose('message');
  f.write('');
  f.inline.paintStatus();
  assert.equal(f.get('inline-send').disabled, true);
  f.inline.callbacks.send = async editor => { sent.push(structuredClone(editor.draft)); };
  const paste = f.inline.field.handlers.paste({ clipboardData: { files: [f.file] }, preventDefault() {} });
  assert.ok(f.inline.state().imageWork);
  assert.equal(f.get('inline-send').disabled, true, 'the button still shows the empty state');
  const sending = f.inline.sendFromPencil();
  await Promise.all([paste, sending]);
  assert.deepEqual(sent.map(draft => draft.attachments.length), [1]);
});

test('1561 a recipient offer and an already addressed draft keep every name once on attachment', async () => {
  const f = await imageNote926();
  f.editor.edit({ addressees: ['existing', 'station'] });
  // Exercise the offer/attachment boundary independently of when a surface offers names.
  Object.defineProperty(f.editor, 'offeredAddressees', { value: ['station', 'dispatcher'] });
  const upload = f.uploads.add(f.file);
  const ready = writing.imagesReadyForSend(f.editor, f.uploads.selectionWork());
  await upload;
  assert.deepEqual(f.editor.draft.addressees, ['station', 'dispatcher', 'existing']);
  assert.equal(await ready, true);
});

for (const change of ['none', 'body', 'removed', 'added', 'mode', 'step', 'close', 'cycle', 'failed', 'invalid file',
  'add and remove', 'change recipient and undo', 'unreadable paste', 'add and resend', 'readdress and resend',
  'remove and resend', 'only unreadable', 'only empty']) {
  test('1561 Reader queues one send from the first paste until both images finish — ' + change, async () => {
    const f = await imageNote926(), { editor, uploads, file } = f;
    const sent = [], gate = defer(), capture = uploads.journal.capture;
    uploads.journal.capture = async (...args) => {
      await gate.promise;
      if (change === 'failed' && args[3] === first) throw Error('Device full');
      return capture(...args);
    };
    editor.edit({ body: 'Two pictures' });
    const reader = Object.assign(Object.create(RealReader.prototype), {
      mode: 'reply', sessions: { reply: editor }, presentation: f.p, viewToken: 1,
      dialog: { open: true }, writingReadOnly: () => false, disarm() {}, notice() {}, paintStatus() {}, $: () => ({ children: [] }),
      compose: { holdSend: () => false }, names: () => [], answering: () => ({}),
      callbacks: { uploads: () => uploads, send: editor => sent.push(structuredClone(editor.draft)),
        error: error => { throw error; } },
    });
    const empty = new File([], 'empty.png', { type: 'image/png' });
    if (change.startsWith('only')) {
      const paste = reader.addImages([change === 'only empty' ? empty : null]);
      await Promise.all([paste, reader.send(false)]);
      assert.deepEqual(sent, [], 'a rejected paste cannot send only the caption');
      const [failure] = writing.imageChoices(uploads);
      assert.equal(failure.needsAttention, true);
      await uploads.remove(failure.id);
      await reader.send(false);
      assert.equal(sent.length, 1, 'removing the refusal allows sending the caption');
      return;
    }
    const paste = reader.addImages([file, change === 'invalid file' ? empty : file]);
    const [first] = uploads.current();
    assert.equal(uploads.current().length, change === 'invalid file' ? 1 : 2);
    const send = reader.send(false);
    await reader.send(false);
    assert.deepEqual(sent, []);
    if (change === 'body') editor.edit({ body: 'Later' });
    if (change === 'change recipient and undo') {
      editor.edit({ addressees: ['dispatcher'] });
      editor.edit({ addressees: [] });
    }
    if (change === 'removed') first.selected = false;
    const another = ['added', 'add and remove'].includes(change) && uploads.add(file);
    if (change === 'unreadable paste') await reader.addImages([null]);
    const extra = change === 'add and resend' && reader.addImages([file]);
    if (change === 'remove and resend') await uploads.remove(first.selection_id);
    if (change === 'readdress and resend') editor.edit({ addressees: ['dispatcher'] });
    const resend = change.endsWith('resend') && reader.send(false);
    if (change === 'add and remove') await uploads.remove(uploads.current().at(-1).selection_id);
    if (change === 'mode') ++reader.viewToken;
    if (change === 'step') reader.presentation = {};
    if (change === 'close') reader.dialog.open = false;
    if (change === 'cycle') editor.clientCycleId = 'next';
    gate.resolve();
    await Promise.all([paste, send, another, extra, resend]);
    assert.deepEqual(sent.map(draft => [draft.body, draft.attachments.length]),
      change === 'none' || resend ? [['Two pictures', change === 'remove and resend' ? 1 : extra ? 3 : 2]] : []);
    if (change === 'readdress and resend') assert.deepEqual(sent[0].addressees, ['dispatcher']);
  });
}

test('1561 a late first media.begin preserves paste order even when the second file uploads first', async () => {
  const { uploads, editor, file } = await imageNote926();
  const gate = defer(), command = uploads.api.command;
  uploads.api.command = async request => {
    if (request.args.name === file.name) await gate.promise;
    return command(request);
  };
  const first = uploads.add(file);
  const second = uploads.add(new File(['second'], 'second.png', { type: file.type }));
  const ready = writing.imagesReadyForSend(editor, uploads.selectionWork());
  await second;
  gate.resolve();
  await first;
  assert.equal(await ready, true);
  assert.deepEqual(editor.draft.attachments, uploads.current().map(entry => ({ id: entry.association.media_id })));
});

test('1315 a changed # destination cancels the picture send', async () => {
  const f = await imageNote926();
  f.editor.edit({ pencil_destination: { topicId: 'station' } });
  const upload = f.uploads.add(f.file);
  const ready = writing.imagesReadyForSend(f.editor, f.uploads.selectionWork());
  f.editor.edit({ pencil_destination: { topicId: 'elsewhere' } });
  await upload;
  assert.equal(f.editor.draft.attachments.length, 1);
  assert.equal(await ready, false);
});

test('1315 an image-only Note waits, then adds the selected card once', async () => {
  const f = await imageNote926(), added = destinations911(f);
  f.write(''); f.choose('note-card'); await drain(); target911(f, 'n-older');
  const upload = f.uploads.add(f.file);
  const sending = f.inline.send();
  assert.equal(f.inline.waitingImageSend(), true);
  await f.inline.send();
  await Promise.all([upload, sending]);
  assert.deepEqual(added.map(({ id, job }) => [id, job.attachments.length]), [['n-older', 1]]);
});

test('911 Add card receives the shared ready images and consumes them only after confirmation', async () => {
  const f = await imageNote926(), added = destinations911(f);
  await f.uploads.add(f.file); f.choose('note-card'); await drain(); target911(f, 'n-older');
  const before = structuredClone(f.editor.draft.attachments);
  await f.inline.send();
  assert.equal(added.length, 1); assert.deepEqual(added[0].job.attachments, before);
  assert.equal(added[0].job.images.length, 1); assert.ok(added[0].job.cardWords.includes(`](attachment:${before[0].id})`));
  assert.equal(f.requests.length, 0); assert.equal(f.editor.draft.body, '');
  assert.equal(currentImages(f.editor).length, 0); assert.equal(f.opened[0].id, 'n-older');
});
test('911 refused Add card keeps the shared ready images and words', async () => {
  const f = await imageNote926(); destinations911(f, async () => { throw Error('This page was deleted.'); });
  await f.uploads.add(f.file); f.choose('note-card'); await drain(); target911(f, 'n-older');
  const before = structuredClone(f.editor.draft);
  await f.inline.send();
  assert.deepEqual(f.editor.draft, before); assert.equal(currentImages(f.editor).length, 1);
  assert.equal(f.requests.length, 0); assert.equal(f.opened.length, 0);
  assert.match(f.get('inline-notice').textContent, /deleted/);
});

for (const popped of [false, true]) test(`926 Note paste creates the first card with its image (${popped ? 'sheet' : 'feed'})`, async () => {
  const f = await imageNote926(null, { popped });
  assert.equal(f.get('inline-plus-button').hidden, false);
  assert.equal(f.get('inline-attachments').hidden, false);
  let prevented = false;
  await f.inline.field.handlers.paste({ clipboardData: { items: [{ kind: 'file', type: f.file.type, getAsFile: () => f.file }] }, preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(f.uploads.current().length, 1);
  const media = f.editor.draft.attachments[0].id;
  f.write('First card\nWords\n\n## Another card\nOther words'); await f.inline.send();
  assert.equal(f.requests.length, 1); assert.deepEqual(f.requests[0].args.attachments, [{ id: media }]);
  const { parseDeck, cardImages } = await import('../web/deck.mjs');
  const cards = parseDeck(f.requests[0].args.body).cards;
  assert.equal(cards.length, 2); assert.equal(cards[0].title, 'First card');
  assert.deepEqual(cardImages(cards[0].words).images.map(image => image.id), [media]);
  assert.deepEqual(cardImages(cards[1].words).images, []);
  assert.equal(f.opened[0].options.mode, undefined); assert.equal(f.opened[0].options.write, 'first');
  assert.equal(f.editor.draft.body, ''); assert.deepEqual(f.editor.draft.attachments, []); assert.equal(f.uploads.current().length, 0);
});

test('926 a refused Note start keeps exact words and ready image selections', async () => {
  const f = await imageNote926(request => ({ ...receipt894(request), status: 'rejected', error: { code: 'FORBIDDEN', message: 'This topic is read-only.' } }));
  await f.uploads.add(f.file); const images = structuredClone(f.editor.draft.attachments);
  await f.inline.send();
  assert.deepEqual(f.requests[0].args.attachments, images);
  assert.equal(f.editor.draft.body, 'Title\nBody'); assert.deepEqual(f.editor.draft.attachments, images);
  assert.equal(f.uploads.current().length, 1); assert.equal(f.sheet.open, true);
  assert.match(f.get('inline-notice').textContent, /read-only/);
});

test('926 pending image bytes hold Start page until the shared upload barrier clears', async () => {
  const f = await imageNote926(); await f.uploads.add(f.file, { start: false });
  f.inline.paintStatus(); await f.inline.send();
  assert.equal(f.requests.length, 0); assert.equal(f.get('inline-send').disabled, true);
  assert.equal(f.uploads.current().length, 1); assert.equal(f.editor.draft.body, 'Title\nBody');
});

for (const kind of ['note-card', 'message']) test(`926 ${kind} drop and file choice share the actual image owner`, async () => {
  const f = await imageNote926(); f.choose(kind);
  let prevented = 0;
  assert.equal(typeof f.inline.field.handlers.drop, 'function');
  await f.inline.field.handlers.drop({ dataTransfer: { files: [f.file] }, preventDefault() { prevented++; } });
  assert.equal(prevented, 1); assert.equal(f.uploads.current().length, 1);
  f.inline.chooseFile(); assert.ok(f.inline.imagePicker);
  await f.get('inline-image-file').onchange({ target: { files: [f.file] } });
  assert.equal(f.uploads.current().length, 2); assert.equal(f.editor.draft.attachments.length, 2);
  const first = f.uploads.current()[0].selection_id;
  await f.uploads.remove(first); f.inline.paintStatus();
  assert.equal(f.editor.draft.attachments.length, 1); assert.equal(f.uploads.current().length, 1);
});

test('926 lost creation retries the identical image envelope and confirms only once', async () => {
  const f = await imageNote926((request, n) => { if (n === 1) throw Error('connection lost'); return receipt894(request); });
  await f.uploads.add(f.file); const images = structuredClone(f.editor.draft.attachments);
  await f.inline.send(); assert.equal(f.uploads.current().length, 1); assert.deepEqual(f.editor.draft.attachments, images);
  await f.inline.send(); assert.equal(f.requests.length, 2); assert.deepEqual(f.requests[1], f.requests[0]);
  assert.equal(f.opened.length, 1); assert.equal(f.uploads.current().length, 0);
});

test('926 an older creation cannot consume a newer image whose capture changed no text version', async () => {
  const gate = defer(), f = await imageNote926(request => gate.promise.then(() => receipt894(request)));
  await f.uploads.add(f.file); const sending = f.inline.send(), version = f.editor.localVersion;
  await f.uploads.add(f.file, { start: false }); // A recovered/new selection; capture itself does not edit the draft.
  assert.equal(f.editor.localVersion, version); assert.equal(f.uploads.current().length, 2);
  gate.resolve(); await sending;
  assert.equal(f.editor.draft.body, 'Title\nBody'); assert.equal(f.uploads.current().length, 2);
  assert.equal(f.opened.length, 0); assert.equal(f.sheet.open, true);
});

test('926 an image cleanup persistence wait cannot dismiss newer writing', async () => {
  const f = await imageNote926(); await f.uploads.add(f.file);
  const gate = defer(), entered = defer(), transition = f.uploads.journal.transition;
  f.uploads.journal.transition = async (...args) => { await transition(...args); entered.resolve(); await gate.promise; };
  const sending = f.inline.send(); await entered.promise;
  f.editor.edit({ body: 'Newer writing after the journal mutation' });
  gate.resolve(); await sending;
  assert.equal(f.editor.draft.body, 'Newer writing after the journal mutation');
  assert.equal(f.sheet.open, true); assert.equal(f.opened.length, 0);
});

test('926 first-card images survive the actual Text projection and an unfinished code fence', async () => {
  const f = await imageNote926(); await f.uploads.add(f.file);
  const media = f.editor.draft.attachments[0].id;
  f.write('Code example\n```js\nconst kept = true;'); await f.inline.send();
  const { parseDeck, cardImages } = await import('../web/deck.mjs');
  const { CardTextProjection } = await import('../web/notebook-card-text.mjs');
  const projection = new CardTextProjection(), body = f.requests[0].args.body;
  projection.show(body, body);
  assert.match(projection.text, new RegExp('attachment:' + media));
  assert.deepEqual(cardImages(parseDeck(projection.text).cards[0].words).images.map(image => image.id), [media]);
  assert.equal(projection.edit(projection.text, null), body);
});

test('926 changed writing before the image journal mutation keeps every selection', async () => {
  const f = await imageNote926(); await f.uploads.add(f.file);
  const before = structuredClone(f.editor.draft.attachments), entered = defer(), gate = defer(), transition = f.uploads.journal.transition;
  f.uploads.journal.transition = async (...args) => { entered.resolve(); await gate.promise; return transition(...args); };
  const sending = f.inline.send(); await entered.promise;
  f.editor.edit({ body: 'Recovered while cleanup waits' }); gate.resolve(); await sending;
  assert.equal(f.editor.draft.body, 'Recovered while cleanup waits');
  assert.deepEqual(f.editor.draft.attachments, before); assert.equal(f.uploads.current().length, 1);
  assert.equal(f.sheet.open, true); assert.equal(f.opened.length, 0);
});

// Item 891 uses the actual app, withdrawal, grouping and stack painters. Only
// the transport, registry persistence and DOM are in memory; source records
// remain available even when this viewer's visible projection omits a row.
const content891 = node => typeof node === 'string' ? node : String(node?.textContent ?? '') + (node?.children ?? []).map(content891).join('');
const withdrawn891 = { by: 'fixture-person', at_ms: TODAY, revision: 1 };
const ask891 = (more = {}) => ({ id: 'q891', seq: 1, author_id: 'fixture-person', author_kind: 'human',
  intent: 'ask', body: 'WITHDRAWN QUESTION WORDS', go_ahead: true, addressees: ['dan'], withdrawal: withdrawn891, ...more });
const reply891 = (id = 'r891', seq = 2, more = {}) => ({ id, seq, author_id: 'dan', author_kind: 'human',
  intent: 'tell', body: 'Authored reply survives', reply_to: 'q891', reply_to_author: 'fixture-person', reply_to_excerpt: 'WITHDRAWN QUESTION WORDS', ...more });
async function questionPage891(items, { viewer = 'fixture-person', heads = [], href = 'https://fixture/?topic=t1' } = {}) {
  const f = fixture(href, { history: { state: null, replaceState() {} } }), reads = [], opens = [];
  fixtureActorNames(f, [['fixture-person', 'human'], ['dan', 'human'], ['agent-a', 'agent']]);
  // The generic inline fake maps named page lookups by id. These message
  // checks need real descendant class lookups, including a genuinely absent
  // withdrawal marker; no product painter or eligibility decision is mocked.
  const create = f.document.createElement.bind(f.document);
  f.document.createElement = tag => {
    const element = create(tag), query = element.querySelector.bind(element);
    element.querySelector = selector => /^\.[\w-]+$/.test(selector)
      ? walk(element).find(child => child.classList?.contains(selector.slice(1))) ?? null : query(selector);
    return element;
  };
  f.runObservation('window.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} }');
  f.bootstrap.actor = viewer;
  Object.assign(f.bootstrap.authority, { authority_id: 'a1', authority_epoch: 'e1' });
  f.registry.generation = 1;
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  f.reader.dialog = { open: false };
  Object.assign(f.views, { messages: new Map(items.map(item => [item.id, { topic_id: 't1', sent_ms: null, reply_to: null, unread: false, ...structuredClone(item) }])), memory: new Map(), olderCursor: null, memoryCursor: null, newest: Math.max(0, ...items.map(item => item.seq)) });
  const sources = new Map([...f.views.messages, ...heads.map(item => [item.id, { topic_id: 't1', sent_ms: null, unread: false, ...structuredClone(item) }])]);
  f.views.messagesPage = () => f.paintViews('messages');
  const view = f.api.view;
  f.api.view = async (name, args, options) => {
    reads.push([name, structuredClone(args)]);
    if (name === 'source') {
      const item = sources.get((args.source_ref ?? args).id);
      return { instance_id: 'fixture', source_ref: args.source_ref ?? args, topic_id: 't1', attachments: [], ...structuredClone(item), author: item?.author_id };
    }
    if (name === 'topic_messages') return { instance_id: 'fixture', items: (args.message_ids ?? []).map(id => structuredClone(sources.get(id))).filter(Boolean), next_cursor: null };
    return view(name, args, options);
  };
  f.registry.open = async (ref, options) => {
    const source = checkedView(await f.api.view('source', { source_ref: ref }), 'fixture');
    const p = { token: f.registry.generation, source, editors: { reply: f.editor }, mode: 'reply' };
    opens.push({ ref, options, p }); f.registry.current = p;
    Object.assign(f.reader, { presentation: p, source }); f.reader.dialog.open = true;
    return p;
  };
  await f.initialize(); for (let i = 0; i < 6; i++) await settle();
  const state = () => f.runObservation("stackState($('messages'))");
  const ids = () => Array.from(state().stacks, stack => [stack.head.id, ...stack.replies.map(item => item.id)]);
  const visible = id => {
    let entry = entryIn(f, id);
    if (!entry || !f.get('messages').contains(entry)) return false;
    while (entry && entry !== f.get('messages')) { if (entry.hidden) return false; entry = entry.parentElement; }
    return true;
  };
  const text = node => !node || node.hidden ? '' : [typeof node === 'string' ? node : node.textContent ?? '', ...(node.children ?? []).map(text)].join(' ');
  const words = () => text(f.get('messages'));
  const arrange = () => f.runObservation('stackMessages()');
  return { f, sources, reads, opens, state, ids, visible, words, arrange };
}

test('891 own withdrawn root leaves feed and dossier projection but retains its exact record', async () => {
  const p = await questionPage891([ask891()]);
  assert.deepEqual(p.ids(), [], 'the withdrawn question supplies no head, tab or row');
  assert.equal(p.visible('q891'), false); assert.doesNotMatch(p.words(), /WITHDRAWN QUESTION WORDS/);
  assert.equal(p.f.views.messages.get('q891').body, 'WITHDRAWN QUESTION WORDS');
  p.arrange(); assert.deepEqual(p.ids(), [], 'a second arrangement cannot admit the retained record');
});

test('891 other viewer keeps withdrawn question and cue with no answer action', async () => {
  const p = await questionPage891([ask891()], { viewer: 'dan' });
  assert.deepEqual(p.ids(), [['q891']]); assert.equal(p.visible('q891'), true);
  assert.match(p.words(), /WITHDRAWN QUESTION WORDS/); assert.match(p.words(), /Question withdrawn/);
  assert.equal(p.f.runObservation("mayAnswer(views.messages.get('q891'), bootstrap.actor, bootstrap.actor_kind)"), false);
});

test('891 unwithdrawn own asks and nonquestions are not hidden by the author rule', async () => {
  const p = await questionPage891([ask891({ withdrawal: null }), ask891({ id: 'tell891', seq: 2, intent: 'tell' })]);
  assert.deepEqual(p.ids(), [['tell891'], ['q891']]); assert.equal(p.visible('q891'), true); assert.equal(p.visible('tell891'), true);
});

test('891 replies survive hidden root with neutral tab, author cue and unchanged authored quotation', async () => {
  const p = await questionPage891([ask891(), reply891('r891', 2, { body: 'I explicitly quote WITHDRAWN QUESTION WORDS.' })]);
  assert.deepEqual(p.ids(), [['r891']]); assert.equal(p.visible('q891'), false); assert.equal(p.visible('r891'), true);
  const folder = entryIn(p.f, 'r891').closest('.reply-stack');
  assert.equal(folder.querySelector(':scope > .stack-header')?.querySelector(':scope > .stack-head')?.querySelector('.stack-name')?.textContent
    ?? walk(folder).find(node => node.classList?.contains('stack-name'))?.textContent, 'Dossier');
  assert.equal(content891(entryIn(p.f, 'r891').querySelector(':scope > .message-reply-to')), 'Replying to fixture-person');
  assert.equal(content891(entryIn(p.f, 'r891').querySelector(':scope > .message-preview')), 'I explicitly quote WITHDRAWN QUESTION WORDS.');
  assert.equal(p.state().stacks[0].dossier, 'q891');
});

for (const minted of [false, true]) test(`891 ${minted ? 'minted' : 'explicit'} dossier name and independent cover survive for own and other viewers`, async () => {
  const cover = { stands: 'Independent dossier state', waiting: [], owner: 'fixture-person', payload: null };
  const root = ask891({ acts: { name: { text: 'Independent name', minted, by: 'agent-a' }, cover, starred: true } });
  for (const viewer of ['fixture-person', 'dan']) {
    const p = await questionPage891([root, reply891()], { viewer });
    assert.match(p.words(), /Independent name/); assert.match(p.words(), /Independent dossier state/);
    assert.equal(/Named by/.test(p.words()), minted);
    assert.equal(p.state().starred.has('q891'), true, 'hiding a row does not remove a dossier star');
    assert.match(p.words(), /★/, 'the title bar still marks that dossier star');
    assert.deepEqual(p.ids(), [viewer === 'fixture-person' ? ['r891'] : ['q891', 'r891']]);
  }
});

test('891 nested withdrawn ask keeps descendant ancestry and original dossier order across arrangements', async () => {
  const p = await questionPage891([
    { id: 'root891', seq: 1, author_id: 'dan', body: 'Visible ancestor' },
    ask891({ seq: 3, reply_to: 'root891' }), reply891('r891', 4),
    { id: 'separate891', seq: 2, author_id: 'dan', body: 'Separate dossier' },
  ]);
  assert.deepEqual(p.ids(), [['root891', 'r891'], ['separate891']]);
  p.arrange(); p.arrange(); assert.deepEqual(p.ids(), [['root891', 'r891'], ['separate891']]);
  assert.doesNotMatch(p.words(), /WITHDRAWN QUESTION WORDS/);
});

test('891 fold, Earlier and Only new cannot restore a hidden question while replies remain', async () => {
  const p = await questionPage891([ask891({ acts: { folded: true, starred: true } }), ...Array.from({ length: 10 }, (_, n) => reply891('reply' + n, n + 2, { unread: true }))]);
  const expected = Array.from({ length: 10 }, (_, n) => 'reply' + n);
  for (const level of ['folded', 'open']) for (const only of [false, true]) {
    const s = p.state(), id = s.stacks[0].id; s.levels.set(id, level); s.earlier.add(id); s.only = only ? item => item.unread === true : null; p.arrange();
    assert.deepEqual(p.ids(), [expected]); assert.equal(p.visible('q891'), false); assert.doesNotMatch(p.words(), /WITHDRAWN QUESTION WORDS/);
  }
});

test('450 a refreshed topic keeps the Reader request but an observed Unsend fences its source', async () => {
  const f = fixture(), opened = defer(), options = defer();
  const ref = { kind: 'message', id: 'm450' }, source = { source_ref: ref };
  f.reader.showAdmittedSource = () => assert.fail('only the source owner can choose when to show the body');
  f.registry.open = (_ref, request) => { options.resolve(request); return opened.promise; };
  const pending = f.openSource(ref, f.get('main'));
  const request = await options.promise;
  assert.equal(request.currentSource(source), true);
  f.inject({ ...f, freshness: f.fresh, topic: { ...f.topic, title: 'New title after a poll' } });
  assert.equal(request.currentSource(source), true);
  f.views.removals = new Map([[ref.id, { kind: 'unsent' }]]);
  assert.equal(request.currentSource(source), false);
  assert.equal(request.currentSource(), true, 'a denial can still keep the private draft reachable');
  opened.resolve(null);
  await pending;
});

const sourcePosition891 = { root_id: 'q891', order_key: 100, order_tie: 1, at: { acts: 0, messages: 8 }, name: null, cover: null };
for (const keepEntry of [false, true]) test(`695 opens the withdrawn star learned during window restoration (entry kept: ${keepEntry})`, async () => {
  const p = await questionPage891([ask891({ withdrawal: null, stack_position: sourcePosition891 })]);
  const { f } = p;
  f.runObservation(`messageWindows = {
    async restoreForLanding(id) {
      await Promise.resolve();
      views.messages.get(id).withdrawal = { by: bootstrap.actor, revision: 1 };
      if (!${keepEntry}) {
        messageEntries.delete(id);
        stackFeed.landingEntry = () => null;
      }
    }
  }`);
  assert.equal(await f.runObservation("landOnMessage('q891', { exact: true, cardOnly: true, starRoot: 'q891' })"), true);
  assert.deepEqual(p.opens.map(open => open.ref.id), ['q891']);
});

test('448 a drawn outline jump keeps its stack and confirms uncertain targets with the anchored page', async () => {
  const root = 'root448', reply = 'reply448', position = { ...sourcePosition891, root_id: root };
  const p = await questionPage891([
    { id: root, seq: 1, author_id: 'dan', body: 'Starred dossier', stack_position: position },
    { id: reply, seq: 2, author_id: 'dan', body: 'An unread reply', reply_to: root, unread: true, stack_position: position },
  ]);
  const { f } = p, anchored = [];
  Object.assign(f.fresh, { enabled: true, stopped: false, dirty: new Map(), actorCheckpoint: { after_seq: 0 },
    hasUnclassifiedContent: Freshness.prototype.hasUnclassifiedContent });
  const view = f.api.view;
  f.api.view = async (name, args, options) => {
    if (name !== 'topic_messages' || args.dossier_id !== root) return view(name, args, options);
    anchored.push(structuredClone(args));
    return { instance_id: 'fixture', items: [...p.sources.values()], next_cursor: null };
  };
  f.views.messagesPage = () => true;
  const jump = () => f.runObservation(`landOnMessage('${root}', { dossier: true, drawnStarredDossier: () => true })`);
  for (let repeat = 0; repeat < 2; repeat++) {
    assert.equal(await jump(), true);
    assert.equal(f.document.activeElement?.dataset.id, root);
    assert.deepEqual(p.ids(), [[root, reply]]);
    assert.equal(f.views.messages.get(reply).unread, true);
  }
  assert.deepEqual(anchored, [], 'the current visible root lands with no dossier read');
  const request = { topic_id: 't1', limit: 30, dossier_id: root, exchange_layout: true };
  for (const freshness of [
    { dirty: new Map([['dossier_move', { version: 1 }]]) },
    { stopped: true },
    { enabled: false },
    { failures: 1 },
  ]) {
    Object.assign(f.fresh, { enabled: true, stopped: false, failures: 0, dirty: new Map() }, freshness);
    assert.equal(await jump(), true);
    assert.deepEqual(anchored.splice(0), [request]);
  }
});

test('448 a star clicked before either scope classifies an announced move uses the anchored read', async () => {
  const root = 'root448-live', position = { ...sourcePosition891, root_id: root };
  const p = await questionPage891([{ id: root, seq: 1, author_id: 'dan', body: 'Starred dossier', stack_position: position }]);
  const { f } = p, reads = [], topicPage = defer(), actorPage = defer(), enteredActor = defer();
  const enteredRefresh = defer(), refreshMove = defer();
  const admission = { version: 1, header: 'X-AIM-Read-Class',
    foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
    background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } };
  const authority = { authority_id: 'a', authority_epoch: 'e' };
  const boot = { ...f.bootstrap, authority, transport: { read_admission: admission } };
  const topicScope = { kind: 'topic', id: f.topic.id }, actorScope = { kind: 'actor', id: boot.actor };
  const cursor = (scope, seq) => ({ v: 1, kind: 'checkpoint', instance_id: boot.instance_id,
    actor_id: boot.actor, ...authority, scope, after_seq: seq });
  const response = (scope, items) => ({ instance_id: boot.instance_id, scope, items, baseline: false,
    has_more: false, continuation: null, checkpoint: cursor(scope, 4011),
    covered_versions: scope.kind === 'actor' ? {} : { topic: 1, notebook: 0 } });
  const stream = { seq: 1000, connected: true, browserVersions: { content: 1000, reading: 0 } };
  const freshness = new Freshness({ bootstrap: boot, topicId: f.topic.id, live: stream,
    checkpoint: cursor(topicScope, 4010), actorCheckpoint: cursor(actorScope, 4010),
    api: { view: (_name, args) => {
      if (args.scope.kind === 'topic') return topicPage.promise;
      enteredActor.resolve();
      return actorPage.promise;
    } },
    read: action => action({}), keys: () => [],
    refresh: async () => { enteredRefresh.resolve(); return refreshMove.promise; },
    timers: { setTimeout: () => 0, clearTimeout() {} },
  });
  f.inject({ ...f, freshness });
  const view = f.api.view;
  f.api.view = async (name, args, options) => {
    if (name !== 'topic_messages' || args.dossier_id !== root) return view(name, args, options);
    reads.push(args.dossier_id);
    return { instance_id: boot.instance_id, items: [], next_cursor: null };
  };
  const jump = () => f.runObservation(`landOnMessage('${root}', { dossier: true, drawnStarredDossier: () => true })`);
  assert.equal(await jump(), true);
  assert.deepEqual(reads, []);
  f.get('main').focus();
  stream.seq = stream.browserVersions.content = 1001;
  const pending = freshness.request({ contentChanged: true });
  const unfocused = async () => {
    await assert.rejects(jump(), /dossier could not be confirmed/);
    assert.equal(f.document.activeElement, f.get('main'));
  };
  await unfocused();
  topicPage.resolve(response(topicScope, []));
  await Promise.race([enteredActor.promise, pending.then(() => assert.fail('the actor change read never started'))]);
  await unfocused();
  actorPage.resolve(response(actorScope, [{ resource_kind: 'dossier_move', resource_id: f.topic.id, version: 1, seq: 4011 }]));
  await Promise.race([enteredRefresh.promise, pending.then(() => assert.fail('the dossier move was not classified'))]);
  assert.ok(freshness.dirty.has('dossier_move'), 'the classified move still requires reconciliation');
  await unfocused();
  assert.deepEqual(reads, [root, root, root]);
  refreshMove.resolve(true);
  await pending;
  stream.seq = stream.browserVersions.reading = 1002;
  assert.equal(await jump(), true, 'reading-only commits do not suspend a settled root');
  assert.deepEqual(reads, [root, root, root]);
  f.get('main').focus();
  freshness.checkpoint = cursor(topicScope, 4012);
  await unfocused();
  freshness.actorCheckpoint = cursor(actorScope, 4012);
  assert.equal(await jump(), true, 'polling can safely reuse only after the actor scope catches up');
  assert.deepEqual(reads, [root, root, root, root]);
  freshness.dispose();
});

test('891 supplemental withdrawn root never promotes back into head or generated reply excerpt', async () => {
  const p = await questionPage891([reply891('r891', 8, { stack_position: sourcePosition891 })], { heads: [ask891({ stack_position: sourcePosition891 })] });
  assert.ok(p.reads.some(([name, args]) => name === 'topic_messages' && args.message_ids?.includes('q891')));
  assert.equal(p.f.views.messages.has('q891'), false, 'source head does not enter loaded page or frontier');
  assert.deepEqual(p.ids(), [['r891']]); assert.doesNotMatch(p.words(), /WITHDRAWN QUESTION WORDS/);
  assert.equal(p.f.runObservation("dossierHeads.records.get('q891').item.body"), 'WITHDRAWN QUESTION WORDS');
});

test('891 scoped withdrawal refresh reaches cached-only root and suppresses its existing reply excerpt', async () => {
  const p = await questionPage891([reply891('r891', 8, { stack_position: sourcePosition891 })], { heads: [ask891({ withdrawal: null, stack_position: sourcePosition891 })] });
  assert.deepEqual(p.ids(), [['q891', 'r891']]);
  const reads = [];
  const answer = await p.f.fresh.options.refresh('withdrawal:q891', 1, async (name, args) => {
    reads.push([name, args.id]); return { instance_id: 'fixture', withdrawal: withdrawn891 };
  }, () => true);
  assert.equal(answer, true); assert.deepEqual(reads, [['source', 'q891']]);
  assert.deepEqual(p.ids(), [['r891']]); assert.doesNotMatch(p.words(), /WITHDRAWN QUESTION WORDS/);
  assert.equal(p.f.views.messages.has('q891'), false);
});

test('54 an off-page withdrawal updates the echo using the existing actor event', async () => {
  const root = { id: 'root54', seq: 1, author_id: 'dan', body: 'Dossier root' };
  const position = { ...sourcePosition891, root_id: root.id };
  const reply = reply891('reply54', 8, { reply_to: 'offpage54', stack_position: position,
    reply_to_author_kind: 'human', reply_to_sent_ms: TODAY, reply_to_withdrawn: false, reply_to_excerpt: 'Original off-page words' });
  const p = await questionPage891([{ ...root, stack_position: position }, reply]);
  const echo = () => walk(p.f.get('messages')).find(node => node.classList?.contains('reply-echo'));
  assert.equal(p.f.views.messages.has('offpage54'), false);
  assert.equal(echo().querySelector('.reply-echo-excerpt').dataset.words, 'Original off-page words');
  const read = () => assert.fail('A known off-page reply context should update without a read');
  const answer = await p.f.fresh.options.refresh('withdrawal:offpage54', 1, read, () => true);
  assert.equal(answer, true);
  assert.equal(p.f.views.messages.get(reply.id).reply_to_withdrawn, true);
  assert.equal(echo().querySelector('.reply-echo-excerpt').dataset.words, '');
  assert.match(echo().querySelector('.reply-echo-detail').dataset.words, /withdrawn/);
});

test('891 committed withdrawal updates same Reader but preserves writing and removes visible ask only after success', async () => {
  const p = await questionPage891([ask891({ withdrawal: null }), reply891()]);
  await p.f.openSource({ kind: 'message', id: 'q891' }, entryIn(p.f, 'q891'));
  const shown = p.f.registry.current, kept = p.f.editor.draft.body, gate = defer();
  p.f.api.command = async request => { assert.equal(request.kind, 'message.withdraw'); return gate.promise; };
  const pending = p.f.runObservation("withdrawals.withdraw(views.messages.get('q891'))");
  assert.deepEqual(p.ids(), [['q891', 'r891']], 'in-flight command does not hide a question');
  gate.resolve({ recorded: true, status: 'committed', result: { message_id: 'q891', withdrawal: withdrawn891 } });
  await pending; await settle();
  assert.deepEqual(p.ids(), [['r891']]); assert.doesNotMatch(p.words(), /WITHDRAWN QUESTION WORDS/);
  assert.equal(p.f.registry.current, shown); assert.equal(p.f.reader.source, shown.source);
  assert.deepEqual(shown.source.withdrawal, withdrawn891); assert.equal(p.f.editor.draft.body, kept);
});

test('891 refused withdrawal leaves question and generated reply excerpt visible', async () => {
  const p = await questionPage891([ask891({ withdrawal: null }), reply891()]);
  p.f.api.command = async () => ({ recorded: true, status: 'refused', error: { message: 'Ask cannot be withdrawn' } });
  assert.equal(await p.f.runObservation("withdrawals.withdraw(views.messages.get('q891'))"), null);
  assert.deepEqual(p.ids(), [['q891', 'r891']]); assert.match(p.words(), /WITHDRAWN QUESTION WORDS/);
  assert.equal(p.f.views.messages.get('q891').withdrawal, null);
});

test('891 direct message link opens exact hidden question in Reader without putting it back in feed', async () => {
  const p = await questionPage891([ask891(), reply891()], { href: 'https://fixture/?topic=t1&message=q891' });
  assert.equal(p.opens.length, 1); assert.equal(p.f.reader.dialog.open, true);
  assert.equal(p.f.reader.source.source_ref.id, 'q891'); assert.equal(p.f.reader.source.body, 'WITHDRAWN QUESTION WORDS');
  assert.deepEqual(p.f.reader.source.withdrawal, withdrawn891);
  assert.deepEqual(p.ids(), [['r891']]); assert.equal(p.visible('q891'), false);
});

test('891 other viewers and unknown parents keep generated context, independent of author bodies', async () => {
  const p = await questionPage891([ask891(), reply891()], { viewer: 'dan' });
  assert.equal(content891(entryIn(p.f, 'r891').querySelector(':scope > .message-reply-to')), 'Replying to fixture-person: WITHDRAWN QUESTION WORDS');
  const unknown = await questionPage891([reply891()]);
  assert.equal(content891(entryIn(unknown.f, 'r891').querySelector(':scope > .message-reply-to')), 'Replying to fixture-person: WITHDRAWN QUESTION WORDS');
});

test('891 late loaded parent and actual edit repaint keep only the reply author cue', async () => {
  const p = await questionPage891([reply891()]);
  assert.match(content891(entryIn(p.f, 'r891').querySelector(':scope > .message-reply-to')), /WITHDRAWN QUESTION WORDS/);
  p.f.views.messages.set('q891', { topic_id: 't1', ...ask891() });
  p.f.paintViews('messages');
  assert.equal(content891(entryIn(p.f, 'r891').querySelector(':scope > .message-reply-to')), 'Replying to fixture-person');
  const reply = p.f.views.messages.get('r891'); reply.body = 'Revised authored words'; reply.revision = 2;
  p.f.runObservation("repaintEdited(['r891'], [])");
  assert.equal(content891(entryIn(p.f, 'r891').querySelector(':scope > .message-reply-to')), 'Replying to fixture-person');
  assert.equal(content891(entryIn(p.f, 'r891').querySelector(':scope > .message-preview')), 'Revised authored words');
  assert.deepEqual(p.ids(), [['r891']]);
});

test('891 joined descendants keep canonical grouping and original explicit position with hidden root', async () => {
  const position = { ...sourcePosition891, order_key: 40, order_tie: 1, name: { text: 'Position name' }, cover: { stands: 'Position cover', waiting: [], payload: null } };
  const p = await questionPage891([
    ask891({ stack_position: position, acts: { name: position.name, cover: position.cover } }), reply891('r891', 2, { stack_position: position }),
    { id: 'joined891', seq: 3, author_id: 'dan', body: 'Joined content', acts: { joined: { into: 'q891', by: 'dan', at_ms: TODAY } }, stack_position: position },
    { id: 'joined-reply891', seq: 4, author_id: 'dan', body: 'Joined descendant', reply_to: 'joined891', stack_position: position },
    { id: 'above891', seq: 5, author_id: 'dan', body: 'Above by position', stack_position: { ...position, root_id: 'above891', order_key: 90 } },
  ]);
  assert.deepEqual(p.ids(), [['above891'], ['r891', 'joined891', 'joined-reply891']]);
  assert.equal(p.state().stacks[1].orderKey, 40); assert.equal(p.state().stacks[1].dossier, 'q891');
  assert.match(p.words(), /Position name/); assert.match(p.words(), /Position cover/);
  p.arrange(); assert.deepEqual(p.ids(), [['above891'], ['r891', 'joined891', 'joined-reply891']]);
});

test('891 stale withdrawal answer cannot hide or mutate cached source', async () => {
  const p = await questionPage891([reply891('r891', 8, { stack_position: sourcePosition891 })], { heads: [ask891({ withdrawal: null, stack_position: sourcePosition891 })] });
  let current = true; const gate = defer(), read = [];
  const pending = p.f.fresh.options.refresh('withdrawal:q891', 1, async (name, args) => { read.push([name, args.id]); return gate.promise; }, () => current);
  current = false; gate.resolve({ instance_id: 'fixture', withdrawal: withdrawn891 });
  assert.equal(await pending, false); assert.deepEqual(read, [['source', 'q891']]);
  assert.deepEqual(p.ids(), [['q891', 'r891']]); assert.equal(p.f.runObservation("dossierHeads.records.get('q891').item.withdrawal"), null);
});

test('891 withdrawal refresh refusal leaves visible question and reply context intact', async () => {
  const p = await questionPage891([ask891({ withdrawal: null }), reply891()]);
  await assert.rejects(p.f.fresh.options.refresh('withdrawal:q891', 1, async () => { throw Error('Fixture source refused'); }, () => true), /Fixture source refused/);
  assert.deepEqual(p.ids(), [['q891', 'r891']]); assert.match(p.words(), /WITHDRAWN QUESTION WORDS/);
});

test('891 withdrawn ask adds no answer or waiting cue while another active question still asks', async () => {
  const p = await questionPage891([ask891(), ask891({ id: 'active891', seq: 2, author_id: 'dan', addressees: ['fixture-person'], withdrawal: null, body: 'Still waiting on you' })]);
  assert.deepEqual(p.ids(), [['active891']]);
  assert.equal(p.f.runObservation("mayAnswer(views.messages.get('q891'), 'dan', 'human')"), false);
  assert.equal(p.f.runObservation("mayAnswer(views.messages.get('active891'), bootstrap.actor, 'human')"), true);
  assert.equal(walk(entryIn(p.f, 'q891')).some(node => node.classList?.contains('reaction-choice')), false);
  assert.equal(walk(entryIn(p.f, 'active891')).some(node => node.classList?.contains('reaction-choice')), true);
});

test('891 newer position held by hidden root still places surviving replies below More', async () => {
  const old = { ...sourcePosition891, below: false, at: { acts: 1, messages: 8 }, aside_revision: 0 };
  const latest = { ...old, below: true, at: { acts: 2, messages: 8 }, aside_revision: 1 };
  const p = await questionPage891([ask891({ stack_position: latest }), reply891('r891', 8, { stack_position: old })]);
  assert.deepEqual(p.ids(), [['r891']]);
  assert.equal(p.state().below.has('r891'), true); assert.equal(p.visible('r891'), false);
  assert.equal(p.f.runObservation("positionOf(stackState($('messages')).stacks[0]).aside_revision"), 1);
  p.state().moreOpen = true; p.arrange(); assert.equal(p.visible('r891'), true); assert.equal(p.visible('q891'), false);
});

// 891 Build2: preserve questionPage891 and its source reads. This wrapper
// supplies in-memory response/lifecycle ports, and invokes the imported real
// Reader title, close and step methods with the actual app callbacks.
async function questionPage891B2(items, options = {}) {
  const p = await questionPage891(items, options), { f } = p, r = f.reader;
  const create = f.document.createElement.bind(f.document);
  f.document.createElement = tag => {
    const element = create(tag);
    element.matches = selector => /^\.[\w-]+$/.test(selector) && element.classList.contains(selector.slice(1));
    return element;
  };
  f.get('reader').close = function () { this.open = false; };
  const withDocument = action => {
    const previous = globalThis.document; globalThis.document = f.document;
    try { return action(); } finally { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; }
  };
  Object.assign(r, { $: f.get, dialog: f.get('reader'), sourceBody: f.get('source-body'), positions: new Map(),
    viewToken: 0, card: null, editor: null, paintPending() {}, paintRecipients() {}, paintQuote() {} });
  for (const name of ['paintTitle', 'paintCover', 'finishClose', 'disarm']) r[name] = (...args) => withDocument(() => RealReader.prototype[name].apply(r, args));
  for (const name of ['close', 'step', 'stepTo', 'rememberPlace', 'placeKey', 'placeReply']) r[name] = (...args) => RealReader.prototype[name].apply(r, args);
  r.show = (source, sessions, { topics, presentation, opener, mode }) => {
    Object.assign(r, { source, sessions, topics, presentation, opener, mode }); ++r.viewToken;
    r.dialog.open = true; r.paintTitle(source);
  };
  f.registry.close = async presentation => {
    if (!f.registry.isCurrent(presentation)) return false;
    f.registry.current = null; f.registry.options.closed(presentation); return true;
  };
  const view = f.api.view;
  f.api.view = async (name, args, options) => {
    if (name === 'stack_positions') {
      p.reads.push([name, structuredClone(args)]);
      return { instance_id: 'fixture', topic_id: 't1', items: args.message_ids.map(id => ({ message_id: id,
        stack_position: structuredClone(p.sources.get(id)?.stack_position ?? sourcePosition891) })) };
    }
    return view(name, args, options);
  };
  const open = f.registry.open;
  f.registry.open = async (...args) => { const presentation = await open(...args); await f.present(presentation); return presentation; };
  return { ...p, title: () => content891(f.get('reader-title')), open: async id => {
    await f.openSource({ kind: 'message', id }, entryIn(f, id) ?? f.get('main')); await drain(); return f.registry.current;
  }, land: id => f.runObservation(`landOnMessage(${JSON.stringify(id)})`) };
}
function dossier891B2(name = null) {
  const position = { ...sourcePosition891, can_move: true, move_revision: 0, aside_revision: 0, through: null,
    has_other_messages: true, below: false, name, name_revision: name ? 1 : 0 };
  return [ask891({ stack_position: position, acts: { name } }), reply891('r891', 2, { stack_position: position }), reply891('r891b', 3, { stack_position: position })];
}

for (const [kind, name, expected] of [
  ['neutral', null, 'Dossier'],
  ['explicit', { text: 'Independent title', by: 'fixture-person', at_ms: TODAY }, 'Independent title'],
  ['minted', { text: 'Minted title', by: 'agent-a', at_ms: TODAY, minted: true }, 'Minted title'],
]) test(`891 B2 Reader uses the shown ${kind} dossier name without extra metadata reads`, async () => {
  const p = await questionPage891B2(dossier891B2(name));
  const section = p.state().sections.get('r891'), tab = section.querySelector('.stack-head');
  assert.ok(content891(tab).includes(expected), 'the real feed painter shows the expected name');
  const before = p.reads.length; await p.open('r891');
  assert.equal(p.title(), expected);
  assert.deepEqual(p.reads.slice(before).filter(([read]) => ['stack_positions', 'topic_messages'].includes(read)), [], 'a loaded shown name needs no metadata fallback');
  assert.deepEqual(p.ids(), [['r891', 'r891b']]);
});

for (const [viewer, expected] of [['fixture-person', 'Dossier'], ['dan', 'WITHDRAWN QUESTION WORDS']])
  test('2091 Reader outside the loaded Feed names the original dossier for ' + viewer, async () => {
    const [root, reply] = dossier891B2();
    reply.dossier = { root_id: root.id, alone: false,
      first: { body: root.body, own_withdrawn: viewer === root.author_id } };
    const p = await questionPage891B2([], { viewer, heads: [root, reply] });
    await p.open(reply.id);
    assert.equal(p.title(), expected);
    assert.equal(p.f.views.messages.has(root.id), false);
    assert.equal(p.sources.get(root.id).body, root.body);
  });

for (const [viewer, expected, moved] of [
  ['fixture-person', 'Dossier', false], ['dan', 'WITHDRAWN QUESTION WORDS', false],
  ['fixture-person', 'Dossier', true], ['dan', 'WITHDRAWN QUESTION WORDS', true],
])
  test(`2091 an off-page withdrawal beats a delayed Reader opening read for ${viewer}${moved ? ' after a join' : ''}`, async () => {
    const [root, reply] = dossier891B2();
    root.withdrawal = null;
    const previous = moved ? 'Previous title' : root.body;
    reply.dossier = { root_id: moved ? 'previous' : root.id, alone: false, first: { body: previous } };
    const p = await questionPage891B2([], { viewer, heads: [root, reply] });
    const pending = defer(), original = p.f.api.view;
    let delayed;
    p.f.api.view = async (name, args, options) => {
      const page = await original(name, args, options);
      if (name === 'topic_messages' && args.message_ids?.includes(root.id)) {
        delayed = page;
        await pending.promise;
      }
      return page;
    };
    const reader = await p.open(reply.id);
    assert.equal(p.title(), previous);
    assert.equal(delayed.items[0].withdrawal, null);
    p.sources.get(root.id).withdrawal = withdrawn891;
    const reads = [];
    await p.f.fresh.options.refresh('withdrawal:' + root.id, 1, async (name, args) => {
      reads.push([name, args.id]); return { instance_id: 'fixture', withdrawal: withdrawn891 };
    }, () => true);
    assert.deepEqual(reads, [['source', root.id]]);
    assert.equal(p.title(), moved ? previous : expected);
    pending.resolve(); await drain();
    assert.equal(p.title(), expected);
    assert.equal(reader.source.source_ref.id, reply.id);
    assert.equal(reader.source.body, reply.body);
    assert.equal(reader.source.dossier.first.body, previous);
    assert.equal(reader.pendingDossierOpening, undefined);
  });

test('2091 the promoted reply supplies its label while the Dock still holds the question', async () => {
  const p = await questionPage891B2(dossier891B2());
  const reply = await p.open('r891');
  assert.equal(reply.source.body, 'Authored reply survives');
  p.f.runObservation("openDossiers = { titleOf() { return 'WITHDRAWN QUESTION WORDS'; } }");
  assert.equal(p.f.runObservation("dossierReplyTitle(stackFeed, 'q891', registry.current.source)"), 'Dossier');
});

test('2091 a withdrawal updates a joined Reader only at its confirmed root', async () => {
  const [root, reply] = dossier891B2();
  root.withdrawal = null;
  reply.dossier = { root_id: 'previous', alone: false, first: { body: 'Previous title' } };
  const p = await questionPage891B2([], { heads: [root, reply] });
  const reader = await p.open(reply.id);
  const reads = [];
  const withdraw = id => p.f.fresh.options.refresh('withdrawal:' + id, 1, async (name, args) => {
    reads.push([name, args.id]); return { instance_id: 'fixture', withdrawal: withdrawn891 };
  }, () => true);
  assert.equal(p.title(), root.body);
  await withdraw('previous');
  assert.deepEqual(reads, []);
  assert.equal(p.title(), root.body);
  await withdraw(root.id);
  assert.deepEqual(reads, [['source', root.id]]);
  assert.equal(p.title(), 'Dossier');
  assert.equal(reader.source.dossier.first.own_withdrawn, undefined);
});

test('891 B2 other reader keeps the question-derived dossier title and visible question', async () => {
  const p = await questionPage891B2(dossier891B2(), { viewer: 'dan' });
  await p.open('r891'); assert.equal(p.title(), 'WITHDRAWN QUESTION WORDS');
  assert.equal(p.visible('q891'), true); assert.deepEqual(p.ids(), [['q891', 'r891', 'r891b']]);
});

for (const [kind, name, expected] of [['neutral', null, 'Dossier'], ['named', { text: 'Independent title', by: 'fixture-person', at_ms: TODAY }, 'Independent title']])
  test(`891 B2 refused archive notice uses the shown ${kind} dossier name`, async () => {
    const p = await questionPage891B2(dossier891B2(name));
    const sent = []; p.f.api.command = async request => { sent.push(request); return { recorded: true, status: 'rejected', error: { code: 'REVISION_CONFLICT', message: 'The dossier changed elsewhere.' } }; };
    const feed = p.f.runObservation('stackFeed');
    assert.equal(feed.setAside(p.state().stacks[0], true, { focus: false }), true);
    await feed.chain; await drain();
    assert.equal(sent.length, 1); assert.equal(sent[0].kind, 'stack.aside');
    assert.equal(sent[0].target.message_id, 'q891', 'the canonical command target stays the root');
    const words = p.f.get('app-status').textContent;
    assert.match(words, new RegExp(`Archiving “${expected}” was not saved`));
    assert.doesNotMatch(words, /WITHDRAWN QUESTION WORDS/);
    assert.deepEqual(p.ids(), [['r891', 'r891b']]);
  });

test('891 B2 land-only hidden root focuses the first visible dossier card without opening Reader', async () => {
  const p = await questionPage891B2(dossier891B2()); const kept = p.f.editor.draft.body;
  assert.equal(await p.land('q891'), true);
  assert.equal(p.f.document.activeElement?.dataset.id, 'r891'); assert.equal(p.visible('r891'), true);
  assert.equal(p.visible('q891'), false); assert.equal(p.opens.length, 0);
  assert.equal(p.f.editor.draft.body, kept); assert.deepEqual(p.ids(), [['r891', 'r891b']]);
});

test('891 B2 land-only nested hidden question selects the same dossier first visible card', async () => {
  const root = { id: 'root891b2', seq: 1, author_id: 'dan', body: 'Visible first message' };
  const q = ask891({ seq: 2, reply_to: root.id }), reply = reply891('r891', 3);
  const p = await questionPage891B2([root, q, reply]);
  assert.equal(await p.land('q891'), true); assert.equal(p.f.document.activeElement?.dataset.id, root.id);
  assert.equal(p.visible(root.id), true); assert.deepEqual(p.ids(), [[root.id, 'r891']]);
});

test('891 B2 land-only dossier with no visible card opens its exact question in Reader', async () => {
  const p = await questionPage891B2([ask891()]);
  assert.equal(await p.land('q891'), true);
  assert.equal(p.opens.length, 1); assert.equal(p.f.reader.dialog.open, true);
  assert.equal(p.f.reader.source.source_ref.id, 'q891'); assert.equal(p.f.reader.source.body, 'WITHDRAWN QUESTION WORDS');
  assert.equal(p.visible('q891'), false); assert.deepEqual(p.ids(), []);
});

test('891 B2 Reader title return from the direct hidden question lands on a visible reply', async () => {
  const p = await questionPage891B2(dossier891B2()); await p.open('q891');
  assert.equal(p.f.reader.source.source_ref.id, 'q891', 'ordinary direct opening still selects its exact source');
  const kept = p.f.editor.draft.body, button = p.f.get('reader-title').firstElementChild;
  assert.ok(button, 'real Reader paintTitle creates its destination button');
  await button.onclick(); await drain();
  assert.equal(p.f.reader.dialog.open, false); assert.equal(p.f.document.activeElement?.dataset.id, 'r891');
  assert.equal(p.f.editor.draft.body, kept); assert.deepEqual(p.ids(), [['r891', 'r891b']]);
});

test('891 B2 New line stays below its visible dossier when the hidden ask is newest', async () => {
  const root = { id: 'root891b2', seq: 1, author_id: 'dan', body: 'Visible first message' };
  const reply = reply891('r891', 2, { reply_to: root.id });
  const q = ask891({ seq: 9, reply_to: root.id });
  const other = { id: 'other891b2', seq: 6, author_id: 'dan', body: 'Other dossier' };
  const p = await questionPage891B2([root, reply, q, other]);
  p.f.views.line = { seq: 1, id: root.id, sent_ms: null }; p.f.views.held = true; p.arrange();
  const children = p.f.get('messages').children, section = p.state().sections.get(root.id), line = children.find(node => node.dataset.line === 'new');
  assert.ok(line, 'actual placeLine paints a New line');
  assert.equal(section.dataset.seq, '2', 'folder sequence comes from visible messages');
  assert.equal(children[children.indexOf(section) + 1] === line, true, 'the actual New line follows its folder, not the hidden top entry');
  assert.equal(p.visible('q891'), false); assert.deepEqual(p.ids(), [[other.id], [root.id, 'r891']]);
});

for (const [direction, key] of [[1, 'next'], [-1, 'previous']]) test(`891 B2 Reader ${key} at the page edge refuses the loaded hidden question`, async () => {
  const p = await questionPage891B2(dossier891B2());
  const id = direction > 0 ? 'r891' : 'r891b'; await p.open(id);
  p.f.registry.current.core = { next: null, previous: null, [key]: { id: 'q891', position: sourcePosition891 } };
  const opened = p.opens.length; await p.f.reader.step(direction); await drain();
  assert.equal(p.opens.length, opened, 'actual Reader step and app onPage do not reopen the hidden loaded question');
  assert.equal(p.f.registry.current.source.source_ref.id, id); assert.equal(p.visible('q891'), false);
});

test('891 B2 Reader page edge still opens a genuinely unloaded readable neighbor', async () => {
  const p = await questionPage891B2(dossier891B2());
  p.sources.set('outside891b2', { id: 'outside891b2', seq: 20, topic_id: 't1', author_id: 'dan', body: 'Unread outside loaded page', attachments: [], intent: 'tell', stack_position: { ...sourcePosition891, root_id: 'outside891b2', has_other_messages: false } });
  await p.open('r891');
  p.f.registry.current.core = { next: { id: 'outside891b2', position: { root_id: 'outside891b2' } }, previous: null };
  await p.f.reader.step(1); await drain();
  assert.equal(p.f.registry.current.source.source_ref.id, 'outside891b2'); assert.equal(p.f.reader.dialog.open, true);
  assert.deepEqual(p.ids(), [['r891', 'r891b']]);
});

test('891 B2 initial land-only URL lands visibly without opening the hidden source', async () => {
  const p = await questionPage891(dossier891B2(), { href: 'https://fixture/?topic=t1&message=q891&land=only' });
  assert.equal(p.f.document.activeElement?.dataset.id, 'r891'); assert.equal(p.visible('r891'), true);
  assert.equal(p.opens.length, 0); assert.deepEqual(p.ids(), [['r891', 'r891b']]);
});

test('891 B2 same-topic dossier rail destination uses the visible landing owner', async () => {
  const p = await questionPage891B2(dossier891B2());
  await p.f.runObservation("openDestination({kind:'topic',id:'t1',message:'q891',land:true}, 'Fixture dossier')"); await drain();
  assert.equal(p.f.document.activeElement?.dataset.id, 'r891'); assert.equal(p.visible('r891'), true);
  assert.equal(p.opens.length, 0); assert.deepEqual(p.ids(), [['r891', 'r891b']]);
});

test('891 B2 Reader title return with no visible member reopens the exact source', async () => {
  const p = await questionPage891B2([ask891()]); await p.open('q891');
  const first = p.f.registry.current, opened = p.opens.length, kept = p.f.editor.draft.body;
  const button = p.f.get('reader-title').firstElementChild;
  assert.ok(button, 'real Reader title supplies the parent destination');
  await button.onclick(); await drain();
  assert.equal(p.opens.length, opened + 1);
  assert.equal(p.f.registry.current !== first, true, 'the existing close owner completes before the exact source reopens');
  assert.equal(p.f.reader.dialog.open, true);
  assert.equal(p.f.reader.source.source_ref.id, 'q891');
  assert.equal(p.f.reader.source.body, 'WITHDRAWN QUESTION WORDS');
  assert.equal(p.f.editor.draft.body, kept); assert.deepEqual(p.ids(), []);
  assert.equal(p.visible('q891'), false);
});

test('891 B2 Reader edge refuses a known question in an entirely omitted dossier', async () => {
  const other = { id: 'visible891b2', seq: 2, author_id: 'dan', body: 'Visible dossier',
    stack_position: { ...sourcePosition891, root_id: 'visible891b2', has_other_messages: false } };
  const p = await questionPage891B2([ask891(), other]); await p.open(other.id);
  p.f.registry.current.core = { next: { id: 'q891', position: sourcePosition891 }, previous: null };
  const opened = p.opens.length; await p.f.reader.step(1); await drain();
  assert.equal(p.opens.length, opened);
  assert.equal(p.f.registry.current.source.source_ref.id, other.id);
  assert.deepEqual(p.ids(), [[other.id]]); assert.equal(p.visible('q891'), false);
});

for (const answer of ['refused', 'unreached']) test(`891 B3 ${answer} split-out names the split message, not its containing dossier`, async () => {
  const p = await questionPage891([
    { id: 'rootB3', seq: 1, author_id: 'dan', body: 'Root words', acts: { name: { text: 'Bravo dossier', by: 'dan', at_ms: TODAY } } },
    { id: 'joinedB3', seq: 2, author_id: 'dan', body: 'Message to split', acts: { joined: { into: 'rootB3', by: 'dan', at_ms: TODAY }, join_revision: 7 } },
  ]);
  const feed = p.f.runObservation('stackFeed'), item = p.f.views.messages.get('joinedB3'), sent = [];
  assert.equal(feed.dossierName(item.id), 'Bravo dossier');
  p.f.api.command = async request => {
    sent.push(structuredClone(request));
    if (answer === 'unreached') throw new AttemptError('Connection interrupted');
    return { recorded: true, status: 'rejected', error: { code: 'REVISION_CONFLICT', message: 'The dossier changed elsewhere.' } };
  };
  feed.split(item); await feed.chain; await drain();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'stack.join'); assert.equal(sent[0].target.message_id, 'joinedB3');
  assert.equal(sent[0].args.into, null); assert.equal(sent[0].expected.join_revision, 7);
  const words = p.f.get('app-status').textContent;
  assert.match(words, answer === 'refused' ? /^Splitting out “Message to split” was not saved:/ : /^Not known yet whether splitting out “Message to split” was saved:/);
  assert.doesNotMatch(words, /Bravo dossier/);
  assert.equal(item.acts.joined.into, 'rootB3', 'a failed split leaves the recorded join intact');
  assert.equal(feed.doubts.size, answer === 'unreached' ? 1 : 0);
  if (answer === 'unreached') {
    const kept = [...feed.doubts.values()][0].envelope;
    assert.equal(kept.operation_id, sent[0].operation_id, 'recovery retains this exact operation');
    feed.deafen();
  }
});

// The actual document listeners and editor run here. The fixture supplies
// mouse capabilities and a known hit. Native caret placement is covered separately.
function readerText909(x) {
  const body = x.f.get('source-body'); x.overlay.append(body);
  x.f.reader.sourceBody = body;
  const words = x.control('span', body); words.textContent = x.item.body;
  x.f.runObservation("window.matchMedia = () => ({ matches: true });");
  x.f.runObservation('hit => { messageEditPoint = node => node === hit.parentElement ? { text: hit.textContent, offset: 2 } : null; }')(words);
  return { body, words, emit(type, target = words, props = {}) {
    x.emit('pointerdown', target, { pointerType: 'mouse' });
    return x.emit(type, target, { pointerType: 'mouse', ...props });
  } };
}
test('744 Reader single click uses More Edit without reopening', async () => {
  const x = await editClick890(); await openReader909(x); const r = readerText909(x);
  assert.equal(r.emit('mousedown').defaultPrevented, undefined);
  const event = r.emit('click'); await settle();
  assert.equal(event.defaultPrevented, true); assert.equal(event.immediate, true);
  assert.equal(x.edits.length, 1); assert.equal(x.edits[0][0], x.item.id);
  assert.equal(x.edits[0][1], x.f.get('reader-menu'));
  assert.equal(x.opened(), 1); assert.equal(x.overlay.open, true);
  assert.equal(x.f.runObservation('selectionClears890'), 1);
});
test('909 Reader Edit eligibility is rechecked for each gesture', async () => {
  for (const mode of ['other author', 'agent', 'reached', 'unavailable', 'source unavailable', 'memory', 'closed', 'already editing']) {
    const x = await editClick890(mode === 'other author' ? { author: 'someone-else' } : {});
    await openReader909(x); const r = readerText909(x);
    if (mode === 'agent') x.f.bootstrap.actor_kind = 'agent';
    if (mode === 'reached') x.f.runObservation('outcomeReached = true');
    if (mode === 'unavailable') x.f.runObservation('topicUnavailable = true');
    if (mode === 'source unavailable') x.f.registry.current.sourceUnavailable = true;
    if (mode === 'memory') x.f.registry.current.source.source_ref.kind = 'memory';
    if (mode === 'closed') x.overlay.open = false;
    if (mode === 'already editing') x.f.runObservation('messageEdit = {}');
    const down = r.emit('mousedown'), event = r.emit('click'); await settle();
    assert.equal(down.defaultPrevented, undefined, mode); assert.equal(event.defaultPrevented, undefined, mode);
    assert.equal(x.edits.length, 0, mode); assert.equal(x.f.runObservation('selectionClears890'), 0, mode);
  }
});
test('909 controls, Reader whitespace, outside text and modified clicks keep their actions', async () => {
  const x = await editClick890(); await openReader909(x); const r = readerText909(x);
  for (const tag of ['a', 'button', 'input', 'textarea', 'select', 'img', 'svg']) {
    const control = x.control(tag, r.words), nested = x.control('span', control);
    for (const target of [control, nested]) {
      assert.equal(r.emit('mousedown', target).defaultPrevented, undefined, tag);
      assert.equal(r.emit('click', target).defaultPrevented, undefined, tag);
    }
  }
  for (const [attr, value] of [['contenteditable', 'true'], ['role', 'button']]) {
    const control = x.control('span', r.words); control.setAttribute(attr, value);
    assert.equal(r.emit('click', control).defaultPrevented, undefined, attr);
  }
  const more = x.f.get('reader-menu'); let menus = 0;
  more.onclick = () => { menus++; };
  for (const target of [r.body, x.words, more]) assert.equal(r.emit('click', target).defaultPrevented, undefined);
  assert.equal(menus, 1);
  for (const props of [{ button: 1 }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }])
    assert.equal(r.emit('click', r.words, props).defaultPrevented, undefined);
  await settle(); assert.equal(x.edits.length, 0);
});

test('1693 desktop Edit uses the displayed designed prose and its gaps, excluding controls and decoration', async () => {
  const x = await editClick890();
  const frame = x.control('section', x.card);
  frame.className = 'designed-card';
  const words = x.control('div', frame);
  words.setAttribute('data-designed-words', '');
  const prose = x.control('p', words);
  const link = x.control('a', frame);
  link.setAttribute('data-designed-words', '');
  const twice = { pointerType: 'mouse', detail: 2 };
  x.f.runObservation('window.matchMedia = () => ({ matches: true }); messageEditPoint = () => null;');
  for (const target of [x.control('header', frame), x.control('button', words), x.control('span', link), x.control('a', prose)])
    x.click(target, twice);
  x.click(prose, { pointerType: 'mouse' });
  x.click(prose, { pointerType: 'touch' });
  await settle();
  assert.equal(x.cardEdits.length, 0);
  x.click(words, twice);
  await settle();
  assert.deepEqual(Array.from(x.cardEdits), [x.item.id]);
  x.f.runObservation('host => { messageEditPoint = node => node === host ? { text: "My exact words", offset: 5 } : null; }')(words);
  x.click(prose, { pointerType: 'mouse' });
  await settle();
  assert.deepEqual(Array.from(x.cardEdits), [x.item.id, x.item.id]);
  x.item.withdrawal = { withdrawn: true };
  x.click(prose, twice);
  await settle();
  assert.equal(x.cardEdits.length, 2);
});

test('1693 a desktop double-click beside the words, on padding or on the waiting line uses the card Edit action', async () => {
  const x = await editClick890();
  x.item.awaiting_reply = true;
  x.f.runObservation('window.matchMedia = () => ({ matches: true }); messageEditPoint = () => null;');
  const wait = x.control('span', x.card);
  wait.className = 'item-tags reply-wait';
  const group = x.control('span', wait);
  const mouse = { pointerType: 'mouse' };
  for (const target of [x.words, x.card, wait, group]) {
    const before = x.cardEdits.length;
    x.click(target, mouse);
    await settle();
    assert.equal(x.cardEdits.length, before);
    const second = x.click(target, { ...mouse, detail: 2 });
    await settle();
    assert.equal(second.immediate, true);
    assert.deepEqual(Array.from(x.cardEdits.slice(before)), [x.item.id]);
  }
  assert.equal(x.opened(), 0);
  assert.equal(x.inlineOpens(), 0);
});

test('1693 cards leave controls, other presses and ineligible padding alone', async () => {
  const x = await editClick890();
  x.f.runObservation('window.matchMedia = () => ({ matches: true }); messageEditPoint = () => null;');
  const twice = { pointerType: 'mouse', detail: 2 };
  const wait = x.control('span', x.card);
  wait.className = 'reply-wait';
  for (const tag of ['button', 'a', 'input', 'textarea', 'select', 'img', 'svg']) {
    x.click(x.control('span', x.control(tag)), twice);
  }
  x.click(x.control('span', x.control('button', wait)), twice);
  for (const name of ['chip', 'message-reactions', 'message-author', 'stack-head', 'fold-line', 'card-image', 'attachments']) {
    const node = x.control('span', x.words);
    node.className = name;
    x.click(x.control('span', node), twice);
  }
  for (const extra of [{ pointerType: 'touch' }, { metaKey: true }, { shiftKey: true }, { ctrlKey: true }, { altKey: true }, { button: 1 }])
    x.click(x.card, { ...twice, ...extra });
  x.emit('pointerdown', x.card, twice);
  x.emit('pointerup', x.card, { ...twice, clientX: 50 });
  x.emit('click', x.card, twice);
  for (const change of [{ author_id: 'someone-else' }, { withdrawal: {} }, { removal: {} }, { withheld: true }]) {
    const saved = { ...x.item };
    Object.assign(x.item, change);
    x.click(x.card, twice);
    await settle();
    delete x.item[Object.keys(change)[0]];
    Object.assign(x.item, saved);
  }
  assert.equal(x.cardEdits.length, 0);
});

test('1693 Reader accepts a double-click on source whitespace only while Edit is available', async () => {
  const x = await editClick890();
  await openReader909(x);
  const r = readerText909(x);
  x.f.runObservation('messageEditPoint = () => null;');
  const pane = x.control('section', x.overlay);
  pane.className = 'reading-pane';
  pane.append(r.body);
  const twice = { detail: 2 };
  for (const target of [r.body, r.words, pane]) {
    const count = x.edits.length;
    r.emit('click', target);
    assert.equal(x.edits.length, count);
    r.emit('click', target, twice);
    await settle();
    assert.equal(x.edits.length, count + 1);
    assert.equal(x.edits.at(-1)[0], x.item.id);
    assert.equal(x.edits.at(-1)[1], x.f.get('reader-menu'));
  }
  for (const target of [x.overlay, x.control('button', r.words), x.control('a', r.words), x.control('span', pane)])
    r.emit('click', target, twice);
  x.f.registry.current.sourceUnavailable = true;
  r.emit('click', r.body, twice);
  await settle();
  assert.equal(x.edits.length, 3);
});

test('744 an interrupted Reader click keeps its confirmed edit draft', async () => {
  const x = await editFinish890(), { f } = x;
  await openReader909(x);
  const reader = readerText909(x), pending = defer(), requested = defer();
  const command = f.api.command;
  const draft = 'The confirmed edit draft';
  f.api.command = async sent => {
    const receipt = await command(sent);
    if (sent.kind === 'message.edit_open') {
      requested.resolve();
      await pending.promise;
      receipt.result.draft = draft;
    }
    return receipt;
  };
  reader.emit('click');
  await requested.promise;
  const opening = f.runObservation('openingWordEdit.work');
  x.emit('wheel', reader.words);
  pending.resolve();
  await opening;
  assert.equal(f.runObservation('messageEdit'), null);
  assert.equal(f.reader.editing, undefined);
  assert.deepEqual(x.commands.map(sent => sent.kind), ['message.edit_open', 'message.edit_close']);
  assert.equal(f.runObservation('device890.held.value'), draft);
});

test('744 a pending own edit preserves another author’s selection interval', async () => {
  const x = await editClick890({ author: 'another-person' });
  x.click();
  await settle();
  x.f.runObservation(`globalThis.delayed744 = null; messageEdit = { id: 'own-pending' };
    window.matchMedia = () => ({ matches: true });
    messageEditPoint = () => ({ text: 'Exact', offset: 0 });
    window.setTimeout = fn => { delayed744 = fn; };`);
  x.click(x.words, { pointerType: 'mouse' });
  assert.equal(x.opened(), 0, 'the first click still waits for native word selection');
  x.click(x.words, { pointerType: 'mouse', detail: 2 });
  x.f.runObservation('delayed744()');
  await settle();
  assert.equal(x.opened(), 0);
  x.click(x.words, { pointerType: 'mouse' });
  x.f.runObservation('delayed744()');
  await settle();
  assert.equal(x.opened(), 1, 'a single click keeps the existing Reader action');
});


async function openReader909(x) {
  await x.f.owners().marks.open(x.f.registry, { kind: 'message', id: x.item.id }, { opener: x.card });
  await settle();
}
for (const ending of ['Save', 'Cancel', 'Use saved', 'Escape']) test('909 ' + ending + ' after Reader text click keeps the Reader and More focus', async () => {
  {
    const entry = 'Reader single click', x = await editFinish890(), { f } = x;
    try {
      await openReader909(x); readerText909(x).emit('click');
      await settle();
      const session = f.runObservation('messageEdit'); assert.ok(session, entry + ' starts a real edit');
      const host = f.get('message-edit'), field = host.querySelector(':scope > textarea.message-edit-field');
      assert.ok(field, entry + ' has a Reader edit field');
      assert.equal(f.document.activeElement === field, true); assert.equal(f.reader.dialog.dataset.editing, 'true');
      field.value = 'Exact revised words'; field.handlers.input();
      if (ending === 'Use saved') {
        const conflict = host.querySelector(':scope > .message-edit-conflict');
        assert.equal(conflict.hidden, true);
        x.conflict(); await host.querySelector('[data-act="save"]').onclick(); await settle();
        assert.equal(session.writing.state, 'conflict'); assert.equal(conflict.hidden, false);
        await conflict.querySelector('[data-act="saved"]').onclick();
      } else if (ending === 'Save') await host.querySelector('[data-act="save"]').onclick();
      else if (ending === 'Cancel') await host.querySelector('[data-act="cancel"]').onclick();
      else f.reader.escape();
      await settle();
      assert.equal(f.runObservation('messageEdit'), null, entry + ': the actual finish/leave owner ended Edit');
      assert.equal(f.reader.dialog.open, true); assert.equal(f.reader.editing, null); assert.equal(f.reader.sourceBody.hidden, false);
      assert.equal(f.document.activeElement === f.get('reader-menu'), true, entry + ': focus returns to the Reader More control, not its inert feed card');
      assert.equal(session.writing.closed, true);
      assert.equal(session.writing.state, { Save: 'saved', Cancel: 'cancelled', 'Use saved': 'discarded', Escape: 'editing' }[ending]);
      assert.deepEqual(x.commands.map(sent => sent.kind), ending === 'Save' ? ['message.edit_open', 'message.edit']
        : ending === 'Use saved' ? ['message.edit_open', 'message.edit', 'message.edit_close']
        : ending === 'Cancel' ? ['message.edit_open', 'message.edit_close'] : ['message.edit_open']);
      if (ending === 'Save') assert.equal(f.registry.current.source.body, 'Exact revised words');
      if (ending === 'Use saved') assert.equal(f.registry.current.source.body, 'Saved on another device');
      if (ending === 'Escape') assert.equal(f.runObservation('device890.held.value'), 'Exact revised words');
    } finally { f.runObservation('messageEdit?.writing.close()'); }
  }
});


test('929 modified second clicks do not become a pending double-click or replace selection', async () => {
  for (const key of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) {
    const x = await editClick890({ author: 'another-person' }), held = x.hold(); x.click();
    const second = x.click(x.words, { [key]: true, detail: 2, timeStamp: 1100 });
    assert.notEqual(second.defaultPrevented, true, key); held.resolve(); await settle();
    assert.equal(x.opened(), 0, key); assert.equal(x.edits.length, 0, key);
    assert.equal(x.f.runObservation('selectionClears890'), 0, key);
  }
});
test('929 a key between presses cancels the pending double-click', async () => {
  const x = await editClick890({ author: 'another-person' }), held = x.hold(); x.click();
  x.emit('keydown', x.words, { key: 'Escape' });
  const second = x.click(x.words, { detail: 2, timeStamp: 1100 });
  assert.notEqual(second.defaultPrevented, true); held.resolve(); await settle();
  assert.equal(x.opened(), 0); assert.equal(x.edits.length, 0); assert.equal(x.f.runObservation('selectionClears890'), 0);
});
test('929 Space uses the card action once; repeat, modifiers and nested fields keep their keys', async () => {
  const x = await editClick890({ author: 'another-person' }); x.card.click = () => x.emit('click', x.card, { detail: 0 });
  for (const props of [{ repeat: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { target: x.words }])
    x.card.handlers.keydown({ target: x.card, key: ' ', preventDefault() {}, ...props });
  await settle(); assert.equal(x.inlineOpens(), 0); assert.equal(x.opened(), 0);
  x.card.handlers.keydown({ target: x.card, key: ' ', preventDefault() {} }); await settle();
  assert.equal(x.inlineOpens(), 1); assert.equal(x.opened(), 0);
  x.card.handlers.keydown({ target: x.card, key: ' ', preventDefault() {} }); await settle();
  assert.equal(x.opened(), 1); assert.equal(x.edits.length, 0);
  const own = await editClick890();
  own.card.click = () => own.emit('click', own.card, { detail: 0 });
  own.card.handlers.keydown({ target: own.card, key: ' ', preventDefault() {} });
  await settle();
  assert.deepEqual(Array.from(own.cardEdits), [own.item.id]);
  assert.equal(own.inlineOpens(), 0); assert.equal(own.opened(), 0);
});

//1117 exercises the actual app paint, Reader control, Api.media and teardown
// owners. The file page uses a stub tab. Native navigation and PDF preview
// have their own browser checks.
const file1117 = (id, name, content_type = 'application/octet-stream', inline = false) => ({ id, name, content_type, inline, size_bytes: 3, sha256: id + '-digest' });
async function documents1117(attachments = [file1117('a1', 'report.pdf')]) {
  const created = [], revoked = [], reads = [], tabs = [];
  class OwnedURL extends URL {
    static createObjectURL(blob) { const url = 'blob:1117-' + (created.length + 1); created.push({ url, blob }); return url; }
    static revokeObjectURL(url) { revoked.push(url); }
  }
  const f = fixture('https://fixture/?topic=t1', { URL: OwnedURL });
  const { createElement } = f.document;
  f.document.location = new URL('https://fixture/?topic=t1');
  f.runObservation('window').open = (url, target) => {
    assert.deepEqual([url, target], ['about:blank', '_blank']);
    const tab = new EventTarget();
    tab.document = { createElement, head: createElement('head'), body: createElement('body') };
    tab.URL = OwnedURL;
    tab.opener = f.runObservation('window');
    tab.closed = false;
    tab.close = () => { tab.dispatchEvent(new Event('pagehide')); tab.closed = true; };
    tabs.push(tab);
    return tab;
  };
  f.api.media = async (instance, attachment, source) => { reads.push({ instance, attachment, source: structuredClone(source) }); return { blob: new Blob(['pdf']), inline: false }; };
  f.views.messages.set('m1117', { id: 'm1117', seq: 1117, revision: 1, author_id: 'fixture-person', author_kind: 'human', body: 'The attached documents.', topic_id: 't1', attachments });
  f.paintViews('messages'); await drain();
  const card = walk(f.get('messages')).find(node => node.dataset?.id === 'm1117' && node.classList?.contains('message-card'));
  assert.ok(card, 'the real app painted the message card');
  const strip = () => card.children.find(node => node.classList?.contains('card-documents'));
  const rows = () => { assert.ok(strip(), 'the dossier exposes its message documents'); return strip().children; };
  const control = index => rows()[index].children[0];
  const download = (index = 0) => tabs[index].document.body.children[0]?.children[2];
  return { f, card, strip, rows, control, download, reads, created, revoked, tabs };
}

test('1117 mixed dossier files retain sent order and safe labels beside existing lazy image thumbnails', async () => {
  const files = [file1117('pdf', '<b>report</b>.pdf', 'application/pdf'), file1117('image', 'photo.png', 'image/png', true), file1117('text', 'notes.txt', 'text/plain'), file1117('svg', 'drawing.svg', 'image/svg+xml', true)];
  const x = await documents1117(files);
  assert.deepEqual(x.rows().map((row, i) => x.control(i).getAttribute('aria-label')),
    ['Open <b>report</b>.pdf in a new tab', 'Open notes.txt in a new tab', 'Open drawing.svg in a new tab']);
  assert.deepEqual(x.rows().map((row, i) => x.control(i).children[1].textContent), files.filter(file => file.id !== 'image').map(file => file.name));
  assert.equal(walk(x.card).filter(n => n.classList?.contains('card-image')).length, 1);
  assert.ok(x.card.children.indexOf(x.strip()) > x.card.children.findIndex(n => n.classList?.contains('card-images')));
  assert.equal(walk(x.strip()).filter(n => n.tagName === 'B' || n.tagName === 'IFRAME').length, 0);
  assert.equal(x.reads.length, 0, 'document and distant image bytes were not read speculatively');
  assert.equal(x.f.calls.filter(c => c.kind).length, 0);
});

test('1117 document Open uses real Api.media descriptor/digest verification and the original download name', async () => {
  const bytes = new TextEncoder().encode('pdf');
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(n => n.toString(16).padStart(2, '0')).join('');
  const attachment = { ...file1117('verified', 'Original report.pdf'), sha256: digest };
  const x = await documents1117([attachment]), requests = [];
  const api = new RealApi('fixture-session', async (url, options) => { requests.push({ url, body: JSON.parse(options.body) }); return new Response(bytes, { headers: { 'X-AIM-Media': JSON.stringify({ ...attachment, instance_id: 'fixture', media_id: attachment.id }) } }); });
  x.f.api.media = (...args) => api.media(...args);
  await pressFileTile(x.control(0));
  assert.deepEqual(requests, [{ url: '/api/media/read', body: { media_id: 'verified', source_ref: { kind: 'message', id: 'm1117' } } }]);
  assert.equal(x.control(0).tagName, 'BUTTON'); assert.equal(x.tabs[0].opener, null);
  assert.equal(x.download().tagName, 'A'); assert.equal(x.download().textContent, 'Download');
  assert.equal(x.download().download, attachment.name); assert.equal(x.download().href, x.created[0].url);
  assert.deepEqual(new Uint8Array(await x.created[0].blob.arrayBuffer()), bytes);
  assert.equal(x.created[0].blob.type, 'application/octet-stream');
});

test('1117 refused bytes stay closed and each file owns its own error and successful retry', async () => {
  const x = await documents1117([file1117('one', 'one.pdf'), file1117('two', 'two.txt', 'text/plain')]);
  const gates = [false, false];
  x.f.reader.notice('Existing Reader notice');
  x.f.api.media = async (_, attachment) => { if (!gates[attachment.id === 'one' ? 0 : 1]) throw Error('Access refused for ' + attachment.id); return { blob: new Blob(['pdf']), inline: false }; };
  await pressFileTile(x.control(0)); await pressFileTile(x.control(1));
  assert.match(x.rows()[0].children[1].textContent, /^one.pdf: Access refused for one$/);
  assert.match(x.rows()[1].children[1].textContent, /^two.txt: Access refused for two$/);
  assert.equal(x.created.length, 0); assert.equal(x.control(0).getAttribute('aria-busy'), null);
  assert.ok(x.tabs.every(tab => tab.closed));
  gates[0] = true; await pressFileTile(x.control(0));
  assert.equal(x.download(2).download, 'one.pdf');
  assert.equal(x.rows()[0].children[1].hidden, true);
  assert.equal(x.rows()[1].children[1].hidden, false, 'one retry clears none of the other file’s refusal');
  assert.equal(x.f.get('reader-notice').textContent, 'Existing Reader notice');
});

test('1117 mismatched real media bytes create no dossier download and can be retried', async () => {
  const attachment = { ...file1117('wrong', 'wrong.pdf'), sha256: '0'.repeat(64) }, x = await documents1117([attachment]);
  const api = new RealApi('fixture-session', async () => new Response('pdf', { headers: { 'X-AIM-Media': JSON.stringify({ ...attachment, instance_id: 'fixture', media_id: attachment.id }) } }));
  x.f.api.media = (...args) => api.media(...args); await pressFileTile(x.control(0));
  assert.equal(x.created.length, 0); assert.equal(x.control(0).tagName, 'BUTTON');
  assert.equal(x.control(0).getAttribute('aria-busy'), null); assert.equal(x.tabs[0].closed, true);
  assert.match(x.rows()[0].children[1].textContent, /wrong.pdf: Attachment bytes do not match the verified digest/);
});

test('1117 stable repaint keeps its completed download while Reader cleanup releases only Reader URLs', async () => {
  const x = await documents1117(); await pressFileTile(x.control(0));
  const strip = x.strip(), link = x.control(0); x.f.paintViews('messages'); await drain();
  assert.equal(x.strip(), strip); assert.equal(x.control(0), link); assert.equal(x.reads.length, 1);
  const shown = { source: { source_ref: { kind: 'message', id: 'reader1117' }, attachments: [file1117('reader', 'reader.txt', 'text/plain')] }, editors: {} };
  x.f.registry.current = shown; x.f.get('source-attachments').replaceChildren(); x.f.sourceAttachments(shown);
  await pressFileTile(x.f.get('source-attachments').children[0]);
  x.f.runObservation('revokeMedia()');
  assert.deepEqual(x.revoked, ['blob:1117-2']); assert.equal(x.download().href, 'blob:1117-1');
  assert.equal(x.download(1).href, undefined);
});

test('1117 document handlers contain click and control keys without cancelling their native default', async () => {
  const x = await documents1117(); let stopped = 0;
  const event = key => ({ key, target: x.control(0), stopPropagation() { stopped++; }, preventDefault() { assert.fail('native control default cancelled'); } });
  x.strip().handlers.click(event());
  x.strip().handlers.keydown(event('Enter')); x.strip().handlers.keydown(event(' '));
  assert.equal(stopped, 3); x.strip().handlers.keydown(event('ArrowDown')); assert.equal(stopped, 3);
  assert.equal(x.f.calls.filter(c => c.kind).length, 0); assert.equal(x.f.registry.current, null);
});

for (const changed of ['revision', 'descriptor']) test(`1117 late Open cannot paint or refocus a changed ${changed} before the edit repaint`, async () => {
  const x = await documents1117(), gate = defer(), old = x.control(0); x.f.api.media = () => gate.promise;
  old.focus(); const opening = pressFileTile(old); await drain(); x.f.document.activeElement = x.f.document.body;
  const message = x.f.views.messages.get('m1117');
  x.f.views.messages.set('m1117', changed === 'revision' ? { ...message, revision: 2 } : { ...message, attachments: [file1117('a1', 'replacement.pdf')] });
  gate.resolve({ blob: new Blob(['old']), inline: false }); await opening;
  assert.equal(x.created.length, 0); assert.equal(x.tabs[0].closed, true);
  assert.equal(x.f.document.activeElement, x.f.document.body, 'late completion cannot reclaim focus');
  x.f.runObservation("repaintEdited(['m1117'], new Map())"); await drain();
  assert.notEqual(x.control(0), old); assert.equal(x.control(0).tagName, 'BUTTON');
});

test('1117 revised and emptied message attachments revoke old URLs through actual edit painting', async () => {
  const x = await documents1117(); await pressFileTile(x.control(0));
  let message = x.f.views.messages.get('m1117'); x.f.views.messages.set('m1117', { ...message, revision: 2, attachments: [file1117('new', 'new.txt', 'text/plain')] });
  x.f.runObservation("repaintEdited(['m1117'], new Map())"); await drain();
  assert.deepEqual(x.revoked, ['blob:1117-1']); assert.equal(x.control(0).getAttribute('aria-label'), 'Open new.txt in a new tab');
  await pressFileTile(x.control(0)); message = x.f.views.messages.get('m1117'); x.f.views.messages.set('m1117', { ...message, revision: 3, attachments: [] });
  x.f.runObservation("repaintEdited(['m1117'], new Map())"); await drain();
  assert.equal(x.strip(), undefined); assert.deepEqual(x.revoked, ['blob:1117-1', 'blob:1117-2']);
});

for (const kind of ['unsent', 'retracted', 'pruned', 'access', 'retired']) test(`1117 ${kind} cleanup revokes opened documents and rejects pending source bytes`, async () => {
  const x = await documents1117([file1117('open', 'open.pdf'), file1117('pending', 'pending.pdf')]); await pressFileTile(x.control(0));
  const gate = defer(); x.f.api.media = () => gate.promise;
  const old = x.control(1); old.focus(); const pending = pressFileTile(old); await drain();
  x.f.document.activeElement = x.f.document.body;
  if (kind === 'pruned') { x.f.views.messages.delete('m1117'); x.f.paintViews('messages'); }
  else if (kind === 'access') {
    // The unrelated saved-writing checks have their own suites. Keep the
    // actual checkAvailability entry and document cleanup owner under test.
    x.f.runObservation('checkInlineAvailability=async()=>{};checkSourceAvailability=async()=>{};checkCardAvailability=async()=>{}');
    await x.f.checkAvailability(async () => ({}), () => true);
  } else if (kind === 'retired') x.f.runObservation('thisRun.retire(new Map())');
  else {
    x.f.views.learnRemoval = (id, removal) => { if (kind === 'unsent') x.f.views.messages.delete(id); else x.f.views.messages.set(id, { ...x.f.views.messages.get(id), removal }); };
    x.f.runObservation(`learnMessageRemoval({message_id:'m1117',removal:{kind:'${kind}',at_ms:1795439000000}})`);
  }
  gate.resolve({ blob: new Blob(['old']), inline: false }); await pending; await drain();
  assert.deepEqual(x.revoked, ['blob:1117-1']); assert.equal(x.created.length, 1);
  assert.equal(x.tabs[1].closed, true);
  assert.equal(x.strip(), undefined); assert.equal(x.f.document.activeElement, x.f.document.body);
});

test('1117 image-only and attachment-free cards add no document control or byte read', async () => {
  for (const attachments of [[], [file1117('inline', 'image.png', 'image/png', true)]]) {
    const x = await documents1117(attachments); assert.equal(x.strip(), undefined); assert.equal(x.reads.length, 0); assert.equal(x.created.length, 0);
  }
});


test('1117 actual pagehide owner releases document URLs and fences a late read', async () => {
  const x = await documents1117([file1117('open', 'open.pdf'), file1117('late', 'late.pdf')]);
  x.f.runObservation('window.removeEventListener=()=>{};freshness.dispose=()=>{}');
  await x.f.initialize(); await drain();
  await pressFileTile(x.control(0));
  const gate = defer(); x.f.api.media = () => gate.promise; const pending = pressFileTile(x.control(1)); await drain();
  // The generic fixture gives the app a nonpersistent journal/registry.
  // Their independent close/dispose implementations are outside this check.
  x.f.runObservation('journal.close=()=>{};registry.dispose=()=>{registry.disposed=true;}');
  const leaving = x.f.events.findLast(([kind, event]) => kind === 'window-handler' && event === 'pagehide');
  assert.ok(leaving, 'the actual initializer registered its pagehide cleanup'); leaving[2]();
  gate.resolve({ blob: new Blob(['late']), inline: false }); await pending;
  assert.equal(x.strip(), undefined); assert.deepEqual(x.revoked, ['blob:1117-1']); assert.equal(x.created.length, 1);
  assert.equal(x.tabs[1].closed, true);
});
