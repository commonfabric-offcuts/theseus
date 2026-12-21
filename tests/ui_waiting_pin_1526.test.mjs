import assert from 'node:assert/strict';
import test from 'node:test';
import { configureCoverActions, coverSheet } from '../web/dossier-cover.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function fixture(t) {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  const context = { viewer: 'reader', nameOf: id => id, topicId: 'trail', rootId: 'root' };
  const calls = [];
  configureCoverActions({ waitingAskMenu: (topicId, id) => topicId === 'trail' && (anchor => calls.push([id, anchor])) });
  t.after(() => configureCoverActions(null));
  const paint = (waiting, extra = {}, previous = null) =>
    coverSheet(doc, { owner: 'reader', by: 'guide', waiting }, { ...context, ...extra }, previous);
  return { paint, calls };
}

const ask = { text: 'Which trail?', ask_id: 'reply', actor_id: 'reader', revision: 1,
  options: ['Creek', 'Ridge'], default: 'Creek', can_choose: true };

test('waiting menus target each Ask, including a root and a question for another reader', t => {
  const { paint, calls } = fixture(t);
  const sheet = paint([ask, { ...ask, ask_id: 'root', actor_id: 'other', can_choose: false }]);
  const buttons = sheet.querySelectorAll('.cover-wait-menu');
  assert.equal(buttons.length, 2);
  for (const button of buttons) {
    assert.equal(button.getAttribute('aria-haspopup'), 'menu');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    let stopped = false;
    button.onclick({ stopPropagation() { stopped = true; } });
    assert.ok(stopped);
  }
  const reader = sheet.querySelector('.cover-wait-byline').querySelector('.cover-wait-menu');
  assert.ok(reader);
  assert.deepEqual(calls.find(([, button]) => button === reader), ['reply', reader]);
  assert.equal(calls.find(([, button]) => button !== reader)[0], 'root');
});

test('only a pending Ask on an interactive cover in the current topic offers a menu', t => {
  const { paint } = fixture(t);
  const sheet = paint([ask]);
  assert.ok(sheet.querySelector('.cover-wait-menu'));
  const met = paint([{ ...ask, met: true }], {}, sheet);
  assert.equal(met.querySelector('.cover-wait-menu'), null);
  for (const row of [{ text: 'Waiting' }, { text: 'Linked update', message_id: 'reply' }]) {
    assert.equal(paint([row]).querySelector('.cover-wait-menu'), null);
  }
  for (const context of [{ readOnly: true }, { topicId: 'other' }]) {
    assert.equal(paint([ask], context).querySelector('.cover-wait-menu'), null);
  }
});
