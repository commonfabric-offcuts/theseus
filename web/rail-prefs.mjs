import { showDossierUndo } from './dossier-undo-notice.mjs';
import { closeOnOutsideClick } from './dismiss.mjs';
import { healthTitles } from './health.mjs';
import { KEY_WORDS, MESSAGE_KEY_WORDS, DOSSIER_RAIL_KEY_WORDS } from './pane-keys.mjs';
import { showGuide, TITLE } from './interaction-guide.mjs';
import { personAccount, showAccountName } from './person-account.mjs';
import { newPersonLook } from './new-person-appearance.mjs';

const defaults = {
  density: newPersonLook['theseus-rail-spacing'], oneOutcome: '', dim: '0',
  look: newPersonLook['theseus-look'], bench: '', agentColors: newPersonLook['theseus-agent-colors'],
  agentPills: '', agentCards: '', highlight: '2', type: newPersonLook['theseus-type'],
  paragraphs: 'on', pointerLight: '', lightColour: '', foldOnSwipe: '',
};

const selected = 'button[aria-pressed="true"]';

// Use each control's existing action, including the redraw for Paragraphs
// and the synced view selector for Dim. Never rewrite the saved Dim sets.
export function resetPrefs(panel) {
  const changes = [];
  for (const group of panel.querySelectorAll('.pref-row [role="group"]')) {
    const name = group.dataset.switch ?? group.parentElement.dataset.pref;
    // Account choices are searchable preference rows but do not reset with this device.
    if (!Object.hasOwn(defaults, name)) continue;
    const before = group.querySelector(selected);
    const next = [...group.querySelectorAll('button')].find(button =>
      (button.dataset.value ?? button.dataset.dimSet) === defaults[name]);
    if (before && next && before !== next) {
      changes.push({ before, next, swatch: name === 'bench' ? before.dataset.value : undefined });
    }
  }
  if (!changes.length) return null;
  for (const { next } of changes) next.click();
  return () => {
    // Restore the look before its swatch. A third swatch in Bookends and
    // Paper uses the same button, with a different colour in each.
    for (const { before, next, swatch } of changes) {
      if (!panel.contains(before) || next.getAttribute('aria-pressed') !== 'true') continue;
      // In Black the hidden third button cannot infer its old colour from
      // the look. Its normal click will save and repaint the original tint.
      if (swatch && before.parentElement.hidden) before.dataset.value = swatch;
      before.click();
    }
  };
}

const sectionKey = 'theseus-settings-section';

export function settingsShortcut(event, mac) {
  return event.key === ',' && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
    && !event.altKey && !event.shiftKey && !event.isComposing && !event.defaultPrevented
    && !event.target.isContentEditable && !event.target.closest?.('input,textarea,select,[role=textbox],[role=dialog]');
}

export function notificationState(permission) {
  switch (permission) {
    case 'default': return ['Off', 'Turn on notifications to hear when a message is sent to you.'];
    case 'granted': return ['On', 'To turn notifications off, change this site’s notification permission in your browser’s site settings.'];
    case 'denied': return ['Blocked', 'To turn notifications on, allow notifications for this site in your browser’s site settings.'];
    default: return ['Off', 'Notifications are unavailable in this browser.'];
  }
}

// Only title text goes into the index for these pages. Never fetch a directory,
// inspect passkey details or read Health on a keystroke. Resolve a hit again
// after the view loads because a refresh replaces the actual row elements.
export function settingsPageRows(name, group) {
  if (name === 'You') {
    const who = group.querySelector('.account-name').textContent;
    return [{ title: who, help: group.querySelector('#person-sign-out') ? 'Account and sign out' : 'Account',
      find: () => group.querySelector('.account-row') }];
  }
  if (name === 'Help') return [{ title: TITLE, help: 'Help', find: () => group }];
  if (name === 'Group chats') return [{ title: name, find: () => group }];
  if (name === 'Keyboard shortcuts') return [{ title: name, find: () => group }];
  if (name === 'Health') {
    const rendered = [...group.querySelectorAll('.health-line')];
    const rows = rendered.length ? rendered.map(row => [row.dataset.key, row.dataset.rowTitle]) : Object.entries(healthTitles);
    return Array.from(rows, ([key, title]) => ({ title, find: () =>
      Array.from(group.querySelectorAll('.health-line')).find(row => row.dataset.key === key) }));
  }
  if (name === 'People') {
    if (group.querySelector('#settings-directory')?.hidden) return [];
    const rows = [
      { title: 'Add a person', find: () => group.querySelector('#settings-add-person') },
      { title: 'Passkeys', find: () => group.querySelector('.people-passkeys') },
    ];
    for (const card of group.querySelectorAll('.people-card')) {
      const id = card.dataset.person;
      rows.push({ title: card.querySelector('.team-card-name').textContent,
        find: () => Array.from(group.querySelectorAll('.people-card')).find(row => row.dataset.person === id) });
    }
    return rows;
  }
  return [];
}

function searchResults(doc, groups, query, jump) {
  const results = doc.createDocumentFragment();
  for (const group of groups) {
    const list = doc.createElement('div');
    list.className = 'prefs-group';
    const name = group.getAttribute('aria-label');
    const match = (title, find, help = '', terms = '') => {
      if (![title, help, terms].some(text => text.toLowerCase().includes(query.toLowerCase()))) return;
      const hit = doc.createElement('button');
      hit.type = 'button';
      const label = doc.createElement('strong');
      label.textContent = title;
      hit.append(label);
      if (help) {
        const description = doc.createElement('span');
        description.textContent = help;
        hit.append(description);
      }
      hit.onclick = () => jump(name, find);
      list.append(hit);
    };
    for (const row of group.querySelectorAll('.pref-row')) {
      const control = row.querySelector('[role=group]:not([hidden]), .notification-choice');
      if (!control) continue;
      match(row.querySelector('strong').textContent, () => row, row.querySelector('[id]').textContent, control.dataset.searchTerms);
    }
    for (const { title, find, help } of settingsPageRows(name, group)) match(title, find, help);
    if (list.childElementCount) {
      const heading = doc.createElement('h3');
      heading.textContent = name;
      results.append(heading, list);
    }
  }
  if (!results.childElementCount) results.append('No settings match');
  return results;
}

export function showShortcuts(doc, group) {
  // The retained rail can paint its assignments before the new dialog mounts.
  const legend = group.querySelector('.rail-hotkey-guide');
  const lists = [[null, KEY_WORDS], ['In the messages', MESSAGE_KEY_WORDS], ['In Dossiers', DOSSIER_RAIL_KEY_WORDS]];
  for (const [title, rows] of lists) {
    if (title) {
      const heading = doc.createElement('h3');
      heading.textContent = title;
      group.insertBefore(heading, legend);
    }
    const list = doc.createElement('dl');
    for (const [keys, words] of rows) {
      const term = doc.createElement('dt'), description = doc.createElement('dd');
      term.textContent = keys;
      description.textContent = words;
      list.append(term, description);
    }
    group.insertBefore(list, legend);
  }
}

export function railPrefs(doc) {
  const win = doc.defaultView, panel = doc.getElementById('settings-dialog');
  const start = doc.getElementById('settings-open');
  const mac = /Mac|iPhone|iPad/.test(win.navigator.platform);
  const shortcut = mac ? '⌘,' : 'Ctrl+,';
  start.dataset.tip = 'Settings ' + shortcut;
  showShortcuts(doc, doc.getElementById('keyboard-shortcuts'));
  start.setAttribute('aria-keyshortcuts', mac ? 'Meta+,' : 'Control+,');
  const search = panel.querySelector('input');
  const heading = panel.querySelector('.settings-pane > .settings-heading h2');
  const groups = [...panel.querySelectorAll('section.prefs-group, .settings-page')];
  const health = panel.querySelector('#health-link');
  health.dataset.section = 'Health';
  const sections = [...panel.querySelectorAll('[data-section]')];
  const results = panel.querySelector('.settings-results');
  const scroll = panel.querySelector('.settings-scroll');
  const phone = win.matchMedia('(max-width: 760px)');
  const available = name => sections.some(button => !button.hidden && button.dataset.section === name);
  let section = 'Appearance', opener, flash, timer, pages, active, landing, account;
  let generation = 0;
  try {
    const last = win.sessionStorage.getItem(sectionKey);
    if (available(last)) section = last;
  } catch { /* Page only. */ }

  // Direct visits from the monogram and ? leave the shortcut destination alone.
  let remembered = section;

  // Keep the Health anchor usable during startup. Once its own sidebar
  // row is mounted, keep the live status alongside the visible name.
  const detail = doc.createElement('span');
  detail.className = 'health-detail sr-only';
  detail.textContent = health.textContent.slice('Health'.length);
  const name = doc.createElement('span');
  name.className = 'health-name';
  name.textContent = 'Health';
  health.replaceChildren(name, detail);

  const notify = panel.querySelector('#notify');
  notify.setAttribute('aria-label', notify.textContent);
  notify.textContent = 'Turn on';
  let permission = () => undefined;
  function showPermission() {
    const value = permission();
    const [label, help] = notificationState(value);
    notify.hidden = value !== 'default';
    const status = notify.previousElementSibling, description = panel.querySelector('#pref-notifications');
    if (status.textContent !== label) status.textContent = label;
    if (description.textContent !== help) {
      description.textContent = help;
      if (search.value.trim()) render();
    }
  }

  function visiblePage() {
    if (!panel.open || search.value.trim() || (phone.matches && !panel.hasAttribute('data-drilled'))) return;
    return ['Health', 'People', 'Group chats', 'You', 'Help'].includes(section) ? section : undefined;
  }

  function refreshSearch() {
    if (panel.open && search.value.trim()) render();
  }

  function render(person) {
    const query = search.value.trim();
    heading.textContent = query ? 'Search: ' + query : section === 'Help' ? TITLE
      : section === 'You' ? panel.querySelector('.account-name').textContent : section;
    panel.toggleAttribute('data-searching', Boolean(query));
    for (const button of sections) {
      if (!query && button.dataset.section === section) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
    for (const group of groups) group.hidden = Boolean(query) || group.getAttribute('aria-label') !== section;
    results.hidden = !query;
    results.replaceChildren();
    if (query) results.append(searchResults(doc, groups.filter(group => available(group.getAttribute('aria-label'))), query, choose));
    scroll.scrollTop = 0;
    const next = visiblePage();
    if (active !== next) {
      active = next;
      if (next === 'Help') return showGuide(panel.querySelector('.interaction-guide dl'));
      if (next === 'You') { account?.open?.(); return; }
      // The shortcut can restore Health before bootstrap connects its view.
      // Leave a pending page inactive so connect's render still loads it.
      if (!pages) active = undefined;
      else if (next) return pages.show(next, person);
    }
  }

  async function choose(name, find, person, remember = true) {
    if (!available(name)) return;
    const selected = ++generation;
    section = name;
    if (remember) {
      remembered = name;
      try { win.sessionStorage.setItem(sectionKey, name); } catch { /* Page only. */ }
    }
    search.value = '';
    panel.toggleAttribute('data-drilled', phone.matches);
    const ready = render(person);
    landing?.(name, person);
    heading.focus({ preventScroll: true });
    flash?.classList.remove('settings-match');
    win.clearTimeout(timer);
    await ready;
    if (!find || selected !== generation || !panel.open || search.value.trim()) return;
    const row = find();
    if (row && row.getClientRects().length) {
      flash = row;
      row.scrollIntoView({ block: 'nearest' });
      const focus = row.querySelector('summary, .people-section-title, .team-card-name') ?? row;
      if (heading === doc.activeElement && !row.classList.contains('pref-row')) {
        if (focus.tabIndex < 0) focus.tabIndex = -1;
        focus.focus({ preventScroll: true });
      }
      row.classList.add('settings-match');
      timer = win.setTimeout(() => row.classList.remove('settings-match'), 1350);
    }
  }

  const selectSection = event => {
    const button = event.currentTarget;
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (!panel.open) return open(start, null, button.dataset.section);
    return choose(button.dataset.section);
  };
  for (const button of sections) {
    if (button.dataset.section !== 'Help') button.onclick = selectSection;
  }
  // Clear the private view synchronously. A queued close event can arrive
  // after the reader has already opened Settings again.
  const requestClose = () => {
    pages?.close();
    panel.close();
  };
  closeOnOutsideClick(panel, requestClose, win);
  for (const close of panel.querySelectorAll('.settings-close')) close.onclick = requestClose;
  panel.querySelector('.settings-back').onclick = () => {
    panel.removeAttribute('data-drilled');
    active = undefined;
    ++generation;
    landing?.();
    panel.querySelector('nav [aria-current=true]').focus();
  };
  search.oninput = () => { ++generation; render(); };
  const open = (from, event, target, person) => {
    if (panel.open || doc.querySelector('dialog:modal, [aria-modal=true]:not([hidden])')) return;
    event?.preventDefault();
    active = undefined;
    opener = from;
    search.value = '';
    panel.removeAttribute('data-drilled');
    showPermission();
    panel.showModal();
    if (target) return choose(target, null, person, target !== 'You' && target !== 'Help');
    section = remembered;
    render();
    // Don't raise a phone keyboard before the person taps Search.
    (phone.matches ? panel.querySelector('.settings-close') : search).focus();
  };
  start.onclick = () => open(start, null, phone.matches ? null : 'You');
  panel.querySelector('.guide-shortcuts').onclick = () => choose('Keyboard shortcuts');
  panel.onclose = () => {
    flash?.classList.remove('settings-match');
    if (panel.open) return;
    ++generation;
    active = undefined;
    pages?.close();
    landing?.();
    landing = null;
    results.replaceChildren();
    opener?.focus({ preventScroll: true });
  };
  doc.addEventListener('keydown', event => {
    if (settingsShortcut(event, mac)) open(doc.activeElement, event);
  });
  // A disabled submit button can lose focus, leaving the browser to send
  // cancel directly to the modal instead of a keydown inside it.
  const escapeHandled = () => pages?.keepOpen(visiblePage() === 'People');
  panel.addEventListener('cancel', event => {
    event.preventDefault();
    if (!escapeHandled()) requestClose();
  });
  panel.addEventListener('keydown', event => {
    if (event.defaultPrevented) return;
    event.stopPropagation();
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      if (search.value.trim()) {
        search.value = '';
        render();
        search.focus();
      } else if (!escapeHandled()) requestClose();
    } else if (event.key === 'Tab') {
      // WebKit may skip buttons during native Tab navigation. Use DOM
      // order, including the section heading only as a starting point.
      const stops = [...panel.querySelectorAll('input:enabled,button:enabled,a[href],summary,[tabindex]')]
        .filter(el => (el.tabIndex >= 0 || el === doc.activeElement) && el.getClientRects().length);
      const index = stops.indexOf(doc.activeElement);
      const next = event.shiftKey ? stops[index - 1] ?? stops.at(-1) : stops[index + 1] ?? stops[0];
      event.preventDefault();
      next.focus();
    }
  });
  phone.addEventListener('change', () => {
    panel.removeAttribute('data-drilled');
    if (panel.open) {
      render();
      (phone.matches ? panel.querySelector('.settings-close') : search).focus();
    }
  });
  const refresh = () => { if (panel.open) showPermission(); };
  win.addEventListener('focus', refresh);
  doc.addEventListener('visibilitychange', refresh);

  let dismiss;
  const reset = panel.querySelector('.prefs-footer button');
  reset.onclick = () => {
    const undo = resetPrefs(panel);
    if (search.value.trim()) render();
    if (!undo && dismiss) return;
    dismiss?.();
    dismiss = showDossierUndo(doc, undo ? 'Preferences reset' : 'Already at defaults', undo && (() => {
      undo();
      if (search.value.trim()) render();
      if (panel.open) reset.focus({ preventScroll: true });
    }), undefined, 'Undo', { removed: () => { dismiss = undefined; } });
  };

  return {
    showing: name => visiblePage() === name,
    openHelp(event) {
      if (event) return selectSection(event);
      const at = doc.activeElement;
      return open(!at || at === doc.body || at === doc.documentElement ? start : at, null, 'Help');
    },
    account(bootstrap, viewer, signOut, actions) {
      account?.clear();
      account = personAccount(start, panel, bootstrap, viewer, shortcut, signOut, actions);
      if (visiblePage() === 'You' || (panel.open && search.value.trim())) {
        active = undefined;
        render();
      }
    },
    renameViewer(name) {
      if (panel.querySelector('.account-name').textContent === name) return;
      showAccountName(start, panel, name, shortcut);
      if (visiblePage() === 'You') heading.textContent = name;
      refreshSearch();
    },
    refreshSearch,
    signedOut() {
      const link = panel.querySelector('#settings-people');
      link.hidden = true;
      link.removeAttribute('href');
      panel.querySelector('.health-ways a[href="?people"]')?.remove();
      account?.clear();
      panel.querySelector('#settings-chats')?.replaceChildren();
      account = undefined;
      if (section === 'People') section = 'Appearance';
      if (remembered === 'People') remembered = 'Appearance';
      if (panel.open) panel.close();
      results.replaceChildren();
    },
    openPage(name, person, rename) {
      landing = rename;
      return open(start, null, available(name) ? name : 'Health', person);
    },
    connect({ people, permission: read, request, views }) {
      pages = views;
      const link = panel.querySelector('#settings-people');
      if (people) {
        link.href = people;
        link.hidden = false;
        try { if (win.sessionStorage.getItem(sectionKey) === 'People') remembered = section = 'People'; } catch { /* Page only. */ }
      }
      permission = read;
      notify.onclick = async () => {
        if (permission() === 'default') await request();
        showPermission();
      };
      showPermission();
      if (panel.open) render();
    },
  };
}
