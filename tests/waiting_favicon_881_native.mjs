import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const icon = 'link[rel="icon"][type="image/svg+xml"]';
const cases = [
  { name: 'desktop-light', engine: chromium, width: 1280, scheme: 'light' },
  { name: 'desktop-dark', engine: chromium, width: 1280, scheme: 'dark' },
  { name: 'phone-light', engine: webkit, width: 390, scheme: 'light' },
  { name: 'phone-dark', engine: webkit, width: 390, scheme: 'dark' },
];

for (const { name, engine, width, scheme } of cases.filter(item => item.name.includes(filter))) {
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--host-attention']);
  const fixture = fixtureControl(child);
  let browser;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const phone = width === 390;
    browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
    const context = await browser.newContext({ viewport: { width, height: 844 },
      hasTouch: phone, isMobile: phone, colorScheme: scheme, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    let leaving = false;
    page.on('pageerror', error => {
      if (phone && leaving && /\/api\/(?:view|command) due to access control checks\.$/.test(error.message)) return;
      errors.push(error.message);
    });
    page.setDefaultTimeout(12000);
    await page.addInitScript(selector => {
      window.iconWrites = [];
      const observer = new MutationObserver(records => {
        for (const record of records) window.iconWrites.push(record.oldValue);
      });
      document.addEventListener('DOMContentLoaded', () => observer.observe(document.querySelector(selector),
        { attributeFilter: ['href'], attributeOldValue: true }));
    }, icon);
    const open = async (topic, workspace = 'w1') => {
      const waitList = phone ? page.waitForResponse(response => response.url().endsWith('/api/view')
        && response.request().postDataJSON()?.name === 'for_you'
        && response.request().postDataJSON()?.args?.workspace_id === workspace) : null;
      leaving = true;
      try {
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        if (waitList) await (await waitList).finished();
      } finally { leaving = false; }
    };
    const waitCount = value => page.waitForFunction(value =>
      document.querySelector('#outline-only-waiting .n')?.textContent === String(value), value);
    const href = () => page.locator(icon).getAttribute('href');
    const writes = () => page.evaluate(() => window.iconWrites.length);
    const checkTint = async (color, facet = '#fff') => {
      await page.waitForFunction(({ icon, color, facet }) => {
        const url = document.querySelector(icon).getAttribute('href');
        if (!url.startsWith('data:image/svg+xml,')) return false;
        const svg = decodeURIComponent(url.slice(url.indexOf(',') + 1));
        return svg.includes(`rx="7" fill="${color}"`) && svg.includes(`stroke="${color}"`)
          && svg.includes(`M16 4l7 15h-7Z" fill="${facet}"`);
      }, { icon, color, facet }, { polling: 75 });
      return href();
    };
    const checkStatic = async () => {
      assert.equal(await page.locator('link[rel="icon"][type="image/png"]').getAttribute('href'), '/favicon-32.png');
      assert.equal(await page.locator('link[rel="apple-touch-icon"]').getAttribute('href'), '/apple-touch-icon.png');
      assert.match(await page.title(), /^(?:\(\d+\) )?Theseus$/);
    };
    const press = control => phone ? control.tap() : control.click();
    await open('t1');
    await waitCount(0);
    assert.equal(await href(), '/favicon.svg');
    const external = await fixture.control({ method: 'for-you-outcome', release_only: true, pop_last_local: true });
    await waitCount(1);
    assert.equal(await page.locator('.topic-header-wait:visible').count(), 0);
    const gold = await checkTint('#e2b45f');
    assert.equal(await writes(), 1);
    const titleBeforeColors = await page.title();
    const highlight = page.locator('.look-switch[data-switch="highlight"]');
    if (phone) await press(page.locator('#rail-open'));
    await press(page.locator('#settings-open'));
    if (phone) await page.locator('#settings-dialog .settings-back').tap();
    await press(page.locator('#settings-dialog [data-section=Appearance]'));
    await press(highlight.getByRole('button', { name: 'White', exact: true }));
    const white = await checkTint('#ededed', '#45c08a');
    await press(highlight.getByRole('button', { name: 'Green', exact: true }));
    assert.equal(await checkTint('#e2b45f'), gold);
    await press(highlight.getByRole('button', { name: 'Blue', exact: true }));
    const blue = await checkTint('#4c9aff');
    assert.equal(await writes(), 4);
    await press(highlight.getByRole('button', { name: 'Red', exact: true }));
    const redWaiting = await checkTint('#e5484d');
    await page.addStyleTag({ content: `
      html[data-highlight="invalid-sample"] { --highlight: invalid color }
      html[data-highlight="light-sample"] { --highlight: rgb(248, 249, 250) }
    ` });
    const sample = name => page.evaluate(name => { document.documentElement.dataset.highlight = name; }, name);
    await sample('invalid-sample');
    await checkTint('#e2b45f');
    await sample('light-sample');
    await checkTint('#f8f9fa', '#45c08a');
    await press(highlight.getByRole('button', { name: 'Blue', exact: true }));
    await checkTint('#4c9aff');
    await checkStatic();
    assert.equal(await page.title(), titleBeforeColors);

    await press(page.locator('#settings-dialog .settings-close:visible'));
    // Keep a second tab open on Health. Both icons follow the same live feed.
    const health = await context.newPage();
    health.setDefaultTimeout(12000);
    health.on('pageerror', error => errors.push(error.message));
    await health.goto(origin + '/?health');
    const firstProblem = health.locator('#health-page .health-top p').first();
    await firstProblem.waitFor();
    const alert = text => fixture.control({ method: 'host-attention', text });
    const bothIcons = async expected => Promise.all([page, health].map(tab =>
      tab.waitForFunction(({ icon, expected }) => document.querySelector(icon).getAttribute('href') === expected,
        { icon, expected }, { polling: 75, timeout: 5000 })));
    const firstAlert = 'The runner stopped before it could deliver messages.';
    const replacement = 'The Mac has less than 50 GB free.';
    const started = Date.now();
    await alert(firstAlert);
    const red = await checkTint('#e5484d', '#111416');
    assert.notEqual(red, redWaiting);
    await bothIcons(red);
    const twoTabsMs = Date.now() - started;
    assert.ok(twoTabsMs < 5000, `Alert took ${twoTabsMs} ms to reach both tabs`);
    const checkReport = async text => {
      await health.waitForFunction(text =>
        document.querySelector('#health-page .health-top p')?.textContent.endsWith(' — ' + text), text);
      assert.match(await firstProblem.textContent(), /^tony-hands · (Yesterday )?\d{1,2}:\d{2}\s[AP]M — /);
    };
    await checkReport(firstAlert);
    await alert(replacement);
    await checkReport(replacement);
    await health.screenshot({ path: join(output, name + '-alert.png') });
    await bothIcons(red);
    await alert(null);
    await page.waitForFunction(({ icon, blue }) => document.querySelector(icon).getAttribute('href') === blue,
      { icon, blue }, { polling: 75, timeout: 5000 });
    await health.waitForFunction(() => !document.querySelector('#health-page .health-top p')?.textContent.startsWith('tony-hands · '));
    await health.close();
    await page.bringToFront();

    await open(external.other_topic + '&message=' + external.note + '&land=dossier', 'for-you-build');
    await checkTint('#4c9aff');
    const chip = page.locator(phone ? '#phone-for-you[aria-haspopup="dialog"]' : '.topic-header-wait');
    await press(chip);
    const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window');
    const ask = panel.locator(`[data-dossier="${external.local}"]`);
    await press(ask.getByRole('button', { name: 'Ready', exact: true }));
    await waitCount(0);
    await page.waitForFunction(selector => document.querySelector(selector).getAttribute('href') === '/favicon.svg', icon);
    await checkStatic();
    await alert(firstAlert);
    assert.equal(await checkTint('#e5484d', '#111416'), red);
    await alert(null);
    await page.waitForFunction(selector => document.querySelector(selector).getAttribute('href') === '/favicon.svg', icon);

    if (!phone) {
      const { preview, checking } = await fixture.control({ method: 'dismissed-wait-header' });
      await open('t1');
      await waitCount(4);
      await checkTint('#4c9aff');
      const beforeHide = await writes();
      await press(chip);
      const row = panel.locator(`[data-dossier="${preview}"]`);
      await press(row.getByRole('button', { name: 'Hide this dossier until its cover changes' }));
      await row.waitFor({ state: 'detached' });
      await waitCount(4);
      assert.equal(await href(), blue);
      await fixture.control({ method: 'outcome-team-answer', first: checking });
      await waitCount(3);
      assert.equal(await href(), blue);
      assert.equal(await writes(), beforeHide);
    }
    assert.deepEqual(errors, []);

    const green = await page.request.get(origin + '/favicon.svg');
    assert.equal(green.ok(), true);
    const assets = ['data:image/svg+xml,' + encodeURIComponent(await green.text()), gold, blue, white, redWaiting, red];
    const strip = await browser.newPage({ viewport: { width, height: 844 } });
    await strip.setContent(`<style>
      body{margin:0;background:${scheme === 'dark' ? '#202124' : '#dfe3eb'};padding:8px;display:flex;gap:6px}
      span{display:grid;place-items:center;width:36px;height:26px;border-radius:6px;
        background:${scheme === 'dark' ? '#35363a' : '#f8fafd'}}
      .pinned{width:28px;border-radius:8px}
      img{width:16px;height:16px}
    </style>${[...assets, red].map((url, index) =>
      `<span class="${index === assets.length ? 'pinned' : ''}"><img src="${url}"></span>`).join('')}`);
    await strip.locator('img').first().evaluate(async () => {
      await Promise.all([...document.images].map(image => image.decode()));
    });
    await strip.screenshot({ path: join(output, `${name}-icons.png`), clip: { x: 0, y: 0, width: 296, height: 42 } });
    await writeFile(join(output, name + '.json'), JSON.stringify({ width, scheme, engine: engine.name(),
      hostAlert: { twoTabsMs, replaced: true, restoredWaitingAndIdle: true },
      outsideWait: true, lastAnswerCleared: true, ...(!phone && { hiddenWaitStayedLit: true, repeatedHrefWrites: 0 }),
      staticIconsAndTitle: true, colors: ['gold', 'blue', 'white', 'green fallback', 'invalid', 'very light'] }, null, 2) + '\n');
  } finally {
    await browser?.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
