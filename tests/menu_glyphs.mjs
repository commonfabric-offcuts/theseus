// The glyph each menu item carries (items 602 and 601; docs/links.md, "A
// message's menu"), by the item's words: the design page's inventory, item by
// item, as it was approved. Written out here, not read from the page's code,
// so a glyph dropped from an item or two items' glyphs swapped fail the checks
// that read it, and so does each glyph's drawing (APPROVED, FROM): a drawing
// changed, a borrowed glyph cloned from another control, or a character that
// draws nothing. They are read by tests/ui_menu_glyphs.test.mjs below the
// browser, and in the browser by tests/stack_native.mjs (a message's ⋯, a
// dossier's menu, a right-click, the phone's sheets and a dossier's title bar ⋯ on a phone),
// tests/reader_compose_native.mjs (the Reader's ⋯), tests/pipeline_native.mjs
// (a pipeline item's ⋯) and tests/notebook_pages_native.mjs (the Reader's ⋯ on
// a Notebook page).
import { shippedUnwatched } from './fixtures/shipped_unwatched_865.mjs';

export const GLYPH_OF = Object.freeze({
  'Show as': 'all',
  Snooze: 'clock',
  'Copy text':'copy', 'Copy selected text':'copy', 'Copy selected cards':'copy', 'Copy to…':'moveto', 'Copy link':'link', 'Set color':'palette',
  'Open as a full page':'openpage', Done:'pencil', 'Show as text':'text', 'Show as cards':'stack', 'Private Draft':'draft', 'Choose dossier…':'dossier', 'Add image…':'image', 'Side by side':'layout', Star:'star', Delete:'drop', 'Undo delete':'undo',
  'Star for me': 'star', Unstar: 'starred', Rename: 'pencil', 'Show all messages': 'all', 'Show latest and unread replies': 'latest',
  Fold: 'fold', Unfold: 'unfold', 'Fold message': 'fold', 'Unfold message': 'unfold', 'Split back out': 'split',
  // A dossier's title bar ⋯ on a phone (item 473): Reply to the first message takes the title bar's own Reply.
  'Reply to the first message': 'reply', 'Reply to the latest message':'reply',
  'Ask about this dossier': 'waits',
  'Update cover': 'refresh', 'Requesting an update': 'refresh',
  'Ask for a cover': 'coverplus',
  'Open the cover request': 'link',
  'Copy Link': 'link', 'Show full message': 'full', Edit: 'pencil', 'Edit page': 'pencil', 'Mark unread': 'unread', 'Mark read': 'read',
  'Ask for update':'refresh','Quote in':'topic','Move dossier to':'movetopic','Move dossier to a new topic':'movetopic','Start a new dossier':'new-dossier','Withdraw question':'undo',Unsend:'undo',Retract:'undo',
  'Mark topic done':'kept','Archive topic':'archive','Move to topic…':'movetopic',Reply:'reply',
  // Item 601: an archive act shows the Reader's archive tray, in every menu.
  'Archive': 'archive', 'Bring back': 'back',
  'Close': 'close', 'Close · it stays in the Dock': 'close',
  'Close · or swipe right': 'close', 'Put away · or swipe right': 'close',
  'Move its stack up': 'up', 'Move its stack down': 'down', 'Fold its stack': 'chevron', 'Open its stack': 'chevdown',
  'Join the stack above': 'joinup', 'Join the stack below': 'joindown', 'Let new replies move it': 'unpin', 'Reset position': 'unpin', Undo: 'undo',
  'Move or join…': 'move', 'Quote selection': 'quote', 'Start a topic from this': 'topic', 'Add to pipeline': 'pipeline',
  'Wide layout': 'layout', 'Stacked layout': 'layout',
  'Move up': 'up', 'Move down': 'down', 'Open its record': 'openpage', 'Drop…': 'drop',
  'People settings': 'settings', 'Agent settings': 'settings',
});
// Items whose words carry a number or a section's name.
const NAMED = [
  [/^Archive dossier$/, 'archive'],
  [/^Bring back(?: dossier|: (?:1 message|(?:[2-9]|[1-9]\d+) messages))$/, 'back'],
  [/^Awaiting .+’s new cover$/, 'refresh'], [/^Copy Link to Revision \d+$/, 'link'],
  [/^Move to \S.*$/, 'moveto'], [/^Set aside to \S.*…$/, 'moveto'],
];

// The glyph the item with these words carries, or null for words no menu offers.
export const glyphOf = label => (Object.hasOwn(GLYPH_OF, label) ? GLYPH_OF[label] : NAMED.find(([words]) => words.test(label))?.[1] ?? null);

// Each glyph as its approved design draws it (starting with item 602), by name: a line drawing on a 24-unit
// grid (vb, its viewBox, where it differs), stroked in the text's colour, sw wide, filled where fill; or a character,
// text. The original catalog is written here; unwatched is rendered from a pinned shipped module. Neither reads
// today's web/glyphs.mjs, so a drawing blanked, swapped or redrawn there fails these checks (misdrawn below).
const folderPlus = { d: 'M3 7V4h7l3 3h8v13H3Z M3 7h18 M12 10v7 M8.5 13.5h7' };
export const APPROVED = Object.freeze({
  clock: { sw: '1.7', d: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 6.5V12l4 2.5' },
  // Item 1724's Dossiers Calendar control, approved in #48956.
  calendar: { d: 'M4 6h16v15H4Z M4 10h16 M8 3v5 M16 3v5' },
  // Item 807's saved-answer tick, approved in #16679.
  'answer-saved': { vb: '0 0 16 16', sw: '2', d: 'M3.5 8.5l3 3 6-7' },
  // Item 605, four rounded 5×5 squares on the topic Agents control.
  agents: { vb: '0 0 16 16', sw: '1.5',
    d: 'M3 2h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z M10 2h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z M3 9h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z M10 9h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z' },
  // Item 746 uses two stacked rounded rectangles on the Feed tab.
  feed: { d: 'M5 4h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M5 14h14a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2z' },
  knowledge: { sw: '1.5', d: 'M12 6a7 7 0 0 0-5-2H3v14h4a7 7 0 0 1 5 2 7 7 0 0 1 5-2h4V4h-4a7 7 0 0 0-5 2v14' },
  // Item 399, People mock v1: the 16px passkey-row key shown in the laptop
  // and phone previews. Designer verified those previews in #6040 and approved
  // their final page in #6045.
  key: { d: 'M14.5 10a5 5 0 1 0-4.5 4.5L16 20h4v-4h-2v-2h-2z M7.5 9h.01' },
  // Item 66 uses the same plus in the Files and Links heads.
  activity: { d: 'M4 6h.01 M8 6h12 M4 12h.01 M8 12h12 M4 18h.01 M8 18h8' },
  add: { d: 'M12 5v14M5 12h14' },
  // Item 1382's emoji picker magnifier, approved in #33164.
  search: { d: 'M15.75 15.75 20 20 M17.5 10.75a6.75 6.75 0 1 1-13.5 0 6.75 6.75 0 0 1 13.5 0Z' },
  'person-add': { sw: '1.7', d: 'M10 4.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7 M3.5 20v-1.2c0-2.9 2.8-5.3 6.5-5.3 1.3 0 2.5.3 3.5.85 M18 13v7 M14.5 16.5h7' },
  'seat-done': { sw: '1.7', d: 'M5 12.5l4.5 4.5L19 7.5' },
  // Item 867: overlapping sheets for Copy text; a paint palette for Set color.
  copy: { d: 'M8 8h13v13H8Z M4 16H3V3h13v1' },
  palette: { d: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.7 1.5 1.5 0 0 1 1-2.8h2a4 4 0 0 0 4-4A9 9 0 0 0 12 3 M7 8h.01 M12 6h.01 M17 9h.01 M6 13h.01' },
  // Notebook menu: text lines, a draft sheet, an image and a dossier folder (873).
  text: { d: 'M4 5h16 M4 10h16 M4 15h16 M4 20h10' },
  //1096: Private draft is a lock; the old draft-sheet glyph remains used elsewhere.
  lock: { d: 'M6 10h12v11H6Z M8 10V7a4 4 0 0 1 8 0v3' },
  draft: { d: 'M14 3H5v18h14V8Z M14 3v5h5 M8 12h8 M8 16h5' },
  image: { d: 'M3 4h18v16H3Z M3 17l5-5 4 4 4-6 5 7 M8 8h.01' },
  dossier: { d: 'M3 7V4h7l3 3h8v13H3Z M3 7h18' },
  'dossier-open': { d: 'M3 20V4h7l3 3h8v3 M3 20l3-10h16l-3 10Z' },
  'dossier-closed': { d: 'M3 7V4h7l3 3h8v13H3Z', fill: true },
  close: { d: 'M7 7l10 10M17 7L7 17' },
  quiet: { d: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z' },
  // Item 870, Tony's selected B drawing.
  stack: { vb: '3 15 56 39', sw: '1.6', d: 'M10.6 37.4 4 40 26 53 54 43 47.4 38.8 M13.4 31.7 6 35 29 47 56 35 50.1 31.9 M8 29 32 41 58 28 34 16Z M21.5 29.6 35 23.2 M26.5 32.2 36 27.6' },
  // Item 676's shipped drawing, independently rendered from its pinned module.
  unwatched: shippedUnwatched,
  // Wheelhouse schedule chip, from the v5 heartbeat drawing.
  heartbeat: { vb: '0 0 16 16', sw: '1.6', d: 'M1 8.5h3l1.6-3.5 2.4 7 2-5 1.2 1.5H15' },
  // Item 738's approved cover refresh drawing, frozen independently of its implementation.
  refresh: { d: 'M20 10a8 8 0 1 0-1.8 7 M20 4v6h-6' },
  'still-needed': { d: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Z M9 9a3 3 0 1 1 5.2 2c-1.2 1.3-2.2 1.4-2.2 3 M12 17.5h.01' },
  // Item 840's cover sheet with a plus, shared by its title button and menu.
  coverplus: { d: 'M13 4H4v16h15V11 M7 9h4 M7 13h8 M7 17h6 M18 2v6 M15 5h6' },
  archive: { vb: '0 0 20 20', sw: '1.6', d: 'M2.5 3.5h15V7h-15zM3.75 7v9.5h12.5V7M8 10.5h4' },
  reply: { d: 'M9.5 7 4.5 12l5 5 M5 12h9.5a5 5 0 0 1 5 5v1' },
  back: { d: 'M4 14v4.5h16V14 M12 14V4 M8 8l4-4 4 4' },
  trash: { d: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 10v7 M14 10v7' },
  full: { d: 'M12 3v18 M8 7l4-4 4 4 M8 17l4 4 4-4' },
  fold: { d: 'M12 2.5v7 M8.5 6.5l3.5 3.5 3.5-3.5 M5 12h14 M12 21.5v-7 M8.5 17.5l3.5-3.5 3.5 3.5' },
  unfold: { d: 'M12 10V3 M8.5 6l3.5-3.5L15.5 6 M5 12h14 M12 14v7 M8.5 18l3.5 3.5 3.5-3.5' },
  star: { d: 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z' },
  starred: { d: 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z', fill: true },
  pencil: { d: 'M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16z M13.5 6.5l4 4' },
  'folder-plus': folderPlus,
  'new-dossier': folderPlus,
  quote: { text: '❝' },
  openpage: { vb: '0 0 20 20', sw: '1.7', d: 'M11.5 3.5h5v5M16.5 3.5l-6 6M8.5 4.5h-4v11h11v-4' },
  // Item 942, the settings gear approved in #20542.
  settings: { d: 'M9.5 5.8l.6-2.3h3.8l.6 2.3 1.6.9 2.3-.6 1.9 3.3-1.7 1.7v1.8l1.7 1.7-1.9 3.3-2.3-.6-1.6.9-.6 2.3h-3.8l-.6-2.3-1.6-.9-2.3.6-1.9-3.3 1.7-1.7v-1.8L3.7 9.4l1.9-3.3 2.3.6z M14.5 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0z' },
  chevron: { d: 'M9 6l6 6-6 6' },
  chevdown: { d: 'M6 9l6 6 6-6' },
  all: { d: 'M4 6h16 M4 12h16 M4 18h16' },
  latest: { d: 'M4 6h7 M4 12h7 M4 18h16' },
  link: { d: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1' },
  unread: { d: 'M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0', fill: true },
  read: { d: 'M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0' },
  split: { d: 'M6 4v6a4 4 0 0 0 4 4h8 M14 10l4 4-4 4 M6 20v-4' },
  up: { d: 'M5 4h14 M12 20V8 M7 13l5-5 5 5' },
  down: { d: 'M5 20h14 M12 4v12 M7 11l5 5 5-5' },
  joinup: { d: 'M7 20v-5l5-5 5 5v5 M12 10V3 M9 6l3-3 3 3' },
  joindown: { d: 'M7 4v5l5 5 5-5V4 M12 14v7 M9 18l3 3 3-3' },
  // The pin in item 1260's feed strip uses the existing pin outline.
  pin: { d: 'M9 4h6 M10 4v5l-3 4h10l-3-4V4 M12 13v7' },
  unpin: { d: 'M9 4h6 M10 4v5l-3 4h10l-3-4V4 M12 13v7 M4 4l16 16' },
  undo: { d: 'M9 14 4 9l5-5 M4 9h10.5a5.5 5.5 0 0 1 0 11H11' },
  move: { d: 'M12 3v18 M3 12h18 M9 6l3-3 3 3 M9 18l3 3 3-3 M6 9l-3 3 3 3 M18 9l3 3-3 3' },
  topic: { d: 'M4 5h16v11H9l-5 4z M12 8v5 M9.5 10.5h5' },
  // Item 1128 places the Conversation and Done glyphs in the outline footer.
  conversation: { d: 'M4 5h16v11H9l-5 4z' },
  'topics-done': { d: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z M8 12l2.5 2.5L16 9' },
  pipeline: { d: 'M4 6h10 M4 11h10 M4 16h6 M17 13v7 M13.5 16.5h7' },
  layout: { d: 'M3.5 5h17v14h-17z M12 5v14' },
  'right-rail': { d: 'M3.5 5h17v14h-17z M14.5 5v14' },
  moveto: { d: 'M3 12h11 M10 8l4 4-4 4 M14 4h6v16h-6' },
  // Tony's selected candidate A: a dossier moves to another topic.
  movetopic: { d: 'M3 19.5V4.5h6.5l2.5 2.5h9v12.5Z M7.5 13.25h8.5 M13 10.25l3 3-3 3' },
  drop: { d: 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0 M9 9l6 6 M15 9l-6 6' },
  // A dossier's cover's pills, as item 624's approved design page draws them.
  payload: { d: 'M4 8l8-4 8 4v8l-8 4-8-4z M4 8l8 4 8-4 M12 12v8' },
  kept: { d: 'M5 12.5l4.5 4.5L19 7.5' },
  waits: { d: 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0 M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5 M12 16.5v.01' },
});
// The glyphs a control of the page already draws, by the control the design page names: a menu item's pencil is the
// topic's New message button's own drawing, and its tray the Reader's archive button's, whatever either draws.
export const FROM = Object.freeze({
  pencil: '#new-message > [data-pencil-glyph]',
  'folder-plus': '#new-message > [data-folder-plus-glyph]',
  'new-dossier': '#new-message > [data-folder-plus-glyph]',
  archive: '#reader-aside svg',
});

// A drawing as one line of text, the same in the page and below it: its viewBox, then each shape inside it by tag
// and attributes, the attributes by name and their spaces collapsed.
export function signature(box, shapes) {
  const tidy = value => String(value ?? '').trim().replace(/\s+/g, ' ');
  return tidy(box) + '|' + shapes.map(([tag, attributes]) => tag + '(' + attributes.map(([name, value]) => name + '=' + tidy(value))
    .sort().join(';') + ')').join('');
}
// The approved drawing of the glyph called name, as signature() writes it; a character as text:… .
export function approved(name) {
  if (!Object.hasOwn(APPROVED, name)) return null;
  const { vb = '0 0 24 24', sw = '1.8', d, fill = false, text } = APPROVED[name];
  if (text) return 'text:' + text;
  return signature(vb, [['path', [['d', d], ['fill', fill ? 'currentColor' : 'none'], ['stroke', 'currentColor'], ['stroke-width', sw],
    ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]]]);
}

// Every row of every open menu on the page, as an expression for a page's evaluate: the menu's name, the item's
// words (its text without its keys), its keys, the glyphs it carries by name, where its glyph and its words sit,
// what its glyph draws (drawing, as signature() writes it) and whether that leaves any ink (draws), and what each
// control in FROM draws on the page at that moment (sources). A character's drawing is what the stylesheet puts
// before it, as computed; it draws when that character has ink at the computed size, in a colour that shows.
export const ROWS = `(()=>{const signature=${signature.toString()};const FROM=${JSON.stringify(FROM)};
  const paints=c=>Boolean(c)&&c!=='none'&&c!=='transparent'&&!/^rgba\\([^)]*,\\s*0\\)$/.test(c);
  const drawing=g=>{if(!g)return null;
    if(g.localName==='svg')return signature(g.getAttribute('viewBox'),[...g.querySelectorAll('*')].map(s=>[s.localName,[...s.attributes].map(a=>[a.name,a.value])]));
    const before=getComputedStyle(g,'::before'),said=before.content.replace(/^attr\\(([\\w-]+)\\)$/,(_,name)=>JSON.stringify(g.getAttribute(name)??''));
    return 'text:'+(/^(["']).*\\1$/.test(said)?said.slice(1,-1):'')};
  const draws=g=>{if(!g)return false;
    if(g.localName==='svg')return [...g.querySelectorAll('*')].some(s=>{const c=getComputedStyle(s),r=s.getBoundingClientRect();
      return c.display!=='none'&&c.visibility!=='hidden'&&Number(c.opacity)>0&&(r.width>0||r.height>0)&&((paints(c.stroke)&&parseFloat(c.strokeWidth)>0)||paints(c.fill))});
    const before=getComputedStyle(g,'::before'),text=drawing(g).slice(5);
    if(!text||before.display==='none'||before.visibility==='hidden'||!paints(before.color)||!(parseFloat(before.fontSize)>=9))return false;
    const pen=document.createElement('canvas').getContext('2d');pen.font=[before.fontStyle,before.fontWeight,before.fontSize,before.fontFamily].join(' ');
    const m=pen.measureText(text);return m.width>0&&m.actualBoundingBoxAscent+m.actualBoundingBoxDescent>0};
  const sources=Object.fromEntries(Object.entries(FROM).map(([name,at])=>[name,drawing(document.querySelector(at))]));
  return [...document.querySelectorAll('[role=menu] [role=menuitem], [role=menu].menu-palette [role=menuitemcheckbox], .menu-palette .palette-pair-words')].filter(b=>b.getClientRects().length).map(b=>{
  const palette=b.closest('.menu-palette'),kind=palette?(b.closest('.palette-keys')?'key':b.closest('.palette-seg')?'segment':b.closest('.palette-marks')?'mark':'row'):'row';
  const glyphs=[...b.querySelectorAll('[data-glyph]')],keys=b.querySelector('.menu-keys, kbd');
  const words=[...b.childNodes].filter(n=>!(n.nodeType===1&&n.matches('.menu-keys, kbd, [data-glyph]')));
  const range=document.createRange();if(words.length){range.setStartBefore(words[0]);range.setEndAfter(words.at(-1))}
  const box=r=>r?{left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}:null;
  const g=glyphs[0],seen=g&&g.getClientRects().length>0&&getComputedStyle(g).visibility!=='hidden'&&Number(getComputedStyle(g).opacity)>0;
  return {menu:b.closest('[role=menu]').getAttribute('aria-label'),label:b.dataset.menuLabel??words.map(n=>n.textContent).join(''),keys:keys?.textContent??b.dataset.menuKeys??null,text:b.textContent,
    kind,key:b.dataset.menuKey??null,ariaLabel:b.getAttribute('aria-label'),title:b.title,pressed:b.getAttribute('aria-pressed'),checked:b.getAttribute('aria-checked'),coarse:matchMedia('(pointer:coarse)').matches,
    glyphs:glyphs.map(e=>e.dataset.glyph),seen:Boolean(seen),hidden:g?g.getAttribute('aria-hidden'):null,
    glyph:box(g?.getBoundingClientRect()),words:words.length?box(range.getBoundingClientRect()):null,row:box(b.getBoundingClientRect()),
    colour:g?getComputedStyle(g,g.localName==='svg'?null:'::before').color:null,ink:getComputedStyle(b).color,
    drawing:drawing(g),draws:draws(g),sources}})})()`;

// Each row that does not carry exactly its glyph, as "words: has [..], wants name"; none when every row does.
const paletteKeys=new Set(['fold','fold-stack','open-stack','level','move-up','move-down','join-up','join-down','undo','reset','moves']);
const segmentCaption = new Map([
  ['Start a new dossier', 'This topic'], ['Start a topic from this', 'New topic'],
  ['Move dossier to a new topic', 'New topic…'], ['Move to topic…', 'Another…'],
]);
const glyphless=row=>row.menu==='This message'&&(row.kind==='key'&&paletteKeys.has(row.key)||row.kind==='segment'&&segmentCaption.has(row.key));
const expectedGlyph=row=>row.menu==='This message'&&row.label==='Withdraw question'?'waits':glyphOf(row.label);
export const misglyphed = rows => rows.filter(row => glyphless(row)?row.glyphs.length!==0:row.glyphs.length!==1||row.glyphs[0]!==expectedGlyph(row))
  .map(row => `${row.menu} / ${row.label}: has [${row.glyphs.join(', ')}], wants ${glyphless(row)?'an action caption':expectedGlyph(row)}`);

// Each row whose glyph does not draw what its meaning draws, as "words: what is wrong"; none when every row does. The
// glyph of the item's words (glyphOf) must draw the approved drawing, leave ink, and, where a control of the page
// draws it (FROM), be that control's own drawing as the page shows it then, and the control must still draw it. A
// name carried right with a drawing wrong is caught here, not by misglyphed.
export const misdrawn = rows => rows.flatMap(row => {
  if(glyphless(row))return [];
  const name = expectedGlyph(row), want = approved(name), wrong = [];
  if (!want) return [`${row.menu} / ${row.label}: no approved glyph for these words`];
  if (row.drawing !== want) wrong.push(`draws ${row.drawing}, not the approved ${name} ${want}`);
  if (!row.draws) wrong.push('leaves no ink');
  if (Object.hasOwn(FROM, name)) {
    const source = row.sources?.[name];
    if (row.drawing !== source) wrong.push(`is not the drawing of ${FROM[name]}, which draws ${source}`);
    if (source !== want) wrong.push(`${FROM[name]} no longer draws the approved ${name}: ${source}`);
  }
  return wrong.length ? [`${row.menu} / ${row.label}: ${wrong.join('; ')}`] : [];
});

// Each row whose glyph is not drawn as the design page draws it: shown, silent to a screen reader, 18px square, before
// the item's words with a 6 to 14px gap, its middle on the words' middle, inside its row, and in the row's own colour.
export const misplaced = rows => rows.flatMap(row => {
  const { glyph: g, words: w, row: r } = row, wrong = [];
  if(glyphless(row)){
    const visible = row.kind === 'segment' ? segmentCaption.get(row.key) : row.label;
    if(!row.label||row.ariaLabel!==visible||row.title!==row.label)wrong.push('missing or wrong full action name');
    if(!row.text.trim())wrong.push('empty action caption');
    if(row.kind==='segment'&&(row.key!==row.label||row.text!==visible))wrong.push('wrong grouped action');
    if(!r||r.width<=0||r.height<(row.coarse?44:1))wrong.push('missing or undersized action target');
    return wrong.map(problem=>`${row.menu} / ${row.label}: ${problem}`);
  }
  if(row.menu==='This message'&&row.kind==='mark'){
    if(!g||!r)return [`${row.menu} / ${row.label}: missing icon target`];
    if(!row.seen||row.hidden!=='true')wrong.push('icon is hidden or spoken');
    if(Math.abs(g.width-18)>.5||Math.abs(g.height-18)>.5)wrong.push('icon is not18px square');
    if(Math.abs((g.left+g.right-r.left-r.right)/2)>2||Math.abs((g.top+g.bottom-r.top-r.bottom)/2)>2)wrong.push('icon not centred');
    const name=row.key==='Copy Link'?'Copy link':row.label+(row.keys?' '+row.keys:'');
    if(row.ariaLabel!==name||row.title!==name)wrong.push('missing mark name or key');
    if(row.key!=='Copy Link'){
      const on=String(['Unstar','Mark read','Bring back'].includes(row.label)||row.key==='aside'&&expectedGlyph(row)==='back');
      if(row.pressed!==on||row.checked!==on)wrong.push('incorrect offered mark state');
    }
    if(row.coarse&&r.height<44)wrong.push('undersized coarse mark');
    if(g.left<r.left||g.right>r.right||g.top<r.top-.5||g.bottom>r.bottom+.5)wrong.push('outside its target');
    if(row.colour!==row.ink)wrong.push('wrong icon colour');
    return wrong.map(problem=>`${row.menu} / ${row.label}: ${problem}`);
  }
  if (!g || !w) return [`${row.menu} / ${row.label}: no glyph or no words to measure`];
  if (!row.seen) wrong.push('not shown');
  if (row.hidden !== 'true') wrong.push('heard by a screen reader');
  if (Math.abs(g.width - 18) > 0.5 || Math.abs(g.height - 18) > 0.5) wrong.push(`${g.width}x${g.height}, not 18px square`);
  const gap = w.left - g.right;
  if (gap < 6 || gap > 14) wrong.push(`${gap.toFixed(1)}px before its words`);
  if (Math.abs((g.top + g.bottom) / 2 - (w.top + w.bottom) / 2) > 2) wrong.push(`its middle ${((g.top + g.bottom) / 2 - (w.top + w.bottom) / 2).toFixed(1)}px off its words'`);
  if (g.left < r.left || g.right > r.right || g.top < r.top - 0.5 || g.bottom > r.bottom + 0.5) wrong.push('outside its row');
  if (row.colour !== row.ink) wrong.push(`in ${row.colour}, not its row's ${row.ink}`);
  return wrong.length ? [`${row.menu} / ${row.label}: ${wrong.join('; ')}`] : [];
});
