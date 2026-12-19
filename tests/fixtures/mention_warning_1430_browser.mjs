import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';

// Run with reply_mentions_972_native.mjs OUT '^1430-' in either engine.
export async function mentionWarnings({ browser, control, facts, openComposer, evidence, results, filter, retainChildren }) {
  const cases = [];
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) for (const surface of ['topic', 'reader', 'inline']) {
    const key = `1430-${width}-${look}-${surface}`;
    if (filter.test(key)) cases.push({ width, look, surface, key });
  }
  if (!cases.length) return;
  // The preceding duplicate-name case also renames the person outside
  // the topic. Directory-wide labels depend on that person's name too.
  const outside = 'p-' + '0'.repeat(32), cynthia = 'p-' + '1'.repeat(32), twin = 'p-' + '2'.repeat(32);
  for (const [actor_id, name] of [[outside, 'Avery'], [cynthia, 'Cynthia'], [twin, 'Twin'], ['fixture-other-person', 'tWin'],
    ['fixture-outside-agent', 'Outside Guide'], ['fixture-planning-agent', 'Planning Guide']]) {
    await control({ method: 'actor_name', actor_id, name });
  }
  const post = async (sender, key) => {
    const made = await control({ method: 'agent_message', sender, operation_id: 'mention-' + key,
      member: true, join: true, whole_topic: true, post_args: { divergence_reason: 'Isolated mention check' },
      body: 'Please review the notes for today.' });
    assert.equal(made.status, 'committed');
    return made.result.message_id;
  };
  await post(cynthia, '1430-cynthia');
  await post(twin, '1430-twin');
  for (const { key, width, look, surface } of cases) {
    const parent = await post(facts.agent, key);
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: look === 'black' ? 'dark' : 'light' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage(), result = { key, errors: [] };
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => result.errors.push(error.message));
    try {
      await page.goto(facts.origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const { field } = await openComposer(page, surface, parent);
      const list = page.getByRole('listbox', { name: 'People to mention' });
      const issue = field.locator('..').locator('.mention-issue');
      const warning = async () => await issue.isVisible() ? issue.locator('span').innerText() : '';
      const offered = async (name, actor) => {
        const row = list.getByRole('option', { name: '@' + name, exact: true });
        await row.waitFor();
        assert.equal(await row.innerText(), '@' + name);
        assert.equal(await row.getAttribute('data-actor-id'), actor);
        return row;
      };
      await field.fill('');
      await field.pressSequentially('@fix');
      await offered('Mention Guide', facts.agent);
      result.handle = await warning();
      await page.screenshot({ path: `${evidence}/${key}-handle.png` });
      await field.press('Escape');
      assert.equal(await warning(), '@fix isn’t anyone in this topic.');
      await field.fill('');
      await field.pressSequentially('@cy');
      await offered('Cynthia', cynthia);
      result.person = await warning();
      await page.screenshot({ path: `${evidence}/${key}-person.png` });
      await field.evaluate(el => el.setSelectionRange(0, 0));
      await issue.waitFor();
      assert.equal(await warning(), '@cy isn’t anyone in this topic.');
      for (let i = 0; i < 3; ++i) await field.press('ArrowRight');
      const selected = await offered('Cynthia', cynthia);
      assert.equal(await selected.getAttribute('aria-selected'), 'true');
      await field.press('Tab');
      assert.equal(await field.inputValue(), '@Cynthia ');
      assert.equal(await warning(), '');
      await field.fill('@cy @cy');
      await offered('Cynthia', cynthia);
      assert.equal(await warning(), '@cy isn’t anyone in this topic.');
      await field.fill('@no-such-person');
      assert.equal(await list.isVisible(), false);
      assert.equal(await warning(), '@no-such-person isn’t anyone in this topic.');
      await page.screenshot({ path: `${evidence}/${key}-unmatched.png` });
      await field.fill('@Twin ');
      assert.equal(await warning(), 'More than one person matches @Twin.');
      await issue.getByRole('button', { name: 'Choose…' }).click();
      await page.locator(`button.choice-chip[data-name="${twin}"]:visible`).click();
      await issue.waitFor({ state: 'hidden' });
      const prefix = (await field.getAttribute('id')).slice(0, -'writing-body'.length);
      const done = page.locator('#' + prefix + 'recipient-done');
      if (await done.isVisible()) await done.click();
      await page.locator('#' + prefix + 'who-done').click();

      // Keep focus on the query through keyboard Send. Observe the warning
      // before the successful send resets the field or removes the reply.
      await field.fill('@cy');
      await offered('Cynthia', cynthia);
      result.beforeSend = await warning();
      await issue.evaluate(node => {
        window.revealedOnSend = !node.hidden;
        new MutationObserver(records => {
          if (records.some(record => record.oldValue !== null)) window.revealedOnSend = true;
        }).observe(node, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });
      });
      const receipt = page.waitForResponse(response => {
        try { return response.request().postDataJSON()?.kind === 'message.send'; } catch { return false; }
      });
      await field.press('Meta+Enter');
      const sent = await (await receipt).json();
      assert.equal(sent.status, 'committed');
      result.sendWarning = await page.evaluate(() => window.revealedOnSend);
      assert.equal(result.sendWarning, true);
      const source = await control({ method: 'agent_view', actor: facts.actor, name: 'source',
        args: { source_ref: { kind: 'message', id: sent.result.message_id } } });
      assert.equal(source.body, '@cy');
      result.to = source.addressees.map(actor => typeof actor === 'string' ? actor : actor.actor_id);
      assert.deepEqual(result.to, [twin], 'the explicit choice replaces the offered reply recipient');
      assert.deepEqual(result.errors, []);
      assert.deepEqual([result.handle, result.person, result.beforeSend], ['', '', '']);
      result.pass = true;
    } catch (error) {
      result.error = error.stack;
      await page.screenshot({ path: `${evidence}/${key}-failure.png` });
      await writeFile(`${evidence}/${key}-failure.html`, await page.content());
    } finally {
      results.push(result);
      retainChildren();
      await context.close();
      await writeFile(`${evidence}/observations.json`, JSON.stringify(results, null, 2));
    }
  }
}
