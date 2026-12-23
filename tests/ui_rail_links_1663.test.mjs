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

test('1663 a focused rail link keeps Enter after a pointer gesture, even without a focus ring', async () => {
  const { returnIntent } = await import('../web/pane-keys.mjs');
  const target = {
    isConnected: true, closest: () => null,
    matches: selector => selector.split(', ').includes('#rail [data-href]'),
    getClientRects: () => [{}], getBoundingClientRect: () => ({ left: 8, top: 50, right: 230, bottom: 82 }),
  };
  const doc = { activeElement: target, querySelector: () => null,
    defaultView: { innerWidth: 1440, innerHeight: 920, getComputedStyle: () => ({ opacity: '1' }) } };
  const feed = { contains: () => false, querySelectorAll: () => [] };
  assert.equal(returnIntent({ key: 'Enter', target }, doc, feed, undefined, false), null);
});
