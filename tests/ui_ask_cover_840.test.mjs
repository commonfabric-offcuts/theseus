import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderer799 } from './fixtures/renderer799.mjs';
import { configureCoverRefresh, coverUpdateMenuItem, dossierCoverUpdateMenuItem } from '../web/cover-refresh.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { arrangeStacks } from '../web/reply-stacks.mjs';
import { openLinksWith } from '../web/links.mjs';

// Actual dossier renderer, menu and request owner. No native layout/input claim.
function fixture(t, { partial = false, cover = null, noStorage = false, denied = false, corrupt = false } = {}) {
  const r = renderer799('owner'), doc = r.list.ownerDocument, storage = new Map(), sent = [];
  const opened = [], make = doc.createElement;
  doc.createElement = tag => {
    const node = make(tag);
    node.click = () => node.listeners.click?.({ button: 0, stopPropagation() {}, preventDefault() {} });
    return node;
  };
  openLinksWith((route, title, link) => opened.push({ route, href: link.href }));
  t.after(() => openLinksWith(null));
  doc.querySelectorAll = selector => r.list.querySelectorAll(selector);
  doc.defaultView = { localStorage: { getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) } };
  if (noStorage) delete doc.defaultView.localStorage;
  if (denied) Object.defineProperty(doc.defaultView, 'localStorage', { get() { throw Error('Access denied'); } });
  if (corrupt) doc.defaultView.localStorage.getItem = () => '{';
  const bootstrap = { instance_id: 'ask-cover840-' + crypto.randomUUID(), actor: 'owner',
    authority: { authority_id: 'authority', authority_epoch: 1 } };
  const response = { run: async () => { throw Error('interrupted'); } };
  configureCoverRefresh(() => ({ bootstrap, api: { command: async envelope => {
    sent.push(envelope); return response.run(envelope);
  } }, changed() {} }));
  t.after(() => configureCoverRefresh(null));
  const id = partial ? 'reply' : 'root';
  const state = r.add([{ id, seq: 1, author_id: 'owner', topic_id: 'topic', reply_to: partial ? 'root' : null, acts: { cover, cover_revision: cover ? 1 : 0 },
    stack_position: { root_id: 'root', cover, below: false, at: { acts: 1, messages: 1 } } }]);
  const section = () => state.sections.get(id), tools = () => section().querySelector('.stack-tools');
  const feed = { list: r.list, state, doc, undos: [], actsOf: () => ({}),
    entryFor: key => [...r.list.descendants()].find(node => node.dataset.id === key) };
  const menu = phone => StackFeed.prototype.menuItems.call(feed, r.messages.get(id), { phone });
  return { ...r, doc, state, tools, section, menu, storage, sent, response, bootstrap, id, opened };
}
const cover = { root_id: 'root', revision: 1, stands: 'Facts checked', waiting: [], payload: null,
  owner: 'owner', refresh: null, refresh_revision: 0 };

test('840 bare original offers Ask for a cover in More and draws the four dossier tools', t => {
  const f = fixture(t), tools = f.tools();
  const offer = f.menu(false).first.find(item => item.label === 'Ask for a cover');
  assert.equal(offer.glyph, 'coverplus');
  assert.deepEqual(tools.children.map(node => node.dataset.tool), ['reply', 'update', 'archive', 'menu', 'keep']);
  assert.equal(tools.children[1].getAttribute('aria-label'), offer.label);
  assert.equal(f.section().querySelector('.dossier-cover'), null);
});

test('840 existing cover and unloaded original offer no first-cover control or menu act', t => {
  for (const options of [{ cover }, { partial: true }]) {
    const f = fixture(t, options);
    const update = f.tools().querySelector('[data-tool=update]');
    if (options.partial) assert.equal(update, null);
    else assert.equal(update.getAttribute('aria-label'), 'Ask the writer to refresh this cover');
    assert.equal(f.menu(false).first.some(item => item.label === 'Ask for a cover'), false);
  }
});

test('840 desktop and phone menu share exact interrupted retry and canonical request link', async t => {
  const f = fixture(t);
  const ask = phone => f.menu(phone).first.find(row => row.label === 'Ask for a cover');
  const sending = ask(false).act();
  assert.equal(ask(true).state().busy, true);
  await sending;
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].kind, 'stack.cover_refresh');
  assert.deepEqual(f.sent[0].target, { message_id: 'root' });
  assert.equal(f.sent[0].expected.cover_revision, 0);
  assert.deepEqual(f.sent[0].expected.authority, f.bootstrap.authority);
  assert.deepEqual(f.sent[0].args, {});
  assert.equal(f.storage.size, 1);
  assert.match(ask(false).state().error, /not confirmed/);
  for (const phone of [false, true]) assert.equal(ask(phone).glyph, 'coverplus');
  f.response.run = async envelope => ({ instance_id: envelope.instance_id, operation_id: envelope.operation_id,
    kind: envelope.kind, status: 'committed', recorded: true,
    result: { refresh_revision: 1, refresh: { state: 'pending', operation_id: envelope.operation_id,
      observed_revision: 0, recipient: 'writer', request_message_id: 'request' } } });
  await ask(true).act();
  assert.deepEqual(f.sent[1], f.sent[0]);
  assert.equal(f.storage.size, 0);
  assert.equal(ask(false), undefined);
  const count = f.sent.length, open = f.menu(false).first.find(row => row.label === 'Open the cover request');
  assert.equal(open.glyph, 'link');
  await open.act();
  assert.match(f.opened.at(-1).href, /message=request/);
  assert.equal(f.sent.length, count);
});

test('840 pending from Core survives repaint without a cover, then yields to the first real cover', t => {
  const f = fixture(t), item = f.messages.get('root');
  item.acts = { cover: null, cover_revision: 0, cover_refresh_revision: 1,
    cover_refresh: { state: 'pending', recipient: 'writer', request_message_id: 'kept-request', observed_revision: 0 } };
  f.state.again();
  assert.ok(f.menu(false).first.some(row => row.label === 'Open the cover request'));
  assert.equal(f.section().querySelector('.dossier-cover'), null);
  f.state.again();
  assert.ok(f.menu(false).first.some(row => row.label === 'Open the cover request'));
  item.acts = { cover, cover_revision: 1, cover_refresh_revision: 2,
    cover_refresh: { state: 'completed', recipient: 'writer', request_message_id: 'kept-request' } };
  f.state.again();
  assert.equal(f.menu(false).first.some(row => row.label === 'Open the cover request'), false);
  assert.ok(f.section().querySelector('.dossier-cover').querySelector('.cover-refresh-glyph'));
});

test('840 authority changes preserve the unconfirmed first-cover request and send nothing new', async t => {
  const f = fixture(t);
  const ask = () => f.menu(false).first.find(row => row.label === 'Ask for a cover');
  await ask().act();
  const kept = [...f.storage.values()][0];
  f.bootstrap.authority = { authority_id: 'authority', authority_epoch: 2 };
  await ask().act();
  assert.equal(f.sent.length, 1);
  assert.equal([...f.storage.values()][0], kept);
  assert.match(ask().state().error, /earlier instance binding/);
});

test('840 the dossier bar gives its four controls room independently of cover activity', () => {
  const css = readFileSync(new URL('../web/stack-look.css', import.meta.url), 'utf8');
  assert.match(css, /--stack-tools-w:calc\(4 \* var\(--stack-tool-size\) \+ 3 \* var\(--stack-tool-gap\)/);
  assert.match(css, /:has\(>\.stack-tools>\[data-tool=update\]\)\s*\{\s*--stack-tools-w:calc\(5 \* var\(--stack-tool-size\) \+ 4 \* var\(--stack-tool-gap\)/);
  assert.match(css, /\.reply-stack>\.stack-tools>\*\{pointer-events:auto;opacity:var\(--stack-tools-shown\);clip-path:inset/);
  assert.match(css, /\.reply-stack\{[^}]*--stack-tools-shown:0;/);
  assert.match(css, /\.reply-stack\{[^}]*--stack-tools-held:var\(--stack-tools-shown\)/);
  assert.doesNotMatch(css, /\.stack-cover-request/);
});

test('840 a recorded first-cover request has one status line and does not offer another send', t => {
  const f = fixture(t), item = f.messages.get('root');
  item.acts = { cover: null, cover_revision: 0, cover_refresh_revision: 1,
    cover_refresh: { state: 'pending', by: 'owner', recipient: 'writer', request_id: 'kept-request', observed_revision: 0, at_ms: 1780000000000 } };
  f.state.again();
  assert.equal(f.section().querySelectorAll('.refresh-request-line').length, 1);
  const update = f.tools().querySelector('[data-tool=update]');
  assert.equal(update.getAttribute('aria-disabled'), 'true');
  assert.ok(!update.disabled, 'pending stays in keyboard order');
  assert.equal(update.getAttribute('aria-label'), 'Asked writer to write a cover');
  assert.equal(f.menu(false).first.some(row => row.label === 'Ask for a cover'), false);
  assert.equal(f.sent.length, 0);
});

for (const problem of ['noStorage', 'denied']) test(`1375 ${problem} reports a first-cover error only on use and sends nothing`, async t => {
  const f = fixture(t, { [problem]: true });
  assert.equal(f.section().querySelector('.cover-refresh-status'), null);
  const update = f.tools().querySelector('[data-tool=update]');
  await update.onclick({ stopPropagation() {} });
  assert.equal(f.sent.length, 0);
  assert.match(f.section().querySelector('.cover-refresh-status').text, /storage is unavailable/);
});

test('1375 unreadable saved data still warns on first paint and blocks sending', async t => {
  const f = fixture(t, { corrupt: true });
  assert.match(f.section().querySelector('.cover-refresh-status').text, /could not be read safely/);
  await f.tools().querySelector('[data-tool=update]').onclick({ stopPropagation() {} });
  assert.equal(f.sent.length, 0);
});

test('1375 a compact exchange keeps its title first while an error appears and after repaint', async t => {
  const f = fixture(t);
  f.add([{ id: 'reply', seq: 2, author_id: 'writer', topic_id: 'topic', reply_to: 'root', acts: {},
    stack_position: { ...f.messages.get('root').stack_position, at: { acts: 1, messages: 2 } } }]);
  f.state.showCoordination = true;
  arrangeStacks(f.list, f.messages, { viewer: 'owner', quiet: () => true });
  f.doc.defaultView.localStorage.setItem = () => { throw Error('Write failed'); };
  await f.tools().querySelector('[data-tool=update]').onclick({ stopPropagation() {} });
  for (let i = 0; i < 2; ++i) {
    assert.equal(f.section().dataset.compact, 'true');
    const [head, error] = f.section().children;
    assert.equal(head.dataset.id, 'root');
    assert.match(error.text, /Nothing was sent/);
    f.state.again();
  }
});

test('1375 a first-cover error stays after the separate title bar, including before repaint', async t => {
  const f = fixture(t);
  f.state.singleDossierRoot = 'root';
  f.state.again();
  const header = f.section().querySelector('.stack-frame-head');
  assert.ok(header);
  await f.tools().querySelector('[data-tool=update]').onclick({ stopPropagation() {} });
  const error = f.section().querySelector('.cover-refresh-status');
  assert.ok(error);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(f.section().children.slice(0, 2).map(node => node === header ? 'header' : node === error ? 'error' : '?'),
      ['header', 'error']);
    f.state.again();
  }
});

test('1375 a first-cover failure appears once and retries the same operation from More', async t => {
  const f = fixture(t);
  const update = f.tools().querySelector('[data-tool=update]');
  await update.onclick({ stopPropagation() {} });
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].expected.cover_revision, 0);
  assert.match(f.section().querySelector('.cover-refresh-status').text, /not confirmed/);
  const ask = f.menu(false).first.find(item => item.label === 'Ask for a cover');
  const retry = ask.act();
  assert.equal(update.getAttribute('aria-label'), 'Requesting an update');
  assert.equal(f.section().querySelector('.cover-refresh-status'), null);
  await retry;
  assert.deepEqual(f.sent[1], f.sent[0]);
  assert.equal(f.section().querySelectorAll('.cover-refresh-status').length, 1);
});

test('1375 header and corner share busy, refusal, pending and completion on the same opening', async t => {
  const f = fixture(t, { cover });
  const update = f.tools().querySelector('[data-tool=update]');
  const corner = () => f.section().querySelector('.cover-refresh-glyph');
  const check = (label, disabled) => {
    assert.equal(update.getAttribute('aria-label'), label);
    assert.equal(corner().getAttribute('aria-label'), label);
    assert.equal(update.getAttribute('aria-disabled'), String(disabled));
    assert.equal(update.dataset.pending, corner().dataset.pending);
  };
  const click = { stopPropagation() {} };
  check('Ask the writer to refresh this cover', false);
  const sending = update.onclick(click);
  check('Requesting an update', true);
  await corner().onclick(click);
  await sending;
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].expected.cover_revision, 1);
  assert.deepEqual(f.sent[0].target, { message_id: 'root' });
  check('Ask the writer to refresh this cover', false);
  assert.equal(f.section().querySelectorAll('.cover-refresh-status').length, 1);
  assert.match(f.section().querySelector('.cover-refresh-status').text, /not confirmed/);
  f.response.run = async e => ({ instance_id: e.instance_id, operation_id: e.operation_id,
    kind: e.kind, status: 'committed', recorded: true, result: { refresh_revision: 1,
      refresh: { state: 'pending', recipient: 'writer', by: 'owner', observed_revision: 1, request_id: 'ask' } } });
  const retry = corner().onclick(click);
  check('Requesting an update', true);
  await retry;
  assert.deepEqual(f.sent[1], f.sent[0]);
  check('Awaiting writer’s new cover', true);
  await update.onclick(click);
  assert.equal(f.sent.length, 2);
  const dots = update.children[0];
  assert.ok(dots);
  f.state.again();
  assert.ok(update.children[0] === dots, 'live repaint keeps the waiting animation');
  check('Awaiting writer’s new cover', true);
  const updated = { ...cover, revision: 2, refresh_revision: 2, refresh: { state: 'completed' } };
  f.messages.get('root').acts = { cover: updated, cover_revision: 2, cover_refresh_revision: 2, cover_refresh: updated.refresh };
  f.state.again();
  assert.equal(f.tools().querySelector('[data-tool=update]'), update);
  check('Ask the writer to refresh this cover', false);
});

test('840 pending menu opens the dots canonical request through the shared link owner', async t => {
  const f = fixture(t), item = f.messages.get('root');
  item.acts = { cover: null, cover_revision: 0, cover_refresh_revision: 1,
    cover_refresh: { state: 'pending', recipient: 'writer', request_message_id: 'kept-request', observed_revision: 0 } };
  f.state.again();
  for (const phone of [false, true]) {
    const menu = f.menu(phone).first;
    assert.equal(menu.some(row => row.label === 'Ask for a cover'), false);
    const open = menu.find(row => row.label === 'Open the cover request');
    assert.equal(open.glyph, 'link');
    await open.act();
    assert.deepEqual(f.opened.at(-1).route, { kind: 'topic', id: 'topic', message: 'kept-request' });
    assert.match(f.opened.at(-1).href, /message=kept-request/);
  }
  assert.equal(f.sent.length, 0);
});

test('1650 open and kept cover rows share busy, retry and pending state without relabeling pins', async t => {
  const f = fixture(t, { cover });
  const row = () => dossierCoverUpdateMenuItem(f.doc,
    { id: 'root', dossier: 'root', head: f.messages.get('root'), replies: [] }, () => 'Sam');
  assert.equal(coverUpdateMenuItem(f.doc, cover).label, 'Ask for update');
  const offer = row();
  assert.equal(offer.label, 'Update cover');
  assert.equal(offer.glyph, 'refresh');
  assert.equal(offer.awaiting, false);
  const sending = offer.act();
  const busy = row();
  assert.equal(busy.label, 'Requesting an update');
  assert.equal(busy.awaiting, true);
  await Promise.all([sending, busy.act()]);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].kind, 'stack.cover_refresh');
  assert.deepEqual(f.sent[0].target, { message_id: 'root' });
  assert.equal(f.sent[0].expected.cover_revision, 1);
  assert.match(row().state().error, /not confirmed/);
  f.response.run = async envelope => ({ instance_id: envelope.instance_id, operation_id: envelope.operation_id,
    kind: envelope.kind, status: 'committed', recorded: true,
    result: { refresh_revision: 1, refresh: { state: 'pending', operation_id: envelope.operation_id,
      observed_revision: 1, recipient: 'writer', request_id: 'request' } } });
  await row().act();
  assert.deepEqual(f.sent[1], f.sent[0]);
  assert.equal(row().label, 'Awaiting Sam’s new cover');
  assert.equal(row().awaiting, true);
  await offer.act();
  assert.equal(f.sent.length, 2);
});

test('1650 no update row for a missing or unwritten cover', t => {
  const f = fixture(t);
  for (const value of [null, { ...cover, by: null, stands: '' }]) {
    const head = { id: 'root', acts: { cover: value, cover_revision: 1 } };
    assert.equal(dossierCoverUpdateMenuItem(f.doc, { head, replies: [] }, String), null);
  }
  assert.equal(f.menu(false).first.find(item => item.key === 'cover-refresh').label, 'Ask for a cover');
});
