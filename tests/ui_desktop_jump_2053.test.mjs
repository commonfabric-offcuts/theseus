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
  const landed = [], opener = document.byId('opener');
  opener.focus();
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
  return {owner, key, type, input, find, landed, win, desktop, opener};
}
const painted = async () => {
  // Network continuation, deferred search and animation frame.
  for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
};

test('2053 removal preserves the query, level and selection or chooses next then previous', async () => {
  const notes = ['one','two','three','four'].map((id,i) => note(id,[ann],'sent',id,i));
  const h = openSheet(async name => ({items:name === 'stars' ? stars : notes}));
  await painted();
  h.type('Annie');
  h.key('Enter');
  h.key('ArrowDown');
  const selected = () => h.find('[aria-selected="true"]');
  const old = selected();
  const drop = id => h.owner.actorChanges([{resource_kind:'removal',resource_id:id}]);
  drop('unrelated');
  assert.equal(selected(),old);
  drop('four');
  assert.match(selected().text,/three/);
  drop('three');
  old.onclick();
  assert.deepEqual(h.landed,[]);
  assert.match(selected().text,/two/);
  drop('two');
  assert.match(selected().text,/one/);
  drop('one');
  assert.equal(h.find('.jump-status').textContent,'No matches');
  assert.equal(h.win.document.activeElement,h.input);
  assert.equal(h.input.value,'Annie');
  assert.equal(h.find('.jump-back').hidden,false);
  h.key('Enter');
  assert.deepEqual(h.landed,[]);
  h.key('Escape');
  h.type('milk');
  h.key('ArrowDown');
  h.owner.removed('s1');
  await painted();
  assert.doesNotMatch(h.find('.jump-results').text,/Groceries|Milk/);
  h.key('Escape');
  assert.equal(h.win.document.activeElement,h.opener);
  const end = openSheet(async name => ({items:name === 'stars' ? [] : notes}));
  await painted();
  end.key('Enter');
  for (let i=0; i<3; ++i) end.key('ArrowDown');
  end.owner.removed('one');
  assert.match(end.find('[aria-selected="true"]').text,/two/);
});

test('2053 a removal during either page restarts the reads in place and rejects late words', async () => {
  for (const pending of ['stars', 'jump_today']) {
    let finish, signal, count = 0;
    const h = openSheet(async (name, args, s) => {
      if (name === pending && ++count === 1) {
        signal = s;
        return new Promise(resolve => { finish = resolve; });
      }
      return {items:name === 'stars' ? [] : [messages[2]]};
    });
    h.type('tonight');
    h.owner.actorChanges([{resource_kind:'removal',resource_id:'second'}]);
    assert.equal(signal.aborted,true);
    finish({items:pending === 'stars' ? stars : messages});
    await painted();
    assert.equal(count,2);
    assert.equal(h.win.document.activeElement,h.input);
    assert.equal(h.input.value,'tonight');
    assert.match(h.find('.jump-results').text,/Bet/);
    h.type('');
    assert.doesNotMatch(h.find('.jump-results').text,/Annie|Milk/);
  }
});

test('2053 a pending search and change gap refresh in place, failed reread restores focus', async () => {
  let finish, signal, fail = false;
  const h = openSheet(async (name, args, s) => {
    if (fail) throw Error('unavailable');
    if (name === 'stars') return {items:[]};
    if (!args.search) return {items:[{...messages[1],truncated:true}]};
    if (!finish) {
      signal = s;
      return new Promise(resolve => { finish = resolve; });
    }
    assert.equal(args.search,'old words');
    return {items:[]};
  });
  await painted();
  h.key('Enter');
  h.type('old words');
  await painted();
  h.owner.removed('second');
  assert.equal(signal.aborted,true);
  finish({items:[{...messages[1],matches:true}]});
  await painted();
  assert.equal(h.find('.jump-status').textContent,'No matches');
  h.owner.actorChanges(null);
  await painted();
  assert.equal(h.find('.jump-back').hidden,false);
  assert.equal(h.input.value,'old words');
  assert.equal(h.find('.jump-status').textContent,'No matches');
  fail = true;
  h.owner.actorChanges(null);
  await painted();
  assert.equal(h.find('dialog'),null);
  assert.equal(h.win.document.activeElement,h.opener);
});

test('2053 overlapping gap reads preserve selection and respect typing during refresh', async () => {
  const pending = [];
  const notes = ['one','two','three'].map((id,i) => note(id,[ann],'received',id,i));
  const h = openSheet(async (name, args, signal) => {
    if (name === 'stars') return {items:[]};
    if (!args.search) return {items:notes};
    return new Promise(resolve => pending.push({resolve,signal,query:args.search}));
  });
  await painted();
  h.type('Annie');
  h.key('Enter');
  h.key('ArrowDown');
  h.owner.actorChanges(null);
  h.owner.actorChanges(null);
  assert.equal(pending[0].signal.aborted,true);
  assert.equal(pending[1].query,'Annie');
  pending[1].resolve({items:[...notes,note('four',[ann],'sent','four',4)]});
  await painted();
  pending[0].resolve({items:[notes[0]]});
  await painted();
  assert.match(h.find('[aria-selected="true"]').text,/two/);
  h.owner.actorChanges(null);
  h.type('one');
  pending[2].resolve({items:notes.map(m => ({...m,matches:true}))});
  await painted();
  assert.equal(h.input.value,'one');
  assert.equal(h.win.document.activeElement,h.input);
  assert.equal(h.find('.jump-back').hidden,false);
  assert.doesNotMatch(h.find('.jump-results').text,/two|three/);
  h.key('Enter');
  assert.deepEqual(h.landed,['one']);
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
