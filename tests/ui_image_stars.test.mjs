import assert from 'node:assert/strict';
import test from 'node:test';
import { OutlineDossiers } from '../web/outline-dossiers.mjs';
import { pictureStar, pictureStarItem } from '../web/image-stars.mjs';
import { outcomeInvalidation } from '../web/outcome-refresh.mjs';
import { sidebarInvalidation } from '../web/sidebar-refresh.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const picture = (id, mid = 'message') => ({ topic_id: 'topic', attachment: { id, name: id + '.png' },
  attachment_id: id, source_ref: { kind: 'message', id: mid }, starred: true, star_revision: 3, star: 3 });

test('1416 picture rows keep the message in their identity, preserve native modified clicks and isolate Option-click', () => {
  const doc = miniDocument(), opened = [], windows = [];
  const outline = { doc, open: target => opened.push(target),
    handles: { floatStarredImage: star => windows.push(star) } };
  const subject = Object.assign(Object.create(OutlineDossiers.prototype), { outline, pictureStars: true });
  const state = { id: 'topic', box: doc.byId('box'), links: new Map(), next: 2,
    stars: [picture('lake'), picture('lake', 'second')] };
  subject.paint(state);
  const [first, second, more] = state.box.children;
  assert.equal(first.getAttribute('aria-label'), 'Starred picture: lake.png');
  assert.equal(first.title, first.getAttribute('aria-label'));
  assert.equal(first.getAttribute('href'), null);
  assert.equal(second.getAttribute('href'), null);
  assert.match(first.dataset.href, /message=message/);
  assert.match(second.dataset.href, /message=second/);
  assert.equal(more.textContent, 'More starred pictures');
  const click = props => {
    let consumed = false;
    first.onclick({ button: 0, ...props, preventDefault() { consumed = true; } });
    return consumed;
  };
  assert.equal(click({ metaKey: true }), false);
  assert.equal(click({ altKey: true }), true);
  assert.deepEqual(windows, [state.stars[0]]);
  assert.deepEqual(opened, []);
  assert.equal(click({}), true);
  assert.deepEqual(opened, [{ kind: 'image', id: 'lake', message: 'message' }]);
  state.error = { kind: 'offline' };
  subject.paint(state);
  assert.equal(state.box.children.at(-2).textContent, 'Starred pictures could not be read.');
  assert.equal(state.box.children.at(-1).textContent, 'Retry starred pictures');
});

test('1416 the actor change refreshes the exact topic even when it had no stars', () => {
  const dirty = sidebarInvalidation([{ scope: { kind: 'actor' },
    items: [{ resource_kind: 'image_star', resource_id: 'topic', version: 1 }] }], { starredTopics: new Set() });
  assert.deepEqual([...dirty], ['stars']);
  assert.deepEqual([...dirty.pictureTopics], ['topic']);
  for (const resource_kind of ['image_star', 'removal', 'file_carriers'])
    assert.ok(outcomeInvalidation([], [{ resource_kind }]).has('stars'));
});

test('1416 a picture retry keeps the same request, revision and message and ignores a retired viewer', async () => {
  const star = picture('lake'), sent = [], saved = [], errors = [];
  const state = pictureStar({ ...star, image_stars: [picture('sun'), star] }, star.attachment);
  assert.equal(state.attachment_id, 'lake');
  const handles = { bootstrap: { instance_id: 'instance', actor: 'reader',
    authority: { authority_id: 'home', authority_epoch: 1 } },
    api: { async command(request) {
      sent.push(request);
      if (sent.length === 1) throw Error('Lost response');
      return { status: 'committed', result: { ...request.target, changed: true, starred: false, star_revision: 4 } };
    } }, captureImageStar: () => result => saved.push(result) };
  let active = true;
  const item = pictureStarItem({}, handles, state, () => active, text => errors.push(text));
  assert.equal(item.label, 'Unstar picture');
  await item.act();
  assert.ok(errors[0] instanceof Error);
  assert.match(errors[0].message, /retry the same request/);
  await item.act();
  assert.equal(sent[0], sent[1]);
  assert.equal(sent[1].expected.star_revision, 3);
  assert.deepEqual(sent[1].target, { topic_id: 'topic', message_id: 'message', attachment_id: 'lake' });
  assert.equal(saved[0].starred, false);
  active = false;
  await item.act();
  assert.equal(sent.length, 2);
});

test('1416 a later removed picture stays redacted when a delayed star completes and cannot open through the backdrop', () => {
  const star = picture('lake');
  const state = { visible: true, loaded: true, stars: [] };
  const calls = [];
  const subject = Object.assign(Object.create(OutlineDossiers.prototype), {
    states: new Map([['topic', state]]), epoch: 1, load: () => calls.push('read'),
    paint: () => calls.push('paint'), outline: { handles: { floatStarredImage: () => calls.push('open') } },
  });
  const publish = subject.captureChange('topic');
  const removed = { ...star, attachment: undefined, removal: { kind: 'unsent' } };
  state.stars = [removed];
  publish(star);
  subject.openWindow({ focus() {}, starredPicture: removed });
  assert.deepEqual(state.stars, [removed]);
  assert.deepEqual(calls, ['read']);
});

test('1416 a lost Star response does not turn a later Unstar into a replay', async () => {
  const sent = [];
  const handles = { bootstrap: { instance_id: 'instance', actor: 'reader',
    authority: { authority_id: 'home', authority_epoch: 1 } },
    api: { async command(request) {
      sent.push(request);
      if (sent.length === 1) throw Error('Lost response');
      return { status: 'committed', result: { ...request.target, changed: true, starred: false, star_revision: 9 } };
    } } };
  const choose = (starred, star_revision) => pictureStarItem({}, handles,
    { ...picture('ferry'), starred, star_revision }, () => true, () => {}).act();
  await choose(false, 0);
  await choose(true, 8);
  assert.deepEqual(sent.map(request => [request.expected.star_revision, request.args.starred]), [[0, true], [8, false]]);
});

test('1416 two simultaneous presses share one Undo and the next revision retires it', async () => {
  const doc = miniDocument(), star = picture('harbour'), saved = [];
  doc.body = doc.byId('body');
  let sent = 0;
  const handles = { bootstrap: { instance_id: 'instance', actor: 'reader',
    authority: { authority_id: 'home', authority_epoch: 1 } },
    api: { async command(request) {
      sent++;
      return { status: 'committed', result: { ...request.target, changed: true, starred: false, star_revision: 4 } };
    } }, captureImageStar: () => result => saved.push(result) };
  const item = pictureStarItem(doc, handles, star, () => true, assert.fail);
  await Promise.all([item.act(), item.act()]);
  assert.equal(sent, 1);
  assert.equal(saved.length, 1);
  assert.equal(doc.body.text.split('Unstarred picture').length - 1, 1);
  const rail = Object.assign(Object.create(OutlineDossiers.prototype), { outline: { doc, handles }, pictureStars: true });
  const state = { links: new Map() };
  rail.pictureRow(state, { ...star, star_revision: 5 });
  assert.equal(doc.body.text.includes('Undo'), false);
  const delayed = item.act();
  rail.pictureRow(state, { ...star, star_revision: 7 });
  await delayed;
  assert.equal(saved.length, 1);
  assert.equal(doc.body.text.includes('Undo'), false);
});

test('1416 a delayed response cannot repaint a retired source or announce an obsolete Undo', async () => {
  const star = picture('boat'), saved = [];
  const handles = { bootstrap: { instance_id: 'instance', actor: 'reader',
    authority: { authority_id: 'home', authority_epoch: 1 } },
    api: { async command(request) {
      return { status: 'committed', result: { ...request.target, changed: true, starred: false, star_revision: 4 } };
    } }, captureImageStar: () => result => saved.push(result) };
  let current = true;
  const item = pictureStarItem({}, handles, star, () => current, assert.fail, () => saved.push('painted'));
  const response = item.act();
  current = false;
  await response;
  assert.deepEqual(saved, []);
});
