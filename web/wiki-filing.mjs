import { attemptOf } from './api.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { newPageCount, newPageSuffix } from './wiki-proposal-count.mjs';

const RECORD_LIMIT = 25;
const amount = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
// A closing sheet must leave an unconfirmed write recoverable on reopening.
const attempts = new Map();

const filingKey = ({ instanceId, authority, actorId }, scope) =>
  JSON.stringify([instanceId, actorId, authority.authority_id, authority.authority_epoch, scope]);
const notesScope = ({ wikiId, pageId, task }) => [wikiId, pageId, Boolean(task)];

export function pendingNotesFiling(binding, notes) {
  return attempts.has(filingKey(binding, notesScope(notes)));
}

export function openWikiFiling({ root, title, anchor, doneOnly, notes, binding, current, read, send, changed, doc = document }) {
  const { instanceId, authority } = binding;
  const key = filingKey(binding, notes ? notesScope(notes) : root);
  const el = (tag, props) => Object.assign(doc.createElement(tag), props);
  const caption = notes ? (notes.task ? 'Tasks found in Notes' : 'Offer records') : 'File to wiki';
  const dialog = el('dialog', { className: 'wiki-filing' });
  dialog.setAttribute('aria-label', caption);
  const heading = el('h2', { textContent: caption });
  const status = el('p', { className: 'wiki-filing-status', textContent: 'Reading Wiki proposals…' });
  status.setAttribute('role', 'status');
  const wikiLabel = el('label', { className: 'wiki-filing-wiki', textContent: 'Wiki ', hidden: true });
  const picker = el('select');
  wikiLabel.append(picker);
  const moreWikis = el('button', { type: 'button', textContent: 'More Wikis', hidden: true });
  const list = el('div', { className: 'wiki-filing-facts' });
  const instruction = el('p', { className: 'wiki-filing-instruction', textContent: 'Nothing is filed until you tick it.', hidden: true });
  const more = el('button', { type: 'button', textContent: notes?.task ? 'More tasks' : 'More facts', hidden: true });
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
  const wikiId = () => notes?.wikiId ?? picker.value;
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
    let label = `Record ${selected.size}` + (notes ? '' : newPageSuffix(newPageCount(selected.values())));
    if (notes?.task) {
      const destinations = new Set([...selected.values()].map(fact =>
        [fact.page_id !== notes.pageId && (fact.page_title ?? fact.new_page?.name), fact.section].filter(Boolean).join(' › ')));
      const destination = destinations.size === 1 && [...destinations][0];
      label = 'Add ' + amount(selected.size, 'task') + (destination ? ' to ' + destination : '');
    }
    if (record.textContent !== label) record.textContent = label;
    record.disabled = locked || selected.size === 0;
    ask.disabled = locked || wikis.get(picker.value)?.can_ask !== true;
    for (const input of list.querySelectorAll('input')) {
      input.disabled = locked || !input.checked && selected.size === RECORD_LIMIT;
    }
  };
  const readPage = (name, args) => read(name, args).then(page => {
    const correctScope = notes ? page.notes_page_id === notes.pageId : page.dossier_id === root;
    if (!correctScope || page.partial) throw Error('The Wiki proposals could not all be read. Try again.');
    return page;
  });
  const addFact = fact => {
    if (rendered.has(fact.fact_id)) return;
    rendered.add(fact.fact_id);
    const row = el('label', { className: 'wiki-filing-fact' });
    const checkbox = el('input', { type: 'checkbox' });
    const copy = el('span');
    const newPage = fact.page_id == null ? fact.new_page : null;
    const destination = fact.page_id
      ? [fact.page_title, fact.section].filter(Boolean).join(' › ')
      : newPage ? ['NEW PAGE', fact.section].filter(Boolean).join(' › ') : 'NO PAGE YET';
    copy.append(el('span', { className: 'wiki-filing-destination', textContent: destination }));
    if (newPage) copy.append(el('span', { className: 'wiki-filing-page-name', textContent: newPage.name }));
    copy.append(el('span', { className: 'wiki-filing-value', textContent: fact.words }));
    if (fact.answers?.words) {
      copy.append(el('span', { className: 'wiki-filing-answer', textContent: 'Answers: ' + fact.answers.words }));
    }
    row.append(checkbox, copy);
    if (notes) {
      const entry = el('div', { className: 'wiki-notes-offer' });
      entry.append(row);
      if (notes.currentSource(fact) >= 0) {
        const jump = el('button', { type: 'button', textContent: 'from this line' });
        jump.onclick = () => {
          close();
          notes.highlight(fact);
        };
        entry.append(jump);
      } else {
        const source = notes.savedSource(fact);
        if (source) entry.append(source);
      }
      list.append(entry);
    } else list.append(row);
    checkbox.onchange = () => {
      if (checkbox.checked) selected.set(fact.fact_id, fact);
      else selected.delete(fact.fact_id);
      controls();
    };
  };

  async function loadFacts(cursor = null) {
    const wiki_id = wikiId();
    if (!wiki_id) return;
    const query = notes ? { notes_page_id: notes.pageId, task: Boolean(notes.task), ...(notes.task ? { include_labels: true } : {}) }
      : { dossier_id: root };
    const page = await readPage('knowledge_proposed', { wiki_id, ...query, limit: RECORD_LIMIT,
      ...(cursor && { cursor }) });
    if (!active()) return;
    if (page.wiki_id !== wiki_id) throw Error('The proposals belong to another Wiki.');
    const wiki = wikis.get(wiki_id);
    const keeper = wiki?.keeper_name;
    ask.textContent = keeper ? 'Ask ' + keeper + ' to read it' : 'Ask the keeper to read it';
    const available = notes?.task ? page.task_count : notes ? page.count - page.task_count : page.count;
    if (notes) {
      const notesKeeper = notes.keeperName() || 'The agent';
      const noun = notes.task ? 'task' : 'new fact';
      status.textContent = available ? `${notesKeeper} found ${amount(available, noun)} in these notes.`
        : notes.task ? 'No tasks offered from these notes yet.' : 'No records offered from these notes yet.';
    } else if (page.count) {
      const pageCount = page.page_count + page.new_page_count;
      const destinations = pageCount
        ? ` for ${amount(pageCount, 'page')}${page.unplaced_count ? ` · ${page.unplaced_count} without a page` : ''}`
        : ', none on a page yet';
      status.textContent = `${keeper ? keeper + ' read ' : 'Facts waiting from '}${title}: ${amount(page.count, 'fact')}${destinations}.`;
    } else {
      status.textContent = `Nothing from ${title} is waiting in ${wiki.name}.${wiki.can_ask ? '' : ' This wiki has no available keeper.'}`;
    }
    instruction.hidden = record.hidden = available === 0;
    ask.hidden = Boolean(notes) || page.count !== 0 || !wiki.can_ask;
    for (const group of page.groups) for (const fact of group.facts) addFact(fact);
    factsCursor = page.next_cursor;
    more.hidden = factsCursor === null;
  }

  async function loadWikis(cursor = null) {
    const page = await readPage('wiki_dossier_wikis', { message_id: root, done_only: doneOnly,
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
    const noun = notes?.task ? 'task' : 'fact';
    const undoRequest = command('knowledge.record_undo', { wiki_id: wikiId, operation_id: request.operation_id }, {});
    const undo = async () => {
      if (!current()) return;
      const undone = await sendExact(undoRequest);
      if (!current()) return;
      if (undone?.status === 'committed') {
        changed();
        showDossierUndo(doc, `Returned ${amount(count, noun)} to Proposed`, null, undefined, undefined, { tone: 'done' });
      } else if (undone?.recorded) {
        showDossierUndo(doc, undone.error?.message || 'Filing could not be undone.',
          null, undefined, undefined, { tone: 'trouble' });
      } else {
        showDossierUndo(doc, 'Undo was not confirmed.', undo, undefined, 'Retry Undo', { tone: 'trouble' });
      }
    };
    changed();
    showDossierUndo(doc, `${notes?.task ? 'Added' : 'Filed'} ${amount(count, noun)} from ${title}`, undo, undefined, 'Undo');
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
        showDossierUndo(doc, `Asked ${receipt.result?.keeper_name || 'the keeper'} to read “${title}” · its facts will wait in Proposed`,
          null, undefined, undefined, { tone: 'done' });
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
      retry.onclick = load(() => wikiId() ? loadFacts() : loadWikis());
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
    const facts = [...selected.values()].map(({ fact_id, fact_revision }) => ({ fact_id, fact_revision }));
    if (facts.length) submit('knowledge.record_proposed', { wiki_id: wikiId() }, { facts });
  };
  ask.onclick = () => {
    if (wikis.get(picker.value)?.can_ask) submit('wiki.file_dossier', { wiki_id: picker.value, message_id: root }, {});
  };
  dialog.showModal();
  cancel.focus();
  const existing = attempts.get(key);
  if (existing?.receipt || existing?.flight) void save();
  else if (existing) offerRetry();
  else if (notes?.task && notes.direct) {
    const { fact_id, fact_revision } = notes.direct;
    submit('knowledge.record_proposed', { wiki_id: wikiId() }, { facts: [{ fact_id, fact_revision }] });
  } else void load(() => notes ? loadFacts() : loadWikis())();
  return { close, get open() { return dialog.open; } };
}
