import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageMenu } from '../web/message-menu.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function fixture() {
  const doc = miniDocument(), card = doc.byId('card');
  card.className = 'message-card';
  const paint = (full, pop) => {
    MessageMenu.prototype.paintCardTools.call({ doc }, card, { full, pop });
    return card.querySelector('.message-card-tools');
  };
  return { doc, card, paint };
}

test('the pop-only flag follows both buttons synchronously across every repaint', () => {
  const states = [[false, false], [false, true], [true, false], [true, true]];
  for (const before of states) for (const [full, pop] of states) {
    const { card, paint } = fixture();
    const previous = paint(...before);
    const tools = paint(full, pop);
    if (!full && !pop) {
      assert.equal(tools, null);
      assert.equal(card.querySelector('.message-reactions'), null);
      continue;
    }
    if (previous) assert.equal(tools, previous);
    assert.equal(tools.tagName, 'SPAN');
    assert.deepEqual(tools.children.map(button => [button.dataset.cardTool, button.hidden]),
      [['full', !full], ['pop', !pop]]);
    assert.equal(tools.getAttribute('data-pop-only'), pop && !full ? '' : null);
  }
});

test('hiding a focused action or removing the tools keeps the reply and restores card focus', () => {
  const { doc, card, paint } = fixture();
  const line = doc.createElement('span'), reply = doc.createElement('button');
  line.className = 'message-reactions';
  reply.className = 'message-card-reply';
  line.append(reply);
  card.append(line);
  const tools = paint(true, true);
  assert.equal(line.children[0], tools);
  assert.equal(line.children[1], reply);
  const focus = card.focus.bind(card);
  const statesAtFocus = [];
  card.focus = options => {
    statesAtFocus.push(tools.getAttribute('data-pop-only'));
    focus(options);
  };
  tools.children[0].focus();
  paint(false, true);
  assert.equal(doc.activeElement, card);
  tools.children[1].focus();
  paint(true, false);
  assert.equal(doc.activeElement, card);
  tools.children[0].focus();
  paint(false, false);
  assert.equal(doc.activeElement, card);
  assert.deepEqual(statesAtFocus, ['', null, null]);
  assert.equal(line.children.length, 1);
  assert.equal(line.children[0], reply);
  assert.equal(card.contains(reply), true);
});
