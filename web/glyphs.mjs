// The small glyphs a menu's items show beside their words (items 602 and 601,
// docs/links.md, "A message's menu"): each a line drawing in the text's own
// colour, silent to a screen reader, which hears the item's words instead.
// Drawn, not typed, so every engine shows the same shape and none turns one
// into a coloured emoji.
//
// One meaning keeps one glyph wherever it shows. A glyph a control on the
// page already draws is that control's own drawing (BORROWED), never a copy
// of it: Edit, Rename and Edit page take the pencil of the topic's New
// message, and Archive the tray of the Reader's archive button. The
// rest are drawn here once, on the 24-unit grid the pencil is drawn on.
//
// A dossier's title bar and a message's bar show glyphs in place of words,
// with the button's name as its tooltip. Archive uses the Reader's own tray
// everywhere, including the title bar and its phone menu (item 601).
const DRAWN = {
  activity: { d: 'M4 6h.01 M8 6h12 M4 12h.01 M8 12h12 M4 18h.01 M8 18h8' },
  clock: { sw: '1.7', d: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 6.5V12l4 2.5' },
  calendar: { d: 'M4 6h16v15H4Z M4 10h16 M8 3v5 M16 3v5' },
  agents: { vb: '0 0 16 16', sw: '1.5',
    d: 'M3 2h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z M10 2h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z M3 9h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z M10 9h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z' },
  feed: { d: 'M5 4h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M5 14h14a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2z' },
  knowledge: { sw: '1.5', d: 'M12 6a7 7 0 0 0-5-2H3v14h4a7 7 0 0 1 5 2 7 7 0 0 1 5-2h4V4h-4a7 7 0 0 0-5 2v14' },
  add: { d: 'M12 5v14M5 12h14' },
  search: { d: 'M15.75 15.75 20 20 M17.5 10.75a6.75 6.75 0 1 1-13.5 0 6.75 6.75 0 0 1 13.5 0Z' },
  'person-add': { sw: '1.7', d: 'M10 4.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7 M3.5 20v-1.2c0-2.9 2.8-5.3 6.5-5.3 1.3 0 2.5.3 3.5.85 M18 13v7 M14.5 16.5h7' },
  'seat-done': { sw: '1.7', d: 'M5 12.5l4.5 4.5L19 7.5' },
  copy: { d: 'M8 8h13v13H8Z M4 16H3V3h13v1' },
  palette: { d: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.7 1.5 1.5 0 0 1 1-2.8h2a4 4 0 0 0 4-4A9 9 0 0 0 12 3 M7 8h.01 M12 6h.01 M17 9h.01 M6 13h.01' },
  // Notebook menu: text lines, a draft sheet, an image and a dossier folder (873).
  text: { d: 'M4 5h16 M4 10h16 M4 15h16 M4 20h10' },
  lock: { d: 'M6 10h12v11H6Z M8 10V7a4 4 0 0 1 8 0v3' },
  draft: { d: 'M14 3H5v18h14V8Z M14 3v5h5 M8 12h8 M8 16h5' },
  image: { d: 'M3 4h18v16H3Z M3 17l5-5 4 4 4-6 5 7 M8 8h.01' },
  dossier: { d: 'M3 7V4h7l3 3h8v13H3Z M3 7h18' },
  'dossier-open': { d: 'M3 20V4h7l3 3h8v3 M3 20l3-10h16l-3 10Z' },
  'dossier-closed': { d: 'M3 7V4h7l3 3h8v13H3Z', fill: true },
  close: { d: 'M7 7l10 10M17 7L7 17' },
  quiet: { d: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z' },
  // Tony's B: three cards fanned slightly, with hidden lines removed (870).
  stack: { vb: '3 15 56 39', sw: '1.6', d: 'M10.6 37.4 4 40 26 53 54 43 47.4 38.8 M13.4 31.7 6 35 29 47 56 35 50.1 31.9 M8 29 32 41 58 28 34 16Z M21.5 29.6 35 23.2 M26.5 32.2 36 27.6' },
  // No agent was notified of this message. It says nothing about read access.
  unwatched: { d: 'M3 3l18 18 M10 5.2a10 10 0 0 1 11 6.8 15 15 0 0 1-3.2 4.4 M6.3 6.3A16 16 0 0 0 3 12s3 7 9 7a9 9 0 0 0 4-.9 M9.2 9.2a4 4 0 0 0 5.6 5.6' },
  // Ask for a new cover; the same drawing turns while Core awaits it.
  heartbeat: { vb: '0 0 16 16', sw: '1.6', d: 'M1 8.5h3l1.6-3.5 2.4 7 2-5 1.2 1.5H15' },
  refresh: { d: 'M20 10a8 8 0 1 0-1.8 7 M20 4v6h-6' },
  'still-needed': { d: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Z M9 9a3 3 0 1 1 5.2 2c-1.2 1.3-2.2 1.4-2.2 3 M12 17.5h.01' },
  // Ask for a first cover: a sheet, with a plus at its upper-right corner.
  coverplus: { d: 'M13 4H4v16h15V11 M7 9h4 M7 13h8 M7 17h6 M18 2v6 M15 5h6' },
  // Reply, and Reply to the first message: an arrow turning back to the left.
  reply: { d: 'M9.5 7 4.5 12l5 5 M5 12h9.5a5 5 0 0 1 5 5v1' },
  // Bring back: a tray, an arrow coming up out of it.
  back: { d: 'M4 14v4.5h16V14 M12 14V4 M8 8l4-4 4 4' },
  // Trash: a bin with a lid, beside a dossier title.
  trash: { d: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 10v7 M14 10v7' },
  // Show full message: two arrows pointing out, up and down.
  full: { d: 'M12 3v18 M8 7l4-4 4 4 M8 17l4 4 4-4' },
  // Fold: two arrows pointing in to a line.
  fold: { d: 'M12 2.5v7 M8.5 6.5l3.5 3.5 3.5-3.5 M5 12h14 M12 21.5v-7 M8.5 17.5l3.5-3.5 3.5 3.5' },
  // Unfold: the line opening, arrows pointing out.
  unfold: { d: 'M12 10V3 M8.5 6l3.5-3.5L15.5 6 M5 12h14 M12 14v7 M8.5 18l3.5 3.5 3.5-3.5' },
  // Star for me, the star beside a message's time; Unstar, the same star filled.
  star: { d: 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z' },
  starred: { d: 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z', fill: true },
  // Open its record: a box with an arrow out of it, as the Notebook sheet's Open as a full page.
  openpage: { d: 'M11.5 3.5h5v5M16.5 3.5l-6 6M8.5 4.5h-4v11h11v-4', vb: '0 0 20 20', sw: '1.7' },
  settings: { d: 'M9.5 5.8l.6-2.3h3.8l.6 2.3 1.6.9 2.3-.6 1.9 3.3-1.7 1.7v1.8l1.7 1.7-1.9 3.3-2.3-.6-1.6.9-.6 2.3h-3.8l-.6-2.3-1.6-.9-2.3.6-1.9-3.3 1.7-1.7v-1.8L3.7 9.4l1.9-3.3 2.3.6z M14.5 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0z' },
  // Fold its stack and Open its stack: the dossier's chevron, closed and open.
  chevron: { d: 'M9 6l6 6-6 6' },
  chevdown: { d: 'M6 9l6 6 6-6' },
  // Show all messages: three full lines; Show latest and unread replies: two of them short.
  all: { d: 'M4 6h16 M4 12h16 M4 18h16' },
  latest: { d: 'M4 6h7 M4 12h7 M4 18h16' },
  // Copy Link: two links of a chain.
  link: { d: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1' },
  // Mark unread: a dot; Mark read: a ring.
  unread: { d: 'M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0', fill: true },
  read: { d: 'M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0' },
  // Split back out: a branch turning out.
  split: { d: 'M6 4v6a4 4 0 0 0 4 4h8 M14 10l4 4-4 4 M6 20v-4' },
  // Move up and Move down: an arrow up to a line, an arrow down to one.
  up: { d: 'M5 4h14 M12 20V8 M7 13l5-5 5 5' },
  down: { d: 'M5 20h14 M12 4v12 M7 11l5 5 5-5' },
  // Join the stack above and below: two lines meeting, upward and downward.
  joinup: { d: 'M7 20v-5l5-5 5 5v5 M12 10V3 M9 6l3-3 3 3' },
  joindown: { d: 'M7 4v5l5 5 5-5V4 M12 14v7 M9 18l3 3 3-3' },
  // Let new replies move it: a pin, struck.
  pin: { d: 'M9 4h6 M10 4v5l-3 4h10l-3-4V4 M12 13v7' },
  unpin: { d: 'M9 4h6 M10 4v5l-3 4h10l-3-4V4 M12 13v7 M4 4l16 16' },
  // Undo: an arrow curving back.
  undo: { d: 'M9 14 4 9l5-5 M4 9h10.5a5.5 5.5 0 0 1 0 11H11' },
  // Move or join…: four arrows.
  move: { d: 'M12 3v18 M3 12h18 M9 6l3-3 3 3 M9 18l3 3 3-3 M6 9l-3 3 3 3 M18 9l3 3-3 3' },
  // Start a topic from this: a speech bubble with a plus.
  topic: { d: 'M4 5h16v11H9l-5 4z M12 8v5 M9.5 10.5h5' },
  conversation: { d: 'M4 5h16v11H9l-5 4z' },
  'topics-done': { d: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z M8 12l2.5 2.5L16 9' },
  key: { d: 'M14.5 10a5 5 0 1 0-4.5 4.5L16 20h4v-4h-2v-2h-2z M7.5 9h.01' },
  // Add to pipeline: a list with a plus.
  pipeline: { d: 'M4 6h10 M4 11h10 M4 16h6 M17 13v7 M13.5 16.5h7' },
  // Wide layout and Stacked layout: two panes.
  layout: { d: 'M3.5 5h17v14h-17z M12 5v14' },
  'left-rail': { d: 'M3.5 5h17v14h-17z M9.5 5v14' },
  'right-rail': { d: 'M3.5 5h17v14h-17z M14.5 5v14' },
  // Move to a section, and Set aside to Later…: an arrow into a box.
  moveto: { d: 'M3 12h11 M10 8l4 4-4 4 M14 4h6v16h-6' },
  // Move a dossier to another topic.
  movetopic: { d: 'M3 19.5V4.5h6.5l2.5 2.5h9v12.5Z M7.5 13.25h8.5 M13 10.25l3 3-3 3' },
  // Drop…: a circle with a cross.
  drop: { d: 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0 M9 9l6 6 M15 9l-6 6' },
  // A dossier's cover (item 624, its approved design page): a payload proposed, a box; done, a tick; what waits on
  // the outcome's owner, a question in a circle.
  payload: { d: 'M4 8l8-4 8 4v8l-8 4-8-4z M4 8l8 4 8-4 M12 12v8' },
  kept: { d: 'M5 12.5l4.5 4.5L19 7.5' },
  'answer-saved': { vb: '0 0 16 16', sw: '2', d: 'M3.5 8.5l3 3 6-7' },
  waits: { d: 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0 M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5 M12 16.5v.01' },
};
// Glyphs another control of the page draws (index.html), by its id and the drawing to clone.
const BORROWED = { pencil: 'new-message', archive: 'reader-aside' };
const BORROWED_DRAWINGS = {
  pencil: [BORROWED.pencil, ':scope > [data-pencil-glyph]'],
  'folder-plus': [BORROWED.pencil, ':scope > [data-folder-plus-glyph]'],
  'new-dossier': [BORROWED.pencil, ':scope > [data-folder-plus-glyph]'],
  archive: [BORROWED.archive, 'svg'],
};
// Glyphs that are a character, as the Reader's Quote pill shows ❝. The character is drawn by the
// stylesheet from data-text (aim.css), so the item's words, its textContent, stay its words alone.
const TYPED = { quote: '❝' };

// The glyphs a menu's items show.
export const GLYPH_NAMES = Object.freeze([...Object.keys(DRAWN), ...Object.keys(BORROWED_DRAWINGS), ...Object.keys(TYPED)]);

// The glyph called name, as an element of doc, size pixels square. An unknown
// name, or a borrowed glyph whose control the page does not have, is refused.
export function glyph(name, doc = globalThis.document, size = 18) {
  const ns = 'http://www.w3.org/2000/svg';
  let node;
  if (Object.hasOwn(DRAWN, name)) {
    const { d, vb = '0 0 24 24', sw = '1.8', fill = false } = DRAWN[name];
    node = doc.createElementNS(ns, 'svg');
    node.setAttribute('viewBox', vb);
    const path = doc.createElementNS(ns, 'path');
    for (const [key, value] of Object.entries({ d, fill: fill ? 'currentColor' : 'none', stroke: 'currentColor', 'stroke-width': sw, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) path.setAttribute(key, value);
    node.append(path);
  } else if (Object.hasOwn(BORROWED_DRAWINGS, name)) {
    const [control, selector] = BORROWED_DRAWINGS[name];
    const source = doc.getElementById?.(control);
    // Older surfaces supply just the unmarked pencil.
    const drawing = source?.querySelector(selector) ?? (name === 'pencil' ? source?.querySelector('svg') : null);
    if (!drawing) throw Error(`The page has no #${control} drawing matching ${selector} for the ${name} glyph.`);
    node = drawing.cloneNode(true);
  } else if (Object.hasOwn(TYPED, name)) {
    node = doc.createElement('span');
    node.setAttribute('data-text', TYPED[name]);
  } else throw Error(`No glyph called ${name}.`);
  if (!Object.hasOwn(TYPED, name)) for (const [key, value] of Object.entries({ width: String(size), height: String(size), focusable: 'false' })) node.setAttribute(key, value);
  for (const [key, value] of Object.entries({ 'aria-hidden': 'true', class: 'glyph', 'data-glyph': name })) node.setAttribute(key, value);
  return node;
}

export function tagMark(doc, attributes) {
  const ns = 'http://www.w3.org/2000/svg';
  const icon = doc.createElementNS(ns, 'svg');
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24', width: '13', height: '13', focusable: 'false', ...attributes,
  })) icon.setAttribute(key, value);
  const outline = doc.createElementNS(ns, 'path');
  outline.setAttribute('d', 'M3 12V4h8l10 10-7 7z M7.5 6.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 0 0 0-3z');
  outline.setAttribute('fill', 'currentColor');
  outline.setAttribute('fill-rule', 'evenodd');
  icon.append(outline);
  return icon;
}

// Puts glyph name in button, unless it already shows it (the bars, item 473).
export function showGlyph(button, name, doc = button.ownerDocument) {
  if (button.firstElementChild?.dataset?.glyph === name && button.childNodes.length === 1) return;
  button.replaceChildren(glyph(name, doc));
}
