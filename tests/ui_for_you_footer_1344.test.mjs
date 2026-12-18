import assert from 'node:assert/strict';
import test from 'node:test';
import { ForYouWindow } from '../web/for-you-window.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function panel() {
  const doc = miniDocument();
  return Object.assign(Object.create(ForYouWindow.prototype), { doc, outcomeScopeButton: doc.createElement('button') });
}

test('the For you window shows only nonzero counts and spells out what the button opens', () => {
  for (const elsewhere of [0, 12]) for (const elsewhereReleases of [0, 119]) for (const elsewhereDeadlines of [0, 1]) {
    const window = Object.assign(panel(), { elsewhere, elsewhereReleases, elsewhereDeadlines });
    const { label, counts } = window.outcomeScope([], 0);
    const button = window.outcomeScopeButton;
    window.paintOutcomeButton(label, counts);
    const parts = [elsewhere && '12 waiting on you in other outcomes',
      elsewhereReleases && '119 release notices elsewhere', elsewhereDeadlines && '1 comment deadline elsewhere'].filter(Boolean);
    assert.equal(Boolean(label), parts.length > 0);
    assert.equal(button.getAttribute('aria-label'), parts.length ? parts.join(', ') + '. Show every outcome' : null);
    assert.deepEqual(button.querySelectorAll('.for-you-count').map(group => group.text),
      [elsewhere && '12?other outcomes', elsewhereReleases && '119releases', elsewhereDeadlines && '1deadline'].filter(Boolean));
    assert.equal(button.querySelectorAll('.for-you-scope-arrow').length, parts.length ? 1 : 0);
    assert.equal(button.querySelectorAll('.unread-count').length, Number(Boolean(elsewhereReleases)) + elsewhereDeadlines);
  }
});

test('For you retains unchanged pills, updates notices, and drops the spoken counts on a scope switch', () => {
  const window = Object.assign(panel(), { elsewhere: 1, elsewhereReleases: 1, elsewhereDeadlines: 2 });
  const button = window.outcomeScopeButton;
  const paint = () => {
    const { label, counts } = window.outcomeScope([], 0);
    window.paintOutcomeButton(label, counts);
  };
  paint();
  const badge = button.querySelector('.for-you-waiting');
  assert.ok(badge);
  paint();
  assert.equal(button.querySelector('.for-you-waiting'), badge);
  window.elsewhere = 0;
  paint();
  assert.equal(button.querySelector('.for-you-waiting'), null);
  assert.equal(button.getAttribute('aria-label'), '1 release notice elsewhere, 2 comment deadlines elsewhere. Show every outcome');
  window.everywhere = true;
  paint();
  assert.equal(button.getAttribute('aria-label'), null);
  assert.equal(button.textContent, 'Only this outcome ›');
});
