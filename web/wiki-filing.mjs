import { attemptOf } from './api.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';

const RECORD_LIMIT = 25;
const amount = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
// A closing sheet must leave an unconfirmed write recoverable on reopening.
const attempts = new Map();

export function openWikiFiling({ root, title, anchor, doneOnly, binding, current, read, send, changed, doc = document }) {
  const { instanceId, authority, actorId } = binding;
  const key = JSON.stringify([instanceId, actorId, authority.authority_id, authority.authority_epoch, root]);
  const el = (tag, props) => Object.assign(doc.createElement(tag), props);
  const dialog = el('dialog', { className: 'wiki-filing' });
  dialog.setAttribute('aria-label', 'File to wiki');
  const heading = el('h2', { textContent: 'File to wiki' });
  const status = el('p', { className: 'wiki-filing-status', textContent: 'Reading Wiki proposals…' });
  status.setAttribute('role', 'status');
  const wikiLabel = el('label', { className: 'wiki-filing-wiki', textContent: 'Wiki ', hidden: true });
  const picker = el('select');
  wikiLabel.append(picker);
  const moreWikis = el('button', { type: 'button', textContent: 'More Wikis', hidden: true });
  const list = el('div', { className: 'wiki-filing-facts' });
  const instruction = el('p', { className: 'wiki-filing-instruction', textContent: 'Nothing is filed until you tick it.', hidden: true });
  const more = el('button', { type: 'button', textContent: 'More facts', hidden: true });
  const record = el('button', { type: 'button', textContent: 'Record 0', hidden: true, disabled: true });
  const ask = el('button', { type: 'button', textContent: 'Ask the keeper to read it', hidden: true, disabled: true });
  const retry = el('button', { type: 'button', textContent: 'Retry', hidden: true });
  const cancel = el('button', { type: 'button', textContent: 'Close' });
  const actions = el('div', { className: 'wiki-filing-actions' });
  actions.append(cancel, retry, record, ask);
  dialog.append(heading, wikiLabel, moreWikis, status, instruction, list, more, actions);
  doc.body.append(dialog);
  const selected = new Map(), rendered = new Set(), wikis = new Map();
  let busy = false, wikisCursor = null, factsCursor = null;
  const active = () => dialog.open && current();
  const close = () => {
    if (!dialog.open) return;
    dialog.close();
    dialog.remove();
    if (anchor?.isConnected) anchor.focus({ preventScroll: true });
  };
  cancel.onclick = close;
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  const controls = () => {
    const locked = busy || attempts.has(key);
    picker.disabled = moreWikis.disabled = more.disabled = locked;
    record.textContent = `Record ${selected.size}`;
    record.disabled = locked || selected.size === 0;
    ask.disabled = locked || wikis.get(picker.value)?.can_ask !== true;
    for (const input of list.querySelectorAll('input')) {
      input.disabled = locked || !input.checked && selected.size === RECORD_LIMIT;
    }
  };
  const readPage = (name, args) => read(name, args).then(page => {
    if (page.dossier_id !== root || page.partial) throw Error('The Wiki proposals could not all be read. Try again.');
    return page;
  });
  const addFact = fact => {
    if (rendered.has(fact.fact_id)) return;
    rendered.add(fact.fact_id);
    const row = el('label', { className: 'wiki-filing-fact' });
    const checkbox = el('input', { type: 'checkbox' });
    const copy = el('span');
    const destination = fact.page_id
      ? [fact.page_title, fact.section].filter(Boolean).join(' › ')
      : 'NO PAGE YET';
    copy.append(el('span', { className: 'wiki-filing-destination', textContent: destination }),
      el('span', { className: 'wiki-filing-value', textContent: fact.words }));
    row.append(checkbox, copy);
    list.append(row);
    checkbox.onchange = () => {
      if (checkbox.checked) selected.set(fact.fact_id, { fact_id: fact.fact_id, fact_revision: fact.fact_revision });
      else selected.delete(fact.fact_id);
      controls();
    };
  };

  async function loadFacts(cursor = null) {
    const wikiId = picker.value;
    if (!wikiId) return;
    const page = await readPage('knowledge_proposed', { wiki_id: wikiId, dossier_id: root, include_named_pages: false, limit: RECORD_LIMIT,
      ...(cursor && { cursor }) });
    if (!active()) return;
    if (page.wiki_id !== wikiId) throw Error('The proposals belong to another Wiki.');
    const wiki = wikis.get(wikiId);
    const keeper = wiki.keeper_name;
    ask.textContent = keeper ? 'Ask ' + keeper + ' to read it' : 'Ask the keeper to read it';
    if (page.count) {
      const destinations = page.page_count
        ? ` for ${amount(page.page_count, 'page')}${page.unplaced_count ? ` · ${page.unplaced_count} without a page` : ''}`
        : ', none on a page yet';
      const morePages = page.has_named_pages ? ' · others need new pages' : '';
      status.textContent = `${keeper ? keeper + ' read ' : 'Facts waiting from '}${title}: ${amount(page.count, 'fact')}${destinations}${morePages}.`;
    } else if (page.has_named_pages) {
      status.textContent = "The facts waiting here need new pages, which File to wiki can't make yet.";
    } else {
      status.textContent = `Nothing from ${title} is waiting in ${wiki.name}.${wiki.can_ask ? '' : ' This wiki has no available keeper.'}`;
    }
    instruction.hidden = record.hidden = page.count === 0;
    ask.hidden = page.count !== 0 || page.has_named_pages || !wiki.can_ask;
    for (const group of page.groups) for (const fact of group.facts) addFact(fact);
    factsCursor = page.next_cursor;
    more.hidden = factsCursor === null;
  }

  async function loadWikis(cursor = null) {
    const page = await readPage('wiki_dossier_wikis', { message_id: root, done_only: doneOnly, include_named_pages: false,
      ...(cursor && { cursor }) });
    if (!active()) return;
    for (const wiki of page.items) {
      if (wikis.has(wiki.id)) continue;
      wikis.set(wiki.id, wiki);
      picker.append(el('option', { value: wiki.id, textContent: wiki.name }));
    }
    wikisCursor = page.next_cursor;
    moreWikis.hidden = wikisCursor === null;
    wikiLabel.hidden = picker.options.length < 2;
    if (cursor !== null) return;
    if (picker.options.length) await loadFacts();
    else status.textContent = doneOnly ? 'This Mark done offer has ended.' : 'No wiki in this outcome yet.';
  }

  const load = action => async () => {
    if (!active() || busy || attempts.has(key)) return;
    busy = true;
    retry.hidden = true;
    retry.textContent = 'Retry';
    controls();
    try { await action(); }
    catch (error) {
      if (!active()) return;
      status.textContent = error.message;
      retry.hidden = false;
      retry.onclick = load(action);
    } finally {
      busy = false;
      if (active()) controls();
    }
  };
  moreWikis.onclick = load(() => loadWikis(wikisCursor));
  more.onclick = load(() => loadFacts(factsCursor));
  picker.onchange = load(() => {
    selected.clear();
    rendered.clear();
    list.replaceChildren();
    more.hidden = instruction.hidden = record.hidden = ask.hidden = true;
    status.textContent = 'Reading Wiki proposals…';
    return loadFacts();
  });

  const command = (kind, target, args) => ({
    v: 1, instance_id: instanceId, operation_id: doc.defaultView.crypto.randomUUID(), kind, target,
    expected: { authority: { authority_id: authority.authority_id, authority_epoch: authority.authority_epoch } }, args,
  });
  const sendExact = async request => {
    let receipt;
    try { receipt = await send(request); }
    catch (error) { receipt = attemptOf(error)?.details; }
    return receipt?.instance_id === instanceId && receipt.operation_id === request.operation_id &&
      receipt.kind === request.kind ? receipt : null;
  };
  const filed = (request, receipt) => {
    const wikiId = request.target.wiki_id;
    const count = receipt.result.facts.length;
    const undoRequest = command('knowledge.record_undo', { wiki_id: wikiId, operation_id: request.operation_id }, {});
    const undo = async () => {
      if (!current()) return;
      const undone = await sendExact(undoRequest);
      if (!current()) return;
      if (undone?.status === 'committed') {
        changed();
        showDossierUndo(doc, `Returned ${amount(count, 'fact')} to Proposed`);
      } else if (undone?.recorded) {
        showDossierUndo(doc, undone.error?.message || 'Filing could not be undone.');
      } else {
        showDossierUndo(doc, 'Undo was not confirmed.', undo, undefined, 'Retry Undo');
      }
    };
    changed();
    showDossierUndo(doc, `Filed ${amount(count, 'fact')} from ${title}`, undo, undefined, 'Undo');
  };
  async function save() {
    const attempt = attempts.get(key);
    if (!active() || busy || !attempt) return;
    const { request } = attempt, filing = request.kind === 'knowledge.record_proposed';
    busy = true;
    retry.hidden = true;
    status.textContent = filing ? 'Recording facts…' : 'Asking the keeper…';
    controls();
    if (!attempt.receipt) {
      attempt.flight ??= sendExact(request).then(receipt => {
        if (receipt?.recorded || receipt?.status === 'committed') attempt.receipt = receipt;
        return receipt;
      }).finally(() => { attempt.flight = null; });
    }
    const receipt = attempt.receipt ?? await attempt.flight;
    busy = false;
    // A topic that retired during the write cannot present its result.
    // The next current sheet can claim the saved receipt without resending.
    if (!current()) return;
    if (attempts.get(key) !== attempt) {
      close();
      return;
    }
    if (receipt?.status === 'committed') {
      attempts.delete(key);
      close();
      if (filing) filed(request, receipt);
      else {
        changed();
        showDossierUndo(doc, `Asked ${receipt.result?.keeper_name || 'the keeper'} to read “${title}” · its facts will wait in Proposed`);
      }
      return;
    }
    if (receipt?.recorded) {
      attempts.delete(key);
      if (!active()) return;
      selected.clear();
      list.replaceChildren();
      rendered.clear();
      more.hidden = instruction.hidden = record.hidden = ask.hidden = true;
      status.textContent = receipt.error?.message || 'Theseus refused the filing action.';
      retry.textContent = 'Read again';
      retry.onclick = load(() => picker.value ? loadFacts() : loadWikis());
      retry.hidden = false;
    } else {
      if (!active()) return;
      offerRetry();
    }
    controls();
  }
  function offerRetry() {
    status.textContent = 'The Wiki action was not confirmed. Retry checks the same request.';
    retry.textContent = 'Retry';
    retry.onclick = save;
    retry.hidden = false;
  }
  const submit = (kind, target, args) => {
    if (!active() || busy || attempts.has(key)) return;
    attempts.set(key, { request: command(kind, target, args), flight: null });
    void save();
  };
  record.onclick = () => {
    if (selected.size) submit('knowledge.record_proposed', { wiki_id: picker.value }, { facts: [...selected.values()] });
  };
  ask.onclick = () => {
    if (wikis.get(picker.value)?.can_ask) submit('wiki.file_dossier', { wiki_id: picker.value, message_id: root }, {});
  };
  dialog.showModal();
  cancel.focus();
  const existing = attempts.get(key);
  if (existing?.receipt || existing?.flight) void save();
  else if (existing) offerRetry();
  else void load(() => loadWikis())();
  return { close, get open() { return dialog.open; } };
}
