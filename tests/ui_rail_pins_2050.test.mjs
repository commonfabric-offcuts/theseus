import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { RailPins } from '../web/rail-pins.mjs';

function setup() {
  const doc = miniDocument(), host = doc.byId('rail'), opened = [], menus = [];
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc, style: {} });
  const rows = Array.from({ length: 11 }, (_, n) => ({
    id: 'm' + n, root_id: n % 2 ? 'm0' : 'm' + n, title: 'Plan ' + n, author_name: 'Lee', pinned_ms: 100 - n,
    ...(n % 2 ? { kind: 'message' } :
      { kind: 'dossier', unread: 3, waits: true, wait_counts: { questions: 2, to_accept: 0 } }),
  }));
  let active = true;
  const pins = new RailPins({ doc, current: () => active, open: row => opened.push(row),
    menu: (...args) => menus.push(args), failed: assert.fail, changed() {} });
  host.append(pins.section, doc.createElement('ul'));
  return { doc, host, pins, rows, opened, menus, retire() { active = false; pins.clear(); } };
}

test('pinned rows keep their own order, destinations and focus through badge changes and expansion', async () => {
  const { pins, rows, opened, doc, host } = setup();
  pins.update(rows);
  assert.equal(host.children[0], pins.section);
  assert.equal(pins.section.hidden, false);
  assert.equal(pins.list.children.length, 8);
  assert.equal(pins.more.textContent, 'Show all 11');
  const [dossier, message] = pins.list.querySelectorAll('button');
  assert.ok(!dossier.dataset.openDossier);
  assert.match(dossier.getAttribute('aria-label'), /Lee · Plan 0.*3 new/);
  assert.equal(dossier.querySelector('.open-dossier-unread').textContent, '2');
  assert.match(message.getAttribute('aria-label'), /Lee.*Plan 1/);
  for (let n = 0; n < 2; n++) {
    await dossier.onclick();
    await message.onclick();
    assert.deepEqual(opened.slice(-2), rows.slice(0, 2));
    pins.more.focus();
    await pins.more.onclick();
    assert.equal(pins.list.children.length, 11);
    assert.equal(doc.activeElement, pins.list.querySelectorAll('button')[8]);
    await pins.more.onclick();
    assert.equal(pins.list.children.length, 8);
    message.focus();
    rows[0] = { ...rows[0], unread: 8, waits: false, wait_counts: undefined };
    pins.update(rows);
    assert.equal(pins.list.querySelector('button'), dossier);
    assert.equal(doc.activeElement, message);
    assert.match(dossier.getAttribute('aria-label'), /8 new/);
  }
  rows.splice(0);
  pins.update(rows);
  assert.ok(pins.section.hidden);
  assert.equal(pins.list.children.length, 0);
  await message.onclick();
  assert.equal(opened.length, 4);
});

test('Show fewer keeps focus across badge refreshes and only Show all focuses the ninth pin', async () => {
  const { pins, rows, doc, opened } = setup();
  pins.update(rows);
  for (const unread of [4, 5]) {
    pins.more.focus();
    await pins.more.onclick();
    assert.equal(doc.activeElement, pins.list.querySelectorAll('button')[8]);
    pins.more.focus();
    rows[0] = { ...rows[0], unread };
    pins.update(rows);
    assert.match(pins.list.querySelector('button').getAttribute('aria-label'), new RegExp(unread + ' new'));
    assert.equal(doc.activeElement === pins.more, true, 'a new reply must not redirect Enter to pin nine');
    await doc.activeElement.onclick();
    assert.deepEqual(opened, []);
    assert.equal(pins.list.children.length, 8);
  }
});

test('verified removals keep a keyboard path through surviving pins, replacement pins and an empty rail', async () => {
  for (const masked of [false, true]) {
    const { pins, doc, rows, host } = setup();
    const dock = doc.createElement('details'), heading = doc.createElement('summary');
    const other = doc.createElement('details'), following = doc.createElement('summary');
    dock.className = other.className = 'things-sec';
    dock.append(heading, pins.section);
    other.append(following);
    host.append(dock, other);
    dock.nextElementSibling = other;
    following.getClientRects = () => [{}];
    pins.expanded = true;
    pins.update(rows);
    const buttons = () => pins.list.querySelectorAll('button');
    const remove = async (index, count, ...added) => {
      if (masked) pins.mask();
      rows.splice(index, count, ...added);
      pins.update(rows);
    };
    buttons().at(-1).focus();
    await remove(10, 1);
    assert.equal(doc.activeElement === buttons().at(-1), true, 'previous survives');
    await remove(0, 10, { ...rows[0], id: 'different' });
    const label = pins.section.children[0];
    assert.equal(label.tagName, 'H3');
    assert.equal(doc.activeElement === label, true, 'no former neighbor remains');
    pins.mask();
    pins.update(rows);
    assert.equal(doc.activeElement === label, true, 'a second verification keeps the heading usable');
    label.onkeydown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} });
    assert.equal(doc.activeElement === buttons()[0], true);
    await remove(0, 1);
    assert.equal(pins.section.hidden, true);
    assert.equal(doc.activeElement === following, true, 'next visible heading');
  }
});

test('Enter while verifying pins cannot invoke the page composer or a rail action', async () => {
  const { returnIntent } = await import('../web/pane-keys.mjs');
  const { pins, rows } = setup();
  pins.update(rows);
  pins.list.querySelector('button').focus();
  pins.mask();
  const target = pins.section;
  target.matches = selector => selector === '#things .rail-pins[data-verifying]' && !!target.dataset.verifying;
  const doc = { activeElement: target, querySelector: () => null };
  const feed = { contains: () => false, querySelectorAll: () => [] };
  const event = { key: 'Enter', target, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
  assert.equal(returnIntent(event, doc, feed, undefined, false), null);
  target.onkeydown(event);
  assert.ok(event.prevented && event.stopped);
  pins.update(rows);
  assert.deepEqual(returnIntent(event, doc, feed, undefined, false), {});
});


test('dual pins share the newest slot and dossier marks while replies keep their own rows', () => {
  const { pins, rows, menus } = setup();
  const opening = { ...rows[0], title: 'Opening words', kind: 'message', pinned_ms: 102 };
  const reply = { ...rows[1], pinned_ms: 101 };
  const set = [rows[0], reply, opening, { ...rows[2], moved: true }, { ...rows[4], kind: 'cover' }];
  pins.update(set);
  const [both, single] = pins.list.querySelectorAll('button');
  assert.equal(pins.rows.size, 2);
  assert.match(both.getAttribute('aria-label'), /Lee · Plan 0.*waits on you/);
  assert.equal(both.querySelector('.open-dossier-detail').hidden, true);
  assert.match(single.getAttribute('aria-label'), /Lee · Plan 1/);
  const menu = button => button.listeners.keydown({ target: button, key: 'ContextMenu', preventDefault() {}, stopPropagation() {} });
  menu(both);
  assert.equal(menus[0][0], rows[0]);
  assert.equal(menus[0][3].opening, opening);
  assert.equal(menus[0][3].current(), true);
  pins.update([rows[0], reply]);
  assert.equal(menus[0][3].current(), false);
  assert.equal(pins.list.querySelector('button'), single);
  pins.update([opening, reply]);
  assert.match(pins.list.querySelector('button').getAttribute('aria-label'), /Opening words/);
  menu(both);
  assert.equal(menus.length, 1);
});

test('ties use reverse saved order and Show all counts distinct visible destinations', () => {
  const { pins, rows } = setup();
  pins.update([...rows.map(row => ({ ...row, pinned_ms: 0 })), { ...rows[0], kind: 'message', pinned_ms: 0 }]);
  assert.equal(pins.more.textContent, 'Show all 11');
  assert.deepEqual([...pins.rows.values()].slice(0, 3).map(entry => entry.row.id), ['m0', 'm10', 'm9']);
  pins.more.onclick();
  assert.equal(pins.rows.size, 11);
  pins.update(rows.slice(0, 8));
  assert.ok(pins.more.hidden);
  pins.update(rows);
  assert.equal(pins.rows.size, 8);
});

test('permission loss and retirement discard already painted rows and late replies', () => {
  const { pins, rows, opened, retire } = setup();
  pins.update(rows);
  pins.more.onclick();
  const button = pins.list.querySelector('button');
  pins.mask();
  assert.equal(pins.items.length, 0);
  assert.equal(pins.list.querySelectorAll('button').length, 0);
  button.onclick();
  pins.more.onclick();
  assert.deepEqual(opened, []);
  pins.update(rows);
  assert.equal(pins.rows.size, 11);
  retire();
  pins.update(rows);
  assert.equal(pins.rows.size, 0);
  assert.ok(pins.section.hidden);
});

test('masking pins keeps a reserved height without retaining controls or invoking a read', () => {
  const { pins, rows, doc } = setup();
  pins.update(rows);
  pins.section.getBoundingClientRect = () => ({ height: 305 });
  const message = pins.list.querySelectorAll('button')[1];
  message.focus();
  pins.mask();
  assert.equal(pins.section.style.height, '305px');
  assert.equal(doc.activeElement === pins.section, true);
  pins.update(rows);
  assert.equal(pins.section.style.height, '');
  assert.equal(doc.activeElement === pins.list.querySelectorAll('button')[1], true);
  assert.notEqual(doc.activeElement === message, true);
});

test('a topic with no visible message or dossier pins leaves no rail controls', () => {
  const { pins, rows } = setup();
  pins.update(rows);
  pins.update(['cover', 'page', 'picture', 'wiki_page', 'file', 'link'].map(kind => ({ ...rows[0], kind }))
    .concat({ ...rows[1], moved: true, destination: { id: 'elsewhere' } }));
  assert.ok(pins.section.hidden);
  assert.equal(pins.list.children.length, 0);
});

test('joined dossier pins retain their separate targets and prefer the canonical root even when older', () => {
  const { pins, rows, menus } = setup();
  const root = rows[0], opening = { ...root, kind: 'message', pinned_ms: 104 };
  const alias = { ...root, id: 'alias', joined_title: 'Earlier title', pinned_ms: 103 };
  for (const stamp of [103, 92]) {
    pins.update([opening, root, { ...alias, pinned_ms: stamp }]);
    assert.equal(pins.items.length, 1);
    const button = pins.list.querySelector('button');
    button.listeners.keydown({ target: button, key: 'ContextMenu', preventDefault() {}, stopPropagation() {} });
    const [target, , , options] = menus.at(-1);
    assert.equal(target.id, root.id);
    assert.equal(options.opening, opening);
    assert.deepEqual(options.joined.map(pin => pin.id), ['alias']);
    pins.update([opening, alias]);
    assert.equal(options.current(), false);
    assert.equal(pins.items[0].pin.id, 'alias');
  }
});

test('dossier activation looks up the current oldest unread each time and replies land exactly', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const action = app.slice(app.indexOf('async function openRailPin('), app.indexOf('async function readDossierUnread('));
  let wanted, landed;
  const env = { topic: { id: 'orchard' }, shell: {}, canReadOpenDossiers: () => true,
    panes: {}, landingSerial: 0, readingGesture: 0, listAccessEpoch: 0, followDossierJump: run => run(),
    readDossierUnread: async (id, root, current) => {
      assert.equal(id, 'orchard');
      assert.equal(root, 'canonical');
      assert.ok(current());
      return wanted;
    }, landUnreadMessage: async message => { landed = message.id; return true; },
    jumpOpenDossier: root => { landed = root; },
    landOnMessage: (id, { exact }) => { assert.ok(exact); landed = id; } };
  const open = new Function(...Object.keys(env), action + '\nreturn openRailPin;')(...Object.values(env));
  const { pins, rows } = setup();
  pins.open = open;
  pins.update([{ ...rows[0], root_id: 'canonical', oldest_unread: { id: 'stale' } }, rows[1]]);
  for (const id of ['first', 'second', null]) {
    wanted = id && { id };
    await pins.list.querySelector('button').onclick();
    assert.equal(landed, id ?? 'canonical');
  }
  await pins.list.children[1].querySelector('button').onclick();
  assert.equal(landed, rows[1].id);
});
