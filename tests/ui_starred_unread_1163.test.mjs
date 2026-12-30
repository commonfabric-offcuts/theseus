import test from 'node:test';
import assert from 'node:assert/strict';
import { outline1163, star1163, press1163 } from './fixtures/starred_unread_1163.mjs';

test('1163 a dossier count and Return use its oldest unread through the existing outline opener', t => {
  const f = outline1163(t); f.paint([star1163('root')]);
  const link = f.state.links.get('root'), badge = link.querySelector('.unread-count');
  assert.ok(badge); assert.equal(badge.textContent, '2');
  assert.equal(badge.getAttribute('aria-hidden'), 'true');
  assert.equal(badge.getAttribute('title'), null);
  assert.match(link.getAttribute('aria-label'), /Return shows the waiting Ask or oldest unread message/);
  assert.equal(link.tabIndex, -1); assert.equal(badge.getAttribute('tabindex'), null);
  assert.match(link.getAttribute('aria-label'), /Starred dossier: Orchard plan, 2 unread/);
  assert.equal(link.dataset.href, '?topic=topic&message=root&land=dossier');
  press1163(link); press1163(link, badge); press1163(link, link, { detail: 0 });
  assert.deepEqual(f.calls.map(c => c.target), [
    { kind: 'topic', id: 'topic', message: 'oldest', land: true, starRoot: 'root' },
    { kind: 'topic', id: 'topic', message: 'oldest', land: true, starRoot: 'root' },
    { kind: 'topic', id: 'topic', message: 'oldest', land: true, starRoot: 'root' },
  ]);
  assert.deepEqual(f.calls.map(c => c.title), ['Orchard plan', 'Orchard plan', 'Orchard plan']);
});

test('2085 a pressed dossier keeps its star, title and unchanged count while unread destinations refresh', t => {
  const f = outline1163(t), entry = star1163('root', 1, 'before');
  const repaint = change => { Object.assign(entry.dossier, change); f.paint([entry]); };
  repaint({ addressed: 1 });
  const link = f.state.links.get('root'), [star, words, badge, spoken] = link.childNodes;
  const title = words.lastChild;
  link.replaceChildren = () => assert.fail('detached the pressed star and title');
  repaint({ oldest_unread: { id: 'after' } });
  assert.equal(link.childNodes[0], star);
  assert.equal(words.lastChild, title);
  assert.equal(link.querySelector('.unread-count'), badge);
  assert.equal(link.querySelector('.sr-only'), spoken);
  assert.equal(spoken.textContent, ', 1 unread, 1 sent to you by name');
  press1163(link, badge);
  press1163(link, link, { detail: 0 });
  press1163(link, words);
  repaint({ oldest_unread: null });
  assert.equal(badge.dataset.lands, undefined);
  assert.doesNotMatch(link.getAttribute('aria-label'), /Return/);
  press1163(link, link, { detail: 0 });
  assert.deepEqual(f.calls.map(c => c.target.message), ['after', 'after', 'after', 'root']);
  repaint({ addressed: 0 });
  assert.equal(link.querySelector('.unread-count').classList.contains('addressed'), false);
  assert.deepEqual(link.querySelectorAll('.sr-only').map(node => node.textContent), [', 1 unread']);
  repaint({ unread: 2 });
  assert.deepEqual(link.querySelectorAll('.unread-count').map(node => node.textContent), ['2']);
  assert.deepEqual(link.querySelectorAll('.sr-only').map(node => node.textContent), [', 2 unread']);
  assert.equal(words.lastChild, title);
  repaint({ unread: 0, name: 'Garden plan' });
  assert.equal(link.querySelector('.ol-dossier-words'), words);
  assert.equal(words.textContent, 'Garden plan');
  assert.equal(link.querySelectorAll('.unread-count, .sr-only').length, 0);
  assert.equal(link.getAttribute('aria-label'), 'Starred dossier: Garden plan');
});

test('2085 refreshing the count keeps the retraction after the visible and spoken count', t => {
  const f = outline1163(t), entry = star1163('root', 0, null);
  entry.dossier.removal = { kind: 'retracted', at_ms: 1000 };
  f.paint([entry]);
  const link = f.state.links.get('root'), removal = link.querySelector('.message-retracted');
  Object.defineProperty(removal, 'parentElement', { get: () => removal.parent });
  entry.dossier.unread = 1;
  f.paint([entry]);
  assert.equal(link.lastChild, removal);
  assert.equal(link.childNodes[3].textContent, ', 1 unread');
  entry.dossier.unread = 0;
  f.paint([entry]);
  assert.equal(link.lastChild, removal);
  assert.equal(link.childNodes.length, 3);
});

test('1163 zero unread removes the badge and stale destination while preserving the focused row', t => {
  const f = outline1163(t); f.paint([star1163('root')]);
  const link = f.state.links.get('root'); link.focus();
  f.paint([star1163('root', 0, null, 'New orchard name')]);
  assert.equal(f.state.links.get('root'), link); assert.equal(f.doc.activeElement, link);
  assert.equal(link.querySelector('.unread-count'), null); assert.equal(link.unreadTarget, null);
  assert.equal(link.getAttribute('aria-label'), 'Starred dossier: New orchard name');
  press1163(link, link, { detail: 0 });
  assert.equal(f.calls[0].target.message, 'root');
});

test('1163 equal names retain distinct dossier counts and duplicate stars retain one row', t => {
  const f = outline1163(t);
  f.paint([star1163('pear', 3, 'pear-old'), star1163('apple', 1, 'apple-old'), star1163('pear', 3, 'pear-old')]);
  assert.equal(f.state.links.size, 2);
  assert.deepEqual(f.state.box.children.map(n => n.dataset.dossierId), ['pear', 'apple']);
  for (const [id, oldest] of [['pear', 'pear-old'], ['apple', 'apple-old']]) {
    const link = f.state.links.get(id); press1163(link, link.querySelector('.unread-count'));
    assert.equal(f.calls.at(-1).target.message, oldest);
  }
});

test('1163 modified pointers keep the ordinary root href and invoke no outline navigation', t => {
  const f = outline1163(t); f.paint([star1163('root')]);
  const link = f.state.links.get('root'), badge = link.querySelector('.unread-count');
  const windows = [];
  f.subject.outline.handles = { floatStarredDossier: target => { windows.push(target); return true; } };
  // Option alone opens the starred dossier, including from its unread badge.
  for (const extra of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true, shiftKey: true }, { button: 1 }]) {
    assert.equal(press1163(link, badge, extra).defaultPrevented, false);
  }
  assert.deepEqual(f.calls, []); assert.equal(link.dataset.href, '?topic=topic&message=root&land=dossier');
  assert.equal(press1163(link, badge, { altKey: true }).defaultPrevented, true);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(windows, [{ kind: 'topic', id: 'topic', message: 'root', land: 'dossier' }]);
});

test('1163 a newly arrived count replaces its oldest target and never adds a second badge', t => {
  const f = outline1163(t); f.paint([star1163('root', 1, 'before')]);
  const link = f.state.links.get('root');
  f.paint([star1163('root', 4, 'after')]);
  assert.equal(link.querySelectorAll('.unread-count').length, 1);
  assert.equal(link.querySelector('.unread-count').textContent, '4');
  press1163(link, link, { detail: 0 }); assert.equal(f.calls[0].target.message, 'after');
});

test('1163 Notebook page stars keep their original page route and have no dossier unread badge', t => {
  const f = outline1163(t, { pages: true });
  f.paint([{ item_id: 'page', owner_scope: { kind: 'workspace', id: 'outcome' }, title: 'Notebook', unread: 7 }]);
  const link = f.state.links.get('page');
  assert.equal(link.querySelector('.unread-count'), null);
  assert.equal(link.getAttribute('aria-label'), 'Starred page: Notebook');
  press1163(link, link, { detail: 0 });
  assert.deepEqual(f.calls[0].target, { kind: 'workspace', id: 'outcome', page: 'page' });
});
