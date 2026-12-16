export function dossierOrderPreference(value) {
  if (typeof value?.enabled !== 'boolean' || !Number.isSafeInteger(value.revision) || value.revision < 0)
    return null;
  return { enabled: value.enabled, revision: value.revision };
}

function currentDockRow(row, record) {
  const { placement } = row;
  const { stack_position: position, acts } = record ?? {};
  if (!placement || position?.root_id !== row.root_id) return row;
  // The feed can know the confirmed Archive or Undo before the Dock does.
  // A committed act survives even if the follow-up position read failed.
  const fromAct = acts?.aside_revision > position.aside_revision;
  const observed = fromAct ? acts : position;
  if (!(observed.aside_revision > placement.aside_revision)) return row;
  const below = fromAct ? acts.aside !== null : position.below;
  if (!below) {
    const { kept, ...reopened } = row;
    return kept ? reopened : row;
  }
  const through = fromAct ? acts.aside : position.at?.messages;
  const latest = fromAct ? Math.max(placement.observed_through, position.at?.messages ?? 0)
    : placement.observed_through;
  if (!Number.isSafeInteger(through) || !(through >= latest)) return row;
  if (!observed.aside_done?.ask_id && (observed.aside_keep || position.starred?.length))
    return row.kept ? row : { ...row, kept: true };
  return null;
}

// The view remains behind the workflow registration until the whole switch ships.
export class SingleDossierView {
  constructor({ dock, preference, paint, open, preload, position, section, dossierRecord = () => null }) {
    Object.assign(this, { dock, paint, open, preload, position, section, dossierRecord });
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
      const current = currentDockRow(row, this.dossierRecord(row.root_id));
      if (current) rows.push(current);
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
