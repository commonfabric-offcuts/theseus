// Run this driver from the clean control or candidate checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', filter = '.'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(before ? ['outline-rail.mjs'] : ['outline-rail.mjs', 'person-pages.mjs', 'person-pages.css']);
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const script = fileURLToPath(new URL('fixtures/person_pages.py', import.meta.url));
await mkdir(out, { recursive: true });

async function check(width, look, strip) {
  const label = [engine, width, look, strip ? 'strip' : 'wide'].join('-');
  if (!new RegExp(filter).test(label)) return;
  const phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-IB', script]);
  const fixture = fixtureControl(child);
  const report = { label, browser: browser.version(), errors: [], commands: [], reads: [], before };
  const openPage = async () => {
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 920 }, hasTouch: phone, isMobile: phone });
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => report.errors.push(String(error.stack || error)));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') {
        const { name, args } = request.postDataJSON();
        report.reads.push([name, request.headers()['x-aim-read-class'], args.workspace_id]);
      }
      if (new URL(request.url()).pathname === '/api/command') report.commands.push(request.postDataJSON().kind);
    });
    await page.addInitScript(({ look, strip }) => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-one-outcome', strip ? 'on' : '');
    }, { look, strip });
    return page;
  };
  let page = await openPage();
  const press = el => phone ? el.tap() : el.click();
  const shot = async name => {
    await page.screenshot({ path: join(out, label + '-' + name + '.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' pans');
  };
  const drawer = async () => {
    if (phone && !await page.locator('#rail.open').count()) await press(page.locator('#rail-open'));
  };
  const person = id => page.locator((strip ? '.person-tile' : '.person-row') + '[data-person-id="' + id + '"]');
  const tab = name => page.locator('#person-' + name);
  const openSheet = () => page.locator('#new-message-sheet[open] #inline-writing-body').waitFor();
  try {
    const data = await fixture.control({ method: 'ready' });
    if (process.env.PERSON_FIXTURES && !before) {
      report.synthetic = true;
      const json = await readFile(process.env.PERSON_FIXTURES, 'utf8');
      const fixtures = JSON.parse(json.replaceAll('"id": "reader"', '"id": "owner"').replaceAll('"maya"', '"other-reader"')
        .replaceAll('people-fixture', data.instance).replaceAll('t-launch', 't1').replaceAll('w-project', 'w1')
        .replaceAll('m-outgoing', data.outgoing).replaceAll('m-ask', data.incoming)
        .replaceAll('t-dm', data.dm).replaceAll('m-private', data.tell).replaceAll('m-first', data.activity));
      await page.route(url => url.pathname === '/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (!['person', 'person_shared'].includes(name)) return route.continue();
        const body = { ...fixtures[args.part ?? name], person_id:args.person_id };
        if (args.cursor) { body.items = []; body.next_cursor = null; }
        return route.fulfill({ json: body });
      });
    }
    await page.goto(data.origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    report.assets = await verifyPencilBuild(page, build);
    await drawer();
    await page.locator('#outline .ol-outcome').first().waitFor({ state:'attached' });
    if (before) {
      assert.equal(await page.locator('[data-person-id]').count(), 0);
      assert.ok(!report.reads.some(([name]) => name === 'people'));
      await shot('control');
      return;
    }
    const maya = person('other-reader');
    await maya.waitFor();
    assert.equal(await maya.locator('.person-count').textContent(), '2');
    assert.ok(report.reads.some(([name, lane]) => name === 'people' && lane === 'background'));
    assert.ok(report.reads.findIndex(([n]) => n === 'people') > report.reads.findIndex(([n]) => n === 'workspaces'));
    // Two questions are shared and one is private. The same shared
    // question also appears on a person badge and must count only once.
    const waiting = page.locator('#outline-only-waiting');
    await waiting.locator('.n').filter({hasText:/^3$/}).waitFor();
    assert.ok(report.reads.some(([name,lane,w]) => name === 'for_you' && lane === 'background' && w === 'w-people'));
    // The outcome badge includes unread named Tells until the visible
    // Signage feed records read-through. The Waiting pill only counts waits.
    const outcomeBadge = page.locator('.ol-conversation-waiting').first();
    await outcomeBadge.filter({hasText:/^2$/}).waitFor({state:'attached'});
    assert.equal(await waiting.locator('.n').textContent(), '3');
    await shot('rail');
    await press(waiting);
    assert.equal(await waiting.getAttribute('aria-pressed'),'true');
    assert.equal(await maya.getAttribute('data-dimmed'),'false');
    assert.equal(await person('third').getAttribute('data-dimmed'),'false');
    await press(waiting);
    assert.equal(await waiting.getAttribute('aria-pressed'),'false');
    await press(maya);
    await page.locator('.person-message:enabled').waitFor();
    await page.locator('.person-summary .person-link').waitFor();
    assert.equal(await page.locator('#topic-title').innerText(), 'Maya Chen');
    assert.ok(!report.commands.includes('dm.open'));
    for (const id of ['topic-menu', 'topic-title-rename', 'topic-people', 'topic-team-link'])
      assert.ok(!await page.locator('#' + id).isVisible(), id);
    await page.locator('.person-tell').first().waitFor({ state:'attached' });
    if (phone) assert.equal(await page.locator('.person-bar .topic-header-tab svg:visible').count(), 0);
    await page.evaluate(() => window.scrollTo({top:0, behavior:'instant'}));
    if (!phone) {
      const spacing = await page.locator('.person-message').evaluate(button => {
        const count = document.querySelector('.topic-title-area .open-dossiers-count');
        return (button.getBoundingClientRect().left - count.getBoundingClientRect().right) /
          parseFloat(getComputedStyle(document.documentElement).fontSize);
      });
      assert.ok(Math.abs(spacing - 1) < .1, 'Message button gap in rem: ' + spacing);
    }
    await shot('messages');
    if (phone) {
      await drawer();
      await shot('drawer');
      await press(maya);
    }
    await press(tab('activity'));
    await page.locator('.person-activity').first().waitFor();
    const rows = await page.locator('.person-activity').evaluateAll(entries => entries.map(entry => {
      const excerpt = entry.querySelector('.person-excerpt'), box = excerpt.getBoundingClientRect();
      const time = entry.querySelector('time').getBoundingClientRect();
      return { text:excerpt.textContent, gap:box.left - time.right, overflow:excerpt.scrollWidth - excerpt.clientWidth,
        lines:Math.round(box.height / parseFloat(getComputedStyle(excerpt).lineHeight)) };
    }));
    assert.ok(rows.every(r => r.gap > 0 && r.overflow <= 1 && r.lines > 0), JSON.stringify(rows));
    if (phone && !report.synthetic) assert.equal(rows.find(r => r.text.includes('artwork by Thursday'))?.lines, 2);
    await shot('activity');
    await press(tab('shared'));
    await page.locator('.person-topics .person-shared-row').first().waitFor();
    if (!report.synthetic) {
      assert.equal(await page.locator('.person-wikis, .person-dossiers').count(), 0);
      assert.doesNotMatch(await page.locator('#person-content h3').first().innerText(), /0 wikis/i);
    }
    await shot('shared');
    await press(tab('waiting'));
    await page.locator('.person-waiting.outgoing .wh-wait').first().waitFor();
    await shot('waiting');
    const action = async (label, kind) => {
      const receipt = page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' && r.request().postDataJSON().kind === kind);
      await press(page.locator('.outgoing .wh-actions').getByText(label, { exact:true }));
      const answer = await (await receipt).json();
      assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
    };
    const answerShared = async (messageId, partner) => {
      const entry = page.locator('.person-waiting [data-ask="' + messageId + '"]');
      const more = entry.locator('.wh-disclosure');
      if (messageId === data.shared) {
        await press(more);
        await entry.locator('.wh-explanation').filter({ hasText:'10 AM' }).waitFor();
      }
      await press(entry.locator('.wh-reply'));
      const field = entry.locator('textarea[id$="-writing-body"]');
      await field.fill('Yes, the garden needs it.');
      if (messageId === data.shared) {
        await field.evaluate(el => el.setSelectionRange(4, 8));
        const original = await field.elementHandle();
        await shot('edit-before');
        await fixture.control({ method:'edit' });
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await entry.locator('.wh-question').filter({ hasText:'11 AM' }).waitFor({ timeout:15000 });
        await shot('edit-after');
        assert.equal(await field.evaluate((el, old) => el === old && document.activeElement === el, original), true);
        assert.deepEqual(await field.evaluate(el => [el.selectionStart, el.selectionEnd]), [4, 8]);
        assert.equal(await field.inputValue(), 'Yes, the garden needs it.');
        assert.equal(await more.getAttribute('aria-expanded'), 'false');
        assert.doesNotMatch(await entry.textContent(), /10 AM/);
        await press(more);
        await entry.locator('.wh-explanation').filter({ hasText:'11 AM' }).waitFor();
        assert.doesNotMatch(await entry.textContent(), /10 AM/);
        await shot('edit-reopened');
      }
      await press(tab('shared'));
      await press(tab('waiting'));
      assert.equal(await field.inputValue(), 'Yes, the garden needs it.');
      const label = await entry.locator('.reply-target:visible').innerText();
      assert.match(label, /Reply in Signage/);
      assert.match(label, partner === 'Maya Chen' ? /Can we use blue/ : /Can I order/);
      await shot('reply-' + partner);
      await press(entry.locator('.who-chip'));
      await press(entry.locator('[data-intent="tell"]:visible'));
      await press(entry.locator('[id$="-who-panel"]').getByRole('button', { name:'Close', exact:true }));
      await press(entry.locator('.compose-send:enabled'));
      const confirmation = page.locator('#reply-target-confirm[open]');
      await confirmation.waitFor();
      assert.ok((await confirmation.innerText()).includes(partner));
      assert.match(await confirmation.innerText(), /Signage/);
      if (messageId === data.shared) {
        assert.match(await confirmation.innerText(), /11 AM/);
        assert.doesNotMatch(await confirmation.innerText(), /10 AM/);
        const count = () => report.commands.filter(kind => kind === 'message.send').length;
        const sentBefore = count();
        await shot('confirm-before');
        await fixture.control({ method:'edit_again' });
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await entry.locator('.wh-question').filter({ hasText:'12 AM' }).waitFor({ timeout:15000 });
        await confirmation.waitFor({ state:'hidden' });
        assert.equal(count(), sentBefore);
        assert.equal(await field.inputValue(), 'Yes, the garden needs it.');
        await shot('confirm-cancelled');
        await press(entry.locator('.compose-send:enabled'));
        await confirmation.waitFor();
        assert.match(await confirmation.innerText(), /12 AM/);
        assert.doesNotMatch(await confirmation.innerText(), /11 AM/);
        await shot('confirm-reopened');
      }
      const sent = page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' && r.request().postDataJSON().kind === 'message.send');
      await press(confirmation.getByText('Send reply', { exact:true }));
      const receipt = await (await sent).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      await entry.waitFor({ state:'detached' });
    };
    if (!report.synthetic) await answerShared(data.shared,'Maya Chen');
    await action('Nudge Maya','message.post');
    await action('Withdraw','message.withdraw');
    await press(tab('messages'));
    await press(page.locator('.person-message'));
    await openSheet();
    assert.match(await page.locator('#new-message-sheet #inline-who-chip').textContent(), /To Maya Chen · private/);
    await page.locator('#new-message-sheet').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    await shot('pencil');
    await press(page.locator('#new-message-close'));
    await drawer();
    await press(person('third'));
    await page.locator('.person-message:enabled').filter({ hasText:'Jordan' }).waitFor();
    assert.equal((await fixture.control({ method:'people' })).third.dm_topic_id, null);
    await shot('empty');
    if (!report.synthetic) {
      await press(tab('waiting'));
      await answerShared(data.jordan,'Jordan Ruiz');
      // Both shared questions are answered. Only Maya's private one remains.
      await waiting.locator('.n').filter({hasText:/^1$/}).waitFor({state:'attached'});
      assert.equal(await waiting.isEnabled(), true);
      assert.equal((await fixture.control({ method:'people' })).third.dm_topic_id, null);
      await press(tab('messages'));
    }
    let pair;
    for (const words of ['Private garden notes', 'The shop opens at ten.']) {
      await press(page.locator('.person-message'));
      await openSheet();
      const sheet = page.locator('#new-message-sheet[open]');
      assert.match(await sheet.locator('#inline-who-chip').textContent(), /To Jordan Ruiz · private/);
      await sheet.locator('#inline-writing-body').fill(words);
      const sent = page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' && r.request().postDataJSON().kind === 'message.send');
      await press(sheet.locator('#inline-send:enabled'));
      const receipt = await (await sent).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      const id = (await fixture.control({ method:'people' })).third.dm_topic_id;
      assert.ok(id);
      if (pair) assert.equal(id, pair);
      pair = id;
      await sheet.waitFor({ state: 'hidden' });
      // The sheet can close while a send is still pending. Confirm the
      // committed card in the private feed before using the pencil again.
      const card = page.locator('#messages .message-card[data-id="' + receipt.result.message_id + '"]');
      await card.waitFor();
      assert.equal((await card.locator('.message-preview').innerText()).trim(), words);
    }
    if (!report.synthetic) {
      // End the send scenario before starting a reader with no active outcomes.
      // Navigating to about:blank can interrupt an outgoing performance report.
      await page.close();
      assert.deepEqual((await fixture.control({method:'reach'})).items, []);
      page = await openPage();
      const waiting = page.locator('#outline-only-waiting');
      const maya = person('other-reader');
      await page.goto(data.origin + '/?topic=' + data.dm);
      await page.locator('.person-message:enabled').waitFor();
      assert.deepEqual(await verifyPencilBuild(page, build), report.assets);
      await drawer();
      await waiting.locator('.n').filter({hasText:/^1$/}).waitFor();
      await page.locator('#outline .ol-outcome').first().waitFor({state:'detached'});
      await maya.waitFor();
      const face = person('third').locator('.person-face');
      const ink = () => face.evaluate(el => getComputedStyle(el).color);
      const normal = await ink();
      await press(waiting);
      assert.equal(await maya.getAttribute('data-dimmed'), 'false');
      assert.equal(await person('third').getAttribute('data-dimmed'), 'true');
      if (strip) assert.notEqual(await ink(), normal);
      await shot('zero-outcome');
      assert.equal(await page.locator('#outline .ol-empty').isVisible(), false);
      await press(waiting);
      assert.equal(await ink(), normal);
    }
    assert.deepEqual(report.errors, []);
  } catch (error) {
    report.failure = String(error.stack ?? error);
    if (!page.isClosed()) {
      await page.screenshot({ path: join(out, label + '-failure.png') });
      await writeFile(join(out, label + '.html'), await page.content());
    }
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    await fixture.exit;
    await writeFile(join(out, label + '.json'), JSON.stringify(report, null, 2));
    console.log(label, report.failure ? 'failed' : 'passed', report.errors.slice(0,2));
  }
}
try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    await check(width, look, true);
    await check(width, look, false);
  }
} finally { await browser.close(); }
