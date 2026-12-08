import assert from 'node:assert/strict';
import test from 'node:test';
import { CLOSE_HOLD, CLOSE_SLIDE, quietDossierMotion } from '../web/fold-motion.mjs';

function fixture(reduced = false) {
  const animations = [], copies = [];
  const doc = {
    defaultView: { innerHeight: 800, matchMedia: () => ({ matches: reduced }) },
    body: { append(node) { copies.push(node); } },
  };
  const section = (id, top, dossier = id) => ({
    dataset: { stack: id, dossier }, top, style: {}, isConnected: true,
    getClientRects() { return [{}]; },
    getBoundingClientRect() { return { top: this.top, bottom: this.top + 120, left: 20, width: 650, height: 120 }; },
    cloneNode() { return section(id, this.top, dossier); },
    setAttribute(key, value) { this[key] = value; },
    removeAttribute() {},
    querySelectorAll() { return []; },
    remove() { copies.splice(copies.indexOf(this), 1); },
    animate(frames, options) {
      const done = Promise.withResolvers();
      animations.push({ node: this, frames, options, finish: done.resolve });
      return { finished: done.promise };
    },
  });
  const list = { ownerDocument: doc, children: [], animate() {} };
  return { list, section, animations, copies };
}

test('582 quiet departure fades only the visible dossier, then slides the visible survivors', async () => {
  const { list, section, animations, copies } = fixture();
  const leaving = section('leaving', 20), staying = section('staying', 160);
  const moving = section('moving', 300), offscreen = section('offscreen', 920);
  list.children = [leaving, staying, moving, offscreen];
  quietDossierMotion(list, () => {
    moving.top = 220;
    list.children = [staying, moving];
  }, { leaving: ['leaving', 'offscreen'] });

  assert.equal(copies.length, 1);
  assert.equal(copies[0].inert, true);
  assert.equal(copies[0].style.top, '20px');
  assert.deepEqual(animations.map(({ node, frames, options }) => [node.dataset.stack, frames, options.delay ?? 0, options.duration]), [
    ['leaving', [{ opacity: 1 }, { opacity: 0 }], 0, CLOSE_HOLD],
    ['moving', [{ transform: 'translateY(80px)' }, { transform: 'translateY(0)' }], CLOSE_HOLD, CLOSE_SLIDE],
  ]);
  animations[0].finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(copies, []);
});

test('582 quiet return fades the returning dossier while the cards below slide', () => {
  const { list, section, animations } = fixture();
  const first = section('first', 20), moving = section('moving', 160);
  list.children = [first, moving];
  quietDossierMotion(list, () => {
    moving.top = 300;
    list.children = [first, section('returned', 160), moving];
  }, { returning: ['returned'] });
  assert.deepEqual(animations.map(({ node, frames, options }) => [node.dataset.stack, frames, options.delay ?? 0, options.duration]), [
    ['returned', [{ opacity: 0 }, { opacity: 1 }], 0, CLOSE_SLIDE],
    ['moving', [{ transform: 'translateY(-140px)' }, { transform: 'translateY(0)' }], 0, CLOSE_SLIDE],
  ]);
});

test('582 reduced motion paints immediately without keeping a copy or starting an animation', () => {
  const { list, section, animations, copies } = fixture(true);
  list.children = [section('leaving', 20)];
  assert.equal(quietDossierMotion(list, () => {
    list.children = [];
    return 'painted';
  }, { leaving: ['leaving'] }), 'painted');
  assert.equal(list.children.length, 0);
  assert.deepEqual(animations, []);
  assert.deepEqual(copies, []);
});

test('582 confirmed root IDs animate a dossier rendered with a reply as its head', () => {
  const { list, section, animations, copies } = fixture();
  const departure = section('loaded-reply', 20, 'earlier-root');
  const returning = section('returning-reply', 20, 'returned-root');
  list.children = [departure];
  quietDossierMotion(list, () => { list.children = [returning]; },
    { leaving: ['earlier-root'], returning: ['returned-root'] });
  assert.equal(copies[0]?.dataset.dossier, 'earlier-root');
  assert.deepEqual(animations.map(({ node, frames }) => [node.dataset.stack, frames]), [
    ['loaded-reply', [{ opacity: 1 }, { opacity: 0 }]],
    ['returning-reply', [{ opacity: 0 }, { opacity: 1 }]],
  ]);
});
