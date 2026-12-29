// AIM_CHROME and AIM_PLAYWRIGHT_CORE, then OUTPUT WIDTH [control].
// Synthetic commands only. Run from either the base or the candidate checkout.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixtureControl} from './fixture_control.mjs';

const [out, width = '1280', mode] = process.argv.slice(2);
const phone = width === '390', baseline = mode === 'control';
await mkdir(out, {recursive:true});
const {chromium} = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({executablePath:process.env.AIM_CHROME,
  args:['--disable-background-networking','--use-mock-keychain','--password-store=basic']});
const fixture = spawn('/usr/bin/python3', ['-B','tests/fixtures/ui_http.py','--freshness','--live']);
const {control, exit} = fixtureControl(fixture);
const report = {width, browser:browser.version(), errors:[], moves:[]};
const commit = async fields => {
  const result = await control({operation_id:crypto.randomUUID(), ...fields});
  assert.equal(result.status, 'committed', JSON.stringify(result.error));
  return result.result;
};
const page = await browser.newPage({viewport:{width:Number(width), height:phone ? 844 : 900},
  hasTouch:phone, isMobile:phone, reducedMotion:'reduce'});
page.on('pageerror', error => report.errors.push(error.message));
page.setDefaultTimeout(12000);
const shot = name => page.screenshot({path:join(out, name + '.png')});
try {
  const {origin,actor,agent,instance_id:instance} = await control({method:'ready'});
  const topics = ['Town projects','Garden plans','Tools'].map((title,i) =>
    ({id:'t-' + String(i+1).repeat(32), title, participants:[agent]}));
  const [home, garden, filed] = topics;
  for (const result of await control({method:'navigation_topics',topics})) assert.equal(result.status, 'committed');
  await commit({method:'folder',kind:'folder.create',args:{name:'Prepared',topic_ids:[filed.id]},target:{workspace_id:'w1'}});
  const open = {w1:true};
  const others = ['Harbor','River','Library','Market','Depot','Park','Station','Marina','Pool'].map((name,i) =>
    ({outcome:'w1847' + i, title:name, topic:{id:'t-' + (40+i).toString().repeat(16), title:name + ' hours'}}));
  for (const other of others) {
    await commit({method:'light_outcome', ...other});
    open[other.outcome] = true;
  }
  const orchard = {outcome:'w1847orchard', title:'Orchard', topic:{id:'t-' + '7'.repeat(32), title:'Pruning plans'}};
  await commit({method:'light_outcome', ...orchard});
  open[orchard.outcome] = false;
  await page.addInitScript(({instance, actor, open}) => {
    performance.setResourceTimingBufferSize(4000);
    sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance,actor]), JSON.stringify(open));
    const state = window.traceSwitch = {reads:[]};
    const send = window.fetch;
    window.fetch = async (url, init) => {
      if (!String(url).includes('/api/')) return send(url,init);
      const data = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      const read = {name:data.name ?? String(url), args:data.args, start:performance.now()};
      state.reads.push(read);
      try {
        const response = await send(url,init);
        read.status = response.status;
        if (state.hold && data.name === 'changes' && data.args.scope.id === state.hold ||
            state.list && data.name === 'workspace_topics' && data.args.workspace_id === state.list) {
          state.list = null;
          state.hold = null;
          await new Promise(resolve => state.release = resolve);
        }
        return response;
      } catch (error) { read.error = error.name; throw error; }
      finally {read.end = performance.now();}
    };
    document.addEventListener('click', event => {
      if (!event.target.closest('#outline a[data-topic-id]')) return;
      state.start = performance.now();
      state.reads = [];
      state.first = state.at120 = null;
      const frame = () => {
        const time = performance.now() - state.start;
        const title = document.querySelector('#topic-title')?.textContent;
        const visible = title?.includes(state.target) && document.querySelector('#messages .message-card')?.getClientRects().length;
        if (visible && state.first == null) state.first = time;
        if (time >= 120) state.at120 = visible ? 'card' : title?.includes(state.target) ? 'title' : 'waiting';
        if (!state.at120 || state.first == null) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, true);
  }, {instance,actor,open});
  const row = t => page.locator('#outline a[data-topic-id="' + t.id + '"]').first();
  const ready = t => page.locator('body[data-ready=true] #topic-title').filter({hasText:t.title}).waitFor();
  const drawer = async () => {
    if (phone && !await page.locator('#rail.open').count()) {
      await page.locator('#rail-open').tap();
      await page.locator('#rail-close').waitFor();
    }
  };
  const until = async (check, arg) => {
    const end = Date.now() + 12000;
    while (!await page.evaluate(check, arg)) {
      assert.ok(Date.now() < end, String(check));
      await page.waitForTimeout(30);
    }
  };
  const settle = () => until(() => {
    const {reads, start, first, at120} = window.traceSwitch;
    if (start && (!at120 || first == null) || !reads.length || !reads.every(r => r.end && performance.now() - r.end > 320)) return false;
    // Capture in the same turn as the quiet check. A later command may
    // start between this check and the driver's next evaluation.
    window.traceSwitch.settled = reads.slice();
    return true;
  });
  const snapshot = () => page.locator('#outline').evaluate(el => [...el.querySelectorAll('a[data-topic-id],button[aria-expanded]')]
    .filter(n => n.getClientRects().length).map(n => [n.dataset.topicId, n.textContent, n.getAttribute('aria-expanded')]));
  const switchTo = async (target, change, opening = false) => {
    await page.evaluate(({title,hold}) => Object.assign(window.traceSwitch,{target:title,hold}), {title:target.title,hold:change?.outcome});
    if (phone) await row(target).tap();
    else await row(target).click();
    if (opening) {
      await until(() => Boolean(window.traceSwitch.release));
      const section = page.locator('.ol-outcome[data-workspace-id="' + orchard.outcome + '"]');
      await drawer();
      const geometry = node => node.evaluate(el => {
        const row = el.closest('.rail-topic-line,a.nav-item').getBoundingClientRect();
        const group = el.closest('.ol-outcome').getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(el);
        return { height:row.height, inset:text.getBoundingClientRect().x - group.x, top:row.y - group.y };
      });
      if (!baseline) {
        const pending = section.locator('[role=status] .rail-topic-pending');
        await pending.waitFor();
        assert.equal(await section.locator('.notice:visible').count(),0);
        report.loading = await geometry(pending);
      }
      await section.scrollIntoViewIfNeeded();
      await shot('loading');
      await page.evaluate(() => window.traceSwitch.release());
      await row(orchard.topic).waitFor();
      assert.equal(await section.getByText('Loading…',{exact:true}).isVisible(),false);
      if (!baseline) {
        report.loaded = await geometry(row(orchard.topic).locator('.topic-rail-title'));
        console.log('Loading and loaded geometry', report.loading, report.loaded);
        assert.deepEqual(report.loading,report.loaded);
      }
    }
    if (change) {
      await until(() => Boolean(window.traceSwitch.release));
      const neighbor = row(others[1].topic);
      if (!phone) await neighbor.hover();
      const position = await neighbor.boundingBox();
      await commit({method:'agent_state',topic_id:change.topic.id,sender:agent,args:{title:'Extended hours'}});
      await page.evaluate(() => window.traceSwitch.release());
      await until(id => document.querySelector('#outline a[data-topic-id="' + id + '"]')?.textContent.includes('Extended hours'), change.topic.id);
      if (!phone) assert.deepEqual(await neighbor.boundingBox(),position);
      assert.equal(await page.locator('#outline a[data-topic-id="' + change.topic.id + '"]').count(),1);
    }
    await ready(target);
    await settle();
    const move = await page.evaluate(() => {
      const {settled:reads,start,first,at120} = window.traceSwitch;
      const ms = Math.round(Math.max(first,...reads.map(r => r.end - start)));
      const bytes = performance.getEntriesByType('resource').filter(e => e.startTime >= start && e.name.includes('/api/'))
        .reduce((sum,e) => sum + e.transferSize,0);
      return {total:reads.length, lists:reads.filter(r => r.name === 'workspace_topics').map(r => r.args.workspace_id),
        changes:reads.filter(r => r.name === 'changes').length, errors:reads.filter(r => r.error || r.status >= 400).length,
        first:Math.round(first),at120,ms,bytes,reads};
    });
    report.moves.push(move);
    const {reads,...summary} = move;
    console.log(target.title, JSON.stringify(summary));
    await drawer();
    await settle();
    return move;
  };
  await page.goto(origin + '/?topic=' + home.id);
  await ready(home);
  await drawer();
  await row(garden).waitFor();
  await settle();
  const folder = page.locator('#outline .ol-folder button[aria-expanded]').filter({hasText:'Prepared'}).first();
  await folder.click();
  await row(filed).waitFor();
  await row(garden).scrollIntoViewIfNeeded();
  await settle();
  await page.mouse.move(2,2);
  const before = await snapshot();
  await shot('before');
  const first = await switchTo(garden);
  await page.mouse.move(2,2);
  const after = await snapshot();
  await shot('after');
  const second = await switchTo(home);
  const changed = await switchTo(garden, others[0]);
  await shot('changed');
  if (!phone || !baseline) {
    await page.evaluate(({actor,instance,open,id}) => {
      sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance,actor]),JSON.stringify({...open,[id]:true}));
      Object.assign(window.traceSwitch,{release:null,list:id});
    },{actor,instance,open,id:orchard.outcome});
    const opened = await switchTo(home,null,true);
    if (!baseline) assert.deepEqual(opened.lists,[orchard.outcome]);
    await shot('loaded');
  }
  if (!phone) {
    // Exercise actual read-through separately from the quiet measurements.
    // A delivery keyed only by its ID can invalidate more than one list.
    const unread = topic => row(topic).locator('.rail-pip[data-lands="unread"]');
    for (const dest of [garden, filed]) {
      await commit({method:'agent_message',sender:agent,topic_id:dest.id,source:'topic',
        divergence_reason:'A separate road survey.',body:'Road survey available.'});
      await unread(dest).waitFor();
    }
    await settle();
    await row(garden).scrollIntoViewIfNeeded();
    await shot('unread-before');
    await switchTo(garden);
    await unread(garden).waitFor({state:'hidden'});
    assert.equal(await unread(filed).count(),1);
    await shot('unread-after');
    await switchTo(filed);
    await unread(filed).waitFor({state:'hidden'});
    await shot('unread-folder');
  }
  if (!baseline) {
    assert.deepEqual(after,before);
    assert.deepEqual([first.lists,second.lists],[[],[]]);
    assert.deepEqual(changed.lists,[others[0].outcome]);
  }
  assert.deepEqual(report.errors,[]);
} catch (error) {
  await shot('error').catch(() => {});
  console.error(report.errors, await page.evaluate(() => window.traceSwitch?.reads.slice(-3)).catch(() => {}));
  throw error;
} finally {
  await browser.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out,'trace.json'),JSON.stringify(report,null,2));
}
