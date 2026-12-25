import test from 'node:test';
import assert from 'node:assert/strict';
import { resetPrefs } from '../web/rail-prefs.mjs';
import { Element } from './fixtures/mini_dom.mjs';

// The browser check exercises the actual controls. This adapter records
// which choices Reset and Undo dispatch, including pending and missing rows.
function fixture() {
  const panel = new Element('details'), actions = [];
  panel.querySelectorAll = selector => {
    assert.equal(selector, '.pref-row [role="group"]');
    return panel.children;
  };
  function add(name, value, ...options) {
    const group = new Element('span');
    if (name === 'dim') group.parentElement = { dataset: { pref: name } };
    else group.dataset.switch = name;
    const buttons = options.map(option => {
      const button = new Element('button');
      button.parentElement = group;
      button.dataset[name === 'dim' ? 'dimSet' : 'value'] = option;
      button.setAttribute('aria-pressed', option === value);
      button.click = () => {
        actions.push([name, option]);
        for (const other of buttons) other.setAttribute('aria-pressed', other === button);
      };
      return button;
    });
    group.append(...buttons);
    panel.append(group);
    return buttons;
  }
  return { panel, actions, add };
}

test('Prefs invokes each changed control once, skips Dim retry and keeps the original undo on a second reset', () => {
  const { panel, actions, add } = fixture();
  add('dim', '2', '0', '1', '2', undefined);
  add('type', 'editorial', '', 'terminal', 'editorial');
  add('agentColors', '', '', 'vivid');
  add('paragraphs', 'off', 'off', 'on');
  const undo = resetPrefs(panel);
  assert.deepEqual(actions, [['dim', '0'], ['agentColors', 'vivid'], ['paragraphs', 'on']]);
  assert.equal(resetPrefs(panel), null);
  undo();
  assert.deepEqual(actions.slice(3), [['dim', '2'], ['agentColors', ''], ['paragraphs', 'off']]);
});

test('Prefs leaves subsequent selections and controls without a current value alone', () => {
  const { panel, actions, add } = fixture();
  const [, , black] = add('look', '', '', 'paper', 'black');
  add('dim', null, '0', '1', '2');
  add('highlight', '0', '0', '2');
  const undo = resetPrefs(panel);
  black.click();
  undo();
  assert.deepEqual(actions, [['look', 'paper'], ['highlight', '2'], ['look', 'black'], ['highlight', '0']]);
});

test('One outcome at a time resets to Off and participates in Undo', () => {
  const { panel, actions, add } = fixture();
  add('oneOutcome', 'on', '', 'on');
  const undo = resetPrefs(panel);
  assert.deepEqual(actions, [['oneOutcome', '']]);
  undo();
  assert.deepEqual(actions.at(-1), ['oneOutcome', 'on']);
});
