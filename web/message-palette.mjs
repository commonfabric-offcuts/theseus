import {glyph} from './glyphs.mjs';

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
  ['pin-dossier', 'Whole dossier'], ['pin-cover', 'Cover card'],
]) };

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
  const groups = new Map();
  const groupedRows = rows.flatMap(item => {
    const key = keyOf(item);
    const group = [pin, quote, move].find(group => group.choices.has(key));
    if (!group) return [item];
    if (groups.has(group)) return [];
    const entries = [...group.choices.keys()].flatMap(choice => rows.filter(row => keyOf(row) === choice));
    groups.set(group, entries);
    return [{ group, entries }];
  });
  return {marks:['star','read','aside'].flatMap(key=>marks.has(key)?[marks.get(key)]:[]),link,keys,danger,
    leading:reply?[reply,...leading]:leading,
    rows: groupedRows};
}

export function renderMessagePalette({doc,root,items,makeButton,glyphFor,showRename}) {
  const parts=messagePaletteParts(items,{showRename}),element=(tag,cls)=>Object.assign(doc.createElement(tag),{className:cls});
  const buttonFor=item=>{
    const button=makeButton(item,items.indexOf(item));button.dataset.menuKey=keyOf(item);
    button.dataset.menuLabel=item.label;button.dataset.menuKeys=item.keys??'';
    button.setAttribute('aria-label',item.label);
    if(item.description)button.setAttribute('aria-description',item.description);
    if (!item.noTooltip) button.title=item.tooltip??item.label;
    return button;
  };
  const separator=()=>{const node=element('div','palette-sep');node.setAttribute('role','separator');return node;};
  const marksRow=element('div','palette-marks'),markButtons=parts.marks.map(item=>{
    const button=buttonFor(item),on=pressed.has(item.label),name=item.label+(item.keys?' '+item.keys:'');
    button.classList.add('palette-icon');button.setAttribute('role','menuitemcheckbox');
    button.setAttribute('aria-pressed',String(on));button.setAttribute('aria-checked',String(on));
    button.setAttribute('aria-label',name);button.title=name;button.replaceChildren(glyphFor(item));return button;
  });
  marksRow.append(...markButtons);const linkButtons=[];
  if(parts.link){
    const button=buttonFor(parts.link);button.classList.add('palette-icon','palette-link');
    button.setAttribute('aria-label','Copy link');button.title='Copy link';button.replaceChildren(glyphFor(parts.link));
    marksRow.append(button);linkButtons.push(button);
  }
  const rowButtons=[],rows=element('div','palette-rows');
  for(const entry of parts.rows) {
    if(entry.group) {
      const pair=element('div','palette-pair'),words=element('span','palette-pair-words'),choices=element('span','palette-seg');
      const { group, entries } = entry;
      const groupLabel = group === pin && entries.every(item => item.glyph === 'unpin') ? 'Unpin' : group.label;
      pair.setAttribute('role','group');pair.setAttribute('aria-label',groupLabel);words.textContent=groupLabel;
      words.append(glyph(group.glyph,doc));
      for (const item of entries) {
        const button = buttonFor(item), label = group === pin && groupLabel !== 'Unpin' ? item.label : group.choices.get(keyOf(item));
        button.replaceChildren(label);
        button.setAttribute('aria-label', label);
        choices.append(button);rowButtons.push(button);
      }
      pair.append(words,choices);rows.append(pair);
    } else {const button=buttonFor(entry);rows.append(button);rowButtons.push(button);}
  }
  const dangerButtons=parts.danger.map(item=>{const button=buttonFor(item);button.classList.add('palette-danger');return button;});
  const foot=element('div','palette-keys'),keyButtons=[];
  for(const [word,family]of families) {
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
  const leadingButtons=parts.leading.map(buttonFor);
  if(leadingButtons.length){
    const overflow=element('div','palette-rows');overflow.append(...leadingButtons);
    root.append(overflow,separator());
  }
  if(markButtons.length||linkButtons.length)root.append(marksRow);
  if(rowButtons.length){if(root.children.length)root.append(separator());root.append(rows);}
  if(dangerButtons.length){if(root.children.length)root.append(separator());root.append(...dangerButtons);}
  if(keyButtons.length){if(root.children.length)root.append(separator());root.append(foot);}
  const buttons=[...leadingButtons,...markButtons,...linkButtons,...rowButtons,...dangerButtons,...keyButtons];
  return {buttons,first:[...leadingButtons,...rowButtons,...dangerButtons,...keyButtons].find(button=>!button.disabled)};
}
