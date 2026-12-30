// Isolated browser lane. Native keys and the actual served bundle, Core and editor.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, mode = 'head', engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['head','control'].includes(mode));
await mkdir(out, {recursive:true});
assert.ok(['chromium','webkit'].includes(engine));
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B','tests/fixtures/ui_http.py','--freshness','--live',
  '--teardown-observations', out + '/teardown.jsonl']);
const {control, exit, errors} = fixtureControl(fixture);
const report = {mode,engine, cases:[], errors:[]};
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
  const build = pencilBuild(mode === 'head' ? ['desktop-jump.mjs','desktop-jump.css','message-preview.mjs'] : []);
  browser = await playwright[engine].launch(engine === 'chromium' ? {executablePath:process.env.AIM_CHROME} : {});
  report.version = browser.version();
  if (mode === 'head') {
    const early = await post('early', 'Our map shows the covered walkway from the station to the plaza. '.repeat(5));
    // Real topic-only sends. Advance the browser clock only for the older-day
    // rendering check. Core's cross-midnight membership is tested separately.
    let station;
    for (const [key, body, attachments] of [
      ['topic', 'I left a paper map at the ticket desk.', []],
      ['self', 'The desk is next to the platform lift.', []],
      ['picture', '', [{name:'market-map.png', png:[180,120]}]],
    ]) {
      const result = await control({method:'agent_message', source:'topic', operation_id:'jump-' + key,
        sender:'person', topic_id:topic, body, attachments,
        ...(station ? {reply_to:station, reply_without_quote:'Adding to my own map.'}
          : {divergence_reason:'A note for the whole topic.'})});
      assert.equal(result.status,'committed',JSON.stringify(result));
      if (station) continue;
      station = result.result.message_id;
      const named = await control({method:'stack_act', sender:actor, kind:'stack.name', message_id:result.result.message_id,
        operation_id:'name-' + key, args:{name:'Station directions'}});
      assert.equal(named.status,'committed',JSON.stringify(named));
    }
    for (const [width,height] of [[1280,860],[1440,900]]) {
      const context = await browser.newContext({viewport:{width,height}});
      page = await context.newPage();
      page.setDefaultTimeout(12000);
      page.on('pageerror', e => report.errors.push(e.stack));
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await page.clock.setFixedTime(new Date(Date.now() + 86400000));
      await page.locator('#settings-open').focus();
      await page.keyboard.press(await page.evaluate(() => /Mac/.test(navigator.platform)) ? 'Meta+k' : 'Control+k');
      const sheet = page.locator('.desktop-jump[open]');
      await sheet.locator('.jump-status:empty').waitFor({state:'attached'});
      await sheet.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
      assert.deepEqual(await sheet.locator('.jump-sent .jump-words').allTextContents(),
        ['market-map.png','The desk is next to the platform lift.','I left a paper map at the ticket desk.']);
      assert.equal(await sheet.locator('.jump-sent .jump-peer').count(),0);
      assert.equal(await sheet.locator('.jump-received').count(),1);
      assert.match(await sheet.locator('.jump-sent .jump-meta').first().textContent(),/[A-Za-z]{3} \d+/);
      await page.screenshot({path:out + '/paper-' + width + '-earlier.png'});
      await context.close();
    }
    await post('train', 'I will take the morning train to the square. '.repeat(6), early, true);
    await post('walk', 'I have the walking directions. '.repeat(8), early, true);
  }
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
  for (const [look, width, scheme] of [['paper',1440,'light'],['paper',1280,'light'],['black',1080,'dark'],['bookends',820,'dark'],['paper',390,'light']]) {
    const phone = width < 760;
    const result = {look,width,scheme,checks:[],reads:[]};
    report.cases.push(result);
    const context = await browser.newContext({viewport:{width,height:width === 1440 ? 900 : 860},colorScheme:scheme,isMobile:phone,hasTouch:phone});
    await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    const shot = key => page.screenshot({path:out + '/' + look + '-' + width + '-' + key + '.png'});
    const focus = locator => locator.evaluate(node => node === document.activeElement);
    let sheet, input, rows, selected;
    const navigate = async route => {
      // Each route starts in a fresh tab. Navigating over a live document
      // cancels its pending reads in WebKit and can interrupt the next case.
      if (page && !page.isClosed()) await page.close();
      page = await context.newPage();
      page.setDefaultTimeout(12000);
      page.on('pageerror', e => report.errors.push(e.stack));
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/view') return;
        const {name,args} = request.postDataJSON();
        if (name === 'jump_today' || (name === 'stars' && args.jump)) result.reads.push(name);
      });
      await page.goto(origin + '/' + route);
      await page.locator('body[data-ready=true]').waitFor();
      sheet = page.locator('.desktop-jump[open]');
      input = sheet.locator('.jump-search');
      rows = sheet.locator('[role=option]');
      selected = sheet.locator('[aria-selected=true]');
    };
    const visit = query => navigate('?topic=' + query);
    await visit('t1');
    report.served ??= await verifyPencilBuild(page,build);
    const cmd = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform)) ? 'Meta+' : 'Control+';
    const press = key => page.keyboard.press(key);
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
      assert.ok(Math.abs(position.top - viewport * .07) <= 1 && position.height <= viewport * .86 + 1, phase);
      assert.equal(position.top, initial.top, 'sheet moved at ' + phase);
      assert.equal(position.fieldTop, initial.fieldTop, 'search field moved at ' + phase);
    }
    if (phone) {
      for (const key of ['k','Shift+k']) await press(cmd + key);
      assert.equal(await sheet.count(),0);
      assert.deepEqual(result.reads,[]);
      result.checks.push('no jump sheet or requests');
      await shot('phone');
      await context.close();
      continue;
    } else if (mode === 'control') {
      for (const round of [1,2]) {
        await page.locator('#settings-open').focus();
        await show();
        assert.deepEqual(await sheet.locator('.jump-section').allTextContents(), ['Today','Starred']);
        assert.match(await selected.innerText(), /1 sent · 2 received/);
        assert.equal(await sheet.locator('.jump-bubble').count(),0);
        if (round === 1) await shot('today');
        await press('Enter');
        assert.equal(await rows.count(),3);
        await press('Escape');
        await press('Escape');
        result.checks.push('original agent and star sheet ' + round);
      }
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
        assert.ok(rect.height <= page.viewportSize().height * .86 + 1 && Math.abs(rect.width - 660) <= 1);
        assert.ok(Math.abs(rect.x + rect.width/2 - width/2) <= 1);
        await measure('today-' + round);
        assert.ok(Math.abs(rect.y + rect.height - hints.y - hints.height) <= 2, 'no empty panel below the hints');
        const sections = () => sheet.locator('.jump-section').allTextContents();
        assert.deepEqual(await sections(),['You sent','Sent to you','Agents today','Starred']);
        const name = await rows.nth(6).locator('.jump-main').textContent();
        assert.match(await rows.nth(6).innerText(),/3 sent · 3 received/);
        assert.match(await selected.locator('.jump-words').innerText(),/south entrance/);
        for (const [row, prefix] of [[selected, 'You, to '], [rows.nth(3), 'From ']]) {
          const words = await row.locator('.jump-words').textContent();
          const stamp = await row.locator('.jump-meta').textContent();
          const label = [prefix + name, words, title, stamp].join(', ');
          assert.equal(await row.getAttribute('aria-label'), label);
          assert.equal(await sheet.getByRole('option', {name:label, exact:true}).count(), 1);
        }
        assert.equal(await selected.locator('.jump-dossier').innerText(),title);
        assert.equal(await rows.nth(3).locator('strong.jump-peer').innerText(),name);
        assert.match(await rows.nth(3).locator('.jump-words').innerText(),/Bring a canvas bag/);
        assert.equal(await sheet.locator('.jump-bubble').count(),6);
        const layout = await rows.evaluateAll(nodes => {
          const luminance = css => {
            const [r,g,b] = css.match(/[\d.]+/g).map(x => Number(x)/255)
              .map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
            return .2126*r + .7152*g + .0722*b;
          };
          const list = nodes[0].parentElement, dialog = list.closest('dialog');
          const paper = luminance(getComputedStyle(dialog).backgroundColor);
          const ratio = (node, bg) => (luminance(getComputedStyle(node).color) + .05)/(bg + .05);
          return nodes.slice(0,6).map((row,index) => {
            const words = row.querySelector('.jump-words'), css = getComputedStyle(words);
            const bubble = row.querySelector('.jump-bubble'), style = getComputedStyle(bubble);
            const box = bubble.getBoundingClientRect(), target = row.getBoundingClientRect();
            const byline = row.querySelector('.jump-byline');
            const meta = [...byline.children];
            return {
              regular:css.fontSize === getComputedStyle(document.documentElement).fontSize && css.fontWeight === '400',
              inView:list.scrollTop === 0 && target.bottom <= list.getBoundingClientRect().bottom + 1,
              lines:words.getBoundingClientRect().height / parseFloat(css.lineHeight),
              textFits:meta.filter(n => !n.matches('.jump-dossier')).every(n => n.scrollWidth <= n.clientWidth + 1),
              side:index < 3 ? target.right - box.right : box.left - target.left,
              width:box.width / dialog.clientWidth,
              above:byline.getBoundingClientRect().bottom <= box.top,
              row:getComputedStyle(row).backgroundColor, fill:style.backgroundColor, border:style.borderTopColor,
              ring:style.outlineStyle, thickness:style.outlineWidth, ink:style.outlineColor,
              contrast:[ratio(words,luminance(style.backgroundColor)), ...meta.map(node => ratio(node,paper))],
            };
          });
        });
        result.layout = layout;
        for (const [i,row] of layout.entries()) {
          assert.ok(row.regular && row.lines <= 2.05 && row.contrast.every(n => n >= 4.5),JSON.stringify(row));
          assert.ok(row.width <= .841 && row.side <= 11 && row.above && row.textFits,JSON.stringify(row));
          assert.equal(row.row,'rgba(0, 0, 0, 0)');
          assert.equal(row.fill,i < 3 ? 'rgb(0, 0, 0)' : 'rgb(38, 38, 40)');
          if (i < 3) assert.equal(row.border,'rgb(119, 119, 127)');
          assert.equal(row.ring,i ? 'none' : 'solid');
          if (!i) {
            assert.equal(row.thickness,'2px');
            assert.equal(row.ink,'rgb(255, 255, 255)');
          }
        }
        if (width >= 1280) {
          assert.ok(layout.every(row => row.inView), JSON.stringify(layout));
          assert.ok(layout.some(row => row.lines > 1.8));
        }
        const starred = rows.filter({has:page.locator('.jump-star')});
        assert.match(await starred.nth(0).innerText(),/south entrance/);
        assert.match(await starred.nth(1).innerText(),/Dossier/);
        if (round === 1) await shot('today');
        await input.fill('canvas bag');
        assert.equal(await rows.count(),1);
        assert.deepEqual(await sections(),['Agents today']);
        await input.fill('');
        assert.deepEqual(await sections(),['You sent','Sent to you','Agents today','Starred']);
        assert.match(await selected.locator('.jump-words').innerText(),/south entrance/);
        await input.fill('canvas bag');
        await measure('mid-filter-' + round);
        if (round === 1 && width >= 1280) await shot('mid-filter');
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
        assert.match(await rows.nth(0).locator('.jump-words').innerText(),/flower stall/);
        assert.equal(await rows.nth(0).locator('.jump-dossier').innerText(),title);
        assert.equal(await rows.nth(0).locator('strong.jump-peer').innerText(),name);
        assert.ok(await rows.nth(1).locator('.jump-bubble').isVisible());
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
        const fourth = await rows.nth(3).boundingBox();
        const edge = {x:fourth.x + fourth.width - 5, y:fourth.y + fourth.height / 2};
        await page.mouse.move(edge.x - 6,edge.y);
        await page.mouse.move(edge.x,edge.y);
        await selected.filter({hasText:'flower stall'}).waitFor();
        assert.equal(await selected.locator('.jump-bubble').evaluate(el => getComputedStyle(el).outlineWidth),'2px');
        await press('ArrowUp');
        assert.equal(await rows.nth(2).getAttribute('aria-selected'),'true');
        await press('Escape');
        // Leave the physical pointer over the fourth row's empty right edge.
        await show();
        assert.ok(await rows.nth(3).evaluate((row,p) => row.contains(document.elementFromPoint(p.x,p.y)),edge));
        assert.match(await selected.innerText(),/south entrance/);
        await press('Enter');
        await page.waitForFunction(id => document.activeElement?.dataset.id === id, mine);
        await show();
        await page.mouse.click(edge.x,edge.y);
        await page.waitForFunction(id => document.activeElement?.dataset.id === id, latest);
        result.checks.push('resting pointer, keyboard return and whole-row click ' + round);
        if (engine === 'chromium' && width === 1280) {
          // Dispatch a real touch while retaining a fine primary pointer (hybrid desktop).
          await show();
          const first = await rows.first().boundingBox();
          const touch = await context.newCDPSession(page);
          try {
            await touch.send('Input.dispatchTouchEvent', {type:'touchStart',
              touchPoints:[{x:first.x + 6,y:first.y + first.height/2}]});
            await touch.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
          } finally { await touch.detach(); }
          await page.waitForFunction(id => document.activeElement?.dataset.id === id, mine);
          result.checks.push('tap empty left edge of first sent row ' + round);
        }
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
    // On the candidate the last Starred choice has already focused this card.
    if (mode === 'control') await visit(topic + '&message=' + mine + '&land=only');
    const card = page.locator('#messages .message-card[data-id="' + mine + '"]');
    const preview = card.locator(':scope > .message-preview');
    await preview.scrollIntoViewIfNeeded();
    await preview.click({button:'right'});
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
          const north = await post('north-' + key, 'A map of the north gate.', root, true);
          const east = await post('east-' + key, 'Market pickup by the east gate.', root, true);
          const west = await post('west-' + key, 'Market pickup by the west gate.', root, true);
          const unsend = async id => {
            const receipt = await other.command({v:1, instance_id, operation_id:'unsend-' + id,
              kind:'message.unsend', target:{message_id:id}, expected:{authority:{authority_id, authority_epoch}}, args:{}});
            assert.equal(receipt.status,'committed',JSON.stringify(receipt));
            assert.equal(receipt.result.removal.kind,'unsent');
          };
          await navigate(route);
          await show(true);
          await measure(key + '-open');
          // A post from a second client must not shift an open list.
          assert.match(await selected.innerText(),/west gate/);
          const south = await post('south-' + key, 'Market pickup by the south gate.', root, true);
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          assert.match(await rows.nth(0).innerText(),/west gate/);
          assert.doesNotMatch(await sheet.innerText(),/south gate/);
          assert.match(await rows.nth(2).innerText(),/north gate/);
          await unsend(north);
          await rows.nth(2).filter({hasText:'south entrance'}).waitFor();
          assert.match(await selected.innerText(),/west gate/);
          assert.doesNotMatch(await sheet.innerText(),/south gate|north gate/);
          assert.ok(await focus(input));
          await press('Escape');
          await show(true);
          assert.match(await selected.innerText(),/south gate/);
          result.checks.push(key + ' stable until reopening');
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
