// Run this driver from the checkout being measured. The fixture serves that checkout.
// node tests/direct_threads_1741_native.mjs OUT chromium|webkit [--control]
// Use --bookends to check the combined result with the item 1765 contrast fix.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const control = process.argv.includes('--control');
const build = pencilBuild(['person-pages.css','direct-messages.mjs']);
const script = fileURLToPath(new URL('fixtures/person_pages.py', import.meta.url));
const launcher = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const themes = process.argv.includes('--bookends') ? [
  ['bookends','light','rgb(233, 233, 235)','rgb(220, 220, 223)','rgb(246, 247, 244)'],
  ['bookends','dark','rgb(38, 38, 40)','rgb(46, 46, 49)','rgb(29, 38, 41)'],
] : [
  ['black','dark','rgb(38, 38, 40)','rgb(46, 46, 49)','rgb(16, 16, 16)'],
  ['paper','dark','rgb(43, 50, 54)','rgb(52, 60, 65)','rgb(22, 29, 32)'],
  ['paper','light','rgb(226, 222, 213)','rgb(217, 212, 201)','rgb(244, 244, 241)'],
];
await mkdir(out, {recursive:true});
const browser = await launcher.launch(engine === 'chromium' ? {executablePath:process.env.AIM_CHROME} : {});

async function visit(width, [look, scheme, peer, chip, floor]) {
  const phone = width === 390;
  const label = [engine,width,look,scheme].join('-');
  const page = await browser.newPage({viewport:{width,height:phone ? 844 : 900},hasTouch:phone,
    isMobile:phone, colorScheme:scheme, reducedMotion:'reduce'});
  const report = {label, control, browser:browser.version(), errors:[]};
  const shot = name => page.screenshot({path:join(out,label+'-'+name+'.png')});
  const press = target => phone ? target.tap() : target.click();
  const child = spawn('/usr/bin/python3',['-IB',script,'--bubbles','--preview','--threads']);
  const fixture = fixtureControl(child);
  try {
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => report.errors.push(error.message));
    if (look !== 'bookends') await page.addInitScript(value => localStorage.setItem('theseus-look',value),look);
    const { origin, dm } = await fixture.control({method:'ready'});
    await page.goto(origin+'/?topic='+dm);
    const list = page.locator('body[data-ready=true] #messages[data-direct]');
    const bubbles = list.locator(':scope > .dm-bubble');
    const find = text => bubbles.filter({hasText:text});
    await find('Bring two more').waitFor();
    await list.locator('.reaction-count:not(.emoji-add)').nth(1).waitFor();
    await page.evaluate(() => document.fonts.ready);
    report.assets = await verifyPencilBuild(page,build);
    await shot('transcript');
    report.layout = await list.evaluate(el => {
      const all = selector => [...el.querySelectorAll(selector)];
      const center = node => node.getBoundingClientRect().x + node.getBoundingClientRect().width / 2;
      const style = node => getComputedStyle(node);
      const incoming = el.querySelector('.dm-bubble:not(.own-message)');
      return {
        look:document.documentElement.dataset.look || 'bookends', pageWidth:document.scrollingElement.scrollWidth,
        peer:style(incoming).backgroundColor, text:style(incoming.querySelector('.message-preview')).color,
        mine:style(el.querySelector('.own-message')).backgroundColor,
        names:all('.dm-name,[data-dm-face]').length,
        breaks:all('.dm-time').map(stamp => Math.abs(center(stamp)-center(el))),
        parents:all('.dm-parent').map(copy => ({text:copy.textContent, border:style(copy).borderTopStyle,
          side:copy.classList.contains('dm-own-parent'), next:copy.nextElementSibling.querySelector('.message-preview').textContent})),
        counts:all('.dm-count').map(toggle => toggle.textContent),
        chips:all('.reaction-count:not(.emoji-add)').map(node => ({
          mine:node.classList.contains('mine'), fill:style(node).backgroundColor, ring:style(node).borderColor, ink:style(node).color,
          width:style(node).borderTopWidth, shadow:style(node).boxShadow,
        })),
      };
    });
    const layout = report.layout;
    assert.equal(layout.look,look);
    assert.ok(layout.pageWidth <= width);
    assert.equal(layout.names,0);
    assert.equal(layout.mine,'rgb(61, 122, 98)');
    assert.equal(layout.breaks.length,3);
    assert.ok(layout.breaks.every(offset=>offset < 1));
    if (control) {
      assert.equal(layout.parents.length,3);
      assert.ok(layout.parents.every(copy => copy.text.startsWith('↩')));
      assert.deepEqual(layout.counts,[]);
      assert.notEqual(layout.chips[0].fill,layout.chips[1].fill);
    } else {
      assert.equal(layout.peer,peer);
      if (look === 'paper') assert.equal(layout.text,scheme === 'dark' ? 'rgb(230, 232, 233)' : 'rgb(17, 17, 17)');
      assert.deepEqual(layout.parents,[
        {text:'Which gate should we use?', border:'solid',side:false,next:'Let’s meet at the south gate.'},
        {text:'Do we have enough trowels?', border:'solid',side:true,next:'Bring two more if you can.'},
      ]);
      assert.deepEqual(layout.counts,['2 replies','1 reply']);
      assert.deepEqual(layout.chips.map(c=>c.mine),[true,false]);
      for (const badge of layout.chips) {
        assert.equal(badge.fill,chip);
        if (look === 'bookends' && scheme === 'light') assert.equal(badge.ink,'rgb(34, 42, 48)');
        assert.equal(badge.ring,floor);
        assert.ok(parseFloat(badge.width) >= 2 && parseFloat(badge.width) <= 2.5);
        assert.notEqual(badge.shadow,'none');
      }
      if (!phone && look === 'paper') {
        const own = find('Do we have enough trowels?');
        await own.hover();
        const actions = own.locator('.dm-actions');
        assert.equal(await actions.evaluate(el => getComputedStyle(el).opacity),'1');
        report.hover = await actions.locator('button').evaluateAll(buttons => buttons.map(button => {
          const style = getComputedStyle(button);
          return {action:button.textContent, ink:style.color, fill:style.backgroundColor};
        }));
        assert.equal(report.hover.length,2);
        for (const button of report.hover) assert.notEqual(button.ink,button.fill);
        await shot('hover');
        await page.mouse.move(0,0);
      }
      const thread = list.locator('.dm-thread').first();
      for (const target of ['check with the school','meet at the south']) {
        await press(list.locator('.dm-parent').first());
        await find('Which gate').and(page.locator(':focus')).waitFor();
        await press(thread.locator('summary'));
        await thread.locator('button').nth(1).waitFor();
        if (target.startsWith('check')) await shot('replies');
        await press(thread.locator('button').filter({hasText:target}));
        await find(target).and(page.locator(':focus')).waitFor();
        assert.equal(await thread.getAttribute('open'),null);
      }
      await press(list.locator('.dm-thread summary').last());
      await press(list.locator('.dm-jump').last());
      await find('Bring two more').and(page.locator(':focus')).waitFor();
    }
    assert.deepEqual(report.errors,[]);
    report.passed = true;
    console.log(label, control ? 'control PASS' : 'PASS');
  } catch (error) {
    report.error = error.stack;
    await shot('failure');
    throw error;
  } finally {
    await writeFile(join(out,label+'.json'), JSON.stringify(report,null,2));
    await page.close();
    child.stdin.end();
    assert.equal((await fixture.exit).code,0,fixture.errors());
  }
}

try {
  for (const width of [390,1280]) for (const theme of themes) await visit(width,theme);
} finally { await browser.close(); }
