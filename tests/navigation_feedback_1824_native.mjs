// Run with AIM_CHROME and AIM_PLAYWRIGHT_CORE, optionally OUTPUT WIDTH LOOK SCHEME [control].
// Only the fixture receives commands. Hold real reads and writes at the HTTP boundary.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, width = '1280', look = 'paper', colorScheme = 'light', mode] = process.argv.slice(2);
const phone = width === '390', baseline = mode === 'control';
if (out) await mkdir(out, {recursive:true});
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath:process.env.AIM_CHROME,
  args:['--disable-background-networking','--use-mock-keychain','--password-store=basic'] });
const session = await browser.newBrowserCDPSession();
const fixture = spawn('/usr/bin/python3', ['-B','tests/fixtures/ui_http.py','--freshness','--live','--opaque-people-637']);
const { control, exit } = fixtureControl(fixture);
const page = await browser.newPage({viewport:{width:Number(width), height:phone ? 844 : 900},
  hasTouch:phone, isMobile:phone, colorScheme, reducedMotion:'reduce'});
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.setDefaultTimeout(7500);
const shot = async label => {
  if (out) await page.screenshot({path:join(out, label + '.png')});
};
const openDrawer = async () => {
  if (phone) {
    await page.locator('#rail-open').tap();
    await page.locator('#rail-close').waitFor();
  }
};
const closeDrawer = async () => {
  if (phone) {
    await page.keyboard.press('Escape');
    await page.locator('#rail-open').waitFor();
  }
};
const gates = [];
function hold() {
  const gate = Promise.withResolvers();
  gates.push(gate);
  return gate;
}
const commit = async fields => {
  const receipt = await control({ operation_id:crypto.randomUUID(), ...fields });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  return receipt.result;
};
try {
  const { origin, actor, agent, instance_id:instance } = await control({method:'ready'});
  const topics = ['Town projects','Garden plans','Lamp posts'].map((title,i) =>
    ({ id:'t-' + String(i+1).repeat(32), title, participants:[agent] }));
  const [home, other, filed] = topics, topic_id = home.id;
  for (const r of await control({method:'navigation_topics', topics})) assert.equal(r.status, 'committed');
  await commit({ method:'folder', kind:'folder.create', args:{name:'Prepared', topic_ids:[filed.id]}, target:{workspace_id:'w1'} });
  const post = async data => (await commit({method:'agent_message', topic_id, sender:agent, read:true, ...data})).message_id;
  const root = await post({whole_topic:true, body:'Morning survey notes',
    post_args:{intent:'tell', addressees:[actor], divergence_reason:'An independent report.'}});
  const reply = await post({reply_to:root, body:'The first inspection is done.', reply_without_quote:'Short reply.'});
  await page.addInitScript(({instance, actor, look}) => {
    localStorage.setItem('theseus-look', look);
    sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance,actor]), JSON.stringify({w1:true}));
  }, {instance, actor, look});
  const row = t => page.locator('#outline a[data-topic-id="' + t.id + '"]').first();
  const ready = t => page.locator('body[data-ready=true] #topic-title').filter({hasText:t.title}).waitFor();
  await page.goto(origin + '/?topic=' + topic_id);
  await ready(home);
  await page.locator('#messages .message-card').first().waitFor();
  await page.waitForLoadState('networkidle');
  await openDrawer();
  await row(other).waitFor();
  const folder = page.locator('.ol-folder .ol-folder-name,.ol-folder button[aria-expanded]').filter({hasText:'Prepared'}).first();
  const opening = hold(), returning = hold(), folderRead = hold(), counts = hold(), actorRead = hold();
  let blockCounts = false, countStart = 0, blockActor = false;
  await page.route('**/api/view', async route => {
    const {name, args} = route.request().postDataJSON();
    if (name === 'workspace_topics' && args.folder_id) await folderRead.promise;
    if (name === 'topic_opening') await (args.topic_id === other.id ? opening : returning).promise;
    if (name === 'workspace_counts' && blockCounts) {
      countStart ||= Date.now();
      await counts.promise;
    }
    if (blockActor && name === 'changes' && args.scope.kind === 'actor') await actorRead.promise;
    await route.continue().catch(() => {});
  });
  await folder.click();
  if (!baseline) await page.locator('#outline .ol-folder-loading:visible').waitFor();
  await shot('folder');
  folderRead.resolve();
  await row(filed).waitFor();
  assert.equal(await page.locator('.ol-folder-loading:visible').count(), 0);
  await page.evaluate(() => {
    window.initials = new Set();
    function sample() {
      const chip = document.querySelector('#instance-label');
      if (chip?.getClientRects().length) window.initials.add(chip.textContent);
      requestAnimationFrame(sample);
    }
    sample();
  });
  for (const [target, gate, label] of [[other, opening, 'opening'], [home, returning, 'return']]) {
    if (target === home) await openDrawer();
    await row(target).click();
    if (!baseline) {
      await page.locator('.topic-preview .preview-title').filter({hasText:target.title}).waitFor();
      assert.equal(await row(target).getAttribute('data-topic-opening'), '');
      const text = await page.locator('.topic-preview').innerText();
      assert.match(text, /Opening…/);
      assert.doesNotMatch(text, /Morning survey notes|Short reply/);
      assert.equal(await page.locator('.topic-preview :is(button, a, textarea, input)').count(), 0);
    }
    await page.waitForTimeout(phone ? 300 : 100);
    await shot(label);
    gate.resolve();
    await ready(target);
    await page.locator('.topic-preview').waitFor({state:'detached'});
  }
  const initials = await page.evaluate(() => [...window.initials]);
  console.log('account', initials);
  if (!baseline && !phone) assert.equal(initials.length, 1);
  const header = page.locator('[data-stack="' + root + '"] .stack-star').first();
  const card = id => page.locator('.message-card[data-id="' + id + '"] .card-star').first();
  const link = page.locator('#outline a.ol-dossier[data-dossier-id="' + root + '"]');
  const pending = page.locator('#outline [data-star-pending="' + root + '"]');
  await header.waitFor();
  await page.waitForLoadState('networkidle');
  await shot('landed');
  let write, reject;
  await page.route('**/api/command', async route => {
    const body = route.request().postDataJSON();
    if (body.kind === 'message.star') {
      await write.promise;
      if (reject) {
        body.expected.star_revision += 999;
        return route.continue({postData:JSON.stringify(body)});
      }
    }
    await route.continue();
  });
  // Make a separate real actor change so the rail already owes its counts
  // when the first header command starts. Both writes run behind this hold.
  blockCounts = true;
  await post({reply_to:root, body:'Another inspection.', reply_without_quote:'New observation.', read:false});
  for (let i = 0; i < 60 && !countStart; i++) await page.waitForTimeout(50);
  assert.ok(countStart, 'a real count read is held');
  for (const [index, button] of [header, card(root), card(reply), card(reply), header].entries()) {
    const starred = index % 2 === 0;
    reject = index === 4;
    write = hold();
    if (!await button.isVisible())
      await page.locator('.message-card[data-id="' + reply + '"] .message-preview').first().click();
    const request = page.waitForRequest(r => r.url().endsWith('/api/command') && r.postDataJSON().kind === 'message.star');
    await button.click();
    const sent = await request;
    assert.equal(sent.postDataJSON().args.starred, starred);
    await openDrawer();
    if (starred && !baseline) {
      await pending.waitFor();
      assert.match(await pending.innerText(), /Morning survey notes/);
      assert.equal(await link.count(), 0);
    }
    if (index === 0) await shot('pending');
    const started = Date.now();
    write.resolve();
    if (baseline && index === 0) {
      await page.waitForTimeout(1400);
      counts.resolve();
    }
    const result = await (await sent.response()).json();
    assert.equal(result.status, reject ? 'rejected' : 'committed');
    if (reject) {
      assert.equal(result.error.code, 'REVISION_CONFLICT');
      if (!baseline) await page.locator('#outline .notice:visible').filter({hasText:'was not saved'}).waitFor();
    }
    await link.waitFor({state:starred && !reject ? 'visible' : 'detached'});
    await pending.waitFor({state:'detached'});
    console.log('settled', index, Date.now() - started, 'ms');
    assert.equal(await link.count(), Number(starred && !reject));
    if (index === 0) await shot('confirmed');
    if (reject) await shot('refused');
    if (index === 2) {
      await page.waitForTimeout(Math.max(0, 1400 - (Date.now() - countStart)));
      counts.resolve();
      await link.click();
      // Poll with a locator. The fixture intentionally forbids evaluating
      // predicate strings in the page when a landing needs another frame.
      await page.locator('#messages [data-id="' + root + '"]:focus-within').first().waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.closest('#messages [data-id]')?.dataset.id), root);
    } else await closeDrawer();
  }
  // Deliver a second tab's star in the same actor window as our draft save.
  const editor = page.locator('#inline-writing-body');
  if (!await editor.isVisible()) await page.locator('#new-message').click();
  await editor.waitFor();
  blockActor = true;
  const saved = page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON().kind === 'draft.save');
  const mixed = page.waitForResponse(async response => {
    if (!response.url().endsWith('/api/view')) return false;
    const {name, args} = response.request().postDataJSON();
    if (name !== 'changes' || args.scope.kind !== 'actor') return false;
    const kinds = (await response.json()).items?.map(item => item.resource_kind) ?? [];
    return kinds.includes('acts') && kinds.includes('dossier_draft');
  });
  await editor.fill('Private draft');
  assert.equal((await (await saved).json()).status, 'committed');
  await commit({method:'stack_act', sender:actor, kind:'message.star', message_id:root, args:{starred:true}});
  actorRead.resolve();
  await mixed;
  await openDrawer();
  await link.waitFor();
  assert.equal(await editor.inputValue(), 'Private draft');
  if (!baseline) {
    // With a second star outstanding, arrow past the provisional row to the
    // existing link. Moving that link during reconciliation causes native blur.
    await closeDrawer();
    const second = await post({whole_topic:true, body:'Bridge survey',
      post_args:{intent:'tell', addressees:[actor], divergence_reason:'A second report.'}});
    await page.reload();
    await ready(home);
    const button = page.locator('[data-stack="' + second + '"] .stack-star').first();
    const preview = page.locator('#outline [data-star-pending="' + second + '"]');
    const confirmed = page.locator('#outline a[data-dossier-id="' + second + '"]');
    for (reject of [true, false]) {
      write = hold();
      const request = page.waitForRequest(r => r.url().endsWith('/api/command') && r.postDataJSON().kind === 'message.star');
      await button.click();
      const sent = await request;
      await openDrawer();
      await preview.waitFor();
      await link.waitFor();
      await row(home).focus();
      await page.keyboard.press('ArrowDown');
      assert.equal(await link.evaluate(a => document.activeElement === a), true, 'arrow to existing star');
      const focus = await link.evaluateHandle(a => {
        const state = {link:a, blurred:false};
        a.addEventListener('blur', () => { state.blurred = true; }, {once:true});
        return state;
      });
      write.resolve();
      assert.equal((await (await sent.response()).json()).status, reject ? 'rejected' : 'committed');
      await preview.waitFor({state:'detached'});
      await confirmed.waitFor({state:reject ? 'detached' : 'visible'});
      assert.equal(await focus.evaluate(s => document.activeElement === s.link), true, 'existing star keeps focus');
      assert.equal(await focus.evaluate(s => s.blurred), false, 'no transient blur');
      await focus.dispose();
      console.log('star focus preserved', reject ? 'refusal' : 'success');
      await closeDrawer();
    }
  }
  assert.deepEqual(errors, []);
  console.log('passed', width, look, colorScheme);
} catch (error) {
  await shot('error').catch(() => {});
  console.error(errors);
  throw error;
} finally {
  for (const gate of gates) gate.resolve();
  await session.send('Browser.close').catch(() => {});
  if (browser.isConnected()) await new Promise(resolve => browser.once('disconnected',resolve));
  fixture.stdin.end();
  await exit;
}
