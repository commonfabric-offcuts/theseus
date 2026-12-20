// Run from the checkout under test. --before serves its web tree with the same seeded fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['wiki-page-frame.mjs', 'wiki-section-facts.mjs', 'wiki-proposed.mjs',
  'wiki-timeline-view.mjs', 'wiki-inline-offers.mjs', 'topic-knowledge.mjs', 'message-format.mjs', ...(before ? [] : ['wiki-fact-words.mjs'])]);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', fileURLToPath(new URL('./fixtures/ui_http.py', import.meta.url)),
  '--freshness', '--live', '--wiki-links-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const external = 'Book a lounge visit', internal = 'Nabi visit details on Places';
const url = 'https://www.nabicatcafe.com/rsvp';
const report = [];
let browser;
try {
  let { origin } = await control({ method: 'ready' });
  const ids = await control({ method: 'wiki_fact_links_setup' });
  if (before) {
    await control({ method: 'server_stop' });
    ({ origin } = await control({ method: 'server_start', web: resolve('web') }));
  }
  const wiki = origin + '/?topic=t1&wiki=' + ids.wiki + '&page=';
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    const key = [engine, width, look].join('-');
    const result = { key, before, surfaces: [], errors: [] };
    report.push(result);
    page.setDefaultTimeout(6500);
    const press = locator => phone ? locator.tap() : locator.click();
    const frame = page.locator('.wiki-page-frame');
    const card = page.getByRole('dialog', { name: 'Fact card' });
    const opener = frame.locator('[data-fact-id="' + ids.main + '"]:visible');
    const read = frame.locator('.wiki-section-prose');
    const field = frame.locator('.wiki-fields-row').filter({ hasText: 'Reservations' });
    const tab = name => frame.getByRole('tab', { name, exact: true });
    const link = (host, name) => host.getByRole('link', { name, exact: true });
    const visits = frame.locator('.wiki-timeline-event');
    const openPage = async () => {
      if (page.url() === 'about:blank') await page.goto(wiki + ids.page);
      else {
        await page.goBack();
        await page.waitForURL(wiki + ids.page);
        await press(tab('About'));
        await press(frame.getByRole('button', { name: 'Read', exact: true }));
      }
      await read.getByText(/See/).first().waitFor();
      await page.evaluate(() => document.fonts.ready);
    };
    const shot = async (label, host) => {
      await host.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: join(output, key + '-' + label + '.png'), animations: 'disabled' });
    };
    let cardReads = 0;
    page.on('pageerror', error => result.errors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view' && request.postDataJSON().name === 'knowledge_fact') cardReads++;
    });
    const check = async (surface, host) => {
      const out = link(host, external), local = link(host, internal);
      await out.waitFor();
      assert.equal(await out.getAttribute('href'), url);
      assert.equal(await out.getAttribute('target'), '_blank');
      assert.equal(await out.getAttribute('rel'), 'noopener noreferrer');
      assert.equal(await local.evaluate(a => a.href), wiki + ids.places);
      assert.equal(await page.locator('button a, [role="button"] a, a a, a button, a [role="button"]').count(), 0);
      assert.doesNotMatch(await host.textContent(), /nabicatcafe|[?]topic=/);
      assert.deepEqual(await host.locator('[aria-label]').evaluateAll(nodes =>
        nodes.map(el => el.ariaLabel).filter(label => /nabicatcafe|[?]topic=/.test(label))), []);
      result.surfaces.push(surface);
    };
    const go = async (host, keyboard = false) => {
      const count = cardReads;
      await page.evaluate(() => { window.sameWikiDocument = true; });
      if (keyboard) await page.keyboard.press('Enter');
      else await press(link(host, internal));
      await frame.getByRole('heading', { name: 'Places', exact: true }).waitFor();
      assert.equal(page.url(), wiki + ids.places);
      assert.ok(await page.evaluate(() => window.sameWikiDocument));
      assert.equal(await card.count(), 0);
      assert.equal(cardReads, count);
    };
    try {
      await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
      await openPage();
      result.served = await verifyPencilBuild(page, build);
      await shot('read', read);
      if (before) {
        assert.match(await read.textContent(), /Book a lounge visit\]\(https:/);
        assert.equal(await read.locator('a.words-link').count(), 0);
      } else {
        await check('Read', read);
        await check('Timeline preview', visits);
        assert.equal(await link(read, 'Places').count(), 1);
        assert.equal(await read.locator('.wiki-fact-name, .wiki-fact-name-link').count(), 1);
        assert.equal(await link(read, 'https://example.org/hours').getAttribute('href'), 'https://example.org/hours');
        // Intercept the external address in the context so the new tab never contacts a public site.
        await page.context().route(url, route => route.fulfill({ contentType: 'text/plain', body: 'Lounge fixture' }));
        const [outside] = await Promise.all([page.waitForEvent('popup'), press(link(read, external))]);
        await outside.getByText('Lounge fixture').waitFor();
        assert.equal(outside.url(), url);
        assert.equal(await outside.evaluate(() => window.opener), null);
        await outside.close();
        assert.equal(cardReads, 0);
        assert.equal(await card.count(), 0);
        await press(opener);
        await check('Read card', card.locator('.knowledge-card-words'));
        await go(card.locator('.knowledge-card-words'));
        await openPage();
        await opener.focus();
        // WebKit's full keyboard navigation uses Option-Tab for links.
        const advance = () => page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
        for (const name of ['Places', external, internal]) {
          await advance();
          assert.ok(await link(read, name).evaluate(el => el === document.activeElement), name);
        }
        await go(read, true);
        await openPage();
        await go(read);
        await openPage();
        await press(link(read, 'Places'));
        await frame.getByRole('heading', { name: 'Places', exact: true }).waitFor();
        assert.equal(await card.count(), 0);
        if (phone) await press(frame.getByRole('button', { name: /^Contents/ }));
        await press(frame.getByRole('link', { name: /^Nabi Cat Café/ }));
        await read.getByText(/See/).first().waitFor();
      }
      await press(frame.getByRole('button', { name: 'Fields', exact: true }));
      await field.waitFor();
      await shot('fields', field);
      const inline = frame.locator('.wiki-inline-offers');
      if (before) {
        assert.match(await field.textContent(), /Book a lounge visit\]\(https:/);
        assert.equal(await field.locator('a.words-link').count(), 0);
        await press(frame.getByRole('button', { name: 'Read', exact: true }));
        await press(tab('Checks'));
        await shot('checks', read.getByText(/Pay \$5/).first());
        await press(tab('Options'));
        await shot('inline', inline);
        continue;
      }
      await check('Fields', field);
      const hours = frame.locator('.wiki-fields-row').filter({ hasText: 'Opening hours at' });
      result.spacing = await hours.locator('.wiki-fields-lines').evaluate(line => {
        const button = line.querySelector('button'), link = line.querySelector('a');
        const text = button.getBoundingClientRect(), address = link.getClientRects()[0];
        return { height: text.height, line: parseFloat(getComputedStyle(line).lineHeight),
          offset: address.top - text.top, target: document.elementFromPoint(address.left + 5, address.top + 5) === link };
      });
      const { height, line, offset, target } = result.spacing;
      assert.ok(Math.abs(height - line) < 2 && Math.abs(offset - line) < 2 && target, JSON.stringify(result.spacing));
      assert.equal(await link(field, external).evaluate(a => getComputedStyle(a).whiteSpace), 'pre-line');
      await opener.press('Enter');
      await check('Fields card', card.locator('.knowledge-card-words'));
      await check('Card value', card.locator('.knowledge-card-field').filter({ hasText: 'Visit options:' }));
      await press(card.getByRole('button', { name: 'Close', exact: true }));
      await go(field);
      await openPage();
      await press(tab('Checks'));
      const unsafe = read.getByText(/Do not follow/);
      await unsafe.waitFor();
      assert.match(await unsafe.textContent(), /\[bad\]\(javascript:alert\(1\)\).*data:text/);
      assert.equal(await unsafe.locator('a').count(), 0);
      const payment = link(read, 'here');
      await payment.waitFor();
      await shot('checks', payment);
      const amount = 'Visit\r\nFriday\r\nPay $5 here.';
      assert.equal(await payment.getAttribute('href'), 'https://example.org/pay');
      assert.equal(await payment.evaluate(a => a.parentElement.textContent), amount);
      assert.equal(await payment.evaluate(a => a.parentElement.querySelector('[role=button]').getAttribute('aria-label')),
        'View fact: ' + amount);
      const contact = read.locator('.wiki-fact-words').filter({ hasText: 'mailto:' });
      assert.equal(await contact.textContent(), 'See Places. [Contact](mailto:places@example.org)');
      assert.deepEqual(await contact.getByRole('link').allTextContents(), ['Places']);
      assert.equal(await contact.locator('a, .wiki-fact-name').count(), 0);
      result.surfaces.push('Multiline fee', 'Rejected destination');
      const pinned = frame.locator('.wiki-pinned-values');
      await check('Pinned', pinned);
      await check('Question', read.locator('.wiki-prose-fact'));
      await press(pinned.getByRole('button', { name: /^View fact:/ }));
      await check('Pinned card', card.locator('.knowledge-card-words'));
      await press(card.getByRole('button', { name: 'Close', exact: true }));
      await press(frame.getByRole('button', { name: 'Fields', exact: true }));
      const feeField = frame.locator('.wiki-fields-lines').filter({ hasText: 'Pay $5' });
      await link(feeField, 'here').waitFor();
      assert.equal(await feeField.textContent(), amount);
      assert.equal(await feeField.getByRole('button').getAttribute('aria-label'), 'View fact: ' + amount);
      result.surfaces.push('Multiline value');
      await press(frame.getByRole('button', { name: 'Read', exact: true }));
      await press(tab('Visits'));
      await check('Timeline', visits);
      await press(visits.locator('button[data-fact-id]'));
      await check('Timeline card', card.locator('.knowledge-card-words'));
      await press(card.getByRole('button', { name: 'Close', exact: true }));
      await go(visits);
      await openPage();
      await press(tab('Options'));
      await check('Inline proposal', inline);
      await shot('inline', inline);
      assert.equal(await inline.locator('.wiki-inline-offer').count(), 1);
      assert.deepEqual(await inline.locator('.wiki-inline-offer-words').evaluateAll(nodes =>
        nodes.map(n => [n.textContent.trim(), getComputedStyle(n).textDecorationStyle])),
      [['See Places first.', 'dashed'], ['or', 'dashed'], ['.', 'dashed']]);
      if (phone) await press(frame.getByRole('button', { name: /^Contents/ }));
      await press(frame.getByRole('button', { name: /^✦ Proposed/ }));
      const proposal = frame.locator('.wiki-proposal-queue .wiki-proposal-row');
      await check('Proposed', proposal);
      await go(proposal);
      assert.deepEqual(result.errors, []);
      console.log(key, result.surfaces.join(', '));
    } catch (error) {
      result.failure = String(error);
      console.error(key, result.surfaces, (await page.locator('body').innerText()).slice(-850));
      await page.screenshot({ path: join(output, key + '-failure.png') });
      throw error;
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(output, 'summary.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
