import assert from 'node:assert/strict';
import test from 'node:test';
import { caughtUpDossierPage, OneDossierQueue } from '../web/one-dossier-workflow.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function caughtUp(passed, arrival) {
  const queue = new OneDossierQueue(), opened = [];
  const rows = Object.entries(passed).map(([root_id, questions]) => {
    queue.putAway('trail', root_id, 1);
    return { root_id, title: root_id, wait_counts: { questions } };
  });
  if (arrival) {
    const row = rows.find(row => row.root_id === arrival);
    if (row) Object.assign(row, { unread: 1, unread_through: 2 });
    else rows.push({ root_id: arrival, title: arrival, unread: 1 });
  }
  const page = caughtUpDossierPage(miniDocument(), {
    title: 'Trail', count: rows.length, choices: queue.choose('trail', rows),
    open: id => opened.push(id), openDock: () => opened.push('Dock'),
  });
  const buttons = page.querySelectorAll('button');
  for (const button of buttons) button.listeners.click();
  return { lines: page.children.map(child => child.textContent), opened,
    arrivals: page.querySelectorAll('[data-dossier-arrival]').map(button => button.textContent) };
}

test('Caught up introduces waiting questions after the new dossier and keeps both actions', () => {
  assert.deepEqual(caughtUp({ Ridge: 1 }, 'Valley'), {
    lines: ['Something new', 'Valley', 'One question still waits for you.', 'Ridge'],
    opened: ['Valley', 'Ridge'], arrivals: ['Valley'],
  });
});

test('a new reply to a passed question appears once without an orphan waiting line', () => {
  assert.deepEqual(caughtUp({ Ridge: 2 }, 'Ridge'), {
    lines: ['Something new', 'Ridge'], opened: ['Ridge'], arrivals: ['Ridge'],
  });
});

test('exclude the arrival before counting questions and limiting the remaining buttons to three', () => {
  assert.deepEqual(caughtUp({ Ridge: 1, Creek: 2, Falls: 2, Bridge: 1, Peak: 1 }, 'Creek'), {
    lines: ['Something new', 'Creek', '5 questions still wait for you.', 'Ridge', 'Falls', 'Bridge'],
    opened: ['Creek', 'Ridge', 'Falls', 'Bridge'], arrivals: ['Creek'],
  });
});

test('without arrivals Caught up still offers passed questions or the Dock', () => {
  assert.deepEqual(caughtUp({ Ridge: 1 }), {
    lines: ['Nothing else is new', 'One question still waits for you.', 'Ridge'], opened: ['Ridge'], arrivals: [],
  });
  assert.deepEqual(caughtUp({}), {
    lines: ['You’re all caught up', 'Nothing new in Trail.', 'Open the Dock'], opened: ['Dock'], arrivals: [],
  });
});
