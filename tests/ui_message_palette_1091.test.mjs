// Actual renderer decisions and acts; boxes are inert, not native layout evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import {openMessageMenu} from '../web/message-menu.mjs';
import {stackMenuItems} from '../web/stack-menu-items.mjs';
import {Element,miniDocument} from './fixtures/mini_dom.mjs';

function page() {
  const doc=miniDocument(),listeners=[];doc.body=doc.byId('body');
  doc.addEventListener=(type,fn)=>listeners.push({type,fn});
  doc.removeEventListener=(type,fn)=>{const at=listeners.findIndex(x=>x.type===type&&x.fn===fn);if(at>=0)listeners.splice(at,1);};
  const make=doc.createElement;
  doc.createElement=tag=>{
    const node=Object.assign(make(tag),{style:{},offsetWidth:280,offsetHeight:380});let own=node.textContent;
    const replace=node.replaceChildren.bind(node);
    node.replaceChildren=(...children)=>{own='';replace(...children);};
    Object.defineProperty(node,'textContent',{get(){return own+this.children.map(c=>typeof c==='string'?c:c.textContent).join('');},
      set(value){for(const child of this.children)if(typeof child==='object')child.parent=null;this.children=[];own=String(value);}});
    Object.defineProperty(node,'text',{get(){return this.textContent;}});return node;
  };
  // Borrowed glyph storage only; native evidence checks the actual page drawings.
  doc.getElementById=id=>['new-message','reader-aside'].includes(id)?{querySelector:()=>({cloneNode:()=>doc.createElementNS('http://www.w3.org/2000/svg','svg')})}:null;
  Element.prototype.contains??=function(node){for(;node;node=node.parent)if(node===this)return true;return false;};
  Element.prototype.getBoundingClientRect??=function(){return {top:40,left:500,right:540,bottom:80};};
  const anchor=doc.createElement('button');doc.body.append(anchor);
  return {doc,anchor,win:{innerWidth:1360,innerHeight:900},listeners};
}
const item=(key,label=key,glyph='link',more={})=>({key,label,glyph,act(){},...more});
const offered=()=>[
  item('star','Star for me','star'),item('rename','Rename','pencil'),item('aside','Archive','archive',{keys:'⌘→'}),
  item('fold','Fold','fold'),item('Move to topic…'),item('Copy Link'),item('Ask for update','Ask for update','refresh'),
  item('Mark unread','Mark unread','unread'),item('Start a topic from this','Start a topic from this','topic'),
  item('Start a new dossier','Start a new dossier','new-dossier'),item('Break out paragraphs · Off','Break out paragraphs · Off','layout'),
  item('move-up','Move its stack up','up',{keys:'⌘↑'}),item('join-down','Join the stack below','joindown',{keys:'⇧⌘↓'}),
];
const buttons=root=>root.querySelectorAll('button');
const names=root=>buttons(root).map(b=>b.getAttribute('aria-label')??b.textContent);
const press=button=>button.onclick({stopPropagation(){}});
const key=(root,k)=>root.listeners.keydown({key:k,preventDefault(){},stopPropagation(){}});
function opening(t,options={}) {
  const f=page(),menu=openMessageMenu({...f,items:offered(),label:'This message',...options});
  t.after(()=>menu?.close(false));return {...f,menu};
}

test('2109 dossier and loaded rail palettes put both view choices directly above the pins', t => {
  for (const label of ['This dossier', 'This message']) for (const view of ['cards', 'chat']) {
    const calls = [];
    const { first } = stackMenuItems({ head: true, view }, (...args) => calls.push(args));
    const items = [item('pin-dossier', 'Whole dossier', 'pin'), item('Tags…'), ...first,
      item('open-tab', 'Tab', 'openpage')];
    const { menu, doc } = opening(t, { label, items });
    const groups = menu.root.querySelectorAll('.palette-pair');
    assert.deepEqual(groups.map(group => group.getAttribute('aria-label')), ['Open in', 'Show as', 'Pin to top']);
    const [cards, chat] = buttons(groups[1]);
    assert.deepEqual(names(groups[1]), ['Cards', 'Chat']);
    for (const button of [cards, chat]) {
      assert.equal(button.getAttribute('role'), 'menuitemradio');
      assert.equal(button.getAttribute('aria-checked'), String(button.dataset.dossierView === view));
      assert.equal(button.dataset.dossierView, button.textContent.toLowerCase());
    }
    cards.focus();
    key(menu.root, 'ArrowRight');
    assert.equal(doc.activeElement, chat);
    key(menu.root, 'ArrowDown');
    assert.equal(doc.activeElement, buttons(groups[2])[0]);
    key(menu.root, 'ArrowUp');
    key(menu.root, 'ArrowLeft');
    assert.equal(doc.activeElement, cards);
    assert.deepEqual(calls, []);
    press(view === 'chat' ? cards : chat);
    assert.deepEqual(calls, [['dossier-view', view === 'chat' ? 'cards' : 'chat']]);
  }
});

test('2109 view choices require a known view on the dossier opening', () => {
  for (const flags of [{ head: false }, { view: null }, { reader: true }, { messageOnly: true }]) {
    const { first, last } = stackMenuItems({ head: true, view: 'chat', ...flags }, () => {});
    assert.ok(![...first, ...last].some(row => row.dossierView));
  }
});

test('1091 agent reply palette has marks, ordered rows, paired starts and grouped actionable keys',t=>{
  const {menu,doc}=opening(t),root=menu.root;
  assert.equal(root.classList.contains('menu-palette'),true);
  assert.deepEqual(names(root.querySelector('.palette-marks')),['Star for me','Mark unread','Copy link']);
  assert.deepEqual(names(root.querySelector('.palette-rows')),['Archive','This topic','New topic','Another…','Ask for update']);
  assert.deepEqual(names(root.querySelector('.palette-keys')),['Fold','Move its stack up','Join the stack below']);
  assert.equal(doc.activeElement.getAttribute('aria-label'),'Archive');
  assert.equal(names(root).some(name=>/Rename|Break out paragraphs/.test(name)),false);
});
test('1091 own question withdraw is ordinary, offered Unsend/Retract/Delete alone is destructive',t=>{
  for(const danger of ['Unsend','Retract','Delete']) {
    const {menu}=opening(t,{items:[...offered(),item('Edit','Edit','pencil'),item('Withdraw question','Withdraw question','drop'),item(danger,danger,'undo')]});
    const root=menu.root,red=root.querySelectorAll('.palette-danger');
    assert.deepEqual(red.map(b=>b.getAttribute('aria-label')),[danger]);
    const withdraw=root.querySelector('.palette-rows').querySelectorAll('button').find(b=>b.textContent==='Withdraw question');
    assert.ok(withdraw);assert.equal(withdraw.querySelector('svg').getAttribute('data-glyph'),'waits');
    assert.equal(withdraw.classList.contains('palette-danger'),false);menu.close(false);
  }
});
test('1167 quote and move groups keep separate exact actions, including a single choice', t => {
  const acts = [
    ['Quote in', 'This topic', 'Start a new dossier'],
    ['Quote in', 'New topic', 'Start a topic from this'],
    ['Move dossier to', 'New topic…', 'Move dossier to a new topic'],
    ['Move dossier to', 'Another…', 'Move to topic…'],
  ];
  for (const [group, label, choice] of acts) {
    const calls = [], items = [...offered(), item('Move dossier to a new topic')].map(i => ({ ...i, act: () => calls.push(i.key) }));
    const { menu, anchor, doc, listeners } = opening(t, { items });
    assert.deepEqual(menu.root.querySelectorAll('.palette-pair').map(pair => pair.getAttribute('aria-label')),
      ['Quote in', 'Move dossier to']);
    const pair = menu.root.querySelectorAll('.palette-pair').find(row => row.getAttribute('aria-label') === group);
    assert.equal(pair.getAttribute('role'), 'group');
    const button = buttons(pair).find(b => b.getAttribute('aria-label') === label);
    assert.equal(button.textContent, label);
    assert.equal(button.dataset.menuKey, choice);
    press(button);
    assert.deepEqual(calls, [choice]);
    assert.equal(menu.root.isConnected, false);
    assert.equal(doc.activeElement, anchor);
    assert.equal(listeners.length, 0);
  }
  const { menu } = opening(t, { items: offered().filter(i => i.key !== 'Start a new dossier') });
  const [quote, move] = menu.root.querySelectorAll('.palette-pair');
  assert.deepEqual(names(quote), ['New topic']);
  assert.deepEqual(names(move), ['Another…']);
});
test('1091 all arrows and Home/End cover rendered buttons; focusKey also targets a footer act',t=>{
  const calls=[],items=offered().map(i=>({...i,act:()=>calls.push(i.key)}));items.push(item('undo','Undo','undo',{keys:'⌘Z',disabled:true}));
  const {menu,doc}=opening(t,{items}),order=buttons(menu.root).filter(b=>!b.disabled);
  assert.equal(doc.activeElement.getAttribute('aria-label'),'Archive');
  key(menu.root,'Home');assert.equal(doc.activeElement,order[0]);
  for(let n=1;n<order.length;n++){key(menu.root,n%2?'ArrowRight':'ArrowDown');assert.equal(doc.activeElement,order[n]);}
  key(menu.root,'End');assert.equal(doc.activeElement,order.at(-1));
  key(menu.root,'ArrowRight');assert.equal(doc.activeElement,order[0]);
  key(menu.root,'ArrowLeft');assert.equal(doc.activeElement,order.at(-1));
  key(menu.root,'ArrowUp');assert.equal(doc.activeElement,order.at(-2));assert.deepEqual(calls,[]);menu.close(false);
  const second=opening(t,{items,focusKey:'move-up'});assert.equal(second.doc.activeElement.getAttribute('aria-label'),'Move its stack up');
  press(second.doc.activeElement);assert.deepEqual(calls,['move-up']);
});
test('1091 dossier marks show offered state; remote read pair keeps only its first action; Reader extras stay',t=>{
  const calls=[],items=[item('star','Unstar','starred'),item('aside','Bring back','back',{keys:'⌘→'}),
    item('Mark read','Mark read','read',{act:()=>calls.push('read')}),item('Mark unread','Mark unread','unread',{act:()=>calls.push('unread')}),
    item('Copy Link'),item('level','Show all messages','all'),item('Wide layout','Wide layout','layout'),item('Quote selection','Quote selection','quote')];
  const {menu}=opening(t,{items}),marks=menu.root.querySelector('.palette-marks');
  assert.ok(marks);assert.deepEqual(buttons(marks).map(b=>b.getAttribute('aria-pressed')),['true','true','true',null]);
  assert.deepEqual(names(menu.root.querySelector('.palette-rows')),['Wide layout','Quote selection']);
  assert.equal(menu.root.querySelector('.palette-keys').text.includes('all'),true);
  press(buttons(marks).find(b=>b.getAttribute('aria-label')==='Mark read'));assert.deepEqual(calls,['read']);
});
test('1091 other-label menus retain flat item order, glyphs, checkbox and requested focus for Notebook wrappers',t=>{
  for(const label of ['This page','This card','This topic','Archived dossier']) {
    const items=[item('rename','Rename','pencil'),item('editing','Editing','pencil',{checked:true})];
    const {menu,doc}=opening(t,{items,label,focusKey:'editing'});
    assert.equal(menu.root.classList.contains('menu-palette'),false);assert.deepEqual(menu.root.children.map(b=>b.textContent),['Rename','Editing']);
    assert.equal(menu.root.children[1].getAttribute('aria-checked'),'true');assert.equal(doc.activeElement,menu.root.children[1]);menu.close(false);
  }
});
test('1206 the menu offers Rename when the message has no visible dossier tab', t => {
  const { doc, anchor, win } = page();
  const section = doc.createElement('section');
  section.className = 'reply-stack';
  section.dataset.unframed = 'true';
  doc.body.append(section);
  section.append(anchor);
  let renames = 0;
  const menu = openMessageMenu({ doc, anchor, win, label: 'This message',
    items: [item('rename', 'Rename', 'pencil', { act: () => renames++ })] });
  t.after(() => menu?.close(false));
  const rename = buttons(menu.root).find(button => button.getAttribute('aria-label') === 'Rename');
  assert.ok(rename);
  press(rename);
  assert.equal(renames, 1);
});

test('1260 dossier pin choices keep independent acts and have no title tooltips', t => {
  const calls = [];
  const choices = [
    item('pin-dossier', 'Whole dossier', 'pin', { act: () => calls.push('dossier') }),
    item('pin-cover', 'Unpin cover card', 'unpin', { act: () => calls.push('cover') }),
  ];
  for (const label of ['This message', 'This dossier']) for (const index of [0, 1]) {
    const { menu } = opening(t, { label, items: [...offered(), ...choices] });
    const pinGroup = menu.root.querySelectorAll('.palette-pair').find(group => group.getAttribute('aria-label') === 'Pin to top');
    const options = buttons(pinGroup);
    assert.equal(pinGroup.getAttribute('data-pins'), null);
    assert.deepEqual(names(pinGroup), ['Whole dossier', 'Unpin cover card']);
    assert.equal(options[index].title, '');
    press(options[index]);
  }
  assert.deepEqual(calls, ['dossier', 'cover', 'dossier', 'cover']);
  const { menu } = opening(t, { items: [
    item('pin-dossier', 'Unpin whole dossier', 'unpin'),
    item('pin-cover', 'Unpin cover card', 'unpin'),
  ] });
  const group = menu.root.querySelector('.palette-pair');
  assert.equal(group.getAttribute('aria-label'), 'Unpin');
  assert.equal(group.getAttribute('data-pins'), null);
  assert.deepEqual(names(group), ['Whole dossier', 'Cover card']);
});

test('1260 a reply card offers Pin and Unpin alongside Reader, with no dossier actions', t => {
  const calls = [];
  for (const [label, glyph] of [['Pin to top', 'pin'], ['Unpin', 'unpin']]) {
    const { menu } = opening(t, { card: true, items: [
      item('open-reader', 'Open in Reader', 'full'),
      item('pin-message', label, glyph, { act: () => calls.push(label) }),
      item('pin-dossier', 'Whole dossier', 'pin'),
      item('pin-cover', 'Cover card', 'pin'),
      item('Start a new dossier', 'Start a new dossier', 'new-dossier'),
    ] });
    assert.deepEqual(names(menu.root), ['This topic', 'Reader', label]);
    press(buttons(menu.root)[2]);
  }
  assert.deepEqual(calls, ['Pin to top', 'Unpin']);
});

// Keep the original case names for release comparisons (1347).
// Reader includes only message and layout actions even when handed dossier descriptors.
test('1307 Reader reuses dossier rows, keeps three pin targets distinct and adds the selected Layout pair', t => {
  const order = ['reply', 'star', 'Mark unread', 'Ask for update', 'Edit', 'Copy Link', 'Copy text',
    'Withdraw question', 'Start a new dossier', 'Start a topic from this', 'floating-window', 'open-tab', 'open-window',
    'pin-message', 'File to wiki…', 'layout-wide', 'layout-stacked', 'Quote selection',
    'reader-above', 'reader-below', 'reader-close', 'reader-reply', 'fold', 'retract-message'];
  const excluded = ['Discarded reply drafts', 'keep-dossier', 'mark-done', 'aside', 'trash', 'Tags…', 'pin-dossier', 'pin-cover',
    'Move dossier to a new topic', 'Move to topic…', 'Add to pipeline', 'Mark topic done', 'Archive topic', 'split', 'rename'];
  const labels = { 'pin-message': 'This message' };
  const keys = { 'reader-above': '↑', 'reader-below': '↓', 'reader-close': 'esc', 'reader-reply': '⌘↵', fold: 'x' };
  for (const action of [...Object.keys(labels), ...Object.keys(keys), 'layout-wide', 'layout-stacked']) {
    const calls = [];
    const items = [...order, ...excluded].reverse().map(k => item(k, labels[k] ?? k, 'link', {
      keys: keys[k], checked: k.startsWith('layout-') ? k === 'layout-wide' : undefined, act: () => calls.push(k),
    }));
    const { menu } = opening(t, { items, reader: true });
    const { root } = menu;
    assert.ok(root.classList.contains('dossier-palette'));
    assert.deepEqual(buttons(root).map(b => b.dataset.menuKey), order);
    assert.deepEqual(root.querySelectorAll('.palette-pair').map(pair => pair.getAttribute('aria-label')),
      ['Quote in', 'Open in', 'Pin to top', 'Layout']);
    for (const pair of root.querySelectorAll('.palette-pair')) assert.equal(pair.getAttribute('data-pins'), null);
    assert.deepEqual(buttons(root.querySelector('.palette-marks')).map(b => b.dataset.menuKey), order.slice(1, 7));
    assert.deepEqual(root.querySelectorAll('kbd').map(cap => cap.textContent), Object.values(keys));
    const find = k => buttons(root).find(b => b.dataset.menuKey === k);
    assert.equal(find('layout-wide').getAttribute('aria-pressed'), 'true');
    assert.equal(find('layout-stacked').getAttribute('aria-pressed'), 'false');
    press(find(action));
    assert.deepEqual(calls, [action]);
    assert.equal(root.isConnected, false);
  }
});

// 1347 — Reader keeps Ask for update and drops the dossier cover request.
test('1307 a first cover request stays distinct from the Reader message update', t => {
  for (const label of ['Ask for a cover', 'Open the cover request']) {
    const calls = [];
    const { menu } = opening(t, { reader: true, items: [
      item('Ask for update', 'Ask for update', 'refresh', { act: () => calls.push('message') }),
      item('cover-refresh', label, 'coverplus', { act: () => calls.push('cover') }),
    ] });
    assert.deepEqual(names(menu.root), ['Ask for update']);
    press(buttons(menu.root)[0]);
    assert.deepEqual(calls, ['message']);
  }
});

test('1495 the opening card and dossier palettes offer three ordered pin choices, even when all pinned', t => {
  for (const options of [{ card: true }, { label: 'This dossier' }, { label: 'This message' }]) {
    for (const pinned of [false, true]) {
      const calls = [];
      const labels = pinned ? ['Unpin whole dossier', 'Unpin cover card', 'Unpin this card'] :
        ['Whole dossier', 'Cover card', 'This card'];
      const items = ['dossier', 'cover', 'message'].map((kind, i) => item('pin-' + kind, labels[i],
        pinned ? 'unpin' : 'pin', { openingPin: true, act: () => calls.push(kind) }));
      const { menu } = opening(t, { ...options, items: items.reverse() });
      const group = menu.root.querySelector('.palette-pair');
      assert.equal(group?.getAttribute('aria-label'), 'Pin to top');
      assert.equal(group.getAttribute('data-pins'), '');
      assert.ok(group.querySelector('.palette-pin-choices'));
      assert.deepEqual(names(group), labels);
      press(buttons(group)[2]);
      assert.deepEqual(calls, ['message']);
    }
  }
});

// Preserve release comparison identities for these amended order checks.
for (const [label, glyph] of [['Update cover', 'refresh'], ['Ask for a cover', 'coverplus'], ['Open the cover request', 'link']]) {
  test('1650 dossier presents one labeled cover action before filing and tags: ' + label, t => {
    const calls = [];
    const { menu } = opening(t, { label: 'This dossier', items: [
      item('star', 'Star for me', 'star'), item('Tags…'), item('File to wiki…'),
      item('cover-refresh', label, glyph, { act: () => calls.push(label) }),
    ] });
    assert.deepEqual(names(menu.root.querySelector('.palette-marks')), ['Star for me']);
    const rows = menu.root.querySelector('.palette-rows');
    assert.deepEqual(names(rows), ['Tags…', 'File to wiki…', label]);
    assert.equal(buttons(rows)[2].textContent, label);
    press(buttons(rows)[2]);
    assert.deepEqual(calls, [label]);
  });
}

test('1650 a pending cover cannot be requested from the dossier menu again', t => {
  const { menu } = opening(t, { label: 'This dossier', items: [item('Tags…'),
    item('cover-refresh', 'Awaiting Sam’s new cover', 'refresh', { awaiting: true, act: assert.fail })] });
  const row = buttons(menu.root.querySelector('.palette-rows'))[1];
  assert.equal(row.textContent, 'Awaiting Sam’s new cover');
  assert.equal(row.getAttribute('aria-disabled'), 'true');
  press(row);
  assert.ok(menu.root.isConnected);
});

for (const [variant, expected] of [
  [{ label: 'This dossier' }, ['mark-done', 'aside', 'keep-dossier', 'Snooze', 'Start a new dossier', 'open-tab',
    'pin-message', 'Tags…', 'File to wiki…', 'cover-refresh', 'fold', 'trash', 'retract-opening']],
  [{ card: true }, ['mark-done', 'keep-dossier', 'Snooze', 'Withdraw question', 'Start a new dossier', 'open-reader',
    'pin-message', 'File to wiki…', 'Show full message', 'retract-message']],
  [{ reader: true }, ['Snooze', 'Withdraw question', 'Start a new dossier', 'open-tab', 'pin-message',
    'File to wiki…', 'fold', 'retract-message']],
  [{}, ['mark-done', 'aside', 'keep-dossier', 'Snooze', 'Withdraw question', 'Start a new dossier', 'open-tab', 'open-reader', 'open-link-tab',
    'pin-message', 'Tags…', 'File to wiki…', 'cover-refresh', 'Show full message',
    'fold', 'trash', 'retract-message']],
]) {
  test('1755 commands share the menu order with only applicable rows (' + (variant.label ??
      (variant.card ? 'card' : variant.reader ? 'Reader' : 'context')) + ')', t => {
    const retract = variant.label === 'This dossier' ? 'retract-opening' : 'retract-message';
    const items = [
      item(retract, 'Unsend', 'trash'), item('trash', 'Move to Trash', 'trash'),
      item('Show full message'), item('cover-refresh', 'Update cover'), item('Tags…'), item('File to wiki…'),
      item('pin-message', 'This card', 'pin', { openingPin: true }), item('open-tab', 'Tab'),
      item('open-reader', 'Open in Reader'), item('open-link-tab', 'Open in new tab'),
      item('Start a new dossier'), item('Snooze', 'Snooze', 'clock'), item('Withdraw question', 'Withdraw question', 'waits'),
      item('keep-dossier', 'Close · or swipe right', 'close', { keys: '⌘→' }),
      item('aside', 'Archive', 'archive', { keys: '⌃⌘→' }), item('mark-done', 'Mark done', 'seat-done', { keys: '⇧⌘→' }),
      item('fold', 'Fold', 'fold'), item('star', 'Star for me', 'star'), item('Copy Link'), item('reply', 'Reply', 'reply'),
    ];
    const { menu, doc } = opening(t, { items, ...variant });
    const all = buttons(menu.root);
    assert.deepEqual(all.map(button => button.dataset.menuKey), ['reply', 'star', 'Copy Link', ...expected]);
    const danger = menu.root.querySelectorAll('.palette-danger');
    assert.deepEqual(danger.map(button => button.dataset.menuKey), expected.filter(key => key === 'trash' || key === retract));
    assert.equal(all.at(-1), danger.at(-1));
    assert.ok(danger.every(button => !button.classList.contains('palette-icon')));
    key(menu.root, 'End');
    assert.equal(doc.activeElement, all.at(-1));
    if (expected.includes('keep-dossier')) {
      const close = all.find(button => button.dataset.menuKey === 'keep-dossier');
      assert.equal(close.dataset.menuLabel, 'Close · or swipe right');
      assert.equal(close.dataset.menuKeys, '⌘→');
    }
  });
}

test('2095 touch sheets keep the Move or join action in the rows and skip shortcut buttons during navigation', t => {
  const calls = [];
  const moves = item('moves', 'Move or join…', 'move', { submenu: true, act: () => calls.push('moves') });
  const win = { matchMedia: () => ({ matches: true }) };
  for (const label of ['This message', 'This dossier']) {
    const { menu, doc } = opening(t, { win, label, sheet: true, items: [...offered(), moves] });
    const root = menu.root;
    assert.equal(root.querySelectorAll('.palette-keys').length, 0);
    assert.deepEqual(root.querySelectorAll('.menu-keys').map(el => el.textContent), ['▸']);
    const rows = buttons(root.querySelector('.palette-rows'));
    assert.deepEqual(rows.slice(-4).map(el => el.dataset.menuKey), ['fold', 'move-up', 'join-down', 'moves']);
    const button = rows.at(-1);
    assert.equal(button.getAttribute('aria-haspopup'), 'menu');
    key(root, 'End');
    assert.equal(doc.activeElement, button);
    press(button);
  }
  assert.deepEqual(calls, ['moves', 'moves']);
});

test('2182 the touch dossier sheet keeps every offered action once, with its words and handler', t => {
  const win = { matchMedia: () => ({ matches: true }) };
  for (const folded of [false, true]) {
    const calls = [];
    const state = { head: true, found: true, hasReplies: true, folded, open: !folded, centerDossier: true,
      foldable: !folded, openable: folded, placed: true, undo: true };
    const { first, last } = stackMenuItems({ ...state, phone: true }, (...args) => calls.push(args));
    const open = () => opening(t, { win, label: 'This dossier', sheet: true, items: [...first, ...last] }).menu.root;
    const root = open(), rows = buttons(root.querySelector('.palette-rows'));
    assert.deepEqual(rows.map(b => b.textContent), [folded ? 'Unfold' : 'Fold',
      folded ? 'Show all messages' : 'Fold dossier', 'Move or join…▸']);
    assert.equal(root.querySelectorAll('.palette-keys').length, 0);
    press(rows[0]);
    press(buttons(open().querySelector('.palette-rows'))[1]);
    assert.deepEqual(calls, [['fold', !folded], ['level', folded ? 'open' : 'folded']]);
    press(buttons(open().querySelector('.palette-rows'))[2]);
    const [key, moves] = calls.at(-1);
    assert.equal(key, 'moves');
    const desktop = stackMenuItems(state, () => {});
    assert.deepEqual(moves.map(i => i.key), desktop.last.map(i => i.key));
    assert.deepEqual(moves.slice(-2).map(i => i.key), ['reset', 'undo']);
  }
});

test('2095 a narrow mouse sheet and an anchored touch menu keep shortcut groups', t => {
  for (const sheet of [true, false]) {
    const win = { matchMedia: query => ({ matches: !sheet || query === '(max-width: 760px)' }) };
    const { menu } = opening(t, { win, sheet });
    assert.equal(menu.root.classList.contains('menu-sheet'), sheet);
    assert.deepEqual(names(menu.root.querySelector('.palette-keys')), ['Fold', 'Move its stack up', 'Join the stack below']);
    menu.close(false);
  }
});
