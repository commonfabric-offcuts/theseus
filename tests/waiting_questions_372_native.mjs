import assert from 'node:assert/strict';

// Desktop starts on a fresh t1 document with no local answer in flight.
// Count Core's actionable dossiers independently of the rendered rail.
async function desktopWaits372(view, oid, questions) {
  const quiet = new Set((await view('unfollowed_outcomes', {})).outcomes);
  assert.ok(!quiet.has(oid), 'the new outcome is followed');
  const { count: dm } = await view('for_you', { workspace_id: 'w-people' });
  assert.ok(Number.isSafeInteger(dm) && dm >= 0, 'private waits exclude shared People badges');
  const seen = new Set();
  let cursor = '', followed = 0, uncovered = 0;
  do {
    const page = await view('workspaces', { limit: 100, ...(cursor && { cursor }) });
    for (const item of page.items) {
      assert.ok(!seen.has(item.id), 'each outcome contributes once');
      seen.add(item.id);
      if (quiet.has(item.id)) {
        assert.ok(Number.isSafeInteger(item.uncovered_waiting) && item.uncovered_waiting >= 0);
        uncovered += item.uncovered_waiting;
      } else {
        const waits = item.wait_counts;
        assert.ok([waits.questions, waits.to_accept].every(n => Number.isSafeInteger(n) && n >= 0));
        if (item.id === oid) assert.deepEqual(waits, { questions, to_accept: 0 });
        followed += waits.questions + waits.to_accept;
      }
    }
    const next = page.next_cursor;
    assert.ok(next === null || (typeof next === 'string' && next > cursor), 'workspaces cursor advances');
    cursor = next;
  } while (cursor !== null);
  assert.ok(seen.has(oid), 'the synthetic outcome contributes to the desktop total');
  return { followed, uncovered, dm };
}

// Synthetic public-command fixtures only. Both reading engines run these same
// own cases. Physical keyboard/phone feel and asker withdrawal are not claimed.
export async function waitingQuestions372Checks({ check, page, until, control, view, facts, shot, observations, engine }) {
  const ask = (operation, topic, body) => control({ method:'agent_message', operation_id:operation,
    topic_id:topic, whole_topic:true, body, post_args:{intent:'ask',addressees:[facts.actor],go_ahead:false,
      divergence_reason:'Separate synthetic372 question',ask_wait:{root_id:null,cover_revision:0,
        questions:[{actor_id:facts.actor,text:body,options:['Proceed','Wait'],default:'Wait',reason:null}]}} });
  for (const width of [320, 375, 390, 1280]) for (const theme of ['light', 'dark']) {
    await check(`reading item 372 ${width} ${theme}: four source identities, next and wrap, same-page topic cycle`, async () => {
      const oid = `q372-${width}-${theme}`, a = oid + '-a', b = oid + '-b';
      const phone = width < 600;
      const tolerances = { viewportOverflowPx: 1, targetEdgePx: 1, minimumVisibleHeightPx: 1 };
      await control({ method: 'light_outcome', outcome: oid, title: 'Synthetic item 372', topic: { id: a, title: 'Synthetic A' } });
      await control({ method: 'light_outcome', outcome: oid, exists: true, topic: { id: b, title: 'Synthetic B' } });
      const c = (await view('conversation', { workspace_id: oid })).conversation.topic_id;
      const baseline = phone ? null : await desktopWaits372(view, oid, 0);
      const records = [];
      for (const [topic, label] of [[a, 'A'], [b, 'B'], [c, 'Conversation first'], [c, 'Conversation second']]) {
        const body = `${oid} synthetic question [${label}]`;
        const answer = await ask(oid + '-' + records.length, topic, body);
        assert.equal(answer.status, 'committed');
        records.push({ topic_id: topic, message_id: answer.result.message_id, body });
      }
      const light = await view('outcome_light', { workspace_id: oid });
      assert.equal(light.light.short.count, 4);
      assert.equal(light.lead.count, 4);
      const asks = light.facts.filter(f => f.kind === 'ask');
      assert.equal(asks.length, 4);
      assert.deepEqual(asks.map(f => f.message_id).sort(), records.map(f => f.message_id).sort(), 'count and click expose exactly the four recorded messages, no place representative');
      const order = [...asks].sort((x, y) => x.ms - y.ms || x.topic_id.localeCompare(y.topic_id) || x.message_id.localeCompare(y.message_id));
      for (const record of records) {
        const source = await view('source', { source_ref: { kind: 'message', id: record.message_id } });
        assert.equal(source.body, record.body);
        assert.equal(source.topic_id, record.topic_id);
      }
      observations.push({ name: 'item 372 recorded fixture', engine, width, theme, records: [...records], count: light.light.short.count, asks });
      const p = await page(oid, null, true, { url: facts.origin + (phone ? '/?workspace=' + oid : '/?topic=t1'), beforeNavigate: async q => {
        await q.send('Emulation.setDeviceMetricsOverride', { width, height: phone ? 844 : 900, mobile: phone, deviceScaleFactor: 1 });
        if (phone) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      } });
      try {
      const ready = async () => {
        await until(() => p.evaluate(`document.body.dataset.ready==='true'&&!document.documentElement.hasAttribute('data-rails-reading')`).catch(() => false), oid + ': page and rails ready');
        await p.readsSettled?.();
      };
      const press = async selector => {
        await ready();
        const box = await until(() => p.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();const x=b.x+Math.min(8,b.width/2),y=b.y+b.height/2;return e.contains(document.elementFromPoint(x,y))?{x,y,height:b.height,right:b.right,bottom:b.bottom,width:innerWidth,viewportHeight:innerHeight}:null})()`), selector + ': uncovered native target');
        assert.ok(box.right <= box.width + tolerances.targetEdgePx && box.bottom <= box.viewportHeight + tolerances.targetEdgePx, `${selector}: inside viewport within targetEdgePx=${tolerances.targetEdgePx}: ${JSON.stringify(box)}`);
        assert.ok(box.height >= tolerances.minimumVisibleHeightPx, `${selector}: minimumVisibleHeightPx=${tolerances.minimumVisibleHeightPx}: ${box.height}`);
        observations.push({ name: 'item 372 native target', engine, width, theme, selector, box, tolerances });
        if (phone) {
          await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x, y: box.y }] });
          await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else await p.point(selector);
      };
      const shown = () => p.evaluate(`({open:Boolean(document.querySelector('#reader')?.open),body:document.querySelector('#source-body')?.textContent??'',url:location.href,origin:performance.timeOrigin})`).catch(() => null);
      let pressNumber = 0;
      const opened = async (selector, expected) => {
        await press(selector);
        const record = records.find(r => r.message_id === expected.message_id);
        const seen = await until(async () => { const s = await shown(); return s?.open && s.body.includes(record.body) && s; }, oid + ': Reader opens exact source ' + expected.message_id);
        assert.ok(seen.body.includes(record.body));
        // Same-page Reader opens preserve the page route. The unique source
        // words were read back from this exact recorded id before any press.
        const actual = records.find(r => seen.body.includes(r.body));
        assert.equal(actual.message_id, expected.message_id);
        observations.push({ name: 'item 372 opened source', engine, width, theme, selector, message_id: actual.message_id, url: seen.url });
        await shot(p, oid + '-' + (++pressNumber) + '-' + expected.message_id);
        await p.key('Escape');
        await until(async () => (await shown())?.open === false, oid + ': Reader closes');
        return actual.message_id;
      };
      // A desktop Ask lands in the feed. A prior highlight can persist during
      // wrap, so require a fresh landing on the exact source after each press.
      const landed = async (selector, expected) => {
        const record = records.find(r => r.message_id === expected.message_id);
        const target = record.topic_id === c
          ? `#messages [data-question-source="${record.message_id}"].waiting-landing`
          : `#messages .message-card[data-id="${record.message_id}"].waiting-landing`;
        await until(() => p.evaluate(`!document.querySelector(${JSON.stringify(target)})`), oid + ': previous landing clears');
        await press(selector);
        const seen = await until(() => p.evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(target)});
          if (!el?.checkVisibility() || document.querySelector('#reader[open]')) return false;
          return { id: el.dataset.questionSource ?? el.dataset.id, text: el.innerText, url: location.href };
        })()`).catch(() => false), oid + ': feed opens exact source ' + record.message_id);
        assert.equal(new URL(seen.url).searchParams.get('topic'), record.topic_id);
        assert.equal(seen.id, expected.message_id);
        assert.ok(seen.text.includes(record.body));
        observations.push({ name: 'item 372 opened source', engine, width, theme, selector, message_id: seen.id, url: seen.url });
        await shot(p, oid + '-' + (++pressNumber) + '-' + seen.id);
        return seen.id;
      };
      const badge = ' .rail-need[data-lands="waiting"]';
      const openTopic = (row, ask) => phone ? opened(row, ask) : landed(row + badge, ask);
      const ensureOutline = async () => {
        if (phone && !await p.evaluate('document.querySelector("#rail").classList.contains("open")')) await press('#rail-open');
      };
      const lightControl = `#outline .ol-outcome[data-workspace-id="${oid}"] .ol-waiting`;
      const countVisible = () => until(() => p.evaluate(`document.querySelector(${JSON.stringify(lightControl)})?.textContent.includes('4 questions')`), oid + ': four questions rendered');
      const back = async () => {
        await p.evaluate('history.back()');
        await until(() => p.evaluate(`new URL(location.href).searchParams.get('workspace')===${JSON.stringify(oid)}`).catch(() => false), oid + ': Back to outcome');
        await ready(); await ensureOutline(); await countVisible();
      };
      const cycle = [];
      if (phone) {
        await ready(); await ensureOutline(); await countVisible();
        assert.ok(await p.evaluate('!document.querySelector("#reader").open'), 'count read opens nothing');
        for (let n = 0; n < 5; n++) {
          if (n) await back();
          cycle.push(await opened(lightControl, order[n % 4]));
        }
        assert.deepEqual(cycle, [...order.map(q => q.message_id), order[0].message_id]);
      } else {
        // Start outside this outcome so its existing left-rail topic rows own
        // navigation; opening the disclosure is setup and keeps981's folds.
        await ready();
        const disclosure=`#outline .ol-outcome[data-workspace-id="${oid}"] .ol-disclosure`;
        if (!await p.evaluate(`document.querySelector(${JSON.stringify(disclosure)})?.getAttribute('aria-expanded')==='true'`)) await press(disclosure);
        const current = await desktopWaits372(view, oid, 4);
        assert.deepEqual(current, { ...baseline, followed: baseline.followed + 4 }, 'only four new questions count');
        const expected = baseline.followed + baseline.uncovered + baseline.dm + 4;
        observations.push({ name: 'item372 expected desktop total', engine, width, theme, baseline, current, expected });
        await until(()=>p.evaluate(`Number(document.querySelector('#outline-only-waiting .n')?.textContent)===${expected}`),oid+': pill counts all eligible questions');
        await press('#outline-only-waiting');
        assert.equal(await p.evaluate("document.querySelector('#outline-only-waiting').getAttribute('aria-pressed')"),'true');
        assert.equal(await p.evaluate("document.querySelectorAll('#outline .ol-waiting').length"),0,'desktop has no hidden cycle button');
        for (const record of records.filter(r => r.topic_id !== c)) {
          const row = `#outline a[data-topic-id="${record.topic_id}"]`;
          await until(() => p.evaluate(`document.querySelector(${JSON.stringify(row)})?.dataset.dimmed==='false'`), oid + ': waiting topic stays lit');
          cycle.push(await openTopic(row, record));
        }
        // Conversation has a single balloon, which prefers unread messages.
        // Open its two distinct waits through the topic's For you list.
        const group = `#outline .ol-outcome[data-workspace-id="${oid}"][data-dimmed="false"]`;
        const balloon = group + ' .ol-conversation-control';
        await until(() => p.evaluate(`document.querySelector(${JSON.stringify(balloon)})?.querySelector('.ol-conversation-waiting')?.innerText === '2 Asks'`), oid + ': both Conversation Asks are lit');
        await press(balloon);
        await until(() => p.evaluate(`new URL(location.href).searchParams.get('topic') === ${JSON.stringify(c)}`), oid + ': Conversation opens');
        await press('.topic-header-wait');
        const conversation = records.filter(r => r.topic_id === c);
        const listed = await until(() => p.evaluate(`(() => {
          const ids = [...document.querySelectorAll('.for-you-window .for-you-list-row[data-dossier]')]
            .filter(el => el.checkVisibility()).map(el => el.dataset.dossier);
          return ids.length === 2 && ids;
        })()`), oid + ': For you shows two Conversation Asks');
        assert.deepEqual(listed.sort(), conversation.map(r => r.message_id).sort());
        for (const record of conversation) {
          const link = `.for-you-window [data-dossier="${record.message_id}"] a.for-you-dossier`;
          cycle.push(await landed(link, record));
        }
        assert.deepEqual(cycle, records.map(record => record.message_id), 'desktop reaches both Conversation questions');
        observations.push({name:'item372 desktop waiting pill',engine,width,theme,expected,cycle,control:'#outline-only-waiting',rows:'topic Ask pills and Conversation For you links'});
      }
      assert.equal(new Set(cycle.slice(0, 4)).size, 4, 'each counted source reached once, including second Conversation');
      const still = await view('outcome_light', { workspace_id: oid });
      assert.equal(still.light.short.count, 4, 'opening sources answers no asks');
      // Add a second ordinary-topic ask only after proving the exact four.
      const body = `${oid} synthetic question [A second]`;
      const answer = await ask(oid + '-a2', a, body);
      records.push({ topic_id: a, message_id: answer.result.message_id, body });
      await ready();
      const row = `#outline a[data-topic-id="${a}"]`;
      const drawer = async () => {
        if (phone && !await p.evaluate('document.querySelector("#rail").classList.contains("open")')) await press('#rail-open');
      };
      const topicAsks = (await view('topic', { topic_id: a })).topic.asks.filter(q => q.actor_id === facts.actor)
        .sort((x, y) => x.since_ms - y.since_ms || x.message_id.localeCompare(y.message_id));
      assert.equal(topicAsks.length, 2);
      // Wait for the real row's current preview or Ask count, then use its native
      // navigation owner. A harness goto after the fixture write would bypass
      // the app's departure guard while the write's live reads are queued.
      if (phone) {
        await until(()=>p.evaluate(`document.querySelector(${JSON.stringify(row)})?.querySelector('.topic-state')?.title.includes(${JSON.stringify(body)})`),oid+': row has read the second question');
      } else {
        await until(() => p.evaluate(`document.querySelector(${JSON.stringify(row + badge)})?.innerText === '2 Asks'`), oid + ': row has both Asks');
        // WebKit can report a different timeOrigin on successive reads of
        // one document. Keep the document itself across the desktop cycle.
        await p.evaluate('void (window.waiting372Document = document)');
      }
      await drawer();
      await openTopic(row, topicAsks[phone ? 0 : 1]);
      const topicCycle = [];
      const pageOrigin = phone ? (await shown()).origin : null;
      for (let n = 0; n < 3; n++) {
        await drawer();
        topicCycle.push(await openTopic(row, topicAsks[(n+(phone?1:0)) % 2]));
        if (phone) assert.equal((await shown()).origin, pageOrigin, 'topic-row press stays on this document');
        else assert.ok(await p.evaluate('window.waiting372Document === document'), 'Ask press stays on this document');
      }
      const expectedTopicCycle=(phone?[1,0,1]:[0,1,0]).map(index=>topicAsks[index].message_id);
      assert.deepEqual(topicCycle, expectedTopicCycle,'the desktop row remembers its earlier oldest-question press');
      if (!phone) {
        const final = await view('outcome_light', { workspace_id: oid });
        assert.deepEqual(final.facts.filter(f => f.kind === 'ask').map(f => f.message_id).sort(),
          records.map(r => r.message_id).sort(), 'all five questions still wait after wrap');
      }
      const overflow = await p.evaluate('document.documentElement.scrollWidth-innerWidth');
      assert.ok(overflow <= tolerances.viewportOverflowPx, `viewportOverflowPx=${tolerances.viewportOverflowPx}: ${overflow}`);
      observations.push({ name: 'item 372 synthetic records and cycles', engine, width, theme, tolerances, records, count: 4, facts: asks, cycle, topicCycle, overflow });
      assert.deepEqual(p.errors, []);
      } finally { await p.close(); }
    });
  }
}
