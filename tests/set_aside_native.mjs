import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fixtureCommand, seedMessage } from './posting_seed.mjs';

// Item 548 follows the interrupted-send behavior in docs/replies-in-doubt.md.
// Both native rail harnesses run these cases against their isolated HTTP fixture.
const SIZES = {
  laptop: { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false },
  w320: { width: 320, height: 640, deviceScaleFactor: 2, mobile: true },
  w375: { width: 375, height: 812, deviceScaleFactor: 2, mobile: true },
  w390: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
};
const PERSON = 'fixture-notebook-agent';
const OUTSIDER = 'fixture-planning-agent';
const FILE = 'retained-send.png';
const IMAGE = new URL('./fixtures/media/screen.png', import.meta.url);

// Hold the first native send at its exact transport boundary. Drop it before
// publication or drop only its answer. Spare other commands and all reads
// except the captured operation receipt. Record the IDs across a real reload.
function captureSend(config) {
  const fetchPage = window.fetch.bind(window);
  const key = 'item548:' + config.topic;
  const trace = JSON.parse(sessionStorage.getItem(key) || '{"sends":[],"reads":[],"resolves":[],"sources":[]}');
  const save = () => sessionStorage.setItem(key, JSON.stringify(trace));
  const busy = () => new Response(JSON.stringify({ error: { code: 'SERVER_BUSY', retryable: true } }),
    { status: 503, headers: { 'Content-Type': 'application/json' } });
  window.item548 = { trace, documentId: crypto.randomUUID(), online() {
    trace.online = true;
    save();
    window.dispatchEvent(new Event('online'));
  } };
  window.fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
    let data;
    try { data = JSON.parse(init?.body); } catch { return fetchPage(input, init); }
    if (path === '/api/view') {
      const source = data?.args?.source_ref ?? (data?.name === 'source' ? data.args : null);
      if (source?.kind === 'message' && source.id === config.parent && window.item548.opening) {
        trace.sources.push(source.id);
        save();
      }
      if (trace.sends[0] && data?.name === 'operation' && data.args?.operation_id === trace.sends[0].operation_id) {
        trace.reads.push({ id: data.args.operation_id, online: Boolean(trace.online), afterResolve: trace.resolves.length > 0 });
        save();
        if (!trace.online) return busy();
        if (config.loss === 'request' && trace.resolves.length) {
          // Core can already have sealed the request while the browser still lacks its receipt.
          const response = await fetchPage(input, init);
          const gate = window.item548;
          if (!gate.receiptGate) {
            gate.receiptGate = new Promise(resolve => { gate.releaseReceipt = resolve; });
            gate.heldReceipt = await response.clone().json();
          }
          await gate.receiptGate;
          return response;
        }
      }
    }
    if (path === '/api/command' && data?.kind === 'submission.resolve' &&
        data.args?.send_operation_id === trace.sends[0]?.operation_id) {
      trace.resolves.push(data.args.send_operation_id);
      save();
    }
    if (path !== '/api/command' || data?.kind !== 'message.send' || data.target?.topic_id !== config.topic) {
      return fetchPage(input, init);
    }
    trace.sends.push({ operation_id: data.operation_id, submission_id: data.args.submission_id });
    save();
    if (trace.sends.length > 1) return fetchPage(input, init);
    await new Promise(resolve => { window.item548.release = resolve; });
    if (config.loss === 'answer') {
      const response = await fetchPage(input, init);
      trace.original = await response.json();
    }
    trace.dropped = true;
    save();
    throw new TypeError('Isolated item 548 transport loss');
  };
}

// Read the browser's committed recovery record for this fixture only.
function journalKeeps(topic, submissionId, operationId, words) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('aim-next-pending', 2);
    open.onerror = () => reject(open.error);
    open.onupgradeneeded = () => open.transaction.abort();
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('editors', 'readonly');
      const all = tx.objectStore('editors').getAll();
      tx.onabort = () => { db.close(); reject(tx.error); };
      tx.oncomplete = () => {
        db.close();
        const rows = all.result.flatMap(row => row.pending ?? [row]);
        resolve(rows.some(({ active, snapshot: saved }) => active === 1 &&
          saved?.context?.kind === 'reply' && saved.context.topicId === topic &&
          saved.context.sourceRef?.kind === 'topic' && saved.context.sourceRef.id === topic &&
          saved.draft.body === words && saved.draft.attachments.length === 0 &&
          saved.localVersion > saved.ackVersion && saved.attempts.some(entry =>
            entry.submissionId === submissionId && entry.envelope.operation_id === operationId &&
            entry.dispatched === true && !entry.receipt)));
      };
    };
  });
}

export async function setAsideChecks({ check, page, until, control, view, facts, shot }) {
  const q = JSON.stringify;
  const draw = selector => 'Boolean(document.querySelector(' + q(selector) + ')?.getClientRects().length)';
  const ready = (p, topic, previous = null) => until(async () => {
    try {
      return await p.evaluate('Boolean(window.item548?.documentId && window.item548.documentId !== ' + q(previous) +
        ' && document.body?.dataset.ready === "true" && new URL(location.href).searchParams.get("topic") === ' +
        q(topic) + ')');
    } catch (error) {
      // Chromium can discard the old document during the first probe after Page.reload.
      if (previous && /Inspected target navigated or closed|Execution context was destroyed|Cannot find context/.test(error.message)) return false;
      throw error;
    }
  }, 'a fresh document has drawn the intended topic');
  const value = (p, selector) => p.evaluate('document.querySelector(' + q(selector) + ')?.value');
  const traceOf = p => p.evaluate('window.item548.trace');
  const center = (p, selector) => p.evaluate('document.querySelector(' + q(selector) + ').scrollIntoView({block:"center"})');

  async function reloadDocument(p, topic) {
    const previous = await p.evaluate('window.item548.documentId');
    await p.send('Page.reload');
    await ready(p, topic, previous);
  }

  async function press(p, selector, mobile) {
    await until(() => p.evaluate(draw(selector)), 'visible ' + selector);
    await center(p, selector);
    if (!mobile) return p.point(selector);
    // The phone drawer slides in. A hit during the transition can miss by touchend.
    const point = await until(() => p.evaluate(`(async () => {
      const el = document.querySelector(${q(selector)});
      if (!el || el.closest('[inert]') || el.disabled) return false;
      const first = el.getBoundingClientRect();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (first.left !== r.left || first.top !== r.top || !el.contains(document.elementFromPoint(x, y))) return false;
      for (let parent = el; parent; parent = parent.parentElement) {
        if (parent.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity)) return false;
      }
      return { x, y };
    })()`), 'phone input reaches ' + selector);
    await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  async function openReply(p, parent, words) {
    const card = '#messages .message-card[data-id="' + parent + '"]';
    const preview = card + ' > .message-preview';
    const toggle = '#messages .reply-stack[data-stack="' + parent + '"] > .stack-toggle[aria-expanded="false"]';
    await until(() => p.evaluate(draw(preview) + ' || ' + draw(toggle)), 'the incoming message or its cover is drawn');
    if (!await p.evaluate(draw(preview))) await press(p, toggle, false);
    await until(() => p.evaluate(draw(preview)), 'the exact incoming message is visible');
    await center(p, preview);
    await p.point(preview, 'move');
    await press(p, '.message-bar [data-act="more"]', false);
    await p.evaluate('(window.item548.opening = true, true)');
    await press(p, '.message-menu-list button[data-menu-key="open-reader"]:enabled:not([aria-disabled="true"])', false);
    await until(() => p.evaluate("document.querySelector('#reader').open && " +
      "document.querySelector('#source-body').textContent === " + q(words)), 'Reader shows the exact incoming body');
    await until(async () => (await traceOf(p)).sources.includes(parent), 'Reader looks up the exact incoming ID');
    await p.evaluate('(window.item548.opening = false, true)');
  }

  async function openComposer(p, mobile) {
    if (await p.evaluate(draw('#new-message-sheet[open] #inline-writing-body'))) return;
    if (mobile && !await p.evaluate('document.documentElement.hasAttribute("data-things-open")')) {
      await press(p, '#things-open', true);
    }
    await press(p, mobile ? 'html[data-things-open] #things [data-key="dossiers"] #new-message' : '#new-message', mobile);
    await until(() => p.evaluate(draw('#new-message-sheet[open] #inline-writing-body')), 'New message writing is visible');
  }

  async function type(p, field, words, mobile) {
    await press(p, field, mobile);
    await p.send('Input.insertText', { text: words });
    await until(async () => await value(p, field) === words, 'the editor shows the exact typed words');
  }

  async function pasteImage(p, field, bytes) {
    assert.equal(await p.evaluate('(()=>{' +
      'const data = new DataTransfer();' +
      'data.items.add(new File([Uint8Array.from(atob(' + q(bytes.toString('base64')) +
      '), c => c.charCodeAt(0))], ' + q(FILE) + ', {type:"image/png"}));' +
      'const event = new ClipboardEvent("paste", {clipboardData:data, bubbles:true, cancelable:true});' +
      'return !document.querySelector(' + q(field) + ').dispatchEvent(event);})()'), true,
    'the editor handles the isolated image paste');
  }

  async function run(name, { size = 'laptop', theme = 'light', reply = false, image = false, imageOnly = false,
    intent = null, loss = 'answer', reload = false, newer = false } = {}) {
    const topic = 'interrupted-548-' + name + '-' + size + '-' + theme;
    const mobile = SIZES[size].mobile;
    const words = imageOnly ? '' : 'Frozen writing for ' + topic;
    const incoming = 'Incoming source for ' + topic;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: topic, participants: [PERSON, OUTSIDER] }] });
    const parent = reply ? (await seedMessage(control, { method: 'agent_message', operation_id: topic + '-incoming',
      topic_id: topic, sender: PERSON, whole_topic: true, body: incoming })).result.message_id : null;
    const source = parent ? { kind: 'message', id: parent } : { kind: 'topic', id: topic };
    const scope = { source_ref: source, topic_id: topic };
    const draft = async () => (await view('editor_state', scope)).draft;
    const messages = { topic_id: topic };
    const baseline = new Set((await view('topic_messages', messages)).items.map(item => item.id));
    const agentView = (actor, name, args) => control({ method: 'agent_view', actor, name, args });
    if (intent === 'whisper') {
      assert.ok(baseline.size > 0);
      assert.ok((await agentView(OUTSIDER, 'topic_messages', messages)).items.some(item => baseline.has(item.id)),
        'the other participant can read this topic');
    }
    const addressees = intent ? [PERSON] : [];
    if (intent) {
      assert.equal(await draft(), null, 'the audience fixture starts with a fresh draft');
      await fixtureCommand(facts, topic + '-save-audience', 'draft.save', { draft_id: topic + '-draft' },
        { ...scope, generation: topic + '-generation', body: words, addressees,
          ...(intent === 'whisper' ? { whisper: true } : { intent }) }, { draft_revision: 0 });
    }
    const field = reply ? '#writing-body' : '#inline-writing-body';
    const send = reply ? '#send-reply' : '#inline-send';
    const p = await page(topic, null, true, { url: facts.origin + '/?topic=' + topic, beforeNavigate: async q => {
      await q.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + captureSend.toString() + ')(' +
        JSON.stringify({ topic, parent, loss }) + ')' });
      await q.send('Emulation.setDeviceMetricsOverride', SIZES[size]);
      await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      if (mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    } });
    try {
      await ready(p, topic);
      if (reply) await openReply(p, parent, incoming);
      else await openComposer(p, mobile);
      if (!intent && words) await type(p, field, words, mobile);
      let imageHash;
      if (image) {
        const bytes = await readFile(IMAGE);
        await press(p, field, mobile);
        await pasteImage(p, field, bytes);
        imageHash = createHash('sha256').update(bytes).digest('hex');
      }
      const saved = await until(async () => {
        const row = await draft();
        return row?.body === words && row.attachments.length === Number(image) && row;
      }, 'the original draft is saved before native Send');
      if (image) {
        // Drafts retain only the media ID. Preparation freezes the full descriptor.
        const media_id = saved.attachments[0].id;
        const media = await until(async () => {
          const row = await view('media', { media_id });
          return row.state === 'ready' && row;
        }, 'the image referenced by the draft is ready');
        assert.equal(media.sha256, imageHash);
        assert.equal(media.name, FILE);
      }
      if (intent) {
        assert.deepEqual(saved.addressees, addressees);
        assert.equal(Boolean(saved.whisper), intent === 'whisper');
        if (intent === 'ask') assert.equal(saved.intent, 'ask');
      }
      await press(p, send, mobile);
      const first = await until(async () => (await traceOf(p)).sends[0], 'the native Send reaches the held transport');
      const pending = '[data-pending-send="' + first.submission_id + '"]';
      const frozen = await view('submission', { submission_id: first.submission_id });
      assert.equal(frozen.body, words);
      assert.deepEqual(frozen.attachments.map(({ id }) => ({ id })), saved.attachments);
      if (image) assert.equal(frozen.attachments[0].sha256, imageHash);
      assert.equal(frozen.send_receipt, null);
      assert.deepEqual(frozen.addressees, saved.addressees);
      assert.equal(Boolean(frozen.whisper), intent === 'whisper');
      if (intent === 'ask') assert.equal(frozen.intent, saved.intent);
      const card = await until(() => p.evaluate('(()=>{const nodes = document.querySelectorAll(' + q(pending) +
        '), c = nodes[0]; if (!c?.getClientRects().length) return null;' +
        'return {count:nodes.length, words:c.querySelector(".message-preview")?.textContent?.trim() ?? "",' +
        'images:[...c.querySelectorAll(".card-image")].map(tile=>({id:tile.cardAttachment?.id,' +
        'name:tile.querySelector(".card-image-name").textContent}))};})()'), 'one editor-owned pending card is visible');
      assert.equal(card.count, 1);
      assert.equal(card.words, words);
      assert.deepEqual(card.images, frozen.attachments.map(({ id, name }) => ({ id, name })));
      if (image) {
        const thumbnail = pending + ' img.image-thumb';
        await center(p, pending);
        await until(() => p.evaluate('(()=>{const img=document.querySelector(' + q(thumbnail) +
          ');return Boolean(img?.complete && img.naturalWidth && img.getClientRects().length);})()'),
          'the frozen image decodes on the pending card');
      }
      await until(() => p.evaluate('(()=>{const c=document.querySelector(' + q(pending) +
        '), rect=c.getBoundingClientRect(); return rect.width > 0 && rect.left >= -1 && rect.right <= innerWidth + 1' +
        ' && c.scrollWidth <= c.clientWidth + 1;})()'), 'the pending card and its content fit within the viewport');
      if (shot) await shot(p, topic + '-pending');

      const next = 'Newer draft for ' + topic;
      if (newer) {
        await openComposer(p, mobile);
        assert.equal(await value(p, field), '', 'the successor starts separate from the frozen send');
        await type(p, field, next, mobile);
        await until(() => p.evaluate('(' + journalKeeps.toString() + ')(' +
          [topic, first.submission_id, first.operation_id, next].map(q).join(',') + ')'),
          'the local journal keeps the newer writing with the exact unresolved send');
        assert.notEqual((await draft())?.body, next, 'the newer writing has not reached Core');
      }
      await p.evaluate('(window.item548.release(), true)');
      await until(async () => (await traceOf(p)).dropped, 'the transport drops the selected request or answer');
      await until(async () => (await traceOf(p)).reads.some(read => !read.online), 'recovery tries the exact send ID while offline');
      if (reload) {
        await reloadDocument(p, topic);
      }
      await p.evaluate('(window.item548.online(), true)');

      const receipt = id => view('operation', { operation_id: id });
      let id = first.operation_id;
      if (loss === 'request') {
        const held = await until(() => p.evaluate('window.item548.heldReceipt ?? null'),
          'the browser requests the original receipt after settling the reservation');
        assert.equal(held.operation_id, id);
        assert.equal(held.error?.code, 'SEND_NOT_RECEIVED');
        assert.deepEqual(held, await receipt(id));
        // Let an optimistic restore paint before checking the still-unanswered send.
        const waiting = await p.evaluate(`(async () => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const card = document.querySelector(${q(pending)});
          // The composer also renders inline when its dialog is closed.
          const field = document.querySelector('#inline-writing-body');
          const send = document.querySelector('#inline-send:enabled');
          return {
            pending: Boolean(card?.getClientRects().length && card.dataset.sendState === 'prepared'),
            words: card?.querySelector('.message-preview')?.textContent.trim(),
            restored: field?.getClientRects().length ? field.value : '',
            retry: Boolean(send?.getClientRects().length) ||
              document.querySelector('#inline-save-state')?.textContent.includes('Send again') === true,
          };
        })()`);
        assert.deepEqual(waiting, { pending: true, words, restored: '', retry: false },
          'the original card stays pending and no retry is offered before the receipt arrives');
        assert.deepEqual((await traceOf(p)).resolves, [id]);
        assert.deepEqual((await view('topic_messages', messages)).items.map(item => item.id).sort(), [...baseline].sort(),
          'no publication before the deliberate retry');
        assert.equal((await traceOf(p)).sends.length, 1);
        await p.evaluate('(window.item548.releaseReceipt(), true)');
        // Restoration can reopen the sheet itself when focus is on the failed card.
        await until(() => p.evaluate('!document.querySelector(' + q(pending) + ')'), 'the failed card returns its writing');
        await openComposer(p, mobile);
        await until(async () => await value(p, field) === words, 'the checked failure restores the original words');
        await until(() => p.evaluate('document.querySelector("#inline-save-state").textContent.trim() === ' +
          q("Didn't send. Send again.") + ' && !document.querySelector(' + q(send) + ').disabled'),
          'the checked failure enables native Send again');
        const checked = await traceOf(p);
        assert.ok(checked.reads.some(read => read.online && read.afterResolve),
          'the browser rechecks the reserved operation after resolving it');
        assert.equal(checked.sends.length, 1, 'no resend before the writer presses Send again');
        await press(p, send, mobile);
        id = (await until(async () => (await traceOf(p)).sends[1], 'one deliberate retry')).operation_id;
        assert.notEqual(id, first.operation_id);
      }
      const done = await until(async () => {
        const result = await receipt(id);
        return result.status === 'committed' && result;
      }, 'Core confirms the exact send');
      const sentId = done.result.message_id;
      const sentSource = { source_ref: { kind: 'message', id: sentId } };
      const sent = await view('source', sentSource);
      assert.equal(sent.source_ref.id, sentId);
      assert.equal(sent.topic_id, topic);
      assert.equal(sent.body, words);
      assert.deepEqual(sent.attachments, frozen.attachments);
      assert.equal(sent.reply_to ?? null, parent);
      if (intent === 'whisper') {
        assert.equal(sent.whisper, true);
        assert.equal(sent.private_to, PERSON);
        assert.equal((await agentView(PERSON, 'source', sentSource)).body, words);
        assert.equal((await agentView(OUTSIDER, 'source', sentSource)).error?.code, 'FORBIDDEN',
          'another participant cannot open the whisper');
        assert.ok(!(await agentView(OUTSIDER, 'topic_messages', messages)).items.some(item => item.id === sentId),
          'the whisper does not appear in the other participant’s feed');
      } else if (intent === 'ask') {
        assert.equal(sent.intent, 'ask');
        assert.deepEqual(sent.addressees, addressees);
      }
      const expectedIds = loss === 'request' ? [first.operation_id, id] : [id];
      const canonical = '#messages .message-card[data-id="' + sentId + '"]';
      const confirmOnce = async () => {
        await until(() => p.evaluate(draw(canonical)), 'the canonical reply is visible');
        await until(() => p.evaluate('!document.querySelector(' + q(pending) + ')'), 'the original pending card is gone');
        assert.equal(await p.evaluate('document.querySelectorAll(' + q(canonical) + ').length'), 1,
          'the feed shows one copy of the published reply');
        const actual = await view('topic_messages', messages);
        assert.deepEqual(actual.items.map(item => item.id).sort(), [...baseline, sentId].sort(), 'Core holds one new publication');
        assert.deepEqual((await traceOf(p)).sends.map(send => send.operation_id), expectedIds);
      };
      await confirmOnce();
      if (newer) {
        await openComposer(p, mobile);
        await until(async () => await value(p, field) === next, 'the newer writing is in the reopened composer');
        const shared = await until(async () => {
          const row = await draft();
          return row?.body === next && row;
        }, 'Core saves the newer writing after the old send settles');
        assert.deepEqual(shared.attachments, []);
      }
      await reloadDocument(p, topic);
      await confirmOnce();
      if (newer) assert.equal((await draft()).body, next);
      const trace = await traceOf(p);
      assert.ok(trace.reads.some(read => read.id === first.operation_id && read.online),
        'the recovery reads the original operation after reconnect');
      if (loss === 'answer') {
        assert.equal(trace.original.result.message_id, sentId);
        assert.deepEqual(trace.resolves, []);
      }
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }

  await check('rail interrupted reply keeps newer writing and one frozen send at all four widths', async () => {
    for (const size of Object.keys(SIZES)) for (const theme of ['light', 'dark']) {
      await run('newer', { size, theme, newer: true });
    }
  });
  await check('rail interrupted reply composer verifies a never-received send before one retry', () => run('composer', { loss: 'request' }));
  await check('rail interrupted reply opens its exact message in Reader and recovers a committed send', () => run('message', { reply: true }));
  await check('rail interrupted reply to a message keeps its attachment-only submission distinct', () =>
    run('attachment', { reply: true, image: true, imageOnly: true }));
  await check('rail interrupted reply preserves newer text through an uncertain reload', () =>
    run('words-reload', { newer: true, reload: true }));
  await check('rail interrupted reply keeps its frozen image out of the newer draft', () =>
    run('image-newer', { image: true, imageOnly: true, newer: true }));
  await check('rail interrupted reply keeps the exact Ask and private Whisper audience after reconnect', async () => {
    await run('ask', { intent: 'ask' });
    await run('whisper', { intent: 'whisper' });
  });
  await check('rail interrupted reply seals a never-received send after reload before enabling one retry', async () => {
    for (const size of ['laptop', 'w390']) await run('request-reload', { size, loss: 'request', reload: true });
  });
  await check('rail interrupted reply retains text and image together across reload at all four widths', async () => {
    for (const size of Object.keys(SIZES)) for (const theme of ['light', 'dark']) {
      await run('mixed-reload', { size, theme, image: true, reload: true });
    }
  });
}
