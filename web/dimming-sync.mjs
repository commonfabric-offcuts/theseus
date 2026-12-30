// Core authority and an exact pending-write cache for the existing Dim owner.
import { applyDimIntent, decodeDimming, dimmingKey, freshDimming } from './dim-choices.mjs';
import { checkedView, scopedChangesPage, readFailure } from './freshness.mjs';
import { openDimJournal } from './dim-journal.mjs';
import { refreshesContent } from './live.mjs';

const copy = value => structuredClone(value);
const equal = (a,b) => a === b || Boolean(a && b && typeof a === 'object' && typeof b === 'object' &&
  Array.isArray(a) === Array.isArray(b) && Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every(key=>Object.hasOwn(b,key) && equal(a[key],b[key])));
const revision = n => Number.isSafeInteger(n) && n >= 0;
const diagnostic = words => Object.assign(Error(words), { code: 'DIM_CONFIRMATION_UNKNOWN' });
const RETRY_BACKOFF = [100, 200, 400];
const TRAILING_READ_RETRY = 3000;
export const dimCacheKey = (instance, actor, authority, version = 2) =>
  `aim-next.rail-dimming.core.v${version}:${JSON.stringify([instance, actor, authority?.authority_id, authority?.authority_epoch])}`;

export class DimmingSync {
  constructor({ choices, storage = choices.storage, journalFactory = openDimJournal, visible = () => true, editWindowMs = 0,
    timers = {setTimeout:(fn,ms)=>setTimeout(fn,ms),clearTimeout:id=>clearTimeout(id)}, changed = () => {}, id = () => crypto.randomUUID() }) {
    Object.assign(this, { choices, storage, journalFactory, visible, editWindowMs, timers, changed, id }); this.epoch = 0; this.key = null; this.retryTimer=null; this.failures=0;
  }
  get pending() { return this.prepared?.[0] ?? null; }
  connect({ api, bootstrap, live = null, railReadOrder = null, newPersonMarker = null, outlineActorCheckpoint = null, outcomeChanges = null }) {
    const { instance_id, actor, authority } = bootstrap;
    const key = JSON.stringify([instance_id, actor, authority?.authority_id, authority?.authority_epoch]);
    this.api = api; this.railReadOrder = railReadOrder; this.liveOff?.();
    if (this.key !== key) {
      if(this.retryTimer!==null)this.timers.clearTimeout(this.retryTimer);this.retryTimer=null;this.failures=0;
      this.journal?.close(); this.journal = null; this.journalReady = null; this.journalError = null;
      this.epoch++; this.key = key; this.bootstrap = bootstrap; this.limit = bootstrap.limits?.rail_dim_choices;
      this.choices.limit = Number.isSafeInteger(this.limit) && this.limit > 0 ? this.limit : 0;
      this.choices.bind(instance_id, actor);
      this.cacheKey = dimCacheKey(instance_id, actor, authority);
      this.legacyCacheKey = dimCacheKey(instance_id, actor, authority, 1);
      this.confirmed = null; this.intents = []; this.prepared = [];
      this.legacyKey = dimmingKey(instance_id, actor); this.legacy = null; this.cursor = null;
      // Only a new outcome binding can start here. Its checked actor cursor
      // predates this first Dim read. A retained owner keeps its own window.
      this.openingCursor = outcomeChanges && outlineActorCheckpoint ? copy(outlineActorCheckpoint) : null;
      this.siblingRevision = 0; this.initialized = false; this.error = null; this.cacheKept = true; this.presented = null;
      try { const raw = this.storage?.getItem(this.legacyKey); if (raw) this.legacy = decodeDimming(raw); } catch { /* No valid legacy import. */ }
      this.newPersonMarker = newPersonMarker;
      this.restore(); this.task = null; this.queuedWake = null;
      this.choices.syncEdit = action => {
        this.intents.push({ id: this.id(), action: copy(action) }); this.error = null; this.transientError=false;
        if(this.retryTimer!==null)this.timers.clearTimeout(this.retryTimer);this.retryTimer=null;this.failures=0;
        this.persist(); this.paint(); this.wake();
      };
      this.paint();
    }
    this.liveOff = live?.listen(event => {
      if (this.visible() && refreshesContent(event)) this.wakeBehindRail();
    }) ?? null;
    return this.wake();
  }
  disconnect() { this.epoch++;if(this.retryTimer!==null)this.timers.clearTimeout(this.retryTimer);this.retryTimer=null; this.journal?.close(); this.journal = null; this.liveOff?.(); this.liveOff = null; this.choices.syncEdit = null; this.key = null; this.queuedWake = null; }
  restore() {
    try {
      const raw = this.storage?.getItem(this.cacheKey) ?? this.storage?.getItem(this.legacyCacheKey);
      if (raw) {
        const cached = JSON.parse(raw);
        if (cached?.version !== 1) throw diagnostic('Invalid Dim cache');
        if (cached.confirmed !== null) this.accept(cached.confirmed);
      }
    } catch { this.cacheKept = false; }
  }
  snapshot() { return copy({version:1,confirmed:this.confirmed,intents:this.intents,prepared:this.prepared}); }
  validValue(value) { return decodeDimming(JSON.stringify(value), this.limit); }
  checkSnapshot(cache) {
    if (cache?.version !== 1 || !Array.isArray(cache.intents) || !Array.isArray(cache.prepared)) throw diagnostic('Invalid Dim cache');
    if (cache.confirmed !== null) {
      if (!revision(cache.confirmed?.dim_revision)) throw diagnostic('Invalid Dim revision');
      this.validValue(cache.confirmed.value);
    }
    for (const entry of cache.intents)
      if (typeof entry?.id !== 'string' || !entry.id || !this.apply(freshDimming(), entry.action, 0)) throw diagnostic('Invalid cached Dim edit');
    for (const pending of cache.prepared) {
      const e = pending?.envelope;
      if (!e || e.v !== 1 || e.instance_id !== this.bootstrap.instance_id || e.kind !== 'rail.dimming_set' ||
          typeof e.operation_id !== 'string' || !e.operation_id || !equal(e.target,{}) || !revision(e.expected?.dim_revision) ||
          !equal(e.expected?.authority,{authority_id:this.bootstrap.authority.authority_id,authority_epoch:this.bootstrap.authority.authority_epoch}) ||
          !Array.isArray(pending.ids) || !pending.ids.length || new Set(pending.ids).size !== pending.ids.length ||
          !pending.ids.every(id=>cache.intents.some(x=>x.id===id))) throw diagnostic('Invalid pending Dim save');
      this.validValue(e.args?.value);
    }
  }
  mergeRecovered(snapshots) {
    const entries = new Map(), prepared = new Map();
    for (const cache of [...snapshots,this.snapshot()]) {
      this.checkSnapshot(cache);
      for (const entry of cache.intents) {
        if (entries.has(entry.id) && !equal(entries.get(entry.id),entry)) throw diagnostic('A cached Dim edit identity disagrees.');
        entries.set(entry.id,copy(entry));
      }
      for (const pending of cache.prepared) {
        const e = pending?.envelope;
        if (prepared.has(e.operation_id) && !equal(prepared.get(e.operation_id),pending)) throw diagnostic('A pending Dim operation identity disagrees.');
        prepared.set(e.operation_id,copy(pending));
      }
      if (cache.confirmed) this.accept(cache.confirmed);
    }
    this.intents = [...entries.values()]; this.prepared = [...prepared.values()];
  }
  async prepareJournal(epoch) {
    if (this.journal || this.journalReady) return this.journalReady;
    const task = Promise.resolve().then(()=>this.journalFactory({storage:this.storage,
      scope:this.key,id:this.id,validate:cache=>this.checkSnapshot(cache)})).then(journal=>{
      if (epoch !== this.epoch) { journal.close(); return; }
      try {
        this.mergeRecovered(journal.recovered);
        journal.completeRecovery(this.snapshot()); this.journal = journal; this.journalError = null;
      } catch (error) { journal.close(); throw error; }
    }).catch(error=>{if(epoch===this.epoch){this.journalError=error.message;this.cacheKept=false;}})
      .finally(()=>{if(this.journalReady===task)this.journalReady=null;});
    this.journalReady = task; return task;
  }
  persist() {
    let pendingKept = false;
    try {
      if (!this.journal) throw Error(this.journalError ?? 'Pending Dim changes are not yet kept.');
      this.journal.save(this.snapshot()); pendingKept = true; this.journalError = null;
    } catch (error) { this.journalError = error.message; }
    this.cacheKept = pendingKept;
    try {
      if (!this.storage) throw Error('No cache');
      let prior=null;try{prior=JSON.parse(this.storage.getItem(this.cacheKey)??'null')?.confirmed;}catch{ /* Replace only the confirmed cache, never journals. */ }
      if (this.confirmed?.value.version === 2 && (!revision(prior?.dim_revision) || prior.dim_revision <= this.confirmed.dim_revision))
        this.storage.setItem(this.cacheKey,JSON.stringify({version:1,confirmed:this.confirmed}));
    }
    catch { this.cacheKept = false; }
    return pendingKept;
  }
  apply(value, action, rev) {
    if (action?.kind === 'import') return rev === 0 ? this.validValue(action.value) : value;
    return applyDimIntent(value, action, this.limit);
  }
  projected() {
    const confirmed = this.confirmed?.value;
    let value = confirmed?.version === 1 ? this.validValue(confirmed) : copy(confirmed ?? this.legacy ?? freshDimming());
    for (const entry of this.intents) {
      const next = this.apply(value,entry.action,this.confirmed?.dim_revision ?? 0);
      if (!next) throw diagnostic('These Dim edits exceed the view limit; the saved choice has not changed.');
      value = next;
    }
    return value;
  }
  paint() {
    try { this.choices.value = this.projected(); }
    catch (error) { this.error = error.message; }
    this.choices.kept = Boolean(this.confirmed && !this.intents.length && !this.pending);
    this.status = this.error ?? (this.intents.length && this.journalError ? this.journalError : this.choices.kept ? 'Dim views are kept in Core on your devices' : 'Dim changes are not yet confirmed in Core');
    if (!this.cacheKept) this.status += '; this browser could not keep the offline copy';
    const presented = JSON.stringify([this.choices.value,this.choices.kept,this.status,Boolean(this.pending)]);
    if (presented !== this.presented) { this.presented = presented; this.changed(); }
  }
  accept(answer) {
    if (!revision(answer?.dim_revision)) throw diagnostic('The Dim revision could not be confirmed.');
    this.validValue(answer.value);
    const previous = this.confirmed;
    if (!previous || answer.dim_revision > previous.dim_revision ||
        answer.dim_revision === previous.dim_revision && answer.value.version >= previous.value.version) {
      this.confirmed = { value: copy(answer.value), dim_revision: answer.dim_revision };
    }
  }
  retireStartupPreferences() {
    this.legacy = null;
    try { this.storage?.removeItem(this.legacyKey); } catch { /* Core already wins; a later read can retry retirement. */ }
    if (this.newPersonMarker) {
      try {
        this.storage?.removeItem(this.newPersonMarker);
        this.newPersonMarker = null;
      } catch { /* A later start can retire it once Core confirms the saved preference. */ }
    }
  }
  wakeBehindRail() {
    if (this.awaitingActivity) return Promise.resolve();
    if (!this.railReadOrder) return this.wake();
    if (this.queuedWake) return this.queuedWake;
    const epoch = this.epoch;
    const queued = this.railReadOrder.defer(() => {
      if (this.queuedWake === queued) this.queuedWake = null;
      if (epoch === this.epoch && this.visible() && !this.awaitingActivity) return this.wake();
    });
    this.queuedWake = queued;
    return queued;
  }
  async readCurrent(epoch, {candidate = null, notify = true} = {}) {
    const args = candidate ? {version:2,candidate} : {version:2};
    const answer = checkedView(await this.api.view('rail_dimming',args,{readClass:'background'}),this.bootstrap.instance_id);
    if (epoch !== this.epoch) return;
    this.accept(answer);
    if (answer.dim_revision > 0) {
      this.retireStartupPreferences();
      if (!this.pending) this.intents = this.intents.filter(x=>x.action.kind!=='import');
    }
    this.persist(); if (notify) this.paint();
    return answer;
  }
  async changes(input, epoch) {
    const scope = {kind:'actor',id:this.bootstrap.actor};
    const pages = input?.kind === 'checkpoint' && this.api.live?.changePages
      ? await this.api.live.changePages([{ scope, cursor: input }]) : null;
    if (epoch !== this.epoch) return null;
    const answer = pages?.(input) ?? await this.api.view('changes',{scope,limit:50,...(input?{cursor:input}:{})},{readClass:'background'});
    if (epoch !== this.epoch) return null;
    return scopedChangesPage(answer,this.bootstrap,scope,input);
  }
  savedElsewhere(key, raw) {
    // A confirmed sibling save can arrive while live wakes are suspended.
    // The revision is only a hint. Read the change and value through Core.
    if (!this.key || key !== this.cacheKey || this.visible()) return;
    let rev;
    try { rev = JSON.parse(raw)?.confirmed?.dim_revision; } catch { return; }
    if (!revision(rev) || rev <= (this.confirmed?.dim_revision ?? 0)) return;
    // Do not retry or replace an uncertain save. Check again after settlement,
    // even when this hint arrived before the previous command's receipt.
    this.siblingRevision = Math.max(this.siblingRevision, rev);
    if (this.initialized && !this.pending && !this.intents.length && !this.awaitingActivity) return this.wake();
  }
  get awaitingActivity() { return this.failures > RETRY_BACKOFF.length; }
  activate() { return this.awaitingActivity ? this.wake() : this.retry(); }
  readSettled() {
    if (this.transientError) { this.error = null; this.transientError = false; }
    this.failures = 0;
  }
  scheduleRetry(epoch) {
    const trailing = this.failures === RETRY_BACKOFF.length && !this.pending && !this.intents.length;
    const delay = trailing ? TRAILING_READ_RETRY : RETRY_BACKOFF[this.failures];
    if (delay === undefined) return;
    ++this.failures;
    const timer = this.timers.setTimeout(() => {
      if (epoch !== this.epoch || this.retryTimer !== timer) return;
      this.retryTimer = null;
      if (this.visible()) this.wake();
    }, delay);
    this.retryTimer = timer;
  }
  wake() {
    this.again = true;
    if(this.retryTimer!==null)return Promise.resolve();
    if (this.task) return this.task;
    const epoch = this.epoch;
    const task = Promise.resolve().then(()=>this.drain(epoch)).catch(error=>{
      if (epoch === this.epoch) {
        this.again = false; this.error = error.message || 'Dim save is unconfirmed; retry when connected.';
        this.transientError=readFailure(error).kind==='retry';this.persist();this.paint();
        // The short backoff also covers uncertain writes with their original
        // operation ID. Only reads get a trailing attempt before activity.
        if(this.transientError)this.scheduleRetry(epoch);
      }
    }).finally(()=>{ if (this.task === task) { this.task = null; if (this.again && epoch === this.epoch) this.wake(); } });
    this.task = task; return task;
  }
  retry() { this.error = null; this.transientError=false;this.failures=0;if(this.retryTimer!==null)this.timers.clearTimeout(this.retryTimer);this.retryTimer=null;return this.wake(); }
  async idle() { while (this.task) await this.task; }
  async drain(epoch) {
    let conflicts = 0;
    if (!Number.isSafeInteger(this.limit) || this.limit < 1) throw diagnostic('The Core Dim choice limit is unavailable.');
    await this.prepareJournal(epoch); if(epoch!==this.epoch)return;
    while (this.again && epoch === this.epoch) {
      this.again = false;
      if (!this.initialized) {
        const start = this.openingCursor;
        this.openingCursor = null;
        const baseline = start ? { checkpoint: start } : await this.changes(null,epoch);
        if (epoch !== this.epoch) return;
        this.cursor = copy(baseline.checkpoint);
        const candidate = this.pending ? null : this.intents.find(x=>x.action.kind==='import')?.action.value ?? this.legacy;
        const answer = await this.readCurrent(epoch,{candidate,notify:false}); if (epoch !== this.epoch) return;
        const firstDim = this.newPersonMarker && !candidate && !this.intents.length && answer.dim_revision === 0
          ? applyDimIntent(answer.value, { kind: 'select', selected: 1 }, this.limit) : null;
        if (!this.pending && answer.dim_revision === 0 && (candidate || firstDim)) {
          // Both defaults and legacy imports defer to any explicit Core revision.
          const filtered = candidate ? this.validValue(answer.candidate) : firstDim;
          this.intents = this.intents.filter(x=>x.action.kind!=='import');
          this.intents.unshift({id:this.id(),action:{kind:'import',value:copy(filtered)}}); this.legacy = null; this.persist();
        }
        this.initialized = true;
        this.readSettled();
      } else if(!this.pending&&!this.intents.length) {
        this.siblingRevision = 0;
        let input = this.cursor, changed = false, page;
        do {
          page = await this.changes(input,epoch); if (epoch !== this.epoch) return;
          changed ||= page.items.some(x=>x.resource_kind==='rail_dimming' && x.resource_id===this.bootstrap.actor && x.version>(this.confirmed?.dim_revision??0) || ['workspace','participation'].includes(x.resource_kind));
          input = page.continuation;
        } while (page.has_more);
        if (changed) await this.readCurrent(epoch);
        if (epoch !== this.epoch) return;
        this.cursor = copy(page.checkpoint);
        this.readSettled();
      }
      if (!this.pending && this.intents.length) {
        // Local edits are already painted and journaled. Collect a rapid pair
        // before making an immutable request that other windows can observe.
        if (this.editWindowMs && this.visible() && this.intents[0].action.kind !== 'import') {
          await new Promise(done => this.timers.setTimeout(done, this.editWindowMs));
          if (epoch !== this.epoch) return;
        }
        this.prepared.push({ ids:this.intents.map(x=>x.id), envelope:{v:1,instance_id:this.bootstrap.instance_id,operation_id:this.id(),
          kind:'rail.dimming_set',target:{},expected:{dim_revision:this.confirmed.dim_revision,authority:{authority_id:this.bootstrap.authority.authority_id,authority_epoch:this.bootstrap.authority.authority_epoch}},
          args:{value:this.projected()}} });
      }
      if (!this.pending) {
        if (this.siblingRevision > this.confirmed.dim_revision) this.again = true;
        this.paint(); continue;
      }
      if (!this.persist()) throw diagnostic(this.journalError ?? 'Pending Dim changes could not be kept; retry before saving.');
      const pending = copy(this.pending), envelope = copy(pending.envelope);
      const receipt = await this.api.command(envelope); if (epoch !== this.epoch) return;
      if (receipt?.instance_id !== envelope.instance_id || receipt.operation_id !== envelope.operation_id || receipt.kind !== envelope.kind)
        throw diagnostic('The Dim save could not be confirmed. Retry keeps its exact request.');
      if (!['committed','rejected'].includes(receipt.status) || receipt.status === 'rejected' &&
          (typeof receipt.error?.code !== 'string' || typeof receipt.error?.message !== 'string'))
        throw diagnostic('The Dim save outcome is unreadable. Retry keeps its exact request.');
      if (receipt.status === 'committed') {
        const r = receipt.result;
        if (receipt.recorded !== true || typeof r?.changed !== 'boolean' || !equal(r.value,envelope.args.value) ||
            r.dim_revision !== envelope.expected.dim_revision + Number(r.changed)) throw diagnostic('The Dim save receipt disagrees. Retry keeps its exact request.');
        if (r.value.version === 1) {
          // A retained v1 request must replay exactly. Its receipt has no
          // folder lists, so confirm the v2 state before applying later edits.
          await this.readCurrent(epoch, {notify:false});
          if (epoch !== this.epoch) return;
          if (this.confirmed.dim_revision < r.dim_revision) throw diagnostic('The saved Dim revision is not yet readable.');
        } else this.accept(r);
        const ids=new Set(pending.ids); this.intents=this.intents.filter(x=>!ids.has(x.id)); this.prepared.shift(); this.error = null;
        if (r.dim_revision > 0) this.retireStartupPreferences();
      } else if (receipt.recorded === true || receipt.recorded === false && receipt.error.code === 'INVALID_ARGUMENT') {
        this.prepared.shift();
        if (receipt.error?.code === 'REVISION_CONFLICT') {
          await this.readCurrent(epoch); if (epoch !== this.epoch) return;
          if (++conflicts >= 3) throw diagnostic('Dim kept changing on another device; retry your retained edits.');
        } else {
          // A known refusal rolls back only its own batch, preserving newer edits.
          // Core validation can definitively refuse before writing a ledger row.
          const ids=new Set(pending.ids);this.intents=this.intents.filter(x=>!ids.has(x.id)); this.error = receipt.error?.message ?? 'This Dim change was not saved.';
          await this.readCurrent(epoch); if (epoch !== this.epoch) return;
        }
      } else throw diagnostic(receipt.error?.message ?? 'Dim save is unconfirmed; retry keeps its exact request.');
      this.persist(); this.paint();
      if (this.intents.length || this.siblingRevision > this.confirmed.dim_revision) this.again = true;
    }
  }
}
