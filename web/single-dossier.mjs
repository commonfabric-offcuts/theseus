export function dossierOrderPreference(value) {
  if (typeof value?.enabled !== 'boolean' || !Number.isSafeInteger(value.revision) || value.revision < 0)
    return null;
  return { enabled: value.enabled, revision: value.revision };
}

// The view remains behind the workflow registration until the whole switch ships.
export class SingleDossierView {
  constructor({ dock, preference, paint, open, preload, position, section, dossierPosition = () => null }) {
    Object.assign(this, { dock, paint, open, preload, position, section, dossierPosition });
    this.preference = dossierOrderPreference(preference);
    this.root = null;
    this.positions = new Map();
  }

  get available() { return Boolean(this.workflow && this.preference); }
  get enabled() { return this.available && this.preference.enabled; }

  registerWorkflow(workflow) {
    this.workflow = workflow;
    this.modeChanged();
  }

  learn(value) {
    const preference = dossierOrderPreference(value);
    if (!preference || preference.revision <= (this.preference?.revision ?? -1)) return;
    const mode = this.enabled, available = this.available;
    this.preference = preference;
    if (mode !== this.enabled || available !== this.available) this.modeChanged();
    else this.dock.invalidate();
  }

  modeChanged() {
    this.dock.setSingleDossierMode({ available: this.available, enabled: this.enabled });
    this.paint({ modeChanged: true });
    this.notify();
  }

  rows() {
    const rows = [];
    for (const row of this.dock.fullRows()) {
      const { root_id: root, placement } = row;
      const position = this.dossierPosition(root);
      // The feed learns the confirmed position before the Dock read returns.
      // Keep a newer Dock placement or a row that already knows of a later reply.
      if (!placement || position?.root_id !== root || !position.below ||
          position.aside_revision <= placement.aside_revision ||
          position.at.messages < placement.observed_through) rows.push(row);
      else if (!position.aside_done?.ask_id && (position.aside_keep || position.starred?.length))
        rows.push({ ...row, kept: true });
    }
    return rows;
  }
  flightTarget(root) { return this.dock.visibleRailRow(root) ?? this.dock.pinnedButton; }
  lastMessage() {
    const section = this.section();
    return section?.dataset.fullLatest || section?.dataset.fullFirst || this.root;
  }

  select(root, position = this.position()) {
    if (root === this.root) return;
    if (this.root && position !== undefined) this.positions.set(this.root, position);
    this.root = root;
    this.paint();
    this.notify();
  }

  clear() { this.select(null); }

  notify() {
    // The center and all rows are ready before the workflow starts a new read.
    if (this.notificationPending) return;
    this.notificationPending = true;
    queueMicrotask(() => {
      this.notificationPending = false;
      this.workflow?.changed();
    });
  }
}
