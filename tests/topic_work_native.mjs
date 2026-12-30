import { seedMessage } from './posting_seed.mjs';
import assert from 'node:assert/strict';

// Work observed in the real browser against the real server: a topic someone
// just posted in carries the work ring, its row title says who worked in it
// and when, a state and a time, and screen readers hear the same words; a key under the topics says
// what the ring means, on a phone too. No row ever says nobody works.
// The reader's own posts are no news to them: they light no ring and are never
// what the row's words name.
export async function workChecks({ check, page, until, control, view, shot }) {
  const rowOf = topic => `#topics .nav-item[data-topic-id="${topic}"]`;
  const row = rowOf('t1');
  // The key under the topics: the topic list's own, or on a topic page the outline's, which holds that list (outline-rail.mjs).
  const KEY = "([...document.querySelectorAll('#topics-key, .ol-key')].find(e=>e.getClientRects().length>0)??document.querySelector('#topics-key'))";
  const read = (p, selector = row) => p.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)});return r?{activity:[...r.querySelectorAll('.sr-only')].map(e=>e.textContent).find(w=>w.startsWith(' · '))?.slice(3),dot:Boolean(r.querySelector('.topic-work')),words:[...r.querySelectorAll('.sr-only')].map(e=>e.textContent),size:(()=>{const d=r.querySelector('.topic-work');if(!d)return null;const b=d.getBoundingClientRect();return [b.width,b.height]})()}:null})()`);

  await check('work a topic someone just posted in carries the dot and names who worked and when', async () => {
    const geometryTolerance = 2, ringSizeTarget = 8; // CSS pixels; a 16px ring or overhang still fails.
    await seedMessage(control, { method: 'agent_message', operation_id: 'work-agent-posts', body: 'Picked this up.', topic_id: 't1', addressees: [] });
    const p = await page('work-row', null, true);
    // In the Compact rail (956, K) a topic carries no ring: its spoken words still say who worked and when,
    // and the ring stays in the row for Roomy and the phone, where it is drawn.
    const ringHidden = async q => q.evaluate(`(()=>{const d=document.querySelector(${JSON.stringify(row + ' .topic-work')});return Boolean(d)&&getComputedStyle(d).display==='none'})()`);
    const shown = await until(async () => { const r = await read(p); return r?.activity?.startsWith('fixture-notebook-agent · ') && (r.size?.[0] > 0 || await ringHidden(p)) && r; }, 'row shows the agent post as activity');
    const work = (await view('topic', { topic_id: 't1' })).topic.work;
    assert.equal(work.observed, true);
    assert.equal(shown.dot, true, 'observed work has the dot');
    // A state and a time (item 86): who worked in it, and when; never what they did.
    assert.match(shown.activity, /^fixture-notebook-agent · \d{1,2}:\d{2}\s[AP]M$/);
    // The row's other words for screen readers, its unread count (", 1 unread"),
    // come and go with what is read. Item
    // 613 also describes the row's Return action, separately from its work.
    const unreadHint = '. Return shows the oldest unread message';
    assert.deepEqual(shown.words.filter(words => !/^, \d+ unread/.test(words) && words !== unreadHint), [' · ' + shown.activity], 'screen readers hear the activity');
    assert.deepEqual(shown.words.filter(words => words === unreadHint), [unreadHint], 'screen readers hear the unread Return action once');
    const compactK = await ringHidden(p);
    if (!compactK) assert.ok(shown.size[0] > 0 && shown.size[0] <= ringSizeTarget + geometryTolerance && shown.size[1] <= ringSizeTarget + geometryTolerance, 'the ring is small: ' + shown.size);
    for (const r of await p.evaluate(`[...document.querySelectorAll('#topics .nav-item .sr-only')].map(a=>a.textContent)`)) assert.doesNotMatch(r, /nobody|no one/i);
    // A hollow ring in the quiet text color, not the filled accent dot of
    // presence and unread; and a key, in words, at laptop and phone width.
    const ring = async q => q.evaluate(`(()=>{const d=document.querySelector(${JSON.stringify(row + ' .topic-work')}),c=getComputedStyle(d),k=${KEY},b=k.getBoundingClientRect();
      return {fill:c.backgroundColor,border:[c.borderTopColor,c.borderRightColor,c.borderBottomColor,c.borderLeftColor],quiet:getComputedStyle(k).color,
        key:!k.hidden&&b.height>0&&b.width>0&&b.right<=innerWidth+${geometryTolerance},words:k.textContent.trim(),hiddenFromReaders:k.getAttribute('aria-hidden')}})()`);
    const laptop = await ring(p);
    if (!compactK) assert.deepEqual([laptop.fill, laptop.border, laptop.key, laptop.words, laptop.hiddenFromReaders], ['rgba(0, 0, 0, 0)', Array(4).fill(laptop.quiet), true, 'Posted in or worked on in the last hour, or waiting on an answer', 'true'], 'a hollow ring, and its key: ' + JSON.stringify(laptop));
    await shot(p, 'work-row-dot');
    assert.deepEqual(p.errors, []);
    const phone = await page('work-row-phone', null, true, { beforeNavigate: async q => {
      await q.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await q.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    } });
    await until(async () => (await read(phone))?.dot, 'phone: the row has its ring');
    // On a phone the topics are in the rail, folded behind "☰ Topics" until a tap opens it over the topic.
    const opener = await phone.box('#rail-open');
    await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: opener.x + opener.width / 2, y: opener.y + opener.height / 2 }] });
    await phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await until(() => phone.evaluate("document.getElementById('rail').classList.contains('open')"), 'phone: the rail opens over the topic');
    const small = await ring(phone);
    assert.deepEqual([small.fill, small.key, small.words], ['rgba(0, 0, 0, 0)', true, 'Posted in or worked on in the last hour, or waiting on an answer'], 'phone: the key says what the ring means, where no title shows: ' + JSON.stringify(small));
    await phone.evaluate(`${KEY}.scrollIntoView({block:'center'})`);
    await shot(phone, 'work-row-ring-phone');
    assert.deepEqual(phone.errors, []);
    await phone.close();
  });

  // Having written in a topic lets a teammate say where it stands without
  // becoming one of its participants: an agent of the outcome's team writes,
  // then marks the topic ready for review; the open page shows what it said,
  // with no reload, and does not list it among the participants. What the
  // person writes next to the whole topic wakes the participants, not it.
  await check('work a teammate who has written in a topic can say where it stands, and is not woken by later messages', async () => {
    const agent = 'fixture-planning-agent', participant = 'fixture-notebook-agent';
    const chips = p => p.evaluate(`[...document.querySelectorAll('#participants .person-pill')].map(chip=>chip.textContent)`);
    // Where it stands in Topic settings: the lit chip, the note, and who said it.
    const line = p => p.evaluate(`(s=>s.hidden?'':[...s.querySelectorAll('.state-chips [aria-pressed=true]')].map(e=>e.textContent).concat([s.querySelector('#topic-state-note')?.value??'',s.querySelector('.state-by')?.textContent??'']).join(' | '))(document.querySelector('#topic-state'))`);
    const p = await page('work-writer-says', null, true);
    await until(async () => (await chips(p)).length > 0, 'participants drawn');
    assert.equal((await chips(p)).some(words => words.includes(agent)), false, 'not a participant before writing');
    const posted = await seedMessage(control, { method: 'agent_message', operation_id: 'work-writer-says', sender: agent, member: true, body: 'I will take this one.' });
    assert.equal('joined' in posted.result, false, 'a post says nothing of joining');
    await until(() => p.evaluate(`Boolean(document.querySelector('#messages [data-id="${posted.result.message_id}"]'))`), 'the message lands');
    const said = await control({ method: 'agent_state', operation_id: 'work-writer-says-review', sender: agent, args: { state: 'review', note: 'Ready to read' } });
    assert.equal(said.status, 'committed', 'Core takes the writer\'s word: ' + JSON.stringify(said.error));
    assert.deepEqual([said.result.state, said.result.state_by], ['review', agent]);
    const shown = await until(async () => { const words = await line(p); return words.includes('Ready to read') && words; }, 'the page shows where it stands');
    assert.match(shown, /^Ready for review \| Ready to read \| Set by fixture-planning-agent, /);
    // The top of the topic says it too: the state word, ✅ Done for the
    // reader, who may say where it stands, then the note.
    await until(() => p.evaluate(`document.querySelector('#topic-description').textContent === 'Ready for review ✅ Done Ready to read'`), 'the subtitle shows the state, ✅ Done and the note');
    assert.equal((await chips(p)).some(words => words.includes(agent)), false, 'still not listed among the participants');
    assert.equal((await view('topic', { topic_id: 't1' })).participants.some(row => row.actor_id === agent), false, 'nor in Core');
    const before = await control({ method: 'deliveries_to', actors: [agent, participant] });
    const next = await control({ method: 'agent_message', operation_id: 'work-writer-says-next', sender: 'person', whole_topic: true, body: 'Reading it now.' });
    await until(() => p.evaluate(`Boolean(document.querySelector('#messages [data-id="${next.result.message_id}"]'))`), 'the next message lands');
    const after = await control({ method: 'deliveries_to', actors: [agent, participant] });
    assert.deepEqual([after[agent] - before[agent], after[participant] - before[participant]], [0, 1], 'the participant is woken; the writer is not');
    await p.evaluate(`scrollTo(0,0)`);
    await shot(p, 'work-writer-says');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await check('work the reader\'s own posts light no ring, and the words name only what others did', async () => {
    // The reader opens a topic and nobody else writes in it.
    await control({ method: 'navigation_topics', topics: [{ id: 'work-own', title: 'Only mine' }] });
    const own = rowOf('work-own');
    const first = await page('work-own', null, true);
    const mine = await until(async () => await read(first, own), 'row for a topic only the reader wrote in');
    assert.equal(mine.dot, false, 'the reader\'s own post lights no ring');
    assert.equal(mine.activity, 'Quiet', 'nothing by anyone else, so quiet, never that nobody works');
    const alone = (await view('topic', { topic_id: 'work-own' })).topic.work;
    assert.deepEqual([alone.observed, alone.seen_ms, alone.by, alone.how], [false, null, null, null]);
    await shot(first, 'work-own-no-dot');
    assert.deepEqual(first.errors, []);
    // The agent joins and posts; then the reader posts again, last.
    await seedMessage(control, { method: 'agent_message', operation_id: 'work-own-agent', body: 'On it.', topic_id: 'work-own', join: true, addressees: [] });
    await control({ method: 'agent_message', operation_id: 'work-own-person', body: 'Thanks.', topic_id: 'work-own', sender: 'person', addressees: [] });
    const later = await page('work-own-later', null, true);
    const lit = await until(async () => { const r = await read(later, own); return r?.dot && r; }, 'the agent\'s post lights the row');
    assert.match(lit.activity, /^fixture-notebook-agent · \d{1,2}:\d{2}\s[AP]M$/, 'the words name the agent, not the reader\'s later post');
    assert.doesNotMatch(lit.activity, /you/);
    const work = (await view('topic', { topic_id: 'work-own' })).topic.work;
    assert.deepEqual([work.observed, work.by, work.how], [true, 'fixture-notebook-agent', 'posted']);
    await shot(later, 'work-own-others-dot');
    assert.deepEqual(later.errors, []);
  });
}
