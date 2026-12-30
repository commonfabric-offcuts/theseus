import {glyph} from './glyphs.mjs';
import { COVER_REQUEST_KEY } from './stack-menu-items.mjs';

const keyOf=item=>item.key??item.label;
const pressed=new Set(['Unstar','Mark read','Bring back']);
const keyItems=new Set(['fold','fold-stack','open-stack','level','move-up','move-down','join-up','join-down','undo','reset','moves']);
const families=[['fold',['fold','fold-stack','open-stack','level']],['move',['move-up','move-down']],['join',['join-up','join-down']],['',['undo','reset','moves']]];
const short={reset:'reset place',moves:'move or join…'};

const quote = { label: 'Quote in', glyph: 'topic', choices: new Map([
  ['Start a new dossier', 'This topic'], ['Start a topic from this', 'New topic'],
]) };
const move = { label: 'Move dossier to', glyph: 'movetopic', choices: new Map([
  ['Move dossier to a new topic', 'New topic…'], ['Move to topic…', 'Another…'],
]) };

const view = { label: 'Show as', glyph: 'all', choices: new Map([
  ['dossier-view-cards', 'Cards'], ['dossier-view-chat', 'Chat'],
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

const actionSections = [
  ['mark-done', 'aside', 'keep-dossier', 'Snooze', 'Withdraw question'],
  [...quote.choices.keys(), ...open.choices.keys(), 'open-link-tab', 'Open in Reader'],
  [...view.choices.keys(), ...pin.choices.keys(), 'Tags…', 'File to wiki…', ...move.choices.keys(), 'cover-refresh'],
];
const actionOrder = new Map(actionSections.flat().map((key, index) => [key, index]));
const actionKey = item => keyOf(item) === 'aside' && item.glyph === 'close' ? 'keep-dossier' : keyOf(item);
const dangerOrder = new Map(['Delete', 'trash', 'Move to Trash', 'Move to trash', 'retract-opening',
  'retract-message', 'Retract', 'Unsend'].map((key, index) => [key, index]));
const dangerRank = item => dangerOrder.get(keyOf(item)) ?? dangerOrder.get(item.label);
const byAction = (a, b) => (actionOrder.get(actionKey(a)) ?? Infinity) - (actionOrder.get(actionKey(b)) ?? Infinity);

function orderedSections(rows, groups) {
  const other = rows.filter(item => !actionOrder.has(actionKey(item)));
  const sections = actionSections.map(keys => {
    const section = rows.filter(item => keys.includes(actionKey(item)));
    return groupRows(section.sort(byAction), groups);
  });
  return [...sections, groupRows(other, groups)];
}

// The source still decides which acts belong to each surface.
export function cardPaletteParts(items, { reader = false } = {}) {
  const byKey = new Map(items.map(item => [keyOf(item), item]));
  const pick = order => order.map(key => byKey.get(key)).filter(Boolean);
  const opening = byKey.get('pin-message')?.openingPin;
  const pinKeys = opening && !reader ? [...pin.choices.keys()] : ['pin-message'];
  const rows = pick([
    ...(reader ? ['floating-window', 'open-tab', 'open-window'] : ['open-reader', 'keep-dossier', 'mark-done']),
    ...pinKeys, ...quote.choices.keys(), 'File to wiki…', 'Snooze', 'Withdraw question',
    ...(reader ? [...layout.choices.keys(), 'Quote selection'] :
      ['React', 'split', 'Show full message', 'Redesign…', 'Remove design', 'Retry design change']),
  ]);
  return {
    leading: pick(['reply']),
    marks: pick(['star', 'Mark unread', 'Mark read', 'Ask for update', 'Edit', 'Copy Link', 'Copy text']),
    sections: orderedSections(rows, [open, quote, layout, ...(reader ? [readerPin] : opening ? [pin] : [])]),
    keys: reader ? pick(readerKeys.flatMap(([, keys]) => keys)) : [],
    link: null,
    danger: pick(['retract-message']),
  };
}

function dossierPaletteParts(items, showRename) {
  const byKey = new Map(items.map(item => [keyOf(item), item]));
  const pick = order => order.map(key => byKey.get(key)).filter(Boolean);
  const rows = [
    ...pick(['floating-window', 'open-tab', 'open-window', ...view.choices.keys(), 'Snooze', 'keep-dossier', 'mark-done', 'aside',
      COVER_REQUEST_KEY, 'File to wiki…', 'Tags…', ...pin.choices.keys(), ...quote.choices.keys(),
      ...move.choices.keys(), 'split-sources', ...(showRename ? ['rename'] : [])]),
    ...items.filter(item => keyItems.has(keyOf(item)) && item.description !== undefined),
    ...pick(['select']),
  ];
  return {
    leading: pick(['reply']),
    marks: pick(['star', 'Mark unread', 'Mark read', 'Edit', 'Copy Link', 'Copy text']),
    sections: orderedSections(rows, [open, view, pin, quote, move]),
    keys: items.filter(item => keyItems.has(keyOf(item)) && item.description === undefined),
    link: null,
    danger: pick(['trash', 'retract-opening']),
  };
}

export function messagePaletteParts(items, { showRename = false } = {}) {
  const marks = new Map(), keys = [], rows = [], danger = [], leading = [];
  let link = null, reply = null;
  for (const item of items) {
    const key = keyOf(item);
    if ((!showRename && (key === 'rename' || item.label === 'Rename')) || /^Break out paragraphs/.test(item.label)) continue;
    if (key === 'reply') reply = item;
    else if (key === 'Copy Link') link = item;
    else if (key === 'Mark read' || key === 'Mark unread') {
      if (!marks.has('read')) marks.set('read', item);
    } else if (key === 'star' || key === 'aside' && item.glyph === 'back' && !item.showLabel) marks.set(key, item);
    else if (keyItems.has(key) && item.description === undefined) keys.push(item);
    else if (dangerRank(item) !== undefined) danger.push(item);
    else if (item.toolbarOverflow && !actionOrder.has(actionKey(item))) leading.push(item);
    else rows.push(item);
  }
  const groups = [quote, open, view, move];
  if (rows.some(item => keyOf(item) === 'pin-dossier')) groups.push(pin);
  return {
    marks: ['star', 'read', 'aside'].flatMap(key => marks.has(key) ? [marks.get(key)] : []),
    link, keys, danger: danger.sort((a, b) => dangerRank(a) - dangerRank(b)),
    leading: reply ? [reply, ...leading] : leading,
    rows: orderedSections(rows, groups).flat(),
  };
}

export function orderShelvedDossierItems(items) {
  const rank = item => {
    const key = keyOf(item);
    if (key === 'reply') return -2;
    return actionOrder.get(key) ?? (dangerRank(item) === undefined ? actionOrder.size : actionOrder.size + 1);
  };
  return [...items].sort((a, b) => rank(a) - rank(b));
}

export function renderMessagePalette({doc,root,items,makeButton,glyphFor,showRename,dossier=false,card=false,reader=false,touchSheet=false}) {
  const arranged = dossier || card || reader;
  const parts = reader || card ? cardPaletteParts(items, { reader }) :
    dossier ? dossierPaletteParts(items, showRename) : messagePaletteParts(items, { showRename });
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
      if (opening) {
        pair.setAttribute('data-pins', '');
        choices.classList.add('palette-pin-choices');
      }
      const unpin = isPin && !opening && entries.every(item => item.glyph === 'unpin');
      const groupLabel = unpin ? 'Unpin' : group.label;
      pair.setAttribute('role','group');pair.setAttribute('aria-label',groupLabel);words.textContent=groupLabel;
      words.append(glyph(group.glyph,doc));
      for (const item of entries) {
        const button = buttonFor(item), label = isPin && !unpin ? item.label : group.choices.get(keyOf(item));
        button.replaceChildren(label);
        button.setAttribute('aria-label', keyOf(item) === 'floating-window' || group === layout ? item.label : label);
        if (group === layout) button.setAttribute('aria-pressed', String(item.checked));
        if (group === view) button.setAttribute('role', 'menuitemradio');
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
  if(leadingButtons.length){
    const overflow=element('div',arranged?'palette-reply-row':'palette-rows');
    overflow.append(...leadingButtons);
    root.append(overflow,separator());
  }
  if(markButtons.length||linkButtons.length)root.append(marksRow);
  if(rowButtons.length){if(root.children.length && !arranged)root.append(separator());root.append(rows);}
  if(keyButtons.length){if(root.children.length)root.append(separator());root.append(foot);}
  if(dangerButtons.length){if(root.children.length)root.append(separator());root.append(...dangerButtons);}
  const buttons=[...leadingButtons,...markButtons,...linkButtons,...rowButtons,...keyButtons,...dangerButtons];
  return {buttons,first:[...leadingButtons,...rowButtons,...keyButtons,...dangerButtons].find(button=>!button.disabled)};
}
