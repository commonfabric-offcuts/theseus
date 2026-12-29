import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { installDesktopJump, jumpShortcut, jumpRows, jumpPages } from '../web/desktop-jump.mjs';
import { markTools } from '../web/message-edit-marks.mjs';

const ann = { id:'a', name:'Annie' }, bet = { id:'b', name:'Bet' };
const note = (id, agents, direction, words, seq) => ({
  message_id:id, seq, sent_ms:seq, agents, direction, words,
  topic_id:'room', dossier_title:'Planning', dossier_id:'first',
});
const messages = [
  note('first', [ann, bet], 'sent', 'Shift roster', 1),
  note('second', [ann], 'received', 'Agreed', 2),
  note('third', [bet], 'received', 'Delivery tonight', 3),
];
const stars = [{ message_id:'s3', dossier_id:'s1', dossier_title:'Milk', excerpt:'Oats', star:23 },
  { message_id:'s1', dossier_id:'s1', dossier_title:'Milk', excerpt:'Groceries', star:20 }];

test('2053 reserves editor Link, platform chord and IME', () => {
  for (const mac of [true, false]) {
    const event = { key:'k', metaKey:mac, ctrlKey:!mac };
    for (const target of [{isContentEditable:true}, {closest:() => ({})}]) {
      assert.equal(jumpShortcut({...event, target}, mac), false);
      assert.equal(jumpShortcut({...event, target, key:'K', shiftKey:true}, mac), true);
    }
    assert.equal(jumpShortcut(event, mac), true);
    assert.equal(jumpShortcut(event, !mac), false);
    for (const change of [{ altKey:true }, { defaultPrevented:true }, { isComposing:true }, { key:'j' }])
      assert.equal(jumpShortcut({...event, ...change}, mac), false);
  }
});

test('2053 distinct sent and received totals, newest first, drill and filter', () => {
  const rows = (text='', agent=null) => jumpRows(messages, stars, text, agent);
  assert.deepEqual(rows().map(row => row.key), ['agent:b','agent:a','star:s3','star:s1']);
  assert.deepEqual([rows()[0].sent, rows()[0].received], [1,1]);
  assert.deepEqual(rows('annie').map(row => row.key), ['agent:a']);
  assert.deepEqual(rows('Ann', ann).map(row => row.message.message_id), ['second','first']);
  assert.deepEqual(rows('tonight').map(row => row.key), ['agent:b']);
  assert.deepEqual(rows('planning').map(row => row.key), ['agent:b','agent:a']);
  assert.deepEqual(rows('agreed', ann).map(row => row.key), ['message:second']);
  assert.deepEqual(rows('oats').map(row => row.key), ['star:s3']);
  assert.equal(rows('not present').length, 0);
});

test('2053 respects page boundaries and abandons a stale load', async () => {
  const controller = new AbortController(), pages = [];
  const read = async (name, args) => {
    assert.equal(name, 'jump_today');
    assert.equal(args.time_zone, 'UTC');
    return args.cursor ? {items:[messages[0]], next_cursor:null} : {items:[], next_cursor:[9,4]};
  };
  await jumpPages(read, 'jump_today', {time_zone:'UTC'}, controller.signal, rows => pages.push(...rows));
  assert.deepEqual(pages, [messages[0]]);
  await jumpPages(async () => { controller.abort(); return { items:stars }; }, 'stars', {}, controller.signal,
    () => assert.fail('stale response'));
});

test('2053 remote word matches, multiple hits and unavailable stars', () => {
  assert.deepEqual(jumpRows(messages, stars, 'ann').map(row => row.key), ['agent:b','agent:a']);
  const hidden = [...messages.map(m => ({...m, withheld:true})), ...messages.map(m => ({...m, removal:{}}))];
  assert.deepEqual(jumpRows(hidden, [{...stars[0], withheld:true}, {...stars[1], removal:{}}], ''), []);
  const found = new Set(['first']);
  assert.deepEqual(jumpRows(messages, stars, 'long text', ann, found).map(r => r.key), ['message:first']);
  assert.deepEqual(jumpRows(messages, [...stars].reverse(), 'milk').map(r => r.key), ['star:s3','star:s1']);
});

function openSheet(read) {
  const document = miniDocument(), create = document.createElement;
  document.body = document.byId('body');
  document.createDocumentFragment = () => create('fragment');
  document.createElement = tag => Object.assign(create(tag), {
    showModal() {}, close() {}, scrollIntoView() {},
    select() { this.selectionStart = 0; this.selectionEnd = this.value.length; },
  });
  const desktop = Object.assign(create('media'), {matches:true});
  const win = Object.assign(create('window'), {
    document, navigator:{platform:'Mac'}, matchMedia:() => desktop,
    requestAnimationFrame:setImmediate, cancelAnimationFrame:clearImmediate,
    setTimeout:fn => setImmediate(fn), clearTimeout:clearImmediate,
  });
  const landed = [];
  const owner = installDesktopJump({win, current:() => true, read, open:m => landed.push(m.message_id)});
  function key(key, mods = {}) {
    let handled = false;
    win.listeners.keydown({target:document.activeElement, key, ...mods,
      preventDefault() { handled = true; }, stopImmediatePropagation() {}});
    return handled;
  }
  key('k',{metaKey:true});
  const input = document.activeElement, find = selector => document.body.querySelector(selector);
  function type(text) {
    input.value = text;
    input.selectionStart = input.selectionEnd = text.length;
    input.oninput();
  }
  return {owner, key, type, input, find, landed, win, desktop};
}
const painted = async () => {
  // Network continuation, deferred search and animation frame.
  for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
};

test('2053 removal of a message, star or dossier closes the sheet and aborts late reads', async () => {
  for (const id of ['second', 's3', 's1']) {
    const h = openSheet(async name => ({items:name === 'stars' ? stars : messages}));
    await painted();
    h.type('agreed');
    h.key('Enter');
    assert.ok(h.find('.jump-line'));
    h.owner.actorChanges([{resource_kind:'removal', resource_id:'unrelated'}]);
    assert.ok(h.find('dialog'));
    h.owner.actorChanges([{resource_kind:'removal', resource_id:id}]);
    assert.equal(h.find('dialog'),null);
    assert.equal(h.key('Enter'),false);
    assert.deepEqual(h.landed,[]);
  }
  for (const pending of ['stars', 'jump_today']) {
    let finish, signal;
    const h = openSheet(async (name, args, s) => {
      if (name !== pending) return {items:[]};
      signal = s;
      return new Promise(resolve => { finish = resolve; });
    });
    h.owner.actorChanges([{resource_kind:'removal',resource_id:'second'}]);
    assert.equal(signal.aborted,true);
    finish({items:pending === 'stars' ? stars : messages});
    await painted();
    assert.equal(h.find('dialog'),null);
    assert.deepEqual(h.landed,[]);
  }
});

test('2053 removal cancels a pending full-text search and an actor checkpoint gap clears the snapshot', async () => {
  let finish, signal;
  const h = openSheet(async (name, args, s) => {
    if (!args.search) return {items:name === 'stars' ? [] : [{...messages[0],truncated:true}]};
    signal = s;
    return new Promise(resolve => { finish = resolve; });
  });
  await painted();
  h.type('old words');
  await painted();
  h.owner.removed('first');
  assert.equal(signal.aborted,true);
  assert.equal(h.find('dialog'),null);
  assert.ok(h.key('k',{metaKey:true,shiftKey:true}));
  finish({items:[{...messages[0],matches:true}]});
  await painted();
  assert.ok(h.find('dialog'));
  h.owner.actorChanges(null);
  assert.equal(h.find('dialog'),null);
});

test('2053 preserves the chosen filtered reply when the last page arrives', async () => {
  let finish;
  const h = openSheet(async (name, args) => {
    if (name === 'stars') return {items:[]};
    if (args.cursor) return new Promise(resolve => { finish = resolve; });
    return {items:messages.slice(0,2), next_cursor:[8,1]};
  });
  await painted();
  h.type('Annie');
  h.key('Enter');
  h.key('ArrowDown');
  const list = h.find('.jump-results');
  list.scrollTop = 90;
  finish({items:[messages[2]]});
  await painted();
  assert.equal(list.scrollTop,90);
  h.key('Enter');
  assert.deepEqual(h.landed,['first']);
});

test('2053 horizontal arrows edit in the middle and navigate at boundaries or after select-all', async () => {
  const h = openSheet(async name => ({items:name === 'stars' ? [] : messages}));
  await painted();
  h.type('Annie');
  h.input.selectionStart = h.input.selectionEnd = 3;
  assert.equal(h.key('ArrowRight'),false);
  h.input.selectionStart = h.input.selectionEnd = 5;
  assert.ok(h.key('ArrowRight'));
  assert.ok(h.key('ArrowLeft'));
  h.key('Enter');
  h.type('Shft');
  assert.equal(h.key('ArrowLeft'),false);
  h.input.selectionStart = h.input.selectionEnd = 0;
  assert.ok(h.key('ArrowLeft'));
  h.key('Escape');
  assert.equal(h.find('dialog'),null);
});

test('2053 clearing a failed deep search restores normal results', async () => {
  const h = openSheet(async (name, args) => {
    if (args.search) throw Error('unavailable');
    return {items:name === 'stars' ? [] : [{...messages[0],truncated:true}]};
  });
  await painted();
  h.type('oats');
  await painted();
  assert.match(h.find('.jump-status').textContent,/couldn’t load/);
  h.type('');
  assert.equal(h.find('.jump-status').textContent,'');
  h.key('Escape');
});

function linkFixture() {
  const doc = miniDocument(), body = doc.byId('body');
  doc.querySelector = selector => body.querySelector(selector);
  const node = tag => doc.createElement(tag);
  let edit;
  const field = Object.assign(node('div'), {
    ownerDocument:doc, value:'Meet here', inlineRuns:[], selectionStart:0, selectionEnd:4,
    applySourceEdit(value) { edit = value; },
  });
  const tools = node('div');
  const {form, dispose} = markTools({field, tools, node, control:() => node('button'), mac:true});
  const link = tools.querySelector('[aria-label="Link"]'), address = form.querySelector('input');
  body.append(field, tools, form);
  function showJump(nullTarget = false) {
    const dialog = node('dialog'), search = node('input');
    dialog.className = 'desktop-jump';
    dialog.append(search);
    body.append(dialog);
    dialog.setAttribute('open','');
    search.focus();
    form.listeners.focusout({relatedTarget:nullTarget ? null : search});
    return dialog;
  }
  function finishJump(dialog, target) {
    dialog.removeAttribute('open');
    dialog.remove();
    target.focus();
    dialog.listeners.close?.();
  }
  link.onclick();
  address.value = 'https://example.org/place';
  return {form, field, address, link, showJump, finishJump, dispose, submit() {
    form.onsubmit({preventDefault() {}});
    return edit;
  }};
}

test('2053 returning to Link preserves the address and range, but ordinary blur still cancels', () => {
  for (const nullTarget of [false,true]) {
    const h = linkFixture(), dialog = h.showJump(nullTarget);
    assert.equal(h.form.hidden,false);
    h.finishJump(dialog,h.address);
    assert.equal(h.form.hidden,false);
    assert.equal(h.submit().body,'[Meet](https://example.org/place) here');
  }
  const h = linkFixture();
  h.form.listeners.focusout({relatedTarget:h.field});
  assert.equal(h.form.hidden,true);
  assert.equal(h.submit(),undefined);
});

test('2053 closing the sheet without returning focus cancels the pending Link', () => {
  const h = linkFixture(), dialog = h.showJump();
  h.finishJump(dialog,h.field);
  assert.equal(h.form.hidden,true);
  assert.equal(h.link.getAttribute('aria-expanded'),'false');
  assert.equal(h.submit(),undefined);
});

test('2053 the editor releases the jump listener on disposal and before a second jump', () => {
  const h = linkFixture(), first = h.showJump(true);
  assert.equal(typeof first.listeners.close,'function');
  first.remove();
  h.address.focus();
  const second = h.showJump();
  assert.equal(first.listeners.close,undefined);
  assert.equal(typeof second.listeners.close,'function');
  h.dispose();
  assert.equal(second.listeners.close,undefined);
  assert.equal(h.form.hidden,true);
  assert.equal(h.submit(),undefined);
});

test('2053 both retirement and pagehide cancel reads, close the sheet and release listeners', async () => {
  for (const direct of [true,false]) {
    const signals = [];
    const h = openSheet(async (name, args, signal) => { signals.push(signal); return {items:[]}; });
    assert.equal(signals.length,2);
    if (direct) h.owner.dispose();
    else h.win.listeners.pagehide({persisted:false});
    h.owner.dispose();
    await painted();
    assert.ok(signals.every(signal => signal.aborted));
    assert.equal(h.find('dialog'),null);
    assert.deepEqual(Object.keys(h.win.listeners),[]);
    assert.deepEqual(Object.keys(h.desktop.listeners),[]);
  }
});
