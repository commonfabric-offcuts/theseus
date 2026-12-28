import { reach, WAYS } from './arrow-reach.mjs';
import { mountMessageMenu, placeMessageOverlay } from './message-menu.mjs';
import { tagMark } from './glyphs.mjs';

const visibleWords = value => value.trim().replace(/\s+/gu, ' ').normalize('NFC');
const focus = control => control.focus({ preventScroll: true, focusVisible: true });
const choices = { Star: 'Use Star for this place.', Starred: 'Use Star for this place.',
  Archive: 'Use Move below More for this place.', Archived: 'Use Move below More for this place.',
  Trash: 'Use Move to Trash for this place.' };
const reserved = name => Object.entries(choices).find(([word]) => word.toLowerCase() === name.toLowerCase())?.[1];
const nameProblem = name => [...name].length > 40 ? 'A tag name is at most 40 characters.' : reserved(name);

export const railTagRowSelector = '[data-page-id], [data-rail-image], [data-rail-file], [data-outcome-link]';

export const railTileTagNames = tags => tags.map(tag => tag.name).join(', ');

export function paintRailTileTags(tile, tags) {
  if (!tags.length) return;
  const count = tags.length;
  tile.classList.add('rail-tagged-tile');
  tile.setAttribute('aria-label', `${tile.getAttribute('aria-label')}, tags: ${railTileTagNames(tags)}`);
  const doc = tile.ownerDocument;
  const mark = doc.createElement('span');
  mark.className = 'rail-tile-tags';
  mark.setAttribute('aria-hidden', 'true');
  mark.append(tagMark(doc));
  if (count > 1) mark.append(String(count));
  tile.append(mark);
}

export function railTileTagChoice(row, act) {
  const resource = row.railTagResource;
  if (!resource || resource.writable === false && !resource.tags.length) return [];
  return [{ label: 'Tags…', glyph: 'dossier', keys: resource.writable === false ? null : '⌥T', description: railTileTagNames(resource.tags),
    disabled: resource.writable === false, act }];
}

export function railTagShortcut(event) {
  return !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 && !event.repeat && event.altKey &&
    !event.metaKey && !event.ctrlKey && !event.shiftKey && (event.code === 'KeyT' || event.key === 't');
}

export function openDossierTagPicker({ anchor, trigger = anchor, focusTarget = anchor, resolveAnchor = () => anchor, resolveFocus = present => focusTarget !== anchor && focusTarget?.isConnected ? focusTarget : present, watchAnchor, focusFallback, dossierName, outcomeName, loadTags, readNames, writeTag, isCurrent, set = false, statusNote = null, undoSet }) {
  const doc = anchor.ownerDocument, win = doc.defaultView;
  const root = doc.createElement('section');
  root.className = 'message-menu-list dossier-tag-picker';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-labelledby', 'dossier-tag-title');
  root.setAttribute('aria-describedby', 'dossier-tag-privacy');
  const header = doc.createElement('header');
  header.className = 'dossier-tag-header';
  const title = doc.createElement('h2');
  title.id = 'dossier-tag-title';
  title.textContent = 'Tags';
  const privacy = doc.createElement('p');
  privacy.id = 'dossier-tag-privacy';
  const showName = name => { privacy.textContent = `${name} · your tags in ${outcomeName}, only you see them`; };
  showName(dossierName);
  header.append(title, privacy);
  if (set) {
    const hint = doc.createElement('p');
    hint.textContent = '✓ on all · – on some';
    header.append(hint);
  }
  const field = doc.createElement('input');
  field.type = 'text';
  field.placeholder = 'Find or add a tag';
  field.setAttribute('aria-label', field.placeholder);
  field.autocomplete = 'off';
  const chips = doc.createElement('div');
  chips.className = 'dossier-tag-chips';
  const add = doc.createElement('button');
  add.type = 'button';
  add.className = 'dossier-tag-add';
  add.hidden = true;
  const status = doc.createElement('div');
  status.className = 'dossier-tag-status';
  status.setAttribute('role', 'status');
  status.textContent = statusNote ?? '';
  const done = doc.createElement('button');
  done.type = 'button';
  done.className = 'dossier-tag-done';
  done.textContent = 'Done';
  done.setAttribute('aria-keyshortcuts', 'Meta+Enter');
  const shortcut = doc.createElement('kbd');
  shortcut.setAttribute('aria-hidden', 'true');
  shortcut.textContent = '⌘↵';
  done.append(shortcut);
  const footer = doc.createElement('footer');
  footer.className = 'dossier-tag-footer';
  footer.append(status, done);
  root.append(header, field, chips, add, footer);

  const rows = new Map();
  let at = anchor.getBoundingClientRect();
  let closed = false, ready = false, reading = 0, timer, initial = [], highlighted, typed, undo, busy = false;
  let lookup, initialLoad;
  const moved = next => ['top', 'left', 'width', 'height'].some(key => Math.abs(at[key] - next[key]) >= 1);
  const observer = watchAnchor && new win.MutationObserver(() => {
    if (!current()) return close(root.contains(doc.activeElement));
    if (moved(resolveAnchor().getBoundingClientRect())) placed();
  });

  function current() {
    return !closed && resolveAnchor()?.isConnected && isCurrent();
  }

  function close(restore = false) {
    if (closed) return;
    closed = true;
    win.clearTimeout(timer);
    doc.removeEventListener('pointerdown', outside, true);
    doc.removeEventListener('scroll', scrolled, true);
    doc.removeEventListener('focusin', unfocused);
    win.removeEventListener('resize', placed);
    observer?.disconnect();
    root.remove();
    trigger?.setAttribute('aria-expanded', 'false');
    const present = resolveAnchor();
    if (!restore || !isCurrent()) return;
    const resolved = present?.isConnected ? resolveFocus(present) : null;
    const target = resolved?.isConnected ? resolved : present?.isConnected ? present : focusFallback?.();
    if (target?.isConnected) focus(target);
  }

  function outside(event) {
    if (root.contains(event.target)) return;
    // Starting a swipe to read a long refusal must not discard the edit.
    if (event.pointerType === 'touch' && root.classList.contains('menu-sheet')) {
      const tray = event.target.closest?.('.toast-tray[data-scroll]');
      if (tray && tray.parentElement === root.parentElement && tray.querySelector('.page-toast')) return;
    }
    close();
  }

  function unfocused(event) {
    if (!root.contains(event.target)) close();
  }

  function scrolled(event) {
    if (root.contains(event.target)) return;
    const next = resolveAnchor()?.getBoundingClientRect();
    if (!current() || !next || Math.abs(at.top - next.top) >= 1 || Math.abs(at.left - next.left) >= 1) close(root.contains(doc.activeElement));
  }

  function placed() {
    if (!current()) return close(root.contains(doc.activeElement));
    root.classList.remove('menu-sheet');
    Object.assign(root.style, { top: '', left: '', position: '' });
    const present = resolveAnchor();
    at = present.getBoundingClientRect();
    placeMessageOverlay(root, at, { anchor: present, sheet: true, win });
  }

  function learn(tag) {
    let row = rows.get(tag.key);
    if (row && row.tag.tag_revision > tag.tag_revision) return row;
    if (!row) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'dossier-tag-chip';
      row = { tag, button };
      rows.set(tag.key, row);
      button.addEventListener('click', () => {
        // WebKit can leave focus on the body after a chip press on a phone.
        if (!root.contains(doc.activeElement)) focus(button);
        save(row.tag, !row.tag.applied);
      });
      chips.append(button);
    }
    row.tag = tag;
    row.button.textContent = tag.name;
    row.button.setAttribute('aria-label', tag.name);
    row.button.setAttribute('aria-pressed', set && tag.state === 'some' ? 'mixed' : String(tag.applied));
    return row;
  }

  function paint(matches, choice = null, light = false) {
    const visible = new Set(matches.map(tag => learn(tag).tag.key));
    highlighted = light ? matches[0]?.key : undefined;
    for (const [key, { button }] of rows) {
      button.hidden = !visible.has(key);
      button.classList.toggle('tag-match', key === highlighted);
    }
    typed = choice;
    add.hidden = choice === null;
    add.textContent = choice ? `Add “${choice.name}”` : '';
    placed();
  }

  function showInitial() {
    paint(initial.map(key => rows.get(key).tag));
  }

  function prepared(name) {
    return { name, tag_revision: 0, applied: false };
  }

  function namesFor(prefix, submitted = false) {
    if (lookup?.prefix === prefix && (!submitted || lookup.submitted)) return lookup.answer;
    const pending = { prefix, submitted, answer: readNames(prefix) };
    lookup = pending;
    pending.answer.catch(() => { if (lookup === pending) lookup = null; });
    return pending.answer;
  }

  function change(delay = 140) {
    if (!current() || !ready) return;
    win.clearTimeout(timer);
    const version = ++reading, prefix = visibleWords(field.value);
    lookup = null;
    typed = null;
    add.hidden = true;
    status.textContent = '';
    if (!prefix) return showInitial();
    paint([]);
    const problem = nameProblem(prefix);
    if (problem) {
      status.textContent = problem;
      return;
    }
    timer = win.setTimeout(async () => {
      try {
        const answer = await namesFor(prefix);
        if (!current() || version !== reading) return;
        const candidates = answer.items;
        if (answer.exact && !candidates.some(tag => tag.key === answer.exact.key)) candidates.unshift(answer.exact);
        paint(candidates, answer.exact ? null : prepared(prefix), true);
      } catch (error) {
        if (current() && version === reading) status.textContent = error.message;
      }
    }, delay);
  }

  async function finishTypedTag() {
    const name = visibleWords(field.value);
    if (!name) return close(true);
    if (!current() || busy) return;
    const problem = nameProblem(name);
    if (problem) {
      status.textContent = problem;
      focus(field);
      return;
    }
    if (!ready) {
      await initialLoad;
      if (!current() || !ready || busy || visibleWords(field.value) !== name) return;
    }
    win.clearTimeout(timer);
    const version = reading;
    const stillSubmitting = () => current() && !busy && version === reading && visibleWords(field.value) === name;
    try {
      const cached = lookup?.prefix === name ? lookup : null;
      let exact = cached ? (await cached.answer).exact
        : [...rows.values()].find(row => row.tag.name === name)?.tag;
      if (!stillSubmitting()) return;
      // A write checks the tag revision. Closing without writing needs a read from this submission.
      if ((!cached && !exact) || (exact?.applied && !cached?.submitted)) {
        exact = (await namesFor(name, true)).exact;
        if (!stillSubmitting()) return;
      }
      if (exact?.applied) return close(true);
      save(exact ?? prepared(name), true, { finishName: name });
    } catch (error) {
      if (!current() || version !== reading) return;
      status.textContent = error.message;
      focus(field);
    }
  }

  function save(tag, on, { restoring = false, finishName } = {}) {
    if (!current() || !ready || busy || !tag) return;
    busy = true;
    ++reading;
    win.clearTimeout(timer);
    root.setAttribute('aria-busy', 'true');
    status.textContent = '';
    const settle = () => {
      busy = false;
      root.removeAttribute('aria-busy');
      return current();
    };
    writeTag(tag, on, {
      pending: () => { if (current()) status.textContent = 'Waiting for Theseus to confirm the change.'; },
      committed: result => {
        if (!settle()) return;
        lookup = null;
        if (finishName && visibleWords(field.value) === finishName) return close(true);
        const row = learn(result);
        row.button.hidden = false;
        if (!initial.includes(result.key)) initial.push(result.key);
        if (restoring) undo = null;
        else if (!set && result.changed) {
          // Undo is an inverse of this receipt. Later reads may update the
          // chip, but they cannot authorize reversing a different write.
          undo = { tag: { name: result.name, tag_revision: result.tag_revision }, applied: !result.applied };
        }
        if (typed === tag) {
          field.value = '';
          ++reading;
          focus(field);
          showInitial();
        }
        status.textContent = `${result.applied ? 'Tagged' : 'Removed'} “${result.name}”.`;
      },
      refused: error => {
        if (!settle()) return;
        const problem = error.receipt?.error ?? error.details?.error ?? error;
        if (problem.code === 'REVISION_CONFLICT') {
          if (restoring) undo = null;
          // A new read is needed before retrying a fenced choice.
          if (field.value) change(0);
          else initialLoad = initialRead(tag.name);
        }
        status.textContent = problem.code === 'TAG_IS_A_PLACE'
          ? reserved(tag.name) ?? 'Use Star, Move below More or Move to Trash for those places.'
          : problem.message;
        if (finishName) focus(field);
      },
    });
  }

  add.addEventListener('click', () => save(typed, true));
  done.addEventListener('click', finishTypedTag);
  field.addEventListener('input', event => { if (!event.isComposing) change(); });
  field.addEventListener('compositionend', () => change());
  root.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
      return;
    }
    if (event.key === 'Enter' && event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault();
      finishTypedTag();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const stops = [field, ...chips.querySelectorAll('button:not([hidden])'), ...(add.hidden ? [] : [add]), done];
      const current = stops.indexOf(doc.activeElement), step = event.shiftKey ? -1 : 1;
      focus(stops[(current + step + stops.length) % stops.length]);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'z') {
      if (event.target === field && field.value) return;
      if (set) {
        if (undoSet?.()) {
          event.preventDefault();
          close(true);
        }
      } else if (undo) {
        event.preventDefault();
        save(undo.tag, undo.applied, { restoring: true });
      }
      return;
    }
    if (event.target === field) {
      if (event.key === 'Enter' || event.key === 'ArrowDown') {
        event.preventDefault();
        const first = rows.get(highlighted) ?? [...rows.values()].find(row => !row.button.hidden);
        if (event.key === 'ArrowDown') {
          if (first) focus(first.button);
          else if (typed) focus(add);
        } else if (typed) save(typed, true);
        else if (field.value && first) save(first.tag, !first.tag.applied);
      }
      return;
    }
    const way = WAYS[event.key];
    if (way && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      reach(event.target, way, { within: root });
      if (root.contains(doc.activeElement)) focus(doc.activeElement);
    }
  });

  async function initialRead(conflictedName = null) {
    const version = ++reading;
    ready = false;
    try {
      const [{ tags, name }, names, refreshed] = await Promise.all([
        loadTags(), readNames(''), conflictedName ? readNames(conflictedName) : null,
      ]);
      if (!current() || version !== reading) return;
      showName(name);
      const assigned = names.applied_tags ?? tags;
      const applied = set ? assigned : assigned.map(tag => ({ ...tag, applied: true }));
      const choices = refreshed?.exact ? [...applied, ...names.items, refreshed.exact] : [...applied, ...names.items];
      initial = [...new Set(choices.map(tag => learn(tag).tag.key))];
      ready = true;
      if (field.value) change(0);
      else showInitial();
    } catch (error) {
      if (current() && version === reading) status.textContent = error.message;
    }
  }

  mountMessageMenu(doc, anchor, root);
  trigger?.setAttribute('aria-expanded', 'true');
  placed();
  focus(field);
  doc.addEventListener('pointerdown', outside, true);
  doc.addEventListener('focusin', unfocused);
  doc.addEventListener('scroll', scrolled, true);
  win.addEventListener('resize', placed);
  observer?.observe(watchAnchor, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'open'] });
  initialLoad = initialRead();
  return { close, root };
}
