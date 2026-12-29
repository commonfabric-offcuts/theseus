// Run the same interaction against the checkout in cwd. Simulate keyboard
// geometry only. The DM, field, touches, text entry and live posts are real.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, look = 'black'] = process.argv.slice(2);
await mkdir(out, {recursive:true});
const build = pencilBuild(['direct-messages.mjs','compose-bar.mjs','person-pages.css']);
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const browser = await driver.launch(engine === 'chromium' ? {executablePath:process.env.AIM_CHROME} : {});
const errors = [];
async function check(kind) {
  const tall = kind === 'tall', short = kind === 'short';
  const name = [engine, look, kind].join('-');
  const script = fileURLToPath(new URL('fixtures/person_pages.py',import.meta.url));
  const child = spawn('/usr/bin/python3',['-IB',script,...(short ? [] : ['--bubbles'])]);
  const fixture = fixtureControl(child);
  const page = await browser.newPage({viewport:{width:390,height:844}, isMobile:true, hasTouch:true,
    colorScheme:'dark', reducedMotion:'reduce'});
  page.setDefaultTimeout(8000);
  const report = {name, browser:browser.version(), states:[], faults:[]};
  page.on('pageerror', e => report.faults.push(e.message));
  const field = page.locator('#inline-writing-body');
  const shot = label => page.screenshot({path:join(out,name+'-'+label+'.png')});
  try {
    const data = await fixture.control({method:'ready'});
    await page.addInitScript(value => localStorage.setItem('theseus-look',value),look);
    await page.goto(data.origin+'/?topic='+data.dm);
    await page.locator('body[data-ready=true] #inline-writing-body').waitFor();
    const bubbles = page.locator('#messages > .dm-bubble');
    const count = short ? 2 : 30;
    await bubbles.nth(count-1).waitFor();
    assert.equal(await bubbles.count(),count);
    await page.evaluate(() => document.fonts.ready);
    report.assets = await verifyPencilBuild(page,build);
    await page.waitForTimeout(500);
    assert.ok(await page.evaluate(() => Math.abs(document.scrollingElement.scrollHeight-scrollY-innerHeight)<4));
    await page.evaluate(() => {
      window.moves = [];
      const status = document.querySelector('#inline-save-state');
      window.saves = [];
      new MutationObserver(() => window.saves.push(status.dataset.save))
        .observe(status,{attributes:true,attributeFilter:['data-save']});
      let y = scrollY;
      addEventListener('scroll', () => {
        if (scrollY !== y) window.moves.push(scrollY-y);
        y = scrollY;
      });
    });
    const state = async (label, delay = 100) => {
      await page.waitForTimeout(delay);
      const sample = await page.evaluate(label => {
        const box = el => Math.round(el.getBoundingClientRect().bottom);
        const dock = document.querySelector('#inline-composer'), field = document.querySelector('#inline-writing-body');
        const status = document.querySelector('#inline-save-state');
        const last = [...document.querySelectorAll('#messages > .dm-bubble')].at(-1);
        const send = document.querySelector('#inline-send'), rect = send.getBoundingClientRect();
        return {label,y:scrollY, moves:window.moves.splice(0), height:innerHeight,top:visualViewport.offsetTop,
          bottom:visualViewport.offsetTop+visualViewport.height, doc:document.scrollingElement.scrollHeight,
          last:box(last), composer:Math.round(dock.getBoundingClientRect().top), foot:box(dock), send:box(send),
          hit:send.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)),
          field:Math.round(field.getBoundingClientRect().top), end:box(field), focused:field===document.activeElement,
          margin:document.querySelector('#messages').style.marginBlockStart,
          listTop:Math.round(document.querySelector('#messages').getBoundingClientRect().top),
          length:field.value.length, caret:field.selectionEnd,
          below:field.scrollHeight - field.clientHeight - field.scrollTop,
          saves:window.saves.splice(0), status:status.dataset.save,
          saveText:status.textContent, saveLabel:status.getAttribute('aria-label'),
          saveTime:!!status.parentElement.querySelector('time.save-time'),
          saveRow:!!status.parentElement.getClientRects().length};
      },label);
      report.states.push(sample);
      return sample;
    };
    const viewport = async (height,top = 0) => {
      if (tall || short) await page.setViewportSize({width:390,height});
      else await page.evaluate(({height,top}) => {
        Object.defineProperties(visualViewport, {height:{configurable:true,value:height},offsetTop:{configurable:true,value:top}});
        visualViewport.dispatchEvent(new Event('resize'));
        visualViewport.dispatchEvent(new Event('scroll'));
      },{height,top});
    };
    await field.tap();
    if (tall) await field.fill(Array.from({length:16},(_,i)=>'Line '+(i+1)).join('\n'));
    await state('before',1200);
    for (const height of [780,710,630,560,500]) {
      await viewport(height,tall ? 0 : 49);
      await state('keyboard-'+height,95);
    }
    await state('settled',300);
    await shot('open');
    await page.keyboard.insertText('x');
    await state('first',150);
    await shot('saving');
    await field.press('Shift+Enter');
    // A quiet DM has no saving or saved label. Match the complete draft, not
    // an earlier autosave of the tall setup text or the first keystroke.
    const draft = (await field.inputValue()) + 'Next line';
    const finishTyping = async () => {
      await page.keyboard.insertText('Next line');
      await state('line',200);
      assert.equal(await field.inputValue(),draft);
    };
    const [response] = await Promise.all([
      page.waitForResponse(response => {
        if (new URL(response.url()).pathname !== '/api/command') return false;
        const command = response.request().postDataJSON();
        return command.kind === 'draft.save' && command.args.topic_id === data.dm && command.args.body === draft;
      }),
      finishTyping(),
    ]);
    const command = response.request().postDataJSON(), receipt = await response.json();
    report.save = {kind:receipt.kind, recorded:receipt.recorded, status:receipt.status,
      revision:receipt.result?.draft_revision, length:draft.length};
    assert.equal(receipt.kind,'draft.save');
    assert.equal(receipt.operation_id,command.operation_id);
    assert.equal(receipt.instance_id,command.instance_id);
    assert.equal(receipt.recorded,true);
    assert.equal(receipt.status,'committed');
    assert.equal(receipt.result.draft_id,command.target.draft_id);
    assert.equal(receipt.result.draft_revision,command.expected.draft_revision+1);
    const saved = await state('saved',1500);
    await shot('typing');
    await field.blur();
    await viewport(844);
    await state('closed',300);
    await field.tap();
    await viewport(500,tall ? 0 : 49);
    const reopened = await state('reopen',400);
    assert.equal(await field.inputValue(),draft);
    if (!tall) {
      // Reopen a two-line draft. Delete the whole second line and then
      // add and delete a newline twice without dismissing the keyboard.
      await field.evaluate(el => el.setSelectionRange(el.value.indexOf('\n'), el.value.length));
      await field.press('Backspace');
      assert.equal(await field.inputValue(),'x');
      const deleted = await state('deleted',200);
      await shot('deleted');
      assert.equal(deleted.margin,'');
      assert.deepEqual(deleted.moves,[]);
      for (let n=0; n<2; n++) {
        await field.press('Shift+Enter');
        const grown = await state('grow-'+n);
        await field.press('Backspace');
        const shrunk = await state('shrink-'+n);
        assert.deepEqual([...grown.moves,...shrunk.moves],[]);
        assert.equal(shrunk.margin,'');
        assert.equal(shrunk.last,deleted.last);
      }
      await field.press('Shift+Enter');
      await page.keyboard.insertText('Next line');
      assert.equal(await field.inputValue(),draft);
    }
    const send = async action => {
      const [sent] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
          response.request().postDataJSON().kind === 'message.send'),
        action(),
      ]);
      const receipt = await sent.json();
      report.sent = receipt.status;
      assert.equal(report.sent,'committed');
      await page.locator('.dm-bubble[data-id="'+receipt.result.message_id+'"]').waitFor();
      assert.equal(await field.inputValue(),'');
    };
    if (short) {
      await send(() => field.press('Meta+Enter'));
      const cleared = await state('sent',450);
      assert.equal(cleared.margin,'');
      assert.deepEqual(cleared.moves,[]);
      assert.ok(Math.abs(cleared.composer-cleared.last-16)<=1);
      await shot('sent');
    } else {
      const incoming = async body => {
        const id = await fixture.control({method:'incoming_dm',body});
        await page.locator('.dm-bubble[data-id="'+id+'"]').waitFor();
      };
      await incoming('Just arrived at the end.');
      const follow = await state('follow',350);
      await page.evaluate(() => {
        document.querySelector('.dm-bubble').dispatchEvent(new Event('touchmove',{bubbles:true}));
        scrollBy({top:-240,behavior:'instant'});
      });
      const history = await state('history',200);
      assert.ok(history.y < follow.y-100, 'scroll reached older messages');
      await incoming('Arrived while reading.');
      const reading = await state('reading',300);
      assert.equal(await field.inputValue(),draft);
      assert.equal(reading.y,history.y,'incoming message moved history');
      await send(() => page.locator('#inline-send:enabled').tap());
    }
    assert.deepEqual(report.faults,[]);
    for (const label of ['first','line','saved']) {
      const s = report.states.find(sample => sample.label === label);
      assert.ok(s.saves.every(sign => sign === ''),s.label+' announced a routine save');
      assert.deepEqual([s.status,s.saveText,s.saveLabel,s.saveTime,s.saveRow],
        ['','',null,false,false],s.label+' showed a routine save');
    }
    assert.ok(Math.abs(saved.last-reopened.last)<=1 && Math.abs(saved.composer-reopened.composer)<=1);
    for (const s of report.states) {
      if (['before','closed','history','reading','sent'].includes(s.label)) continue;
      assert.ok(s.moves.every(d => d>=0), 'scroll reversal '+JSON.stringify(s));
      if (['first','line','saved','settled'].includes(s.label)) {
        assert.deepEqual(s.moves,[],s.label+' moved the window');
        assert.equal(s.caret,s.length);
        assert.ok(s.below<=10,'caret below the visible field '+JSON.stringify(s));
      }
      assert.ok(Math.abs(s.composer-s.last-16)<=1,'last message clearance '+JSON.stringify(s));
      assert.ok(s.focused && s.field>=s.top && s.end<=s.bottom && s.send<=s.bottom && s.hit,'writing or Send obscured '+JSON.stringify(s));
    }
    report.passed = true;
  } catch (error) {
    report.error = String(error.stack || error);
    errors.push(name);
    await shot('failure').catch(()=>{});
  } finally {
    await page.close();
    child.stdin.end();
    await fixture.exit;
    await writeFile(join(out,name+'.json'),JSON.stringify(report,null,2));
    console.log(name,report.passed?'PASS':report.error?.slice(0,325),report.states.map(s=>[s.label,s.moves,s.last,s.composer,s.send]));
  }
}
try { for (const kind of ['short','empty','tall']) await check(kind); }
finally { await browser.close(); }
assert.deepEqual(errors,[]);
