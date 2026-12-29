import assert from 'node:assert/strict';
import test from 'node:test';
import { DirectMessages } from '../web/direct-messages.mjs';
import { viewport991 } from './fixtures/reply_viewport_991.mjs';

test('a phone DM uses the shared viewport measurements without a second window reveal', () =>
  viewport991({boxTop:310, boxBottom:470, sendBottom:503}, f => {
    const closest = f.field.closest;
    let docked = true;
    f.field.id = 'inline-writing-body';
    f.field.closest = selector => {
      if (selector === '.dm-dock') return docked ? f.composer : null;
      if (selector.includes('card-reply')) return null;
      return closest(selector);
    };
    f.focus();
    f.emit('resize', {height:500, offsetTop:49});
    f.pump();
    f.input();
    f.pump();
    assert.equal(f.css.get('--vv-height'), '500px');
    assert.equal(f.css.get('--vv-top'), '49px');
    assert.deepEqual(f.moves, []);

    // The registered inline composer can move back out of the DM.
    docked = false;
    f.input();
    f.pump();
    assert.deepEqual(f.moves, [{who:'window', by:-38}]);
  }));

// Drive the actual input and release listeners with a known amount of
// transcript above the screen. The native driver checks the real layout.
function transcript(top) {
  const events = new Map();
  const field = {id:'inline-writing-body'};
  const win = {AbortController, matchMedia:() => ({matches:true}), requestAnimationFrame() {},
    addEventListener:(type, listener) => events.set(type,listener)};
  const doc = {defaultView:win, body:{dataset:{personTab:'messages'}},
    createElement:() => ({contains:target => target === field})};
  let height = 800;
  const list = {ownerDocument:doc, isConnected:true, prepend() {}, append() {}, style:{marginBlockStart:''},
    toggleAttribute(name, on) { assert.equal(name, 'data-dm-group'); assert.equal(on, false); return false; },
    getBoundingClientRect:() => ({height, top:top + (parseFloat(list.style.marginBlockStart) || 0)})};
  win.ResizeObserver = class { observe() {} };
  const view = new DirectMessages({list, current:() => true});
  view.show();
  return {
    view,
    change(delta) {
      events.get('beforeinput')({target:field});
      height += delta;
      events.get('input')({target:field});
      return list.style.marginBlockStart;
    },
  };
}

test('a short DM cannot gain a top margin by adding and deleting lines', () => {
  const dm = transcript(100);
  for (let i = 0; i < 3; i++) {
    assert.equal(dm.change(22), '');
    assert.equal(dm.change(-22), '');
  }
});

test('deleting from a restored draft gives back at most the space borrowed above the screen', () => {
  const dm = transcript(-30);
  assert.equal(dm.change(-22), '');
  assert.equal(dm.change(44), '-30px');
  assert.equal(dm.change(-22), '-8px');
  assert.equal(dm.change(-22), '');
  assert.equal(dm.change(22), '-22px');
  dm.view.show(); // Own send, including Command-Enter without a blur.
  assert.equal(dm.view.list.style.marginBlockStart, '');
});
