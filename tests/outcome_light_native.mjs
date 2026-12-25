import { seedMessage, seedAsk } from './posting_seed.mjs';
import assert from 'node:assert/strict';

// The outcome light in the real browser against the real server (item 86): the
// words of each light on the Outcomes home, the peek under a real pointer and
// keyboard, and "Where it stands" on an outcome's page: two lines, its own
// questions said once, and what the light is made of behind a real press of the ⓘ. The peek's
// rule is checked both ways, each step by real pointer in small steps, as a
// hand moves: it touches its row, it holds while the pointer crosses from the
// row onto it and back, and leaving both, or Escape, closes it.
export async function lightChecks({ check, page, until, control, view, facts, shot }) {
  const rowOf = id => `#workspaces a[data-workspace-id="${id}"]`;
  const outcomes = async () => new Set((await view('workspaces', { limit: 100 })).items.map(item => item.id));
  // Each case makes what it needs, so it runs alone as well as after the others.
  const ensure = async (id, title, topic = null, ask = null) => {
    if ((await outcomes()).has(id)) return;
    await control({ method: 'light_outcome', outcome: id, title, topic });
    if (ask) await seedAsk(control, { operation_id: 'light-ask-' + id, body: ask, topic_id: topic.id }, facts.actor, ['Original order', 'Reverse order']);
  };
  const pitch = () => ensure('light-pitch', 'Pitch deck', { id: 'light-notes', title: 'Speaker notes' }, 'Which order for the slides?');
  const standing = (p, id) => p.evaluate(`(()=>{const a=document.querySelector(${JSON.stringify(rowOf(id))});if(!a)return null;const s=a.querySelector('small.standing');if(!s)return null;
    const lamp=s.querySelector('.outcome-light'),c=lamp?getComputedStyle(lamp):null;
    return {text:s.textContent,light:s.dataset.light,lamp:lamp?{light:lamp.dataset.light,fill:c.backgroundColor,border:c.borderTopStyle,halo:c.boxShadow,inFirst:lamp.parentElement.classList.contains('what')}:null,
      whole:[...s.querySelectorAll('.what,.when')].map(e=>getComputedStyle(e).whiteSpace)}})()`);
  const sideways = p => p.evaluate('document.documentElement.scrollWidth - innerWidth');
  const phone = async q => {
    await q.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await q.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  };

  await check('light the Outcomes home says each light in its words, and lists every question with its outcome', async () => {
    await pitch();
    await ensure('light-hand', 'Team handbook', { id: 'light-sections', title: 'Sections' });
    await ensure('light-board', 'Board prep');
    const p = await page('light-home', null, true, { url: facts.origin + '/' });
    await until(async () => (await standing(p, 'light-pitch'))?.light === 'waiting', 'the outcomes are listed with their lights');
    const [waiting, built, quiet, home] = [await standing(p, 'light-pitch'), await standing(p, 'light-hand'), await standing(p, 'light-board'), await standing(p, 'w1')];
    assert.equal(waiting.text, 'Waiting on you · 1 question');
    assert.match(built.text, /^Worked on at \d{1,2}:\d{2}\s[AP]M$/);
    assert.equal(built.light, 'built');
    assert.equal(quiet.text, 'No topics yet');
    assert.equal(quiet.light, 'quiet');
    assert.ok(home.lamp && home.text.length > 0, 'every row carries a light and its words: ' + JSON.stringify(home));
    // Only Waiting on you is lit; the others are grey shapes, each with its words beside it.
    assert.notEqual(waiting.lamp.fill, 'rgba(0, 0, 0, 0)', 'waiting on you is filled');
    assert.notEqual(waiting.lamp.halo, 'none', 'with a halo');
    assert.deepEqual([built.lamp.fill, built.lamp.border], ['rgba(0, 0, 0, 0)', 'solid'], 'being worked on is a hollow ring');
    assert.deepEqual([quiet.lamp.fill, quiet.lamp.border], ['rgba(0, 0, 0, 0)', 'dashed'], 'quiet is a dashed ring');
    for (const row of [waiting, built, quiet]) {
      assert.equal(row.lamp.inFirst, true, 'the light stays with the first piece');
      assert.ok(row.whole.length && row.whole.every(value => value === 'nowrap'), 'each piece stays whole: ' + JSON.stringify(row.whole));
    }
    // The whole list of questions stays on the Outcomes home, each saying which outcome it is in.
    const list = await p.evaluate(`(()=>{const h=document.querySelector('#waiting-on-you');return {hidden:h.hidden,heading:h.querySelector('h2')?.textContent,rows:[...h.querySelectorAll('li')].map(li=>li.textContent)}})()`);
    assert.equal(list.hidden, false);
    assert.equal(list.heading, 'Waiting on you (1)');
    assert.equal(list.rows.length, 1);
    assert.match(list.rows[0], /^Speaker notes, in Pitch deck — fixture-notebook-agent asked at \d{1,2}:\d{2}\s[AP]M$/);
    assert.ok(await sideways(p) <= 0, 'no sideways scroll at 1440');
    await shot(p, 'light-home');
    assert.deepEqual(p.errors, []);
    await p.close();
    // On a phone the short words are always under the name, and nothing scrolls sideways.
    const small = await page('light-home-phone', null, true, { url: facts.origin + '/', beforeNavigate: phone });
    await until(async () => (await standing(small, 'light-pitch'))?.text === 'Waiting on you · 1 question', 'phone: the words under the name');
    const shown = await small.evaluate(`(()=>{const b=document.querySelector(${JSON.stringify(rowOf('light-pitch') + ' small.standing')}).getBoundingClientRect();return [b.width,b.height,b.right<=innerWidth]})()`);
    assert.ok(shown[0] > 0 && shown[1] > 0 && shown[2], 'phone: the words show inside the screen: ' + shown);
    assert.ok(await sideways(small) <= 0, 'no sideways scroll at 390');
    await shot(small, 'light-home-phone');
    assert.deepEqual(small.errors, []);
    await small.close();
  });

  await check('light hovering an outcome keeps its row and opens no card', async () => {
    await ensure('light-peek', 'Outcome preview check', { id: 'light-peek-topic', title: 'Outcome preview topic' });
    const p = await page('light-no-peek', null, true, { url: facts.origin + '/' });
    const row = rowOf('light-peek');
    await until(async () => (await standing(p, 'light-peek'))?.light === 'built', 'the outcome still shows activity');
    await p.evaluate(`document.querySelector(${JSON.stringify(row)}).scrollIntoView({block:'center'})`);
    await p.point(row, 'move');
    assert.equal(await p.evaluate("document.querySelector('[role=tooltip]')"), null);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await check('light an outcome page says where it stands in two lines, its own questions once, and other outcomes\' in one line that opens them; the ⓘ opens what the light is made of', async () => {
    await pitch();
    const p = await page('light-outcome-page', null, true, { url: facts.origin + '/?workspace=w1' });
    await until(() => p.evaluate(`!document.querySelector('#outcome-standing').hidden && !document.querySelector('#also-waiting').hidden`), 'the outcome page says where it stands');
    const top = await p.evaluate(`(()=>{const s=document.querySelector('#outcome-standing'),t=document.querySelector('#topic-navigation'),w=document.querySelector('#waiting-on-you');
      return {also:document.querySelector('#also-waiting').textContent,heading:s.querySelector('h2').textContent,before:Boolean(s.compareDocumentPosition(t)&Node.DOCUMENT_POSITION_FOLLOWING),
        alsoFirst:Boolean(document.querySelector('#also-waiting').compareDocumentPosition(s)&Node.DOCUMENT_POSITION_FOLLOWING),
        box:!w.hidden&&w.textContent.includes('Waiting on you ('),more:s.querySelector('#standing-more').hidden,source:s.querySelector('#standing-more').textContent.includes('This comes from posts, agent work and questions in Theseus.')}})()`);
    assert.deepEqual(top, { also: 'Also waiting on you: 1 in Pitch deck ›', heading: 'Where it stands', before: true, alsoFirst: true, box: false, more: true, source: true },
      'what it is made of, where it comes from among it, waits behind the ⓘ');
    // The line names the one other outcome the "← Outcomes" light counts, so the light shows without its words.
    const home = await until(() => p.evaluate(`(()=>{const h=document.getElementById('outcomes-home'),l=h.querySelector('.outcome-light'),w=h.querySelector('.elsewhere-words');
      return l&&l.getClientRects().length>0&&{words:w.getClientRects().length>0?w.textContent:null,label:h.getAttribute('aria-label')}})()`), 'the light is lit');
    assert.deepEqual(home, { words: null, label: 'Outcomes. 1 other outcome is waiting on you.' }, 'the line already names it; screen readers still hear the words');
    await shot(p, 'light-outcome-page');
    await p.point('#also-waiting a');
    await until(() => p.evaluate(`document.body?.dataset.ready==='true' && new URL(location.href).searchParams.get('workspace')==='light-pitch' && !document.querySelector('#outcome-standing').hidden`), 'the link opens Pitch deck\'s page');
    // The card, as a person sees it: the lines drawn, not the words in the page.
    const card = () => p.evaluate(`(()=>{const s=document.querySelector('#outcome-standing'),w=document.querySelector('#waiting-on-you'),i=s.querySelector('.standing-info'),
        m=s.querySelector('#standing-more'),l=s.querySelector('.standing-last'),lb=l?.getBoundingClientRect(),ib=i.getBoundingClientRect(),sb=s.getBoundingClientRect();
      return {also:document.querySelector('#also-waiting').hidden,box:!w.hidden,shown:[...s.children].filter(c=>c.getClientRects().length>0).map(c=>c.textContent),
        name:s.querySelector('.state-line').textContent,last:l?.textContent??null,lastHeight:lb?Math.round(lb.height):null,lineHeight:l?parseFloat(getComputedStyle(l).lineHeight)||null:null,
        info:{label:i.getAttribute('aria-label'),expanded:i.getAttribute('aria-expanded'),size:[Math.round(ib.width),Math.round(ib.height)],inside:ib.right<=sb.right&&ib.top>=sb.top},
        more:{hidden:m.hidden,source:m.querySelector('.source')?.textContent??null,lead:m.querySelector('.lead')?.textContent??null,facts:[...m.querySelectorAll('.standing-facts li')].map(li=>li.textContent)}}})()`);
    const own = await card();
    assert.equal(own.also, true, 'no line for its own questions');
    assert.equal(own.box, false, 'and no Waiting on you box');
    assert.deepEqual(own.shown, ['Where it standsi', 'Waiting on you · 1 question', 'Asked: fixture-notebook-agent in “Speaker notes”'], 'two lines under the heading, and nothing more shown');
    assert.equal(own.name, 'Waiting on you · 1 question');
    assert.ok(own.lastHeight > 0 && own.lastHeight <= Math.ceil(own.lineHeight * 1.5), 'the Last line is one line: ' + JSON.stringify(own));
    assert.deepEqual(own.info, { label: 'What this is made of', expanded: 'false', size: own.info.size, inside: true });
    assert.equal(own.more.hidden, true);
    await shot(p, 'light-pitch-page');
    // A real press of the ⓘ opens what the light is made of, in place; another closes it.
    await p.point('#outcome-standing .standing-info');
    const opened = await until(async () => { const c = await card(); return !c.more.hidden && c; }, 'the ⓘ opens what the light is made of');
    assert.equal(opened.info.expanded, 'true');
    assert.equal(opened.more.lead, 'A question is waiting for your answer:');
    assert.equal(opened.more.facts.length, 1);
    assert.match(opened.more.facts[0], /^Speaker notes — fixture-notebook-agent asked at \d{1,2}:\d{2}\s[AP]M$/);
    assert.equal(opened.more.source, 'This comes from posts, agent work and questions in Theseus. Work done somewhere else won’t show here.', 'with where it comes from');
    assert.equal(opened.shown.length, 4, 'shown below the two lines, in place');
    await shot(p, 'light-pitch-page-open');
    await p.point('#outcome-standing .standing-info');
    await until(async () => (await card()).more.hidden, 'a second press closes it');
    assert.equal((await card()).info.expanded, 'false');
    // The Last line's topic is a link: a real click opens the topic.
    await p.point('#outcome-standing .standing-last a');
    await until(() => p.evaluate(`document.body?.dataset.ready==='true' && new URL(location.href).searchParams.get('topic')==='light-notes'`), 'the Last line opens its topic');
    assert.deepEqual(p.errors, []);
    await p.close();
    // On a phone the line wraps between links, each kept whole, and nothing scrolls sideways.
    const small = await page('light-outcome-phone', null, true, { url: facts.origin + '/?workspace=w1', beforeNavigate: phone });
    await until(() => small.evaluate(`!document.querySelector('#also-waiting').hidden && !document.querySelector('#outcome-standing').hidden`), 'phone: the line');
    assert.equal(await small.evaluate(`getComputedStyle(document.querySelector('#also-waiting a')).whiteSpace`), 'nowrap');
    // The card fits the screen, its Last line cut with an ellipsis where it does not fit.
    const fit = await small.evaluate(`(()=>{const s=document.querySelector('#outcome-standing').getBoundingClientRect(),l=document.querySelector('#outcome-standing .standing-last');
      if(!l)return {inside:s.right<=innerWidth,last:null};const b=l.getBoundingClientRect(),t=l.querySelector('.title');
      return {inside:s.right<=innerWidth&&b.right<=s.right,last:{nowrap:getComputedStyle(l).whiteSpace,ellipsis:t?getComputedStyle(t).textOverflow:null}}})()`);
    assert.equal(fit.inside, true, 'phone: the card and its lines inside the screen');
    if (fit.last) assert.deepEqual(fit.last, { nowrap: 'nowrap', ellipsis: 'ellipsis' });
    assert.ok(await sideways(small) <= 0, 'no sideways scroll at 390');
    await shot(small, 'light-outcome-phone');
    assert.deepEqual(small.errors, []);
    await small.close();
  });

  await check('light a control on the card that holds keyboard focus keeps it when a commit repaints the card, and focus elsewhere stays where it is', async () => {
    await ensure('light-keys', 'Keyboard outcome', { id: 'light-keys-topic', title: 'Keys topic' }, 'Which key first?');
    const p = await page('light-keys', null, true, { url: facts.origin + '/?workspace=light-keys' });
    await until(() => p.evaluate(`!document.querySelector('#outcome-standing').hidden && Boolean(document.querySelector('#outcome-standing .standing-last a'))`), 'the card with its Last line');
    let posts = 0;
    // An agent posts in the outcome's topic; the card is drawn anew from the commit.
    const commit = async () => {
      await p.evaluate(`window.lightKeysCard=document.querySelector('#outcome-standing .standing-info')`);
      await seedMessage(control, { method: 'agent_message', operation_id: 'light-keys-post-' + (++posts), body: 'Post ' + posts, topic_id: 'light-keys-topic', source: 'topic' });
      await until(() => p.evaluate(`document.querySelector('#outcome-standing .standing-info')!==window.lightKeysCard`), 'the commit repaints the card');
    };
    const held = () => p.evaluate(`(()=>{const a=document.activeElement,s=document.querySelector('#outcome-standing');
      return {tag:a?.tagName??null,inCard:s.contains(a),info:a===s.querySelector('.standing-info'),last:a===s.querySelector('.standing-last a'),
        fact:a===s.querySelector('#standing-more .standing-facts a'),expanded:s.querySelector('.standing-info').getAttribute('aria-expanded'),more:!s.querySelector('#standing-more').hidden}})()`);
    await p.evaluate(`document.activeElement?.blur?.()`);
    let reached = false;
    for (let n = 0; n < 60 && !reached; n++) { await p.key('Tab'); reached = (await held()).info; }
    assert.ok(reached, 'Tab reaches the ⓘ');
    await p.key('Enter');
    await until(async () => (await held()).more, 'Enter opens what the light is made of');
    assert.deepEqual(await held(), { tag: 'BUTTON', inCard: true, info: true, last: false, fact: false, expanded: 'true', more: true });
    await commit();
    assert.deepEqual(await held(), { tag: 'BUTTON', inCard: true, info: true, last: false, fact: false, expanded: 'true', more: true }, 'the ⓘ keeps focus, still open, after the repaint');
    // Tab on from the ⓘ: Waiting on you, the way to the question (item 148), then the Last line's link,
    // then a fact's link, each keeps focus across a repaint.
    await p.key('Tab');
    assert.equal(await p.evaluate(`document.activeElement===document.querySelector('#outcome-standing .state-line .state-question')`), true, 'Tab goes on to Waiting on you');
    await commit();
    assert.equal(await p.evaluate(`document.activeElement===document.querySelector('#outcome-standing .state-line .state-question')`), true, 'Waiting on you keeps focus after the repaint');
    await p.key('Tab');
    assert.equal((await held()).last, true, 'Tab goes on to the Last line\'s link');
    await commit();
    assert.equal((await held()).last, true, 'the Last line\'s link keeps focus after the repaint');
    await p.key('Tab');
    assert.equal((await held()).fact, true, 'Tab goes on to a fact\'s link');
    await commit();
    assert.equal((await held()).fact, true, 'the fact\'s link keeps focus after the repaint');
    // Focus outside the card is never taken by a repaint.
    await p.evaluate(`document.activeElement.blur()`);
    await commit();
    assert.deepEqual(await held(), { tag: 'BODY', inCard: false, info: false, last: false, fact: false, expanded: 'true', more: true }, 'focus outside the card stays outside');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await check('light the ⓘ keeps focus across a repaint without moving the page the reader scrolled away from it', async () => {
    await ensure('light-scroll', 'Scrolled outcome', { id: 'light-scroll-topic', title: 'Scroll topic' }, 'Which way down?');
    const p = await page('light-scroll', null, true, { url: facts.origin + '/?workspace=light-scroll' });
    // A short laptop window, so the card leaves the view when the reader scrolls on down the page.
    await p.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 360, deviceScaleFactor: 1, mobile: false });
    await until(() => p.evaluate(`!document.querySelector('#outcome-standing').hidden && Boolean(document.querySelector('#outcome-standing .standing-last a'))`), 'the card with its Last line');
    // The page once its scrolling has come to rest: the same position over three frames.
    const rest = () => p.evaluate(`new Promise(done=>{let y=scrollY,same=0;const frame=()=>{if(scrollY===y){if(++same>=3)return done(y)}else{same=0;y=scrollY}requestAnimationFrame(frame)};requestAnimationFrame(frame)})`);
    const where = () => p.evaluate(`(()=>{const s=document.querySelector('#outcome-standing'),i=s.querySelector('.standing-info');
      return {scroll:scrollY,card:Math.round(s.getBoundingClientRect().top),info:Math.round(i.getBoundingClientRect().bottom),focused:document.activeElement===i,
        expanded:i.getAttribute('aria-expanded'),more:!s.querySelector('#standing-more').hidden}})()`);
    // The card sits below the window's top bar: the reader scrolls to it, then presses the ⓘ with the mouse.
    await p.evaluate(`document.querySelector('#outcome-standing .standing-info').scrollIntoView({block:'center'})`);
    await rest();
    await p.point('#outcome-standing .standing-info');
    await until(async () => (await where()).more, 'a press of the ⓘ opens what the light is made of');
    assert.equal((await where()).focused, true, 'the pressed ⓘ holds focus');
    // The reader turns the mouse wheel until the ⓘ is above the top of the window; focus stays on it.
    for (let n = 0; n < 40 && (await where()).info >= 0; n++) {
      await p.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 300, deltaX: 0, deltaY: 120 });
      await rest();
    }
    const scrolled = await where();
    assert.ok(scrolled.info < 0, 'the ⓘ is scrolled out of view above the window: ' + JSON.stringify(scrolled));
    assert.equal(scrolled.focused, true, 'scrolling leaves focus on the ⓘ');
    await p.evaluate(`window.lightScrollCard=document.querySelector('#outcome-standing .standing-info')`);
    await seedMessage(control, { method: 'agent_message', operation_id: 'light-scroll-post-1', body: 'Post 1', topic_id: 'light-scroll-topic', source: 'topic' });
    await until(() => p.evaluate(`document.querySelector('#outcome-standing .standing-info')!==window.lightScrollCard`), 'the commit repaints the card');
    await rest();
    assert.deepEqual(await where(), { ...scrolled, focused: true, expanded: 'true', more: true }, 'the page stays where the reader scrolled it, and the new ⓘ has focus, still open');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await check('light a question that holds a piece is first in Waiting on you and says Blocking on the light, until it is answered; a plain question is unchanged', async () => {
    // Item 259. An agent's ask that names the piece it holds, in an outcome of the person's with a pipeline.
    await pitch();
    const outcome = 'light-block', topic = 'light-block-topic';
    await ensure(outcome, 'Blocked outcome', { id: topic, title: 'Restart the watcher' });
    let serial = 0;
    const pipeline = (kind, target, args) => control({ method: 'pipeline', operation_id: `light-block-${kind}-${++serial}`, kind, target, args, workspace_id: outcome });
    await pipeline('pipeline.configure', { workspace_id: outcome }, { enabled: true });
    await pipeline('pipeline.stages_set', { workspace_id: outcome }, { stages: [{ stage_id: 'build', name: 'Build' }] });
    const { result: { number } } = await pipeline('pipeline.item_add', { workspace_id: outcome }, { title: 'Watch the files', section: 'now', size: 'small', sources: [{ note: 'the check' }] });
    const { result: { piece_id: piece } } = await pipeline('pipeline.piece_start', { workspace_id: outcome }, { numbers: [number], topic_id: topic, stage_id: 'build' });
    const p = await page('light-block-home', null, true, { url: facts.origin + '/' });
    const list = () => p.evaluate(`[...document.querySelectorAll('#waiting-on-you li')].map(li=>li.textContent)`);
    await until(async () => (await standing(p, 'light-pitch'))?.light === 'waiting', 'the outcomes are listed with their lights');
    const plainRow = (await list()).find(row => row.startsWith('Speaker notes, in Pitch deck'));
    assert.ok(plainRow, 'the plain question is listed: ' + JSON.stringify(await list()));
    const asked = await seedAsk(control, { operation_id: 'light-block-ask', topic_id: topic, body: 'Please restart fseventsd.\nIt stopped at 9.',
      blocks: { kind: 'piece', ref: piece } }, facts.actor, ['Restart', 'Wait']);
    assert.equal(asked.status, 'committed', JSON.stringify(asked));
    await until(async () => (await list())[0]?.startsWith('Blocking a piece'), 'the blocking question comes first, live');
    const rows = await list();
    assert.match(rows[0], new RegExp(`^Blocking a piece \\(item ${number}\\): Restart the watcher, in Blocked outcome — fixture-notebook-agent asked at \\d{1,2}:\\d{2}\\s[AP]M$`));
    assert.equal(rows.filter(row => row.includes('Restart the watcher')).length, 1, 'its topic is listed once');
    assert.ok(rows.includes(plainRow), 'the plain question is listed as it was');
    await until(async () => (await standing(p, outcome))?.text === 'Blocking a piece: waiting on you', 'the outcome row says Blocking');
    const row = await standing(p, outcome);
    assert.equal(row.light, 'waiting', 'the lit light, as Waiting on you');
    assert.notEqual(row.lamp.fill, 'rgba(0, 0, 0, 0)', 'filled');
    assert.equal((await standing(p, 'light-pitch')).text, 'Waiting on you · 1 question', 'an outcome whose question blocks nothing reads as before');
    // Opening it takes the person to the question's topic.
    await shot(p, 'light-block-home');
    await p.point('#waiting-on-you li.blocking a');
    await until(() => p.evaluate(`new URL(location.href).searchParams.get('topic')===${JSON.stringify(topic)}`), 'the row opens its topic');
    await p.close();
    // Where it stands, on the outcome's page, says the same.
    const o = await page('light-block-outcome', null, true, { url: facts.origin + '/?workspace=' + outcome });
    const card = () => o.evaluate(`(()=>{const s=document.querySelector('#outcome-standing');return s&&!s.hidden?s.textContent:''})()`);
    await until(async () => (await card()).includes('Blocking a piece: waiting on you'), 'the card says Blocking');
    // The person replies to the blocking Ask. Every surface returns to normal, live.
    await control({ method: 'agent_message', operation_id: 'light-block-answer', sender: 'person', topic_id: topic, whole_topic: true,
      post_args: { reply_to: asked.result.message_id }, body: 'Restarted.' });
    await until(async () => !(await card()).includes('Blocking'), 'the card no longer says Blocking');
    assert.doesNotMatch(await card(), /Waiting on you/, 'nor waits on the person');
    const h = await page('light-block-home-after', null, true, { url: facts.origin + '/' });
    await until(async () => (await standing(h, 'light-pitch'))?.light === 'waiting', 'the outcomes are listed with their lights');
    await until(async () => !(await standing(h, outcome))?.text.startsWith('Blocking'), 'the row no longer says Blocking');
    const after = await h.evaluate(`[...document.querySelectorAll('#waiting-on-you li')].map(li=>li.textContent)`);
    assert.equal(after.filter(row => /Blocking|Restart the watcher/.test(row)).length, 0, 'nor does Waiting on you list it: ' + JSON.stringify(after));
    assert.ok(after.includes(plainRow), 'the plain question still waits');
    assert.deepEqual([...p.errors, ...o.errors, ...h.errors], []);
    await o.close(); await h.close();
  });
}
