import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-menu.mjs', 'aim.css', 'stack-look.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent, token, instance_id } = await control({ method: 'ready' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const { authority: { authority_id, authority_epoch }, steady_dossier_order } =
    await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const setting = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: '1731-enable', kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: steady_dossier_order.revision, authority: { authority_id, authority_epoch } },
  }) })).json();
  assert.equal(setting.status, 'committed', JSON.stringify(setting));
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) {
    const topic = 'workshop-' + width;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Community workshop', participants: [agent] }] });
    let serial = 0;
    async function commit(request) {
      const receipt = await control({ ...request, operation_id: topic + '-' + ++serial });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    }
    async function ask(body, question, design, parent, revision = 0) {
      // Leave a touchable margin after the controls even at 390px in WebKit.
      const options = ['Sat', 'Sun'];
      const { message_id } = await commit({ method: 'agent_message', sender: agent, topic_id: topic,
        whole_topic: true, read: true, body, post_args: { addressees: [actor], intent: 'ask', design,
          ...(parent ? { reply_to: parent, reply_without_quote: 'A related scheduling question.' }
            : { divergence_reason: 'A separate scheduling decision.' }), go_ahead: false,
          ask_wait: { root_id: parent ?? null, cover_revision: revision, questions: [{ actor_id: actor, text: question,
            options, default: options[0], reason: null }] } } });
      return message_id;
    }
    const single = await ask('Workshop dates', 'Which day should we hold the workshop?');
    const multi = await ask('Rehearsal dates', 'Which day should we run the rehearsal?');
    const plain = await ask('Rehearsal **dates** and [details](https://example.com/date)', 'Which day works?', undefined, multi, 2);
    const designed = await ask('Choose **timing**\n\nBoth times work.', 'When should we start?', { family: 'broadsheet', face: 'playfair-display', crop: 'whole', loudness: 1, seed: 49,
      palette: { ground: '#f5f0e4', ink: '#282225', accent: '#8b2e3f' } });
    const phone = width === 390, before = process.argv.includes('--before');
    const page = await browser.newPage({ viewport: { width, height: 880 }, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    const errors = [], results = [], leaving = [];
    let navigating = false;
    const record = (action, detail) => {
      results.push({ action, detail });
      console.log(width, action, detail);
    };
    await page.addInitScript(() => {
      document.addEventListener('click', event => {
        window.gapClick = event.target.className;
        window.hitCursor = getComputedStyle(event.target).cursor;
      }, true);
    });
    page.on('pageerror', error => {
      // WebKit reports in-flight fixture requests cancelled by a full navigation.
      if (engine === 'webkit' && navigating && /\/api\/(?:view|command) due to access control checks\.$/.test(error.message))
        leaving.push(error.message);
      else errors.push(error.message);
    });
    page.setDefaultTimeout(8000);
    const press = loc => phone ? loc.tap() : loc.click();
    const cursors = [];
    const checkCursor = async (name, expected, target) => {
      const actual = target ? await target.evaluate(el => getComputedStyle(el).cursor)
        : await page.evaluate(() => window.hitCursor);
      cursors.push({ name, expected, actual });
      record(name + ' cursor', actual);
    };
    const pressPointer = async (loc, name) => {
      await page.evaluate(() => { window.hitCursor = null; });
      await press(loc);
      await checkCursor(name, 'pointer');
    };
    const snap = name => page.screenshot({ path: join(out, width + '-' + name + '.png') });
    const ready = async query => {
      navigating = true;
      try { await page.goto(origin + '/?' + new URLSearchParams(query)); }
      finally { navigating = false; }
      await page.locator('body[data-ready=true]').waitFor();
    };
    const dossier = async id => {
      await ready({ topic, message: id, land: 'dossier' });
      const section = page.locator('#messages > [data-center-dossier][data-stack="' + id + '"]:visible');
      const cover = section.locator(':scope > .dossier-cover');
      await cover.getByRole('button', { name: 'Sun', exact: true }).waitFor();
      return { section, cover };
    };
    const openCard = async (id = plain) => {
      await ready({ topic, message: multi, land: 'dossier' });
      const section = page.locator('#messages > [data-center-dossier][data-stack="' + multi + '"]:visible');
      const card = section.locator('.message-card[data-id="' + id + '"]:visible');
      const toggle = section.locator(':scope > .stack-toggle');
      await toggle.waitFor();
      if (await toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
      if (id !== plain && !await card.isVisible()) await press(section.locator(':scope > .stack-replies > .stack-earlier:visible').first());
      await card.waitFor();
      if (await card.getAttribute('data-earlier') === 'true') await press(card);
      if (await card.getAttribute('data-folded') === 'true') await press(card.locator(':scope > .message-folded'));
      await card.locator(id === plain ? '.ask-choice-chip:visible' : ':scope > .message-preview:visible').first().waitFor();
      await card.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      if (!phone) await card.hover();
      return card;
    };
    const inline = page.locator('.message-card .card-reply-composer textarea:visible');
    const opened = page.locator('.message-card .card-reply-composer textarea:visible, #reader[open], #writing-body:focus, .for-you-reply textarea:visible, .cover-ask-field:focus');
    const closed = async name => {
      // Give deferred Reader clicks and asynchronous source reads a chance to complete.
      await opened.first().waitFor({ timeout: 650 }).then(() => assert.fail(name + ' opened a reply or Reader'),
        error => { if (error.name !== 'TimeoutError') throw error; });
      record(name, 'closed');
    };
    const checkReply = async (card, action) => {
      await card.locator('.card-reply-composer textarea:focus').waitFor();
      assert.equal(await inline.count(), 1);
      record(action, 'inline reply focused');
    };
    // Locate an actual gap, excluding buttons and labels, including on wrapped rows.
    const gap = async (loc, zone, name = zone) => {
      await loc.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const hit = await loc.evaluate((el, zone) => {
        const rect = el.getBoundingClientRect();
        const [first, second] = zone === 'choices' || zone === 'between'
          ? el.querySelectorAll('.ask-choice-chip:not(.ask-choice-other)') : [];
        const choice = first?.getBoundingClientRect();
        const y = zone === 'padding' ? rect.bottom - 3 : choice ? choice.top + choice.height / 2 : rect.top + rect.height / 2;
        const left = zone === 'between' ? choice.right : rect.left + 2;
        const right = zone === 'between' ? second.getBoundingClientRect().left : rect.right - 2;
        const points = [];
        for (let x = Math.ceil(left); x < right; x++) {
          const t = document.elementFromPoint(x, y);
          if (t === el || (choice && el.contains(t) && t.matches('.ask-choice-lines, .ask-choice-group, .ask-choice-row, .ask-choice-controls'))) {
            const last = points.at(-1);
            if (last?.end === x - 1) last.end = x;
            else points.push({ start: x, end: x });
          }
        }
        const gap = points.sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
        if (!gap) return { points, y, rect: rect.toJSON() };
        const x = (gap.start + gap.end) / 2;
        window.gapClick = null;
        return { x, y, target: document.elementFromPoint(x, y).className };
      }, zone);
      assert.ok(hit.x, zone + ' ' + JSON.stringify(hit));
      // Touch can snap a five-pixel gap to a button. Use a mouse for that
      // exact point even at phone width, and tap the exposed margin as well.
      if (phone && zone !== 'between') await page.touchscreen.tap(hit.x, hit.y);
      else await page.mouse.click(hit.x, hit.y);
      const actual = await page.evaluate(() => window.gapClick);
      assert.equal(actual?.split(' ')[0], hit.target.split(' ')[0], 'click reached the measured ' + zone + ' gap');
      record(name, hit);
      await checkCursor(name, 'default');
    };
    try {
      const { cover } = await dossier(single);
      const served = await verifyPencilBuild(page, build);
      await writeFile(join(out, width + '-build.json'), JSON.stringify(served, null, 2));
      await gap(cover.locator('.ask-choice-group'), 'choices', 'cover gap');
      await closed('cover gap');
      await gap(cover.locator('.ask-choice-group'), 'between', 'between cover choices');
      await closed('between cover choices');
      await snap('cover');
      const explicit = '.ask-choice-other:not(.ask-snooze)';
      await pressPointer(cover.locator(explicit), 'cover Reply');
      await page.locator('#writing-body:focus').waitFor();
      record('cover Reply', 'focused');

      let card = await openCard();
      await gap(card.locator('.ask-choice-panel'), 'choices');
      await closed('message Ask gap');
      await gap(card.locator('.ask-choice-group'), 'between');
      await closed('second message Ask gap');
      await snap('ask');
      await gap(card, 'padding');
      if (before) await checkReply(card, 'original padding regression');
      else {
        await closed('bottom padding');
        await gap(card, 'padding');
        await closed('second bottom padding');
      }
      await snap('padding');

      card = await openCard();
      await gap(card.locator('.ask-choice-panel'), 'choices'); // Light the card before testing its footer.
      await gap(card.locator('.message-reactions'), 'reactions');
      if (before) await checkReply(card, 'original footer regression');
      else await closed('footer gap');

      card = await openCard();
      const link = card.locator('.message-preview a');
      await link.evaluate(a => a.addEventListener('click', e => e.preventDefault(), { once: true }));
      await pressPointer(link, 'link');
      await closed('link');
      await press(card.locator(':scope > .message-author time'));
      const dragHeader = await page.evaluate(() => matchMedia('(min-width:761px) and (hover:hover) and (pointer:fine)').matches);
      await checkCursor('fold header', dragHeader ? 'grab' : 'pointer');
      await card.locator(':scope > .message-folded:visible').waitFor();
      await pressPointer(card.locator(':scope > .message-folded'), 'folded row');
      await card.locator('.message-preview strong').waitFor();
      await closed('fold and unfold');
      await pressPointer(card.locator('.message-preview strong'), 'formatted words');
      await checkReply(card, 'formatted words');
      await snap('text');
      if (!before) {
        const docked = card.locator(':scope > .message-fold-header');
        assert.equal(await card.getAttribute('data-card-reply'), '');
        await checkCursor('docked fold header', dragHeader ? 'grab' : 'pointer', docked);
        await checkCursor('docked author', 'pointer', docked.locator('.author-name'));
        const role = await card.getAttribute('role');
        record('docked reply role', role);
        // CardReplies can leave the outer button in place. Also check the
        // group role used by Reader.placeReply on the same docked card.
        if (role === 'button') {
          await card.evaluate(el => el.setAttribute('role', 'group'));
          try {
            await checkCursor('Reader fold header', dragHeader ? 'grab' : 'pointer', docked);
            await checkCursor('Reader author', 'pointer', docked.locator('.author-name'));
          } finally {
            await card.evaluate(el => el.setAttribute('role', 'button'));
          }
        }
      }

      const design = await dossier(designed);
      await press(design.section.locator(':scope > .stack-toggle'));
      await pressPointer(design.section.locator('[data-designed-words] strong:visible'), 'designed words');
      // The opening message already has a docked reply, so its words advance to Reader.
      if (before && phone && !await page.locator('#reader[open]').count()) {
        await press(design.section.locator('[data-designed-words] strong:visible'));
        record('original designed words', 'second tap needed');
      }
      await page.locator('#reader[open] .message-source').waitFor();
      record('designed words', 'Reader opened over docked reply');
      await snap('design');

      for (const key of ['Space', 'Enter', 'r']) {
        card = await openCard();
        await card.focus();
        await page.keyboard.press(key);
        if (before && phone && key === 'Space' && !await inline.count()) {
          // On the original build a previous tap can consume the simulated card click.
          await closed('original Space after touch');
        } else await checkReply(card, key);
      }
      card = await openCard();
      await pressPointer(card.locator(explicit), 'message Reply');
      await page.locator('#writing-body:focus').waitFor();
      record('message Reply', 'focused');
      await ready({ workspace: 'w1' });
      if (phone) { await press(page.locator('#rail-open')); await press(page.locator('#rail .ol-for-you')); }
      else await press(page.locator('.for-you-window .floating-window-title'));
      const row = page.locator('.for-you-list-row[data-dossier="' + single + '"]:visible');
      await gap(row.locator('.ask-choice-group'), 'choices', 'For you gap');
      await closed('For you gap');
      await gap(row.locator('.ask-choice-group'), 'between', 'between For you choices');
      await closed('between For you choices');
      await snap('for-you');
      await pressPointer(row.locator(explicit), 'For you Reply');
      await page.locator('#messages > [data-center-dossier][data-stack="' + single + '"] .cover-wait:focus').waitFor();
      record('For you Reply', 'target Ask focused');
      if (!before) {
        card = await openCard();
        await card.locator(explicit).press('Space');
        await page.locator('#writing-body:focus').waitFor();
        record('keyboard Reply after opening dossier', 'focused');

        // Leave another reply below the excerpt so it is not auto-expanded at the end.
        const note = async body => (await commit({ method: 'agent_message', sender: agent, topic_id: topic,
          whole_topic: true, read: true, body, post_args: { addressees: [actor], intent: 'tell',
            reply_to: multi, reply_without_quote: 'Rehearsal notes.',
            ...(body.length > 600 ? { long_reason: 'Exercise a truncated message in the browser fixture.' } : {}) } })).message_id;
        const excerpt = await note('**The rehearsal starts at noon.**\n\n' + 'Bring a copy of the schedule. '.repeat(70) + 'Meet at the west door.');
        await note('The room is booked.');
        card = await openCard(excerpt);
        const cue = card.locator(':scope > .message-preview-cue');
        await cue.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await pressPointer(cue, 'excerpt cue');
        assert.equal(await page.evaluate(() => window.gapClick), 'message-preview-cue');
        await page.locator('#reader[open] .message-source').filter({ hasText: 'Meet at the west door.' }).waitFor();
        assert.equal(await card.locator('.card-reply-composer').count(), 0);
        record('excerpt cue', 'Reader shows the end of the source without an inline reply');
        await snap('excerpt');

        const own = await commit({ method: 'agent_message', sender: 'person', topic_id: topic,
          whole_topic: true, read: true, body: 'My **workshop** notes.', post_args: { reply_to: multi } });
        card = await openCard(own.message_id);
        const words = card.locator('.message-preview strong');
        assert.equal(await card.evaluate(el => getComputedStyle(el).cursor), 'pointer');
        await snap('own');
        await pressPointer(words, 'editable words');
        await card.locator('.message-edit-field:visible').waitFor();
        record('editable words', 'author editor opened');
        await snap('edit');

        // Move the excerpt behind the earlier-messages row and expand it again.
        await card.locator('.message-edit-field:visible').press('Escape');
        for (let i = 0; i < 7; i++) await note('Rehearsal update ' + (i + 1));
        await ready({ topic, message: multi, land: 'dossier' });
        const section = page.locator('#messages > [data-center-dossier][data-stack="' + multi + '"]:visible');
        const toggle = section.locator(':scope > .stack-toggle');
        if (await toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
        await press(section.locator('.stack-earlier:visible').first());
        const earlier = section.locator('.message-card[data-earlier=true]:visible').first();
        const id = await earlier.getAttribute('data-id');
        await pressPointer(earlier.locator('.message-earlier'), 'earlier row');
        await section.locator('.message-card[data-id="' + id + '"] > .message-preview:visible').waitFor();
        record('earlier row', 'expanded');

        const human = await commit({ method: 'agent_message', sender: 'fixture-other-person', join: true, topic_id: topic,
          whole_topic: true, read: true, body: 'The keys are ready.', post_args: { divergence_reason: 'Key pickup.' } });
        await ready({ topic, message: human.message_id, land: 'dossier' });
        const person = page.locator('#messages .message-card[data-id="' + human.message_id + '"]');
        const name = person.locator(':scope > .message-author .author-name');
        // A human name opens the color picker without role=button. Light it first on touch.
        if (phone) await gap(person, 'padding', 'human card padding');
        await pressPointer(name, 'human name');
        await page.locator('.color-picker .swatch').first().waitFor();
        record('human name', 'color picker opened');
        await snap('human');
      }
      assert.deepEqual(errors, []);
      await writeFile(join(out, width + '-results.json'), JSON.stringify({ results, errors, leaving, cursors }, null, 2));
      if (!before) assert.deepEqual(cursors.filter(hit => hit.actual !== hit.expected), []);
    } catch (error) {
      await snap('fail');
      throw error;
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
