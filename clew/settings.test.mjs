import assert from 'node:assert/strict';
import test from 'node:test';
import { readingOptions } from './src/reading-options.mjs';
import { settingsLinks } from './src/settings.mjs';

const reader = { instance_id: 'garden', actor: 'river' };

function browser(data = new Map()) {
  const flags = new Set(), events = [];
  const documentElement = {
    toggleAttribute(key, value) { if (value) flags.add(key); else flags.delete(key); },
    hasAttribute: key => flags.has(key),
    dispatchEvent: event => events.push([event.type, event.detail]),
  };
  const localStorage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  return { document: { documentElement }, CustomEvent, localStorage, events, flags };
}

test('Reading choices persist only within the same instance and actor', () => {
  const storage = new Map(), first = browser(storage);
  const options = readingOptions(first, reader);
  assert.deepEqual([...first.flags], []);
  options.set('shrink', true);
  options.set('shrink', true);
  options.set('unlit', true);
  options.set('expanded', true);
  assert.deepEqual(first.events, ['shrink', 'unlit', 'expanded'].map(k => ['readingchoice', k]));
  assert.deepEqual([...storage.values()].map(value => JSON.parse(value)), [{ shrink: true, unlit: true, expanded: true }]);
  const other = browser(storage);
  assert.equal(readingOptions(other, reader).get('expanded'), true);
  readingOptions(other, { ...reader, actor: 'lake' });
  assert.equal(other.flags.size, 0);
  readingOptions(other, { ...reader, instance_id: 'park' });
  assert.equal(other.flags.size, 0);
});

test('Only boolean values for the three known choices reach the page', () => {
  for (const value of ['{', 'null', 'false', '{"unlit":"true","expanded":1,"extra":true}']) {
    const win = browser();
    win.localStorage.getItem = () => value;
    const options = readingOptions(win, reader);
    options.set('bad flag', true);
    options.set('shrink', 'true');
    assert.equal(win.flags.size, 0);
    assert.deepEqual(win.events, []);
  }
});

test('Blocked storage still applies the current choice, even if both reads and writes throw', () => {
  const win = browser();
  Object.defineProperty(win, 'localStorage', { get() { throw Error('blocked'); } });
  const options = readingOptions(win, reader);
  assert(options.temporary);
  options.set('unlit', true);
  assert(options.get('unlit'));
  options.set('unlit', false);
  assert(!options.get('unlit'));
  assert(options.temporary);
});

test('Failed save warns immediately and a later successful save includes the temporary values', () => {
  const win = browser();
  let saved;
  win.localStorage.setItem = () => { throw Error('full'); };
  const options = readingOptions(win, reader);
  options.set('shrink', true);
  assert(options.temporary);
  win.localStorage.setItem = (_, s) => { saved = JSON.parse(s); };
  options.set('expanded', true);
  assert(!options.temporary);
  assert.deepEqual(saved, { shrink: true, unlit: false, expanded: true });
});

test('The full page keeps every section and exposes People only with explicit access', () => {
  for (const people_admin of [false, undefined, 'true', 1]) {
    const links = settingsLinks({ people_admin }, 'north & west');
    assert.deepEqual(links.map(row => row.label), ['Account', 'Notifications', 'Keys and gestures',
      'Group chats', 'Health', 'Appearance', 'Reading on today’s page', 'Side rail', 'Help']);
    for (const { label, path, href } of links) {
      assert.match(path, /^Settings, then /);
      assert.equal(href, label === 'Health' ? '/?health' : '/?topic=north%20%26%20west');
    }
  }
  const links = settingsLinks({ people_admin: true });
  assert.equal(links.find(row => row.label === 'People').href, '/?people');
  assert.equal(links.find(row => row.label === 'Account').href, '/');
});
