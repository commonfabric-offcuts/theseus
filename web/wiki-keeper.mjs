import { showDossierUndo } from './dossier-undo-notice.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { wikiReceipt } from './wiki-receipt.mjs';

export function wikiKeeperChoices(setup, learns) {
  const team = setup.researchers ?? [];
  const agents = learns ? team : [...(setup.keepers ?? []), ...team];
  const options = new Map();
  for (const agent of agents) {
    if (!options.has(agent.id)) options.set(agent.id, agent.name);
  }
  if (learns && setup.research_agent) options.set(setup.research_agent.id, setup.research_agent.name);
  return options;
}

export class WikiKeeper {
  constructor({ doc, wiki, writing, readSetup, readKeeper, current, refresh }) {
    Object.assign(this, { doc, wiki, writing, readSetup, readKeeper, current, refresh });
    this.pending = writing?.pendingActions ?? new Map();
    this.key = wiki.id + ':keeper';
    this.root = doc.createElement('div');
    this.root.className = 'wiki-keeper';
    this.root.hidden = true;
    this.line = doc.createElement('div');
    this.control = doc.createElement('button');
    this.control.type = 'button';
    this.control.className = 'wiki-keeper-control';
    this.control.setAttribute('aria-haspopup', 'menu');
    this.control.setAttribute('aria-expanded', 'false');
    this.control.onclick = () => this.open();
    this.plain = doc.createElement('span');
    this.status = doc.createElement('div');
    this.status.className = 'wiki-keeper-status';
    this.status.setAttribute('role', 'status');
    this.root.append(this.line, this.status);
  }

  update(wiki, revision, canManage) {
    if (revision < this.revision) return;
    if (wiki.keeper_id !== this.wiki.keeper_id || !canManage) this.closeMenu();
    Object.assign(this, { wiki, revision, canManage });
    this.paint();
  }

  setResearchOverview(active, researcher = null) {
    this.researchOverview = active;
    this.overviewResearcher = active ? researcher : null;
    this.paint();
  }

  paint() {
    const { keeper_id: keeper, keeper_name: name, purpose } = this.wiki;
    const manage = this.canManage && this.writing;
    const line = manage ? this.control : this.plain;
    const verb = purpose === 'learns' ? 'researches' : 'keeps';
    const shownName = keeper ? (name || keeper) : this.overviewResearcher;
    this.root.hidden = !Number.isInteger(this.revision);
    // WebKit drops a press when its button is redrawn under it, so redraw only on a change.
    const shown = JSON.stringify([shownName, purpose, Boolean(manage), this.researchOverview]);
    if (shown === this.shown) return;
    this.shown = shown;
    if (this.line.firstChild !== line) this.line.replaceChildren(line);
    this.control.removeAttribute('aria-label');
    if (shownName) {
      const who = this.doc.createElement('strong');
      who.textContent = shownName;
      const prefix = purpose === 'learns' ? 'Researched by ' : 'Kept by ';
      line.replaceChildren(this.researchOverview ? '' : prefix, who);
      if (manage && this.researchOverview) this.control.setAttribute('aria-label', prefix + who.textContent);
      if (manage) {
        const arrow = this.doc.createElement('span');
        arrow.setAttribute('aria-hidden', 'true');
        arrow.textContent = ' ▾';
        line.append(arrow);
      }
    } else {
      line.textContent = `No one ${verb} this wiki yet` + (manage ? ' · Choose' : '');
    }
  }

  async open() {
    if (!this.current() || !this.control.isConnected || !this.canManage || this.loading) return;
    if (this.menu?.root.isConnected) return this.menu.close(true);
    const pending = this.pending.get(this.key);
    if (pending) return this.submit(pending);
    this.loading = true;
    this.control.setAttribute('aria-busy', 'true');
    this.status.textContent = '';
    try {
      const [setup, latest] = await Promise.all([this.readSetup(), this.readKeeper()]);
      if (!this.current() || !this.control.isConnected || !this.canManage) return;
      if (setup.topic_id !== this.wiki.topic_id || latest.wiki?.id !== this.wiki.id ||
          !Number.isInteger(latest.topic_revision)) throw Error('These keeper choices belong to a different wiki.');
      if (setup.can_create !== true) return this.update(this.wiki, this.revision, false);
      this.update(latest.wiki, latest.topic_revision, true);
      const choices = wikiKeeperChoices(setup, this.wiki.purpose === 'learns');
      const previous = { id: this.wiki.keeper_id, name: this.wiki.keeper_name };
      const revision = this.revision;
      const items = [...choices, [null, 'No one']].map(([id, label]) => ({
        label, checked: id === previous.id, glyph: id === previous.id ? 'seat-done' : id ? 'agents' : 'close',
        act: () => id !== previous.id && this.change({ id, name: id ? label : null }, revision, previous),
      }));
      this.menu = openMessageMenu({
        anchor: this.control, items, label: 'Choose Wiki keeper', fit: true, selectRow: false,
        sheet: this.doc.defaultView.matchMedia('(max-width: 760px), (pointer: coarse)').matches,
      });
    } catch (error) {
      if (this.current()) this.status.textContent = error.message;
    } finally {
      this.loading = false;
      this.control.removeAttribute('aria-busy');
    }
  }

  change(keeper, revision, previous = null) {
    if (!this.current() || !this.canManage || this.pending.has(this.key)) return;
    this.notice?.();
    const request = this.writing.envelope({
      operation_id: crypto.randomUUID(), kind: 'wiki.update', target: { wiki_id: this.wiki.id },
      expected: { topic_revision: revision }, args: { keeper_id: keeper.id },
    });
    const attempt = { request, keeper, previous };
    this.pending.set(this.key, attempt);
    return this.submit(attempt);
  }

  async submit(attempt) {
    if (attempt.sending || !this.current() || !this.canManage) return;
    attempt.sending = true;
    this.status.textContent = 'Saving keeper…';
    try {
      const result = await wikiReceipt(command => this.writing.api.command(command), attempt.request);
      if (result?.wiki_id !== this.wiki.id || !Number.isInteger(result.topic_revision)) {
        throw Error('The keeper change could not be confirmed.');
      }
      this.pending.delete(this.key);
      if (!this.current()) return;
      this.status.textContent = '';
      if (result.topic_revision < this.revision) return;
      const { id, name } = attempt.keeper;
      this.update({ ...this.wiki, keeper_id: id, keeper_name: name }, result.topic_revision, this.canManage);
      const verb = this.wiki.purpose === 'learns' ? 'researches' : 'keeps';
      const words = `${id ? name : 'No one'} ${verb} this wiki now`;
      const undo = attempt.previous && (() => this.change(attempt.previous, result.topic_revision));
      this.notice = showDossierUndo(this.doc, words, undo, undefined, 'Undo', { stack: 'wiki-undo-tray' });
      if (this.wiki.purpose === 'keeps') void this.refresh();
    } catch (error) {
      if (error.recorded) this.pending.delete(this.key);
      if (!this.current()) return;
      this.status.textContent = error.message;
      if (error.recorded) {
        if (error.code === 'REVISION_CONFLICT' || error.code === 'FORBIDDEN') void this.refresh();
      } else {
        const retry = this.doc.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Retry keeper change';
        retry.onclick = () => this.submit(attempt);
        this.status.append(' ', retry);
      }
    } finally {
      attempt.sending = false;
    }
  }

  closeMenu() {
    this.menu?.close(false);
    this.menu = null;
  }

  dispose() {
    this.closeMenu();
    this.notice?.();
  }
}
