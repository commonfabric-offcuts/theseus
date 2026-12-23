import assert from 'node:assert/strict';
import test from 'node:test';

import { OpenDossiers } from '../web/open-dossiers.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function dockView(singleDossier, actions = true) {
  const doc = miniDocument();
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  const list = doc.createElement('ul');
  list.root = true;
  const view = { list, rows: new Map(), note: doc.createElement('p'), more: doc.createElement('button') };
  const page = { items: new Map(), cursor: null };
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, singleDossier, rail: { list: view }, unfiltered: page, count: 3,
    archiveFolds: new Map(), placements: new Map(), hideDossiers: actions && (() => {}),
    pageFor: () => page,
  });
  return { dock, rows: view.rows, paint(items) {
    page.items = new Map(items.map(row => [row.root_id, row]));
    dock.paintList(view);
  } };
}

const row = (title, waits, unread) => ({
  title, root_id: title, waits, unread, stage: waits ? 'Waiting on you' : 'Waiting',
  wait_counts: waits ? { questions: 1, to_accept: 0 } : undefined,
});

for (const single of [false, true]) {
  test('1629 Snooze and Wake now keep gold counts in ' + (single ? 'one dossier' : 'Feed'), () => {
    const { paint, rows } = dockView(single);
    const paintWaits = (awake, unread) => {
      paint([row('Poster', true, 2), row('Labels', true, unread), row('Attendance', awake, 0)]);
      const badges = [...rows.values()].map(({ unread, unreadAction }) => {
        if (unreadAction.hidden) return null;
        assert.equal(unread.dataset.signal, 'waiting');
        assert.equal(unread.dataset.lands, 'unread');
        return unread.textContent;
      });
      assert.deepEqual(badges, ['1', '1', awake ? '1' : null]);
      assert.equal(rows.get('Poster').unreadAction.getAttribute('aria-label'), 'Go to first unread in Poster');
      if (awake) assert.equal(rows.get('Attendance').unreadAction.getAttribute('aria-label'), 'Open Attendance with a wait');
    };
    paintWaits(true, 1);
    const attendance = rows.get('Attendance');
    for (let i = 0; i < 2; ++i) {
      paintWaits(false, 1);
      paintWaits(true, 0);
      assert.equal(rows.get('Attendance'), attendance);
      assert.equal(rows.get('Labels').unreadAction.getAttribute('aria-label'), 'Open Labels with a wait');
    }
  });
}

test('1629 projected answers clear the badge, leaving a real unread action when needed', () => {
  const { dock, rows, paint } = dockView(false);
  const ask = row('Labels', true, 0);
  paint([ask]);
  const controls = rows.get('Labels');
  assert.equal(controls.unreadAction.hidden, false);
  dock.projectWait = item => ({ ...item, waits: false, stage: 'Checking' });
  dock.paintRow(controls, ask);
  assert.equal(controls.unreadAction.hidden, true);
  assert.equal(controls.unread.textContent, '');
  assert.equal(controls.unread.dataset.lands, undefined);
  dock.paintRow(controls, { ...ask, unread: 3 });
  assert.equal(controls.unreadAction.hidden, false);
  assert.equal(controls.unread.dataset.signal, 'new');
  assert.equal(controls.unread.textContent, '');
});

test('1629 a rail without separate actions keeps the badge on a read delivery', () => {
  const { rows, paint } = dockView(false, false);
  paint([{ ...row('Painting', true, 0), wait_counts: { questions: 0, to_accept: 1 } }]);
  const badge = rows.get('Painting').unread;
  assert.equal(badge.textContent, '1');
  assert.equal(badge.dataset.lands, 'unread');
  paint([row('Painting', false, 0)]);
  assert.equal(badge.textContent, '');
  assert.equal(badge.dataset.lands, undefined);
});
