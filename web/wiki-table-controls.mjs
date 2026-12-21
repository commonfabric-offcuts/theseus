import { wikiFactParts } from './wiki-fact-words.mjs';
import { PencilResearch } from './pencil-research.mjs';
import { routeHref } from './topic-navigation.mjs';
import { WikiProposed, proposalNotebookHref, proposalWords } from './wiki-proposed.mjs';

function node(doc, tag, className = '', text = '') {
  const element = doc.createElement(tag);
  element.textContent = text;
  element.className = className;
  return element;
}

function button(doc, text, use) {
  const element = node(doc, 'button', 'wiki-control', text);
  element.type = 'button';
  element.onclick = use;
  return element;
}

function researchForm(host, writing, table, current) {
  const doc = host.ownerDocument;
  const research = new PencilResearch({ api: writing.api, bootstrap: writing.bootstrap, workspaceId: writing.workspaceId, table,
    storage: () => doc.defaultView.sessionStorage });
  const form = node(doc, 'form', 'wiki-table-research-form');
  form.hidden = true;
  const label = node(doc, 'label', '', 'What would you like to research?');
  const input = node(doc, 'textarea');
  input.required = true;
  input.rows = 3;
  label.append(input);
  const actions = node(doc, 'div', 'wiki-table-actions');
  const status = node(doc, 'p', 'knowledge-status');
  status.setAttribute('role', 'status');
  const link = node(doc, 'a', 'knowledge-link', 'Open research ↗');
  link.hidden = true;
  const submit = node(doc, 'button', 'wiki-control', 'Send research');
  submit.type = 'submit';
  const done = result => {
    label.hidden = true;
    submit.hidden = true;
    link.href = routeHref({ kind: 'topic', id: result.topicId, message: result.dossierId });
    link.hidden = false;
    again.hidden = false;
    status.textContent = 'Research sent.';
  };
  const again = button(doc, 'New research', () => {
    const saved = research.pending;
    if (saved?.result) research.clear(saved.request.operation_id);
    input.value = '';
    showSaved();
    input.focus();
  });
  const close = button(doc, 'Close', () => {
    form.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.focus();
  });
  const showSaved = () => {
    status.textContent = '';
    label.hidden = submit.hidden = false;
    link.hidden = again.hidden = true;
    const saved = research.pending;
    if (saved?.result) return done(saved.result);
    if (saved) input.value = saved.request.args.query;
    input.readOnly = Boolean(saved);
    submit.textContent = saved ? 'Check request' : 'Send research';
  };
  const trigger = button(doc, '', () => {
    if (!current()) return;
    if (!form.hidden) return close.click();
    trigger.setAttribute('aria-expanded', 'true');
    form.hidden = false;
    try { showSaved(); }
    catch (error) { status.textContent = error.message; }
    (label.hidden ? link : input).focus();
  });
  trigger.setAttribute('aria-expanded', 'false');
  trigger.hidden = true;
  form.onsubmit = async event => {
    event.preventDefault();
    if (!current() || submit.disabled || !input.value.trim()) return;
    submit.disabled = input.readOnly = true;
    status.textContent = 'Sending research…';
    try {
      const result = await research.start(input.value.trim());
      if (current()) done(result);
    } catch (error) {
      if (current()) {
        input.readOnly = Boolean(research.recovery);
        submit.textContent = input.readOnly ? 'Check request' : 'Send research';
        status.textContent = error.message || 'Couldn’t start research.';
      }
    } finally {
      if (current()) submit.disabled = false;
    }
  };
  actions.append(submit, link, again, close);
  form.append(label, status, actions);
  host.append(trigger, form);
  return agent => {
    trigger.hidden = !agent;
    const text = agent ? '✦ Research with ' + agent.name + '…' : '';
    if (trigger.textContent !== text) trigger.textContent = text;
    if (!agent) {
      form.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
    }
  };
}

export function tableOptions(groups) {
  const options = new Map();
  for (const group of groups.values()) {
    for (const fact of group.facts) {
      const { page_id: page, new_page: proposed, subject_key: subjectKey } = fact;
      if (!page && !proposed) continue;
      const record = page && subjectKey !== undefined;
      const key = JSON.stringify(record ? ['record', page, fact.section, subjectKey]
        : page ? ['page', page] : ['new', proposed.name_key, proposed.kind]);
      if (!options.has(key)) {
        const title = record ? fact.subject.trim().replace(/\s+/gu, ' ') : fact.page_title || proposed?.name || fact.subject;
        options.set(key, { title, isNew: !page, facts: [] });
      }
      options.get(key).facts.push(fact);
    }
  }
  return options;
}

function sourceLink(doc, fact, topicId, openSource) {
  const source = fact.source;
  if (!source) return null;
  const notebookHref = proposalNotebookHref(fact);
  if (notebookHref) {
    const link = node(doc, 'a', 'knowledge-link', 'from this page ↗');
    link.href = notebookHref;
    return link;
  }
  if (source.kind === 'message' && fact.topic_id !== topicId) {
    const link = node(doc, 'a', 'knowledge-link', 'from this message ↗');
    link.href = routeHref({ kind: 'topic', id: fact.topic_id, message: source.ref });
    return link;
  }
  const control = button(doc, source.kind === 'message' ? 'from this message ↗' : 'source ↗',
    () => openSource(source, control));
  control.className = 'knowledge-link';
  return control;
}

function tableOfferPanel({ host, status, list, more, retryRead, retry, limit, add, agent, topicId, openSource }) {
  const doc = host.ownerDocument;
  const details = node(doc, 'details', 'wiki-table-offer');
  const summary = node(doc, 'summary');
  details.append(summary, status, list, more, retryRead, retry);
  host.replaceChildren(details);
  let options = new Map();
  let controls = [];
  return {
    paint(groups) {
      const focusKey = list.contains(doc.activeElement) ? doc.activeElement.dataset.offerOption : null;
      options = tableOptions(groups);
      controls = [];
      list.replaceChildren(...Array.from(options, ([key, option]) => {
        const row = node(doc, 'section', 'wiki-table-offer-option');
        const title = node(doc, 'h4', '', option.title);
        const values = node(doc, 'dl');
        for (const fact of option.facts) {
          const name = node(doc, 'dt', '', fact.field || fact.section || 'Fact');
          const value = node(doc, 'dd');
          value.append(...wikiFactParts(doc, proposalWords(fact, fact.value ?? fact.words)));
          if (fact.answers?.words) {
            const answer = node(doc, 'span', 'wiki-proposal-answer', 'Answers: ');
            answer.append(...wikiFactParts(doc, fact.answers.words));
            value.append(answer);
          }
          const source = sourceLink(doc, fact, topicId, openSource);
          if (source) value.append(' ', source);
          values.append(name, value);
        }
        const accept = button(doc, option.isNew ? 'Add option' : 'Record changes', () => add(option.facts, option.title));
        accept.dataset.offerOption = key;
        accept.setAttribute('aria-label', accept.textContent + ': ' + option.title);
        controls.push({ accept, option });
        row.append(title, values, accept);
        return row;
      }));
      controls.find(({ accept }) => accept.dataset.offerOption === focusKey)?.accept.focus({ preventScroll: true });
    },
    update(queue, pending, saving, feedback) {
      const factsLoaded = [...queue.groups.values()].reduce((count, group) => count + group.facts.length, 0);
      const changed = !queue.cursor && queue.count != null && factsLoaded !== queue.count;
      const count = queue.newPageCount ?? 0;
      const name = agent()?.name;
      const title = count ? `${name ? name + ' found' : 'Found'} ${count} more option${count === 1 ? '' : 's'} · Review`
        : 'Proposed Table changes · Review';
      if (summary.textContent !== title) summary.textContent = title;
      host.hidden = !options.size && !queue.cursor && !queue.error && !pending && !feedback;
      more.hidden = !queue.cursor;
      // A background read can be replaced by the reader's request for another page.
      more.disabled = Boolean(queue.loadingMore || pending);
      retryRead.hidden = !queue.error && !changed;
      retry.hidden = !pending || saving;
      const unavailable = Boolean(pending || queue.cursor || queue.error || changed);
      for (const { accept, option } of controls) {
        accept.disabled = unavailable || option.facts.length > limit || option.facts.some(fact => fact.available === false);
        accept.setAttribute('aria-description', option.facts.length > limit ? 'An option can include up to ' + limit + ' facts.' : '');
      }
      status.textContent = pending ? (saving ? 'Saving…' : 'The change was not confirmed. Retry the same request.')
        : queue.error || (changed ? 'The offer changed. Read it again.'
          : queue.cursor ? 'Read all proposals to add a complete option.' : feedback || '');
    },
  };
}

export function createControls({ before, after, wiki, page, section, writing, current, wikiCurrent, changed, ...proposals }) {
  let disposed = false;
  let agent = null;
  let opened = false;
  const active = () => !disposed && current();
  const table = { page_id: page.id, section };
  const showResearch = writing?.workspaceId && researchForm(before, writing, { wiki_id: wiki.id, ...table }, active);
  const offer = new WikiProposed({
    ...proposals, host: after, wikiId: wiki.id, topicId: wiki.topic_id, table, current: active, wikiCurrent, changed,
    countChanged: () => {},
    tablePanel: options => tableOfferPanel({ ...options, agent: () => agent, topicId: wiki.topic_id,
      openSource: proposals.openSource }),
  });
  return {
    update(answer, append) {
      agent = answer.research_agent;
      showResearch?.(agent);
      if (!opened) {
        opened = true;
        void offer.open();
      } else if (!append) void offer.refresh();
    },
    dispose() {
      disposed = true;
      offer.dispose();
    },
  };
}
