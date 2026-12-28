import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const [chrome, playwright, requestedWidth, url] = process.argv.slice(2);
const width = Number(requestedWidth);
if (![390, 1280].includes(width)) throw Error('Unexpected viewport');
if (!/^http:\/\/127\.0\.0\.1:\d+\/\?topic=t-[bc]{32}$/.test(url)) throw Error('Expected loopback board');
const {chromium} = await import(pathToFileURL(join(playwright, 'index.mjs')).href);
const browser = await chromium.launch({executablePath: chrome, headless: true});
try {
  const page = await browser.newPage({viewport: {width, height: 950}, hasTouch: width === 390});
  page.setDefaultTimeout(5000);
  let done, fail;
  const result = new Promise((resolve, reject) => { done = resolve; fail = reject; });
  page.on('pageerror', fail);
  await page.exposeBinding('dossierSpeed', async ({frame}, value) => {
    try {
      if (frame !== page.mainFrame() || new URL(frame.url()).origin !== new URL(url).origin)
        throw Error('Unexpected document');
      if (value.error) throw Error(value.error);
      if (value.result) return done(JSON.parse(value.result));
      if (value.typing) {
        const id = value.typing;
        if (!/^m-[a-f0-9]{32}$/.test(id)) throw Error('Unexpected synthetic dossier');
        const stack = page.locator('#messages .reply-stack[data-stack="' + id + '"]');
        const tools = stack.locator(':scope > .stack-tools');
        // Title Reply can address the newest reply. The dossier menu targets the root.
        const more = tools.locator('[data-tool="menu"]');
        const press = target => width === 390 ? target.tap() : target.click();
        if (width === 390) {
          await stack.locator('.stack-head .stack-who').first().tap();
        } else await stack.hover();
        await press(more);
        const menu = page.getByRole('menu', {name: 'This dossier', exact: true});
        await press(menu.getByRole('menuitem', {name: 'Reply', exact: true}));
        const input = page.locator('#reply-' + id + '-writing-body');
        await press(input);
        await page.keyboard.type('typing');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('Shift+ArrowLeft');
        await page.keyboard.press('Shift+ArrowLeft');
        return;
      }
      await page.mouse.click(value.x, value.y);
    } catch (error) { fail(error); }
  });
  await page.addInitScript({content: readFileSync(0, 'utf8')});
  const [report] = await Promise.all([result, page.goto(url)]);
  process.stdout.write(JSON.stringify({chrome: browser.version(), report}));
} finally {
  await browser.close();
}
