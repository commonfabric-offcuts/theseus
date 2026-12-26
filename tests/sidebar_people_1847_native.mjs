// AIM_CHROME and AIM_PLAYWRIGHT_CORE, then OUTPUT WIDTH [control].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, width = '1280', mode] = process.argv.slice(2);
const phone = width === '390';
await mkdir(out, {recursive:true});
const {chromium} = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({executablePath:process.env.AIM_CHROME,
  args:['--disable-background-networking','--use-mock-keychain','--password-store=basic']});
const fixture = spawn('/usr/bin/python3', ['-IB','tests/fixtures/person_pages.py','--manual-wait']);
const {control, exit} = fixtureControl(fixture);
const report = {width, browser:browser.version(), errors:[], moves:[]};
const page = await browser.newPage({viewport:{width:Number(width),height:phone ? 844 : 900},
  hasTouch:phone, isMobile:phone, reducedMotion:'reduce'});
page.setDefaultTimeout(10000);
page.on('pageerror', error => report.errors.push(error.message));
const press = el => phone ? el.tap() : el.click();
const drawer = async () => {
  if (phone && !await page.locator('#rail.open').count()) await press(page.locator('#rail-open'));
};
const reads = [];
page.on('request', request => {
  if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON());
});
try {
  const {origin,dm} = await control({method:'ready'});
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const moves = [
    ['third','Jordan','person','?person=third'],
    ['other-reader','Maya','dm','?topic=' + dm],
  ];
  for (let pass = 0; pass < 2; pass++) for (const [id,name,kind,query] of moves) {
    await drawer();
    const row = page.locator('.person-row[data-person-id="' + id + '"]');
    await row.waitFor();
    await page.waitForLoadState('networkidle');
    reads.length = 0;
    await press(row);
    await page.locator('.person-message:enabled').filter({hasText:name}).waitFor();
    await page.waitForLoadState('networkidle');
    assert.equal(new URL(page.url()).search,query);
    const lists = reads.filter(r => r.name === 'workspace_topics').map(r => r.args.workspace_id);
    const directory = reads.filter(r => r.name === 'people').length;
    report.moves.push({pass,kind,lists,directory});
    console.log(JSON.stringify(report.moves.at(-1)));
    assert.ok(directory > 0);
    if (mode !== 'control') assert.deepEqual(lists,[]);
    if (!pass) await page.screenshot({path:join(out,kind + '.png')});
  }
  assert.deepEqual(report.errors,[]);
} catch (error) {
  await page.screenshot({path:join(out,'error.png')}).catch(()=>{});
  console.error(page.url(), report.errors, reads.map(r=>r.name));
  throw error;
} finally {
  await browser.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out,'trace.json'),JSON.stringify(report,null,2));
}
