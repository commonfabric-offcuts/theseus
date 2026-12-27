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
  const fromAct = (acts?.aside_revision ?? -1) > (position.aside_revision ?? -1);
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
  if (!observed.aside_until_ms && !observed.aside_done?.ask_id && (observed.aside_keep || position.starred?.length))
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

  get loading() { return Boolean(this.starting || this.arriving?.() || !this.dock.hasFullRows); }
  get waitingForCenter() {
    if (this.returning || this.arriving?.()) return true;
    return this.starting ? this.quietOpening?.visit !== this.starting : !this.dock.hasFullRows;
  }

  // A fresh topic opening includes unread and question information for
  // the entire topic, even when it only contains eight dossiers. An
  // addressed or saved root still needs the usual queue search.
  quietAtOpen(page, { topicId, explicit, saved }) {
    return Boolean(!this.root && !this.returning && !this.arriving?.() && !explicit && !saved?.root &&
      !this.dock.hasFullRows && page?.next_cursor && page.topic_id === topicId &&
      Number.isSafeInteger(page.commit_seq) && Number.isSafeInteger(page.counts?.open) && page.counts.open > 0 &&
      page.oldest_unread === null &&
      page.unread_dossier_id === null && page.counts?.wait_counts?.questions === 0);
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
    this.addressRefused = false;
    this.dock.setSingleDossierMode({ available: this.available, enabled: this.enabled });
    this.paint({ modeChanged: true });
    this.notify();
  }

  rows(source = this.dock.fullRows()) {
    const rows = [];
    for (const row of source) {
      const current = currentDockRow(row, this.dossierRecord(row.root_id));
      if (current) rows.push(current);
    }
    return rows;
  }

  trashed(root, sourceActs = null, record = this.dossierRecord(root)) {
    const { stack_position: position, acts } = record ?? {};
    // A Reader source may learn of Trash after the member page, or
    // have started before a more recent local Undo.
    let latest = position?.root_id === root ? position : null;
    for (const receipt of [acts, sourceActs]) {
      if ((receipt?.trash_revision ?? -1) > (latest?.trash_revision ?? -1)) latest = receipt;
    }
    return Boolean(latest?.trashed);
  }

  // A saved place or cached page can predate a dismissal. Check the root
  // again at selection, including receipts newer than its member page.
  placement(root) {
    const record = this.dossierRecord(root);
    const { stack_position: position, acts } = record ?? {};
    if (!root || position?.root_id !== root || this.trashed(root, null, record)) return null;
    const newer = (acts?.aside_revision ?? -1) > (position.aside_revision ?? -1);
    const archived = newer ? acts.aside != null && acts.aside >= position.at.messages : position.below;
    if (!archived) return 'open';
    const placement = newer ? acts : position;
    // A reader's star still addresses an answered Ask. It does not put
    // that Ask back in the ordinary queue or make it a saved-place choice.
    const kept = position.starred?.length ||
      !placement.aside_done?.ask_id && (placement.aside_until_ms || placement.aside_keep);
    return kept ? 'kept' : 'closed';
  }

  canCenter(root, allowKept = false) {
    const placement = this.placement(root);
    return placement === 'open' || allowKept && placement === 'kept';
  }

  // The opening is a prefix of the same open roots in the same order as
  // the Dock. Use only a choice proved by that prefix. In particular, a
  // missing saved root or an omitted wait map needs the complete list.
  openingRoot(page, { explicit, saved }) {
    if (!page?.dossiers?.length) return null;
    const { wait_counts: counts, waiting_roots: waits } = page.counts ?? {};
    // A lone public agent post can now belong to grouped Notices, even
    // when a previous visit saved it as an individual dossier.
    const individual = root => {
      if (!page.dossiers.some(row => row.root_id === root) || !this.canCenter(root)) return false;
      const record = this.dossierRecord(root);
      return record.author_kind !== 'agent' || record.whisper || record.intent === 'ask' ||
        waits?.some(row => row.root_id === root) ||
        page.items.some(item => item.id !== root && item.stack_position?.root_id === root);
    };
    const preferred = explicit ?? saved?.root;
    if (preferred) return individual(preferred) ? preferred : null;
    if (!counts) return null;
    if (counts.questions > 0) {
      if (!Array.isArray(waits) || waits.length !== counts.questions + counts.to_accept) return null;
      // A mixed list can include acceptance-only roots with no question.
      const questions = new Set(waits.filter(row => !counts.to_accept || row.answers?.asks?.length)
        .map(row => row.root_id));
      if (questions.size !== counts.questions) return null;
      const rows = [];
      for (const { root_id } of page.dossiers) {
        if (!questions.has(root_id) || !this.canCenter(root_id)) continue;
        const row = { root_id, waits: true, wait_counts: { questions: 1 } };
        rows.push(this.dock.projectWait?.(row) ?? row);
      }
      return this.workflow.next(rows);
    }
    // The oldest unread message alone does not establish Dock order.
    const first = page.dossiers[0].root_id;
    if (counts.questions !== 0 || page.unread_dossier_id !== first || !individual(first)) return null;
    return this.workflow.next([{ root_id: first, unread: 1, unread_through: page.oldest_unread?.seq }]);
  }

  // Unlike the eight held folders, the first Dock page has the real
  // per-row question and unread indicators. A question here wins over
  // every later row. New alone needs proof no later question can win.
  firstPageRoot(answer, { explicit, saved, openingPage }) {
    const rows = this.rows(this.dock.queueRows(answer.items, { firstPage: true }));
    const preferred = explicit ?? saved?.root;
    // Put-away may pass over a question but allow a newer reply to
    // reappear as New. Ask the queue for questions alone on a prefix.
    const questionsOnly = answer.next_cursor && !(openingPage?.commit_seq === answer.commit_seq &&
      openingPage?.counts?.wait_counts?.questions === 0);
    const root = preferred ?? this.workflow.next(questionsOnly ? rows.map(row => ({ ...row, unread: 0 })) : rows);
    const choice = rows.find(row => row.root_id === root);
    // A single notice may join a group at the end of the full list.
    if (!choice || choice.kept || choice.notice) return null;
    return root;
  }

  openRestored(root, { still, serial, explicit, saved }) {
    const options = root === explicit ? { restore: false } : root === saved?.root ? { savedPlace: saved } : { focus: false };
    return this.open(root, { still, serial, ...options });
  }

  // Saved places and prefetched pages may predate the open list. A member
  // refill can then retire another candidate. Never retry that same row.
  async restore(loaded, { still, serial, explicit, saved }) {
    const tried = new Set();
    let rows = this.rows(loaded);
    while (still()) {
      const eligible = root => root && rows.some(row => row.root_id === root && !row.kept);
      const next = eligible(explicit) ? explicit : eligible(saved?.root) ? saved.root :
        this.workflow.next ? this.workflow.next(rows) : (rows.find(row => row.waits) ?? rows.find(row => row.unread))?.root_id;
      if (!next || tried.has(next)) return;
      if (await this.openRestored(next, { still, serial, explicit, saved }) || !still()) return;
      tried.add(next);
      rows = this.rows().filter(row => !tried.has(row.root_id));
    }
  }

  flightTarget(root) { return this.dock.visibleRailRow(root) ?? this.dock.pinnedButton; }
  lastMessage() {
    const section = this.section();
    return section?.dataset.fullLatest || section?.dataset.fullFirst || this.root;
  }

  select(root, position = this.position(), inspectingKept = false) {
    if (root === this.root) return;
    if (this.root && position !== undefined) this.positions.set(this.root, position);
    this.root = root;
    this.addressRefused = false;
    this.inspectingKept = inspectingKept;
    this.paint();
    this.notify();
  }

  clear() {
    // Notices can replace an unavailable address with no selected root.
    if (this.addressRefused) {
      this.addressRefused = false;
      this.notify();
    }
    this.select(null);
  }

  refuseAddress() {
    this.returning = null;
    this.clear();
    this.addressRefused = true;
    this.notify();
  }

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
