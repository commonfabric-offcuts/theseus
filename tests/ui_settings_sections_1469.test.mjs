import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { settingsPageRows } from '../web/rail-prefs.mjs';
import { HealthPage } from '../web/health.mjs';
import { PeopleAdminPage } from '../web/people-admin-page.mjs';

test('Health search uses row titles, resolves a fresh row after a repaint and excludes details', async () => {
  const doc = miniDocument(), host = doc.byId('health');
  const page = new HealthPage({ doc, host, read: async () => ({
    red: [], runner: { live: true }, agents: [], queue_audit: 'Private detail',
  }) });
  const runner = settingsPageRows('Health', host).find(row => row.title === 'Agent runner');
  assert.equal(runner.find(), undefined);
  await page.load();
  const first = runner.find();
  assert.equal(first.dataset.key, 'runner');
  const titles = settingsPageRows('Health', host).map(row => row.title);
  assert.equal(titles.filter(title => title === 'Agent runner').length, 1);
  assert.ok(titles.includes('Audit'));
  assert.ok(!titles.includes('Speed'), 'a loaded answer replaces the default list with its actual rows');
  assert.ok(!titles.includes('Private detail'));
  page.paint();
  assert.notEqual(runner.find(), first);
  assert.equal(runner.find().dataset.key, 'runner');
});

test('the first Health search resolves Passkey helper and Database contention without reading until selection', async () => {
  const doc = miniDocument(), host = doc.byId('health');
  let reads = 0;
  const page = new HealthPage({ doc, host, read: async () => {
    reads++;
    return { red: [], runner: { live: true }, agents: [], passkey_helper: { status: 'missing' },
      server: { read_contention: { lane_refusals: 0 }, database_busy_last_minute: 0 } };
  } });
  const rows = settingsPageRows('Health', host);
  const helper = rows.find(row => row.title === 'Passkey helper');
  const contention = rows.find(row => row.title === 'Database contention');
  assert.ok(helper && contention);
  assert.equal(reads, 0);
  await page.load();
  assert.equal(reads, 1);
  assert.equal(helper.find().dataset.key, 'passkey-helper');
  assert.equal(contention.find().dataset.key, 'database-contention');
});

test('Passkeys is searchable before loading People and points to the visible section, never a setup address', () => {
  const doc = miniDocument(), host = doc.byId('people');
  const hit = settingsPageRows('People', host).find(row => row.title === 'Passkeys');
  assert.equal(hit.find(), null);
  const card = doc.createElement('article');
  card.dataset.person = 'fixture';
  card.className = 'people-card';
  const name = doc.createElement('h2'), keys = doc.createElement('section'), address = doc.createElement('code');
  name.className = 'team-card-name';
  name.textContent = 'Fixture';
  keys.className = 'people-passkeys';
  address.textContent = 'Never index this';
  card.append(name, keys, address);
  host.append(card);
  assert.equal(hit.find(), keys);
  assert.deepEqual(settingsPageRows('People', host).map(row => row.title), ['Add a person', 'Passkeys', 'Fixture']);
  assert.deepEqual(settingsPageRows('Reading', host), []);
  const directory = doc.byId('settings-directory');
  directory.hidden = true;
  directory.append(card);
  host.append(directory);
  assert.deepEqual(settingsPageRows('People', host), [], 'concealed rows also disappear from search');
});

for (const stop of ['people_admin', 'people_sessions']) {
  test('leaving People during ' + stop + ' stops further detail reads and keeps the roster cleared', async () => {
    const doc = miniDocument(), host = doc.byId('directory'), add = doc.byId('add');
    host.ownerDocument = doc;
    const reads = [];
    let visible = true;
    const page = new PeopleAdminPage({ host, add, current: () => visible,
      read: async (name, args) => {
        reads.push(name);
        assert.equal(args.limit, 100);
        if (name === stop) { visible = false; page.leave(); }
        return { person_id: args.person_id, items: name === 'people_admin' ? [{ id: 'fixture' }] : [], next_cursor: null };
      } });
    await page.load();
    assert.deepEqual(reads, stop === 'people_admin' ? [stop] : ['people_admin', stop]);
    assert.deepEqual(page.people, []);
    assert.equal(page.list.childElementCount, 0);
    assert.equal(add.disabled, true);
  });
}

test('forced sign-out clears a pending form and ignores the late one-time link', async () => {
  const doc = miniDocument(), host = doc.byId('directory'), add = doc.byId('add');
  host.ownerDocument = doc;
  let signedOut = false;
  const receipt = Promise.withResolvers();
  const page = new PeopleAdminPage({ host, add, instanceId: 'fixture', current: () => !signedOut,
    send: () => receipt.promise });
  add.disabled = false;
  page.openAdd();
  const { node, operation } = page.open;
  const input = node.querySelector('input');
  input.value = 'Fixture';
  const [confirm, cancel] = node.querySelectorAll('button');
  const pending = page.commit({ action: { kind: 'people.register' }, target: {}, input, confirm, cancel,
    error: node.querySelector('.people-error') });
  assert.equal(page.keepOpen(false), false);
  assert.equal(page.keepOpen(true), false);
  assert.ok(!cancel.disabled);
  assert.equal(confirm.disabled, true);
  signedOut = true;
  page.leave();
  assert.equal(page.list.childElementCount, 0);
  receipt.resolve({ instance_id: 'fixture', operation_id: operation, kind: 'people.register',
    status: 'committed', recorded: true, result: { person_id: 'new', setup_url: 'https://example.invalid/fixture-only' } });
  await pending;
  assert.equal(page.keepOpen(false), false);
  assert.equal(page.link, null);
  assert.deepEqual(page.people, []);
  assert.equal(page.list.childElementCount, 0);
});
