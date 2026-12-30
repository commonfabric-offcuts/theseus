// Isolated browser lane. Native keys and the actual served bundle, Core and editor.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, mode = 'head'] = process.argv.slice(2);
assert.ok(out && ['head','control'].includes(mode));
await mkdir(out, {recursive:true});
const {chromium} = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B','tests/fixtures/ui_http.py','--freshness','--live',
  '--teardown-observations', out + '/teardown.jsonl']);
const {control, exit, errors} = fixtureControl(fixture);
const report = {mode, cases:[], errors:[]};
let browser, page;
try {
  const {origin, actor, agent, instance_id, token} = await control({method:'ready'});
  const other = new Api(token, (path, init) => fetch(new URL(path, origin),
    {...init, headers:{...init.headers, Origin:origin}}));
  const {authority:{authority_id, authority_epoch}} = await other.bootstrap();
  const topic = 'jump-sheet-topic', title = 'Saturday market';
  await control({method:'navigation_topics', topics:[{id:topic, title:'Project notes'}]});
  const post = async (key, body, parent, own = false) => {
    const response = await control({method:'agent_message', source:'topic', operation_id:'jump-' + key,
      sender:own ? 'person' : agent, join:!own, topic_id:topic, addressees:[own ? agent : actor],
      intent:'tell', body, ...(parent ? {reply_to:parent, reply_without_quote:'Independent fixture reply.'}
        : {divergence_reason:'Start a new market note.'})});
    assert.equal(response.status, 'committed', JSON.stringify(response));
    return response.result.message_id;
  };
  const root = await post('root','We can meet at the market.');
  const mine = await post('mine','Meet by the south entrance.',root,true);
  const latest = await post('last','The flower stall opens at nine.\nBring a canvas bag.',root);
  for (const [key, kind, message_id, args] of [
    ['name','stack.name',root,{name:title}], ['star-root','message.star',root,{starred:true}],
    ['star-reply','message.star',mine,{starred:true}],
  ]) {
    const response = await control({method:'stack_act',sender:actor,kind,message_id,operation_id:'jump-' + key,args});
    assert.equal(response.status,'committed',JSON.stringify(response));
  }
  report.ids = {root,mine,latest};
  const build = pencilBuild(mode === 'head' ? ['desktop-jump.mjs','desktop-jump.css'] : []);
  browser = await chromium.launch({executablePath:process.env.AIM_CHROME});
  report.version = browser.version();
  for (const [look, width, scheme] of [['paper',1280,'light'],['black',1080,'dark'],['bookends',820,'dark'],['paper',390,'light']]) {
    const phone = width < 760;
    const result = {look,width,scheme,checks:[],reads:[]};
    report.cases.push(result);
    const context = await browser.newContext({viewport:{width,height:850},colorScheme:scheme,isMobile:phone,hasTouch:phone});
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', e => report.errors.push(e.stack));
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/view') return;
      const {name,args} = request.postDataJSON();
      if (name === 'jump_today' || (name === 'stars' && args.jump)) result.reads.push(name);
    });
    const shot = key => page.screenshot({path:out + '/' + look + '-' + width + '-' + key + '.png'});
    const focus = locator => locator.evaluate(node => node === document.activeElement);
    const visit = async query => {
      await page.goto(origin + '/?topic=' + query);
      await page.locator('body[data-ready=true]').waitFor();
    };
    await visit('t1');
    report.served ??= await verifyPencilBuild(page,build);
    const cmd = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform)) ? 'Meta+' : 'Control+';
    const press = key => page.keyboard.press(key);
    const sheet = page.locator('.desktop-jump[open]'), input = sheet.locator('.jump-search');
    const rows = sheet.locator('[role=option]');
    const selected = sheet.locator('[aria-selected=true]');
    async function show(shift = false) {
      await press(cmd + (shift ? 'Shift+' : '') + 'k');
      await input.waitFor();
      await sheet.locator('.jump-status:empty').waitFor({state:'attached'});
      // The opening animation moves the dialog. Check its resting position.
      await sheet.evaluate(async el => {
        await Promise.all(el.getAnimations().map(animation => animation.finished));
      });
      assert.ok(await focus(input));
    }
    async function measure(phase) {
      const position = await input.evaluate(field => {
        const {top, height} = field.closest('dialog').getBoundingClientRect();
        return {top, height, fieldTop:field.getBoundingClientRect().top};
      });
      result.positions ??= [];
      result.positions.push({phase,...position});
      const initial = result.positions[0];
      const viewport = page.viewportSize().height;
      assert.ok(Math.abs(position.top - viewport * .15) <= 1 && position.height <= viewport * .7 + 1, phase);
      assert.equal(position.top, initial.top, 'sheet moved at ' + phase);
      assert.equal(position.fieldTop, initial.fieldTop, 'search field moved at ' + phase);
    }
    if (phone || mode === 'control') {
      for (const key of ['k','Shift+k']) await press(cmd + key);
      assert.equal(await sheet.count(),0);
      assert.deepEqual(result.reads,[]);
      result.checks.push('no jump sheet or requests');
      if (phone) { await shot('phone'); await context.close(); continue; }
    } else {
      for (const round of [1,2]) {
        const opener = page.locator('#settings-open');
        await opener.focus();
        assert.ok(await focus(opener));
        await show();
        const rect = await sheet.boundingBox();
        const hints = await sheet.locator('.jump-hints').boundingBox();
        result.geometry ??= [];
        result.geometry.push({round,rect,hints});
        assert.ok(rect.height <= 595 && Math.abs(rect.width - 560) <= 1);
        assert.ok(Math.abs(rect.x + rect.width/2 - width/2) <= 1);
        await measure('today-' + round);
        assert.ok(Math.abs(rect.y + rect.height - hints.y - hints.height) <= 2, 'no empty panel below the hints');
        assert.deepEqual(await sheet.locator('.jump-section').allTextContents(),['Today','Starred']);
        const name = await rows.first().locator('.jump-main').textContent();
        assert.match(await rows.first().innerText(),/1 sent · 2 received/);
        const starred = sheet.locator('.jump-option:has(.jump-star)');
        assert.match(await starred.nth(0).innerText(),/south entrance/);
        assert.match(await starred.nth(1).innerText(),/Dossier/);
        if (round === 1) await shot('today');
        await input.fill('canvas bag');
        assert.equal(await rows.count(),1);
        await measure('mid-filter-' + round);
        if (round === 1 && width === 1280) await shot('mid-filter');
        await input.fill('Saturday market');
        assert.equal(await starred.count(),2);
        await measure('expanded-' + round);
        await input.fill(name);
        await input.evaluate(el => el.setSelectionRange(1,1));
        await press('ArrowRight');
        assert.equal(await input.evaluate(el => el.selectionStart),2);
        assert.ok(!await sheet.locator('.jump-back').isVisible());
        await input.evaluate(el => el.setSelectionRange(el.value.length,el.value.length));
        await press('ArrowRight');
        assert.ok(await sheet.locator('.jump-back').isVisible());
        await input.evaluate(el => el.setSelectionRange(2,2));
        await press('ArrowLeft');
        assert.equal(await input.evaluate(el => el.selectionStart),1);
        assert.ok(await sheet.locator('.jump-back').isVisible());
        assert.match(await rows.nth(0).innerText(),/flower stall/);
        assert.match(await rows.nth(1).innerText(),/south entrance/);
        assert.match(await rows.nth(2).innerText(),/We can meet at the market/);
        await press('ArrowDown');
        assert.match(await selected.innerText(),/south entrance/);
        await press('ArrowUp');
        await measure('messages-' + round);
        if (round === 1) await shot('messages');
        await input.evaluate(el => el.setSelectionRange(0,0));
        await press('ArrowLeft');
        await press('Enter');
        await press('Escape');
        assert.ok(await sheet.isVisible() && !await sheet.locator('.jump-back').isVisible());
        await press('Escape');
        assert.ok(!await sheet.isVisible() && await focus(opener));
        await show();
        await input.fill(name);
        await press('Enter');
        await press('Enter');
        await page.waitForFunction(id => document.activeElement?.dataset.id === id, latest);
        assert.equal(new URL(page.url()).searchParams.get('topic'),topic);
        await page.locator('#messages .reply-stack[data-stack="' + root + '"] .message-card[data-id="' + latest + '"]').waitFor();
        if (round === 1) await shot('landed');
        await show();
        await input.fill('south entrance');
        await press('ArrowDown');
        await press('Enter');
        await page.waitForFunction(id => document.activeElement?.dataset.id === id, mine);
        result.checks.push('drill, filters, Escape, focus and exact reply and star ' + round);
      }
    }

    // Use the actual card editor: the inline plain-text composer has no Link tool.
    await visit(topic + '&message=' + mine + '&land=only');
    const card = page.locator('#messages .message-card[data-id="' + mine + '"]');
    await card.locator(':scope > .message-preview').click({button:'right'});
    await page.getByRole('menuitem',{name:'Edit',exact:true}).click();
    const editor = card.getByRole('textbox',{name:'Your message'});
    const address = card.getByRole('textbox',{name:'Link address'});
    for (const round of [1,2]) {
      await editor.evaluate(el => { el.focus(); el.setSelectionRange(0,4); });
      await press(cmd + 'k');
      await address.waitFor();
      assert.equal(await sheet.count(),0);
      assert.ok(await focus(address));
      if (mode === 'head') {
        const draft = 'https://example.org/market-' + round;
        await address.fill(draft);
        await show(true);
        // Link decides whether to cancel on the native dialog's queued close.
        const dialog = await sheet.elementHandle();
        await dialog.evaluate(el => el.addEventListener('close', () => { el.dataset.closed = 'yes'; }, {once:true}));
        await press('Escape');
        await page.waitForFunction(el => el.dataset.closed === 'yes', dialog);
        await dialog.dispose();
        assert.ok(await focus(address));
        assert.equal(await address.inputValue(), draft);
      }
      await press('Escape');
      await address.waitFor({state:'hidden'});
      assert.equal(await editor.evaluate(el => el.value),'Meet by the south entrance.');
      if (mode === 'head') {
        await editor.focus();
        await show(true);
        await press('Escape');
        assert.ok(await focus(editor));

        // Simulate an opener that can no longer take focus on dismissal.
        await editor.evaluate(el => el.setSelectionRange(0,4));
        await press(cmd + 'k');
        await address.waitFor();
        const opener = await address.elementHandle();
        await show(true);
        await opener.evaluate(el => { el.disabled = true; });
        await press('Escape');
        await address.waitFor({state:'hidden'});
        await opener.evaluate(el => { el.disabled = false; });
        await opener.dispose();
        const link = card.getByRole('button',{name:'Link',exact:true});
        assert.equal(await link.getAttribute('aria-expanded'),'false');
        assert.equal(await page.evaluate(() => CSS.highlights?.has('edit-link-label') ?? false),false);
        assert.equal(await editor.evaluate(el => el.value),'Meet by the south entrance.');
      }
      result.checks.push('editor Link and focus ' + round);
    }
    if (mode === 'head' && width === 1280) {
      for (const route of ['?topic=' + topic, '?workspace=w1']) {
        for (const round of [1,2]) {
          const key = (route.includes('workspace') ? 'workspace' : 'topic') + '-' + round;
          const phrase = 'Market pickup';
          const east = await post('east-' + key, 'Market pickup by the east gate.', root, true);
          const west = await post('west-' + key, 'Market pickup by the west gate.', root, true);
          const south = await post('south-' + key, 'Market pickup by the south gate.', root, true);
          const unsend = async id => {
            const receipt = await other.command({v:1, instance_id, operation_id:'unsend-' + id,
              kind:'message.unsend', target:{message_id:id}, expected:{authority:{authority_id, authority_epoch}}, args:{}});
            assert.equal(receipt.status,'committed',JSON.stringify(receipt));
            assert.equal(receipt.result.removal.kind,'unsent');
          };
          await page.goto(origin + '/' + route);
          await page.locator('body[data-ready=true]').waitFor();
          await show(true);
          await measure(key + '-open');
          await input.fill(phrase);
          await measure(key + '-filtered');
          await press('Enter');
          assert.equal(await rows.count(),3);
          await press('ArrowDown');
          assert.match(await selected.innerText(),/west gate/);
          // A second client removes the selected row, then the remaining matches.
          await measure(key + '-before-removal');
          if (key === 'topic-1') await shot('before-removal');
          await unsend(west);
          await selected.filter({hasText:'east gate'}).waitFor();
          assert.equal(await rows.count(),2);
          assert.doesNotMatch(await sheet.innerText(),/west gate/);
          assert.equal(await input.inputValue(),phrase);
          assert.ok(await focus(input) && await sheet.locator('.jump-back').isVisible());
          await measure(key + '-after-removal');
          if (key === 'topic-1') await shot('after-removal');
          await unsend(east);
          await selected.filter({hasText:'south gate'}).waitFor();
          assert.equal(await rows.count(),1);
          await measure(key + '-one-left');
          await unsend(south);
          await sheet.locator('.jump-status').filter({hasText:'No matches'}).waitFor();
          assert.equal(await input.inputValue(),phrase);
          assert.ok(await focus(input) && await sheet.locator('.jump-back').isVisible());
          assert.equal(await rows.count(),0);
          await measure(key + '-after-last-match');
          if (key === 'topic-1') await shot('after-last-match');
          await press('Escape');
          assert.ok(await focus(input));
          await press('Escape');
          await show(true);
          await input.fill(phrase);
          assert.equal(await rows.count(),0);
          assert.equal(await sheet.locator('.jump-status').textContent(),'No matches');
          await press('Escape');
          result.checks.push('remote Unsend, preserve search and reopen ' + key);
        }
      }
    }
    await context.close();
  }
  assert.deepEqual(report.errors,[]);
} catch (error) {
  report.failure = error.stack;
  await page?.screenshot({path:out + '/failure.png'}).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  report.browserClosed = !browser?.isConnected();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(out + '/report.json',JSON.stringify(report,null,2) + '\n');
  assert.deepEqual(report.fixture,{code:0,signal:null});
  assert.equal(report.fixtureErrors,'');
}
