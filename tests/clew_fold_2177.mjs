// Native clicks on isolated synthetic rows. No server, board or timing verdict.
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {installProbe} from '../tools/clew_probe.mjs';

const path = resolve(process.env.AIM_PLAYWRIGHT_CORE);
const {chromium, webkit} = await import((await stat(path)).isDirectory() ? path + '/index.mjs' : path);
const fold = '#messages button.stack-run';
const card = '#messages .message-card[data-id]';
const link = '#outline a[data-topic-id="trail"]';
const row = (id, attrs = '') => '<article class="message-card" data-id="' + id + '" ' + attrs + '>message</article>';

async function check(page) {
  // Wait beyond the probe's two animation callbacks before testing a negative.
  const frames = () => page.evaluate(() => new Promise(done =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))));
  const snapshot = () => page.evaluate(() => window.speedtest.snapshot());
  const pending = async (reason, completed = 0) => {
    await frames();
    const state = await snapshot();
    assert.equal(state.fault, undefined);
    assert.equal(state.folds.length, completed, reason);
  };
  const open = async (side, prefix = '', suffix = '') => {
    await page.goto('about:blank');
    await page.setContent('<nav id="outline"><a data-topic-id="trail">Trail</a></nav>' +
      '<main id="messages">' + prefix + '<button class="stack-run" aria-expanded="false">Earlier</button>' +
      suffix + row('known') + '</main>');
    await page.evaluate(installProbe, {topic:'trail', link, card, fold, box:'textarea', side});
    await page.evaluate(({link, fold}) => {
      window[Symbol.for('theseus.topicWorkingSet')] = () => ({fullRecords:5});
      document.querySelector(link).onclick = async () => {
        await new Response(JSON.stringify({topic_id:'trail', feed:{items:[{id:'known'}]}})).json();
        document.querySelector('main').append(document.createTextNode(''));
      };
      document.querySelector(fold).onclick = function() {
        const closing = this.getAttribute('aria-expanded') === 'true';
        this.setAttribute('aria-expanded', String(!closing));
        if (closing) this.nextElementSibling.hidden = true;
      };
    }, {link, fold});
    await page.click(link);
    await page.waitForFunction(() => window.speedtest.shown);
    await page.click(fold);
  };
  const button = page.locator(fold).first();
  const below = html => button.evaluate((b, html) => b.insertAdjacentHTML('afterend', html), html);

  // A starred or unanswered message may remain visible inside a run.
  await open('clew', '', row('before','hidden') + row('starred') + row('after','hidden'));
  await page.locator('[hidden]').evaluateAll(nodes => nodes.forEach(n => { n.hidden = false; }));
  await page.waitForFunction(() => window.speedtest.folds[0]?.settled);
  await page.click(await page.evaluate(() => window.speedtest.opened()));
  await pending('closing only the history before a protected message is incomplete', 1);
  await page.locator('[data-id="after"]').evaluate(n => { n.hidden = true; });
  await page.waitForFunction(() => window.speedtest.folds[1]?.settled);
  assert.equal((await snapshot()).fault, undefined);

  await open('clew', '', '<button class="stack-run">Another fold</button>' + row('other','hidden'));
  await page.locator('[data-id="other"]').evaluate(n => { n.hidden = false; });
  await pending('matching hidden IDs after another fold are outside the run');

  await open('clew', '', row('starred') + row('after','hidden'));
  await pending('a protected opener is not revealed history');
  await page.locator('[data-id="after"]').evaluate(n => { n.hidden = false; });
  await frames();
  assert.equal((await snapshot()).folds.length, 1, 'history may begin after a protected opener');

  await open('clew', '', row('history','hidden'));
  await pending('an expanded first child and a hidden card are insufficient');
  await button.evaluate(b => { b.nextElementSibling.hidden = false; });
  await frames();
  assert.equal((await snapshot()).folds.length, 1, 'a first-child button reveals history below');
  await page.waitForFunction(() => window.speedtest.folds[0].settled);
  await page.click(await page.evaluate(() => window.speedtest.opened()));
  await page.waitForFunction(() => window.speedtest.folds[1]?.settled);
  const closed = await snapshot();
  assert.equal(closed.fault, undefined);
  assert.deepEqual(closed.folds.map(r => [r.open, r.before, r.after, r.sameButton, r.shift, !!r.lostAnchor]),
    [[true,1,2,true,0,false], [false,2,1,true,0,false]]);

  await open('clew');
  await below(row('one') + row('two'));
  await page.waitForFunction(() => window.speedtest.folds[0]?.settled);
  await page.locator('[data-id="two"]').evaluate(n => n.parentElement.append(n));
  await below(row('late'));
  await button.evaluate(b => { b.onclick = () => b.setAttribute('aria-expanded', 'false'); });
  await page.click(await page.evaluate(() => window.speedtest.opened()));
  await pending('aria alone cannot close visible history', 1);
  await page.locator('[data-id="one"]').evaluate(n => n.remove());
  await pending('only part of the history closed', 1);
  await page.locator('[data-id="late"]').evaluate(n => {
    const replacement = n.cloneNode(true);
    n.parentElement.append(replacement);
    n.remove();
  });
  await pending('a moved replacement still shows the same message', 1);
  await page.locator('[data-id="late"]').evaluate(n => n.remove());
  await pending('a message from the first paint moved before refolding', 1);
  await page.locator('main').evaluate((el, html) => el.insertAdjacentHTML('beforeend', html), row('arrival'));
  await page.locator('[data-id="two"]').evaluate(n => { n.style.display = 'none'; });
  await page.waitForFunction(() => window.speedtest.folds[1]?.settled);
  const delayed = await snapshot();
  assert.equal(delayed.fault, undefined);
  assert.deepEqual(delayed.folds.map(r => [r.open, r.before, r.after, r.sameButton, r.shift]),
    [[true,1,3,true,0], [false,4,2,true,0]]);

  await open('clew');
  await below(row('history'));
  await page.waitForFunction(() => window.speedtest.folds[0]?.settled);
  await page.click(await page.evaluate(() => window.speedtest.opened()));
  await page.waitForFunction(() => window.speedtest.folds[1]);
  await button.evaluate(b => { b.nextElementSibling.hidden = false; });
  await page.waitForFunction(() => window.speedtest.folds[1].settled);
  assert.equal((await snapshot()).fault, 'fold content reverted', 'reject history restored during settling');

  await open('clew', '', row('history','style="display:none"'));
  await pending('an unpainted card does not count');
  await button.evaluate(b => { b.nextElementSibling.style.display = 'block'; });
  await frames();
  assert.equal((await snapshot()).folds.length, 1, 'a delayed style change can reveal the card');

  await open('clew', row('previous'));
  await pending('a previous card and an existing next card do not prove expansion');
  await page.locator('main').evaluate((el, html) => el.insertAdjacentHTML('beforeend', html), row('arrival'));
  await pending('an unrelated arrival beyond the next message does not count');
  await button.evaluate((b, html) => b.insertAdjacentHTML('beforebegin', html), row('wrong-side'));
  await pending('a new card above the button does not count');
  await button.evaluate(b => b.after(b.nextElementSibling.cloneNode(true)));
  await pending('a replacement with the same message ID does not count');
  await below(row('offscreen','style="position:absolute;top:200vh"'));
  await pending('a card outside the viewport does not count');
  // Even a button carrying the same ID as a card must be tracked by node.
  await button.evaluate(b => { b.dataset.id = 'known'; });
  await below(row('new'));
  await frames();
  assert((await snapshot()).folds[0].shift > 0, 'record button movement');
  await button.evaluate(b => b.replaceWith(b.cloneNode(true)));
  await frames();
  assert((await snapshot()).folds[0].lostAnchor, 'record button replacement');
  await assert.rejects(page.evaluate(() => window.speedtest.opened()), /replaced/);

  await open('today', '<div class="stack-run-more">More</div>');
  await below(row('below'));
  await pending('today still excludes the placeholder and ignores the card below');
  await button.evaluate((b, html) => b.insertAdjacentHTML('beforebegin', html), row('older'));
  await frames();
  assert.equal((await snapshot()).folds.length, 1, 'today opens above the button');
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? {executablePath:process.env.AIM_CHROME_FOR_TESTING} : {});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await check(page);
    console.log(engine.name(), browser.version(), 'Clew and today fold checks passed');
  } finally {
    await browser.close();
  }
}
