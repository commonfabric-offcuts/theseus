// Run this driver from the checkout being served, with --before on the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const build = pencilBuild(['person-pages.mjs', 'person-pages.css']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const script = fileURLToPath(new URL('fixtures/person_pages.py', import.meta.url));
const long = 'Planning the summer planting day for the school garden and greenhouse '.repeat(5).slice(0, 300);
const titles = [long, 'Map', 'School garden plans', 'A'.repeat(300)];
const details = ['School garden', long, 'Design', 'B'.repeat(300)];
const keeper = 'W'.repeat(40);
const shared = {
  topics: titles.map((title, i) => ({ id:'t' + i, title, workspace_title:details[i], unread:3, needs_you:i === 1 ? 2 : 0 })),
  outcomes: titles.map((title, i) => ({ id:'w' + i, title })),
  wikis: titles.map((name, i) => ({ id:'wiki' + i, topic_id:'t1', name, editor:{ name:details[i] }, edited_ms:Date.now() })),
  dossiers: titles.map((title, i) => ({ id:'m' + i, topic_id:'t1', title, topic_title:'Planting', workspace_title:details[i], sent_ms:Date.now() })),
};
for (const [title, name] of [['Map', keeper], [long, keeper], ['School garden plans', 'Maya Chen']]) {
  shared.topics.push({ id:'t' + shared.topics.length, title, workspace_title:'Garden', keeper:{ name }, unread:0, wait_counts:{ questions:0 } });
}
const totals = Object.fromEntries(Object.entries(shared).map(([key, rows]) => [key, rows.length]));

function measure(row) {
  const card = row.parentElement;
  const icon = row.firstElementChild;
  const label = row.children[1];
  const state = row.querySelector(':scope > small');
  const name = state?.querySelector('span');
  const suffix = state?.lastElementChild;
  const fits = (container, el) => {
    const box = container.getBoundingClientRect(), rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.left >= box.left - .5 && rect.right <= box.right + .5 &&
      rect.top >= box.top - .5 && rect.bottom <= box.bottom + .5;
  };
  const ellipsis = el => el && getComputedStyle(el).textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth;
  return {
    overflow: Math.max(card.scrollWidth - card.clientWidth, row.scrollWidth - row.clientWidth),
    cardWidth: card.clientWidth, rowWidth: row.clientWidth, stateWidth: state?.getBoundingClientRect().width,
    cardFits: fits(document.querySelector('#person-content'), card), rowFits: fits(card, row),
    iconWidth: icon.getBoundingClientRect().width,
    iconFits: fits(row, icon) && getComputedStyle(icon).flexShrink === '0',
    stateFits: state && fits(row, state) && getComputedStyle(state).flexShrink === '0' && state.scrollWidth <= state.clientWidth,
    labelWidth: label?.getBoundingClientRect().width, rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    keeper: name && { truncated:ellipsis(name), full:name.title, accessible:name.getAttribute('aria-label'),
      description:row.getAttribute('aria-description'), suffix:suffix.textContent,
      suffixFits:fits(state, suffix) && suffix.scrollWidth <= suffix.clientWidth && name.getBoundingClientRect().right <= suffix.getBoundingClientRect().left },
    labelFits: label && fits(row, label), title: row.title, accessible: row.getAttribute('aria-label'),
    titleTruncated: ellipsis(label), detailTruncated: ellipsis(label?.querySelector('small')),
    clamped: label && label.getBoundingClientRect().top >= icon.getBoundingClientRect().bottom &&
      getComputedStyle(label).webkitLineClamp === '2' && label.scrollHeight > label.clientHeight,
  };
}

async function check(width, look) {
  const prefix = join(out, [engine, width, look].join('-'));
  const phone = width === 390;
  const page = await browser.newPage({ viewport:{ width, height:phone ? 844 : 920 }, isMobile:phone, hasTouch:phone });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  const press = id => phone ? page.locator(id).tap() : page.locator(id).click();
  const report = { before, width, look, engine, version:browser.version(), errors, passes:[] };
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.route(url => url.pathname === '/api/view', route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'person_shared') return route.continue();
      return route.fulfill({ json:{ instance_id:data.instance, person_id:args.person_id, totals, ...shared } });
    });
    await page.goto(data.origin + '/?topic=' + data.dm);
    await page.locator('.person-summary .person-link').waitFor();
    await page.evaluate(() => window.scrollTo({ top:0, behavior:'instant' }));
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    report.assets = await verifyPencilBuild(page, build);
    for (let pass = 0; pass < 2; pass++) {
      if (pass) {
        await press('#person-messages');
        await page.locator('.person-summary .person-link').waitFor();
      }
      await press('#person-shared');
      await page.locator('.person-dossiers .person-shared-row').last().waitFor();
      await page.evaluate(() => document.fonts.ready);
      if (!before) assert.ok(await page.evaluate(() => [document.documentElement, document.querySelector('#person-content')]
        .every(el => el.scrollWidth <= el.clientWidth)), 'Shared should not pan');
      const shelves = {};
      report.passes.push(shelves);
      for (const key of Object.keys(shared)) {
        const rows = page.locator('.person-' + key + ' .person-shared-row');
        assert.equal(await rows.count(), totals[key]);
        shelves[key] = await Promise.all(shared[key].map((_, i) => rows.nth(i).evaluate(measure)));
      }
      if (!pass) await page.locator('#person-content').screenshot({ path:prefix + '.png' });
      for (const [key, rows] of Object.entries(shelves)) {
        if (before) {
          assert.ok(rows.some(r => r.overflow > 0 || !r.cardFits || !r.rowFits || !r.iconWidth), key + ' should reproduce overflow');
          continue;
        }
        rows.forEach((r, i) => {
          const why = [key, i, width, look].join(' ');
          assert.ok(r.overflow <= 0 && r.cardFits && r.rowFits && r.iconFits && r.labelFits, why);
          const item = shared[key][i], title = item.title ?? item.name;
          assert.equal(r.title, title, why);
          assert.equal(r.accessible, title, why);
          if (item.keeper) {
            const name = item.keeper.name;
            assert.ok(r.labelWidth >= 6 * r.rem && r.stateWidth <= .45 * r.rowWidth, why);
            assert.equal(r.keeper.truncated, name === keeper, why);
            assert.equal(r.keeper.full, name, why);
            assert.equal(r.keeper.accessible, name, why);
            assert.equal(r.keeper.description, 'Garden, ' + name + ' keeps it', why);
            assert.ok(r.keeper.suffixFits && r.keeper.suffix === 'keeps it', why);
            assert.equal(r.titleTruncated, title.length === 300, why);
          }
          if (key === 'topics' || key === 'dossiers') assert.ok(r.stateFits && r.stateWidth > 0, why);
          if (key === 'outcomes') {
            assert.equal(r.iconWidth, 44, why);
            if (title.length === 300) assert.ok(r.clamped, why);
          } else {
            if (title.length === 300) assert.ok(r.titleTruncated, why);
            if (details[i]?.length === 300) assert.ok(r.detailTruncated, why);
          }
        });
      }
    }
    assert.deepEqual(errors, []);
    console.log(prefix, before ? 'overflow reproduced' : 'passed');
  } catch (error) {
    await page.screenshot({ path:prefix + '-failed.png' });
    throw error;
  } finally {
    await writeFile(prefix + '.json', JSON.stringify(report, null, 2));
    await page.close();
  }
}

await mkdir(out, { recursive:true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath:process.env.AIM_CHROME } : {});
const child = spawn('/usr/bin/python3', ['-IB', script]);
const fixture = fixtureControl(child);
let data;
try {
  data = await fixture.control({ method:'ready' });
  for (const width of [390, 1440]) for (const look of ['paper', 'black']) await check(width, look);
} finally {
  await browser.close();
  child.stdin.end();
  await fixture.exit;
}
