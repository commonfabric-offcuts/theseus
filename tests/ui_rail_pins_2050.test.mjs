import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { RailPins } from '../web/rail-pins.mjs';

function setup(override) {
  const doc = miniDocument(), host = doc.byId('rail'), opened = [], requests = [];
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc, style: {} });
  const rows = Array.from({ length: 11 }, (_, n) => ({
    id: 'm' + n, root_id: 'root' + n, topic_id: 't' + n, topic_title: 'Topic ' + n, title: 'Plan ' + n,
    ...(n % 2 ? { kind: 'message', author_name: 'Lee' } :
      { kind: 'dossier', unread: 3, waits: true, wait_counts: { questions: 2, to_accept: 0 } }),
  }));
  const read = async args => {
    requests.push(args);
    if (override) return override(args);
    const offset = args.cursor?.[1] ?? 0, last = Math.min(offset + Math.min(8, args.limit), rows.length);
    return { total: rows.length, items: rows.slice(offset, last), next_cursor: last < rows.length ? ['page', last] : null };
  };
  const pins = new RailPins({ doc, read, current: () => true, visible: () => true, open: row => opened.push(row),
    failed: assert.fail, changed() {} });
  host.append(pins.section, doc.createElement('ul'));
  return { doc, host, pins, rows, opened, requests };
}

test('pinned rows keep their own order, destinations and focus through badge changes and expansion', async () => {
  const { pins, rows, opened, doc, host } = setup();
  await pins.load();
  assert.equal(host.children[0], pins.section);
  assert.equal(pins.section.hidden, false);
  assert.equal(pins.list.children.length, 8);
  assert.equal(pins.more.textContent, 'Show all 11');
  const [dossier, message] = pins.list.querySelectorAll('button');
  assert.ok(!dossier.dataset.openDossier);
  assert.match(dossier.getAttribute('aria-label'), /Plan 0.*3 new.*Topic 0/);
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
    await pins.load();
    assert.equal(pins.list.querySelector('button'), dossier);
    assert.equal(doc.activeElement, message);
    assert.match(dossier.getAttribute('aria-label'), /8 new/);
  }
  rows.splice(0);
  await pins.load();
  assert.ok(pins.section.hidden);
  assert.equal(pins.list.children.length, 0);
  await message.onclick();
  assert.equal(opened.length, 4);
});

test('Show fewer keeps focus across badge refreshes and only Show all focuses the ninth pin', async () => {
  const { pins, rows, doc, opened } = setup();
  await pins.load();
  for (const unread of [4, 5]) {
    pins.more.focus();
    await pins.more.onclick();
    assert.equal(doc.activeElement, pins.list.querySelectorAll('button')[8]);
    pins.more.focus();
    rows[0] = { ...rows[0], unread };
    await pins.load();
    assert.match(pins.list.querySelector('button').getAttribute('aria-label'), new RegExp(unread + ' new'));
    assert.equal(doc.activeElement === pins.more, true, 'a new reply must not redirect Enter to pin nine');
    await doc.activeElement.onclick();
    assert.deepEqual(opened, []);
    assert.equal(pins.list.children.length, 8);
  }
});

function holdRefresh(pins) {
  const read = pins.read;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  pins.read = async (...args) => {
    pins.read = read;
    const page = await read(...args);
    await gate;
    return page;
  };
  const pending = pins.load();
  assert.equal(pins.section.getAttribute('aria-busy'), 'true');
  return () => { release(); return pending; };
}

for (const expand of [true, false]) {
  const action = expand ? 'Show all 11' : 'Show fewer';
  test(action + ' during a refresh runs once and keeps the focused button', async () => {
    const { pins, doc, rows, requests } = setup();
    const button = pins.more;
    await pins.load();
    if (!expand) await button.onclick();
    for (const unread of [4, 5]) {
      rows[0] = { ...rows[0], unread };
      button.focus();
      const release = holdRefresh(pins);
      assert.equal(button.hidden, false);
      assert.ok(!button.disabled);
      assert.equal(button.textContent, action);
      const count = requests.length;
      button.onclick();
      button.onclick(); // The same label is still on screen.
      assert.equal(doc.activeElement === button, true);
      assert.equal(requests.length, count);
      assert.equal(pins.list.children.length, expand ? 8 : 11);
      await release();
      assert.equal(pins.list.children.length, expand ? 11 : 8);
      assert.equal(button.textContent, expand ? 'Show fewer' : 'Show all 11');
      assert.equal(doc.activeElement === button, true);
      assert.match(pins.list.querySelector('button').getAttribute('aria-label'), new RegExp(unread + ' new'));
      assert.equal(pins.section.getAttribute('aria-busy'), null);
      await button.onclick();
    }
  });
}

test('queued pin presses respect a focus move, a shorter list and an in-flight toggle', async () => {
  const { pins, rows, doc, host, requests } = setup();
  await pins.load();
  pins.more.focus();
  let release = holdRefresh(pins);
  pins.more.onclick();
  host.focus();
  await release();
  assert.equal(doc.activeElement === host, true);
  assert.equal(pins.list.children.length, 11);
  const collapse = pins.more.onclick();
  pins.more.onclick();
  await collapse;
  assert.equal(pins.list.children.length, 8);
  rows.splice(8);
  release = holdRefresh(pins);
  const count = requests.length;
  pins.more.onclick();
  await release();
  assert.equal(pins.more.hidden, true);
  assert.equal(requests.length, count);
  assert.ok(!pins.expanded);
});

test('access loss and retirement discard pending pin presses in either direction', async () => {
  for (const retire of [false, true]) for (const expand of [true, false]) {
    const { pins, requests } = setup();
    await pins.load();
    if (!expand) await pins.more.onclick();
    pins.visible = () => false;
    const release = holdRefresh(pins);
    const count = requests.length;
    pins.more.onclick();
    if (retire) pins.clear();
    else pins.invalidate(true);
    await release();
    assert.equal(pins.rows.size, 0);
    assert.equal(requests.length, count);
    await pins.load();
    assert.equal(pins.list.children.length, retire || expand ? 8 : 11);
  }
});

test('a whisper removes unverified pins immediately and a fresh read restores the expanded list', async () => {
  const { TopicPins } = await import('../web/topic-pins.mjs');
  const { pins, opened, rows, doc, host } = setup();
  const strip = Object.assign(Object.create(TopicPins.prototype), {
    topicId: 'current', rows: new Map(), schedule() {},
    railChanged: lost => pins.invalidate(lost),
  });
  await pins.load();
  await pins.more.onclick();
  pins.visible = () => false;
  for (let cycle = 0; cycle < 2; cycle++) {
    const stale = pins.list.querySelectorAll('button')[8];
    stale.focus();
    pins.section.getBoundingClientRect = () => ({ height: 612.5 });
    pins.list.getBoundingClientRect = () => ({ height: 532.5 });
    strip.changed({ resource_kind: 'whisper', resource_id: 'another' });
    pins.invalidate(true);
    assert.equal(pins.section.hidden, false);
    assert.equal(pins.section.style.height, '612.5px');
    assert.equal(pins.list.style.height, '532.5px');
    assert.equal(pins.list.children.length, 11);
    assert.ok(pins.list.children.every(item => item.getAttribute('aria-hidden') === 'true'));
    assert.equal(pins.list.text, '');
    assert.equal(pins.rows.size, 0);
    assert.equal(pins.section.querySelector('button, [data-rail-pin]'), null);
    assert.equal(pins.list.querySelector('[aria-label]'), null);
    assert.equal(doc.activeElement === pins.section, true);
    await pins.more.onclick();
    assert.equal(pins.expanded, true);
    await stale.onclick();
    assert.equal(opened.length, cycle);
    await pins.load();
    assert.equal(pins.list.children.length, 11);
    assert.equal(pins.section.style.height, '');
    assert.equal(pins.list.style.height, '');
    assert.equal(pins.more.textContent, 'Show fewer');
    assert.equal(doc.activeElement === pins.list.querySelectorAll('button')[8], true);
    await stale.onclick();
    assert.equal(opened.length, cycle);
    await doc.activeElement.onclick();
    assert.equal(opened.at(-1), rows[8]);
  }
  // A different gesture wins. A revoked destination falls back in the old pin order.
  pins.invalidate(true);
  host.focus();
  await pins.load();
  assert.equal(doc.activeElement === host, true);
  pins.list.querySelectorAll('button')[8].focus();
  pins.invalidate(true);
  const next = rows[9];
  rows.splice(8, 1);
  rows.unshift(rows.pop()); // The next surviving pin is no longer at the old index.
  await pins.load();
  assert.equal(JSON.parse(doc.activeElement.dataset.railPin)[2], next.id);
  assert.equal(pins.list.children.length, 10);
  pins.clear();
  await pins.load();
  assert.equal(pins.list.children.length, 8, 'retiring the rail resets expansion');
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
    pins.visible = () => false;
    pins.expanded = true;
    await pins.load();
    const buttons = () => pins.list.querySelectorAll('button');
    const remove = async (index, count, ...added) => {
      if (masked) pins.invalidate(true);
      rows.splice(index, count, ...added);
      await pins.load();
    };
    buttons().at(-1).focus();
    await remove(10, 1);
    assert.equal(doc.activeElement === buttons().at(-1), true, 'previous survives');
    await remove(0, 10, { ...rows[0], id: 'different' });
    const label = pins.section.children[0];
    assert.equal(label.tagName, 'H3');
    assert.equal(doc.activeElement === label, true, 'no former neighbor remains');
    pins.invalidate(true);
    await pins.load();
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
  const { pins } = setup();
  await pins.load();
  pins.visible = () => false;
  pins.list.querySelector('button').focus();
  pins.invalidate(true);
  const target = pins.section;
  target.matches = selector => selector === '#things .rail-pins[data-verifying]' && !!target.dataset.verifying;
  const doc = { activeElement: target, querySelector: () => null };
  const feed = { contains: () => false, querySelectorAll: () => [] };
  const event = { key: 'Enter', target, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
  assert.equal(returnIntent(event, doc, feed, undefined, false), null);
  target.onkeydown(event);
  assert.ok(event.prevented && event.stopped);
  await pins.load();
  assert.deepEqual(returnIntent(event, doc, feed, undefined, false), {});
});

test('permission loss and retirement discard already painted rows and late replies', async () => {
  let resolve;
  const { pins, rows, opened } = setup(() => new Promise(done => { resolve = done; }));
  const answer = { items: rows.slice(0, 2), total: 2, next_cursor: null };
  const initial = pins.load();
  resolve(answer);
  await initial;
  const button = pins.list.querySelector('button');
  const pending = pins.load();
  pins.clear();
  assert.ok(pins.section.hidden);
  resolve(answer);
  await pending;
  assert.equal(pins.list.children.length, 0);
  await button.onclick();
  assert.deepEqual(opened, []);
});

test('Show fewer survives a stale cursor while the retry hides unverified pins', async () => {
  let revision = 'old', retried = false;
  const { pins, rows, doc } = setup(({ limit, cursor }) => {
    if (cursor && cursor[0] !== revision) {
      throw Object.assign(Error('Changed'), { details: { error: { code: 'INVALID_ARGUMENT' } } });
    }
    if (!cursor && revision === 'new') {
      retried = true;
      assert.equal(pins.section.querySelector('button'), null);
      assert.equal(pins.list.text, '');
      assert.equal(doc.activeElement === pins.section, true);
    }
    const start = cursor?.[1] ?? 0, end = start + limit;
    return { total: rows.length, items: rows.slice(start, end), next_cursor: end < rows.length ? [revision, end] : null };
  });
  rows.splice(0, rows.length, ...Array.from({ length: 101 }, (_, i) => ({
    ...rows[0], id: 'm' + i, root_id: 'm' + i, topic_id: 't' + (i % 3),
  })));
  pins.expanded = true;
  await pins.load();
  assert.equal(pins.list.children.length, 101);
  pins.more.focus();
  const release = holdRefresh(pins);
  pins.more.onclick();
  rows[0] = { ...rows[0], title: 'Renamed' };
  revision = 'new';
  await release();
  assert.ok(retried);
  assert.equal(pins.list.children.length, 8);
  assert.match(pins.list.querySelector('button').getAttribute('aria-label'), /Renamed/);
  assert.equal(pins.more.textContent, 'Show all 101');
  assert.equal(doc.activeElement === pins.more, true);
});

test('a changed visible set during Show all drops the old list and reloads from page one', async () => {
  const { pins, rows, requests } = setup(({ cursor }) => {
    if (cursor) throw Object.assign(Error('Changed'), { details: { error: { code: 'INVALID_ARGUMENT' } } });
    if (requests.length === 3) return { total: 0, items: [], next_cursor: null };
    return { total: 10, items: rows.slice(0, 8), next_cursor: ['first', 8] };
  });
  pins.expanded = true;
  await pins.load();
  assert.ok(pins.section.hidden);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].cursor, undefined);
});

test('a cross-topic membership loss drops pins immediately while ordinary activity preserves Show all', async () => {
  const { TopicPins } = await import('../web/topic-pins.mjs');
  const { pins } = setup();
  const strip = Object.assign(Object.create(TopicPins.prototype), {
    topicId: 'current', rows: new Map(), schedule() {},
    railChanged: lost => pins.invalidate(lost),
  });
  pins.expanded = true;
  await pins.load();
  pins.visible = () => false;
  strip.changed({ resource_kind: 'topic', resource_id: 'another' });
  assert.equal(pins.list.children.length, 11);
  strip.changed({ resource_kind: 'participation', resource_id: 'another' });
  assert.equal(pins.list.text, '');
  assert.equal(pins.section.querySelector('button, [data-rail-pin], [aria-label]'), null);
  assert.equal(pins.rows.size, 0);
});

test('an unreadable rail fails closed and a fresh read can restore it', async () => {
  const { pins, rows, requests } = setup(() => {
    if (requests.length === 2) throw Object.assign(Error(), { details: { error: { code: 'FORBIDDEN' } } });
    return { total: 1, items: rows.slice(0, 1), next_cursor: null };
  });
  pins.visible = () => false;
  for (const count of [1, 0, 1]) {
    if (!count) pins.invalidate(true);
    await pins.load();
    assert.equal(pins.section.dataset.verifying, undefined);
    assert.equal(pins.list.children.length, count);
    assert.equal(pins.section.hidden, !count);
  }
});

test('an interrupted read offers the pinned rows retry and restores the list on each attempt', async () => {
  const { pins, rows, requests } = setup(() => {
    if (requests.length % 2) throw new TypeError('Offline');
    return { total: 1, items: rows.slice(0, 1), next_cursor: null };
  });
  for (let n = 0; n < 2; n++) {
    await pins.load();
    assert.equal(pins.list.children.length, 0);
    assert.equal(pins.section.hidden, false);
    assert.equal(pins.more.hidden, false);
    assert.equal(pins.more.textContent, 'Pinned rows did not load. Try again.');
    await pins.more.onclick();
    assert.equal(pins.list.children.length, 1);
    assert.equal(pins.more.hidden, true);
    assert.ok(!pins.expanded);
  }
});

test('cross-topic landing uses the current unread message and sends only canonical roots as dossier addresses', async () => {
  const { readFile } = await import('node:fs/promises');
  const { topicTarget, routeHref, parseRoute } = await import('../web/topic-navigation.mjs');
  const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const action = app.slice(app.indexOf('async function openRailPin('), app.indexOf('async function jumpOpenDossierUnread('));
  const row = { topic_id: 'harbor', topic_title: 'Harbor walks', id: 'old', root_id: 'canonical',
    kind: 'dossier', oldest_unread: { id: 'stale' } };
  const opener = { isConnected: true };
  let wanted;
  const env = { topic: { id: 'trail' }, topicTarget, shell: {}, canReadOpenDossiers: () => true,
    landingSerial: 0, listAccessEpoch: 0, readDossierUnread: async (tid, root, current) => {
      assert.equal(tid, row.topic_id);
      assert.equal(root, row.root_id);
      assert.ok(current());
      return wanted;
    }, openDestination: destination => destination };
  const open = new Function(...Object.keys(env), action + '\nreturn openRailPin;')(...Object.values(env));
  for (const id of ['reply', 'canonical', null, 'another-reply']) {
    wanted = id && { id };
    const target = await open(row, opener);
    const expected = id || row.root_id;
    assert.equal(target.message, expected);
    assert.equal(target.land, expected === row.root_id ? 'dossier' : true);
    assert.deepEqual(parseRoute(new URL(routeHref(target), 'https://fixture.invalid/')), target);
  }
  const message = await open({ ...row, kind: 'message', id: 'precise' }, opener);
  assert.equal(message.message, 'precise');
  assert.notEqual(message.land, 'dossier');
});
