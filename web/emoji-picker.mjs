import { dismissPopoverOnPress } from './dismiss.mjs';
import { glyph } from './glyphs.mjs';

const defaults = [
  ['❤️', 'red heart'], ['😂', 'face with tears of joy'], ['🎉', 'party popper'], ['🙌', 'raising hands'],
  ['👀', 'eyes'], ['🚀', 'rocket'], ['🔥', 'fire'], ['✅', 'check mark button'],
];
const categoryNames = ['Frequent', 'Smileys & Emotion', 'People & Body', 'Animals & Nature', 'Food & Drink',
  'Travel & Places', 'Activities', 'Objects', 'Symbols', 'Flags'];
const categoryIcons = ['🕘', '😀', '👋', '🐻', '🍎', '🚗', '⚽', '💡', '💟', '🏁'];
const openPickers = new WeakMap();
const columns = 8;
const words = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const emojiKey = emoji => emoji.replaceAll('\ufe0f', '');
const node = (doc, tag, className, text = '') => Object.assign(doc.createElement(tag), { className, textContent: text });

export function emojiMatches(entries, query) {
  const text = query.trim();
  if (!text) return [];
  const terms = words(text);
  return entries.filter(([emoji, name, keywords]) => {
    if (!terms.length) return emojiKey(emoji) === emojiKey(text);
    const tokens = words(name + ' ' + keywords);
    return terms.every(term => tokens.some(token => token.startsWith(term)));
  });
}

export function openEmojiPicker(anchor, { suggest, state, choose }) {
  const doc = anchor.ownerDocument, win = doc.defaultView;
  const previous = openPickers.get(doc);
  previous?.close(previous.anchor === anchor);
  if (previous?.anchor === anchor) return;

  const touch = win.matchMedia('(pointer: coarse)').matches;
  const sheet = win.matchMedia('(pointer: coarse), (max-width: 600px)').matches;
  const root = node(doc, 'div', 'emoji-picker');
  const backdrop = sheet ? node(doc, 'div', 'emoji-picker-backdrop') : null;
  root.classList.toggle('emoji-picker-sheet', sheet);
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', 'Add emoji reaction');
  const toolbar = node(doc, 'div', 'emoji-picker-tabs');
  toolbar.setAttribute('role', 'group');
  toolbar.setAttribute('aria-label', 'Emoji categories');
  const search = node(doc, 'input', 'emoji-picker-search');
  search.type = 'search';
  search.hidden = true;
  search.autocomplete = 'off';
  search.placeholder = 'Search emoji';
  search.setAttribute('aria-label', 'Search emoji');
  const scroll = node(doc, 'div', 'emoji-picker-scroll');
  const browse = node(doc, 'div', 'emoji-picker-browse');
  const resultsHeading = node(doc, 'h2', 'emoji-picker-heading');
  resultsHeading.hidden = true;
  const results = node(doc, 'div', 'emoji-choices');
  results.hidden = true;
  const empty = node(doc, 'div', 'emoji-picker-empty');
  empty.setAttribute('role', 'status');
  empty.hidden = true;
  const footer = node(doc, 'footer', 'emoji-picker-name');
  scroll.append(browse, resultsHeading, results, empty);
  root.append(toolbar, search, scroll, footer);

  const openingBox = anchor.getBoundingClientRect();
  const viewport = win.visualViewport;
  const place = () => {
    if (sheet) {
      root.style.setProperty('--emoji-viewport', (viewport?.height ?? win.innerHeight) + 'px');
      root.style.bottom = Math.max(0, win.innerHeight - (viewport?.height ?? win.innerHeight) - (viewport?.offsetTop ?? 0)) + 'px';
      return;
    }
    const box = anchor.getBoundingClientRect();
    const below = box.bottom + 4;
    root.style.top = Math.max(8, below + root.offsetHeight + 8 <= win.innerHeight ? below : box.top - root.offsetHeight - 4) + 'px';
    root.style.left = Math.max(8, Math.min(box.left, win.innerWidth - root.offsetWidth - 8)) + 'px';
  };
  const scrolled = event => {
    if (root.contains(event.target)) return;
    const box = anchor.getBoundingClientRect();
    if (!anchor.isConnected || !sheet && (Math.abs(openingBox.top - box.top) > 1 || Math.abs(openingBox.left - box.left) > 1)) {
      picker.close(root.contains(doc.activeElement));
    }
  };

  let priorFocus, priorScroll = 0, interacted = false, focused = null;
  let catalog = null, loadFailed = false;
  const groups = [];
  const labels = new WeakMap();
  const showName = choice => { footer.textContent = labels.get(choice) ?? ''; };
  const setFocus = choice => {
    if (!choice) return;
    focused?.setAttribute('tabindex', '-1');
    focused = choice;
    choice.tabIndex = 0;
    choice.focus({ preventScroll: true });
    choice.scrollIntoView({ block: 'nearest' });
    showName(choice);
  };
  const refresh = () => {
    const { selected, saving } = state();
    const blocked = saving.size > 0;
    root.setAttribute('aria-busy', String(blocked));
    for (const choice of root.querySelectorAll('.emoji-choice')) {
      const key = emojiKey(choice.dataset.emoji);
      const picked = selected.has(key);
      choice.setAttribute('aria-pressed', String(picked));
      choice.setAttribute('aria-label', `${picked ? 'Remove' : 'Add'} ${choice.dataset.emoji} (${labels.get(choice)})`);
      choice.setAttribute('aria-disabled', String(blocked));
      choice.toggleAttribute('data-emoji-saving', saving.has(key));
    }
  };
  const choice = ([emoji, name]) => {
    const item = node(doc, 'button', 'emoji-choice', emoji);
    item.type = 'button';
    item.tabIndex = -1;
    item.dataset.emoji = emoji;
    labels.set(item, name);
    item.onclick = () => {
      const { selected, saving } = state();
      if (saving.size) { refresh(); return; }
      picker.close(!touch);
      choose(emoji, !selected.has(emojiKey(emoji)));
    };
    return item;
  };
  const group = title => {
    const section = node(doc, 'section', 'emoji-picker-group');
    const heading = node(doc, 'h2', 'emoji-picker-heading', title);
    const grid = node(doc, 'div', 'emoji-choices');
    section.append(heading, grid);
    return { section, grid };
  };
  const tabs = categoryNames.map((title, index) => {
    const tab = node(doc, 'button', 'emoji-category');
    const icon = node(doc, 'span', 'emoji-category-icon', categoryIcons[index]);
    icon.setAttribute('aria-hidden', 'true');
    tab.append(icon);
    tab.type = 'button';
    tab.title = title;
    tab.setAttribute('aria-label', title);
    tab.setAttribute('aria-pressed', String(index === 0));
    tab.disabled = index > 0;
    tab.onclick = () => {
      if (!search.hidden) clearSearch(false);
      tabs.forEach((other, i) => other.setAttribute('aria-pressed', String(i === index)));
      const { section, grid } = groups[index];
      scroll.scrollTop += section.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
      focused?.setAttribute('tabindex', '-1');
      focused = grid.firstElementChild;
      if (focused) focused.tabIndex = 0;
    };
    return tab;
  });
  const searchButton = node(doc, 'button', 'emoji-search-toggle');
  searchButton.append(glyph('search', doc, 16));
  searchButton.type = 'button';
  searchButton.setAttribute('aria-label', 'Search emoji');
  searchButton.setAttribute('aria-expanded', 'false');
  searchButton.onclick = () => search.hidden ? startSearch('') : search.focus();
  const frequent = group('Frequent');
  groups.push(frequent);
  browse.append(frequent.section);
  frequent.grid.replaceChildren(...defaults.map(choice));
  refresh();
  toolbar.append(...tabs, searchButton);

  function paintResults() {
    const querying = Boolean(search.value.trim());
    browse.hidden = querying;
    results.hidden = !querying;
    const matches = querying ? emojiMatches(catalog ?? [], search.value) : [];
    resultsHeading.hidden = !querying || !catalog;
    resultsHeading.textContent = `Results · ${matches.length}`;
    results.replaceChildren(...matches.map(choice));
    empty.hidden = !querying || matches.length > 0;
    empty.textContent = loadFailed ? 'Could not load emoji. Close the picker and try again.'
      : !catalog ? 'Loading emoji…' : 'No matching emoji';
    if (results.firstElementChild) results.firstElementChild.tabIndex = 0;
    scroll.scrollTop = 0;
    footer.textContent = '';
    refresh();
    place();
  }
  function startSearch(seed) {
    if (search.hidden) {
      priorFocus = focused;
      priorScroll = scroll.scrollTop;
      search.hidden = false;
      searchButton.setAttribute('aria-expanded', 'true');
      search.value = seed;
    } else {
      search.value += seed;
    }
    search.focus();
    paintResults();
  }
  function clearSearch(restore = true) {
    search.value = '';
    search.hidden = resultsHeading.hidden = results.hidden = empty.hidden = true;
    browse.hidden = false;
    searchButton.setAttribute('aria-expanded', 'false');
    scroll.scrollTop = priorScroll;
    if (restore && !touch) setFocus(priorFocus?.isConnected ? priorFocus : frequent.grid.firstElementChild);
    else if (restore) searchButton.focus({ preventScroll: true });
    place();
  }
  search.oninput = paintResults;
  root.onpointerdown = () => { interacted = true; };
  root.addEventListener('focusin', event => {
    if (!labels.has(event.target)) return;
    focused?.setAttribute('tabindex', '-1');
    focused = event.target;
    focused.tabIndex = 0;
    showName(focused);
  });
  root.addEventListener('pointerover', event => {
    if (labels.has(event.target)) showName(event.target);
  });
  root.onkeydown = event => {
    if (event.isComposing) return;
    interacted = true;
    const at = event.target;
    if (at === search) {
      if (event.key === 'ArrowDown' || event.key === 'Enter') {
        event.preventDefault();
        if (event.key === 'Enter') results.firstElementChild?.click();
        else setFocus((browse.hidden ? results : frequent.grid).firstElementChild);
      }
      return;
    }
    if (!event.ctrlKey && !event.altKey && !event.metaKey && /^\p{L}$/u.test(event.key)) {
      event.preventDefault();
      startSearch(event.key);
      return;
    }
    if (!labels.has(at)) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key];
    if (step === undefined) return;
    const visible = [...(browse.hidden ? results : browse).querySelectorAll('.emoji-choice')];
    event.preventDefault();
    setFocus(visible[Math.max(0, Math.min(visible.length - 1, visible.indexOf(at) + step))]);
  };

  const dismissal = dismissPopoverOnPress(doc, root, target => target === backdrop || root.contains(target) || anchor.contains(target),
    restore => picker.close(restore), event => {
      if (search.hidden) return true;
      event.preventDefault();
      event.stopImmediatePropagation();
      clearSearch();
      return false;
    });
  const picker = { anchor, refresh, close(restore) {
    if (openPickers.get(doc) !== picker) return;
    openPickers.delete(doc);
    dismissal();
    doc.removeEventListener('scroll', scrolled, true);
    win.removeEventListener('resize', place);
    viewport?.removeEventListener('resize', place);
    viewport?.removeEventListener('scroll', place);
    backdrop?.remove();
    root.remove();
    anchor.setAttribute('aria-expanded', 'false');
    if (restore && anchor.isConnected) anchor.focus({ preventScroll: true });
  } };
  openPickers.set(doc, picker);
  anchor.setAttribute('aria-expanded', 'true');
  const host = anchor.closest('dialog[open]') ?? doc.body;
  if (backdrop) {
    // Leave the hit target in place through the click on a touch screen.
    // Removing the sheet on pointerdown can send WebKit's click to the page.
    backdrop.onclick = event => {
      event.stopPropagation();
      picker.close(false);
    };
    host.append(backdrop);
  }
  host.append(root);
  doc.addEventListener('scroll', scrolled, true);
  win.addEventListener('resize', place);
  viewport?.addEventListener('resize', place);
  viewport?.addEventListener('scroll', place);
  place();
  frequent.grid.firstElementChild.tabIndex = 0;
  if (!touch) setFocus(frequent.grid.firstElementChild);

  const data = import('./data/emoji-picker-data.mjs').then(({ categories }) => {
    if (!root.isConnected) return [];
    catalog = categories.flatMap(([, entries]) => entries);
    for (const [title, entries] of categories) {
      const section = group(title);
      section.grid.replaceChildren(...entries.map(choice));
      browse.append(section.section);
      groups.push(section);
    }
    tabs.forEach(tab => { tab.disabled = false; });
    if (!search.hidden) paintResults();
    else refresh();
    place();
    return catalog;
  }).catch(() => {
    loadFailed = true;
    if (!search.hidden && root.isConnected) paintResults();
    return [];
  });
  Promise.all([data, Promise.resolve().then(suggest).catch(() => [])]).then(([entries, popular]) => {
    if (!root.isConnected || interacted || !entries.length) return;
    const byEmoji = new Map(entries.map(entry => [emojiKey(entry[0]), entry]));
    const choices = new Map();
    for (const emoji of [...popular, ...defaults.map(([symbol]) => symbol)]) {
      const key = emojiKey(emoji);
      if (byEmoji.has(key)) choices.set(key, byEmoji.get(key));
    }
    const restore = frequent.grid.contains(doc.activeElement);
    frequent.grid.replaceChildren(...[...choices.values()].slice(0, columns).map(choice));
    frequent.grid.firstElementChild.tabIndex = 0;
    refresh();
    if (restore) setFocus(frequent.grid.firstElementChild);
  });
}

export function refreshEmojiPicker(anchor) {
  const picker = anchor && openPickers.get(anchor.ownerDocument);
  if (picker && picker.anchor === anchor) picker.refresh();
}
