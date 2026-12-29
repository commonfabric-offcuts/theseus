// Run from either checkout. The fixture and driver belong to the candidate,
// but the server serves the modules and Core of the working directory.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

// Example: node tests/direct_messages_1701_native.mjs OUT webkit --contrast
const [out, engine = 'chromium', filter = '.'] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const before = process.argv.includes('--before');
const emoji = process.argv.includes('--emoji');
const contrast = process.argv.includes('--contrast');
const cursor = process.argv.includes('--cursor');
const preview = cursor || contrast || emoji || process.argv.includes('--preview');
const history = process.argv.includes('--history');
const status = process.argv.includes('--status');
const landing = process.argv.includes('--landing');
const script = fileURLToPath(new URL('fixtures/person_pages.py', import.meta.url));
const launcher = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const build = pencilBuild(['aim.css', 'person-pages.css', 'inline-composer.mjs', ...before ? [] : ['direct-messages.mjs']]);
await mkdir(out, {recursive:true});
const browser = await launcher.launch(engine === 'chromium' ? {executablePath:process.env.AIM_CHROME} : {});
const failures = [];

function luminance(color) {
  // Require opaque colors so a transparent bubble cannot pass as black.
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
  assert.ok(rgb, color);
  const [r, g, b] = rgb.slice(1).map(value => {
    const c = Number(value) / 255;
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}

async function check(width, look, attempt) {
  const label = engine + '-' + width + '-' + look + (landing ? '-' + attempt : '');
  if (!new RegExp(filter).test(label)) return;
  const phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-IB', script, '--bubbles', ...preview ? ['--preview'] : [], ...history ? ['--history'] : [], ...status ? ['--status'] : [], ...emoji ? ['--emoji'] : []]);
  const fixture = fixtureControl(child);
  const visit = () => browser.newPage({viewport:{width,height:phone ? 844 : 900}, hasTouch:phone,
    isMobile:phone, colorScheme:look === 'black' ? 'dark' : 'light', reducedMotion:'reduce'});
  const page = await visit();
  const report = {label, before, browser:browser.version(), errors:[], mentions:[], reads:[]};
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => report.errors.push(error.stack || error.message));
  page.on('response', async r => {
    if (r.url().endsWith('/api/media/upload') && !r.ok()) console.log(label,r.status(),(await r.text()).slice(0,200));
  });
  page.on('request', r => {
    if (new URL(r.url()).pathname === '/api/view') {
      const {name,args} = r.postDataJSON();
      if (name === 'topic_messages') report.reads.push([args.direction,args.cursor,args.limit]);
    }
  });
  if (look !== 'bookends') await page.addInitScript(value => localStorage.setItem('theseus-look',value), look);
  const shot = name => page.screenshot({path:join(out,label + '-' + name + '.png')});
  const press = el => phone ? el.tap() : el.click();
  const bubbles = page.locator('#messages > .dm-bubble');
  const find = text => bubbles.filter({hasText:text});
  const field = page.locator('#inline-writing-body');
  const send = async (input, words, click = false) => {
    await input.fill(words);
    const committed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' &&
      r.request().postDataJSON().kind === 'message.send');
    if (click === 'reply') await press(page.locator('.card-reply-composer button[id$="-send"]:enabled'));
    else if (click) await press(page.locator('#inline-send:enabled'));
    else await input.press('Enter');
    const receipt = await (await committed).json();
    assert.equal(receipt.status,'committed',JSON.stringify(receipt.error));
    const id = receipt.result.message_id;
    const notice = await fixture.control({method:'mention',message:id});
    assert.equal(notice?.recipient,'other-reader',JSON.stringify(notice));
    assert.equal(notice.message_id,id);
    report.mentions.push(id);
    await page.locator('.dm-bubble[data-id="' + id + '"]').waitFor();
    return id;
  };
  const hold = async incoming => {
    await incoming.scrollIntoViewIfNeeded();
    // The edit shrinks the page. A scroll during a hold must cancel it.
    await page.evaluate(() => new Promise(resolve => {
      let settled;
      const reset = () => {
        clearTimeout(settled);
        settled = setTimeout(() => {
          document.removeEventListener('scroll',reset,true);
          resolve();
        },200);
      };
      document.addEventListener('scroll',reset,true);
      reset();
    }));
    const box = await incoming.boundingBox();
    const x = box.x+20, y = box.y+12;
    if (engine === 'chromium') {
      const touch = await page.context().newCDPSession(page);
      await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      await page.waitForTimeout(610);
      await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await touch.detach();
    } else {
      // Playwright WebKit has tap but no held touch API.
      await incoming.evaluate(async (bubble, {x,y}) => {
        const pointer = kind => bubble.dispatchEvent(new PointerEvent(kind, {
          bubbles:true, cancelable:true, pointerId:3, pointerType:'touch', isPrimary:true, clientX:x, clientY:y,
        }));
        pointer('pointerdown');
        await new Promise(resolve => setTimeout(resolve,610));
        pointer('pointerup');
        bubble.dispatchEvent(new Event('touchend',{bubbles:true,cancelable:true}));
      }, {x,y});
      report.simulatedHold = true;
    }
    await page.locator('.message-menu-list .menu-heading').waitFor();
  };
  const pasteImage = async () => {
    await field.evaluate(field => {
      const canvas = document.createElement('canvas');
      canvas.width = 360;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#62aebe';
      ctx.fillRect(0,0,360,180);
      const png = canvas.toDataURL().split(',')[1];
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(png),c => c.charCodeAt(0))],'pasted.png',{type:'image/png'}));
      const paste = new Event('paste',{bubbles:true,cancelable:true});
      Object.defineProperty(paste,'clipboardData',{value:data});
      field.dispatchEvent(paste);
    });
    await page.locator('#inline-attachments img').first().waitFor();
  };
  try {
    const data = await fixture.control({method:'ready'});
    // Isolate visits so navigation cannot cancel the prior tab's live reads.
    const openUnread = async expected => {
      const tab = await visit();
      try {
        tab.on('pageerror', error => report.errors.push(error.stack || error.message));
        await tab.goto(data.origin + '/?topic=' + data.dm + '&at=unread');
        await tab.locator('body[data-ready=true][data-person-tab=messages] .dm-bubble').first().waitFor({timeout:6000});
        if (expected) {
          const focus = tab.locator('.dm-bubble:focus').filter({hasText:expected});
          await focus.waitFor({timeout:6000});
          report.firstUnread = await focus.getAttribute('data-id');
        } else {
          await tab.waitForFunction(() => document.activeElement.matches('.dm-bubble') ||
            Math.abs(document.scrollingElement.scrollHeight - scrollY - innerHeight) < 4, null, {timeout:6000});
          report.unread = await tab.evaluate(() => document.activeElement.matches('.dm-bubble') ? document.activeElement.dataset.id : 'latest');
        }
      } finally { await tab.close(); }
    };
    if (history) await openUnread('bulb planting');
    const address = data.origin + '/?topic=' + data.dm;
    await page.goto(status ? address + '&at=latest' : address);
    await page.locator('body[data-ready=true] .person-message:enabled').waitFor();
    report.assets = await verifyPencilBuild(page,build);
    if (before) {
      await page.locator('#messages .reply-stack').first().waitFor();
      assert.equal(await bubbles.count(),0);
      await shot('original');
    } else {
      await field.waitFor();
      await find('receipts tonight').waitFor();
      await page.waitForFunction(n => document.querySelectorAll('#messages > .dm-bubble').length === n, emoji ? 29 : preview ? 10 : 30);
      await page.evaluate(() => document.fonts.ready);
      if (!status) await page.waitForFunction(() => Math.abs(document.scrollingElement.scrollHeight - scrollY - innerHeight) < 4);
      if (cursor) {
        const incoming = find('receipts tonight');
        const words = incoming.locator(':scope > .message-preview');
        const textCursor = () => words.evaluate(el => getComputedStyle(el).cursor);
        report.beforeReply = await textCursor();
        if (phone) {
          await hold(incoming);
          await press(page.locator('.message-menu-list').getByText(/^Reply/).first());
        } else {
          await incoming.hover();
          await incoming.locator('.dm-reply').click();
        }
        await incoming.locator('.card-reply-composer textarea:visible').waitFor();
        assert.equal(await incoming.getAttribute('data-card-reply'), '');
        report.duringReply = await textCursor();
        await shot('reply-cursor');
        assert.deepEqual([report.beforeReply, report.duringReply], ['text', 'text']);
        assert.deepEqual(report.errors, []);
        report.passed = true;
        console.log(label, 'DM text cursor retained during reply');
        return;
      }
      if (contrast) {
        const incoming = bubbles.getByText('receipts tonight');
        await incoming.waitFor();
        report.colors = {};
        for (const colorScheme of ['light', 'dark']) {
          await page.emulateMedia({colorScheme});
          await page.waitForFunction(scheme => matchMedia('(prefers-color-scheme: ' + scheme + ')').matches, colorScheme);
          const paint = await incoming.evaluate(text => {
            const bubble = text.closest('.dm-bubble:not(.own-message)');
            return {look:document.documentElement.dataset.look || 'bookends',
              ink:getComputedStyle(text).color, fill:getComputedStyle(bubble).backgroundColor};
          });
          assert.equal(paint.look, look);
          const [low, high] = [luminance(paint.ink), luminance(paint.fill)].sort((a,b) => a-b);
          report.colors[colorScheme] = {...paint, ratio:(high + .05) / (low + .05)};
          await shot(colorScheme);
        }
        for (const [scheme, paint] of Object.entries(report.colors)) {
          assert.ok(paint.ratio >= 4.5, label + ' ' + scheme + ' ' + JSON.stringify(paint));
        }
        assert.deepEqual(report.errors, []);
        report.passed = true;
        console.log(label, 'contrast PASS');
        return;
      }
      if (emoji) {
        const { checkDirectEmoji } = await import('./direct_emoji_1704.mjs');
        await checkDirectEmoji({page, field, bubbles, fixture, report, phone, look, shot, press, hold, send, pasteImage});
        assert.deepEqual(report.errors,[]);
        report.passed = true;
        console.log(label,'emoji PASS',report.errors);
        return;
      }
      if (status) {
        const mine = find('unlock the front door');
        await mine.and(page.locator(':focus')).waitFor();
        report.focusedLatest = await mine.getAttribute('data-id');
        await page.locator('.dm-unread + .dm-bubble').filter({hasText:'keep the aisle clear'}).waitFor();
        await fixture.control({method:'clear_mark'});
        const divider = page.locator('.dm-unread');
        report.cleared = await divider.waitFor({state:'detached',timeout:8000}).then(() => true, () => false);
        const records = await fixture.control({method:'change_status'});
        const times = await page.evaluate(stamps => stamps.map(ms =>
          new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit'}).format(ms)), records.slice(0,2).map(r => r.removal.at_ms));
        // Reopen the original latest link once. A reload immediately followed
        // by another navigation interrupts WebKit's startup reads.
        const start = report.reads.length;
        for (const phase of ['live','reopen']) {
          if (phase === 'reopen') await page.goto(address + '&at=latest');
          await page.locator('.dm-bubble[data-dm-unavailable]').nth(2).waitFor({state:'attached',timeout:12000});
          await mine.and(page.locator(':not([data-dm-unavailable])')).waitFor({state:'detached',timeout:12000});
          assert.equal(await page.locator('.dm-bubble[data-dm-unavailable] .dm-actions:visible').count(),0);
          await shot(phase);
          report[phase] = { hidden:await mine.count() === 0, divider:await divider.count(), rows:[] };
          for (const words of ['booked the hall','permit covers','chairs fit inside']) {
            report[phase].rows.push(await find(words).evaluate(el => {
              const label = el.nextElementSibling, box = el.getBoundingClientRect();
              const after = label.getBoundingClientRect(), words = getComputedStyle(el.querySelector('.message-preview'));
              const own = el.classList.contains('own-message');
              return {label:label.matches('.dm-status') ? label.textContent : null,
                struck:words.textDecorationLine.includes('line-through'), opacity:words.opacity,
                side:Math.abs(own ? box.right-after.right : box.left-after.left), below:after.top-box.bottom,
                fits:after.width <= box.width + 1, next:label.nextElementSibling?.dataset.group};
            }));
          }
        }
        for (const state of [report.live,report.reopen]) {
          assert.ok(state.hidden, 'own withdrawn question is hidden');
          assert.equal(state.divider,0);
          for (const [n,row] of state.rows.entries()) {
            assert.equal(row.label,n === 2 ? 'Question withdrawn' : 'Retracted · ' + times[n]);
            assert.equal(row.struck,n < 2);
            assert.equal(row.opacity,n < 2 ? '0.6' : '1');
            assert.ok(row.side < 1 && row.below >= 0 && row.fits,JSON.stringify(row));
            assert.ok(['single','first'].includes(row.next), 'a status ends the group');
          }
        }
        assert.ok(report.cleared, 'clearing the last explicit mark removes the unread line');
        await page.locator('body[data-ready=true] .dm-status').first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        // Wait for the person header to settle, as in the delayed opening checks.
        await page.waitForTimeout(1000);
        report.latest = await page.evaluate(() => {
          const last = [...document.querySelectorAll('#messages > .dm-bubble')].at(-1);
          return {notice:document.querySelector('#app-status').textContent, last:last.textContent,
            distance:document.scrollingElement.scrollHeight - scrollY - innerHeight,
            clearance:document.querySelector('#inline-composer').getBoundingClientRect().top - last.getBoundingClientRect().bottom};
        });
        await shot('latest');
        assert.match(report.latest.last,/keep the aisle clear/);
        assert.doesNotMatch(report.latest.notice,/unavailable/i);
        assert.ok(Math.abs(report.latest.distance) < 4 && report.latest.clearance >= 0, JSON.stringify(report.latest));
        assert.ok(report.reads.slice(start).every(([,cursor]) => cursor == null), 'no extra page for the hidden ask');
        assert.deepEqual(report.errors,[]);
        report.passed = true;
        console.log(label,'status PASS');
        return;
      }
      if (landing) {
        // Let the header, unread line and fonts settle. One transient frame
        // at the bottom is not enough if WebKit later restores an old offset.
        const measure = () => page.evaluate(async () => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const last = [...document.querySelectorAll('#messages > .dm-bubble')].at(-1);
          return {distance:document.scrollingElement.scrollHeight - scrollY - innerHeight,
            clearance:document.querySelector('#inline-composer').getBoundingClientRect().top - last.getBoundingClientRect().bottom};
        });
        if (attempt === 1) await page.waitForTimeout(4000);
        report.open = await measure();
        await shot('open');
        assert.ok(Math.abs(report.open.distance) < 4 && report.open.clearance >= 0, JSON.stringify(report.open));
        // Deliver a stale scroll as the header grows, before the resize callback.
        // A different scrollY used to unpin the view, leaving it 119px short.
        await page.evaluate(() => {
          const list = document.querySelector('#messages');
          list.style.paddingTop = (parseFloat(getComputedStyle(list).paddingTop) + 118) + 'px';
          scrollTo({top:document.scrollingElement.scrollHeight - innerHeight - 119,behavior:'instant'});
          dispatchEvent(new Event('scroll'));
        });
        report.restored = await measure();
        assert.ok(Math.abs(report.restored.distance) < 4 && report.restored.clearance >= 0, JSON.stringify(report.restored));
        if (attempt === 5) {
          // Edit before scrolling. The new field owns the reading position.
          const own = find('Are we still on');
          await own.tap();
          await own.tap();
          const editor = own.locator('.message-edit-in-card .message-edit-field');
          await editor.waitFor();
          await editor.evaluate(field => field.scrollIntoView({block:'center',behavior:'instant'}));
          report.editDistance = (await measure()).distance;
          assert.ok(report.editDistance > 32, 'Edit stays in view away from the bottom');
        }
        report.gesture = attempt === 6 ? 'Home' : ['touchmove','wheel','keydown'][(attempt-1)%3];
        if (attempt === 6) {
          await page.keyboard.press('Home');
          // The first Home prepends the older page and preserves its anchor.
          await find('An early message').waitFor();
        } else await page.evaluate(kind => {
          const event = kind === 'wheel' ? new WheelEvent(kind,{deltaY:-240,bubbles:true})
            : kind === 'keydown' ? new KeyboardEvent(kind,{key:'PageUp',bubbles:true}) : new Event(kind,{bubbles:true});
          document.querySelector('.dm-bubble').dispatchEvent(event);
          scrollBy({top:-240,behavior:'instant'});
        }, report.gesture);
        report.reader = await measure();
        assert.ok(report.reader.distance >= 239, 'a reader can leave the bottom');
        if (attempt === 6) {
          await page.keyboard.press('Home');
          await page.waitForFunction(() => document.querySelector('#person-shared').getBoundingClientRect().top >= 0);
          await press(page.locator('#person-shared'));
          await page.locator('.person-topics .person-shared-row').first().waitFor();
          report.shared = true;
        }
        assert.deepEqual(report.errors,[]);
        report.passed = true;
        console.log(label,'landing PASS',report.open.distance,report.restored.distance,report.reader.distance);
        return;
      }
      await shot('open');
      assert.equal(await page.locator('#messages .reply-stack,#messages .dossier-cover,#messages .message-author').count(),0);
      assert.equal(await field.getAttribute('placeholder'),'Message Maya');
      assert.equal(await page.locator('#topic-title').evaluate(title => title.scrollHeight > title.clientHeight + 1),
        false, 'the person name fits after removing the dossier count');
      assert.equal(await page.locator('.person-tells:visible,.open-dossiers-count:visible').count(),0);
      assert.ok(report.reads.some(([direction,cursor]) => direction === 'before' && cursor == null));
      report.layout = await page.evaluate(() => {
        const list = document.querySelector('#messages'), all = [...list.querySelectorAll('.dm-bubble')];
        const pill = document.querySelector('#inline-composer').getBoundingClientRect();
        const button = document.querySelector('#inline-send'), send = button.getBoundingClientRect();
        const own = list.querySelector('.own-message .message-preview');
        const paint = {
          button:getComputedStyle(button).backgroundColor, arrow:getComputedStyle(button,'::before').color,
          text:getComputedStyle(own).color, link:getComputedStyle(list.querySelector('.own-message .message-preview a')).color,
          code:getComputedStyle(list.querySelector('.own-message .message-preview code')).color,
        };
        const rows = all.map(el => {
          const rect = el.getBoundingClientRect(), css = getComputedStyle(el);
          return {seq:+el.dataset.seq, mine:el.classList.contains('own-message'), title:el.title,
            group:el.dataset.group, radius:[css.borderTopLeftRadius,css.borderTopRightRadius,css.borderBottomRightRadius,css.borderBottomLeftRadius].map(parseFloat),
            x:rect.x, right:rect.right, width:rect.width, top:rect.top, bottom:rect.bottom, fill:css.backgroundColor,
            overflow:el.querySelector(".message-preview").scrollWidth - el.querySelector(".message-preview").clientWidth};
        });
        return {rows, paint, pageWidth:document.scrollingElement.scrollWidth, column:list.clientWidth,
          times:[...list.querySelectorAll('.dm-time')].map(el => el.textContent), unread:list.querySelector('.dm-unread')?.nextElementSibling?.textContent,
          pill:pill.toJSON(), send:send.toJSON(), hit:document.elementFromPoint(send.x+send.width/2,send.y-3)?.id};
      });
      const {rows, times, column, pill, send:arrow, unread, pageWidth, hit} = report.layout;
      assert.ok(column <= 760 && pageWidth <= width);
      assert.ok(times.some(t => t.startsWith('Today')) && times.some(t => t.startsWith('Yesterday')));
      if (!history) assert.match(unread ?? '', /bulb planting/);
      assert.deepEqual(report.layout.paint, {
        button:'rgb(61, 122, 98)', arrow:'rgb(255, 255, 255)', text:'rgb(255, 255, 255)', link:'rgb(255, 255, 255)', code:'rgb(255, 255, 255)',
      });
      assert.equal(arrow.width,phone ? 36 : 34);
      if (phone) assert.equal(hit,'inline-send');
      assert.ok(rows.at(-1).bottom <= pill.y && rows.at(-1).bottom > pill.y - 55);
      for (const [n,row] of rows.entries()) {
        assert.ok(!n || row.seq > rows[n-1].seq);
        assert.ok(row.title && row.overflow <= 1 && row.width <= column * (phone ? .8 : .68) + 1, JSON.stringify(row));
        assert.equal(row.fill,row.mine ? 'rgb(61, 122, 98)' : look === 'paper' ? 'rgb(233, 233, 235)' : 'rgb(38, 38, 40)');
      }
      assert.ok(rows.at(-2).right > rows.at(-1).right);
      assert.ok(rows.at(-2).radius[1] < rows.at(-2).radius[2] && rows.at(-3).radius[2] < rows.at(-3).radius[1]);
      assert.ok(Math.abs(rows.at(-2).top - rows.at(-3).bottom - 2) < 1);
      if (preview) {
        if (!phone) {
          const target = find('receipts tonight').locator('.message-preview');
          await target.hover({position:{x:22,y:10}});
          await page.waitForFunction(() => CSS.highlights?.get('lit-passage')?.size);
          const passage = await page.evaluate(() => [...CSS.highlights.get('lit-passage')][0].toString());
          assert.match(passage, /receipts/);
          await shot('passage');
          await page.keyboard.press('Enter');
          await page.locator('#reader[open]').waitFor();
          await page.waitForFunction(() => document.querySelector('#writing-body').value.length > 0);
          assert.equal(await page.locator('#writing-body').inputValue(), '> ' + passage + '\n\n');
          report.quoted = passage;
        }
        assert.deepEqual(report.errors,[]);
        report.passed = true;
        console.log(label,'preview PASS');
        return;
      }
      if (history) {
        const ask = find('Should we plant');
        await ask.waitFor();
        await fixture.control({method:'withdraw'});
        await ask.waitFor({state:'detached',timeout:12000});
        assert.equal(await ask.count(),0, 'own withdrawal also disappears from a long history');
        await press(page.locator('.dm-parent').first());
        await page.locator('.dm-bubble:focus').filter({hasText:'An early message'}).waitFor();
        await shot('parent');
        // Recover in both directions across real gaps. Keep the focused,
        // first and latest rows while the middle exceeds the record budget.
        for (let n = 0; n < 10; n++) {
          const gap = page.locator('.dm-gap').first();
          await gap.evaluate(button => button.click());
          await find('Earlier message ' + (n*29+28)).waitFor();
          assert.ok(await bubbles.count() <= 300);
        }
        report.resident = await bubbles.count();
        assert.ok(report.reads.some(([direction]) => direction === 'after'));
        assert.equal(await find('receipts tonight').count(),1);
        assert.ok(await page.locator('.dm-gap').count() > 0);
        const excerpt = find('Start of excerpt').locator('button.message-preview-cue');
        await excerpt.evaluate(button => button.scrollIntoView({block:'center',behavior:'instant'}));
        await page.waitForFunction(() => !document.querySelector('.dm-gap[aria-busy=true]'));
        await page.waitForTimeout(350);
        await press(excerpt);
        await page.locator('#reader[open]').getByText('End of complete message', {exact:false}).first().waitFor();
        await press(page.locator('#reader-close'));
        await openUnread();
        assert.deepEqual(report.errors,[]);
        report.passed = true;
        console.log(label,'history PASS', report.resident, report.unread);
        return;
      }
      // Hold the server response while measuring the first visible row.
      let release;
      const held = new Promise(resolve => { release = resolve; });
      await page.route('**/api/view', async route => {
        const {name,args} = route.request().postDataJSON();
        if (name === 'topic_messages' && args.direction === 'before' && args.cursor) await held;
        await route.continue();
      });
      const more = page.waitForRequest(r => new URL(r.url()).pathname === '/api/view' &&
        r.postDataJSON().name === 'topic_messages' && r.postDataJSON().args.direction === 'before' && r.postDataJSON().args.cursor);
      await page.evaluate(() => {
        document.body.dispatchEvent(new WheelEvent('wheel', {deltaY:-300,bubbles:true}));
        window.scrollTo({top:0,behavior:'instant'});
      });
      await more;
      const anchor = await bubbles.first().getAttribute('data-id');
      const anchorTop = async () => (await page.locator('.dm-bubble[data-id="' + anchor + '"]').boundingBox()).y;
      const top = await anchorTop();
      release();
      await find('An early message').waitFor();
      await page.unroute('**/api/view');
      report.scrollShift = await anchorTop() - top;
      assert.ok(Math.abs(report.scrollShift) < 2, 'scroll shift ' + report.scrollShift);
      await press(page.locator('.dm-parent').first());
      await page.locator('.dm-bubble:focus').filter({hasText:'An early message'}).waitFor();
      await page.evaluate(() => window.scrollTo({top:document.scrollingElement.scrollHeight,behavior:'instant'}));
      const ownId = await find('Great. Send').getAttribute('data-id');
      const own = page.locator('.dm-bubble[data-id="' + ownId + '"]');
      if (phone) { await own.tap(); await own.tap(); }
      else await own.dblclick();
      await own.locator('.message-edit-in-card').waitFor();
      await own.locator('.message-edit-in-card .message-edit-field').fill('Great. Send a picture tomorrow?');
      await press(own.locator('[data-act=save]'));
      await own.locator('.message-edit-in-card').waitFor({state:'hidden'});
      await own.locator('.message-preview').filter({hasText:'picture tomorrow'}).waitFor();
      const incoming = find('receipts tonight');
      if (phone) {
        await hold(incoming);
        await shot('hold');
        assert.doesNotMatch(await page.locator('.message-menu-list:visible').first().innerText(), /new dossier|file to wiki/i);
        await press(page.locator('.message-menu-list').getByText('React',{exact:true}));
      } else {
        await incoming.hover();
        await shot('hover');
        assert.ok((await incoming.locator('.dm-reply').boundingBox()).x >= (await incoming.boundingBox()).x + (await incoming.boundingBox()).width);
        await incoming.locator('.emoji-add').click();
      }
      await press(page.locator('.emoji-picker-browse button:visible').first());
      await incoming.locator('.emoji-chip, [data-thumb-chip].mine').first().waitFor();
      report.reaction = await incoming.evaluate(card => {
        const rect = card.getBoundingClientRect();
        const chip = card.querySelector('.emoji-chip, [data-thumb-chip].mine').getBoundingClientRect();
        return {offset:chip.top - rect.top, inset:rect.right - chip.right,
          space:document.querySelector('#inline-composer').getBoundingClientRect().top - chip.bottom};
      });
      assert.ok(Math.abs(report.reaction.offset + 16.8) < 1 && Math.abs(report.reaction.inset + 9.6) < 1 && report.reaction.space >= 0,
        JSON.stringify(report.reaction));
      await shot('react');
      if (!phone) {
        await own.hover();
        await own.locator('.dm-reply').click();
        const reply = own.locator('.card-reply-composer textarea[id$="-writing-body"]');
        await reply.waitFor();
        await own.locator('.who-chip').filter({hasText:'To Maya Chen · private'}).waitFor();
        await shot('reply');
        await send(reply, 'Following up on my own message', 'reply');
        await page.locator('.dm-parent').filter({hasText:'picture tomorrow'}).waitFor();
      }
      await field.focus();
      report.focus = await field.evaluate(field => {
        const pill = document.querySelector('#inline-composer'), style = getComputedStyle(pill);
        const proxy = document.createElement('span');
        proxy.style.color='var(--focus)';
        pill.append(proxy);
        const focus = getComputedStyle(proxy).color;
        proxy.remove();
        return {ring:getComputedStyle(field).outlineStyle, border:style.borderColor, focus};
      });
      assert.equal(report.focus.ring,'none');
      assert.equal(report.focus.border,report.focus.focus);
      await shot('focus');
      const baseTop = (await field.boundingBox()).y;
      await field.fill('Draft line\n'.repeat(8));
      assert.ok((await field.boundingBox()).y < baseTop - 50);
      await field.fill('');
      await send(field,'One private message');
      await send(field,'And another message',true);
      await pasteImage();
      await press(page.locator('#inline-plus-button'));
      const pick = page.waitForEvent('filechooser');
      await press(page.locator('#inline-choose-image'));
      await (await pick).setFiles({name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('Private notes')});
      await page.locator('#inline-attachments').getByText('notes.txt',{exact:false}).first().waitFor();
      await page.locator('#inline-attachments .image-open').filter({hasText:'pasted.png · Ready'}).waitFor();
      await page.locator('#inline-attachments .image-open[aria-label*="notes.txt · Ready"]').waitFor();
      await send(field,'Both attachments');
      await find('Both attachments').locator('.card-document').waitFor();
      await find('Both attachments').locator('img').waitFor();
      await shot('sent');
    }
    await page.locator('body[data-ready=true]').waitFor();
    await press(page.locator('#person-shared'));
    await press(page.locator('.person-topics .person-shared-row').filter({hasText:'Signage'}).first());
    await page.locator('#messages .reply-stack').first().waitFor();
    assert.equal(await bubbles.count(),0);
    assert.deepEqual(report.errors,[]);
    report.passed = true;
    console.log(label,'PASS');
  } catch (error) {
    await shot('failure').catch(()=>{});
    report.error = String(error.stack || error);
    failures.push(label);
    console.error(label,report.error,report.errors);
  } finally {
    await page.close();
    child.stdin.end();
    await fixture.exit;
    await writeFile(join(out,label+'.json'),JSON.stringify(report,null,2));
  }
}
try {
  const widths = contrast || cursor ? [1280,390] : landing ? [390] : [1440,390];
  const looks = cursor ? ['bookends'] : contrast ? ['bookends','black','paper'] : ['black','paper'];
  for (const width of widths) for (const look of looks)
    for (let n = 1; n <= (landing ? 6 : 1); n++) await check(width,look,n);
} finally { await browser.close(); }
assert.deepEqual(failures,[]);
