// Reply height and completion through isolated Core and real browser input.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import net from 'node:net';
import { mentionWarnings } from './fixtures/mention_warning_1430_browser.mjs';
import { fixtureControl } from './fixture_control.mjs';
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE), engine = process.env.AIM_BROWSER ?? 'chromium';
const evidence = process.argv[2]; await mkdir(evidence, { recursive: true });
const filter = new RegExp(process.argv[3] ?? '');
const sourceFiles = ['web/app.mjs', 'web/at-names.mjs', 'web/actor-names.mjs', 'web/people.mjs', 'web/mention-pick.mjs', 'web/writing-input.mjs', 'web/inline-composer.mjs', 'web/reader.mjs', 'web/aim.css', new URL(import.meta.url),
  new URL('./fixtures/mention_warning_1430_browser.mjs', import.meta.url)];
const hashes = Object.fromEntries(await Promise.all(sourceFiles.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
await writeFile(`${evidence}/source.json`, JSON.stringify({ base: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), hashes }, null, 2));
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person', '--opaque-people-637']);
const { control, exit, errors } = fixtureControl(child);
const results = [], cleanup = {}; let browser, origin, profile, activePage, failure;
const owned = new Set();
const processes = () => execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).trim().split('\n').map(line => {
  const [, pid, ppid, command] = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/); return { pid: +pid, ppid: +ppid, command };
});
function retainChildren() {
  const list = processes(); for (let changed = true; changed;) { changed = false;
    for (const p of list) if ((owned.has(p.ppid) || profile && p.command.includes(profile)) && !owned.has(p.pid)) { owned.add(p.pid); changed = true; }
  }
}

async function openComposer(page, surface, id) {
  if (surface === 'inline' || surface === 'reader') {
    const words = page.locator(`.message-card[data-id="${id}"] > .message-preview`);
    const field = page.locator(`[id="reply-${id}-writing-body"]`);
    await words.click();
    await field.waitFor();
    if (surface === 'inline') return { field, send: page.locator(`[id="reply-${id}-send"]`) };
    await words.click();
    await page.locator('#reader[open]').waitFor();
    return { field: page.locator('#writing-body'), send: page.locator('#send-reply') };
  }
  if (surface === 'pencil') {
    if (await page.locator('#things-open').isVisible()) await page.locator('#things-open').click();
    await page.locator('#new-message').click();
  }
  return { field: page.locator('#inline-writing-body'), send: page.locator('#inline-send') };
}

try {
  const facts = await control({ method: 'ready' }); origin = facts.origin;await writeFile(`${evidence}/fixture.json`,JSON.stringify({origin,pid:child.pid}));
  assert.equal((await control({method:'agent_message',operation_id:'972-human-member',sender:'fixture-other-person',join:true,whole_topic:true,post_args:{divergence_reason:'Picker human member fixture'},body:'A second person in this topic'})).status,'committed');
  await control({method:'actor_name',actor_id:facts.agent,name:'Mention Guide'});
  profile = await mkdtemp(`${evidence}/${engine}-profile-`);
  if (engine === 'webkit') {
    // WebKit has no default persistent context. Keep its temporary profile
    // under the same run-owned directory for the process and cleanup checks.
    const temp = process.env.TMPDIR;
    process.env.TMPDIR = profile;
    try {
      browser = await engines.webkit.launch();
      for (const p of processes()) if (p.ppid === process.pid && /MiniBrowser|pw_run|Playwright|WebKit/i.test(p.command)) owned.add(p.pid);
    }
    finally { if (temp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = temp; }
  } else {
    const persistent = await engines[engine].launchPersistentContext(profile, { headless: true,
      ...(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {}) });
    browser = persistent.browser();
  }
  retainChildren(); assert.ok(owned.size);
  for (const width of [1280,390]) for (const look of ['bookends','paper']) for (const surface of ['inline','reader','topic','pencil']) {
    const key=`${width}-${look}-${surface}`;if(!filter.test(key))continue;
    const made=await control({method:'agent_message',operation_id:`972-parent-${key}`,sender:facts.agent,whole_topic:true,post_args:{divergence_reason:'Independent native mention case'},body:`Mention parent ${key}`});
    assert.equal(made.status,'committed');const id=made.result.message_id;
    const context=await browser.newContext({viewport:{width,height:900},hasTouch:width===390,isMobile:width===390,colorScheme:look==='paper'?'light':'dark'});
    await context.addInitScript(look=>localStorage.setItem('theseus-look',look),look);
    const page=await context.newPage();activePage=page;page.setDefaultTimeout(6000);
    const errors=[],sends=[];page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{try{if(r.postDataJSON()?.kind==='message.send')sends.push(r.postDataJSON());}catch{}});
    const result={key,errors};
    try {
      await page.goto(origin+'/?topic=t1');await page.locator('body[data-ready=true]').waitFor();
      const { field, send } = await openComposer(page, surface, id);
      await field.waitFor();await field.fill('');await field.pressSequentially('Please ask @');
      const list=page.getByRole('listbox',{name:'People to mention'});await list.waitFor();
      assert.equal(await list.getByRole('option').count(),2,'@ offers both the agent and the other person, excluding self and outsiders');
      assert.ok((await list.innerText()).includes('@fixture-other-person'));
      await page.keyboard.press('ArrowDown');assert.ok((await list.locator('[aria-selected=true]').innerText()).includes('@fixture-other-person'));await page.keyboard.press('ArrowUp');
      await page.screenshot({path:`${evidence}/${key}-picker.png`});
      assert.ok(await list.getByRole('option').evaluateAll(rows=>rows.every(n=>n.scrollWidth<=n.clientWidth+1)),'long member IDs wrap without clipping');
      const bounds=await list.boundingBox();assert.ok(bounds.x>=0 && bounds.x+bounds.width<=width+1,'picker fits viewport');
      const typed=facts.agent.slice(0,5);await field.pressSequentially(typed);
      const option = list.getByRole('option', { name: '@Mention Guide', exact: true });
      await option.waitFor();
      assert.equal(await option.getAttribute('data-actor-id'), facts.agent);
      const narrowed=await list.getByRole('option').evaluateAll(rows=>rows.map(row=>row.dataset.actorId));
      assert.ok(narrowed.length && narrowed.every(id=>id.toLowerCase().startsWith(typed.toLowerCase())));
      assert.equal(await option.innerText(), '@Mention Guide', 'the picker shows the public name for an ID match');
      result.beforePick=await field.evaluate(n=>({body:n.value,whiteSpace:getComputedStyle(n).whiteSpace,selection:[n.selectionStart,n.selectionEnd]}));
      await page.keyboard.press('Tab');assert.equal(await field.inputValue(),`Please ask @${facts.agent} `);assert.equal(await list.isVisible(),false);
      assert.equal(await field.evaluate(n=>document.activeElement===n),true);assert.equal(sends.length,0,'Tab chooses without sending or moving focus');
      const completed=await field.inputValue();await page.keyboard.press('Meta+z');result.undoBody=await field.inputValue();assert.notEqual(result.undoBody,completed,'completion participates in native Undo');
      await page.keyboard.press('Meta+Shift+z');assert.equal(await field.inputValue(),completed,'native Redo restores exact completed writing');
      await field.fill('Keep @');await list.waitFor();await page.keyboard.press('Escape');assert.equal(await field.inputValue(),'Keep @');assert.equal(await field.isVisible(),true);assert.equal(await list.isVisible(),false);
      await field.fill('mail');await field.pressSequentially(`@${facts.agent}`);assert.equal(await list.isVisible(),false,'email interior stays plain text');
      await field.fill('Ask @notebook');assert.equal(await list.isVisible(),false,'999 closes for an interior-only ID match');
      await field.fill('Ask @zz-no-member');assert.equal(await list.getByRole('option').count(),0);assert.equal(await list.isVisible(),false);await page.keyboard.press('Enter');assert.equal(await field.inputValue(),'Ask @zz-no-member\n','no match does not swallow Return');
      await field.fill('Ask @mEn');await list.waitFor();assert.equal(await list.getByRole('option').count(),1,'999 matches a case-folded display-name prefix');
      await page.keyboard.press('Enter');assert.equal(await field.inputValue(),`Ask @${facts.agent} `);
      // Put the caret inside a partial token using actual keys; choosing must
      // replace its suffix too while keeping all surrounding writing.
      await field.fill('Before @zz after');await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');
      await list.waitFor();
      assert.equal(await option.getAttribute('data-actor-id'), facts.agent);
      if(width===390)await option.tap();else await option.click();
      assert.equal(await field.inputValue(),`Before @${facts.agent} after`);assert.equal(await field.evaluate(n=>document.activeElement===n),true);
      // Preserve existing prefix routing when the picker is used at the start.
      await field.fill('@');await list.waitFor();
      assert.equal(await option.getAttribute('data-actor-id'), facts.agent);
      if(width===390)await option.tap();else await option.click();
      await field.pressSequentially(`Exact mention send ${key}`);const body=await field.inputValue();
      await page.screenshot({path:`${evidence}/${key}.png`});
      const receipt=page.waitForResponse(r=>{try{return r.request().postDataJSON()?.kind==='message.send';}catch{return false;}});
      if(width===390)await send.tap();else await send.click();
      result.receipt=await(await receipt).json();assert.equal(result.receipt.status,'committed');
      result.source=await control({method:'agent_view',actor:facts.actor,name:'source',args:{source_ref:{kind:'message',id:result.receipt.result.message_id}}});
      assert.equal(result.source.body,body);assert.equal(result.source.topic_id,'t1');
      assert.ok(result.source.addressees.some(x=>(typeof x==='string'?x:x.actor_id)===facts.agent),'leading @agent still routes through Core');
      if(surface==='inline'||surface==='reader')assert.equal(result.source.reply_to,id);
      assert.deepEqual(errors,[]);result.pass=true;
    }catch(error){result.error=error.stack;await page.screenshot({path:`${evidence}/${key}-failure.png`,fullPage:true});await writeFile(`${evidence}/${key}-failure.html`,await page.content());}
    results.push(result);await writeFile(`${evidence}/observations.json`,JSON.stringify(results,null,2));retainChildren();await context.close();
  }
  if (filter.test('1429-person-mentions')) {
    const cynthia = 'p-' + '1'.repeat(32), other = 'p-' + '2'.repeat(32);
    const team = async (member, present) => {
      const receipt = await control({ method: 'outcome_change', sender: facts.actor, workspace_id: 'w1',
        member, present, operation_id: '1429-' + member + '-' + present });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    };
    await team(cynthia, true);
    let otherJoined = false;
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = activePage = await context.newPage();
    page.setDefaultTimeout(5000);
    const result = { key: '1429-person-mentions', errors: [], sends: 0, drafts: {} };
    page.on('pageerror', error => result.errors.push(error.message));
    page.on('request', request => {
      if (request.postData()?.includes('"message.send"')) ++result.sends;
    });
    const gate = Promise.withResolvers();
    result.views = [];
    let requested = false;
    await page.route('**/api/view', async route => {
      result.views.push(route.request().postDataJSON().name);
      if (route.request().postDataJSON().name === 'workspace_members') { requested = true; await gate.promise; }
      await route.continue();
    });
    const field = page.locator('#inline-writing-body');
    const list = page.getByRole('listbox', { name: 'People to mention' });
    const row = list.getByRole('option', { name: '@Cynthia', exact: true });
    const offered = id => page.locator('#addressable-names option[data-actor-id="' + id + '"]');
    try {
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await field.pressSequentially('@cy');
      result.rosterRequestedAtTyping = requested;
      assert.equal(await list.isVisible(), false);
      gate.resolve();
      await offered(cynthia).waitFor({ state: 'attached' });
      const complete = async stage => {
        await row.waitFor();
        assert.equal(await field.inputValue(), '@cy');
        assert.equal(await list.getByRole('option').count(), 1);
        if (['startup', 'stopped'].includes(stage)) await page.screenshot({ path: evidence + '/1429-' + stage + '.png' });
        await field.press('Tab');
        result.drafts[stage] = await field.inputValue();
        assert.equal(result.drafts[stage], '@Cynthia ', stage);
        if (stage === 'startup') await page.screenshot({ path: evidence + '/1429-completed.png' });
      };
      await complete('startup');
      // Capture the real topic controller on its next online signal. Hold its
      // scheduler still to exercise each transient state across real keypresses.
      const live = await page.evaluateHandle(async () => {
        const app = document.querySelector('script[src$="/app.mjs"]').src;
        const { Freshness } = await import(new URL('./freshness.mjs', app));
        const request = Freshness.prototype.request;
        let topic;
        try {
          Freshness.prototype.request = function(...args) {
            if (this.topicId === 't1') topic = this;
            return request.apply(this, args);
          };
          window.dispatchEvent(new Event('online'));
        } finally { Freshness.prototype.request = request; }
        topic.setVisible(false);
        await topic.running;
        return topic;
      });
      for (const stage of ['workspace_members', 'topic', 'actors', 'availability', 'announced', 'stopped']) {
        await live.evaluate((fresh, key) => {
          if (key === 'stopped') fresh.stopped = true;
          else if (key === 'announced') fresh.request({ contentChanged: true });
          else fresh.invalidate(key, 0, true);
        }, stage);
        await field.fill('');
        await field.pressSequentially('@cy');
        await complete(stage);
        await live.evaluate((fresh, key) => {
          if (key === 'stopped') fresh.stopped = false;
          else if (key !== 'announced') fresh.forget(key);
        }, stage);
      }
      await field.fill('@cy');
      await row.waitFor();
      await control({ method: 'actor_name', actor_id: other, name: 'cYnThIa' });
      await team(other, true);
      otherJoined = true;
      await live.evaluate(fresh => fresh.setVisible(true, { refresh: true }));
      await offered(other).waitFor({ state: 'attached' });
      await list.waitFor({ state: 'hidden' });
      await field.press('Tab');
      result.duplicate = await field.inputValue();
      assert.equal(result.duplicate, '@cy');
      assert.equal(result.sends, 0);
      assert.deepEqual(result.errors, []);
      result.pass = true;
    } catch (error) {
      result.error = error.stack;
      await page.screenshot({ path: evidence + '/1429-failure.png' });
    } finally {
      gate.resolve();
      results.push(result);
      await writeFile(evidence + '/observations.json', JSON.stringify(results, null, 2));
      retainChildren();
      await context.close();
      await team(cynthia, false);
      if (otherJoined) await team(other, false);
      await control({ method: 'actor_name', actor_id: other, name: 'Morgan' });
    }
  }
  const names = [
    { key: '550-unique-laptop-topic', width: 1280, surface: 'topic', name: 'Cynthia', teamName: 'Cedar Guide' },
    { key: '550-unique-laptop-inline', width: 1280, surface: 'inline', name: 'Cynthia', teamName: 'Cedar Guide' },
    { key: '550-unique-phone-reader', width: 390, surface: 'reader', name: 'Cynthia', teamName: 'Cedar Guide' },
    { key: '550-unique-phone-pencil', width: 390, surface: 'pencil', name: 'Cynthia', teamName: 'Cedar Guide' },
    { key: '550-shared-phone-pencil', width: 390, surface: 'pencil', name: 'fixture-other-person', teamName: 'cYnThIa' },
    { key: '550-team-change-laptop-topic', width: 1280, surface: 'topic', name: 'fixture-other-person', teamName: 'Cedar Guide', teamChange: true },
  ].filter(({ key }) => filter.test(key));
  if (names.length) {
    const person = 'fixture-other-person', teammate = 'fixture-outside-agent';
    await control({ method: 'actor_name', actor_id: person, name: 'Cynthia' });
    const added = await control({ method: 'agent_message', operation_id: '550-teammate', sender: teammate, member: true,
      whole_topic: true, post_args: { divergence_reason: 'Workspace-only member for picker coverage' }, body: 'A new member of the team' });
    assert.equal(added.status, 'committed');
    for (const { key, width, surface, name, teamName, teamChange } of names) {
      await control({ method: 'actor_name', actor_id: teammate, name: teamName });
      const replying = surface === 'inline' || surface === 'reader';
      let parent;
      if (replying) {
        const made = await control({ method: 'agent_message', operation_id: `${key}-parent`, sender: facts.agent, whole_topic: true,
          post_args: { divergence_reason: 'Start each reply case with a fresh parent' }, body: `Mention parent ${key}` });
        assert.equal(made.status, 'committed');
        parent = made.result.message_id;
      }
      const phone = width === 390;
      const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone });
      const page = await context.newPage();
      activePage = page;
      page.setDefaultTimeout(6000);
      const result = { key, errors: [] };
      page.on('pageerror', error => result.errors.push(error.message));
      let releaseTeamRead;
      try {
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await page.locator(`#addressable-names option[data-actor-id="${teammate}"]`).waitFor({ state: 'attached' });
        const { field, send } = await openComposer(page, surface, parent);
        await field.waitFor();
        const list = page.getByRole('listbox', { name: 'People to mention' });
        const row = list.locator(`[data-actor-id="${person}"]`);
        if (teamChange) {
          const newcomer = 'fixture-planning-agent';
          await field.pressSequentially('@cY');
          await row.waitFor();
          await field.press('Tab');
          assert.equal(await field.inputValue(), '@Cynthia ');
          await field.fill('@cY');
          await row.waitFor();
          assert.equal(await row.innerText(), '@Cynthia · fixture-other-person');
          const gate = new Promise(resolve => { releaseTeamRead = resolve; });
          await page.route('**/api/view', async route => {
            if (route.request().postDataJSON().name === 'workspace_members') await gate;
            await route.continue();
          });
          const teamRequested = page.waitForRequest(request => request.url().endsWith('/api/view') &&
            request.postDataJSON()?.name === 'workspace_members');
          await control({ method: 'actor_name', actor_id: newcomer, name: 'Cynthia' });
          const joined = await control({ method: 'agent_message', operation_id: '550-late-team', sender: newcomer, member: true,
            whole_topic: true, post_args: { divergence_reason: 'A new collision while the picker is open' }, body: 'Joined the team' });
          assert.equal(joined.status, 'committed');
          await teamRequested;
          assert.equal(await list.getByRole('option').count(), 1, 'only the original match is cached');
          assert.equal(await row.innerText(), '@Cynthia · fixture-other-person', 'the menu was already open');
          await field.press('Tab');
          assert.equal(await field.inputValue(), '@Cynthia ', 'the name is still unique in the draft roster');
          await field.fill('@cY');
          await row.waitFor();
          releaseTeamRead();
          await page.locator(`#addressable-names option[data-actor-id="${newcomer}"]`).waitFor({ state: 'attached' });
          assert.equal(await field.inputValue(), '@cY', 'a new collision never changes the writing');
          assert.equal(await row.innerText(), '@fixture-other-person · Cynthia');
          assert.equal(await row.getAttribute('aria-selected'), 'true');
          await row.click();
          assert.equal(await field.inputValue(), '@fixture-other-person ', 'choosing the refreshed row uses the ID');
        }
        await field.fill('');
        await field.pressSequentially('@cY');
        await row.waitFor();
        const label = name === person ? `@${person} · Cynthia` : `@Cynthia · ${person}`;
        assert.equal(await row.innerText(), label);
        assert.equal(await list.getByRole('option').count(), teamChange || teamName === 'cYnThIa' ? 2 : 1);
        await page.screenshot({ path: `${evidence}/${key}-picker.png` });
        if (phone) await row.tap();
        else if (teamChange) await row.click();
        else await field.press('Tab');
        result.inserted = await field.inputValue();
        assert.equal(result.inserted, `@${name} `);
        assert.equal(await field.evaluate(input => document.activeElement === input), true);
        await field.pressSequentially(`Picker receipt ${key}`);
        const body = await field.inputValue();
        await page.screenshot({ path: `${evidence}/${key}.png` });
        const receipt = page.waitForResponse(response => {
          try { return response.request().postDataJSON()?.kind === 'message.send'; } catch { return false; }
        });
        await send.click();
        result.receipt = await (await receipt).json();
        assert.equal(result.receipt.status, 'committed');
        result.source = await control({ method: 'agent_view', actor: facts.actor, name: 'source',
          args: { source_ref: { kind: 'message', id: result.receipt.result.message_id } } });
        assert.equal(result.source.body, body);
        // Starting a reply keeps the source author in To alongside the mention.
        assert.deepEqual(result.source.addressees.map(actor => typeof actor === 'string' ? actor : actor.actor_id),
          replying ? [facts.agent, person] : [person]);
        if (replying) assert.equal(result.source.reply_to, parent);
        assert.deepEqual(result.errors, []);
        result.pass = true;
      } catch (error) {
        result.error = error.stack;
        await page.screenshot({ path: `${evidence}/${key}-failure.png`, fullPage: true });
      } finally {
        releaseTeamRead?.();
        results.push(result);
        await writeFile(`${evidence}/observations.json`, JSON.stringify(results, null, 2));
        retainChildren();
        await context.close();
      }
    }
  }
  const widths = [1280, 390].filter(width => filter.test('637-person-names-' + width));
  if (widths.length) {
    const outside = 'p-' + '0'.repeat(32), cynthia = 'p-' + '1'.repeat(32), other = 'p-' + '2'.repeat(32);
    const opaque = /p-[0-9a-f]{32}/i;
    for (const [actor_id, name] of [
      ['fixture-other-person', 'Fixture Person'], ['fixture-outside-agent', 'Outside Guide'], ['fixture-planning-agent', 'Planning Guide'],
    ]) await control({ method: 'actor_name', actor_id, name });
    const [today] = await control({ method: 'navigation_topics', topics: [{ id: 'today-fixture', title: 'Today' }] });
    assert.equal(today.status, 'committed');
    const agent = await control({ method: 'agent_message', operation_id: '637-grid-agent', sender: facts.agent, member: true,
      whole_topic: true, post_args: { divergence_reason: 'Native person display fixture' }, body: 'A guide’s note for the team' });
    assert.equal(agent.status, 'committed');
    for (const [sender, body] of [[cynthia, 'Cynthia’s note for today'], [other, 'Morgan’s update']]) {
      const made = await control({ method: 'agent_message', operation_id: '637-seed-' + sender, sender, member: true, join: true,
        whole_topic: true, body });
      assert.equal(made.status, 'committed');
    }
    const todayMessage = await control({ method: 'agent_message', operation_id: '637-today', sender: cynthia, join: true,
      topic_id: 'today-fixture', whole_topic: true, post_args: { divergence_reason: 'Native Today fixture' }, body: 'A person’s note in Today' });
    assert.equal(todayMessage.status, 'committed');
    for (const width of widths) {
      const key = '637-person-names-' + width;
      const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width === 390, isMobile: width === 390 });
      let page;
      const result = { key, errors: [] };
      const visibleNames = async (stage, expected = /Cynthia/) => {
        const words = await page.locator('body').innerText();
        assert.doesNotMatch(words, opaque, stage);
        assert.match(words, expected, stage);
        assert.deepEqual(await page.locator('[title], [aria-label]').evaluateAll(nodes => nodes
          .filter(node => node.getClientRects().length && [node.title, node.getAttribute('aria-label')].some(value => /p-[0-9a-f]{32}/i.test(value)))
          .map(node => node.className)), [], stage + ' accessible names');
        await page.screenshot({ path: `${evidence}/${key}-${stage}.png`, animations: 'disabled' });
      };
      const visibleCynthia = async stage => {
        // Return to the full header before checking the actual person pill.
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        const roster = page.locator('.topic-header-roster');
        await roster.waitFor();
        const pill = roster.locator(`button[data-topic-team="${cynthia}"]:not(.topic-header-measure *)`);
        const folded = await pill.evaluate(button => Boolean(button.closest('.topic-header-folded-pills')));
        const more = roster.getByRole('button', { name: /more in this topic/i });
        const toggle = () => width === 390 ? more.tap() : more.click();
        if (folded) await toggle();
        const named = pill.and(roster.getByRole('button', { name: 'Cynthia', exact: true }));
        await named.waitFor({ state: 'visible' });
        assert.equal(await named.innerText(), 'Cynthia');
        await visibleNames(stage);
        if (folded) {
          await toggle();
          await roster.locator('#topic-header-more-people').waitFor({ state: 'hidden' });
        }
      };
      const ready = async route => {
        // Each destination has an independent document. A WebKit navigation
        // can report the preceding document's cancelled reads on the new page.
        if (page) await page.close();
        page = activePage = await context.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', error => result.errors.push(error.message));
        await page.goto(origin + route);
        await page.locator('body[data-ready=true]').waitFor();
      };
      const send = async () => {
        const committed = page.waitForResponse(response => {
          try { return response.request().postDataJSON()?.kind === 'message.send'; } catch { return false; }
        });
        await page.locator('#inline-send').click();
        const receipt = await (await committed).json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result.message_id;
      };
      const deliveries = async (actor, id) => {
        const answer = await control({ method: 'agent_view', actor, name: 'deliveries' });
        assert.ok(Array.isArray(answer.items), JSON.stringify(answer));
        return answer.items.filter(item => item.message_id === id);
      };
      const addressed = async (actor, id) => {
        const answer = await control({ method: 'agent_view', actor, name: 'attention' });
        assert.ok(Array.isArray(answer.latest_addressed), JSON.stringify(answer));
        return answer.latest_addressed.some(item => item.message.id === id);
      };
      try {
        await control({ method: 'actor_name', actor_id: outside, name: 'Avery' });
        await control({ method: 'actor_name', actor_id: other, name: 'Morgan' });
        await ready('/?topic=t1');
        await visibleCynthia('topic');
        const offeredCynthia = await page.locator('#addressable-names option').evaluateAll((options, id) =>
          options.find(option => option.dataset.actorId === id || option.value === id)?.value, cynthia);
        assert.equal(offeredCynthia, 'Cynthia');
        await page.locator('#topic-team-link').click();
        await page.locator('#team-page').getByText('Mention Guide', { exact: true }).first().waitFor();
        await visibleNames('agents', /Mention Guide/);
        await ready('/?topic=today-fixture');
        await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
        await visibleCynthia('today');
        await ready('/?team=w1');
        await page.locator('#team-page').getByText('Cynthia', { exact: true }).first().waitFor();
        await visibleNames('team');
        await ready('/?people');
        await page.locator('#settings-directory').getByRole('heading', { name: 'Cynthia', exact: true }).waitFor();
        await visibleNames('people');
        await ready('/?topic=t1');
        const field = page.locator('#inline-writing-body');
        await field.pressSequentially('@Cyn');
        const option = page.getByRole('listbox', { name: 'People to mention' }).getByRole('option', { name: '@Cynthia', exact: true });
        await option.waitFor();
        await visibleNames('mentions');
        if (width === 390) await option.tap(); else await field.press('Tab');
        assert.equal(await field.inputValue(), '@Cynthia ');
        await field.pressSequentially('Please review this note.');
        await page.locator('#inline-who-chip').click();
        const ask = page.locator('#inline-intent-row button[data-intent="ask"]');
        await ask.click();
        assert.equal(await ask.getAttribute('aria-pressed'), 'true');
        await visibleNames('ask');
        await page.locator('#inline-who-done').click();
        const mentioned = await send();
        assert.ok((await deliveries(cynthia, mentioned)).length, 'the mentioned person is delivered the writing');
        assert.equal(await addressed(cynthia, mentioned), true);
        assert.equal(await addressed(other, mentioned), false);

        await control({ method: 'actor_name', actor_id: outside, name: 'Cynthia' });
        await control({ method: 'actor_name', actor_id: other, name: 'Cynthia' });
        await ready('/?topic=t1');
        await page.locator('#inline-writing-body').fill('Please check the second draft.');
        await page.locator('#inline-who-chip').click();
        if (width === 390) await page.locator('#inline-recipient-open').click();
        const choices = page.locator('#inline-recipient-chips');
        const first = choices.locator(`button[data-name="${cynthia}"]`), second = choices.locator(`button[data-name="${other}"]`);
        await second.waitFor();
        // WebKit adds a line break after the flex child in button.innerText.
        // Check the visible label itself and the whole button's accessible name.
        const label = async button => {
          const name = button.locator('.recipient-name');
          const text = await name.count() ? name : button;
          await text.waitFor({ state: 'visible' });
          return text.innerText();
        };
        const labels = await Promise.all([label(first), label(second)]);
        assert.notEqual(labels[0], labels[1]);
        assert.ok(labels.every(label => label.startsWith('Cynthia')));
        await page.locator(`#directory-names [data-actor-id="${outside}"]`).waitFor({ state: 'attached' });
        const expectedLabels = await page.locator('#directory-names option').evaluateAll((options, ids) =>
          ids.map(id => options.find(option => option.dataset.actorId === id)?.value), [cynthia, other]);
        assert.deepEqual(labels, expectedLabels, 'the topic keeps directory colors with one person outside it');
        for (const [index, button] of [first, second].entries()) {
          const named = choices.getByRole('button', { name: expectedLabels[index], exact: true });
          assert.equal(await button.and(named).isVisible(), true, 'each button exposes its full directory label');
        }
        const dot = button => button.evaluate(node => {
          const style = getComputedStyle(node, '::before');
          return { width: style.width, height: style.height, color: style.backgroundColor };
        });
        const marks = await Promise.all([dot(first), dot(second)]);
        assert.ok(marks.every(mark => mark.width === '10px' && mark.height === '10px'));
        assert.notEqual(marks[0].color, marks[1].color);
        if (width === 390) assert.equal(await first.evaluate(node => getComputedStyle(node).justifyContent), 'flex-start');
        const pill = page.locator(`.topic-header-roster [data-topic-team="${other}"]`);
        assert.deepEqual(await dot(pill), marks[1], 'the topic pill and To choice use the same color');
        await visibleNames('duplicate');
        await second.click();
        assert.equal(await second.getAttribute('aria-pressed'), 'true');
        assert.equal(await first.getAttribute('aria-pressed'), 'false');
        if (width === 390) await page.locator('#inline-recipient-done').click();
        await page.locator('#inline-who-done').click();
        const selected = await send();
        const source = await control({ method: 'agent_view', actor: facts.actor, name: 'source',
          args: { source_ref: { kind: 'message', id: selected } } });
        assert.deepEqual(source.addressees.map(actor => typeof actor === 'string' ? actor : actor.actor_id), [other]);
        assert.ok((await deliveries(other, selected)).length, 'the chosen person is delivered the writing');
        assert.equal(await addressed(other, selected), true);
        assert.equal(await addressed(cynthia, selected), false);
        assert.deepEqual(result.errors, []);
        result.pass = true;
      } catch (error) {
        result.error = error.stack;
        await page.screenshot({ path: `${evidence}/${key}-failure.png`, fullPage: true });
        await writeFile(`${evidence}/${key}-failure.html`, await page.content());
      } finally {
        results.push(result);
        retainChildren();
        await context.close();
        await writeFile(`${evidence}/observations.json`, JSON.stringify(results, null, 2));
      }
    }
  }
  await mentionWarnings({ browser, control, facts, openComposer, evidence, results, filter, retainChildren });
} catch (error) {
  failure = error;
  if (activePage && !activePage.isClosed()) {
    await activePage.screenshot({ path: `${evidence}/failure.png`, fullPage: true });
    await writeFile(`${evidence}/failure.html`, await activePage.content());
    await writeFile(`${evidence}/events.json`, JSON.stringify(await activePage.evaluate(() => window.events975??[]), null, 2));
  }
} finally {
  if (browser) { retainChildren(); await browser.close(); cleanup.disconnected = !browser.isConnected(); }
  cleanup.browserStarted=Boolean(browser);cleanup.disconnected=browser?!browser.isConnected():true;
  child.stdin.end(); cleanup.fixtureExit = await exit; cleanup.fixtureErrors = errors();
  const ps = processes();
  cleanup.fixturePid = child.pid; cleanup.fixtureAbsent = !ps.some(p => p.pid === child.pid);
  cleanup.ownedPids = [...owned]; cleanup.remainingOwned = ps.filter(p => owned.has(p.pid));
  cleanup.profile = profile; cleanup.profileProcesses = profile ? ps.filter(p => p.command.includes(profile)) : [];
  if (profile && cleanup.disconnected && !cleanup.remainingOwned.length && !cleanup.profileProcesses.length) await rm(profile, { recursive: true });
  cleanup.profileAbsent = profile ? await access(profile).then(() => false, () => true) : null;
  if (origin) cleanup.portClosed = await new Promise(resolve => { const url = new URL(origin), socket = net.createConnection({ host: url.hostname, port: Number(url.port) });
    socket.once('connect', () => { socket.destroy(); resolve(false); }); socket.once('error', () => resolve(true)); });
  await writeFile(`${evidence}/results.json`, JSON.stringify({ engine, results, cleanup, failure: failure?.stack ?? null }, null, 2));
}
assert.equal(cleanup.disconnected, true); assert.equal(cleanup.fixtureExit.code, 0); assert.equal(cleanup.fixtureErrors, '');
assert.equal(cleanup.fixtureAbsent, true); assert.equal(cleanup.portClosed, true);
assert.deepEqual(cleanup.remainingOwned, []); assert.deepEqual(cleanup.profileProcesses, []); assert.equal(cleanup.profileAbsent, true);
for (const path of sourceFiles) assert.equal(createHash('sha256').update(await readFile(path)).digest('hex'),hashes[path],`${path} stayed fixed during the run`);
if (failure) throw failure;
assert.ok(results.length && results.every(r => !r.error), "972 native cases pass; inspect observations");
console.log(JSON.stringify({ passed: results.length, cleanup }));
