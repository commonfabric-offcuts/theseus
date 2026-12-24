import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { paintReactions } from '../web/reactions.mjs';
import { paintEmojiChips } from '../web/emoji-reactions.mjs';
import { bigEmoji } from '../web/direct-messages.mjs';

test('DM emoji count graphemes, including spaces between them and keycaps without a variation selector', () => {
  for (const body of ['🌷🌼🌷', '😂', '👍', '❤️', '👍🏽', '👨‍👩‍👧', '🇺🇸', '1️⃣', '#️⃣', '*️⃣', '2\u20e3',
    '  👍🏽  🌷 😂  ', '🏳️‍🌈 🇺🇸 👨‍👩‍👧']) {
    assert.equal(bigEmoji({ body, reply_to:'parent' }), true, body);
  }
});

test('DM mixed, formatted, linked, text-presentation and four-emoji messages keep their bubbles', () => {
  for (const body of ['', '  ', '©', '™', '↔', '1', '♥', 'ok 👍', "That's a lot of bulbs 😅🌱", 'See you Saturday ☕️',
    '😂😂😂😂', '👍🏽 👍🏽 👍🏽 👍🏽', '🌷\n🌷', '**😂**', '[👍](https://example.org)', 'https://example.org/😂', '`😂`']) {
    assert.equal(bigEmoji({body}), false, body);
  }
});

test('DM enlargement follows the current complete revision and never replaces attachments or unavailable states', () => {
  const item = {body:'🤣', attachments:[]};
  assert.equal(bigEmoji(item),true);
  item.body = 'Words';
  assert.equal(bigEmoji(item),false);
  item.body = '👍';
  assert.equal(bigEmoji(item),true);
  for (const changes of [{attachments:[{}]}, {preview:true}, {removal:{}}, {withdrawal:{}}, {withheld:true}])
    assert.equal(bigEmoji({...item, ...changes}),false);
});

test('current and earlier thumbs keep the actor, edit boundary and action in a DM', () => {
  const doc = miniDocument(), card = doc.createElement('article');
  card.classList.add('dm-bubble');
  const item = { author_id:'peer', reactions:{version:1, thumbs:[{actor_id:'me',at_ms:10}],
    thumb_revision:1, answers:[], answer_revision:0} };
  paintReactions(card,item,'me','human',doc);
  const chip = card.querySelector('.reaction-count');
  assert.equal(chip.text,'👍');
  assert.equal(chip.title,'👍 you');
  assert.equal(chip.dataset.react,'thumb');
  assert.equal(chip.getAttribute('aria-pressed'),'true');
  paintReactions(card,{...item,edited_ms:11},'me','human',doc);
  const earlier = card.querySelector('.reaction-stale');
  assert.equal(earlier.text,'👍');
  assert.match(earlier.title,/before the latest edit: you/);
  assert.ok(earlier.classList.contains('mine'));
  assert.equal(earlier.dataset.react,'thumb-again');
});

test('emoji badges group names and preserve pending state while other surfaces still show names', () => {
  const doc = miniDocument();
  doc.body = doc.createElement('body');
  doc.body.ownerDocument = doc;
  doc.defaultView = {addEventListener(){}};
  const item = {id:'m', author_id:'peer', reactions:{emoji:[{actor_id:'peer',actor_name:'Maya',emoji:'🌷'}]}};
  const line = () => Object.assign(doc.createElement('span'), {ownerDocument:doc});
  const direct = line(), ordinary = line();
  paintEmojiChips(ordinary,item,'me',{});
  assert.equal(ordinary.children[0].text,'🌷 Maya');
  assert.equal(ordinary.children[0].title,'');
  paintEmojiChips(direct,item,'me',{},true);
  const badge = direct.children[0];
  assert.equal(badge.text,'🌷');
  assert.equal(badge.title,'🌷 Maya');
  assert.equal(badge.classList.contains('mine'),false);
  paintEmojiChips(direct,item,'me',{feedback:()=>[{emoji:'🌷',reacted:true,revision:null}]},true);
  assert.equal(direct.children[0],badge);
  assert.equal(badge.text,'🌷 2');
  assert.equal(badge.querySelector('.dm-reaction-number').text,' 2');
  assert.equal(badge.title,'🌷 Maya, You');
  assert.equal(badge.getAttribute('aria-label'),badge.title);
  assert.equal(badge.getAttribute('aria-busy'),'true');
  assert.ok(badge.classList.contains('mine'));
});

test('adopting a card into Messages invalidates the cached thumb layout, including counts after an edit', () => {
  const doc = miniDocument(), card = doc.createElement('article');
  const item = {author_id:'peer', reactions:{version:1, thumbs:[{actor_id:'me',at_ms:10},{actor_id:'guest',at_ms:10}],
    thumb_revision:1, answers:[], answer_revision:0}};
  paintReactions(card,item,'me','human',doc);
  assert.ok(card.querySelector('.reaction-number'));
  card.classList.add('dm-bubble');
  for (const edited_ms of [undefined,11]) {
    paintReactions(card,{...item,edited_ms},'me','human',doc);
    const chip = card.querySelector('.reaction-count');
    assert.equal(chip.text,'👍 2');
    assert.equal(chip.querySelector('.dm-reaction-number').text,' 2');
    assert.match(chip.title,/you, guest/);
  }
});
