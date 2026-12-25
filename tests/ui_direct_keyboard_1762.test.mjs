import assert from 'node:assert/strict';
import test from 'node:test';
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
