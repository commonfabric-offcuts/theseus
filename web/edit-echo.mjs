// Each row owns one on-demand read. Its revision, topic and connection to the
// open dossier must still match when the source arrives.
import { timeNode } from './times.mjs';

const parts = new WeakMap();
const dossierHistory = new WeakMap();
const histories = new WeakMap();
const unavailable = 'Changes for this revision are unavailable.';

function element(doc, tag, name, text) {
  const node = doc.createElement(tag);
  if (name) node.className = name;
  if (text) node.textContent = text;
  return node;
}

export function makeEditEcho(doc, id, jump) {
  const row = element(doc, 'div', 'edit-echo'), controls = element(doc, 'div', 'edit-echo-controls');
  const toggle = element(doc, 'button', 'reply-echo edit-echo-toggle', 'Changes');
  toggle.type = 'button';
  toggle.setAttribute('aria-controls', id);
  const panel = element(doc, 'div', 'edit-echo-diff');
  panel.id = id; panel.setAttribute('role', 'status'); panel.hidden = true;
  controls.append(jump, toggle);
  row.append(controls, panel);
  parts.set(row, { toggle, panel, key: null, request: 0 });
  return row;
}

function historyControl(doc, id) {
  const control = element(doc, 'span', 'message-edit-history-button', 'Changes');
  control.tabIndex = 0;
  control.setAttribute('role', 'button');
  control.setAttribute('aria-controls', id);
  control.setAttribute('aria-expanded', 'false');
  return control;
}

export function makeDossierEditEcho(doc, id) {
  const panel = element(doc, 'div', 'edit-echo-diff dossier-edit-echo');
  panel.id = id;
  panel.hidden = true;
  panel.setAttribute('role', 'status');
  const toggle = historyControl(doc, id);
  toggle.onkeydown = event => {
    if (event.isComposing || event.repeat || event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    toggle.click();
  };
  parts.set(panel, { toggle, panel, key: null, request: 0 });
  return panel;
}

export function placeDossierEditEcho(author, section, panel, item, read, changed) {
  const old = dossierHistory.get(author);
  clearCardEditHistory(author);
  if (!panel) {
    old?.toggle?.remove();
    dossierHistory.set(author, { section });
    return;
  }
  const state = parts.get(panel);
  if (old !== state) old?.toggle?.remove();
  state.section = section;
  dossierHistory.set(author, state);
  mountHistoryControl(author, state.toggle);
  activateEditEcho(panel, item, { revision: item.revision }, true, read, { exactRevision: true, earlier: true, changed });
}

function clearCardEditHistory(author) {
  const old = histories.get(author);
  if (!old) return;
  old.control.remove();
  old.panel.remove();
  histories.delete(author);
}

function mountHistoryControl(author, control) {
  const before = [...author.children].find(node => node.classList.contains('message-update') ||
    node.classList.contains('cover-window-new-label') ||
    node.classList.contains('message-window-controls')) ?? null;
  if (control.parentElement !== author || before && control.nextElementSibling !== before)
    author.insertBefore(control, before);
}

function close(state) {
  state.request++;
  state.toggle.setAttribute('aria-expanded', 'false');
  state.panel.replaceChildren();
  state.panel.hidden = true;
}

function paintDiff(panel, source, echo, item, latest, exactRevision) {
  const diff = exactRevision ? source?.edit_history_diff : source?.edit_echo?.diff, doc = panel.ownerDocument;
  if (source?.source_ref?.kind !== 'message' || source.source_ref.id !== item.id ||
      source.topic_id !== item.topic_id || source.withheld || source.removal ||
      ((latest || exactRevision) && source.revision !== item.revision) || !diff ||
      (exactRevision ? diff.to_revision !== echo.revision || diff.from_revision !== echo.revision - 1 :
        source.edit_echo?.group_revision !== echo.group_revision || source.edit_echo.revision !== echo.revision) ||
      !Array.isArray(diff.cuts) || !Array.isArray(diff.added)) {
    panel.textContent = unavailable; return;
  }
  const cuts = diff.cuts.map(change => change?.words).filter(words => typeof words === 'string' && words);
  const additions = diff.added.map(change => {
    if (typeof change?.words === 'string') return change.words;
    if (typeof source.body === 'string' && diff.to_revision === source.revision &&
        Number.isSafeInteger(change?.start) && Number.isSafeInteger(change.end) &&
        change.start >= 0 && change.start < change.end && change.end <= source.body.length)
      return source.body.slice(change.start, change.end);
    return '';
  }).filter(Boolean);
  panel.replaceChildren();
  for (const [label, tag, words] of [['Before', 'del', cuts], ['After', 'ins', additions]]) {
    if (!words.length) continue;
    const line = element(doc, 'p', 'edit-echo-change');
    line.append(element(doc, 'strong', '', label), element(doc, tag, '', words.join(' … ')));
    panel.append(line);
  }
  if (!panel.firstChild) panel.textContent = unavailable;
}

export function activateEditEcho(row, item, echo, latest, read, { exactRevision = false, earlier = false, changed } = {}) {
  const state = parts.get(row), { panel, toggle } = state;
  const key = JSON.stringify([item.topic_id, item.revision, echo.revision, latest]);
  if (key !== state.key) { state.key = key; close(state); }
  toggle.setAttribute('aria-label', `Show changes to message #${item.seq}, revision ${echo.revision}`);
  toggle.onclick = async event => {
    if (changed) { event?.preventDefault(); event?.stopPropagation(); }
    if (!panel.hidden) { close(state); changed?.(); return; }
    const request = ++state.request;
    toggle.setAttribute('aria-expanded', 'true');
    panel.textContent = 'Loading changes…'; panel.hidden = false;
    changed?.();
    const current = () => row.isConnected && !panel.hidden && state.request === request;
    const ref = { kind: 'message', id: item.id };
    if (exactRevision) ref.edit_history_revision = echo.revision;
    else if (!latest) ref.edit_echo_revision = echo.revision;
    try {
      const source = await read(ref);
      if (current()) paintDiff(panel, source, echo, item, latest, exactRevision);
    } catch {
      if (current()) panel.textContent = unavailable;
    }
    if (earlier && echo.revision > 2 && current()) {
      const more = element(panel.ownerDocument, 'button', 'edit-echo-earlier', 'Earlier revisions');
      more.type = 'button';
      more.onclick = () => appendHistoryPage({ control: toggle, panel, more, request: 0 }, item, read, echo.revision);
      panel.append(more);
    }
  };
}

export function cardRevisionTime(item) {
  if (!(item?.revision > 1) || item.withheld || item.removal || item.withdrawal) return null;
  const timestamp = item.edited_ms ?? item.edit_echo?.edited_ms;
  return Number.isSafeInteger(timestamp) ? timestamp : null;
}

async function appendHistoryPage(state, item, read, before) {
  const { control, panel, more } = state, doc = panel.ownerDocument;
  const request = ++state.request;
  more.disabled = true;
  more.textContent = 'Loading changes…';
  const source = await read({ kind: 'message', id: item.id, edit_history_before: before }).catch(() => null);
  if (request !== state.request || !more.isConnected || panel.hidden) return;
  const page = source?.edit_history;
  if (source?.source_ref?.id !== item.id || source.topic_id !== item.topic_id ||
      source.revision !== item.revision || !page?.items?.length) {
    more.disabled = false;
    more.textContent = 'Try again';
    return;
  }
  for (const [revision, edited_ms] of page.items) {
    const label = element(doc, 'span', 'message-edit-history-revision', `Revision ${revision} · `);
    label.append(timeNode(edited_ms, doc));
    const row = makeEditEcho(doc, `${panel.id}-${revision}`, label);
    parts.get(row).toggle.textContent = 'Show diff';
    activateEditEcho(row, item, { revision }, false, read, { exactRevision: true });
    panel.insertBefore(row, more);
  }
  if (page.before == null) {
    if (doc.activeElement === more) control.focus();
    more.remove();
  } else {
    more.disabled = false;
    more.textContent = 'Earlier revisions';
    more.onclick = () => appendHistoryPage(state, item, read, page.before);
  }
}

export function paintCardEditHistory(author, item, read) {
  const placed = dossierHistory.get(author);
  if (!Number.isSafeInteger(cardRevisionTime(item))) {
    placed?.toggle?.remove();
    dossierHistory.delete(author);
    clearCardEditHistory(author);
    return;
  }
  if (placed && (!author.isConnected || placed.section === author.closest('.reply-stack'))) {
    if (placed.toggle) mountHistoryControl(author, placed.toggle);
    return;
  }
  if (placed) {
    placed.toggle?.remove();
    dossierHistory.delete(author);
  }
  const doc = author.ownerDocument;

  let history = histories.get(author);
  if (!history) {
    // The feed and multiple pins can each have a history for the same message.
    const id = author.parentElement?.dataset?.pinMessage ? 'pin-edit-history-' + crypto.randomUUID() : `edit-history-${item.id}`;
    const control = historyControl(doc, id);
    const panel = element(doc, 'div', 'message-edit-history');
    const more = element(doc, 'button', 'reply-echo');
    more.type = 'button';
    panel.id = id;
    panel.hidden = true;
    panel.onclick = event => event.stopPropagation();
    histories.set(author, history = { control, panel, more, revision: null, request: 0 });
  }
  const { control, panel, more } = history;
  if (history.revision !== item.revision) {
    history.revision = item.revision;
    history.request++;
    control.setAttribute('aria-expanded', 'false');
    panel.hidden = true;
    panel.replaceChildren();
  }
  mountHistoryControl(author, control);
  if (panel.previousElementSibling !== author) author.after(panel);
  const toggle = event => {
    event.preventDefault(); event.stopPropagation();
    panel.hidden = !panel.hidden;
    control.setAttribute('aria-expanded', String(!panel.hidden));
    if (panel.hidden) {
      history.request++;
      panel.replaceChildren();
      return;
    }
    const before = item.revision + 1;
    more.onclick = () => appendHistoryPage(history, item, read, before);
    panel.append(more);
    appendHistoryPage(history, item, read, before);
  };
  control.onclick = toggle;
  control.onkeydown = event => {
    if (event.isComposing || event.repeat || event.key !== 'Enter' && event.key !== ' ') return;
    toggle(event);
  };
}
