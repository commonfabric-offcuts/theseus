import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { paintTopicOutcome } from '../web/topic-header-bar.mjs';
import { returnIntent } from '../web/pane-keys.mjs';
import { TopicNavigation } from '../web/topic-navigation.mjs';

function header() {
  const doc = miniDocument();
  const host = doc.createElement('p');
  host.ownerDocument = doc;
  return host;
}
const click = (options = {}) => ({
  button: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...options,
});

test('1498 the provisional outcome becomes a link, keeping focus and plain title on later reads', () => {
  const host = header(), visits = [];
  const paint = (id, title) => paintTopicOutcome(host, id, title, (...args) => visits.push(args));
  paint(null, undefined);
  assert.equal(host.text, '');
  assert.equal(host.querySelector('a'), null);
  paint(null, 'Loading');
  assert.equal(host.text, 'Loading');
  assert.equal(host.querySelector('a'), null);
  host.hidden = true;
  paint('w1', 'Conversation');
  assert.equal(host.text, 'Conversation');
  assert.equal(host.querySelector('a'), null);
  host.hidden = false;
  paint('w1', null);
  assert.equal(host.querySelector('a').text, '');
  paint('w1', 'Early title');
  const link = host.querySelector('a');
  assert.equal(link.href, '?workspace=w1');
  link.focus();
  link.remove = () => assert.fail('the focused anchor was removed');
  paint('w1', 'Garden & <orchard>');
  assert.ok(host.querySelector('a') === link);
  assert.equal(host.text, 'Garden & <orchard>');
  assert.equal(host.childElementCount, 1);
  assert.ok(host.ownerDocument.activeElement === link);
  const event = click();
  link.onclick(event);
  assert.ok(event.defaultPrevented);
  assert.deepEqual(visits[0], [{ kind: 'workspace', id: 'w1' }, 'Garden & <orchard>']);
  paint(null, 'Unavailable');
  assert.equal(host.querySelector('a'), null);
  assert.equal(host.text, 'Unavailable');
});

test('1498 Return on the outcome link stays native when its label draws the focus ring', () => {
  const host = header();
  paintTopicOutcome(host, 'w1', 'Garden', () => {});
  const link = host.querySelector('a');
  link.focus();
  const doc = host.ownerDocument;
  doc.querySelector = () => null;
  link.closest = () => null;
  link.matches = selector => selector.split(', ').includes('a.' + link.className + '[href]') && !!link.href;
  const feed = doc.createElement('div');
  assert.equal(returnIntent({ key: 'Enter', target: link }, doc, feed), null);
});

test('1498 modified, secondary and already handled clicks bypass in-app outcome navigation', () => {
  const host = header();
  paintTopicOutcome(host, 'w1', 'Garden', () => assert.fail('native gesture intercepted'));
  const link = host.querySelector('a');
  for (const options of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true },
    { button: 1 }, { button: 2 }, { defaultPrevented: true }]) {
    link.onclick(click({ ...options, preventDefault() { assert.fail('native click cancelled'); } }));
  }
});

test('1498 an unmodified title activation waits for the topic leave guard and honors a refusal', async () => {
  const host = header(), visits = [];
  const gate = Promise.withResolvers();
  const navigation = new TopicNavigation({ topicId: 't1', beforeLeave: () => gate.promise,
    navigateTarget: target => visits.push(target) });
  paintTopicOutcome(host, 'w1', 'Garden', (target, title) => navigation.openTarget(target, title));
  const event = click({ detail: 0 });
  const pending = host.querySelector('a').onclick(event);
  assert.ok(event.defaultPrevented);
  assert.deepEqual(visits, []);
  gate.reject(new Error('Writing is still saving'));
  await assert.rejects(pending, /Writing is still saving/);
  assert.deepEqual(visits, []);
});
