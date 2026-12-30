import { seedMessage, seedAsk, pieceTopic } from './posting_seed.mjs';
import assert from 'node:assert/strict';
import { ROWS, misdrawn, misglyphed, misplaced } from './menu_glyphs.mjs';

// The pipeline (item 84; docs/pipeline.md) in the real browser against the
// real server. The outcome page offers Turn on while it is off, and turning it
// on is one tap; an item is added by one line and Return, its words and size
// set in place; the ⋯ menu steers by pointer and keyboard, ⌘↑ moves a focused
// row and Undo puts it back; an item being built has its own ⋯, and its Drop…
// asks first, where Keep it changes nothing; Set aside to Later… asks why in one
// line, keeps its words through a live change, and moves its whole piece to Later; a stage entered elsewhere shows
// with no reload and leaves what is being typed alone; the owner's word moves
// a gated stage on; a starred dossier's opening message becomes a Candidate,
// and a person's whisper can start one but an agent's cannot;
// a busy Theseus while stages are changed is said in plain words with Try again,
// the stage name being typed keeps its words, and the page never prints null;
// a title kept under its line gives focus back to itself or its line after Try
// again, Return or Escape; an item whose answer is lost is said as not known to be
// saved, and Return on it sends the same change, so Core has it once;
// the rail's Pipeline row and the outcome page's line link the page; and the
// page and an item's record fit 1280 and 390, light and dark, with no People
// heading. Run by reader_persistence_native.mjs with --pipeline; screenshots
// are kept as pipeline-*.png for review.
const SIZES = { laptop: { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, phone: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } };
const COMBOS = [['laptop', 'light'], ['laptop', 'dark'], ['phone', 'light'], ['phone', 'dark']];

export async function pipelineChecks({ check, page, until, control, view, facts, shot }) {
  const open = (name, url, size = 'laptop', theme = 'light') => page(name, null, true, { url: facts.origin + url, beforeNavigate: async q => {
    await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await q.send('Emulation.setDeviceMetricsOverride', SIZES[size]);
    if (SIZES[size].mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  } });
  const showAll = async p => {
    if (await p.evaluate(`Boolean(document.querySelector('#pl-tab-all[aria-selected=false]'))`)) await tap(p, '#pl-tab-all');
  };
  const ready = async p => {
    await until(() => p.evaluate('document.body?.dataset.ready==="true"').catch(() => false), 'the page is ready');
    // The earlier pipeline interactions exercise the full board under All.
    await showAll(p);
  };
  // Which document is up: its timeOrigin as first read, kept on the window (WebKit's can move 1 ms with no load).
  const loaded = p => p.evaluate('(window.documentOrigin??=performance.timeOrigin)');
  // A pointer press on a control that may be below the fold: brought into view first, as a person scrolls to it.
  const tap = async (p, selector) => {
    assert.ok(await p.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e?.scrollIntoView({block:'center'});return Boolean(e)})()`), `${selector} is on the page`);
    await p.point(selector);
  };
  // Outcome cards can shift Turn on below the fold, and a stars refresh can replace
  // a row's menu target. Wait for a steady, reachable link before one native press.
  const reachLink = (p, selector) => until(() => p.evaluate(`(async () => {
    const link = document.querySelector(${JSON.stringify(selector)});
    if (document.body.dataset.ready !== 'true' || !link) return false;
    const group = link.closest('.ol-dossiers'), target = link.pageTarget;
    if (group && !group.matches('[data-loaded=true][aria-busy=false]')) return false;
    link.scrollIntoView({ block: 'center', behavior: 'instant' });
    const rect = link.getBoundingClientRect();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { x, y, width, height } = link.getBoundingClientRect();
    return link.isConnected && target === link.pageTarget && !group?.matches('[aria-busy=true]') &&
      x === rect.x && y === rect.y && y >= 0 && y + height <= innerHeight &&
      link.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })()`), `${selector} is steady and reachable`);
  const type = async (p, selector, text) => { await tap(p, selector); await p.send('Input.insertText', { text }); };
  const focused = p => p.evaluate(`(()=>{const a=document.activeElement;return {role:a?.dataset?.role??null,key:a?.closest?.('[data-key]')?.dataset.key??null,
    label:a?.getAttribute?.('aria-label')??null,text:a?.textContent??'',value:a?.value??null,id:a?.id||null}})()`);
  // The rows of a section as drawn, by number, and as Core keeps them.
  const drawn = (p, section) => p.evaluate(`[...document.querySelectorAll('section[aria-label=${JSON.stringify(section)}] .pl-row')].map(r=>Number(r.dataset.number))`);
  const kept = async section => (await view('pipeline', { workspace_id: 'w1', section, limit: 100 })).items.map(item => item.number);
  const record = async number => (await view('pipeline_item', { workspace_id: 'w1', number })).item;
  // A menu item by its words, pressed with the pointer.
  const pick = async (p, number, label) => {
    await until(() => p.evaluate(`document.querySelectorAll('[data-key="item:${number}"] .pl-menu button').length > 0`), `the menu of ${number} is open`);
    const index = await p.evaluate(`[...document.querySelectorAll('[data-key="item:${number}"] .pl-menu button')].findIndex(b=>b.firstChild.textContent===${JSON.stringify(label)})`);
    assert.ok(index >= 0, `${label} is in the menu of ${number}`);
    await tap(p, `[data-key="item:${number}"] .pl-menu button:nth-of-type(${index + 1})`);
  };
  const menu = (p, number) => p.evaluate(`[...document.querySelectorAll('[data-key="item:${number}"] .pl-menu button')].map(b=>b.firstChild.textContent)`);
  let serial = 0;
  const pipeline = (kind, target, args, more = {}) => control({ method: 'pipeline', operation_id: `pipeline-native-${++serial}`, kind, target, args, ...more });

  await check('pipeline Review shows the current landing path on the board and item record', async () => {
    const workspace_id = 'landing-path-preview', topic_id = 'landing-path-build', workspace = { workspace_id };
    await control({ method: 'light_outcome', outcome: workspace_id, title: 'Release pipeline',
      topic: { id: topic_id, title: 'Show a piece’s landing path during Review' } });
    await control({ method: 'pipeline_review_roles', ...workspace });
    const write = (kind, target, args) => pipeline(kind, target, args, workspace);
    assert.equal((await write('pipeline.configure', workspace, { enabled: true, ships_in_releases: true })).status, 'committed');
    assert.equal((await write('pipeline.stages_set', workspace, { stages: [
      { stage_id: 'build', name: 'Build' }, { stage_id: 'review', name: 'Review' }, { stage_id: 'wait', name: 'Wait' },
    ] })).status, 'committed');
    const add = title => write('pipeline.item_add', workspace, { title, section: 'now', size: 'small', sources: [{ note: 'Landing path preview' }] });
    const { result: { number } } = await add('Show a piece’s landing path during Review');
    const { result: { number: blocker } } = await add('Deploy admission repair');
    const blockerTopic = 'landing-path-approved-waiter';
    await control({ method: 'light_outcome', outcome: workspace_id, exists: true,
      topic: { id: blockerTopic, title: 'Deploy admission repair' } });
    const { result: { piece_id } } = await write('pipeline.piece_start', workspace, { numbers: [number], topic_id, stage_id: 'build' });
    const target = { piece_id };
    const { result: { piece_id: blockerPiece } } = await write('pipeline.piece_start', workspace,
      { numbers: [blocker], topic_id: blockerTopic, stage_id: 'build' });
    const enter = async (stage_id, left_outcome) => assert.equal((await write('pipeline.stage_enter', target, { stage_id, left_outcome })).status, 'committed');
    let base_commit = 'a'.repeat(40);
    const candidate_commit = 'b'.repeat(40), carry_commit = candidate_commit;
    await control({ method: 'targets', kind: 'release', operation_id: 'pipeline-landing-path-live', record: { release: 284, commit: base_commit, items: [],
      source: 'backfill', deployed_at: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00') } });
    const waiter = { piece_id: blockerPiece };
    assert.equal((await write('pipeline.freeze', waiter, { base_commit, head_commit: 'c'.repeat(40), files: ['tools/deploy.py'] })).status, 'committed');
    assert.equal((await write('pipeline.stage_enter', waiter, { stage_id: 'review', left_outcome: 'passed' })).status, 'committed');
    assert.equal((await write('pipeline.stage_enter', waiter, { stage_id: 'wait', left_outcome: 'approved' })).status, 'committed');
    const guardedPath = 'tools/landing/long-directory-name-to-check-wrapping-on-phones/gauntlet_admission.py';
    const saveReading = async (path, extra = {}) => {
      const { observation } = await view('pipeline_landing_path', target);
      const result = await write('pipeline.landing_path_record', target, { path, base_commit, candidate_commit, carry_commit,
        refusal: null, guarded_paths: [], evidence_required: [], blocking_waiters: [], observation, ...extra });
      assert.equal(result.status, 'committed');
    };
    const board = await open('pipeline-landing-board', `/?pipeline=${workspace_id}`);
    const detail = await open('pipeline-landing-record', `/?pipeline=${workspace_id}&item=${number}`, 'phone', 'dark');
    await ready(board);
    await ready(detail);
    const panel = `:is([data-key="piece:${piece_id}"], section[aria-label="Stages"]) .pl-landing-path`;
    const picture = async (page, name) => {
      await page.evaluate(`document.querySelector('${panel}').scrollIntoView({block:'center'})`);
      await shot(page, name);
    };
    const shows = async expected => {
      for (const [surface, visible] of [['board', board], ['item record', detail]]) {
        await visible.send('Page.bringToFront');
        await until(() => visible.evaluate(`document.querySelector('${panel}')?.textContent.includes(${JSON.stringify(expected)})`),
          `${surface} shows ${expected}`);
      }
    };
    await enter('review', 'passed');
    await shows('Next: freeze it.');
    await picture(board, 'landing-path-unfrozen');
    assert.equal((await write('pipeline.freeze', target, { base_commit, head_commit: candidate_commit, files: [guardedPath] })).status, 'committed');
    await shows('Frozen at bbbbbbbb');
    await picture(board, 'landing-path-unread');
    await saveReading('ordinary');
    await shows('Ordinary landing');
    for (const visible of [board, detail]) {
      const shown = await visible.evaluate(`document.querySelector('${panel}').textContent`);
      assert.ok(shown.includes('Still due: the auditor’s approval of this exact head, then the whole Node suite compared with live, then the landing slot.'));
      assert.equal(await visible.evaluate(`document.querySelectorAll('${panel}').length`), 1, 'Review has one landing path');
    }
    await picture(board, 'landing-path-ordinary');
    // The judged waiter opens the inferred window. An ordinary approval can enter Wait only after it closes.
    const beforeWindow = await view('pipeline_audit_window', workspace);
    assert.deepEqual([beforeWindow.open, beforeWindow.inferred], [true, true]);
    const held = await pipeline('pipeline.stage_enter', target, { stage_id: 'wait', left_outcome: 'approved' },
      { ...workspace, refusable: true });
    assert.deepEqual([held.status, held.error?.code], ['rejected', 'JUDGED_WINDOW_OPEN']);
    assert.equal((await view('pipeline_item', { ...workspace, number })).item.stage.stage_id, 'review');
    assert.equal((await write('pipeline.audit_window_set', workspace, { open: false })).status, 'committed');
    const afterWindow = await view('pipeline_audit_window', workspace);
    assert.deepEqual([afterWindow.open, afterWindow.inferred, afterWindow.revision], [false, false, beforeWindow.revision + 1]);
    await enter('wait', 'approved');
    await enter('review', 'passed');
    await shows('before the auditor’s approval');
    assert.ok(!(await board.evaluate(`document.querySelector('${panel}').textContent`)).includes('Still due'), 'stale reading does not show the old steps');
    await picture(board, 'landing-path-stale');
    await saveReading('ordinary');
    await shows('Ordinary landing');
    const approved = await board.evaluate(`document.querySelector('${panel}').textContent`);
    assert.ok(approved.includes('The auditor approved this exact head'));
    assert.ok(approved.includes('Still due: the whole Node suite compared with live, then the landing slot.'), 'the same already approved head has two steps left');
    await picture(board, 'landing-path-ordinary-approved');

    const compare = async (status, reason = null) => {
      const { observation } = await view('pipeline_landing_path', target);
      assert.equal((await write('pipeline.landing_path_compare', target,
        { observation, base_commit, candidate_commit, carry_commit, status, reason })).status, 'committed');
    };
    const failure = 'NEW FAILURES on the carry (not on live):\nThe comparison keeps <the reason> as text.';
    await compare('failed', failure);
    await shows('The landing slot waits for a pass.');
    assert.ok((await board.evaluate(`document.querySelector('${panel}').textContent`)).includes(failure));
    await picture(board, 'landing-path-node-failed');
    await compare('passed');
    await shows('found no new failure. Still due: the landing slot.');
    await picture(board, 'landing-path-node-passed');
    const shiftClock = delta => board.evaluate(`(()=>{
      const original = window.landingPathTestClock ??= Date.now;
      Date.now = () => original() + ${delta};
      document.dispatchEvent(new Event('visibilitychange'));
    })()`);
    await board.send('Page.bringToFront');
    await shiftClock(3 * 24 * 60 * 60 * 1000);
    await until(() => board.evaluate(`document.querySelector('${panel}')?.textContent.includes('that result has expired')`),
      'the comparison expires after three days');
    await picture(board, 'landing-path-node-expired');
    await shiftClock(0);
    await shows('found no new failure. Still due: the landing slot.');

    await enter('wait', 'approved');
    await saveReading('ordinary');
    const verdict = (words, operation) => control({ method: 'agent_message', operation_id: operation, topic_id,
      sender: 'fixture-landing-auditor', whole_topic: true, body: `(codex) ${words} item ${number}, round 1 at ${carry_commit}`,
      post_args: { divergence_reason: 'Exact source review in the release fixture' } });
    const { result: { message_id: audit } } = await verdict('ship —', 'landing-offer-ship');
    const offerArgs = { base_commit, carry_commit, audit: { message_id: audit, revision: 1 },
      argv: ['/usr/bin/python3', '-I', '/fixture/tools/landing/land_detached.py', `/fixture/work/${number}-land`] };
    const offer = () => pipeline('pipeline.landing_path_offer', target, offerArgs, { ...workspace, sender: 'fixture-notebook-agent' });
    const { result: firstOffer } = await offer();
    assert.equal(firstOffer.changed, true);
    assert.deepEqual((await offer()).result, { changed: false, message_id: firstOffer.message_id });
    await shows('Ready to land. The command is with fixture-notebook-agent');
    assert.equal(await board.evaluate(`[...document.querySelector('${panel}').querySelectorAll('strong')].at(-1).textContent`), 'Ready to land.');
    await picture(board, 'ordinary-offer-ready');
    await picture(detail, 'ordinary-offer-ready-phone');
    await verdict('Hold', 'landing-offer-hold');
    await shows('before an Audit hold');
    assert.equal(await board.evaluate(`document.querySelector('${panel}').textContent.includes('Ready to land')`), false);
    await picture(board, 'ordinary-offer-held');
    await verdict('ship —', 'landing-offer-hold-resolved');
    await shows('Ready to land.');

    base_commit = 'd'.repeat(40);
    await control({ method: 'targets', kind: 'release', operation_id: 'pipeline-landing-path-live-again', record: {
      release: 285, commit: base_commit, items: [], source: 'backfill', deployed_at: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
    } });
    await shows('before a release went live');
    await saveReading('ordinary');
    await shows('before live moved. Still due: a fresh comparison, then the landing slot.');
    const previous = await board.evaluate(`[...document.querySelector('${panel}').querySelectorAll('code')].map(code=>code.textContent)`);
    assert.deepEqual(previous, ['dddddddd', 'aaaaaaaa'], 'the reading and the earlier comparison name their own live commits');
    await picture(board, 'landing-path-node-live-moved');

    await saveReading('judged', { guarded_paths: [guardedPath], evidence_required: ['Hosted Checks', 'Protected Verdict'],
      blocking_waiters: [blocker] });
    await shows('Judged landing');
    for (const visible of [board, detail]) {
      const shown = await visible.evaluate(`(()=>{const e=document.querySelector('${panel}'), link=e.querySelector('a');
        return {words:e.textContent, href:link?.getAttribute('href'), fits:e.scrollWidth<=e.clientWidth};})()`);
      for (const word of [guardedPath, 'Hosted Checks · Protected Verdict', `Blocked until ${blocker} ships. It’s approved and waiting.`]) assert.ok(shown.words.includes(word), word);
      assert.equal(shown.href, `?pipeline=${workspace_id}&item=${blocker}`);
      assert.equal(shown.fits, true, 'long guard paths wrap at the available width');
    }
    await picture(detail, 'landing-path-judged-phone');
    await picture(board, 'landing-path-judged');
    await saveReading('judged', { guarded_paths: [guardedPath], evidence_required: ['Hosted Checks', 'Protected Verdict'] });
    await shows('Nothing waiting blocks it.');
    const refusal = 'The guard could not read <candidate> & its base.';
    await saveReading('uncertain', { refusal });
    await shows(refusal);
    const uncertain = await board.evaluate(`document.querySelector('${panel}').textContent`);
    assert.ok(uncertain.includes('Landing path uncertain'));
    assert.ok(!uncertain.includes('Judged landing') && !uncertain.includes('Ordinary landing'));
    await picture(board, 'landing-path-uncertain');
    for (const visible of [board, detail]) {
      assert.deepEqual(visible.errors, []);
      await visible.close();
    }
  });

  await check('pipeline turning it on is one tap from the outcome page, and one line and Return adds an item whose words and size are set in place', async () => {
    const o = await open('pipeline-outcome-off', '/?workspace=w1');
    const line = await until(() => o.evaluate(`(()=>{const l=document.getElementById('pipeline-line');return l&&!l.hidden&&l.getClientRects().length>0&&l.textContent})()`), 'the outcome page offers Turn on');
    assert.equal(line, 'Pipeline: off · Turn on', 'its owner is offered Turn on while it is off');
    await reachLink(o, '#pipeline-line a');
    await o.point('#pipeline-line a');
    await until(() => o.evaluate('document.body?.dataset.ready==="true" && location.search==="?pipeline=w1"').catch(() => false), 'Turn on opens the pipeline page');
    const off = await o.evaluate(`(()=>{const shown=e=>Boolean(e)&&e.getClientRects().length>0;return {button:shown(document.querySelector('[data-role=turn-on]')),
      people:shown(document.getElementById('topic-people')),rail:shown(document.getElementById('pipeline-navigation')),
      named:[...document.querySelectorAll('main h2, main h3')].filter(shown).some(h=>/people/i.test(h.textContent))}})()`);
    assert.deepEqual(off, { button: true, people: false, rail: false, named: false }, 'one Turn on, no People heading, and no Pipeline row in the rail while it is off');
    const before = await loaded(o);
    await o.point('[data-role=turn-on]');
    await until(async () => (await focused(o)).label === 'Pipeline title', 'on, focus goes to its title, which changes in place');
    assert.equal((await view('pipeline', { workspace_id: 'w1', limit: 1 })).pipeline.enabled, true);
    await until(() => o.evaluate(`document.querySelector('#pipeline-links a')?.textContent==='Pipeline'`), 'the rail shows its Pipeline row, live');
    assert.equal(await o.evaluate(`document.querySelector('#pipeline-links a').getAttribute('aria-current')`), 'page');
    await showAll(o);
    // One line at the top of each section, every one shown while empty, about a sentence wide.
    const lines = await o.evaluate(`[...document.querySelectorAll('.pl-line-input')].map(i=>[i.closest('section').getAttribute('aria-label'),i.placeholder,i.getBoundingClientRect().width])`);
    assert.deepEqual(lines.map(([section, placeholder]) => [section, placeholder]), [['Now', 'Add an item…'], ['Next', 'Add an item…'], ['Later', 'Add an item…'], ['Candidates', 'Add an item…']]);
    for (const [section, , width] of lines) assert.ok(width <= 36 * 16, `${section}'s line is a sentence wide, not the page's (${width}px)`);
    await type(o, '[data-key="add:next"] input', 'Say which release is live');
    await o.key('Enter');
    await until(async () => (await drawn(o, 'Next')).join() === '1', 'Return adds it, last in Next');
    const added = await o.evaluate(`(()=>{const n=document.querySelector('[data-key="add:next"] .pl-line-note');return {note:n?.textContent,
      line:document.querySelector('[data-key="add:next"] input').value,words:Boolean(document.querySelector('[data-key="item:1"] [data-role=words]')),
      sizes:[...document.querySelectorAll('[data-key="item:1"] .pl-size')].map(b=>[b.textContent,b.getAttribute('aria-pressed')])}})()`);
    assert.deepEqual(added, { note: 'Added 1, last in Next. Words and a size are optional; set them on it below.', line: '', words: true,
      sizes: [['S', 'false'], ['M', 'false'], ['L', 'false']] }, 'the line clears, says what it did, and opens the item’s words and size in place');
    const line1 = await focused(o);
    assert.deepEqual([line1.role, line1.key], ['add-title', 'add:next'], 'focus stays on the line, for the next title');
    assert.deepEqual([(await record(1)).title, (await record(1)).raised_by], ['Say which release is live', facts.actor]);
    // Size is a chip, saved on its tap; words save on ⌘Return or when the reader clicks away.
    await tap(o, '[data-key="item:1"] [data-role=size-small]');
    await until(() => o.evaluate(`document.querySelector('[data-key="item:1"] [data-role=size-small]')?.getAttribute('aria-pressed')==='true'`), 'the S chip is pressed');
    assert.equal((await record(1)).size, 'small');
    await type(o, '[data-key="item:1"] [data-role=words]', 'The page says which release is live.');
    await o.key('Enter', 4);
    await until(async () => (await record(1)).description === 'The page says which release is live.', 'its words saved on ⌘Return');
    await until(() => o.evaluate(`document.querySelector('[data-key="item:1"] .pl-details-note')?.textContent==='Saved.'`), 'and it says so');
    assert.equal(await o.evaluate(`[...document.querySelectorAll('button')].filter(b=>/^\\s*save\\s*$/i.test(b.textContent)).length`), 0, 'no Save button anywhere');
    // The owner's title, in place: Return saves it.
    await tap(o, '.pl-title-input'); await o.key('a', 4); await o.send('Input.insertText', { text: 'Release pipeline' }); await o.key('Enter');
    await until(async () => (await view('pipeline', { workspace_id: 'w1', limit: 1 })).pipeline.title === 'Release pipeline', 'the title saved on Return');
    await until(() => o.evaluate(`document.querySelector('#pipeline-links a')?.textContent==='Release pipeline'`), 'the rail row says it, live');
    assert.equal(await loaded(o), before, 'all with no reload');
    await shot(o, 'pipeline-turned-on');
    assert.deepEqual(o.errors, []); await o.close();
  });

  await check('pipeline a busy Theseus while stages are changed says so in plain words with Try again, keeps the stage name being typed, and the page never prints null', async () => {
    // Item 192. Theseus answers every pipeline read of the page with its own busy refusal (503 SERVER_BUSY, its own
    // words), as its full read lane does, until the check withdraws it; changes still go through. The check reads
    // Core in the background lane, which the refusal leaves alone.
    const BUSY = { method: 'read_fault', name: 'pipeline', read_class: 'foreground', status: 503,
      body: { error: { code: 'SERVER_BUSY', message: 'This read could not enter its bounded lane.', retryable: true } }, count: 10000 };
    const stages = async () => (await (await fetch(facts.origin + '/api/view', { method: 'POST', headers: { Authorization: `Bearer ${facts.token}`, Origin: facts.origin,
      'Content-Type': 'application/json', 'X-AIM-Read-Class': 'background' }, body: JSON.stringify({ name: 'pipeline', args: { workspace_id: 'w1', limit: 1 } }) })).json()).pipeline?.stages.map(stage => stage.name) ?? [];
    const refused = async () => (await control({ method: 'admission_events' })).events.filter(event => event.event === 'fault-applied' && event.name === 'pipeline').length;
    // What the page shows, whole: the words a person reads on it and in the page's status line.
    const shown = p => p.evaluate(`(()=>({page:document.getElementById('pipeline-page').innerText,status:document.getElementById('app-status').hidden?'':document.getElementById('app-status').textContent}))()`);
    // Every null, undefined or server word for being busy the page shows, each as found.
    const unplain = text => [...text.matchAll(/null|undefined|bounded lane|request lane|retain its operation/g)].map(found => found[0]);
    const said = (p, key) => p.evaluate(`[...document.querySelectorAll('[data-key="${key}"] [role=status]')].map(e=>e.textContent)`);
    const addStage = async (p, name) => { await type(p, '[data-key="add-stage"] input', name); await p.key('Enter'); };
    const busyStages = async () => {
      const p = await open('pipeline-busy', '/?pipeline=w1');
      await ready(p);
      await tap(p, '[data-role=edit-stages]');
      await until(() => p.evaluate(`Boolean(document.querySelector('[data-key="add-stage"] input'))`), 'Change stages opens its lines');
      await addStage(p, 'Build');
      await until(() => p.evaluate(`[...document.querySelectorAll('[data-role=stage-name]')].map(i=>i.value).join()==='Build'`), 'a stage added while Theseus answers shows');
      // Tony's moment: a stage added while every read of the page is refused as busy.
      await control(BUSY);
      await addStage(p, 'Review');
      await until(async () => (await stages()).join() === 'Build,Review', 'Review is saved');
      await until(async () => (await said(p, 'add-stage')).length > 0, 'the page says what happened under the line');
      const busy = await shown(p);
      assert.deepEqual({ said: await said(p, 'add-stage'), unplain: unplain(busy.page), status: busy.status },
        { said: ['Saved. Theseus was busy, so this page does not show it yet. Try again'], unplain: [], status: '' },
        'a busy Theseus said in plain words, with Try again, under the line it was added on; no null, and none of the server’s own words');
      assert.equal(await p.evaluate(`document.querySelector('[data-key="add-stage"] input').value`), '', 'the line is clear: Review is saved');
      // The stage name being typed, while live changes are read and refused as busy, keeps its words, focus and caret.
      await tap(p, '[data-role=stage-name]');
      await p.key('a', 4); await p.send('Input.insertText', { text: 'Build it' });
      for (const sized of [false, true]) {
        const before = await refused();
        await pipeline('pipeline.configure', { workspace_id: 'w1' }, { enabled: true, sized });
        await until(async () => (await refused()) > before, 'the page reads the live change and Theseus refuses it as busy');
      }
      const typing = await focused(p);
      assert.deepEqual([typing.role, typing.value, await p.evaluate('document.activeElement.selectionStart')], ['stage-name', 'Build it', 'Build it'.length],
        'the name being typed keeps its words, its focus and its caret');
      const still = await shown(p);
      assert.deepEqual({ said: await said(p, 'add-stage'), unplain: unplain(still.page), status: still.status },
        { said: ['Saved. Theseus was busy, so this page does not show it yet. Try again'], unplain: [], status: '' }, 'the busy line stays where it was said');
      await p.evaluate(`document.querySelector('[data-key="add-stage"]').scrollIntoView({block:'center'})`);
      await shot(p, 'pipeline-busy-laptop-light');
      // Return on the name, still busy: the page does not show Review yet, so it reads before it sends the name on
      // a revision Theseus has moved past; that read is refused, so nothing is sent and the stage says so, keeping the name.
      const build = await p.evaluate(`document.querySelector('[data-role=stage-name]').closest('[data-key]').dataset.key`);
      assert.deepEqual(await said(p, build), [], 'nothing is said on the stage before Return');
      const asked = await refused();
      await p.key('Enter');
      await until(async () => (await said(p, build)).join() === 'Not saved: Theseus was busy. Try again', 'the stage says it is not saved');
      assert.ok(await refused() > asked, 'the page read before sending, and Theseus refused the read');
      assert.deepEqual({ stage: await said(p, build), added: await said(p, 'add-stage'), name: await p.evaluate(`document.querySelector('[data-key="${build}"] [data-role=stage-name]').value`),
        core: await stages(), unplain: unplain((await shown(p)).page) },
      { stage: ['Not saved: Theseus was busy. Try again'], added: ['Saved. Theseus was busy, so this page does not show it yet. Try again'], name: 'Build it',
        core: ['Build', 'Review'], unplain: [] }, 'the name not saved and kept, Review saved: each said where it was made');
      // A new stage typed on its line, still busy: the same read first is refused, so it is not sent. Its title is
      // kept on a line of its own under the add line, said as not saved beside it, and Review stays said as saved
      // under the add line, with one Try again between them. The title is corrected where it stands, and the next
      // one typed on the add line meanwhile stays there.
      const held = '[data-key^="held:add-stage:"]';
      const asked2 = await refused();
      await addStage(p, 'Shp');
      await until(async () => (await said(p, 'add-stage')).length === 1 && (await p.evaluate(`document.querySelectorAll('${held}').length`)) === 1, 'the title not saved is kept under the line');
      assert.ok(await refused() > asked2, 'the page read before sending, and Theseus refused the read');
      const lines = () => p.evaluate(`({line:document.querySelector('[data-key="add-stage"] input').value,held:[...document.querySelectorAll('${held} input')].map(i=>i.value),
        heldSaid:[...document.querySelectorAll('${held} [role=status]')].map(e=>e.textContent),
        tries:document.querySelectorAll('[data-key="add-stage"] [data-role=try-again], ${held} [data-role=try-again]').length})`);
      assert.deepEqual({ added: await said(p, 'add-stage'), ...await lines(), core: await stages() },
        { added: ['Saved. Theseus was busy, so this page does not show it yet.'], line: '', held: ['Shp'], heldSaid: ['Not saved: Theseus was busy. Try again'], tries: 1, core: ['Build', 'Review'] },
        'Shp is kept and not saved, beside its own words; Review is said to be saved; the line is clear');
      // Emptying a held title, then Escape, lets it go without sending; focus returns to the add line.
      await addStage(p, 'Gone');
      await until(() => p.evaluate(`document.querySelectorAll('${held}').length===2`), 'Gone is kept too');
      const gone = await p.evaluate(`[...document.querySelectorAll('${held}')].find(f=>f.querySelector('input').value==='Gone').dataset.key`);
      await tap(p, `[data-key="${gone}"] input`); await p.key('a', 4); await p.key('Backspace'); await p.key('Escape');
      await until(() => p.evaluate(`document.querySelectorAll('${held}').length===1`), 'empty Escape lets Gone go');
      const left = await focused(p);
      assert.deepEqual([left.key, left.role, left.value, (await lines()).held, await stages()], ['add-stage', 'add-title', '', ['Shp'], ['Build', 'Review']],
        'focus is on the Add a stage line; Shp stays; nothing was sent');
      await tap(p, `${held} input`); await p.key('a', 4); await p.send('Input.insertText', { text: 'Ship' });
      await type(p, '[data-key="add-stage"] input', 'Rev');
      assert.deepEqual(await lines(), { line: 'Rev', held: ['Ship'], heldSaid: ['Not saved: Theseus was busy. Try again'], tries: 1 }, 'each kept where it was typed');
      await p.evaluate(`document.querySelector('[data-key="add-stage"]').scrollIntoView({block:'center'})`);
      await shot(p, 'pipeline-busy-held');
      // Try again while Theseus is still busy reads again, is refused, and says the same.
      const before = await refused();
      await tap(p, `[data-key="${build}"] [data-role=try-again]`);
      await until(async () => (await refused()) > before, 'Try again reads the page again');
      await until(async () => (await said(p, build)).join() === 'Not saved: Theseus was busy. Try again', 'still busy, it says so again');
      assert.equal(await p.evaluate(`document.querySelector('[data-key="${build}"] [data-role=stage-name]').value`), 'Build it');
      // The kept title's Try again, then Return on it, while Theseus is still busy: each reads again and is refused,
      // the title stays as corrected, and focus, on what the send took away, goes back onto the title.
      for (const how of ['Try again', 'Return']) {
        await tap(p, `${held} input`);
        const asked3 = await refused();
        if (how === 'Try again') await tap(p, `${held} [data-role=try-again]`); else await p.key('Enter');
        await until(async () => (await refused()) > asked3 && (await lines()).heldSaid.length === 1, `${how}: the page reads again and Ship is said again`);
        const back = await focused(p);
        assert.deepEqual([back.role, back.value, (await lines()).held, (await lines()).heldSaid], ['held-title', 'Ship', ['Ship'], ['Not saved: Theseus was busy. Try again']],
          `${how}: focus is back on Ship, still kept`);
      }
      // Theseus answers again: Try again reads the page, then saves the name.
      await control({ method: 'read_fault_clear' });
      await tap(p, `[data-key="${build}"] [data-role=try-again]`);
      await until(async () => (await stages()).join() === 'Build it,Review', 'Try again saves the name typed');
      await until(() => p.evaluate(`[...document.querySelectorAll('[data-role=stage-name]')].map(i=>i.value).join()==='Build it,Review'`), 'the page shows both stages');
      // The name's field showed its words before they were sent, so the page is drawn again from the read after the
      // save only when the stage says Saved. A press is made on that page: a repaint landing while a button is held
      // down takes the button away under it, and the press does nothing.
      await until(async () => (await said(p, build)).join() === 'Saved.', 'the page read after the name is saved says so on its stage');
      // The kept title's Try again adds the words it shows, once; the line keeps what was typed on it.
      assert.deepEqual((await lines()).held, ['Ship'], 'a repaint keeps the title as corrected');
      await tap(p, `${held} input`);
      await tap(p, `${held} [data-role=try-again]`);
      await until(async () => (await stages()).join() === 'Build it,Review,Ship', 'Try again adds Ship');
      await until(() => p.evaluate(`[...document.querySelectorAll('[data-role=stage-name]')].map(i=>i.value).join()==='Build it,Review,Ship'`), 'the page shows Ship');
      assert.deepEqual(await lines(), { line: 'Rev', held: [], heldSaid: [], tries: 0 }, 'Ship is added, and Rev stays on the line');
      const added = await focused(p);
      assert.deepEqual([added.key, added.role, added.value], ['add-stage', 'add-title', 'Rev'], 'Ship added, focus goes to the Add a stage line, where Rev is');
      await until(() => p.evaluate(`!document.querySelector('#pipeline-page [data-role=try-again]')`), 'nothing busy is left to try again');
      assert.deepEqual(unplain((await shown(p)).page), []);
      assert.doesNotMatch((await shown(p)).page, /busy/);
      assert.deepEqual(p.errors, []); await p.close();
      // How a busy moment looks, light and dark, on a laptop and a phone.
      for (const [size, theme] of COMBOS.slice(1)) {
        const q = await open(`pipeline-busy-${size}-${theme}`, '/?pipeline=w1', size, theme);
        await ready(q);
        await tap(q, '[data-role=edit-stages]');
        await until(() => q.evaluate(`Boolean(document.querySelector('[data-key="add-stage"] input'))`), `${size} ${theme}: Change stages opens its lines`);
        await control(BUSY);
        await addStage(q, `Seen ${size} ${theme}`);
        await until(async () => (await said(q, 'add-stage')).join() === 'Saved. Theseus was busy, so this page does not show it yet. Try again', `${size} ${theme}: the busy line shows`);
        const seen = await q.evaluate(`(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth,text:document.getElementById('pipeline-page').innerText}))()`);
        assert.ok(seen.scroll <= seen.width, `${size} ${theme}: no sideways scroll (${seen.scroll} of ${seen.width})`);
        assert.deepEqual(unplain(seen.text), []);
        await q.evaluate(`document.querySelector('[data-key="add-stage"]').scrollIntoView({block:'center'})`);
        await shot(q, `pipeline-busy-${size}-${theme}`);
        await control({ method: 'read_fault_clear' });
        assert.deepEqual(q.errors, []); await q.close();
      }
    };
    // However this check ends, the server answers as itself again for the checks after it.
    try { await busyStages(); } finally { await control({ method: 'read_fault_clear' }); }
  });

  await check('pipeline the ⋯ menu steers by pointer and keyboard, ⌘↑ moves a focused row, and Undo and Restore put it back', async () => {
    for (const title of ['Fold the shipped list', 'Make the rail shorter']) await pipeline('pipeline.item_add', { workspace_id: 'w1' }, { title, section: 'next', sources: [{ note: 'the check' }] });
    assert.deepEqual(await kept('next'), [1, 2, 3]);
    const p = await open('pipeline-steer', '/?pipeline=w1');
    await ready(p);
    await until(async () => (await drawn(p, 'Next')).join() === '1,2,3', 'the rows are drawn in order');
    // The keyboard: ⋯ opens the menu with focus in it, the arrows move through it, Escape closes it back onto ⋯.
    await tap(p, '[data-key="item:3"] [data-role=steer]');
    await until(async () => (await focused(p)).text === 'Move up⌘↑', 'the menu opens with its first item focused');
    assert.deepEqual(await menu(p, 3), ['Move up', 'Move to Now', 'Move to Later', 'Move to Candidates', 'Open its record', 'Drop…'],
      'the last row moves up but not down, and its own section is left out');
    assert.equal(await p.evaluate(`document.querySelector('[data-key="item:3"] [data-role=steer]').getAttribute('aria-expanded')`), 'true');
    await p.key('ArrowDown');
    assert.equal((await focused(p)).text, 'Move to Now');
    await p.key('Escape');
    await until(async () => (await focused(p)).label === 'Steer 3', 'Escape closes it and gives focus back to ⋯');
    assert.equal(await p.evaluate(`document.querySelectorAll('.pl-menu').length`), 0);
    // ⌘↑ on the focused row moves it up one; the row says so, with Undo.
    await p.key('ArrowUp', 4);
    await until(async () => (await kept('next')).join() === '1,3,2', '⌘↑ moves 3 above 2');
    await until(async () => (await drawn(p, 'Next')).join() === '1,3,2', 'and the page shows it');
    assert.equal((await focused(p)).key, 'item:3', 'focus stays on the row that moved');
    const moved = await p.evaluate(`document.querySelector('[data-key="item:3"] .pl-note')?.textContent`);
    assert.match(moved, /^Moved above 2 by you, .+\.Undo$/);
    await tap(p, '[data-key="item:3"] [data-role=undo]');
    await until(async () => (await kept('next')).join() === '1,2,3', 'Undo puts it back');
    await until(async () => (await drawn(p, 'Next')).join() === '1,2,3', 'and the page shows it');
    // The pointer: Move to Later, then Drop… on a row not being built drops it at once, and Restore brings it back.
    await tap(p, '[data-key="item:2"] [data-role=steer]');
    await pick(p, 2, 'Move to Later');
    await until(async () => (await kept('later')).join() === '2', 'Move to Later moves it');
    await until(async () => (await drawn(p, 'Later')).join() === '2', 'and the page shows it');
    await tap(p, '[data-key="item:2"] [data-role=steer]');
    await pick(p, 2, 'Drop…');
    await until(async () => (await kept('dropped')).join() === '2', 'Drop… on an item not being built drops it');
    await until(() => p.evaluate(`Boolean(document.querySelector('section[aria-label=Dropped] [data-key="item:2"] [data-role=undo]'))`), 'it shows under Dropped, with Restore');
    await tap(p, 'section[aria-label=Dropped] [data-key="item:2"] [data-role=undo]');
    await until(async () => (await kept('later')).join() === '2', 'Restore puts it back in Later');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('pipeline an item being built has its own ⋯ and Drop… asks first, Keep it changes nothing; a stage entered elsewhere shows live, leaving the line being typed alone; the owner’s word moves it on', async () => {
    await pipeline('pipeline.stages_set', { workspace_id: 'w1' }, { stages: [{ stage_id: 'build', name: 'Build' },
      { stage_id: 'review', name: 'Review', gate: { owner: true, words: 'say when the review reads well.' } }] });
    const { result: { number } } = await pipeline('pipeline.item_add', { workspace_id: 'w1' }, { title: 'Build me', section: 'now', size: 'medium', sources: [{ note: 'the check' }] });
    const { result: { piece_id: piece } } = await pipeline('pipeline.piece_start', { workspace_id: 'w1' }, { numbers: [number], topic_id: await pieceTopic(control, facts, 'pipeline-underway-topic', 'Read here'), stage_id: 'build' });
    const p = await open('pipeline-underway', '/?pipeline=w1');
    await ready(p);
    const card = `[data-key="piece:${piece}"]`, item = `${card} [data-key="item:${number}"]`;
    await until(() => p.evaluate(`document.querySelector('${card} .pl-chip[aria-current=step]')?.textContent==='Build'`), 'the piece card shows it in Build');
    await tap(p, `${item} [data-role=steer]`);
    await until(async () => (await focused(p)).text === 'Open its record', 'its ⋯ opens with focus in the menu');
    assert.deepEqual(await menu(p, number), ['Open its record', 'Set aside to Later…', 'Drop…'], 'an item being built is not ordered or moved from its card');
    await pick(p, number, 'Drop…');
    const asked = await until(() => p.evaluate(`document.querySelector('${item} .pl-confirm')?.textContent`), 'Drop… asks first');
    assert.equal(asked, `Drop ${number}? It is being built now, so this stops work under way. Drop itKeep it`);
    assert.equal((await focused(p)).role, 'drop-keep', 'focus goes to Keep it');
    await p.point(`${item} [data-role=drop-keep]`);
    await until(() => p.evaluate(`!document.querySelector('.pl-confirm')`), 'Keep it closes the question');
    assert.equal((await focused(p)).label, `Steer ${number}`, 'and gives focus back to ⋯');
    const still = await record(number);
    assert.deepEqual([still.section, still.pieces.length, still.pieces[0].stage?.stage_id], ['now', 1, 'build'], 'Keep it changes nothing');
    // Half a title typed in Next's line while an agent, elsewhere, moves the piece into Review.
    await type(p, '[data-key="add:next"] input', 'Half typed');
    const before = await loaded(p);
    const review = await seedAsk(control, { operation_id: 'pipeline-review-question', topic_id: 'pipeline-underway-topic',
      body: 'Does the review read well?' }, facts.actor, ['Approve', 'Revise']);
    const entered = await pipeline('pipeline.stage_enter', { piece_id: piece },
      { stage_id: 'review', left_outcome: 'approved', ask_message_id: review.result.message_id }, { sender: 'agent' });
    assert.equal(entered.status, 'committed');
    await until(() => p.evaluate(`document.querySelector('${card} .pl-chip[aria-current=step]')?.textContent==='Review'`), 'Review shows on the card, live');
    const gate = await p.evaluate(`(()=>({you:document.querySelector('${card} .pl-gate-you')?.textContent,done:document.querySelector('${card} [data-role=leave]')?.textContent,
      chips:[...document.querySelectorAll('${card} .pl-chip')].map(c=>c.className.replace('pl-chip ',''))}))()`);
    assert.deepEqual(gate, { you: 'Waiting on you: say when the review reads well.', done: 'Done with this stage', chips: ['done', 'now'] });
    assert.equal(await loaded(p), before, 'with no reload');
    const kept_ = await focused(p);
    assert.deepEqual([kept_.key, kept_.value], ['add:next', 'Half typed'], 'what was being typed keeps its focus and its words');
    assert.equal(await p.evaluate(`document.activeElement.selectionStart`), 'Half typed'.length, 'and its caret');
    const nextBeforeEscape = await kept('next');
    await p.key('Escape');
    await until(async () => (await kept('next')).length === nextBeforeEscape.length + 1, 'Escape adds the title kept through the live change');
    const nextAfterEscape = await kept('next');
    assert.deepEqual(nextAfterEscape.slice(0, -1), nextBeforeEscape, 'existing Next items retain their order');
    assert.equal((await record(nextAfterEscape.at(-1))).title, 'Half typed', 'Core holds the exact Escape-created title');
    assert.equal(await p.evaluate(`document.querySelector('[data-key="add:next"] input').value`), '', 'the add line clears after saving');
    await shot(p, 'pipeline-underway');
    // The owner's word: Done with this stage finishes the piece.
    await tap(p, `${card} [data-role=leave]`);
    await until(async () => Boolean((await record(number)).shipped?.done_ms), 'Done with this stage finishes it');
    await until(() => p.evaluate(`[...document.querySelectorAll('section[aria-label=Done] .pl-shipped-title')].map(a=>a.textContent).includes('Build me')`), 'it shows under Done');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('pipeline an item being built is set aside to Later in one line: Escape keeps it, and Return with why closes its piece and moves every item of it, its stages kept; the why being typed keeps its words through a live change', async () => {
    const add = async title => (await pipeline('pipeline.item_add', { workspace_id: 'w1' }, { title, section: 'now', size: 'small', sources: [{ note: 'the check' }] })).result.number;
    const first = await add('Set me aside'), second = await add('And me');
    const { result: { piece_id: piece } } = await pipeline('pipeline.piece_start', { workspace_id: 'w1' }, { numbers: [first, second], topic_id: await pieceTopic(control, facts, 'pipeline-aside-topic', 'Read here'), stage_id: 'build' });
    const later = [...await kept('later'), first, second].join();
    const p = await open('pipeline-aside', '/?pipeline=w1');
    await ready(p);
    const card = `[data-key="piece:${piece}"]`, item = `${card} [data-key="item:${first}"]`;
    await until(() => p.evaluate(`Boolean(document.querySelector('${item} [data-role=steer]'))`), 'the piece card is drawn');
    await tap(p, `${item} [data-role=steer]`);
    assert.deepEqual(await menu(p, first), ['Open its record', 'Set aside to Later…', 'Drop…']);
    await pick(p, first, 'Set aside to Later…');
    const asked = await until(async () => { const f = await focused(p); return f.role === 'aside-note' && f; }, 'one line asks why, focused');
    assert.equal(asked.label, `Why set ${first} and ${second} aside to Later`);
    await p.key('Escape');
    await until(async () => (await focused(p)).label === `Steer ${first}`, 'Escape closes the line and gives focus back to ⋯');
    assert.deepEqual([(await record(first)).section, await p.evaluate(`Boolean(document.querySelector('[data-role=aside-note]'))`)], ['now', false], 'Escape changes nothing');
    await tap(p, `${item} [data-role=steer]`);
    await pick(p, first, 'Set aside to Later…');
    await until(async () => (await focused(p)).role === 'aside-note', 'the line asks again');
    // Half a reason typed while an agent, elsewhere, adds an item to Next: the page shows it live and the reason keeps its words.
    await p.send('Input.insertText', { text: 'The tests miss' });
    const before = await loaded(p), next = (await drawn(p, 'Next')).length;
    await pipeline('pipeline.item_add', { workspace_id: 'w1' }, { title: 'Added elsewhere', section: 'next', sources: [{ note: 'the check' }] }, { sender: 'agent' });
    await until(async () => (await drawn(p, 'Next')).length === next + 1, 'the item added elsewhere shows in Next, live');
    assert.equal(await loaded(p), before, 'with no reload');
    const typing = await focused(p);
    assert.deepEqual([typing.role, typing.key, typing.value], ['aside-note', `aside:${first}`, 'The tests miss'], 'the reason being typed keeps its focus and its words');
    assert.equal(await p.evaluate(`document.activeElement.selectionStart`), 'The tests miss'.length, 'and its caret');
    await p.send('Input.insertText', { text: ' the real case' });
    await p.key('Enter');
    await until(async () => (await drawn(p, 'Later')).join() === later, 'every item of the piece moves last in Later, the one set aside first');
    assert.equal((await kept('later')).join(), later);
    assert.equal(await p.evaluate(`Boolean(document.querySelector('${card}'))`), false, 'its piece has left Now');
    const note = await p.evaluate(`document.querySelector('section[aria-label=Later] [data-key="item:${second}"] .pl-note')?.textContent`);
    assert.match(note, new RegExp(`^Set aside to Later with ${first} by you, .+, after Build: The tests miss the real case`));
    const last = (await record(second)).pieces[0].stages_so_far.at(-1);
    assert.deepEqual([last.left_outcome, last.left_note], ['set aside', 'Set aside: The tests miss the real case']);
    await shot(p, 'pipeline-aside');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // Only the starred row under a topic in the left outline has the full source menu.
  const starRoot = async id => {
    const star = await control({ method: 'stack_act', operation_id: 'pipeline-star-' + id, sender: facts.actor,
      kind: 'message.star', message_id: id, args: { starred: true } });
    assert.equal(star.status, 'committed');
  };
  const visible = (p, selector) => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`);
  const messageMenu = 'body > .message-menu-list[role=menu][aria-label="This message"]';
  const addToPipeline = messageMenu + ' button[data-menu-label="Add to pipeline"]';
  const checkSource = async (p, id, words, action) => {
    const from = p.calls.length;
    await tap(p, action);
    await until(() => p.calls.slice(from).some(({ payload }) => payload?.name === 'source' &&
      payload.args?.kind === 'message' && payload.args.id === id), 'the Reader requests this message');
    await until(() => p.evaluate(`document.querySelector('#reader').open &&
      [...document.querySelectorAll('#source-body > [data-start]:not(.md-quote)')].map(e=>e.textContent).join('').trim() === ${JSON.stringify(words)}`),
    'the Reader shows this message’s authored words');
  };
  const offerFromOutline = async (p, id, words) => {
    const row = `#outline a.ol-dossier[data-dossier-id="${id}"]`;
    await until(() => p.evaluate(`document.body?.dataset.ready === 'true' &&
      document.querySelector('#messages .reply-stack[data-dossier="${id}"] [data-id="${id}"]') &&
      Boolean(document.querySelector('#pipeline-links a[data-href="?pipeline=w1"]'))`).catch(() => false),
    'the opening message and its pipeline are loaded');
    const disclosure = '#outline .ol-outcome[data-workspace-id="w1"] > .ol-row > .ol-disclosure';
    await until(() => p.evaluate(`!document.documentElement.hasAttribute('data-rails-reading') &&
      Boolean(document.querySelector('${disclosure}')?.getClientRects().length)`), 'the outcome is drawn in the left outline');
    if (await p.evaluate(`document.querySelector('${disclosure}').getAttribute('aria-expanded') === 'false'`)) await tap(p, disclosure);
    await reachLink(p, row);
    await p.point(row, 'move');
    const box = await p.box(row), x = box.x + box.width / 2, y = box.y + box.height / 2;
    assert.equal(await p.evaluate(`document.querySelector('${row}').contains(document.elementFromPoint(${x},${y}))`), true,
      'the starred row receives the context click');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await p.send('Input.dispatchMouseEvent', { type, x, y, button: 'right', clickCount: 1 });
    }
    const action = addToPipeline + ':enabled:not([aria-disabled=true])';
    await until(() => visible(p, action), 'the outline menu offers Add to pipeline');
    await checkSource(p, id, words, action);
    await until(async () => (await focused(p)).role === 'add-title', 'the source opens a focused Candidate title');
  };

  await check('pipeline a message in the Reader becomes a Candidate in one line, and the outcome page links the pipeline', async () => {
    assert.equal((await view('pipeline', { workspace_id: 'w1', limit: 1 })).pipeline?.enabled, true, 'Turn on enabled w1');
    const body = 'Could the page say which release is live? It would save a question each morning.';
    // In both visits, mark the topic read before opening it. A new read mark
    // can otherwise refresh the outline during a context click.
    const message = (await seedMessage(control, { method: 'agent_message', operation_id: 'pipeline-native-message', read: true, source: 'topic', body })).result.message_id;
    await starRoot(message);
    const r = await open('pipeline-reader', '/?topic=t1');
    await offerFromOutline(r, message, body);
    assert.equal(await r.evaluate(`document.querySelector('#pipeline-links a')?.textContent`), 'Release pipeline', 'the rail inside the outcome has its Pipeline row');
    const first = await until(async () => { const f = await focused(r); return f.role === 'add-title' && f.value; }, 'one line opens under the message, focused');
    assert.equal(first, 'Could the page say which release is live?', 'its title is the message’s first sentence');
    const before = await kept('candidates');
    await r.key('Escape');
    const done = await until(() => r.evaluate(`document.querySelector('#pipeline-add [role=status]')?.textContent`), 'Escape adds it through the Return owner');
    const number = Number(/^Added (\d+) to Candidates\./.exec(done)?.[1]);
    assert.equal(done, `Added ${number} to Candidates.Open it`);
    assert.equal((await focused(r)).text, 'Open it', 'focus goes to Open it');
    assert.deepEqual(await kept('candidates'), [...before, number]);
    const item = await record(number);
    const source = item.sources.shown[0];
    assert.deepEqual([item.title, item.section, item.raised_by, source.kind, source.message_id], [first, 'candidates', facts.agent, 'message', message],
      'it came from that message, raised by its author');
    assert.deepEqual(r.errors, []); await r.close();
    const o = await open('pipeline-outcome-on', '/?workspace=w1');
    const line = await until(() => o.evaluate(`(()=>{const l=document.getElementById('pipeline-line');return l&&!l.hidden&&l.textContent})()`), 'the outcome page has its pipeline line');
    assert.equal(line, 'Pipeline: Release pipeline ›');
    assert.equal(await o.evaluate(`document.querySelector('#pipeline-line a').getAttribute('href')`), '?pipeline=w1');
    assert.deepEqual(o.errors, []); await o.close();
  });

  await check('pipeline a person\'s whisper in the Reader is offered as an item, an agent\'s whisper never, and a message on the record still is', async () => {
    // Either author can start a public item. A person can also preview their
    // own whisper. An agent's private answer cannot become a source.
    const said = 'The page could say which release is live.', privateText = 'Just between us: the release notes are late.', back = 'Noted; I will chase them.';
    // On when the checks before it ran; on its own, the person turns it on as their CLI does.
    if (!(await view('pipeline', { workspace_id: 'w1', limit: 1 })).pipeline?.enabled) await pipeline('pipeline.configure', { workspace_id: 'w1' }, { enabled: true });
    const message = (await seedMessage(control, { method: 'agent_message', operation_id: 'pipeline-native-record', source: 'topic', body: said })).result.message_id;
    const publicText = 'Please include a release date.';
    const own = (await control({ method: 'agent_message', operation_id: 'pipeline-native-person', sender: 'person', source: 'topic',
      body: publicText })).result.message_id;
    const whisper = (await control({ method: 'agent_message', operation_id: 'pipeline-native-whisper', sender: 'person', source: 'topic', body: privateText,
      addressees: [facts.agent], whisper: true })).result.message_id;
    const answer = (await seedMessage(control, { method: 'agent_message', operation_id: 'pipeline-native-whisper-answer', read: true, body: back, reply_to: whisper,
      addressees: [facts.actor], whisper: true })).result.message_id;
    assert.equal((await view('pipeline', { workspace_id: 'w1', limit: 1 })).pipeline?.enabled, true);
    await starRoot(message);
    await starRoot(own);
    await starRoot(whisper);
    const before = await kept('candidates');
    const r = await open('pipeline-reader-whisper', '/?topic=t1');
    const close = async () => {
      await r.point('#reader-close');
      await until(() => r.evaluate(`!document.querySelector('#reader').open`), 'the Reader closes without submitting the title');
    };
    await offerFromOutline(r, message, said);
    await close();
    await offerFromOutline(r, own, publicText);
    await close();
    await offerFromOutline(r, whisper, privateText);
    assert.equal((await focused(r)).value, 'Just between us', 'the person sees the proposed title before sharing it');
    await close();

    const card = `#messages .message-card[data-id="${answer}"]`, preview = card + ' > .message-preview';
    await until(() => r.evaluate(`Boolean(document.querySelector('${card}'))`), 'the private answer is loaded');
    await r.unfold(`#messages [data-id="${answer}"]`);
    const folded = card + ' > .message-folded > .folded-words';
    if (await visible(r, folded)) await tap(r, folded);
    await until(() => visible(r, preview), 'the agent’s own answer is visible');
    await r.evaluate(`document.querySelector('${preview}').scrollIntoView({block:'center'})`);
    await r.point(preview, 'move');
    const more = '.message-bar:not([hidden]) [data-act=more]';
    await until(() => r.evaluate(`document.querySelector('${card}').classList.contains('lit') &&
      Boolean(document.querySelector('${more}')?.getClientRects().length)`), 'the answer owns More');
    await r.point(more);
    const read = messageMenu + ' button[data-menu-key="open-reader"]:enabled:not([aria-disabled=true])';
    await until(() => visible(r, read), 'the answer offers Open in Reader');
    assert.equal(await visible(r, addToPipeline), false);
    await checkSource(r, answer, back, read);
    // The Reader can draw the new source before it clears the preceding title.
    await until(() => r.evaluate(`document.getElementById('pipeline-add').hidden`), 'the previous title clears');
    assert.deepEqual(await r.evaluate(`['add-to-pipeline','pipeline-add'].map(id=>document.getElementById(id).hidden)`),
      [true, true], 'the agent’s whisper offers neither the action nor a title');
    const denied = await pipeline('pipeline.item_add', { workspace_id: 'w1' },
      { title: 'Private answer', section: 'candidates', sources: [{ message_id: answer }] }, { refusable: true });
    assert.deepEqual([denied.status, denied.error?.code], ['rejected', 'WHISPER_STAYS_PRIVATE']);
    await close();
    await offerFromOutline(r, message, said);
    await close();
    assert.deepEqual(await kept('candidates'), before, 'closing a preview adds no item');
    const additions = () => r.calls.filter(({ payload }) => payload?.kind === 'pipeline.item_add');
    assert.equal(additions().length, 0, 'no preview sent an add command');

    // Share only the title the person chooses. Check the browser's operation
    // against Core as well as the new Candidate and its exact private source.
    await offerFromOutline(r, whisper, privateText);
    const title = 'Schedule a release review';
    await r.key('a', 4);
    await r.send('Input.insertText', { text: title });
    assert.equal((await focused(r)).value, title);
    await r.key('Enter');
    const done = await until(() => r.evaluate(`document.querySelector('#pipeline-add [role=status]')?.textContent`),
      'Return confirms the item from the person’s whisper');
    assert.equal(additions().length, 1);
    const { operation_id, args } = additions()[0].payload;
    assert.deepEqual([args.title, args.sources], [title, [{ message_id: whisper }]]);
    const receipt = await view('operation', { operation_id });
    assert.equal(receipt.status, 'committed');
    const { number } = receipt.result;
    assert.equal(done, `Added ${number} to Candidates.Open it`);
    assert.deepEqual(await kept('candidates'), [...before, number]);
    const item = await record(number);
    assert.deepEqual([item.title, item.raised_by, item.sources.shown.map(source => source.message_id)],
      [title, facts.actor, [whisper]], 'the neutral title came from the person’s own whisper');
    assert.deepEqual(r.errors, []); await r.close();
  });

  await check('pipeline the page and an item’s record fit 1280 and 390, light and dark, with no People heading and no sideways scroll', async () => {
    for (const [size, theme] of COMBOS) {
      const at = `${size} ${theme}`;
      for (const [name, url] of [['page', '/?pipeline=w1'], ['record', '/?pipeline=w1&item=1']]) {
        const p = await open(`pipeline-${name}-${size}-${theme}`, url, size, theme);
        await ready(p);
        await until(() => p.evaluate(`Boolean(document.querySelector('#pipeline-page .pl-section, #pipeline-page .pl-item'))`), `${at}: the ${name} is drawn`);
        const seen = await p.evaluate(`(()=>{const shown=e=>Boolean(e)&&e.getClientRects().length>0;return {people:shown(document.getElementById('topic-people')),
          messages:shown(document.getElementById('messages')),scroll:document.documentElement.scrollWidth,width:innerWidth,
          wide:[...document.querySelectorAll('#pipeline-page *')].filter(e=>!e.closest('.pl-tab-list')&&e.getBoundingClientRect().right>innerWidth+1).map(e=>e.className||e.tagName).slice(0,3)}})()`);
        assert.deepEqual([seen.people, seen.messages], [false, false], `${at}: the ${name} has no People heading and no messages`);
        assert.ok(seen.scroll <= seen.width, `${at}: no sideways scroll on the ${name} (${seen.scroll} of ${seen.width})`);
        assert.deepEqual(seen.wide, [], `${at}: nothing on the ${name} runs past the screen`);
        if (name === 'record') assert.equal(await p.evaluate(`document.getElementById('topic-title').textContent`), '1. Say which release is live');
        await shot(p, `pipeline-${name}-${size}-${theme}`);
        assert.deepEqual(p.errors, []); await p.close();
      }
    }
  });

  await check('pipeline an item added on Next’s line whose answer is lost, though Core has it, is not said as not saved, and Return on it sends that same change: Core has it once', async () => {
    // Item 192, the reviewer's case: a phone over the tailnet whose connection drops after Core has made the change
    // and answered. The answer is lost on its way back, the connection closed, so the page has no answer at all.
    const title = 'Count the releases', held = '[data-key^="held:add:next:"]';
    const count = async () => (await view('pipeline', { workspace_id: 'w1', section: 'next', limit: 100 })).items.filter(item => item.title === title).length;
    // On when the checks before it ran; on its own, the person turns it on as their CLI does.
    if (!(await view('pipeline', { workspace_id: 'w1', limit: 1 })).pipeline?.enabled) await pipeline('pipeline.configure', { workspace_id: 'w1' }, { enabled: true });
    const p = await open('pipeline-lost', '/?pipeline=w1');
    await ready(p);
    let lost = false;
    const losing = (payload, url) => !lost && url === facts.origin + '/api/command' && payload?.kind === 'pipeline.item_add' && payload.args?.title === title;
    if (p.pw) await p.pw.route(facts.origin + '/api/command', async route => {
      if (!losing(route.request().postDataJSON(), route.request().url())) return route.continue();
      lost = true; await route.fetch(); await route.abort('connectionreset');
    });
    else p.intercept(async (payload, event) => {
      if (!losing(payload, event.request.url)) return false;
      lost = true; await p.fail({ event }); return true;
    });
    await type(p, '[data-key="add:next"] input', title); await p.key('Enter');
    await until(() => lost, 'Core takes the item and its answer is lost');
    await until(() => p.evaluate(`document.querySelectorAll('${held}').length===1`), 'the title is kept under the line');
    assert.equal(await count(), 1, 'Core has it');
    const kept = () => p.evaluate(`(()=>{const i=document.querySelector('${held} input');return i&&{value:i.value,label:i.getAttribute('aria-label'),readOnly:i.readOnly,
      said:[...document.querySelectorAll('${held} [role=status]')].map(e=>e.textContent)}})()`);
    assert.deepEqual(await kept(), { value: title, label: 'Add an item to Next, not known if saved', readOnly: true,
      said: ['Not known whether this was saved: Theseus did not confirm it. Try again'] }, 'not known, kept as it was sent');
    assert.doesNotMatch(await p.evaluate(`document.getElementById('pipeline-page').innerText`), /not saved|null|undefined/i);
    await shot(p, 'pipeline-lost');
    // Return on it sends the same change again, under its operation; Core answers with what it recorded.
    await tap(p, `${held} input`); await p.key('Enter');
    await until(() => p.evaluate(`!document.querySelector('${held}')`), 'Core answers, and the title is let go');
    assert.equal(await count(), 1, 'Core has it once');
    await until(() => p.evaluate(`[...document.querySelectorAll('section[aria-label=Next] .pl-row')].filter(r=>r.textContent.includes(${JSON.stringify(title)})).length===1`), 'the page shows it once');
    // The title is let go as Core answers, before the page reads again; focus comes back once that read is shown.
    const back = await until(async () => { const f = await focused(p); return f.key !== null && f; }, 'focus comes back into the page');
    assert.deepEqual([back.key, back.role, back.value], ['add:next', 'add-title', ''], 'focus goes to Next’s line');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('pipeline an ask that holds a piece shows Held on its row, with who it waits on and the ask’s first line linking to it, until it is answered; a plain ask leaves the row as it was', async () => {
    // Item 259. The piece has its own Build topic. The agent asks the person in t1.
    await pipeline('pipeline.configure', { workspace_id: 'w1' }, { enabled: true });
    await pipeline('pipeline.stages_set', { workspace_id: 'w1' }, { stages: [{ stage_id: 'build', name: 'Build' }] });
    const { result: { number } } = await pipeline('pipeline.item_add', { workspace_id: 'w1' }, { title: 'Watch the files', section: 'now', size: 'small', sources: [{ note: 'the check' }] });
    const { result: { piece_id: piece } } = await pipeline('pipeline.piece_start', { workspace_id: 'w1' }, { numbers: [number], topic_id: await pieceTopic(control, facts, 'pipeline-held-topic', 'Read here'), stage_id: 'build' });
    const ask = (name, body, more = {}) => seedAsk(control, { operation_id: `pipeline-held-${name}`,
      topic_id: 't1', body, ...more }, facts.actor, name === 'plain' ? ['Blue', 'Green'] : ['Restart', 'Wait']);
    const plain = await ask('plain', 'Which colour for the header?');
    assert.equal(plain.status, 'committed', JSON.stringify(plain));
    const p = await open('pipeline-held', '/?pipeline=w1');
    await ready(p);
    const card = `[data-key="piece:${piece}"]`;
    const held = () => p.evaluate(`[...document.querySelectorAll('${card} .pl-held')].map(h=>({text:h.textContent,href:h.querySelector('a')?.getAttribute('href')??null}))`);
    await until(() => p.evaluate(`document.querySelector('${card} .pl-chip[aria-current=step]')?.textContent==='Build'`), 'the piece card shows it in Build');
    assert.deepEqual(await held(), [], 'a plain ask holds nothing on the row');
    const before = await loaded(p);
    const blocking = await ask('blocking', 'Please restart fseventsd.\nIt stopped at 9.', { blocks: { kind: 'piece', ref: piece } });
    assert.equal(blocking.status, 'committed', JSON.stringify(blocking));
    const message = blocking.result.message_id;
    await until(async () => (await held()).length === 1, 'the row says it is held, live');
    assert.deepEqual(await held(), [{ text: 'Held: waiting on you — Please restart fseventsd.', href: `?topic=t1&message=${message}` }],
      'who it waits on, and the ask’s first line linking to the ask');
    assert.equal(await loaded(p), before, 'with no reload');
    assert.ok(await p.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'no sideways scroll');
    await p.evaluate(`document.querySelector('${card} .pl-held').scrollIntoView({block:'center'})`);
    await shot(p, 'pipeline-held');
    // A direct answer clears the blocking Ask while the plain Ask stays open.
    await control({ method: 'agent_message', operation_id: 'pipeline-held-answer', sender: 'person', whole_topic: true,
      post_args: { reply_to: message }, body: 'Restarted.' });
    await until(async () => (await held()).length === 0, 'the answer clears it, live');
    assert.equal(await loaded(p), before, 'with no reload');
    // Asked again, its link opens the ask in its topic.
    const again = await ask('again', 'Restart it once more?', { blocks: { kind: 'piece', ref: piece } });
    await until(async () => (await held()).length === 1, 'held again');
    await tap(p, `${card} .pl-held a`);
    await until(() => p.evaluate(`(()=>{const u=new URL(location.href).searchParams;return u.get('topic')==='t1'})()`), 'the link opens the topic');
    assert.deepEqual(p.errors, []); await p.close();
    // The person answers, and the piece finishes, leaving no open piece for the cases after.
    await control({ method: 'agent_message', operation_id: 'pipeline-held-answer-2', sender: 'person', whole_topic: true,
      post_args: { reply_to: again.result.message_id }, body: 'Done.' });
    assert.equal(again.status, 'committed');
    assert.equal((await pipeline('pipeline.piece_finish', { piece_id: piece }, {})).status, 'committed');
  });

  await check('pipeline Now lists its pieces nearest to live first: Waits to combine, then Review by when each started, then Build, then what is not started, and the right rail’s Now group reads the same; Next keeps its order, at 320, 375, 390 and a laptop, light and dark', async () => {
    // Item 567, in an outcome of its own. Four pieces started in the order Build, Waits to combine, Review, Review;
    // the later-started of the two in Review enters it first, and the oldest piece is sent back to Build after every
    // other moved, so neither when a piece entered its stage nor when it started alone gives the order asked for.
    const outcome = 'pl-order-o';
    const order = (kind, target, args) => pipeline(kind, target, args, { workspace_id: outcome });
    await control({ method: 'navigation_workspaces', workspaces: [{ id: outcome, title: 'Order of Now', team: [facts.agent] }] });
    await control({ method: 'navigation_topics', topics: ['po-1', 'po-2', 'po-3', 'po-4'].map(id => ({ id, title: 'Topic ' + id, workspace_id: outcome, sender: facts.agent, participants: [facts.actor] })) });
    await order('pipeline.configure', { workspace_id: outcome }, { enabled: true });
    await order('pipeline.stages_set', { workspace_id: outcome }, { stages: [{ stage_id: 'build', name: 'Build', rounds: 'split' },
      { stage_id: 'review', name: 'Review' }, { stage_id: 'wait', name: 'Waits to combine' }] });
    const add = async (title, section) => (await order('pipeline.item_add', { workspace_id: outcome }, { title, section, size: 'small', sources: [{ note: 'the check' }] })).result.number;
    const built = await add('Built first, sent back last', 'now'), unstarted = await add('Planned, not started', 'now'), waits = await add('Approved, waits to combine', 'now');
    const third = await add('In review, started third', 'now'), fourth = await add('In review, started fourth', 'now');
    const next = [await add('Next one', 'next'), await add('Next two', 'next')];
    assert.equal((await order('pipeline.item_move', { workspace_id: outcome, number: next[1] }, { above: next[0] })).status, 'committed');
    const start = async (number, topic) => (await order('pipeline.piece_start', { workspace_id: outcome }, { numbers: [number], topic_id: topic, stage_id: 'build' })).result.piece_id;
    const enter = async (piece, stage, more = {}) => assert.equal((await order('pipeline.stage_enter', { piece_id: piece }, { stage_id: stage, left_outcome: 'approved', ...more })).status, 'committed');
    const pieces = { built: await start(built, 'po-1'), waits: await start(waits, 'po-2'), third: await start(third, 'po-3'), fourth: await start(fourth, 'po-4') };
    await enter(pieces.waits, 'review'); await enter(pieces.waits, 'wait');
    await enter(pieces.fourth, 'review'); await enter(pieces.third, 'review');
    await enter(pieces.built, 'build', { round: 2, left_outcome: 'sent back' });
    const keptNext = (await view('pipeline', { workspace_id: outcome, section: 'next', limit: 100 })).items.map(item => item.number);
    assert.deepEqual(keptNext, [next[1], next[0]], 'Core keeps Next as placed');
    const want = { cards: [pieces.waits, pieces.third, pieces.fourth, pieces.built].map(id => `piece:${id}`), numbers: [waits, third, fourth, built, unstarted],
      stages: ['Waits to combine', 'Review', 'Review', 'Build, round 2'], next: keptNext, sideways: false };
    const WIDTHS = [['320', { width: 320, height: 720, deviceScaleFactor: 2, mobile: true }], ['375', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true }],
      ['390', SIZES.phone], ['laptop', SIZES.laptop]];
    const seen = [];
    for (const [width, metrics] of WIDTHS) for (const theme of ['light', 'dark']) {
      const p = await page(`pipeline-now-order-${width}-${theme}`, null, true, { url: `${facts.origin}/?pipeline=${outcome}`, beforeNavigate: async q => {
        await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        await q.send('Emulation.setDeviceMetricsOverride', metrics);
        if (metrics.mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      } });
      await ready(p);
      await until(() => p.evaluate(`document.querySelectorAll('section[aria-label=Now] article.pl-item').length===4 && document.querySelectorAll('section[aria-label=Next] .pl-row').length===2`),
        `${width} ${theme}: Now's four pieces and Next's two rows are drawn`);
      // What a person reads down the page: the piece cards, every item number in Now in the order it shows, each card's stage.
      const drawnNow = await p.evaluate(`(()=>{const now=document.querySelector('section[aria-label=Now]');return {
        cards:[...now.querySelectorAll('article.pl-item')].map(a=>a.dataset.key),
        numbers:[...now.querySelectorAll('[data-number]')].map(e=>Number(e.dataset.number)),
        stages:[...now.querySelectorAll('article.pl-item .pl-chip[aria-current=step]')].map(c=>c.textContent),
        next:[...document.querySelectorAll('section[aria-label=Next] .pl-row')].map(r=>Number(r.dataset.number)),
        sideways:document.documentElement.scrollWidth>innerWidth}})()`);
      seen.push([`${width} ${theme}`, drawnNow]);
      await p.evaluate(`document.querySelector('section[aria-label=Now]').scrollIntoView({block:'start'})`);
      await shot(p, `pipeline-now-order-${width}-${theme}`);
      assert.deepEqual(p.errors, []); await p.close();
    }
    // The right rail's Now group, on a topic of the outcome, reads the same order while the reader has placed none of
    // its topics: beside the page on a laptop, opened from "Pipeline & pages" on a phone, by touch.
    const railSeen = [];
    for (const [width, metrics] of WIDTHS) for (const theme of ['light', 'dark']) {
      const p = await page(`rail-now-order-${width}-${theme}`, null, true, { url: `${facts.origin}/?topic=po-1`, beforeNavigate: async q => {
        await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        await q.send('Emulation.setDeviceMetricsOverride', metrics);
        if (metrics.mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      } });
      await until(() => p.evaluate(`document.body?.dataset.ready==='true' && Boolean(document.querySelector('#outline #topic-navigation'))`).catch(() => false), `${width} ${theme}: the topic page is up`);
      if (!await p.evaluate("matchMedia('(min-width: 1181px)').matches")) {
        const b = await p.box('#things-open');
        assert.ok(b && b.width > 0 && b.height > 0, `${width} ${theme}: "Pipeline & pages" is shown to tap`);
        await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
        await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await until(() => p.evaluate("document.documentElement.hasAttribute('data-things-open')"), `${width} ${theme}: "Pipeline & pages" opens the right rail`);
        await p.evaluate('Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().endTime !== Infinity).map(a => a.finished.catch(() => null))).then(() => true)');
      }
      const nowRows = `[...document.querySelectorAll('#things .things-sec[data-key=pipeline] .pipe-builds a.row')].filter(a=>a.checkVisibility()&&a.closest('ul').previousElementSibling?.textContent==='Now')`;
      await until(() => p.evaluate(`${nowRows}.length===4`), `${width} ${theme}: the right rail's Now group lists the four pieces' topics`);
      railSeen.push([`${width} ${theme}`, await p.evaluate(`${nowRows}.map(a=>new URLSearchParams(a.getAttribute('href')).get('topic'))`)]);
      await p.evaluate(`${nowRows}[0].scrollIntoView({block:'center'})`);
      await shot(p, `rail-now-order-${width}-${theme}`);
      assert.deepEqual(p.errors, []); await p.close();
    }
    // Every width and theme is drawn and shot before any is judged, so one run keeps each screenshot.
    for (const [at, drawnNow] of seen) assert.deepEqual(drawnNow, want, `${at}: Now nearest to live first, each stage by start, then what is not started; Next as placed`);
    for (const [at, topics] of railSeen) assert.deepEqual(topics, ['po-2', 'po-3', 'po-4', 'po-1'], `${at}: the right rail's Now group in the same order`);
  });
  await check('pipeline menus every item of an item\'s ⋯ carries its glyph before its words, 18px and on their middle: in Next, Move up, Move down, Move to each section, Open its record and Drop…; being built, Set aside to Later…; at 320, 375, 390 and a laptop, light and dark, with nothing past the screen', async () => {
    // Items 602 and 601 (tests/menu_glyphs.mjs), in an outcome of its own.
    const outcome = 'pl-glyphs-o';
    const own = (kind, target, args) => pipeline(kind, target, args, { workspace_id: outcome });
    await control({ method: 'navigation_workspaces', workspaces: [{ id: outcome, title: 'Menu glyphs', team: [facts.agent] }] });
    await control({ method: 'navigation_topics', topics: [{ id: 'pg-1', title: 'Building the gate', workspace_id: outcome, sender: facts.agent, participants: [facts.actor] }] });
    await own('pipeline.configure', { workspace_id: outcome }, { enabled: true });
    await own('pipeline.stages_set', { workspace_id: outcome }, { stages: [{ stage_id: 'build', name: 'Build' }] });
    const add = async (title, section) => (await own('pipeline.item_add', { workspace_id: outcome }, { title, section, size: 'small', sources: [{ note: 'the check' }] })).result.number;
    const next = [await add('Paint the fence', 'next'), await add('Oil the gate', 'next'), await add('Sweep the path', 'next')];
    const built = await add('Hang the gate', 'now');
    const piece = (await own('pipeline.piece_start', { workspace_id: outcome }, { numbers: [built], topic_id: 'pg-1', stage_id: 'build' })).result.piece_id;
    const WIDTHS = [['320', { width: 320, height: 720, deviceScaleFactor: 2, mobile: true }], ['375', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true }],
      ['390', SIZES.phone], ['laptop', SIZES.laptop]];
    const seen = [], aligned = [], wide = [];
    for (const [width, metrics] of WIDTHS) for (const theme of ['light', 'dark']) {
      const p = await page(`pipeline-menus-${width}-${theme}`, null, true, { url: `${facts.origin}/?pipeline=${outcome}`, beforeNavigate: async q => {
        await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        await q.send('Emulation.setDeviceMetricsOverride', metrics);
        if (metrics.mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      } });
      await ready(p);
      // ⋯ pressed as the width presses it, a finger's tap on a phone; its rows read and pictured, then put away by Escape.
      const menuOf = async (steer, name) => {
        await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(steer)}))`), `${width} ${theme}: ${steer} is drawn`);
        await p.evaluate(`document.querySelector(${JSON.stringify(steer)}).scrollIntoView({block:'center'})`);
        if (metrics.mobile) {
          const b = await p.box(steer);
          await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
          await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else await p.point(steer);
        await until(() => p.evaluate(`Boolean(document.querySelector('.pl-menu [role=menuitem]'))`), `${width} ${theme} ${name}: the menu is open`);
        await p.evaluate(`document.querySelector('.pl-menu').scrollIntoView({block:'nearest'})`);
        const rows = await p.evaluate(ROWS);
        await shot(p, `pipeline-menus-${width}-${theme}-${name}`);
        seen.push(...rows.map(row => ({ ...row, at: `${width} ${theme} ${name}` })));
        const lefts = rows.map(row => row.words?.left ?? NaN);
        aligned.push([`${width} ${theme} ${name}`, Math.max(...lefts) - Math.min(...lefts)]);
        wide.push([`${width} ${theme} ${name}`, await p.evaluate(`(()=>{const m=document.querySelector('.pl-menu').getBoundingClientRect();return {past:m.right>innerWidth+0.5||m.left<-0.5,scroll:document.documentElement.scrollWidth>innerWidth}})()`)]);
        await p.key('Escape');
        await until(() => p.evaluate(`!document.querySelector('.pl-menu')`), 'the menu is put away');
        return rows.map(row => row.label);
      };
      assert.deepEqual(await menuOf(`[data-key="item:${next[1]}"] [data-role=steer]`, 'next'), ['Move up', 'Move down', 'Move to Now', 'Move to Later', 'Move to Candidates', 'Open its record', 'Drop…'],
        `${width} ${theme}: the same items, in the same order`);
      assert.deepEqual(await menuOf(`[data-key="piece:${piece}"] [data-key="item:${built}"] [data-role=steer]`, 'built'), ['Open its record', 'Set aside to Later…', 'Drop…'],
        `${width} ${theme}: an item being built`);
      assert.deepEqual(p.errors, []); await p.close();
    }
    // Every width and theme is drawn and pictured before any is judged, so one run keeps each picture.
    assert.deepEqual(misglyphed(seen), [], 'each item carries exactly the glyph of its meaning');
    assert.deepEqual(misdrawn(seen), [], 'each glyph draws the approved design\'s drawing and leaves ink; the pencil and the tray are the New message and Reader\'s archive buttons\' own drawings');
    assert.deepEqual(misplaced(seen), [], 'each glyph is drawn before its words, 18px, on their middle, in the row\'s colour');
    assert.deepEqual(aligned.filter(([, spread]) => !(spread < 0.5)), [], 'in each menu every item\'s words start at one edge');
    assert.deepEqual(wide.filter(([, at]) => at.past || at.scroll), [], 'no menu reaches past the screen, and nothing scrolls sideways');
  });
}
