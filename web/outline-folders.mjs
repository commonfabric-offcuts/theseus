import { validWaitCounts } from './dossier-waits.mjs';
import { glyph } from './glyphs.mjs';
import { arrange, hasPlacement, landsOnReply, paintRailMarks, railBadges, validRailBadges } from './topic-navigation.mjs';

const count = value => Number.isSafeInteger(value) && value >= 0;
const id = value => typeof value === 'string' && value.length > 0;
export const canFileCurrent = topic => topic && !topic.archived && topic.state !== 'done' &&
  !topic.build && topic.kind !== 'conversation';

// A root read confirms the tree before any of its placements can be drawn.
export function validFolderTree(folders) {
  if (!Array.isArray(folders) || folders.length > 500) return false;
  const depths = new Map([[null, 0]]);
  for (const folder of folders) {
    if (!id(folder?.id) || depths.has(folder.id) || !depths.has(folder.parent_id) ||
        typeof folder.name !== 'string' || !folder.name || !count(folder.position) ||
        !count(folder.revision) || folder.revision === 0) return false;
    const depth = depths.get(folder.parent_id) + 1;
    if (depth > 8) return false;
    depths.set(folder.id, depth);
  }
  return true;
}

export function folderCounts(answer, workspaceId, instanceId) {
  if (answer?.instance_id !== instanceId) throw Error('Could not confirm folder counts.');
  const counts = answer.folder_counts?.[workspaceId];
  if (!counts) return null; // This outcome did not fit the response.
  const entries = Object.entries(counts);
  if (!entries.every(([, row]) => count(row?.unread) && count(row.addressed) &&
      validWaitCounts(row.wait_counts) && validRailBadges(row.rail_badges)))
    throw Error('Could not confirm folder counts.');
  const rows = new Map(entries);
  const item = answer.items?.find(item => item.id === workspaceId);
  return { counts: rows, askTopics: confirmedAsks(answer.folder_ask_topics?.[workspaceId], rows, item) };
}

// Older or byte-limited responses can lack the breakdown. Keep their folder
// marks, but never use partial or inconsistent detail to reduce the balloon.
function confirmedAsks(detail, counts, item) {
  if (!detail || !validWaitCounts(item?.wait_counts)) return null;
  const topics = new Map(Object.entries(detail)), sums = new Map();
  let total = 0;
  for (const [topic, row] of topics) {
    if (!id(topic) || !count(row?.asks) || !row.asks || !Array.isArray(row.folders) ||
        new Set(row.folders).size !== row.folders.length) return null;
    total += row.asks;
    for (const folder of row.folders) {
      if (!counts.has(folder)) return null;
      sums.set(folder, (sums.get(folder) ?? 0) + row.asks);
    }
  }
  if (total !== railBadges(item).asks) return null;
  for (const [folder, facts] of counts)
    if ((sums.get(folder) ?? 0) !== railBadges(facts).asks) return null;
  return { topics, total };
}

export class OutlineFolders {
  constructor({ host, opened, makeRail, changed, activate, openReply, outcomeTitle, dragEnabled, selectFolder }) {
    Object.assign(this, { host, opened, makeRail, changed, activate, openReply, outcomeTitle, dragEnabled, selectFolder });
    this.rows = new Map();
    this.levels = new Map();
    this.counts = null;
  }
  aliasOf(item, folder) {
    const id = this.homeOf(item);
    // A full page may omit a row's placement fields. The root's answer
    // still identifies the selected topic's home independently.
    if (id === folder || this.selectedHome?.id !== item.id && !hasPlacement(item)) return null;
    const home = id === null ? this.outcomeTitle() : this.rows.get(id)?.folder.name;
    return home ? `Alias · lives in ${home}` : 'Alias';
  }
  make(folder) {
    const doc = this.host.ownerDocument;
    const box = doc.createElement('div'), button = doc.createElement('button'), body = doc.createElement('div');
    const children = doc.createElement('div'), name = doc.createElement('span'), marks = doc.createElement('span');
    box.className = 'ol-folder'; box.setAttribute('role', 'none');
    button.className = 'ol-folder-name'; button.type = 'button'; button.tabIndex = -1;
    button.draggable = this.dragEnabled?.() ?? false;
    body.className = 'ol-folder-body'; body.setAttribute('role', 'group');
    children.className = 'topic-list ol-folder-children';
    name.className = 'ol-folder-title'; marks.className = 'ol-folder-marks';
    button.append(name, marks); body.append(children); box.append(button, body);
    const row = { folder, box, button, body, children, name, marks, rail: null };
    button.onclick = event => {
      const selected = this.selectFolder?.(row, event);
      const toggle = () => this.setOpen(row, row.body.hidden);
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        if (!selected) toggle();
        return;
      }
      if (!selected && landsOnReply(event.target) && this.openReply?.(this.counts?.get(folder.id), row.folder.name)) return;
      // A plain click can clear selection without toggling disclosure. It
      // still counts as the first click if the person double-clicks the name.
      this.activate(row, event, selected ? () => {} : toggle);
    };
    if (folder.id) this.identify(row, folder);
    return row;
  }
  identify(row, folder) {
    row.folder = folder;
    row.box.dataset.folderId = folder.id;
    row.body.id = `ol-folder-body-${folder.id}`;
    row.button.setAttribute('aria-controls', row.body.id);
  }
  project(folders, asked = false) {
    if (this.folders === folders) return false;
    this.folders = folders;
    const signature = JSON.stringify(folders);
    if (this.signature === signature) return false;
    this.signature = signature;
    this.askTopics = null;
    if (!folders?.length) { this.counts = null; this.projected = false; }
    const grouped = new Map([[null, []]]), keep = new Map();
    for (const folder of folders ?? []) {
      let row = this.rows.get(folder.id);
      if (!row) {
        row = this.make(folder);
        this.createActions?.(row);
      } else if (row.folder.name !== folder.name) {
        row.said = null;
        row.newFolder?.setAttribute('aria-label', `New folder inside ${folder.name}`);
        row.newTopic?.setAttribute('aria-label', `New topic in ${folder.name}`);
      }
      row.folder = folder;
      keep.set(folder.id, row);
      grouped.get(folder.parent_id).push(row);
      grouped.set(folder.id, []);
    }
    for (const [key, row] of this.rows) if (!keep.has(key)) {
      // A command receipt can be newer than an already-dispatched root read.
      if (folders && row.box.hasAttribute('data-folder-draft')) {
        keep.set(key, row);
        grouped.set(key, this.levels.get(key) ?? []);
        continue;
      }
      row.rail?.invalidate();
      row.rail?.disposeProjection();
      row.box.remove();
    }
    this.rows = keep;
    const previous = this.levels;
    this.levels = grouped;
    this.paint();
    for (const [key, row] of keep) {
      const children = grouped.get(key), before = previous.get(key);
      if (before?.length === children.length && children.every((child, index) => child === before[index])) continue;
      if (row.rail) row.rail.paint(asked);
      else arrange(row.children, children.map(({ box }) => box));
    }
    return true;
  }
  atLevel(parentId) { return this.levels.get(parentId) ?? []; }
  selectTopicHome(topic, placement) {
    // A route can change before the next root read. Use a known placement
    // for this topic only, never the previous route's folder or an alias.
    let selected = null;
    if (canFileCurrent(topic)) {
      if (placement?.topic_id === topic.id) selected = placement;
      else if (hasPlacement(topic)) selected = topic;
      else for (const row of this.rows.values()) {
        const item = row.rail?.pages.loaded.get(topic.id);
        if (hasPlacement(item)) { selected = item; break; }
      }
    }
    const before = this.selectedHome;
    this.selectedHome = selected ? { id: topic.id, home: selected.home } : null;
    this.paintCurrent();
    // The tree can stay the same while a different page or home is
    // confirmed. Refresh only the mounted lists that can gain or lose it.
    if (before?.id !== this.selectedHome?.id || before?.home !== this.selectedHome?.home) {
      for (const [id, { rail }] of this.rows) {
        if (rail && (id === before?.home || id === this.selectedHome?.home ||
            rail.pages.loaded.has(before?.id) || rail.pages.loaded.has(this.selectedHome?.id))) rail.paint();
      }
    }
  }
  homeOf(topic) {
    return this.selectedHome?.id === topic.id ? this.selectedHome.home : topic.home;
  }
  paintCurrent() {
    let current = null;
    for (let row = this.rows.get(this.selectedHome?.home); row; row = this.rows.get(row.folder.parent_id)) {
      if (row.body.hidden) current = row.button;
    }
    if (current === this.currentButton) return;
    this.currentButton?.removeAttribute('data-current-topic');
    current?.setAttribute('data-current-topic', '');
    this.currentButton = current;
  }
  paint() {
    let needsRead = false;
    for (const row of this.rows.values()) {
      const open = this.opened.isOpen(row.folder.id), facts = !open ? this.counts?.get(row.folder.id) : null;
      const badges = railBadges(facts);
      const words = JSON.stringify([row.folder.name, open, facts?.unread, facts?.addressed, badges]);
      if (row.said === words) continue;
      row.said = words;
      if (open && row.body.hidden) needsRead = true;
      row.body.hidden = !open;
      row.button.setAttribute('aria-expanded', String(open));
      row.box.toggleAttribute('data-folder-open', open);
      row.box.toggleAttribute('data-folder-fresh', Boolean(facts?.unread));
      row.box.toggleAttribute('data-folder-waiting', badges.asks > 0);
      row.name.textContent = row.folder.name;
      if (row.button.firstElementChild?.matches('.glyph')) row.button.firstElementChild.remove();
      row.button.prepend(glyph(open ? 'dossier-open' : 'dossier-closed', this.host.ownerDocument, 15));
      row.marks.replaceChildren();
      if (facts) paintRailMarks(row.marks, facts, badges);
    }
    this.paintCurrent();
    return needsRead;
  }
  setOpen(row, open) {
    if (!row || row.body.hidden === !open) return;
    this.opened.set(row.folder.id, open);
    this.paint();
    this.changed(open ? row : null);
  }
  async load(root = null, current = () => true, asked = false) {
    const reads = [];
    // Start the selected topic's home first. The API bounds concurrency.
    const rows = [...this.rows.values()];
    const active = rows.findIndex(row => row.folder.id === this.selectedHome?.home);
    if (active > 0) rows.unshift(...rows.splice(active, 1));
    for (const row of rows) {
      if (!current()) break;
      if (root && !root.box.contains(row.box)) continue;
      if (row.box.closest('[hidden]') || row.body.hidden || this.rows.get(row.folder.id) !== row) continue;
      row.rail ??= this.makeRail(row);
      reads.push(row.rail.load(false, asked, root ? 'initial' : 'folder-sync'));
    }
    return (await Promise.all(reads)).every(Boolean);
  }
  invalidate() {
    for (const row of this.rows.values()) row.rail?.invalidate();
  }
  dispose() {
    this.project(null);
  }
}
