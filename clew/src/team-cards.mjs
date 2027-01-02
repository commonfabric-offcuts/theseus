function loadStyle(doc, href, signal) {
  return new Promise((resolve, reject) => {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.onload = resolve;
    link.onerror = () => reject(new Error('Team card styles could not open.'));
    signal.addEventListener('abort', () => {
      link.remove();
      reject(signal.reason);
    }, { once: true });
    doc.head.append(link);
  });
}

// Load today's renderer at the build confirmed by the current reader. Clew
// owns the visit, scroll position, actions and palette around those cards.
export async function openTeamCards(host, options) {
  const { api, bootstrap, topicId, workspace, signal, checkedView, showForYou,
    openMessage, close, backFocus, actionCurrent, fullAppPath } = options;
  const doc = host.ownerDocument;
  const current = () => !signal.aborted && !api.signedOut && !api.peopleChecking && actionCurrent();
  if (!/^[a-f0-9]+$/.test(bootstrap.build)) throw new Error('Team build could not be confirmed.');
  const base = '/b/' + bootstrap.build + '/';
  const [{ TeamPage }, { TeamCardViews, cardActivity, cardDuration }, { routeHref }, { AskChoices, configureAskChoices },
    { Reactions }, { configureCoverAnswers }, { stateLabel, waitsOn }, { timeNode }] = await Promise.all([
    import(base + 'team-page.mjs'),
    import(base + 'team-agent-cards.js'),
    import(base + 'topic-navigation.mjs'),
    import(base + 'ask-choice-controls.mjs'),
    import(base + 'reactions.mjs'),
    import(base + 'cover-answers.mjs'),
    import(base + 'topic-state.mjs'),
    import(base + 'times.mjs'),
    loadStyle(doc, base + 'team-page.css', signal),
    loadStyle(doc, new URL('./team-cards.css', import.meta.url), signal),
  ]);
  signal.throwIfAborted();
  if (!current()) throw new Error('Team is no longer open.');

  const request = async (name, args, readClass, initial = false) => {
    signal.throwIfAborted();
    const result = checkedView(await api.view(name, args, { signal, readClass,
      ...(initial && options.openingReadOptions) }), bootstrap.instance_id);
    signal.throwIfAborted();
    if (!current()) throw new Error('Team is no longer open.');
    return result;
  };
  async function read(name, args) {
    if (name !== 'workspace_team') return request(name, args, 'foreground');
    const roster = initial => request(name, { ...args, topic_id: topicId }, 'foreground', initial);
    const topic = initial => request('topic', { topic_id: topicId }, 'foreground', initial);
    const [header, answer] = !painted && opening
      ? await opening.read(async () => {
          const answer = await roster(true);
          return [await topic(true), answer];
        })
      : await Promise.all([topic(false), roster(false)]);
    if (header.topic.id !== topicId || answer.topic_id !== topicId ||
        header.topic.workspace_id !== workspace || answer.workspace_id !== workspace)
      throw new Error('Team topic could not be confirmed.');
    const participants = new Set(header.participants.map(person => person.actor_id));
    return { ...answer, items: answer.items.filter(row => row.kind !== 'person' && participants.has(row.actor_id)) };
  }
  function send(kind, target, args, expected = {}, operation_id = crypto.randomUUID()) {
    signal.throwIfAborted();
    if (!current()) throw new Error('Team is no longer open.');
    const { authority_id, authority_epoch } = bootstrap.authority;
    return api.command({ v: 1, instance_id: bootstrap.instance_id, operation_id, kind, target,
      expected: { ...expected, authority: { authority_id, authority_epoch } }, args });
  }
  // The shared Ask control takes its pencil from today's New message
  // button. Clew's shorter New control has words, so mount the same drawing
  // as a hidden source only while the cards are here.
  const pencilSource = doc.createElement('span');
  pencilSource.id = 'new-message';
  pencilSource.hidden = true;
  pencilSource.innerHTML = '<svg data-pencil-glyph viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" d="M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16z M13.5 6.5l4 4"/></svg>';
  const cardHost = doc.createElement('div');
  cardHost.className = 'clew-agent-cards topic-agents-page';
  const status = doc.createElement('p'), retry = doc.createElement('button');
  const retryLine = doc.createElement('div');
  retryLine.className = 'clew-team-opening-retry';
  status.setAttribute('role', 'status');
  retryLine.hidden = true;
  retry.type = 'button';
  retry.textContent = 'Retry';
  retry.onclick = () => {
    if (opening?.retry()) return;
    stopped = false;
    retryLine.hidden = true;
    void update();
  };
  retryLine.append(status, retry);
  host.replaceChildren(pencilSource, retryLine, cardHost);
  const opening = options.openingRetries?.(signal, value => {
    if (signal.aborted) return;
    status.textContent = value ? options.openingTeamWords : '';
    retryLine.hidden = !value;
    page.note.hidden = Boolean(value);
  });
  let painted = false, stopped = false;
  function openOriginal(target) {
    if (current()) doc.defaultView.open('/' + routeHref(target), '_blank', 'noopener,noreferrer');
  }
  const outputs = doc.createElement('section');
  outputs.className = 'agent-wheelhouse';
  outputs.setAttribute('aria-label', 'Team outputs');
  outputs.hidden = true;
  const showAll = doc.createElement('button');
  showAll.type = 'button';
  showAll.className = 'clew-activity-toggle';
  class ClewCardViews extends TeamCardViews {
    setWheelhouse(members, waiting, page) {
      super.setWheelhouse(members, waiting, page);
      const { root } = this.wheelhouse;
      outputs.hidden = root.hidden;
      root.style.setProperty('--team-count', members.length);
      showAll.hidden = members.length <= 6;
      if (showAll.hidden && showAll.getAttribute('aria-expanded') === 'true') expand(false);
    }

    register(page, row, entry) {
      const card = super.register(page, row, entry);
      const action = entry.buttons.get('coordinator');
      if (action && action.parentNode !== card) card.append(action);
      entry.status.classList.toggle('clew-card-wrote', cardActivity(row).label === 'Last wrote');
      return card;
    }

    paintLastWrote(view, now) {
      const { row, where, activity } = view;
      const last = row.last_recorded_act?.recorded_ms;
      const prefix = view.locationLink ? ', wrote ' : 'Wrote ';
      const wrote = Number.isFinite(last)
        ? prefix + (now - last < 60_000 ? 'just now' : cardDuration(last, now) + ' ago')
        : '';
      if (activity.textContent !== wrote) activity.textContent = wrote;
      if (!view.platform) {
        view.platform = doc.createElement('span');
        view.platform.className = 'clew-card-platform';
        where.append(view.platform);
      }
      const platform = row.kind === 'mac' ? "On Tony’s Mac" : 'Hosted';
      if (view.platform.textContent !== platform) view.platform.textContent = platform;
    }

    paintTopics(view, value) {
      const revision = view.revision;
      super.paintTopics(view, value);
      if (view.revision === revision || !value) return;
      for (const [index, item] of value.topics.entries()) {
        const row = view.topics.children[index];
        const link = row.querySelector('.agent-card-topic-link');
        if (!link || link.querySelector('.clew-card-topic-state')) continue;
        const status = doc.createElement('span');
        status.className = 'clew-card-topic-state';
        if (waitsOn(item).length || item.state && item.state !== 'active') {
          status.textContent = stateLabel(item, this.reader);
        } else if (item.work?.waits) status.textContent = 'Waiting on someone';
        const preview = link.querySelector('.agent-card-topic-preview');
        preview.before(status);
        const seen = item.work?.seen_ms;
        if (!preview.querySelector('time') && Number.isFinite(seen)) preview.append(timeNode(seen, doc));
      }
    }
  }
  const cards = new ClewCardViews({
    host: cardHost, workspace, reader: bootstrap.actor,
    read: (name, args) => request(name, args, 'background'),
    openPdf: (attachment, source) => api.openPdfPreview(bootstrap.instance_id, attachment, source, doc),
    readImage: async (attachment, source) => (await api.media(bootstrap.instance_id, attachment, source, { signal })).blob,
    messageActions: {
      topicId, current, openForYou: showForYou,
      reply: item => openMessage(item.topic_id, item.message_id, true),
      ask: actor => openOriginal({ kind: 'conversation', id: workspace, act: 'agent-ask', choice: actor }),
    },
    wheelhouse: true,
  });
  // Adapt only this Clew visit. The shared renderer retains the controls,
  // their answer handlers and the expanded state of previously mounted rows.
  const paintAsks = cards.messages.paintAsks.bind(cards.messages);
  cards.messages.paintAsks = (entry, value) => {
    const section = paintAsks(entry, value);
    if (!section) return section;
    const rows = new Map([...section.querySelectorAll('[data-agent-card-ask]')]
      .map(article => [article.dataset.agentCardAsk, article]));
    for (const item of value.asks_you.items) {
      const { wait } = item;
      const article = rows.get(wait.ask_id);
      const prompt = article?.querySelector('.agent-card-ask-words');
      if (!prompt) continue;
      const card = doc.createElement('div');
      card.className = 'clew-ask';
      options.paintAskWords(card, options.teamAskWords(item));
      prompt.replaceWith(card);
      const actions = article.querySelector('.agent-card-ask-actions');
      card.append(actions);
      const group = actions.querySelector('.ask-choice-group');
      if (!group) continue;
      group.setAttribute('aria-label', card.querySelector('.clew-ask-question')?.textContent || 'Choices');
      const buttons = [...group.querySelectorAll('button[data-option]')];
      options.showSuggested(buttons, buttons.findIndex(button => button.dataset.option === wait.default));
      if (group.querySelector('.clew-ask-alternatives')) {
        // Team's arrow keys otherwise follow the original option order,
        // including hidden choices, and skip the new disclosure button.
        group.addEventListener('keydown', event => {
          const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
          if (!step) return;
          const visible = [...group.querySelectorAll('button:not(:disabled, [hidden])')];
          const index = visible.indexOf(event.target);
          if (index < 0) return;
          event.preventDefault();
          event.stopPropagation();
          visible[(index + step + visible.length) % visible.length].focus();
        }, { capture: true });
      }
    }
    return section;
  };
  const page = new TeamPage({
    host: cardHost, workspace, read, send, bootstrap, cards, current, backHost: cardHost,
    reload: () => update(),
    topicAgents: {
      topicId, back: close, backFocus,
      openAgent: (row, { waiting } = {}) => openOriginal({
        kind: 'conversation', id: workspace, member: row.actor_id, ...(waiting && { wait: waiting }),
      }),
    },
    add: (actor_id, workspace_revision, operation) => send('workspace.member_set',
      { workspace_id: workspace }, { actor_id, present: true }, { workspace_revision }, operation),
  });
  // TeamPage already mounts activity above the cards. Move only the output
  // nodes, retaining the shared renderer’s handlers and live status.
  const chart = cards.wheelhouse;
  chart.root.classList.add('clew-team-activity');
  chart.root.setAttribute('aria-label', 'Team activity');
  outputs.append(chart.outputsNote.parentElement, chart.tiles, chart.emptyOutputs, chart.outputStatus);
  cardHost.append(outputs);
  chart.rows.id = 'clew-team-activity';
  showAll.setAttribute('aria-controls', chart.rows.id);
  chart.summary.parentElement.append(showAll);
  function expand(open) {
    if (!open) chart.clearTip();
    chart.rows.toggleAttribute('data-expanded', open);
    showAll.setAttribute('aria-expanded', String(open));
    showAll.textContent = open ? 'Show less' : 'Show all';
  }
  expand(false);
  showAll.onclick = () => expand(showAll.getAttribute('aria-expanded') !== 'true');
  if (page.coordinator?.notice) page.grid.after(page.coordinator.notice, page.coordinator.empty);

  const authority = () => bootstrap.authority;
  const refresh = () => { void update(); };
  const choices = new AskChoices({ api, instanceId: bootstrap.instance_id,
    human: bootstrap.actor_kind === 'human', authority, current, refresh });
  const reactions = new Reactions({ api, instanceId: bootstrap.instance_id, viewer: bootstrap.actor,
    doc, authority, current, recorded: refresh, resolved: refresh });
  configureAskChoices(() => choices);
  configureCoverAnswers(() => ({ reactions, changed: refresh }));

  let loading = false, waiting = false;
  async function update() {
    if (stopped || !current()) return;
    if (loading) { waiting = true; return; }
    loading = true;
    try {
      if (await page.load()) {
        painted = true;
        for (const { card, name, view, buttons, header, status } of cards.mounts.values()) {
          if (header.lastElementChild !== status && !status.contains(doc.activeElement)) header.append(status);
          const latest = card.querySelector('.agent-card-messages');
          if (latest && view?.where?.nextElementSibling !== latest) view?.where?.after(latest);
          const setup = buttons.get('more');
          if (setup?.textContent === '⚙') setup.textContent = 'Setup';
          const pill = card.querySelector('.agent-card-header .person-pill');
          if (pill) pill.dataset.initials = name.trim().split(/\s+/u).slice(0, 2)
            .map(word => Array.from(word)[0]).join('').toLocaleUpperCase();
        }
      } else if (!painted && opening && current()) {
        stopped = true;
        status.textContent = page.note.textContent;
        page.note.hidden = true;
        retryLine.hidden = false;
      }
    } finally {
      loading = false;
      if (waiting) { waiting = false; void update(); }
    }
  }
  // Shared cards emit links relative to today's page. Keep ordinary topic
  // links in Clew, and leave other destinations available beside the draft.
  cardHost.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    // File tiles with a preview own their click, even though their href is a source message.
    if (!link || link.target || link.onclick || event.defaultPrevented) return;
    const url = new URL(link.getAttribute('href'), doc.location.origin);
    if (url.origin !== doc.location.origin || !['/', '/clew/', '/clew'].includes(url.pathname)) return;
    const linkedTopic = url.searchParams.get('topic'), message = url.searchParams.get('message');
    const path = fullAppPath(url);
    if (linkedTopic && !path && !url.searchParams.has('view')) {
      if (url.pathname === '/') {
        const href = new URL('/clew/', doc.location.origin);
        href.searchParams.set('topic', linkedTopic);
        if (message) href.searchParams.set('message', message);
        link.href = href.href;
      }
      if (event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      if (current()) openMessage(linkedTopic, message, false);
    } else if (path || url.pathname === '/') {
      link.href = path || url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
  }, { signal, capture: true });
  signal.addEventListener('abort', () => {
    configureAskChoices(null);
    configureCoverAnswers(null);
    page.stopFilterResize();
    page.sheet.close();
    cards.dispose();
    pencilSource.remove();
    cardHost.remove();
  }, { once: true });
  void update();
  return { update, canClose: () => cards.prepareToLeave() };
}
