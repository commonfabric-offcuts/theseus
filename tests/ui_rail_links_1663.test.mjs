import test from 'node:test';
import assert from 'node:assert/strict';
import { PeopleRail } from '../web/person-pages.mjs';
import { OutlineMenus } from '../web/outline-menus.mjs';
import { Element } from './fixtures/mini_dom.mjs';
import { foldFixture } from './fixtures/rail_topic_fold_1161.mjs';
import { outline1163, star1163 } from './fixtures/starred_unread_1163.mjs';

class Row extends Element {
  get firstChild() { return this.children[0]; }
  get lastChild() { return this.children.at(-1); }
  after(node) { this.parent.insertBefore(node, this.parent.children[this.parent.children.indexOf(this) + 1]); }
}

for (const strip of [null, { hideTip() {} }]) {
  test('1663 cached People ' + (strip ? 'tile' : 'row') + ' follows the first private thread', () => {
    const calls = [], person = { id: 'third', name: 'Jordan Ruiz', dm_topic_id: null };
    const handles = { personPage: { id: 'third', show: (...args) => calls.push(args) } };
    const rail = new PeopleRail({ doc: { createElement: tag => new Row(tag) }, handles,
      open: (...args) => calls.push(args) });
    const row = rail.personButton(person, strip);
    assert.equal(row.dataset.href, '?person=third');
    assert.equal(row.getAttribute('role'), 'link');
    assert.equal(row.tabIndex, 0);
    assert.equal(row.getAttribute('aria-current'), 'page');
    row.onclick();
    handles.personPage = null;
    assert.equal(rail.personButton({ ...person, dm_topic_id: 'dm' }, strip), row);
    assert.equal(row.dataset.href, '?topic=dm');
    assert.equal(row.getAttribute('href'), null);
    assert.equal(row.getAttribute('aria-current'), null);
    row.onclick();
    assert.deepEqual(calls, [['messages', true], [{ kind: 'topic', id: 'dm' }, person.name]]);
  });
}

test('1663 topic menu opens the stored unread landing without adding a native link', t => {
  const f = foldFixture({ count: 3 });
  t.after(f.close);
  f.rail.outline = true;
  const row = f.rail.row({ ...f.rows[0], id: 'garden', unread: 2 });
  assert.equal(row.dataset.href, '?topic=garden&at=unread');
  assert.equal(row.getAttribute('href'), null);
  const calls = [], doc = { defaultView: { open: (...args) => calls.push(args) } };
  const menu = Object.create(OutlineMenus.prototype);
  menu.outline = { doc };
  menu.linkItems(row, [], () => true)[0].act();
  menu.linkItems(row, [], () => false)[0].act();
  assert.deepEqual(calls, [['?topic=garden&at=unread', '_blank', 'noopener']]);
});

test('1663 starred dossiers and pages leave the tab stop and role to KeyTree', t => {
  for (const pages of [false, true]) {
    const f = outline1163(t, { pages });
    f.paint(pages ? [{ item_id: 'note', owner_scope: { kind: 'topic', id: 'topic' }, title: 'Plan' }] : [star1163('root')]);
    const row = f.state.box.children[0];
    assert.match(row.dataset.href, pages ? /note/ : /message=root&land=dossier/);
    assert.equal(row.getAttribute('href'), null);
    assert.notEqual(row.getAttribute('role'), 'link');
    assert.notEqual(row.tabIndex, 0);
  }
});

test('1663 Enter uses a single click and auxiliary click uses the latest nested target', async () => {
  const { railLink, railLinkGestures } = await import('../web/rail-links.mjs');
  const calls = [], listeners = {}, doc = { defaultView: { open: (...args) => calls.push(args) } };
  railLinkGestures(doc, (_, name, fn) => { listeners[name] = fn; });
  const row = new Row('a'), title = new Row('span');
  row.append(title);
  row.click = () => calls.push('click');
  railLink(row, '?topic=first');
  const send = (type, extra) => {
    const event = { target: title, preventDefault() { this.defaultPrevented = true; }, ...extra };
    listeners[type](event);
    return event.defaultPrevented;
  };
  assert.ok(send('keydown', { key: 'Enter' }));
  const person = new Row('button');
  railLink(person, '?person=third');
  person.click = () => calls.push('person');
  assert.ok(send('keydown', { key: 'Enter', target: person }));
  send('keydown', { key: 'Enter', shiftKey: true });
  send('keydown', { key: 'Enter', isComposing: true });
  send('auxclick', { button: 2 });
  send('click', { button: 0, metaKey: true, defaultPrevented: true });
  railLink(row, '?topic=second');
  assert.ok(send('auxclick', { button: 1 }));
  send('auxclick', { button: 1, target: new Row('a') });
  assert.deepEqual(calls, ['click', 'person', ['?topic=second', '_blank', 'noopener']]);
});

test('1663 departure waits for a rail name write and leaves ordinary links native', async () => {
  const { Shell } = await import('../web/in-place-navigation.mjs');
  const { trackRailNameWrite } = await import('../web/quick-create.mjs');
  const assigned = [], doc = {}, location = { href: 'https://test.invalid/?topic=t1', assign: to => assigned.push(to) };
  const shell = Object.assign(Object.create(Shell.prototype), {
    doc, win: { location }, listeners: [], guards: [], dropOpening() {}, reads: { depart() {} }
  });
  const link = new Row('a');
  link.hasAttribute = name => link.getAttribute(name) !== null;
  const click = () => {
    const event = { target: link, button: 0, preventDefault() { this.defaultPrevented = true; } };
    shell.followLink(event);
    return event.defaultPrevented;
  };
  let finish;
  trackRailNameWrite(doc, new Promise(resolve => { finish = resolve; }));
  link.dataset.href = '?topic=t2';
  assert.ok(click());
  assert.deepEqual(assigned, []);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(assigned, ['https://test.invalid/?topic=t2']);
  delete link.dataset.href;
  link.setAttribute('href', link.href = 'https://example.org/');
  assert.ok(!click());
  assert.equal(assigned.length, 1);
});

// The page resolves Return during capture. The rail handles a surviving
// key in bubble, including native People buttons with their own click action.
for (const kind of ['topic', 'person-row', 'ol-tile', 'ol-name']) {
  test('1922 rail Return requires a painted keyboard ring on ' + kind, async () => {
    const { returnInput, returnIntent } = await import('../web/pane-keys.mjs');
    const { railLinkGestures } = await import('../web/rail-links.mjs');
    const listeners = {}, lit = [], clicks = [];
    const button = kind === 'ol-tile' || kind === 'person-row';
    const box = { left: 8, top: 50, right: 230, bottom: 82 };
    const visible = { isConnected: true, getClientRects: () => [box], getBoundingClientRect: () => box };
    const parent = { ...visible, matches: s => s === '.ol-row', closest: () => null };
    const row = {
      ...visible, parentElement: parent, dataset: { href: '?topic=one' },
      closest: s => s === '[data-href]' ? row : null,
      matches: s => s.split(', ').some(part => part === '#rail [data-href]' || part === '.' + kind ||
        (part === 'button' && button) || (part === ':focus-visible' && row.keyboard)),
      click: () => clicks.push(kind),
    };
    const ring = kind === 'ol-name' ? parent : row;
    const doc = { activeElement: row, querySelector: () => null,
      defaultView: { innerWidth: 1440, innerHeight: 920, getComputedStyle: el => ({
        opacity: '1', outlineStyle: el.painted ? 'solid' : 'none', outlineWidth: el.painted ? '2px' : '0px',
      }) } };
    const feed = { contains: () => false, querySelectorAll: () => lit };
    railLinkGestures(doc, (_, name, fn, capture) => { listeners[capture ? 'capture-' + name : name] = fn; });
    const key = () => ({ key: 'Enter', target: row, preventDefault() { this.defaultPrevented = true; } });
    const firstFeed = returnInput(doc);
    const intent = () => returnIntent(key(), doc, feed, undefined, returnInput(doc).keyboard !== false);

    ring.painted = true;
    assert.deepEqual(intent(), {}, 'pointer focus takes no Return');
    const stale = key();
    listeners.keydown(stale);
    assert.equal(Boolean(stale.defaultPrevented), button, 'suppress native button activation');
    // A cold workspace has the shell but no feed key handler. A cancelled
    // pointer press leaves focus behind. Enter itself can turn the outline on.
    listeners['capture-pointerdown']({ target: row });
    row.keyboard = true;
    assert.deepEqual(intent(), {}, 'the first Enter cannot confer keyboard ownership');
    for (const keyName of ['Shift', 'Enter', 'Enter']) {
      const first = { ...key(), key: keyName };
      listeners['capture-keydown'](first);
      listeners.keydown(first);
      assert.deepEqual(clicks, [], 'a pointer-focused link stays inactive on Return');
      assert.equal(Boolean(first.defaultPrevented), button && keyName === 'Enter');
    }
    // There is no feed during the move. The next feed sees the Tab that
    // reached this link on the workspace before the topic opened.
    listeners['capture-keydown']({ key: 'Tab' });
    assert.equal(returnInput(doc), firstFeed);
    assert.equal(intent(), null, 'a remounted feed yields to the keyboard ring');
    ring.painted = false;
    lit.push({ ...visible, matches: () => false, closest: () => null });
    assert.equal(intent().entry, lit[0], 'the lit card suppressed the ring');
    listeners.keydown(key());
    lit.pop();
    ring.painted = true;
    box.left = -100; box.right = -1;
    assert.deepEqual(intent(), {}, 'a clipped rail link takes no Return');
    listeners.keydown(key());
    assert.deepEqual(clicks, []);
    box.left = 8; box.right = 230;
    for (let pass = 1; pass <= 2; pass++) {
      assert.equal(intent(), null);
      const event = key();
      listeners.keydown(event);
      assert.ok(event.defaultPrevented);
      assert.equal(clicks.length, pass);
    }
  });
}
