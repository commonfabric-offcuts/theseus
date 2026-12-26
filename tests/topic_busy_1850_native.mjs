// Run from the checkout being tested with AIM_CHROME and AIM_PLAYWRIGHT_CORE.
// Only the local fixture accepts writes. Inject ordinary HTTP view replies.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, width = '1280', mode = 'candidate', look = 'paper'] = process.argv.slice(2);
const phone = width === '390';
await mkdir(out, {recursive:true});
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({executablePath:process.env.AIM_CHROME,
  args:['--disable-background-networking','--use-mock-keychain','--password-store=basic']});
const session = await browser.newBrowserCDPSession();
const fixture = spawn('/usr/bin/python3', ['-B','tests/fixtures/ui_http.py','--freshness','--live','--opaque-people-637']);
const {control, exit} = fixtureControl(fixture);
const errors = [];
let page, scenario;
const shot = label => page.screenshot({path:out + '/' + label + '.png'});
try {
  const { origin, actor, agent, instance_id:instance } = await control({method:'ready'});
  const topics = ['Town projects','Garden plans','Lamp posts'].map((title,i) =>
    ({ id:'t-' + String(i+1).repeat(32), title, participants:[agent] }));
  const [home, other, last] = topics;
  for (const r of await control({method:'navigation_topics', topics})) assert.equal(r.status, 'committed');
  for (const t of topics) {
    const result = await control({method:'agent_message', operation_id:crypto.randomUUID(), topic_id:t.id,
      sender:agent, read:true, body:t.title + ' meeting notes', whole_topic:true,
      post_args:{intent:'tell', addressees:[actor], divergence_reason:'An independent report.'}});
    assert.equal(result.status, 'committed');
  }
  const row = t => page.locator('#outline a[data-topic-id="' + t.id + '"]').first();
  const press = target => phone ? target.tap() : target.click();
  const drawer = async () => {
    if (phone) { await page.locator('#rail-open').tap(); await page.locator('#rail-close').waitFor(); }
  };
  const selected = async t => {
    assert.equal(new URL(page.url()).searchParams.get('topic'),t.id);
    assert.equal(await row(t).getAttribute('aria-current'),'page');
    assert.notEqual(await row(t === home ? other : home).getAttribute('aria-current'),'page');
  };
  const ready = async t => {
    await page.locator('body[data-ready=true] #topic-title').filter({hasText:t.title}).waitFor();
    await page.locator('#messages .message-card').filter({hasText:t.title + ' meeting notes'}).first().waitFor();
    await page.locator('#inline-composer:not([inert]) #inline-writing-body:enabled').waitFor({state:'attached'});
    await page.locator('.topic-preview').waitFor({state:'detached'});
    assert.equal(await page.getByText('Try again in a moment.', {exact:true}).count(),0);
  };
  const cases = mode === 'control' ? ['once'] : ['once','twice','header','dossiers','superseded','replace','forbidden','dossierDenied','denied','session','direct'];
  for (scenario of cases) {
    page = await browser.newPage({viewport:{width:Number(width),height:phone ? 844 : 900}, isMobile:phone, hasTouch:phone,
      colorScheme:look === 'black' ? 'dark' : 'light', reducedMotion:'reduce'});
    page.on('pageerror',err => errors.push(String(err)));
    page.setDefaultTimeout(8500);
    await page.addInitScript(({instance,actor,look}) => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance,actor]), JSON.stringify({w1:true}));
    },{instance,actor,look});
    let before;
    if (scenario !== 'direct') {
      await page.goto(origin + '/?topic=' + home.id);
      await ready(home);
      await drawer();
      await row(other).waitFor();
      before = await page.evaluate(() => history.length);
    }
    const counts = {}, lane = ['dossiers','replace','dossierDenied'].includes(scenario) ? 'topic_dossiers' : 'topic';
    let recover = false;
    await page.route('**/api/view', async route => {
      const {name,args} = route.request().postDataJSON();
      if (args.topic_id === other.id && ['topic_opening','topic','topic_dossiers'].includes(name)) {
        const n = counts[name] = (counts[name] ?? 0) + 1;
        const refuse = (code,message) => route.fulfill({status:200,json:{error:{code,message}}}).catch(() => {});
        if (name === 'topic' && scenario === 'session' && n >= 2)
          return route.fulfill({status:401,json:{error:{code:'PERSON_SESSION_REQUIRED',message:'Session ended.'}}}).catch(() => {});
        if (name === 'topic_opening' && scenario === 'denied' || name === lane && ['forbidden','dossierDenied'].includes(scenario) && n === 2)
          return refuse('FORBIDDEN','This topic is unavailable.');
        if (name === 'topic_opening' || name === lane && !recover && scenario !== 'once' && (scenario !== 'twice' || n === 1))
          return refuse('DATABASE_BUSY','Try again in a moment.');
      }
      return route.continue().catch(() => {});
    });
    if (scenario === 'direct') await page.goto(origin + '/?topic=' + other.id);
    else await press(row(other));
    if (scenario === 'direct') {
      // A cold link has no pressed preview. Its normal notice ignores pointer events.
      const retry = page.getByRole('button',{name:'Try again',exact:true});
      await retry.waitFor();
      assert.equal(counts.topic,4);
      assert.equal(await page.locator('#start-reload:visible,#inline-writing-body:enabled:visible,#new-message:visible').count(),0);
      await shot(scenario);
      const historySize = await page.evaluate(() => history.length);
      recover = true;
      await press(retry);
      await ready(other);
      assert.equal(counts.topic,5);
      assert.equal(await page.evaluate(() => history.length),historySize);
      await shot(scenario + '-ready');
    } else if (mode === 'control') {
      await page.getByText('Try again in a moment.',{exact:false}).first().waitFor();
      assert.equal(new URL(page.url()).searchParams.get('topic'),home.id);
      assert.equal(counts.topic_opening,1);
      await shot('control');
    } else if (scenario === 'session') {
      await page.locator('#start-reload').waitFor();
      await page.locator('.topic-preview').waitFor({state:'detached'});
      assert.equal(counts.topic,2);
      assert.equal(await page.locator('#inline-writing-body:enabled:visible,#new-message:visible').count(),0);
      assert.equal(await page.getByRole('button',{name:'Try again',exact:true}).count(),0);
      await shot(scenario);
    } else if (['denied','forbidden','dossierDenied'].includes(scenario)) {
      await page.getByText('This topic is unavailable.', {exact:false}).first().waitFor();
      await page.locator('.topic-preview').waitFor({state:'detached'});
      assert.equal(counts[lane] ?? 0,scenario === 'denied' ? 0 : 2);
      assert.equal(await page.locator('#start-reload:visible,#topic-switch-status button:visible').count(),0);
      await ready(home);
      await selected(home);
      await shot(scenario);
      if (phone && !await page.locator('#rail.open').count()) await drawer();
      await press(row(last));
      await ready(last);
      await selected(last);
      assert.equal(await page.evaluate(() => history.length),before+1);
    } else if (scenario === 'superseded' || scenario === 'replace') {
      await page.waitForURL(url => url.searchParams.get('topic') === other.id);
      if (scenario === 'replace') await page.getByRole('button',{name:'Try again',exact:true}).waitFor();
      else await page.waitForResponse(r => r.url().endsWith('/api/view') && r.request().postDataJSON().name === 'topic' && counts.topic >= 2);
      await selected(other);
      assert.equal(await page.locator('#inline-writing-body:enabled:visible,#new-message:visible').count(),0);
      await drawer();
      await press(row(last));
      await ready(last);
      await selected(last);
      assert.equal(await page.evaluate(() => history.length),before+1);
      assert.equal(await page.getByRole('button',{name:'Try again',exact:true}).count(),0);
      if (scenario === 'replace') assert.equal(counts.topic_dossiers,4);
      else assert.ok(counts.topic < 4);
      await shot(scenario);
    } else {
      if (['header','dossiers'].includes(scenario)) {
        const retry = page.getByRole('button',{name:'Try again',exact:true});
        await retry.waitFor();
        await selected(other);
        assert.equal(await page.locator('.preview-title').innerText(),other.title);
        assert.equal(await page.locator('#start-reload:visible,#inline-writing-body:enabled:visible,#new-message:visible').count(),0);
        assert.equal(counts[lane],4);
        await shot(scenario);
        recover = true;
        await press(retry);
      }
      await ready(other);
      await selected(other);
      assert.equal(await page.evaluate(() => history.length),before+1);
      assert.equal(counts.topic_opening,1);
      assert.equal(counts.topic,scenario === 'twice' ? 2 : scenario === 'header' ? 5 : 1);
      assert.equal(counts.topic_dossiers,scenario === 'dossiers' ? 5 : 1);
      await shot(scenario + '-ready');
    }
    console.log(scenario,counts);
    await page.close();
  }
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(scenario, errors, page?.url(), await page?.locator('body').innerText().catch(() => ''));
  await shot('error').catch(() => {});
  throw error;
} finally {
  await session.send('Browser.close').catch(() => {});
  if (browser.isConnected()) await new Promise(resolve => browser.once('disconnected',resolve));
  fixture.stdin.end();
  await exit;
}
