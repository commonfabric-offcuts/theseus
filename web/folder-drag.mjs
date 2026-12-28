import { hasPlacement } from './topic-navigation.mjs';
import { book, rowKey } from './outline-order.mjs';

const TYPE = 'application/x-theseus-folder-topics';
const TOPIC = 'a.nav-item[data-topic-id]';
const FOLDER = 'button.ol-folder-name';
const HOVER_MS = 600;

// All coordinates are viewport coordinates from the same measurement pass.
// Held rows occupy no space in the order we are about to write.
export function slot(y, boxes) {
  let last;
  for (const box of boxes) {
    if (box.held) continue;
    if (y < (box.top + box.bottom) / 2) return { box, style: 'before' };
    last = box;
  }
  return last ? { box: last, style: 'after' } : null;
}

const contains = (box, y) => box.top <= y && y < box.bottom;

function topicBox(row) {
  const { top, left, width, bottom } = row.getBoundingClientRect();
  const box = { row, top, left, width, bottom };
  for (let stars = row.nextElementSibling; stars && stars.dataset.parentTopicId === row.dataset.topicId;
    stars = stars.nextElementSibling) {
    if (stars.childElementCount && stars.getClientRects().length) box.bottom = stars.getBoundingClientRect().bottom;
  }
  return box;
}

function folderBox(folder) {
  const { top, bottom } = folder.box.getBoundingClientRect();
  const name = folder.button.getBoundingClientRect();
  return { row: folder.button, folder, top, bottom, name, left: name.left, width: name.width };
}

function band(y, box) {
  const fraction = (y - box.name.top) / box.name.height;
  if (fraction < .25) return 'before';
  return box.folder.body.hidden && fraction >= .75 ? 'after' : 'inside';
}

// Put each line halfway into the actual gap, including the gaps on either
// side of a held row. Its visual position is independent of the write anchor.
function edges(boxes) {
  for (const [i, box] of boxes.entries()) {
    box.before = (box.top + (boxes[i - 1]?.bottom ?? box.top)) / 2;
    box.after = (box.bottom + (boxes[i + 1]?.top ?? box.bottom)) / 2;
  }
}

export function folderRailScroller(outcome, rail) {
  for (let node = outcome.topics; node && node !== rail; node = node.parentElement) {
    if (['auto', 'scroll'].includes(node.ownerDocument.defaultView.getComputedStyle(node).overflowY)) return node;
  }
  return rail;
}

export class FolderDrag {
  constructor(outline) {
    this.outline = outline;
    this.doc = outline.doc;
    outline.host.addEventListener('dragstart', event => this.start(event));
    // Crossing nested icons may produce several dragenter events without
    // any intervening dragover. Clear or update the cue on the first one.
    this.doc.addEventListener('dragenter', event => this.over(event));
    this.doc.addEventListener('dragover', event => this.over(event));
    this.doc.addEventListener('drop', event => this.drop(event));
    this.doc.addEventListener('dragend', () => this.clear());
    outline.phoneMedia.addEventListener?.('change', () => { if (outline.phone) this.clear(); });
    this.doc.addEventListener('dragleave', event => {
      if (this.held && !event.relatedTarget && event.target === this.doc.documentElement) {
        this.pointer = null;
        this.speed = 0;
        this.target(null);
        this.tag.hidden = true;
        this.line.hidden = true;
      }
    });
  }

  start(event) {
    const { outline } = this, transfer = event.dataTransfer, handles = outline.handles;
    if (!transfer || event.defaultPrevented || outline.phone || this.doc.getSelection?.()?.isCollapsed === false) return;
    const row = event.target.closest?.(`${TOPIC}, ${FOLDER}`);
    const outcome = outline.outcomes.get(row?.closest('.ol-outcome')?.dataset.workspaceId);
    if (!outcome || row.closest('[inert]')) return;
    const folder = row.matches(FOLDER) ? outcome.folders.rows.get(row.closest('.ol-folder')?.dataset.folderId) : null;
    let held;
    if (folder) {
      if (folder.button !== row || !outline.folderMoves.ready(outcome, handles)) return;
      const targets = outline.folderMoves.targets(outcome, folder);
      if (!targets) return;
      held = { outcome, folder, folderRevision: folder.folder.revision, targets, rows: outcome.folders.rows, handles };
    } else {
      const selection = outline.folderSelection.selectForDrag(outcome, outline.loadedTopic(row), row);
      if (!selection) return;
      held = { ...selection, handles };
    }
    this.clear();
    this.held = { ...held, source: row };
    held = this.held;
    transfer.clearData();
    transfer.setData(TYPE, folder ? 'folder' : 'topics');
    transfer.effectAllowed = folder ? 'move' : 'copyMove';

    this.tag = this.doc.createElement('div');
    this.tag.className = 'ol-topic-drag-tag';
    this.tag.setAttribute('aria-hidden', 'true');
    this.alias = this.doc.createElement('span');
    this.alias.textContent = 'alias ↗';
    const label = this.doc.createElement('span');
    if (folder) label.textContent = 'Folder';
    this.tag.append(label, this.alias);
    if (folder) void outline.folderMoves.topicCount(held).then(count => {
      if (this.held === held && count !== null) label.textContent = `Folder · ${count} ${count === 1 ? 'topic' : 'topics'}`;
    }).catch(() => {});
    this.ghost = this.doc.createElement('span');
    this.ghost.className = 'ol-topic-drag-ghost';
    this.line = this.doc.createElement('span');
    this.line.className = 'ol-topic-drop-line';
    this.line.setAttribute('aria-hidden', 'true');
    this.line.hidden = true;
    this.doc.body.append(this.tag, this.ghost, this.line);
    transfer.setDragImage(this.ghost, 0, 0);
    this.rail = outcome.li.closest('.rail');
    this.scroller = folderRailScroller(outcome, this.rail);
    this.refresh = () => {
      if (this.held !== held) return;
      if (!outcome.li.contains(row)) return this.clear();
      this.measure();
      if (this.pointer) this.render();
    };
    this.measure();
    this.stopOrder = book.listen(scope => {
      if (this.layout && [...this.layout.levels.values()].some(level => level.scope === scope)) this.refresh();
    });
    this.rail.addEventListener('scroll', this.refresh, true);
    this.resize = new this.doc.defaultView.ResizeObserver(this.refresh);
    this.resize.observe(outcome.own);
    this.resize.observe(this.scroller);
    this.paintTag(event);
  }

  current(event) {
    return this.held && this.held.source.parentElement && !this.outline.phone && this.outline.handles === this.held.handles &&
      (!this.held.folder || this.held.outcome.folders.rows === this.held.rows) &&
      this.outline.folderSelection.admits(this.held.handles) && event.dataTransfer?.types.includes(TYPE);
  }

  paintTag(event, to) {
    this.tag.hidden = false;
    this.alias.hidden = to?.mode !== 'alias';
    if (!this.held.folder) {
      const count = this.held.ids.length;
      const name = (to?.style === 'inside' || to?.place) && (to.folder?.folder.name ?? this.held.outcome.item.title);
      const label = count === 1 ? '1 topic' : `${count} topics`;
      const text = name ? `${label} → ${name}` : label;
      if (this.tag.firstChild.textContent !== text) this.tag.firstChild.textContent = text;
    }
    this.tag.style.setProperty('--drag-x', `${Math.max(8, event.clientX + 12)}px`);
    this.tag.style.setProperty('--drag-y', `${Math.max(8, event.clientY + 14)}px`);
  }

  measure() {
    const { outcome, source, folder, ids, mixed } = this.held;
    const rail = this.rail.getBoundingClientRect(), view = this.scroller.getBoundingClientRect();
    const bar = this.outline.folderSelection.bar;
    // The full-width sticky footer covers part of the scrollport. In single
    // outcome mode it is a narrow strip to the left of the list instead.
    const foot = this.rail.querySelector(':scope > .rail-foot')?.getBoundingClientRect();
    const bottom = Math.min(rail.bottom, bar.hidden ? Infinity : bar.getBoundingClientRect().top,
      foot && foot.right > rail.left + rail.width / 2 ? foot.top : Infinity);
    const clip = { top: Math.max(rail.top, view.top), bottom: Math.min(bottom, view.bottom) };
    const folders = new Map(), children = new Map();
    for (const entry of outcome.folders.rows.values()) {
      if (!entry.button.getClientRects().length) continue;
      const box = folderBox(entry), parent = entry.box.parentElement;
      folders.set(entry.button, box);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(box);
    }
    for (const siblings of children.values()) edges(siblings.sort((a, b) => a.top - b.top));

    const levels = new Map();
    const picked = new Set(folder ? [rowKey('folder', folder.folder.id)] : ids.map(id => rowKey('topic', id)));
    const measureLevel = (id, rail, host) => {
      if (!rail?.pages.order?.level || rail.denied || !host.getClientRects().length) return;
      const boxes = [];
      for (const [key, row] of this.outline.orderRows(outcome, host)) {
        if (!row.getClientRects().length) continue;
        boxes.push({ ...(folders.get(row) ?? topicBox(row)), key, held: picked.has(key) });
      }
      edges(boxes);
      const { left, top, width } = host.getBoundingClientRect();
      levels.set(id, { boxes, first: { left, width, before: top }, scope: rail.scope, revision: book.entry(rail.scope).revision });
    };
    measureLevel(null, outcome.rail, outcome.parts?.host);
    for (const { folder: entry } of folders.values()) {
      if (!entry.body.hidden) measureLevel(entry.folder.id, entry.rail, entry.children);
    }

    const host = (folder?.box ?? source).parentElement;
    const level = this.outline.orderGroup(outcome, source);
    const keys = level ? folder ? [level.key] : ids.map(id => rowKey('topic', id)) : ids;
    const boxes = [];
    if (level) {
      for (const [key, row] of level.rows) {
        if (!row.getClientRects().length) continue;
        const box = folders.get(row) ?? topicBox(row);
        boxes.push({ ...box, key, held: keys.includes(key) });
      }
    } else if (folder) {
      for (const box of children.get(host) ?? []) boxes.push({ ...box, held: box.folder === folder });
    } else {
      for (const row of host.children) {
        if (!row.matches(TOPIC) || !row.getClientRects().length || !hasPlacement(this.outline.loadedTopic(row))) continue;
        const key = row.dataset.topicId;
        boxes.push({ ...topicBox(row), key, held: ids.includes(key) });
      }
    }
    edges(boxes);
    // Selected topics can span lists, or appear as aliases. Their visible
    // occurrences are no-op targets, never extra siblings in the order.
    const heldBoxes = boxes.filter(box => box.held);
    if (!folder) {
      const selected = new Set(ids);
      for (const row of this.outline.folderSelection.marked) {
        if (row.parentElement === host || !selected.has(row.dataset.topicId) || !row.getClientRects().length) continue;
        const box = topicBox(row);
        heldBoxes.push({ ...box, before: box.top });
      }
    }
    const group = boxes.map(box => box.key);
    const done = [...outcome.li.querySelectorAll('[data-topic-group=done]')]
      .filter(node => node.getClientRects().length).map(node => node.getBoundingClientRect());
    const archived = [...outcome.li.querySelectorAll('[data-topic-group=archived]')]
      .filter(node => node.getClientRects().length).map(node => node.getBoundingClientRect());
    this.layout = {
      rail, bottom, clip, top: this.scroller.scrollTop, max: this.scroller.scrollHeight - this.scroller.clientHeight,
      outcome: outcome.li.getBoundingClientRect(), header: outcome.row.getBoundingClientRect(),
      parent: host.closest('.ol-folder'), folders, children, boxes, heldBoxes, group, keys, level, levels, done, archived,
      local: !mixed && (folder || keys.every(key => group.includes(key))),
    };
  }

  destination(event) {
    const { target, clientX: x, clientY: y } = event;
    const { outcome, source, folder: moving, targets } = this.held;
    const { rail, bottom, header, parent, folders, children, boxes, group, keys, level, local, done } = this.layout;
    const owner = target.closest?.('.ol-outcome');
    // The resize handle overlaps the last three pixels of the rail.
    const handle = target === this.rail.nextElementSibling && target.matches('.rail-resize');
    if ((!handle && target.closest?.('.rail') !== this.rail) || (owner && owner !== outcome.li) ||
        target.closest('[inert]') || source.closest('[inert]') ||
        x < rail.left || x >= rail.right || y < rail.top || y >= bottom || !contains(this.layout.outcome, y)) return null;
    const root = contains(header, y);
    // A nested folder wins over its ancestors, including in the left gutter.
    let hit;
    if (!root) for (const box of folders.values()) {
      if (contains(box, y) && (!hit || box.top > hit.top)) hit = box;
    }
    if (hit && outcome.folders.rows.get(hit.folder.folder.id) !== hit.folder) return null;
    const name = hit && contains(hit.name, y);
    const inside = (folder, mode = 'move') => ({ row: folder?.button ?? outcome.row, folder, style: 'inside', mode });

    const held = this.layout.heldBoxes.find(box => contains(box, y));
    const same = !root && (hit?.folder.box ?? null) === parent;
    const finished = source.parentElement.dataset.topicGroup === 'done' || done.some(box => contains(box, y));
    const alias = !moving && event.altKey;
    if (held) {
      if (finished || alias) return null;
      // The moving folder's own block is a no-op. A descendant is never a destination.
      if (moving && hit?.folder !== moving) return null;
      return { mode: 'noop', row: held.row, box: held, style: 'before' };
    }
    const inArchive = source.parentElement.dataset.topicGroup === 'archived' ||
      this.layout.archived.some(box => contains(box, y));
    const style = name && band(y, hit);
    const positioned = !finished && !inArchive && this.positioned(y, hit, style, root, alias);
    if (positioned) return positioned.blocked ? null : positioned;
    if (alias) return name && this.canAlias(hit.folder) ? inside(hit.folder, 'alias') : null;
    const sibling = name && boxes.find(box => box.folder === hit.folder);
    if (!moving) {
      if (name && (!sibling || !local || finished || style === 'inside')) return inside(hit.folder);
      if (!sibling && (!same || !local)) return inside(hit?.folder);
      if (finished) return null;
    } else if (root || (name ? !sibling || style === 'inside' : !same)) {
      if (name && style !== 'inside') return this.beside(hit, style);
      if (!name && hit && children.has(hit.folder.children)) {
        const edge = slot(y, children.get(hit.folder.children));
        if (edge) return this.beside(edge.box, edge.style);
      }
      const plan = targets.place(hit?.folder.folder.id ?? null);
      if ((root || name) && moving.folder.parent_id === (hit?.folder.folder.id ?? null)) {
        return { ...inside(hit?.folder), mode: 'noop' };
      }
      return plan ? { ...inside(hit?.folder, 'folder-move'), plan } : null;
    }
    if (finished) return null;
    const edge = sibling ? { box: sibling, style } : slot(y, boxes);
    if (!edge) {
      const box = boxes[0];
      return box ? { mode: 'noop', row: box.row, box, style: 'before' } : null;
    }
    const { box } = edge;
    if (moving && !level) return this.beside(box, edge.style);
    return { ...edge, row: box.row, mode: 'order', group, level, keys, key: box.key };
  }

  canAlias(folder) {
    const { ids, homes } = this.held;
    return folder && ids.some(id => !homes || homes.has(id) && homes.get(id) !== folder.folder.id);
  }

  positioned(y, hit, headerBand, root, alias) {
    const { outcome, folder: moving, targets, mixed } = this.held;
    const beside = headerBand === 'before' || headerBand === 'after';
    if (headerBand === 'inside' && hit.folder.body.hidden) return null;
    const folder = beside ? outcome.folders.rows.get(hit.folder.folder.parent_id) : hit?.folder;
    const dest = folder?.folder.id ?? null;
    const level = this.layout.levels.get(dest);
    if (!level || alias && !this.canAlias(folder) || !alias && !mixed && (folder?.box ?? null) === this.layout.parent ||
        moving && !targets.place(dest)) return null;
    const first = root || headerBand === 'inside';
    const target = beside ? { box: level.boxes.find(box => box.folder === hit.folder && !box.held), style: headerBand }
      : slot(first ? -Infinity : y, level.boxes);
    if (!target?.box && !first) return null;
    const mode = alias ? 'alias' : 'move';
    const row = folder?.button ?? outcome.row;
    if (!target?.box) return { row, box: level.first, style: 'before', folder, mode, place: true };
    // The coordinates can depict an optimistic order while its write settles.
    if (book.isSaving(level.scope) || book.entry(level.scope).revision !== level.revision) return { blocked: true };
    const { box, style } = target;
    return { row: box.row, box, style, folder, mode, place: true,
      position: { args: { [style]: box.key }, revision: level.revision } };
  }

  beside(box, style) {
    const { folder, row } = box, { targets } = this.held;
    const plan = targets.beside(folder.folder.id, style === 'before');
    const key = rowKey('folder', folder.folder.id);
    const placement = this.layout.level ? (style === 'before' ? { before: key } : { after: [key] }) : null;
    return plan ? { box, row, plan, placement, style, mode: 'folder-order' } : null;
  }

  over(event) {
    if (!this.current(event)) {
      if (this.held) this.clear();
      return;
    }
    this.pointer = { clientX: event.clientX, clientY: event.clientY, altKey: event.altKey, target: event.target };
    const to = this.render();
    if (!to) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = to.mode === 'alias' ? 'copy' : 'move';
  }

  render() {
    const to = this.destination(this.pointer);
    this.paintTag(this.pointer, to);
    this.target(to);
    this.line.hidden = !to?.box;
    const { clip, top, max, outcome } = this.layout;
    if (to?.box) {
      const { left, width } = to.box;
      const y = Math.max(clip.top + 1, Math.min(clip.bottom - 1, to.box[to.style]));
      Object.assign(this.line.style, { left: `${left}px`, top: `${y - 1}px`, width: `${width}px` });
    }
    const y = this.pointer.clientY;
    const edge = Math.min(40, (clip.bottom - clip.top) / 4);
    const distance = Math.min(y - clip.top, clip.bottom - y);
    const direction = y < clip.top + edge ? -1 : 1;
    // At the end of this outcome the rail can still scroll into the next
    // one. Keep the final target under a stationary pointer. A separately
    // scrolling topic list already stops at its own content boundaries.
    let room = direction < 0 ? top : max - top;
    if (this.scroller !== this.held.outcome.topics) {
      room = Math.min(room, direction < 0 ? clip.top - outcome.top : outcome.bottom - clip.bottom);
    }
    this.speed = to && distance >= 0 && distance < edge && room >= 1
      ? direction * Math.min(Math.floor(room), Math.ceil(12 * (1 - distance / edge))) : 0;
    if (this.speed && !this.frame) {
      this.frame = this.doc.defaultView.requestAnimationFrame(() => {
        this.frame = null;
        if (this.speed) this.scroller.scrollBy({ top: this.speed, behavior: 'instant' });
      });
    }
    return to;
  }

  target(to) {
    if (to?.row === this.hover?.row && to?.style === this.hover?.style) return;
    this.hover?.row.removeAttribute('data-folder-drop');
    clearTimeout(this.timer);
    this.hover = to;
    if (!to) return;
    to.row.dataset.folderDrop = to.style;
    if (to.folder?.body.hidden) {
      const { outcome, handles } = this.held;
      this.timer = setTimeout(() => {
        if (!this.outline.phone && this.outline.handles === handles && this.hover?.folder === to.folder &&
            outcome.folders.rows.get(to.folder.folder.id) === to.folder) {
          outcome.folders.setOpen(to.folder, true);
          this.refresh();
        }
      }, HOVER_MS);
    }
  }

  drop(event) {
    if (!this.current(event)) return;
    this.measure();
    const to = this.destination(event), held = this.held;
    event.preventDefault();
    this.clear();
    if (!to || to.mode === 'noop' || event.dataTransfer.getData(TYPE) !== (held.folder ? 'folder' : 'topics')) return;
    if (to.place) {
      const selection = held.folder ? { outcome: held.outcome, ids: [], folderIds: [held.folder.folder.id],
        folderRevision: held.folderRevision } : held;
      this.outline.folderSelection.place(to.mode, to.folder?.folder.id ?? null,
        to.folder?.folder.name ?? 'top level', selection, to.position);
    } else if (to.level) {
      void this.outline.reorderDrop(held.outcome, to.group, to.keys, to.key, to.style === 'before', to.level);
    } else if (held.folder) {
      this.outline.folderMoves.move(held.outcome, held.folder, to.plan, to.placement);
    } else if (to.mode === 'order') {
      void this.outline.reorderDrop(held.outcome, to.group, held.ids, to.row.dataset.topicId, to.style === 'before');
    } else {
      this.outline.folderSelection.place(to.mode, to.folder?.folder.id ?? null,
        to.folder?.folder.name ?? 'top level', held);
    }
  }

  clear() {
    if (this.frame) this.doc.defaultView.cancelAnimationFrame(this.frame);
    this.rail?.removeEventListener('scroll', this.refresh, true);
    this.resize?.disconnect();
    this.stopOrder?.();
    this.stopOrder = null;
    this.rail = this.scroller = this.resize = this.refresh = this.frame = this.pointer = this.layout = null;
    this.speed = 0;
    this.target(null);
    this.held = null;
    this.tag?.remove();
    this.ghost?.remove();
    this.line?.remove();
    this.tag = this.ghost = this.alias = this.line = null;
  }
}
