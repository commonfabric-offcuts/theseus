import { hasPlacement } from './topic-navigation.mjs';
import { rowKey } from './outline-order.mjs';

const TYPE = 'application/x-theseus-folder-topics';
const TOPIC = 'a.nav-item[data-topic-id]';
const FOLDER = 'button.ol-folder-name';
const HOVER_MS = 600;
const rowEdge = (y, { top, bottom, height }) => {
  const edge = Math.min(height / 3, 7);
  return y <= top + edge ? 'before' : y >= bottom - edge ? 'after' : null;
};

export class FolderDrag {
  constructor(outline) {
    this.outline = outline;
    this.doc = outline.doc;
    outline.host.addEventListener('dragstart', event => this.start(event));
    this.doc.addEventListener('dragover', event => this.over(event));
    this.doc.addEventListener('drop', event => this.drop(event));
    this.doc.addEventListener('dragend', () => this.clear());
    outline.phoneMedia.addEventListener?.('change', () => { if (outline.phone) this.clear(); });
    this.doc.addEventListener('dragleave', event => {
      if (this.held && !event.relatedTarget && event.target === this.doc.documentElement) {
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
      held = { outcome, folder, targets, rows: outcome.folders.rows, handles };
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
    this.paintTag(event);
  }

  current(event) {
    return this.held && !this.outline.phone && this.outline.handles === this.held.handles &&
      (!this.held.folder || this.held.outcome.folders.rows === this.held.rows) &&
      this.outline.folderSelection.admits(this.held.handles) && event.dataTransfer?.types.includes(TYPE);
  }

  paintTag(event, to) {
    this.tag.hidden = false;
    this.alias.hidden = to?.mode !== 'alias';
    if (!this.held.folder) {
      const count = this.held.ids.length;
      const name = to?.style === 'inside' && (to.folder?.folder.name ?? this.held.outcome.item.title);
      const label = count === 1 ? '1 topic' : `${count} topics`;
      const text = name ? `${label} → ${name}` : label;
      if (this.tag.firstChild.textContent !== text) this.tag.firstChild.textContent = text;
    }
    const { innerWidth, innerHeight } = this.doc.defaultView;
    const { width, height } = this.tag.getBoundingClientRect();
    this.tag.style.left = `${Math.max(8, Math.min(event.clientX + 12, innerWidth - width - 8))}px`;
    this.tag.style.top = `${Math.max(8, Math.min(event.clientY + 14, innerHeight - height - 8))}px`;
  }

  destination(event) {
    const node = event.target, { outcome, ids } = this.held;
    if (node.closest?.('.ol-outcome') !== outcome.li || node.closest('[inert]')) return null;
    // A move across levels has no insertion edge. Resolve the containing
    // list before collecting visible siblings for a same-level reorder.
    const name = node.closest(FOLDER);
    if (!this.held.folder && !name) {
      if (event.altKey) return null;
      if (node.closest('.ol-row') === outcome.row) return { row: outcome.row, style: 'inside', mode: 'move' };
      const box = node.closest('.ol-folder');
      if ((this.held.mixed || box !== this.held.source.closest('.ol-folder')) &&
          (node.closest(`${TOPIC}, .ol-dossiers[data-parent-topic-id]`) ||
           node.matches('.topic-list, .ol-folder-body, .ol-folder-topics, .ol-own, .ol-topics, .ol-outcome'))) {
        if (!box) return { row: outcome.row, style: 'inside', mode: 'move' };
        const folder = outcome.folders.rows.get(box.dataset.folderId);
        if (folder?.box !== box || !folder.body.contains(node)) return null;
        return { row: folder.button, folder, style: 'inside', mode: 'move' };
      }
    }
    // Done can still move to a folder or the root, but has no insertion edges.
    if (!name && this.held.source.parentElement?.dataset?.topicGroup === 'done') return null;
    const level = this.outline.orderGroup(outcome, this.held.source);
    const ordered = level && (!event.altKey || this.held.folder) ? this.mixedDestination(event, level) : null;
    if (ordered) return ordered;
    if (this.held.folder) return this.folderDestination(event, level);
    if (name) {
      const folder = outcome.folders.rows.get(name.closest('.ol-folder')?.dataset.folderId);
      if (level && !event.altKey && rowEdge(event.clientY, name.getBoundingClientRect())) return null;
      if (folder?.button === name) return { row: name, folder, style: 'inside', mode: event.altKey ? 'alias' : 'move' };
    }
    if (event.altKey || level) return null;
    let row = node.closest(TOPIC);
    const list = row?.parentElement ?? node.closest('.topic-list');
    if (!list || !row && list !== node) return null;
    const links = [...list.children].filter(link =>
      link.matches(TOPIC) && link.getClientRects().length && hasPlacement(this.outline.loadedTopic(link)));
    let style = row && rowEdge(event.clientY, row.getBoundingClientRect());
    if (!row) {
      // Roomy rows have a real margin between them. Either adjacent edge
      // represents the same insertion point unless the row travels with us.
      let nearest = 7;
      for (const link of links) {
        if (ids.includes(link.dataset.topicId)) continue;
        const { left, right, top, bottom } = link.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right) continue;
        const distance = Math.min(Math.abs(event.clientY - top), Math.abs(event.clientY - bottom));
        if (distance >= nearest) continue;
        nearest = distance;
        row = link;
        style = event.clientY < top ? 'before' : 'after';
      }
    }
    if (!style || !links.includes(row) || ids.includes(row.dataset.topicId)) return null;
    const group = links.map(link => link.dataset.topicId);
    return ids.every(id => group.includes(id)) ? { row, group, style, mode: 'order' } : null;
  }

  mixedDestination(event, level) {
    const { source, folder, ids } = this.held;
    const held = folder ? [level.key] : ids.map(id => rowKey('topic', id));
    const group = [...level.rows].filter(([, row]) => row.getClientRects().length).map(([id]) => id);
    if (!level.key || !held.every(id => group.includes(id))) return null;
    const target = event.target.closest(`${TOPIC}, ${FOLDER}`);
    let nearest = 7, destination = null;
    for (const key of group) {
      if (held.includes(key)) continue;
      const row = level.rows.get(key);
      const boundary = row.matches(FOLDER) ? row.closest('.ol-folder') : row;
      let style;
      if (row === target && row !== source) style = rowEdge(event.clientY, row.getBoundingClientRect());
      else if (event.target === level.host) {
        const { left, right, top, bottom } = boundary.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right) continue;
        const distance = Math.min(Math.abs(event.clientY - top), Math.abs(event.clientY - bottom));
        if (distance >= nearest) continue;
        nearest = distance;
        style = event.clientY < top ? 'before' : 'after';
      }
      if (style) destination = { row, boundary, style, mode: 'order', group, level, keys: held, key };
    }
    return destination;
  }

  folderDestination(event, level) {
    const node = event.target, { outcome, folder: moving, targets } = this.held;
    if (node.closest('.ol-row') === outcome.row) {
      if (moving.folder.parent_id === null) return null;
      const plan = targets.place(null);
      return plan ? { row: outcome.row, plan, style: 'inside', mode: 'folder-move' } : null;
    }
    const beside = (folder, style) => {
      if (level && moving.folder.parent_id === folder.folder.parent_id) return null;
      const plan = targets.beside(folder.folder.id, style === 'before');
      const key = rowKey('folder', folder.folder.id);
      const placement = level ? (style === 'before' ? { before: key } : { after: [key] }) : null;
      return plan ? { row: folder.button, boundary: folder.box, plan, placement, style, mode: 'folder-order' } : null;
    };
    const row = node.closest(FOLDER);
    if (row) {
      const folder = outcome.folders.rows.get(row.closest('.ol-folder')?.dataset.folderId);
      if (folder?.button !== row) return null;
      const style = rowEdge(event.clientY, row.getBoundingClientRect());
      if (style) return beside(folder, style);
      const plan = targets.place(folder.folder.id);
      return plan ? { row, folder, plan, style: 'inside', mode: 'folder-move' } : null;
    }
    if (!node.matches('.ol-folder-list, .ol-folder-children')) return null;
    let nearest = 7, to = null;
    for (const box of node.children) {
      const folder = outcome.folders.rows.get(box.dataset.folderId);
      if (!folder || !box.getClientRects().length) continue;
      const { left, right, top, bottom } = box.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right) continue;
      const distance = Math.min(Math.abs(event.clientY - top), Math.abs(event.clientY - bottom));
      if (distance >= nearest) continue;
      nearest = distance;
      to = beside(folder, Math.abs(event.clientY - top) < Math.abs(event.clientY - bottom) ? 'before' : 'after');
    }
    return to;
  }

  over(event) {
    if (!this.current(event)) {
      if (this.held?.folder) this.clear();
      return;
    }
    let to = this.destination(event);
    const line = this.linePosition(to);
    if ((to?.mode === 'folder-order' || to?.level) && !line) to = null;
    this.paintTag(event, to);
    this.target(to);
    this.line.hidden = !line;
    if (line) Object.assign(this.line.style, line);
    if (!to) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = to.mode === 'alias' ? 'copy' : 'move';
  }

  linePosition(to) {
    if (to?.mode !== 'order' && to?.mode !== 'folder-order') return null;
    const { row, style } = to, before = style === 'before';
    const step = before ? 'previousElementSibling' : 'nextElementSibling';
    let boundary = to.boundary ?? row;
    if (!before && to.mode === 'order' && row.dataset.topicId) {
      for (let child = row.nextElementSibling; child?.dataset.parentTopicId === row.dataset.topicId;
        child = child.nextElementSibling) {
        if (child.childElementCount && child.getClientRects().length) boundary = child;
      }
    }
    let neighbor = boundary[step];
    while (neighbor && !neighbor.getClientRects().length) neighbor = neighbor[step];
    const edge = boundary.getBoundingClientRect(), adjacent = neighbor?.getBoundingClientRect();
    const gap = adjacent ? Math.max(0, before ? edge.top - adjacent.bottom : adjacent.top - edge.bottom) : 0;
    const y = before ? edge.top - gap / 2 : edge.bottom + gap / 2;
    const rail = row.closest('.rail')?.getBoundingClientRect(), footer = this.outline.folderSelection.bar;
    const foot = footer.hidden ? rail?.bottom : footer.getBoundingClientRect().top;
    if (rail && (y - 1 < rail.top || y + 1 > foot)) return null;
    const { left, width } = row.getBoundingClientRect();
    return { left: `${left}px`, top: `${y - 1}px`, width: `${width}px` };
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
            outcome.folders.rows.get(to.folder.folder.id) === to.folder) outcome.folders.setOpen(to.folder, true);
      }, HOVER_MS);
    }
  }

  drop(event) {
    if (!this.current(event)) return;
    const to = this.destination(event), held = this.held;
    const cue = to?.mode !== 'folder-order' && !to?.level || this.linePosition(to);
    event.preventDefault();
    this.clear();
    if (!to || !cue || event.dataTransfer.getData(TYPE) !== (held.folder ? 'folder' : 'topics')) return;
    if (to.level) {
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
    this.target(null);
    this.held = null;
    this.tag?.remove();
    this.ghost?.remove();
    this.line?.remove();
    this.tag = this.ghost = this.alias = this.line = null;
  }
}
