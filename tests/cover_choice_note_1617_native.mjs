// Run from the checkout being served. Pass OUT chromium|webkit paper|black [--before] [--edited] [width].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, look, onlyWidth] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const edited = process.argv.includes('--edited');
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['dossier-cover.mjs', 'ask-choice-controls.mjs', 'cover-ask.mjs',
  'cover-answers.mjs', 'reactions.mjs', 'journal.mjs', 'stack-look.css']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const result = { engine, version: browser.version(), look, before, build, cases: [] };

async function seed(control, actor, agent) {
  const topic_id = 'trails';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Ridge survey', participants: [agent] }] });
  const commit = async args => {
    const receipt = await control({ operation_id: crypto.randomUUID(), ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (sender, body, extra) => commit({ method: 'agent_message', topic_id, source: 'topic', sender, body, read: true, ...extra });
  const asks = [];
  for (const [kind, text] of [['reply', 'Which ferry works?'], ['go', 'May I share the map?'],
    ['close', 'Which area is complete?'], ['choice', 'Which trail should we mark first?']]) {
    if (edited && kind !== 'reply') continue;
    const { message_id: root } = await post(actor, 'Plan the ' + kind + ' survey', { divergence_reason: 'A separate trip.' });
    const reply = { reply_to: root, reply_without_quote: 'For the full survey.' };
    const { message_id: first } = await post(agent, 'Both routes are clear.', { ...reply, join: true });
    await commit({ method: 'stack_act', kind: 'stack.birth', sender: agent, message_id: root,
      args: { nature: 'Decision', reply_id: first, stands: 'The footbridge is open.',
        done_when: 'The team has a trail plan.' } });
    const { cover_revision } = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } });
    const options = kind === 'go' ? [] : [kind === 'close' ? 'North · Mark done' : 'North', 'South'];
    const { message_id: ask } = await post(agent, text, { join: true, whole_topic: true, post_args: {
      ...reply, intent: 'ask', go_ahead: kind === 'go', addressees: [actor], ask_wait: { root_id: root, cover_revision,
        questions: [{ actor_id: actor, text, options, ...(kind === 'close' && {closes:0}), default: options[0] ?? null, reason: options.length ? null : 'Please confirm.' }] },
    } });
    if (edited) {
      const source = await control({ method: 'agent_view', actor, name: 'source',
        args: { source_ref: { kind: 'message', id: ask } } });
      assert.ok(source.body.endsWith(text));
      await commit({ method: 'agent_edit', sender: agent, message_id: ask, legacy_ask_revision: true,
        body: source.body.slice(0, -text.length) + 'The ferry is cancelled. Which bus works?' });
      const view = await control({ method: 'agent_view', actor, name: 'dossier_cover', args: { message_id: root } });
      const wait = view.cover.waiting.find(row => row.ask_id === ask);
      assert.equal(wait.can_reply_after_edit, true);
      assert.equal(wait.can_choose, false);
      assert.equal(wait.revision, 1);
    }
    asks.unshift({ root, ask, kind });
  }
  await commit({ method: 'agent_pulse', sender: agent, topic_id, args: {
    headline: 'The ridge is open.', moves: [{ root_id: asks[0].root, words: 'Choose a route for Saturday.' }] } });
  return { asks, topic_id };
}

async function scene(width) {
  const phone = width === 390;
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
  const { control, exit, errors } = fixtureControl(fixture);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, isMobile: phone,
    hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
  page.setDefaultTimeout(12000);
  const sample = { width, steps: [], errors: [] };
  result.cases.push(sample);
  page.on('pageerror', error => sample.errors.push(error.message));
  const press = el => phone ? el.tap() : el.click();
  const shot = async name => {
    await page.screenshot({path: join(out, width + '-' + name + '.png')});
    sample.steps.push(name);
    console.log(engine, width, name);
  };
  try {
    const { origin, actor, agent, token, instance_id } = await control({method:'ready'});
    const {asks, topic_id} = await seed(control,actor,agent);
    const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
    const bootstrap = await (await fetch(origin + '/api/bootstrap', {headers})).json();
    const {authority: { authority_id, authority_epoch },steady_dossier_order} = bootstrap;
    const turnOn = await (await fetch(origin + '/api/command',{method:'POST',headers,body:JSON.stringify({
      v:1, instance_id, operation_id:crypto.randomUUID(),kind:'dossier_order.set',target:{},args:{enabled:true},
      expected:{order_revision:steady_dossier_order.revision,authority:{authority_id,authority_epoch}},
    })})).json();
    assert.equal(turnOn.status, 'committed', JSON.stringify(turnOn));
    await page.addInitScript(value => localStorage.setItem('theseus-look',value),look);
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    sample.served=await verifyPencilBuild(page,build);
    const center = page.locator('#messages [data-center-dossier]:visible');
    const rail=id=>page.locator('button[data-open-dossier="'+id+'"]:visible').first();
    // waitForFunction treats a pending Promise as truthy. Check the
    // resolved IndexedDB result on every attempt, including after a send.
    const saved = async (id, body) => {
      const deadline = Date.now() + 12000;
      do {
        const found = await page.evaluate(({ id, body }) => new Promise((resolve, reject) => {
          const opening = indexedDB.open('aim-next-pending', 2);
          opening.onerror = () => reject(opening.error);
          opening.onsuccess = () => {
            const db = opening.result, rows = db.transaction('editors').objectStore('editors').getAll();
            rows.onerror = () => reject(rows.error);
            rows.onsuccess = () => resolve(rows.result.some(row => row.active === 1 &&
              row.snapshot?.context.sourceRef.kind === 'cover' && row.snapshot.context.sourceRef.id === id &&
              row.snapshot.draft.body === body && (body || !row.snapshot.draft.attachments.length)));
            db.close();
          };
        }), { id, body });
        if (found) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      } while (Date.now() < deadline);
      assert.fail('Cover journal did not reach the expected state for ' + id);
    };
    const cue = 'Your note goes with the option you pick.';
    sample.actions = [];
    for (const {root,ask,kind} of asks) {
      const stack = page.locator('#messages [data-center-dossier][data-dossier="'+root+'"]:visible');
      await center.waitFor();
      if (!await stack.count()) {
        if (!await rail(root).isVisible()) await press(page.locator('.pinned-dock-button:visible,#open-dossiers-count:visible').first());
        await press(rail(root));
        await stack.waitFor();
      }
      const cover = stack.locator('.dossier-cover').first();
      const field = cover.locator('.cover-ask-field');
      const status = cover.locator('.cover-ask .cover-answer-status');
      const group = cover.locator('.cover-wait[data-question-source="'+ask+'"]');
      const go = kind === 'go', reply = kind === 'reply', closing = kind === 'close';
      const button = group.locator(go ? 'button[data-answer=yes]' : reply ? 'button.ask-choice-other' : 'button[data-option^=North]').first();
      await button.waitFor();
      await field.waitFor();
      const words = go ? 'Send it today.' : reply ? 'The late boat works.' : 'Meet at the gate.';
      const geometry = () => button.evaluate(node => {
        const box = node.getBoundingClientRect(), cover = node.closest('.dossier-cover').getBoundingClientRect();
        return [node.textContent, box.left-cover.left, box.top-cover.top, box.width, box.height];
      });
      await field.scrollIntoViewIfNeeded();
      const empty = await geometry();
      await shot(kind+'-empty');
      await field.fill(words);
      await saved(root, words);
      if (!before && !edited) {
        await status.filter({hasText:cue}).waitFor();
        const ink = el => getComputedStyle(el).color;
        assert.equal(await status.evaluate(ink), await cover.locator('.cover-ask-composer').evaluate(ink));
      } else assert.equal(await status.textContent(), '');
      const typed = await geometry();
      assert.deepEqual(typed, empty);
      await shot(kind+'-typed');
      if (!go && !closing) {
        await field.focus();
        await press(cover.locator('.cover-ask-plus'));
        // WebKit moves focus outside the panel on mouse-down. Activate
        // its already focused file tile by keyboard on both builds.
        const tile = cover.locator('.cover-ask-panel').getByText('Add file',{exact:true});
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), tile.press('Enter')]);
        const buffer = await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 20;
          canvas.height = 20;
          canvas.getContext('2d').fillRect(0,0,15,15);
          return canvas.toDataURL().split(',')[1];
        });
        await chooser.setFiles({name:'map.png',mimeType:'image/png',buffer:Buffer.from(buffer,'base64')});
        await cover.locator('.cover-ask-chips .image-open[aria-label*="Ready"]').waitFor();
        if (!before && !edited) await status.filter({hasText:cue}).waitFor();
        assert.deepEqual(await geometry(), empty);
        await shot(kind+'-image');
      }
      const step = {kind,ask,root,empty,typed};
      sample.actions.push(step);
      if (reply) {
        await press(button);
        if (before) {
          const composer = page.locator('#reader[open] #writing-body');
          await composer.waitFor();
          assert.ok(!(await composer.inputValue()).includes(words));
          await saved(root,words);
        } else {
          await saved(root,'');
          const composer = page.locator('#reader[open] #writing-body');
          await composer.waitFor();
          step.draft = await composer.inputValue();
          assert.equal(step.draft, edited ? words : '> Which ferry works?\n\n'+words);
          const draft = await control({method:'agent_view',actor,name:'editor_state',
            args:{source_ref:{kind:'message',id:ask},topic_id}});
          assert.equal(draft.draft.body, step.draft);
          if (edited) assert.deepEqual(draft.draft.quotes, []);
          assert.equal(draft.draft.attachments.length, 1);
          assert.deepEqual(draft.draft.addressees, [agent]);
          assert.equal(draft.draft.intent ?? null, null);
          await page.locator('#reader button[data-intent=tell][aria-pressed=true]').waitFor({state:'attached'});
        }
        await shot(kind+'-composer');
        if (!before) {
          await press(page.locator('#reader-close'));
          const second = 'Keep this separate.';
          await field.fill(second);
          await saved(root,second);
          await press(button);
          const composer = page.locator('#reader[open] #writing-body');
          await composer.waitFor();
          assert.equal(await composer.inputValue(),step.draft);
          await saved(root,second);
          await press(page.locator('#reader-close'));
          await status.filter({hasText:'There is a reply already'}).waitFor();
          assert.equal(await field.inputValue(),second);
          await shot('reply-occupied');
        }
        continue;
      }
      const verb = go ? 'message.answer' : 'message.choose';
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON().kind === verb),
        press(button),
      ]);
      const receipt = await response.json();
      assert.equal(receipt.status,'committed',JSON.stringify(receipt));
      const args = response.request().postDataJSON().args;
      step.args = args;
      assert.equal(args.note,before ? undefined : words);
      if (go) assert.equal(receipt.result.answer,'yes');
      else assert.equal(receipt.result.choice.option,closing ? 'North · Mark done' : 'North');
      if (closing) assert.equal(receipt.result.archived.root_id,root);
      const id = go ? receipt.result.reply_id : receipt.result.choice.reply_id;
      const source = await control({method:'agent_view',actor,name:'source',args:{source_ref:{kind:'message',id}}});
      assert.equal(source.body,(go ? '✅ Go ahead' : closing ? 'North · Mark done' : 'North')+(before ? '' : '\n\n'+words));
      assert.equal(source.reply_to,ask);
      assert.deepEqual(source.attachments.map(a=>a.name),before || go || closing ? [] : ['map.png']);
      await saved(root,before ? words : '');
      await shot(kind+'-after');
    }
    assert.deepEqual(sample.errors,[]);
  } catch(error) {
    await shot('failure').catch(()=>{});
    console.error((await page.locator('body').innerText()).slice(-1400),sample.errors,errors().slice(-900));
    throw error;
  } finally {
    await page.close(); fixture.stdin.end(); assert.equal((await exit).code,0,errors());
  }
}
try {for (const width of onlyWidth ? [Number(onlyWidth)] : [1440,390]) await scene(width);}
finally {await browser.close(); await writeFile(join(out,'report.json'),JSON.stringify(result,null,2));}
