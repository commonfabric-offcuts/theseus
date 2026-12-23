export function createSentences({ host, page, section, wiki, pressHold, renderSentences, closeNames, readPage, unavailable,
  visibilityChanged, selectFacts }) {
  const doc = host.ownerDocument;
  const prose = doc.createElement('div');
  prose.className = 'wiki-section-prose wiki-table-sentences';
  const more = doc.createElement('button');
  more.textContent = 'More sentences';
  more.className = 'wiki-control';
  const status = doc.createElement('p');
  status.className = 'knowledge-status';
  status.setAttribute('role', 'status');
  more.type = 'button';
  host.hidden = true;
  host.append(prose, status, more);
  let request, cursor, signature;
  let facts = [];
  let pages = 0, wanted = 1;
  let records, disposed = false;
  const scope = { wiki_id: wiki.id, page_id: page.id, section };
  // Research Home shares this read with the comment deadline and needs
  // facts on any subject, including fields outside the visible columns.
  if (selectFacts) scope.limit = 100;

  function paint() {
    const items = selectFacts ? selectFacts(facts) : facts;
    const nextSignature = JSON.stringify(items.map(({ fact_id, fact_revision, names }) => [fact_id, fact_revision, names]));
    if (signature !== nextSignature) {
      const focus = prose.contains(doc.activeElement) ? doc.activeElement.dataset.factId : null;
      closeNames();
      prose.replaceChildren();
      renderSentences(prose, items);
      prose.hidden = !items.length;
      if (focus) [...prose.querySelectorAll('[data-fact-id]')].find(button => button.dataset.factId === focus)
        ?.focus({ preventScroll: true });
      signature = nextSignature;
    }
    host.hidden = !items.length && !cursor && !status.textContent;
    visibilityChanged?.(!host.hidden);
  }

  async function load(append, read = readPage) {
    const ticket = request = {};
    const allowed = () => !disposed && host.isConnected && request === ticket;
    if (!allowed()) return;
    if (append) {
      wanted = pages + 1;
      more.disabled = true;
    }
    try {
      const items = append ? [...facts] : [];
      const limit = append ? 1 : wanted;
      let next = append ? cursor : null;
      let loaded = 0;
      do {
        // A record table already displays facts for its row subjects. A
        // page table links to other pages, so include every direct section fact.
        const answer = await read({ ...scope, ...(records && { page_subject: true }), ...(next && { cursor: next }) }, allowed);
        if (!allowed()) return;
        if (answer.page.id !== page.id) throw Error('The sentences belong to a different page.');
        items.push(...answer.items);
        next = answer.next_cursor;
        loaded += 1;
      } while (next && loaded < limit);
      while (pressHold?.within(host)) {
        await pressHold.over();
        if (!allowed()) return;
      }
      cursor = next;
      facts = items;
      pages = append ? pages + loaded : loaded;
      wanted = pages;
      status.textContent = '';
      more.textContent = 'More sentences';
      more.hidden = !cursor;
      more.onclick = () => load(true);
      paint();
      // Research pages can check the deadline from this same unfiltered prefix.
      if (!records) return { page, items, next_cursor: next };
    } catch (error) {
      if (!allowed()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        unavailable();
        return;
      }
      host.hidden = false;
      visibilityChanged?.(true);
      status.textContent = 'Couldn’t load the page sentences.';
      more.textContent = 'Retry';
      more.hidden = false;
      more.onclick = () => load(append);
    } finally {
      if (allowed()) more.disabled = false;
    }
  }

  return {
    update(answer, append, backgroundRead) {
      const nextRecords = !selectFacts && answer.view.rows === 'records';
      if (records !== undefined && records !== nextRecords) {
        host.hidden = true;
        request = cursor = signature = null;
        facts = [];
        pages = 0;
        wanted = 1;
        closeNames();
        prose.replaceChildren();
        status.textContent = '';
        more.hidden = true;
      }
      records = nextRecords;
      if (!append) {
        more.hidden = !cursor;
        const read = backgroundRead && (args => backgroundRead('knowledge_page', args));
        return load(false, read ?? readPage);
      }
      // Newly loaded rows may now represent facts from the prose prefix.
      if (selectFacts) paint();
    },
    dispose() {
      disposed = true;
      closeNames();
    },
  };
}
