// The existing Dim painter/gestures, with Core synchronization in1004.
import { DimChoices, valid } from './dim-choices.mjs';
import { DimmingSync } from './dimming-sync.mjs';

const folderRow = 'button.ol-folder-name';
const folderId = row => row.closest('.ol-folder[data-folder-id]')?.dataset.folderId;

export class RailDimming {
  constructor({ host, storage, enabled = () => true, doc = host.ownerDocument }) {
    Object.assign(this, { host, doc, enabled }); this.choices = new DimChoices(storage); this.press = null;
    this.sync = new DimmingSync({ choices:this.choices, storage, editWindowMs:16, visible:()=>this.doc.visibilityState!=='hidden', changed:()=>this.paint() });
    // Capture only Option presses on rail rows. Command/Control and every
    // other control keep the existing browser or navigation/menu owner.
    host.addEventListener('pointerdown', event => {
      const row = this.target(event.target);
      this.press = row && event.button === 0 && event.altKey && !event.metaKey && !event.ctrlKey ? { ...row, done: false } : null;
    }, true);
    host.addEventListener('pointercancel', () => { this.press = null; }, true);
    host.addEventListener('keydown', event => {
      // Shift may change the inverse choice between Option-down and click.
      if (event.key !== 'Alt' && event.key !== 'Shift') this.press = null;
    }, true);
    host.addEventListener('click', event => {
      if (event.button === 0 && event.detail > 0 && event.altKey && !event.metaKey && !event.ctrlKey) this.act(event);
    }, true);
    this.observer = new doc.defaultView.MutationObserver(() => {
      if (this.queued) return; this.queued = true;
      queueMicrotask(() => { this.queued = false; this.paintRows(); });
    });
    this.observer.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current','data-topic-id','data-folder-id','data-workspace-id','data-only','data-waiting','data-cover-waiting','data-folder-waiting','class'] });
    doc.defaultView.addEventListener?.('storage', event => {
      if (this.sync.key) { this.sync.savedElsewhere(event.key, event.newValue); return; }
      if (this.choices.key && (event.key === this.choices.key || event.key === null)) { this.choices.refresh(); this.paint(); }
    });
    doc.defaultView.addEventListener?.('online',()=>{ if(this.sync.key)this.sync.retry(); });
    doc.defaultView.addEventListener?.('focus',()=>{ if(this.sync.key)this.sync.activate(); });
    doc.addEventListener?.('visibilitychange',()=>{ if(this.sync.key&&this.doc.visibilityState!=='hidden')this.sync.activate(); });
  }
  bind(instance, actor, handles = null) {
    if (handles?.api && handles.bootstrap?.authority) this.sync.connect(handles);
    else { this.sync.disconnect(); this.choices.bind(instance,actor); }
    // A new footer needs listeners even when the synced value is unchanged.
    this.paint();
  }
  target(target) {
    const row = target?.closest?.(`a.ol-name[data-workspace-id], button.ol-tile[data-workspace-id], a.nav-item[data-topic-id], ${folderRow}`);
    if (!row || !this.host.contains(row) || row.closest('[inert]')) return null;
    const workspace = row.classList.contains('ol-tile') ? row.dataset.workspaceId : row.closest('.ol-outcome')?.dataset.workspaceId;
    if (!valid(workspace)) return null;
    const folder = row.classList?.contains('ol-folder-name') ? folderId(row) : null;
    if (folder !== null && !valid(folder)) return null;
    return { row, workspace, folder, topic: row.dataset.topicId ?? null };
  }
  act(event) {
    const target = this.target(event.target);
    if (!target || !this.enabled() || !this.choices.key) return;
    event.preventDefault(); event.stopPropagation();
    // A tile drag captures its pointer. Pressing Option mid-drag must not
    // turn the browser's trailing click into a second action.
    if (target.row.classList.contains('ol-tile') && this.press?.row !== target.row) return;
    if (this.press?.row === target.row && this.press.done) return;
    if (this.press?.row === target.row) this.press.done = true;
    this.toggle(target.row,event.shiftKey);
  }
  dimmed(row) {
    const target = this.target(row);
    if (!target || !this.enabled() || !this.choices.key) return null;
    return target.folder === null ? this.choices.dimmed(target.workspace, target.topic)
      : this.choices.folderDimmed(target.workspace, target.folder);
  }
  toggle(row, inverse = false) {
    const target = this.target(row);
    if (!target || !this.enabled() || !this.choices.key) return false;
    const changed = target.folder === null ? this.choices.toggle(target.workspace, target.topic, inverse)
      : this.choices.toggleFolder(target.workspace, target.folder);
    this.paint();
    return changed;
  }
  topicDimmed(workspace, topic) {
    return this.enabled() && this.choices.key && valid(workspace) && valid(topic)
      ? this.choices.dimmed(workspace, topic) : null;
  }
  setTopicDimmed(workspace, topic, value) {
    const before = this.topicDimmed(workspace, topic);
    return before !== null && (before === value || this.choices.toggle(workspace, topic));
  }
  paintRows() {
    if (!this.enabled() || !this.choices.key) return;
    const waiting = this.host.dataset.only === 'waiting';
    const tiles = new Map();
    for (const tile of this.host.querySelectorAll('button.ol-tile[data-workspace-id]')) tiles.set(tile.dataset.workspaceId, tile);
    for (const li of this.host.querySelectorAll('.ol-outcome')) {
      const workspace = li.dataset.workspaceId;
      li.dataset.dimmed = String(this.choices.dimmed(workspace) || waiting && !li.hasAttribute('data-waiting'));
      const tile = tiles.get(workspace);
      if (tile) tile.dataset.dimmed = li.dataset.dimmed;
      for (const row of li.querySelectorAll(`a.nav-item[data-topic-id], ${folderRow}`)) {
        if (row.classList?.contains('ol-folder-name')) {
          // The rollup exposes waits on closed folders. Waking one leaves the saved choice intact.
          const waitingInside = row.parentElement?.hasAttribute('data-folder-waiting');
          row.dataset.dimmed = String(!waitingInside && this.choices.folderDimmed(workspace, folderId(row)));
          continue;
        }
        const matches = row.hasAttribute('data-cover-waiting') || Boolean(row.querySelector('.topic-state.mine'));
        // A reader wait temporarily wakes a saved dim choice; clearing it restores that choice (1003).
        row.dataset.dimmed = String(!matches && (this.choices.dimmed(workspace,row.dataset.topicId) || waiting));
      }
    }
  }
  paint() {
    if (!this.enabled() || !this.choices.key) return;
    const foot = this.doc.getElementById('settings-dialog') ?? this.doc.getElementById('rail')?.querySelector('.rail-foot');
    if (foot) {
      let group = foot.querySelector('.rail-dim');
      if (!group) {
        group = this.doc.createElement('span'); group.className = 'rail-dim'; group.setAttribute('role','group'); group.setAttribute('aria-label','Dim view');
        group.setAttribute('aria-describedby','pref-dim');
        for (const choice of [0,1,2]) {
          const button = this.doc.createElement('button'); button.type = 'button'; button.textContent = String(choice); button.dataset.dimSet = String(choice);
          button.setAttribute('aria-label', choice ? `Dim view ${choice}` : 'Show all rows');
          group.append(button);
        }
        (foot.querySelector('[data-pref=dim]') ?? foot).append(group);
      }
      const description = this.sync.key ? this.sync.status
        : this.choices.kept ? 'Dim views are kept in this browser' : 'This browser could not keep dim views; they last for this page';
      group.setAttribute('aria-description', description);
      // In-place navigation restores listener-free controls (901).
      for (const button of group.querySelectorAll('button[data-dim-set]')) {
        const choice = Number(button.dataset.dimSet);
        button.onclick = () => { this.choices.select(choice); this.paint(); };
        button.setAttribute('aria-pressed',String(choice === this.choices.selected));
      }
      let retry = group.querySelector('.rail-dim-retry');
      if (this.sync.key && this.sync.error) {
        if (!retry) { retry=this.doc.createElement('button');retry.type='button';retry.className='rail-dim-retry';group.append(retry); }
        retry.textContent='Retry';retry.setAttribute('aria-label',this.sync.pending?'Retry Dim save':'Retry loading Dim choices');
        retry.onclick=()=>this.sync.retry();
      } else retry?.remove();
    }
    this.paintRows();
  }
  // The title menu can use the outcome's kept choice with the rail drawer closed.
  dimmedOutcome(workspace) {
    return valid(workspace) && this.enabled() && this.choices.key ? this.choices.dimmed(workspace, null) : null;
  }
  toggleOutcome(workspace) {
    if (!valid(workspace) || !this.enabled() || !this.choices.key) return false;
    const changed = this.choices.toggle(workspace, null);
    this.paint();
    return changed;
  }
}
