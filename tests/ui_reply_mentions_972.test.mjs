import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionQuery, mentionChoices, markMentionSeat, MentionPick } from '../web/mention-pick.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { addressedTo } from '../web/at-names.mjs';

test('a token at the caret opens anywhere outside a word, email or URL', () => {
  for (const prefix of ['', 'Hello ', 'one\n', '(', '[', '{', 'Hello,']) {
    const value=prefix+'@Al';
    assert.deepEqual(mentionQuery(value,value.length),{start:prefix.length,end:value.length,filter:'al'});
  }
  for (const value of ['mail@al','a.b@al','é@al','https://host/@al','@@al','@al done','@al/']) assert.equal(mentionQuery(value,value.length),null,value);
  assert.equal(mentionQuery('@alice',2,4),null,'selected text is not a completion');
  assert.deepEqual(mentionQuery('Keep @alZZ after',8),{start:5,end:10,filter:'al'});
});

test('enabled members match by name or ID, duplicate names retain distinct IDs', () => {
  const members=[{id:'alpha',name:'Shared'},{id:'beta',name:'Shared'},{id:'alpha'}, {id:'off',name:'Shared',enabled:false}];
  assert.deepEqual(mentionChoices(members,'shared').map(x=>x.id),['alpha','beta']);
  assert.deepEqual(mentionChoices(members,'LP').map(x=>x.id),[],'query supplies lowercase');
  assert.deepEqual(mentionChoices(members,'lp').map(x=>x.id),[],'999 matches prefixes, not interior letters');
  assert.deepEqual(mentionChoices(members,'missing'),[]);
});

function fixture() {
  const doc=miniDocument(),field=doc.createElement('textarea'),host=doc.createElement('div');host.append(field);
  field.id='writing';field.ownerDocument=doc;field.after=node=>host.append(node);
  field.setSelectionRange=(start,end)=>{field.selectionStart=start;field.selectionEnd=end;};
  field.removeEventListener=(type,handler)=>{if(field.listeners[type]===handler)delete field.listeners[type];};
  const state={admitted:true,members:[{id:'alpha',name:'Alpha'},{id:'beta',name:'Beta'}],edits:[]};
  const picker=new MentionPick({field,members:()=>state.members,admits:()=>state.admitted,insert:text=>{
    const start=field.selectionStart;field.value=field.value.slice(0,start)+text+field.value.slice(field.selectionEnd);
    field.setSelectionRange(start+text.length,start+text.length);state.edits.push(field.value);picker.update();
  }});
  const type=(value,caret=value.length)=>{field.value=value;field.setSelectionRange(caret,caret);picker.update();};
  const key=(key,extra={})=>{const event={key,preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},...extra};return {event,handled:picker.key(event)};};
  return {field,doc,host,state,picker,type,key};
}

test('For you mentions keep the ended marker through roster updates without a title', () => {
  const f = fixture();
  f.host.className = 'for-you-reply';
  f.type('@alpha');
  const row = f.picker.list.children[0];
  markMentionSeat(row, true);
  assert.equal(row.getAttribute('data-seat-ended'), '');
  assert.equal(row.getAttribute('aria-description'), 'Seat ended');
  assert.equal(row.title, '');

  f.state.members[0].seat_ended = true;
  f.type('@alph');
  const reopened = f.picker.list.children[0];
  assert.equal(reopened.getAttribute('data-seat-ended'), '');
  assert.equal(reopened.getAttribute('aria-description'), 'Seat ended');
  assert.equal(reopened.title, '');

  f.host.className = 'feed-reply';
  markMentionSeat(reopened, true);
  assert.equal(reopened.title, '');
  assert.equal(reopened.getAttribute('aria-description'), 'Seat ended');
});

test('keys select, Return replaces only the token, and completion keeps the field focused', () => {
  const f=fixture();f.type('Before @zz after',8);
  assert.equal(f.picker.open,true);assert.equal(f.key('ArrowDown').handled,true);
  assert.equal(f.field.getAttribute('aria-activedescendant'),'writing-mentions-1');
  const picked=f.key('Enter');assert.ok(picked.handled&&picked.event.prevented&&picked.event.stopped);
  assert.equal(f.field.value,'Before @beta after');assert.deepEqual(f.state.edits,['Before @beta after']);
  assert.equal(f.doc.activeElement,f.field);assert.equal(f.picker.open,false);
  assert.equal(f.field.getAttribute('aria-activedescendant'),null);
});

test('Escape changes no writing; no-match Return and modified/IME keys remain native', () => {
  const f=fixture();f.type('Keep @a');assert.equal(f.key('Escape').handled,true);assert.equal(f.field.value,'Keep @a');
  for(const extra of [{isComposing:true},{keyCode:229},{metaKey:true},{ctrlKey:true},{altKey:true},{shiftKey:true}]) {
    f.type('@a');assert.equal(f.key('Enter',extra).handled,false);assert.equal(f.field.value,'@a');
  }
  f.type('@unknown');assert.equal(f.key('Enter').handled,false);assert.deepEqual(f.state.edits,[]);
});

test('click choice validates current membership and editability before inserting', () => {
  for(const block of [f=>f.state.admitted=false,f=>f.field.disabled=true,f=>f.state.members=[]]) {
    const f=fixture();f.type('Ask @');const row=f.picker.list.children[0];block(f);row.onclick();
    assert.equal(f.field.value,'Ask @');assert.deepEqual(f.state.edits,[]);assert.equal(f.picker.open,false);
  }
  const f=fixture();f.type('Ask @');f.picker.list.children[0].onclick();assert.equal(f.field.value,'Ask @alpha ');
});

test('composition, context closure and disposal dismiss without stealing other picker ARIA', () => {
  const f=fixture();f.type('@a');f.field.listeners.compositionstart();assert.equal(f.picker.open,false);
  f.type('@b');assert.equal(f.picker.open,false);f.field.listeners.compositionend();assert.equal(f.picker.open,true);
  f.field.setAttribute('aria-controls','images');f.field.setAttribute('aria-activedescendant','image-1');
  f.picker.close();assert.equal(f.field.getAttribute('aria-activedescendant'),'image-1');
  f.type('@a');f.picker.dispose();assert.equal(f.picker.list.parent,null);assert.deepEqual(f.field.listeners,{});
});

test('completion adds the member to explicit recipients at the start or in the middle', () => {
  const f=fixture();f.type('Ask @b');f.key('Tab');
  assert.deepEqual(addressedTo(f.field.value,f.state.members,['alpha']),['alpha','beta']);
  f.type('@b');f.key('Tab');assert.deepEqual(addressedTo(f.field.value,f.state.members,['alpha']),['alpha','beta']);
});

test('completion inserts a unique human name with its registered casing', () => {
  const f = fixture();
  const cynthia = { id: 'cynthia-person', name: 'Cynthia', preferName: true };
  f.state.members = [cynthia, cynthia, { id: 'inactive', name: 'Cynthia', enabled: false }];
  f.type('@cY');
  assert.equal(f.picker.list.children[0].textContent, '@Cynthia · cynthia-person');
  assert.equal(f.key('Tab').handled, true);
  assert.equal(f.field.value, '@Cynthia ');
  assert.deepEqual(addressedTo(f.field.value, [cynthia], []), ['cynthia-person']);

  f.type('Ask @cy after', 7);
  f.picker.list.children[0].onclick();
  assert.equal(f.field.value, 'Ask @Cynthia after');
});

test('completion keeps IDs for shared names, ID collisions, and names Core cannot read', () => {
  const cynthia = { id: 'cynthia-person', name: 'Cynthia', preferName: true };
  const cases = [
    ['shared by another member', cynthia, { id: 'shared', name: 'cYnThIa' }],
    ['matches another ID', cynthia, { id: 'cynthia', name: 'Other' }],
    ['shared when name matches own ID', { ...cynthia, id: 'cynthia' }, { id: 'shared', name: 'cYnThIa' }],
    ['multiword name', { ...cynthia, name: 'Cynthia Lee' }],
    ['trailing period', { ...cynthia, name: 'Cynthia.' }],
    ['trailing newline', { ...cynthia, name: 'Cynthia\n' }],
    ['unsupported characters', { ...cynthia, name: 'Cynthía' }],
    ['agent or incomplete roster', { ...cynthia, preferName: false }],
  ];
  for (const [label, person, other] of cases) {
    const f = fixture();
    f.state.members = other ? [person, other] : [person];
    f.type('@cy');
    const row = f.picker.list.children.find(row => row.dataset.actorId === person.id);
    assert.equal(row.textContent, `@${person.id} · ${person.name}`, label);
    row.onclick();
    assert.equal(f.field.value, `@${person.id} `, label);
    assert.deepEqual(addressedTo(f.field.value, f.state.members, []), [person.id], label);
  }
});

test('an open choice whose token changed is refreshed before mouse or keyboard completion', () => {
  const cynthia = { id: 'person-cynthia', name: 'Cynthia', preferName: true };
  for (const activate of [f => f.picker.list.children[f.picker.active].onclick(), f => f.key('Tab')]) {
    const f = fixture();
    f.state.members = [cynthia];
    f.type('@cy');
    assert.equal(f.picker.list.children[0].textContent, '@Cynthia · person-cynthia');
    f.state.members.push({ id: 'actor-shared', name: 'Cynthia' });
    activate(f);
    assert.equal(f.field.value, '@cy');
    assert.equal(f.picker.list.children[f.picker.active].textContent, '@person-cynthia · Cynthia');
    activate(f);
    assert.equal(f.field.value, '@person-cynthia ');
  }
});

test('keyboard completion follows the painted actor when the roster order changes', () => {
  const f = fixture();
  f.state.members = [{ id: 'z-guide', name: 'Cynthia', preferName: true }];
  f.type('@c');
  f.state.members.push({ id: 'a-guide', name: 'Cyril' });
  assert.equal(f.key('Tab').handled, true);
  assert.equal(f.field.value, '@Cynthia ');
});

test('999 ID and display-name prefixes match case-insensitively, with no interior matches',()=>{
  const members=[{id:'alpha',name:'Guide'},{id:'beta',name:'ALbert'},{id:'al-off',enabled:false},{id:'alpha',name:'Other'}];
  assert.deepEqual(mentionChoices(members,'AL').map(p=>p.id),['alpha','beta']);
  assert.deepEqual(mentionChoices(members,'gu').map(p=>p.id),['alpha']);
  assert.deepEqual(mentionChoices(members,'uid'),[]);
  assert.deepEqual(mentionChoices(members,'lp'),[]);
});

test('999 Tab and Return complete the highlighted name once, preserving the suffix and focus',()=>{
  for(const key of ['Tab','Enter']){
    const f=fixture();f.type('Before @zz after',8);f.key('ArrowDown');
    const picked=f.key(key);assert.equal(picked.handled,true,key);
    assert.equal(picked.event.prevented,true);assert.equal(picked.event.stopped,true);
    assert.equal(f.field.value,'Before @beta after');assert.deepEqual(f.state.edits,['Before @beta after']);
    assert.equal(f.doc.activeElement,f.field);assert.equal(f.picker.open,false);
    assert.equal(f.field.getAttribute('aria-activedescendant'),null);
    const plain=fixture();plain.type('Ask @a');plain.key(key);assert.equal(plain.field.value,'Ask @alpha ');
  }
});

test('999 no match closes the list and matching edits reopen it without changing writing',()=>{
  const f=fixture();f.type('Ask @a');assert.equal(f.picker.open,true);
  f.type('Ask @az');assert.equal(f.picker.open,false);assert.equal(f.field.getAttribute('aria-expanded'),'false');
  assert.equal(f.key('Tab').handled,false);assert.equal(f.key('Enter').handled,false);
  assert.equal(f.field.value,'Ask @az');assert.deepEqual(f.state.edits,[]);
  f.type('Ask @AL');assert.equal(f.picker.open,true);f.key('Tab');assert.equal(f.field.value,'Ask @alpha ');
});

test('999 closed, modified and composing Tab retains the native key',()=>{
  for(const extra of [{shiftKey:true},{metaKey:true},{ctrlKey:true},{altKey:true},{isComposing:true},{keyCode:229},{defaultPrevented:true}]){
    const f=fixture();f.type('Ask @a');assert.equal(f.key('Tab',extra).handled,false);assert.deepEqual(f.state.edits,[]);
  }
  const f=fixture();f.type('Ask @a');f.key('Escape');assert.equal(f.key('Tab').handled,false);assert.equal(f.field.value,'Ask @a');
});

const cynthia = { id: 'p-' + '1'.repeat(32), name: 'Cynthia', preferName: true };

test('1429 an unmatched query follows the roster without another keystroke or a draft edit', () => {
  const f = fixture();
  f.field.focus();
  f.type('@cy');
  assert.equal(f.picker.open, false);
  f.state.members.push(cynthia);
  f.picker.refresh();
  assert.equal(f.picker.open, true);
  assert.equal(f.picker.list.children[0].textContent, '@Cynthia');
  assert.deepEqual(f.state.edits, []);
  assert.equal(f.key('Tab').handled, true);
  assert.deepEqual(f.state.edits, ['@Cynthia ']);
  assert.deepEqual(addressedTo(f.field.value, f.state.members, []), [cynthia.id]);
});

test('1429 roster arrival respects dismissal, lost focus, composition and a moved caret', () => {
  for (const dismiss of [f => f.key('Escape'), f => f.field.listeners.blur({ relatedTarget: null }),
    f => f.field.listeners.compositionstart(), f => f.field.setSelectionRange(0, 0)]) {
    const f = fixture();
    f.field.focus();
    f.type('Ask @cy');
    dismiss(f);
    f.state.members.push(cynthia);
    f.picker.refresh();
    assert.equal(f.picker.open, false);
    assert.equal(f.key('Tab').handled, false);
    assert.deepEqual(f.state.edits, []);
  }
});

test('1429 a live collision blocks an already painted choice and never suggests an opaque token', () => {
  const f = fixture();
  f.field.focus();
  f.state.members = [cynthia];
  f.type('@cy');
  assert.equal(f.picker.open, true);
  f.state.members.push({ ...cynthia, id: 'p-' + '2'.repeat(32), name: 'cYnThIa' });
  f.key('Tab');
  assert.equal(f.picker.open, false);
  f.picker.refresh();
  assert.equal(f.key('Tab').handled, false);
  let problem;
  assert.deepEqual(addressedTo('@Cynthia ', f.state.members, [], issue => { problem = issue; }), []);
  assert.equal(problem.kind, 'ambiguous', 'a previously completed draft needs a choice in To');
  f.state.members = [{ ...cynthia, name: cynthia.id }];
  f.type('@p-');
  assert.equal(f.picker.open, false);
  assert.deepEqual(f.state.edits, []);
});

test('1429 refreshing preserves a highlighted actor or clears it when that name becomes ambiguous', () => {
  const f = fixture();
  f.state.members = [cynthia];
  f.type('@cy');
  f.state.members.push({ id: 'a-guide', name: 'Cyril', preferName: true });
  f.picker.refresh();
  assert.equal(f.picker.list.children[f.picker.active].dataset.actorId, cynthia.id);
  f.state.members.push({ ...cynthia, id: 'p-' + '2'.repeat(32) });
  f.picker.refresh();
  f.picker.refresh();
  assert.equal(f.picker.list.children.length, 1);
  assert.equal(f.picker.list.children[0].getAttribute('aria-selected'), 'false');
  assert.equal(f.key('Tab').handled, false);
  assert.equal(f.field.value, '@cy');
});
