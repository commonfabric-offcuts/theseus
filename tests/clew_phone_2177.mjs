// Unscored local Chromium rehearsal. No relay, external host or phone.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile, stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';

const path = resolve(process.env.AIM_PLAYWRIGHT_CORE);
const {chromium} = await import((await stat(path)).isDirectory() ? path + '/index.mjs' : path);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tools/clew_phone.py', '--scratch', process.argv[2]],
  {stdio:['pipe','pipe','inherit']});
const exited = once(fixture, 'exit');
const lines = createInterface({input:fixture.stdout})[Symbol.asyncIterator]();
let browser, info;
try {
  const {value} = await lines.next();
  info = JSON.parse(value);
  assert(!value.includes('#') && !value.includes('http'));
  assert.equal((await stat(info.file)).mode & 0o777, 0o600);
  const url = new URL((await readFile(info.file,'utf8')).trim());
  const {origin,port} = url;
  assert(origin.startsWith('http://127.0.0.1:') && port !== '61616');
  const start = headers => fetch(origin + '/trial/start', {method:'POST', redirect:'error',
    headers:{Origin:origin, 'Content-Type':'application/json', ...headers},
    body:JSON.stringify({code:url.hash.slice(1)})});
  const live = {Cookie:'__Host-theseus-session=synthetic'};
  for (const response of [
    await fetch(origin + '/'), await fetch(origin + '/trial/', {headers:live}),
    await start(live), await start({Origin:'https://invalid.example'}),
  ]) {
    assert.equal(response.status,403);
    assert(!response.headers.has('set-cookie'));
  }
  browser = await chromium.launch({executablePath:process.env.AIM_CHROME_FOR_TESTING});
  const context = await browser.newContext({viewport:{width:390,height:844}, hasTouch:true, isMobile:true});
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  try { await page.goto(url.href); } catch { throw Error('Private rehearsal did not open'); }
  await page.locator('#open:enabled').waitFor();
  assert(await page.evaluate(() => !location.hash));
  const cookies = await context.cookies();
  assert.equal(cookies.length,1);
  const [cookie] = cookies;
  assert(cookie.name === info.cookie && cookie.name.startsWith('__Host-clew-speed-'));
  assert(cookie.httpOnly && cookie.secure && cookie.sameSite === 'Strict' && cookie.path === '/');
  assert(cookie.expires > Date.now()/1000 && cookie.expires <= info.expires + 1);
  assert.equal((await start({})).status,403);
  assert.equal((await fetch(origin + '/')).status,403);
  for (let round = 1; round <= 2; round++) {
    const popup = page.waitForEvent('popup');
    await page.locator('#open').tap();
    const child = await popup;
    await child.locator('#inline-writing-body').waitFor();
    await page.waitForFunction(() => document.querySelector('#status').dataset.phase === 'armed');
    await child.locator('#inline-writing-body').tap();
    await child.keyboard.type('abcdefghijklmnopqrstuvwxyzabcd', {delay:80});
    await page.waitForFunction(n => document.querySelectorAll('li').length === n, round);
    await child.close();
    const result = await page.locator('li').last().innerText();
    assert.match(result, /^Current page [12] — median [\d.]+ ms, 30 inputs$/);
    console.log(result);
  }
  assert(await page.locator('#open').isDisabled());
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exited)[0],0);
  if (info) await assert.rejects(stat(info.file), {code:'ENOENT'});
}
