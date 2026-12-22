import assert from 'node:assert/strict';
import test from 'node:test';
import { AskChoices } from '../web/ask-choice-controls.mjs';
import { configureCoverActions, coverSheet } from '../web/dossier-cover.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

test('1634 only the owner can snooze a current Accept strip in the dossier or Reader', t => {
  configureCoverActions({ accept() {} });
  t.after(() => configureCoverActions(null));
  const draw = (extra = {}, context = {}) => {
    const payload = { kind: 'preview', message_id: 'delivery', text: 'Trail map', ...extra };
    return coverSheet(miniDocument(), { owner: 'reader', by: 'guide', waiting: [], payload },
      { viewer: 'reader', nameOf: id => id, topicId: 'trail', rootId: 'root', choices: new AskChoices({}), ...context });
  };
  for (const kind of ['preview', 'page']) {
    const actions = draw({ kind }).querySelector('.cover-payload-acceptance');
    assert.equal(actions.querySelectorAll('.ask-snooze').length, 1);
    assert.match(actions.text, /👍 AcceptReply…Snooze/);
    assert.equal(actions.querySelector('.ask-snooze').getAttribute('aria-haspopup'), 'dialog');
  }
  const whisper = draw({}, { privateRoot: true });
  assert.ok(whisper.querySelector('.cover-accept'));
  assert.equal(Boolean(whisper.querySelector('.ask-snooze')), false);
  for (const sheet of [draw({ kind: 'release' }), draw({ done: { how: 'thumb' } }),
    draw({}, { readOnly: true }), draw({}, { viewer: 'other' }), draw({}, { choices: new AskChoices({ human: false }) })])
    assert.equal(sheet.querySelector('.ask-snooze'), null);
});
