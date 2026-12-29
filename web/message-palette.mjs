import {glyph} from './glyphs.mjs';
import { COVER_REQUEST_KEY } from './stack-menu-items.mjs';

const keyOf=item=>item.key??item.label;
const pressed=new Set(['Unstar','Mark read','Bring back']);
const keyItems=new Set(['fold','fold-stack','open-stack','level','move-up','move-down','join-up','join-down','undo','reset','moves']);
const rowOrder=['Copy text','Ask for update','cover-refresh','Edit','Tags…','pin-dossier','pin-cover','pin-message','Start a topic from this','Start a new dossier','Add to pipeline','Move dossier to a new topic','Move to topic…','Withdraw question','Show full message','split'];
const families=[['fold',['fold','fold-stack','open-stack','level']],['move',['move-up','move-down']],['join',['join-up','join-down']],['',['undo','reset','moves']]];
const short={reset:'reset place',moves:'move or join…'};

const quote = { label: 'Quote in', glyph: 'topic', choices: new Map([
  ['Start a new dossier', 'This topic'], ['Start a topic from this', 'New topic'],
]) };
const move = { label: 'Move dossier to', glyph: 'movetopic', choices: new Map([
  ['Move dossier to a new topic', 'New topic…'], ['Move to topic…', 'Another…'],
]) };

const pin = { label: 'Pin to top', glyph: 'pin', choices: new Map([
  ['pin-dossier', 'Whole dossier'], ['pin-cover', 'Cover card'], ['pin-message', 'This card'],
]) };
const readerPin = { ...pin, choices: new Map([['pin-message', 'This message']]) };
const layout = { label: 'Layout', glyph: 'layout', choices: new Map([
  ['layout-wide', 'Wide'], ['layout-stacked', 'Stacked'],
]) };
const readerKeys = [
  ['message', ['reader-above', 'reader-below']], ['close', ['reader-close']], ['reply', ['reader-reply']],
  ['fold', ['fold']],
];
const open = { label: 'Open in', glyph: 'layout', choices: new Map([
  ['floating-window', '⧉'], ['open-tab', 'Tab'], ['open-window', 'Window'], ['open-reader', 'Reader'],
]) };

function groupRows(rows, families) {
  const groups = new Set();
  return rows.flatMap(item => {
    const group = families.find(each => each.choices.has(keyOf(item)));
    if (!group) return [item];
    if (groups.has(group)) return [];
    groups.add(group);
    const entries = [...group.choices.keys()].flatMap(choice => rows.filter(row => keyOf(row) === choice));
    return [{ group, entries }];
  });
}

// A card and a dossier share the arrangement, but never the scope of an act.
// Only the joined message itself has a direct split. The picker is a dossier act.
export function cardPaletteParts(items, { reader = false } = {}) {
  const byKey = new Map(items.map(item => [keyOf(item), item]));
  const pick = order => order.map(key => byKey.get(key)).filter(Boolean);
  const opening = byKey.get('pin-message')?.openingPin;
  return {
    leading: pick(['reply', 'React']),
    retract: byKey.get('retract-message'),
    marks: pick(['star', 'Mark unread', 'Mark read', 'Ask for update', 'Edit', 'Copy Link', 'Copy text']),
    sections: reader ? [
      groupRows(pick(['floating-window', 'open-tab', 'open-window']), [open]),
      groupRows(pick(['pin-message', ...quote.choices.keys(), 'File to wiki…']), [readerPin, quote]),
      groupRows(pick([...layout.choices.keys()]), [layout]),
      pick(['Snooze', 'Quote selection', 'Withdraw question']),
    ] : [
      groupRows(pick(['open-reader']), [open]),
      pick(['keep-dossier', 'mark-done']),
      groupRows(pick(['File to wiki…', ...(opening ? pin.choices.keys() : ['pin-message']), ...quote.choices.keys(), 'split']),
        opening ? [pin, quote] : [quote]),
      pick(['Snooze', 'Show full message', 'Withdraw question', 'Redesign…', 'Remove design', 'Retry design change']),
    ],
    keys: reader ? pick(readerKeys.flatMap(([, keys]) => keys)) : [], link: null, danger: [],
  };
}

function dossierPaletteParts(items, showRename) {
  const byKey = new Map(items.map(item => [keyOf(item), item]));
  const pick = order => order.map(key => byKey.get(key)).filter(Boolean);
  return {
    leading: pick(['reply']),
    retract: byKey.get('retract-opening'),
    marks: pick(['star', 'Mark unread', 'Mark read', 'Edit', 'Copy Link', 'Copy text']),
    sections: [
      groupRows(pick(['floating-window', 'open-tab', 'open-window']), [open]),
      pick(['dossier-view', 'Snooze', 'keep-dossier', 'mark-done', 'aside', 'trash']),
      groupRows(pick([COVER_REQUEST_KEY, 'File to wiki…', 'Tags…', ...pin.choices.keys(), ...quote.choices.keys(), ...move.choices.keys(), 'split-sources',
        ...(showRename ? ['rename'] : [])]), [pin, quote, move]),
      [...items.filter(item => keyItems.has(keyOf(item)) && item.description !== undefined), ...pick(['select'])],
    ],
    keys: items.filter(item => keyItems.has(keyOf(item)) && item.description === undefined),
    link: null,
    danger: [],
  };
}

// Classification changes presentation only; exact offered items/acts stay owned
// by their source. In particular two start buttons never share an action.
export function messagePaletteParts(items, { showRename = false } = {}) {
  const marks=new Map(),keys=[],rows=[],danger=[],leading=[];let link=null,reply=null;
  for(const item of items) {
    const key=keyOf(item);
    if ((!showRename && (key === 'rename' || item.label === 'Rename')) || /^Break out paragraphs/.test(item.label)) continue;
    if(key==='reply')reply=item;
    else if(item.toolbarOverflow)leading.push(item);
    else if(key==='Copy Link')link=item;
    else if(key==='Mark read'||key==='Mark unread'){if(!marks.has('read'))marks.set('read',item);}
    else if(key==='star'||key==='aside'&&!item.showLabel)marks.set(key,item);
    else if(keyItems.has(key)&&item.description===undefined)keys.push(item);
    else if(['Unsend','Retract','Delete'].includes(item.label))danger.push(item);
    else rows.push(item);
  }
  const rank=item=>{const n=rowOrder.indexOf(keyOf(item));return n<0?rowOrder.length:n;};
  rows.sort((a,b)=>rank(a)-rank(b));
  return {marks:['star','read','aside'].flatMap(key=>marks.has(key)?[marks.get(key)]:[]),link,keys,danger,
    leading:reply?[reply,...leading]:leading,
    rows: groupRows(rows, rows.some(item => keyOf(item) === 'pin-dossier') ? [pin, quote, move] : [quote, move])};
}

export function renderMessagePalette({doc,root,items,makeButton,glyphFor,showRename,dossier=false,card=false,reader=false,touchSheet=false}) {
  const arranged = dossier || card || reader;
  // A rail link comes before the message actions, including Reply and the marks.
  const tab = !arranged && items[0]?.key === 'open-link-tab' ? items[0] : null;
  const parts = reader || card ? cardPaletteParts(items, { reader }) :
    dossier ? dossierPaletteParts(items, showRename) : messagePaletteParts(tab ? items.slice(1) : items, { showRename });
  if (touchSheet) {
    // Keep the submenu and unique Reader actions as normal rows. Reader's
    // Reply already leads the menu. Omit shortcut buttons from focus order.
    const actions = parts.keys.filter(item => reader ? item.key !== 'reader-reply' : item.key === 'moves');
    if (parts.sections) parts.sections.push(actions);
    else parts.rows.push(...actions);
    parts.keys = [];
  }
  const element=(tag,cls)=>Object.assign(doc.createElement(tag),{className:cls});
  const buttonFor=item=>{
    const button=makeButton(item,items.indexOf(item));button.dataset.menuKey=keyOf(item);
    button.dataset.menuLabel=item.label;button.dataset.menuKeys=item.keys??'';
    button.setAttribute('aria-label',item.label);
    const description = item.description || (arranged && item.tooltip);
    if (description) button.setAttribute('aria-description', description);
    return button;
  };
  const separator=()=>{const node=element('div','palette-sep');node.setAttribute('role','separator');return node;};
  const marksRow=element('div','palette-marks'),markButtons=parts.marks.map(item=>{
    const button=buttonFor(item),on=pressed.has(item.label)||keyOf(item)==='aside'&&item.glyph==='back',name=item.label+(item.keys && !touchSheet?' '+item.keys:'');
    button.classList.add('palette-icon');
    if (!arranged || ['star', 'Mark read', 'Mark unread'].includes(keyOf(item))) {
      button.setAttribute('role','menuitemcheckbox');
      button.setAttribute('aria-pressed',String(on));button.setAttribute('aria-checked',String(on));
    }
    if (keyOf(item) === 'Copy Link') {
      button.classList.add('palette-link');
      button.setAttribute('aria-label', 'Copy link');
    } else button.setAttribute('aria-label',name);
    button.replaceChildren(glyphFor(item));return button;
  });
  marksRow.append(...markButtons);const linkButtons=[];
  if(parts.link){
    const button=buttonFor(parts.link);button.classList.add('palette-icon','palette-link');
    button.setAttribute('aria-label','Copy link');button.replaceChildren(glyphFor(parts.link));
    marksRow.append(button);linkButtons.push(button);
  }
  const rowButtons=[],rows=element('div','palette-rows');
  for (const section of parts.sections ?? [parts.rows]) {
    if (!section.length) continue;
    if (arranged && (rows.children.length || marksRow.children.length)) rows.append(separator());
    for (const entry of section) {
      if (!entry.group) {
        const button = buttonFor(entry);
        rows.append(button);rowButtons.push(button);
        continue;
      }
      const pair=element('div','palette-pair'),words=element('span','palette-pair-words'),choices=element('span','palette-seg');
      const { group, entries } = entry;
      const isPin = group === pin || group === readerPin;
      const opening = group === pin && entries.some(item => item.openingPin);
      if (opening) choices.classList.add('palette-pin-choices');
      const unpin = isPin && !opening && entries.every(item => item.glyph === 'unpin');
      const groupLabel = unpin ? 'Unpin' : group.label;
      pair.setAttribute('role','group');pair.setAttribute('aria-label',groupLabel);words.textContent=groupLabel;
      words.append(glyph(group.glyph,doc));
      for (const item of entries) {
        const button = buttonFor(item), label = isPin && !unpin ? item.label : group.choices.get(keyOf(item));
        button.replaceChildren(label);
        button.setAttribute('aria-label', keyOf(item) === 'floating-window' || group === layout ? item.label : label);
        if (group === layout) button.setAttribute('aria-pressed', String(item.checked));
        choices.append(button);rowButtons.push(button);
      }
      pair.append(words,choices);rows.append(pair);
    }
  }
  const dangerButtons=parts.danger.map(item=>{const button=buttonFor(item);button.classList.add('palette-danger');return button;});
  const foot=element('div','palette-keys'),keyButtons=[];
  for(const [word,family]of reader ? readerKeys : families) {
    const group=parts.keys.filter(item=>family.includes(keyOf(item)));if(!group.length)continue;
    const span=element('span','palette-key-group');
    if(word){const name=element('span','palette-key-word');name.textContent=word;span.append(name);}
    for(const item of group) {
      const key=keyOf(item),cap=item.keys||(key==='fold'?'x':null),button=buttonFor(item);
      const label=element(cap?'kbd':'span','palette-key-cap');
      label.textContent=cap??(key==='level'?(item.label.startsWith('Show all')?'all':'latest'):short[key]??item.label);
      button.replaceChildren(label);span.append(button);keyButtons.push(button);
    }
    foot.append(span);
  }
  root.classList.add('menu-palette');
  root.classList.toggle('dossier-palette', arranged);
  root.classList.toggle('reader-palette', reader);
  const leadingButtons=parts.leading.map(buttonFor);
  const tabButton = tab && buttonFor(tab);
  if (tabButton) root.append(tabButton, separator());
  if (parts.retract) {
    const retract = buttonFor(parts.retract);
    retract.classList.add('palette-icon', 'palette-danger', 'palette-retract');
    retract.replaceChildren(glyphFor(parts.retract));
    leadingButtons.push(retract);
  }
  if(leadingButtons.length){
    const overflow=element('div',arranged?'palette-reply-row':'palette-rows');
    overflow.append(...leadingButtons);
    root.append(overflow,separator());
  }
  if(markButtons.length||linkButtons.length)root.append(marksRow);
  if(rowButtons.length){if(root.children.length && !arranged)root.append(separator());root.append(rows);}
  if(dangerButtons.length){if(root.children.length)root.append(separator());root.append(...dangerButtons);}
  if(keyButtons.length){if(root.children.length)root.append(separator());root.append(foot);}
  if (tabButton) leadingButtons.unshift(tabButton);
  const buttons=[...leadingButtons,...markButtons,...linkButtons,...rowButtons,...dangerButtons,...keyButtons];
  return {buttons,first:[...leadingButtons,...rowButtons,...dangerButtons,...keyButtons].find(button=>!button.disabled)};
}
