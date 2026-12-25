export function folderMoveTargets(rows, sourceId, depthLimit = 8) {
  const source = rows.get(sourceId)?.folder;
  if (!source) return null;
  const depths = new Map([[null, 0]]), names = new Map([[null, '']]);
  const children = new Map(), subtree = new Set([sourceId]);
  let height = 1;
  for (const { folder } of rows.values()) {
    const { id, name, parent_id: parent } = folder;
    const depth = depths.get(parent) + 1;
    depths.set(id, depth);
    names.set(id, names.get(parent) ? `${names.get(parent)} / ${name}` : name);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(id);
    if (subtree.has(parent)) {
      subtree.add(id);
      height = Math.max(height, depth - depths.get(sourceId) + 1);
    }
  }
  const siblings = parent => children.get(parent) ?? [];
  const origin = siblings(source.parent_id);
  const index = origin.indexOf(sourceId);
  const allowed = parent => !subtree.has(parent) && depths.get(parent) + height <= depthLimit;
  const place = (parent, before = null) => {
    if (!allowed(parent) || before === sourceId || before !== null && !siblings(parent).includes(before)) return null;
    if (parent === source.parent_id && before === (origin[index + 1] ?? null)) return null;
    return { parent, before };
  };
  return {
    place,
    beside(other, before) {
      if (other === sourceId || subtree.has(other) || !rows.has(other)) return null;
      const parent = rows.get(other).folder.parent_id;
      const remaining = siblings(parent).filter(id => id !== sourceId);
      return place(parent, before ? other : remaining[remaining.indexOf(other) + 1] ?? null);
    },
    step(delta) {
      if (!origin[index + delta]) return null;
      return place(source.parent_id, origin[index + (delta < 0 ? -1 : 2)] ?? null);
    },
    destinations() {
      const choices = [];
      const visit = parent => {
        for (const id of siblings(parent)) {
          if (!allowed(id)) continue;
          if (id !== source.parent_id) choices.push({ id, name: rows.get(id).folder.name, description: names.get(parent) });
          visit(id);
        }
      };
      visit(null);
      choices.push({ id: null, name: 'Top level', description: '', here: source.parent_id === null });
      return choices;
    },
  };
}

export class FolderMoves {
  constructor(outline) {
    this.outline = outline;
    this.refreshing = new WeakMap();
  }

  waitingForProjection(outcome) {
    const written = this.refreshing.get(outcome);
    if (!written) return false;
    const projected = outcome.folders.rows.get(written.id)?.folder;
    if (projected && projected.revision < written.revision) return true;
    this.refreshing.delete(outcome);
    return false;
  }

  ready(outcome, handles) {
    return !this.waitingForProjection(outcome) && this.outline.folderSelection.ready(handles);
  }

  targets(outcome, row) {
    if (outcome.folders.rows.get(row.folder.id) !== row) return null;
    return folderMoveTargets(outcome.folders.rows, row.folder.id, this.outline.bootstrap.limits?.folder_depth);
  }

  move(outcome, row, plan, placement = null) {
    const { handles, folderSelection: selection } = this.outline;
    const { folder } = row;
    if (this.waitingForProjection(outcome)) {
      this.outline.tree.say('Wait for the folder move to finish.');
      return;
    }
    if (!plan || !this.ready(outcome, handles) || !this.targets(outcome, row)?.place(plan.parent, plan.before)) return;
    const args = { parent_id: plan.parent };
    if (plan.before !== null) args.before_id = plan.before;
    const envelope = selection.envelope(handles, 'folder.move',
      { workspace_id: outcome.id, folder_id: folder.id }, args, { folder_revision: folder.revision });
    const destination = outcome.folders.rows.get(plan.parent)?.folder.name ?? 'top level';
    const words = folder.parent_id === plan.parent ? `Reordered folder “${folder.name}”`
      : `Moved folder “${folder.name}” into “${destination}”`;
    void selection.submit({ outcome, envelope, mode: 'move-folder', name: destination, words, row, placement });
  }

  undo(outcome, row, operationId) {
    const { handles, folderSelection: selection } = this.outline;
    if (!this.ready(outcome, handles)) return false;
    const envelope = selection.envelope(handles, 'folder.move_undo',
      { workspace_id: outcome.id, operation_id: operationId }, {});
    void selection.submit({ outcome, envelope, mode: 'undo-folder-move', row });
  }

  async finish({ outcome, mode, words, row, placement, recovered }, result, sameRun) {
    const { doc, handles, folderSelection: selection } = this.outline;
    const focused = doc.activeElement === row.button;
    const written = result.folder;
    this.refreshing.set(outcome, written);
    if (mode === 'move-folder') {
      const operationId = result.undo?.operation_id;
      if (operationId && !recovered) selection.offerUndo(words, () => this.undo(outcome, row, operationId), { preserveFocus: true });
    } else this.outline.tree.say('Restored the folder’s placement.');
    await outcome.rail?.load(false, true);
    this.waitingForProjection(outcome);
    this.outline.refreshFolders(outcome, true);
    if (placement && sameRun && handles === this.outline.handles &&
        outcome.folders.rows.get(written.id)?.folder.revision === written.revision) {
      await this.outline.placeBeside(outcome, written.parent_id, 'folder', written.id, placement);
    }
    if (!focused || !sameRun || handles !== this.outline.handles ||
        outcome.folders.rows.get(written.id)?.folder.revision !== written.revision ||
        (doc.activeElement !== row.button && doc.activeElement !== doc.body)) return;
    const parent = outcome.folders.rows.get(result.folder.parent_id)?.button;
    const focus = [row.button, parent, outcome.name].find(button => button?.getClientRects().length);
    focus?.focus({ preventScroll: true });
  }

  async topicCount(held) {
    const { outcome, folder, handles } = held;
    const { id, revision } = folder.folder;
    const answer = await handles.view('folder_topic_count', { workspace_id: outcome.id, folder_id: id }, 'background');
    if (this.outline.handles === handles && folder.folder.revision === revision &&
        answer.instance_id === handles.bootstrap.instance_id && answer.workspace_id === outcome.id &&
        answer.folder_id === id && answer.revision === revision &&
        Number.isSafeInteger(answer.topic_count) && answer.topic_count >= 0) return answer.topic_count;
    return null;
  }
}
