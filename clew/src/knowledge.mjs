import { mountMentions } from './mentions.mjs';
import { writtenLink } from '../../web/links.mjs';
import { actorName } from '../../web/actor-names.mjs';
import { shownTime } from '../../web/times.mjs';
import { factDay, factText, knowledgeData, visibleLinks, webAddress, wikiRows } from './knowledge-data.mjs';
import { additions } from './knowledge-write.mjs';
import { attachmentToPin } from './pin-targets.mjs';

let stylesheet;
function loadStyle() {
  return stylesheet ??= new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('knowledge.css', import.meta.url).href;
    link.onload = resolve;
    link.onerror = () => { link.remove(); stylesheet = null; reject(Error('Knowledge styles unavailable.')); };
    document.head.append(link);
  });
}

function node(parent, tag, style, text = '') {
  const el = parent.ownerDocument.createElement(tag);
  if (style) el.className = style;
  el.textContent = text;
  parent.append(el);
  return el;
}
function button(parent, label, click) {
  const el = node(parent, 'button', '', label);
  el.type = 'button';
  el.onclick = click;
  return el;
}
function outside(parent, text, params) {
  const link = node(parent, 'a', '', text);
  link.href = '/?' + new URLSearchParams(params);
  link.target = '_blank';
  link.rel = 'noopener';
  link.title = 'Open in the full app';
  return link;
}

const nameOf = id => id && actorName(typeof id === 'string' ? { id } : id);
const action = { Page: 'New page', File: 'Add file', Link: 'Add link', Wiki: 'New wiki', Fact: 'Add a fact', Ask: 'Ask' };
const fields = {
  Page: [['title', 'Title'], ['body', 'Page text', 'textarea']],
  Wiki: [['name', 'Wiki name'], ['keeps', 'What it keeps (optional)', 'textarea']],
  File: [['file', 'File', 'file']], Link: [['url', 'Link', 'url'], ['title', 'Title']],
  Fact: [['field', 'Field'], ['words', 'Fact', 'textarea']], Ask: [['body', 'Question', 'textarea']],
};
const publish = { File: 'Post file to topic', Ask: 'Post question to topic' };

function addForm(parent, kind, preset, writes, finish, current, options) {
  const form = node(parent, 'form', 'knowledge-form');
  node(form, 'h2', '', preset.title || action[kind]);
  if (kind === 'Link') node(form, 'p', '', 'This link will be visible across the outcome.');
  const previous = writes.pending();
  const inputs = [];
  let mentions;
  function showFields(values = {}) {
    for (const [key, title, type] of fields[kind]) {
      const label = node(form, 'label', '', title);
      const input = node(label, type === 'textarea' ? 'textarea' : 'input');
      if (type && type !== 'textarea') input.type = type;
      if (type !== 'file') input.value = values[key] ?? '';
      input.name = key;
      input.required = key !== 'keeps';
      if (kind === 'Ask') {
        input.id = 'knowledge-question';
        label.htmlFor = input.id;
        form.append(input);
        mentions = mountMentions(input, options);
      }
      inputs.push(input);
    }
  }
  if (!previous) showFields();
  const buttons = node(form, 'div', 'knowledge-actions');
  const submit = node(buttons, 'button', '', previous ? 'Retry' : publish[kind] || 'Save');
  const cancel = button(buttons, previous ? 'Back' : 'Cancel', () => finish());
  const status = node(form, 'p', '', previous ? 'Check the earlier change before adding another.' : '');
  status.setAttribute('role', 'status');
  form.onsubmit = event => {
    event.preventDefault();
    return mentions ? mentions.whenChecked(save) : save();
  };
  async function save() {
    if (submit.disabled || !current()) return;
    const value = { ...preset }, values = {};
    for (const input of inputs) {
      if (!input.files) values[input.name] = input.value;
      value[input.name] = input.files ? input.files[0] : input.value.trim();
      if (input.required && !value[input.name]) return input.focus();
    }
    for (const input of inputs) input.disabled = true;
    submit.disabled = cancel.disabled = true;
    status.textContent = 'Saving…';
    let result;
    try { result = await writes.submit(kind, value, { preset, values }); }
    catch (error) {
      // A temporary identity check can interrupt a save. Keep Retry usable
      // when this same form is uncovered, but never update a retired one.
      if (!form.isConnected) return;
      const pending = !!writes.pending();
      // A reopened Retry has no fields until a confirmed refusal makes
      // editing safe. Restore the exact text, including untrimmed spaces.
      if (!pending && !inputs.length) {
        showFields(previous.draft.values);
        form.append(buttons, status);
        inputs[0].focus({ preventScroll: true });
      }
      for (const input of inputs) input.disabled = pending;
      submit.disabled = cancel.disabled = false;
      submit.textContent = pending ? 'Retry' : publish[kind] || 'Save';
      cancel.textContent = pending ? 'Back' : 'Cancel';
      status.textContent = pending ? 'Couldn’t confirm the change. Retry to check it.' : error.message;
      return;
    }
    if (current()) finish(result);
  }
  (inputs[0] ?? submit).focus({ preventScroll: true });
  return () => { if (!cancel.disabled) cancel.click(); };
}

function meter(parent, row, large = false) {
  const bar = node(parent, 'span', large ? 'wkbar big' : 'wkbar');
  bar.setAttribute('aria-hidden', 'true');
  node(bar, 'i').style.width = row.width + '%';
}

export async function openKnowledge(host, options) {
  const { signal, api, bootstrap, topicId, close, tabs, refresh } = options;
  const workspaceId = options.topic().workspace_id;
  const { actor, instance_id, authority: { authority_id, authority_epoch } } = bootstrap;
  const doc = host.ownerDocument;
  const get = id => doc.getElementById(id);
  const current = () => !signal.aborted && !api.peopleChecking && !get('clew').hidden &&
    get('clew').dataset.topic === topicId && workspaceId === options.topic().workspace_id &&
    actor === bootstrap.actor && instance_id === bootstrap.instance_id &&
    authority_id === bootstrap.authority.authority_id && authority_epoch === bootstrap.authority.authority_epoch;
  await loadStyle();
  if (!current()) throw Error('Visit ended.');
  const header = node(host, 'div', 'knowledge-heading');
  options.mountPhoneNav(header, close, signal);
  const path = node(header, 'div', 'knowledge-path');
  const title = node(header, 'h1');
  title.id = 'knowledge-topic-title';
  const summary = node(header, 'div', 'topic-summary');
  const holder = get('topic-views');
  holder.style.height = holder.getBoundingClientRect().height + 'px';
  header.append(tabs);
  // Keep keyboard navigation and scrollIntoView below the pinned controls.
  const size = new ResizeObserver(() => { host.style.scrollPaddingTop = header.offsetHeight + 'px'; });
  size.observe(header);
  signal.addEventListener('abort', () => size.disconnect(), { once: true });
  const feed = tabs.querySelector('.open-feed'), tab = tabs.querySelector('[data-knowledge]');
  feed.disabled = false;
  feed.removeAttribute('aria-current');
  feed.addEventListener('click', () => close(), { signal });
  tab.disabled = true;
  tab.setAttribute('aria-current', 'page');
  const main = node(host, 'div', 'knowledge-main');
  const status = node(main, 'div', 'knowledge-status');
  status.setAttribute('role', 'status');
  const index = node(main, 'div');
  const search = node(index, 'label', 'kfind');
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  const glass = doc.createElementNS(svg.namespaceURI, 'path');
  glass.setAttribute('d', 'M15 8.5a6.5 6.5 0 1 1-13 0a6.5 6.5 0 1 1 13 0M13 13l5 5');
  svg.append(glass);
  search.append(svg);
  const input = node(search, 'input');
  input.type = 'search';
  input.placeholder = 'Search pages, files, links and facts';
  input.setAttribute('aria-label', input.placeholder);
  const results = node(index, 'div');
  const detail = node(main, 'div', 'wkp');
  const editor = node(main, 'div');
  detail.hidden = editor.hidden = true;
  const writes = additions({ ...options, workspaceId }, current);
  let data, selected, returnTop, dismiss, generation = 0;
  const writable = () => !options.topic().archived && !options.topic().replaced_by;
  function reload() {
    const token = ++generation;
    const live = () => token === generation && current();
    data = knowledgeData({ ...options, workspaceId }, live, draw);
    draw();
  }
  function update() {
    if (!current()) return;
    path.textContent = get('topic-path').textContent;
    title.textContent = get('topic-title').textContent;
    summary.textContent = holder.querySelector('.topic-summary').textContent;
  }
  function back() {
    if (dismiss) dismiss();
    else if (selected) {
      const key = selected.key;
      selected = null;
      detail.hidden = true;
      detail.replaceChildren();
      index.hidden = false;
      draw();
      host.scrollTop = returnTop;
      ([...results.querySelectorAll('.wkr')].find(item => item.dataset.key === key) || input)
        .focus({ preventScroll: true });
    } else return false;
    return true;
  }
  function edit(kind, preset = {}) {
    if (dismiss || !current() || !writable()) return;
    const top = host.scrollTop;
    const previous = writes.pending();
    if (previous) {
      kind = previous.kind;
      preset = previous.draft.preset;
    }
    detail.hidden = index.hidden = true;
    editor.hidden = false;
    status.textContent = '';
    host.scrollTop = 0;
    const visit = new AbortController();
    dismiss = addForm(editor, kind, preset, writes, result => {
      visit.abort();
      dismiss = null;
      editor.hidden = true;
      editor.replaceChildren();
      if (result) {
        selected = null;
        detail.replaceChildren();
        input.value = '';
        status.textContent = publish[kind] ? 'Posted to the topic.' : 'Saved.';
        refresh();
        reload();
      } else {
        // Reads may have completed or a save may need confirmation while
        // the form was showing. Restore the latest list and its action.
        if (selected) drawFacts();
        else draw();
      }
      index.hidden = !!selected;
      detail.hidden = !selected;
      host.scrollTop = result ? 0 : top;
      const key = writes.pending() ? 'check' : 'add-' + kind;
      const opener = (selected ? detail : results).querySelector('[data-key="' + key + '"]');
      (result || !opener ? input : opener).focus({ preventScroll: !writes.pending() });
    }, current, { ...options, signal: AbortSignal.any([signal, visit.signal]) });
  }
  function add(parent, kind, short = false, preset = {}) {
    if (!writable()) return;
    const opener = button(parent, short ? kind : preset.title || action[kind], () => edit(kind, preset));
    opener.dataset.key = 'add-' + kind;
  }
  function checkEarlier(parent) {
    if (!writes.pending()) return;
    const row = node(parent, 'div', 'knowledge-recovery');
    const warning = node(row, 'span', '', 'Your last change may not have saved.');
    warning.id = parent === results ? 'knowledge-check-list' : 'knowledge-check-detail';
    const check = button(row, 'Check earlier change', () => edit());
    check.dataset.key = 'check';
    check.setAttribute('aria-describedby', warning.id);
  }
  function more(parent, list, label) {
    if (list.busy) node(parent, 'p', 'none', 'Loading ' + label + '…');
    else if (list.error || list.cursor != null) {
      const retry = list.error ? 'Couldn’t load ' + label + '. Retry' : 'More ' + label;
      button(parent, retry, () => { list.more(); draw(); }).className = 'knowledge-more';
    } else return false;
    return true;
  }
  async function source(item, control) {
    const ref = item.source;
    const id = ref.kind === 'message' ? ref.ref : ref.source_ref?.id;
    control.disabled = true;
    try {
      const answer = await data.read('source', { source_ref: { kind: 'message', id } });
      if (!control.isConnected || detail.hidden || !current()) return;
      if (answer.source_ref?.id !== id || answer.source_ref.kind !== 'message' || !answer.topic_id)
        throw Error('Source unavailable.');
      const url = new URL('/clew/?' + new URLSearchParams({ topic: answer.topic_id, message: id }), location.href);
      options.navigate(url.href);
    } catch {
      if (current() && control.isConnected) status.textContent = 'Couldn’t open this source. Try again.';
    } finally { control.disabled = false; }
  }
  function showFacts(wiki, page, row, key) {
    returnTop = host.scrollTop;
    selected = { key, wiki, page, name: row.name };
    detail.hidden = false;
    drawFacts();
    index.hidden = true;
    host.scrollTop = 0;
    detail.querySelector('.wkb').focus({ preventScroll: true });
  }
  function drawFacts() {
    const { wiki, page, name } = selected;
    const row = wikiRows(page, page.facts.items).find(item => item.name === name);
    selected.count = page.facts.items.length;
    selected.busy = page.facts.busy;
    detail.replaceChildren();
    button(detail, '‹ ' + wiki.name, back).className = 'wkb';
    node(detail, 'h2', '', row.name);
    if (row.caption) node(detail, 'p', '', row.caption);
    meter(detail, row, true);
    for (const item of row.items) {
      const ref = item.source;
      let fact;
      if (ref?.kind === 'message' || ref?.source_ref?.kind === 'message') {
        fact = button(detail, '', () => source(item, fact));
      } else if (ref?.kind === 'page') fact = outside(detail, '', { topic: topicId, page: ref.ref });
      else {
        fact = node(detail, 'div');
        fact.title = 'No message source available';
      }
      fact.className = 'wkf';
      node(fact, 'span', '', item.field || item.section || 'Fact');
      node(fact, 'b', '', factText(item));
      if (item.created_ms) {
        const day = node(fact, 'time', 'tm', factDay(item.created_ms));
        day.dateTime = new Date(item.created_ms).toISOString();
      }
    }
    more(detail, page.facts, 'facts');
    const actions = node(detail, 'div', 'knowledge-actions');
    checkEarlier(actions);
    if (page.topic_id === topicId) add(actions, 'Fact', false,
      { page: page.id, section: row.items[0].section || 'About', subject: row.name });
    const keeper = wiki.pages.info.wiki.keeper;
    if (keeper?.id && keeper.id !== actor) add(actions, 'Ask', false,
      { keeper: keeper.id, title: 'Ask ' + nameOf(keeper) });
  }
  async function download(item, control) {
    if (!current()) return;
    control.disabled = true;
    try {
      const { blob } = await api.media(instance_id, item.attachment, item.source_ref, { signal });
      if (!current() || !control.isConnected) return;
      const url = URL.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = url;
      a.download = item.attachment.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      if (current() && control.isConnected) status.textContent = 'Couldn’t download this file. Try again.';
    } finally { control.disabled = false; }
  }
  function draw() {
    if (dismiss || !current()) return;
    if (selected) {
      if (selected.page.facts.items.length !== selected.count || selected.busy !== selected.page.facts.busy) drawFacts();
      return;
    }
    const query = input.value.trim().toLocaleLowerCase();
    const match = (...words) => !query || words.some(word => String(word ?? '').toLocaleLowerCase().includes(query));
    const before = doc.activeElement;
    const previous = results.contains(before) ? before.dataset.key : null;
    results.replaceChildren();
    checkEarlier(results);
    let pending = false, count = 0;
    function footer(parent, list, label) {
      if (more(parent, list, label)) pending = true;
    }
    function heading(parent, label) {
      const heading = node(parent, 'div', 'vh');
      node(heading, 'h2', '', label);
      return heading;
    }
    for (const wiki of data.wikis.items) {
      const { pages } = wiki;
      const info = pages.info?.wiki;
      const keeper = nameOf(info?.keeper ?? wiki.keeper) || info?.keeper_name;
      const all = match(wiki.name, keeper, info?.keeps);
      const block = node(results, 'section', 'wk');
      outside(heading(block, wiki.name), 'More', { topic: topicId, wiki: wiki.id })
        .setAttribute('aria-label', 'More about ' + wiki.name);
      const text = ['Wiki', keeper && 'kept by ' + keeper, info?.last_run_ms && shownTime(info.last_run_ms)];
      node(block, 'p', 'wks', text.filter(Boolean).join(', '));
      let visible = all;
      for (const page of pages.items) {
        const rows = wikiRows(page, page.facts.items).filter(row => all || match(page.name, row.name) ||
          row.items.some(fact => match(fact.field, fact.section, fact.words, fact.value, fact.source?.label)));
        if (rows.length || all || match(page.name) || page.facts.error || page.facts.cursor != null) {
          visible = true;
          const label = node(block, 'h3');
          outside(label, page.name, { topic: topicId, wiki: wiki.id, page: page.id });
        }
        for (const row of rows) {
          const key = JSON.stringify([wiki.id, page.id, row.name]);
          const line = button(block, '', () => showFacts(wiki, page, row, key));
          line.className = 'wkr';
          line.dataset.key = key;
          const name = node(line, 'b', '', row.name);
          if (row.caption) node(name, 'small', '', row.caption);
          meter(line, row);
          node(line, 'em', '', row.label);
          if (row.note) node(line, 'small', '', row.note);
        }
        footer(block, page.facts, 'facts');
      }
      footer(block, pages, 'wiki pages');
      if (visible) count++;
      else if (!block.querySelector('.knowledge-more, .none')) block.remove();
    }
    footer(results, data.wikis, 'wikis');
    const missing = [];
    function section(kind, collection, style, cards, render, allowed = true) {
      if (cards.length) {
        const bar = heading(results, kind + 's');
        if (allowed) add(bar, kind);
        const grid = node(results, 'div', style);
        for (const card of cards) render(grid, card);
        count += cards.length;
      } else if (!query && allowed && !collection.busy && !collection.error && collection.cursor === null)
        missing.push(kind);
      footer(results, collection, kind.toLowerCase() + 's');
    }
    function pieceMenu(parent, label, title, pin) {
      if (!options.pinMenu) return;
      const menu = button(parent, '⋯', event => options.pinMenu(event.currentTarget, label, pin, () => current()));
      menu.className = 'pin-piece-menu';
      menu.setAttribute('aria-haspopup', 'menu');
      menu.setAttribute('aria-label', label + ' menu for ' + title);
      parent.dataset.pinKind = menu.dataset.pinKind = pin.kind;
    }
    section('Page', data.pages, 'kp', data.pages.items.filter(item => !item.withheld &&
      match(item.title, item.body, nameOf(item.author))), (grid, item) => {
      const piece = node(grid, 'div', 'knowledge-pin-piece');
      const card = outside(piece, '', { topic: topicId, page: item.id });
      card.dataset.key = item.id;
      const title = item.title || 'Untitled page';
      node(card, 'b', '', title);
      node(card, 'span', '', item.body + (item.preview ? '…' : ''));
      // Topic memory_items currently omits edited_ms. Never use topic activity in its place.
      const by = [nameOf(item.author), item.edited_ms && shownTime(item.edited_ms)].filter(Boolean).join(', ');
      node(card, 'small', '', [by, item.draft && 'Draft'].filter(Boolean).join(' · '));
      if (!item.draft && !item.deleted) pieceMenu(piece, 'Page', title, { kind: 'page', id: item.id });
    }, data.pages.info?.reader_may_write === true);
    section('File', data.files, 'kf', data.files.items.filter(item =>
      match(item.attachment.name, item.attachment.content_type, nameOf(item.author_id))), (grid, item) => {
      const file = item.attachment;
      const piece = node(grid, 'div', 'knowledge-pin-piece');
      const card = button(piece, '', () => download(item, card));
      card.className = 'knowledge-file';
      card.dataset.key = file.id;
      card.title = 'Download ' + file.name;
      node(card, 'i', '', file.name.match(/\.([a-z0-9]{1,7})$/i)?.[1].toUpperCase() || 'File');
      node(card, 'b', '', file.name);
      node(card, 'small', '', [nameOf(item.author_id), item.sent_ms && shownTime(item.sent_ms)].filter(Boolean).join(', '));
      if (item.topic_id === topicId && item.source_ref?.kind === 'message' && !file.removal) {
        const pin = attachmentToPin(item.source_ref.id, file);
        pieceMenu(piece, pin.kind === 'picture' ? 'Picture' : 'File', file.name, pin);
      }
    });
    if (data.saved.cursor === null) {
      const previews = data.links.items.filter(item => item.topic_first)
        .map(item => ({ ...item, title: item.topic_title || item.title,
          url: writtenLink(item.page_target || item.url)?.href }));
      const links = visibleLinks(previews, data.saved.items);
      section('Link', data.links, 'kl', links.filter(item =>
        match(item.title, item.url, nameOf(item.author_id || item.by))), (grid, item) => {
        const url = webAddress(item.url);
        if (!url) return;
        const card = node(grid, 'a');
        card.dataset.key = item.url;
        card.href = url.href;
        card.title = url.href;
        card.target = '_blank';
        card.rel = 'noopener noreferrer';
        node(card, 'b', '', item.title || item.url);
        node(card, 'span', '', url.hostname);
        const when = item.sent_ms ?? item.ms;
        if (when) node(card, 'small', 'tm', shownTime(when));
      }, data.saved.info.reader_may_write === true);
    } else footer(results, data.saved, 'saved links');
    if (!count && !pending) node(results, 'p', 'none', query ? 'Nothing here matches.' : 'Nothing is kept here yet.');
    if (!query && !data.wikis.items.length && data.wikis.info?.can_create) missing.push('Wiki');
    if (missing.length && writable()) {
      const line = node(results, 'div', 'kadd', 'Add');
      for (const kind of missing) add(line, kind, true);
    }
    if (previous) [...results.querySelectorAll('[data-key]')].find(item => item.dataset.key === previous)
      ?.focus({ preventScroll: true });
  }
  input.oninput = draw;
  update();
  host.hidden = false;
  host.scrollTop = 0;
  title.tabIndex = -1;
  title.focus({ preventScroll: true });
  reload();
  return { back, update, resume() { data.resume(); update(); draw(); } };
}
