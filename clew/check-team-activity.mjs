// Exercise the real roster, calendar batches, chart and Retry on the Team fixture.
import assert from 'node:assert/strict';

export async function checkTeamActivity(page, origin, instance, agents, press, capture) {
  const phone = page.viewportSize().width === 390;
  const find = css => page.locator('#clew-team-cards ' + css);
  const rows = find('.agent-wheelhouse-row');
  const retry = find('[aria-label="Retry reading team activity"]');
  const grid = find('.team-grid:not(.team-candidates)');
  const gridTop = () => grid.evaluate(el => el.getBoundingClientRect().top);
  const settle = () => page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const cards = page.locator('#team-list a[href*="view=agents"]:visible');
  await cards.waitFor();

  // Refuse the first roster read. Hold the chart until the cards paint,
  // then refuse all its batches so Retry must recover the full team.
  let rosters = 0, release, recovered = false;
  const pending = new Promise(resolve => { release = resolve; });
  const refused = [], loaded = [];
  await page.route(origin + '/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name === 'workspace_team_card_calendar') {
      if (recovered) {
        loaded.push(...args.actor_ids);
        return route.continue();
      }
      await pending;
      refused.push(...args.actor_ids);
    } else if (name !== 'workspace_team' || ++rosters !== 1) return route.continue();
    return route.fulfill({ status: 503,
      json: { instance_id: instance, error: { code: 'DATABASE_BUSY', message: 'Temporary refusal' } } });
  });
  let top;
  try {
    await press(cards);
    await grid.locator('.team-agent-card').first().waitFor();
    await rows.first().waitFor();
    await settle();
    top = await gridTop();
    assert.equal(await rows.count(), agents);
    assert.equal(await find('.agent-wheelhouse-bars[data-unread]').count(), agents);
  } finally { release(); }

  await retry.waitFor();
  await assertEventuallyRefused();
  await settle();
  const failedTop = await gridTop();
  recovered = true;
  await press(retry);
  await page.waitForFunction(count =>
    document.querySelectorAll('#clew-team-cards .agent-wheelhouse-hour:not([data-unread-hour])').length === count * 12, agents);
  await retry.waitFor({ state: 'hidden' });
  await settle();
  assert.equal(rosters, 2);
  assert.equal(new Set(refused).size, agents);
  assert.deepEqual(loaded.sort(), refused.sort());
  assert.match(await find('.agent-wheelhouse-counts').textContent(), new RegExp('^' + agents + ' agent'));
  assert.equal(await find('.agent-wheelhouse-row:visible').count(), phone ? Math.min(6, agents) : agents);
  const layout = await grid.evaluate(grid => {
    const rect = css => document.querySelector('#clew-team-cards ' + css).getBoundingClientRect();
    const team = document.querySelector('#team-list');
    const summary = rect('.agent-wheelhouse-summary'), chart = rect('.agent-wheelhouse-rows');
    return { scroll: team.scrollTop, counts: summary.top, chart: chart.top, end: chart.bottom,
      first: grid.getBoundingClientRect().top, last: grid.getBoundingClientRect().bottom,
      outputs: rect('.agent-wheelhouse-outputs').top, height: innerHeight, fits: team.scrollWidth <= team.clientWidth };
  });
  assert(layout.scroll === 0 && layout.counts >= 0 && layout.counts < layout.chart &&
    layout.end <= layout.height && layout.end <= layout.first && layout.outputs >= layout.last && layout.fits,
    JSON.stringify(layout));
  assert(Math.abs(top - layout.first) < 1 && Math.abs(top - failedTop) < 1,
    'A card moved during a read or Retry ' + JSON.stringify({ top, failedTop, layout }));
  const active = find('.agent-wheelhouse-hour:not([data-zero])');
  assert.equal(await active.count(), agents);
  const hour = agents === 1 ? active.first() : find('.agent-wheelhouse-hour:not([data-zero], [data-now]):visible').first();
  assert(await hour.evaluate(el => el.querySelector('.agent-wheelhouse-bar').getBoundingClientRect().height > 2));
  if (phone) {
    assert(await grid.locator('.agent-card-gear').first().evaluate(button => {
      const { left, top, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    }), 'The first Setup control is obscured');
  }
  await capture('activity-' + agents);
  if (phone) await hour.tap();
  else await hour.hover();
  const tip = find('.agent-wheelhouse-tip');
  await tip.waitFor();
  assert.match(await tip.textContent(), /1 act · .+/);
  const show = page.getByRole('button', { name: 'Show all', exact: true });
  if (phone && agents > 6) {
    assert.equal(await show.getAttribute('aria-expanded'), 'false');
    const requests = loaded.length;
    await show.tap();
    assert.equal(await find('.agent-wheelhouse-row:visible').count(), agents);
    const less = page.getByRole('button', { name: 'Show less', exact: true });
    assert.equal(await less.getAttribute('aria-expanded'), 'true');
    await less.tap();
    assert.equal(await find('.agent-wheelhouse-row:visible').count(), 6);
    assert.equal(loaded.length, requests);
  } else assert.equal(await show.count(), 0);
  console.log(JSON.stringify({ engine: page.context().browser().browserType().name(),
    width: page.viewportSize().width, agents, rosters, refused, loaded, top, failedTop, layout }));

  async function assertEventuallyRefused() {
    for (let i = 0; i < 150 && refused.length < agents; i++) await page.waitForTimeout(40);
    assert.equal(refused.length, agents);
  }
}

// Hold the List read across pointerdown and pointerup on Cards. Pressing
// the reserved Add slot before the read completes must do nothing.
export async function checkTeamButtons(page, origin, press, capture) {
  const bar = page.locator('#team-list .team-bar');
  const add = bar.locator('[aria-controls="team-picker"]');
  const cards = bar.locator('a[href*="view=agents"]');
  const positions = () => bar.locator('.team-actions > *').evaluateAll(controls =>
    controls.map(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y, width, height];
    }));
  const center = ([x, y, w, h]) => [x + w / 2, y + h / 2];
  let release, held = false;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route(origin + '/api/view', async route => {
    if (!held && route.request().postDataJSON().name === 'topic') {
      held = true;
      await pending;
    }
    return route.continue();
  });
  try {
    const started = page.waitForRequest(req =>
      req.url() === origin + '/api/view' && req.postDataJSON().name === 'topic');
    await press(page.locator('.open-team:visible'));
    await started;
    await cards.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await capture('team-loading');
    const before = await positions();
    assert(await add.isHidden());
    if (before[2][2]) {
      const pointer = page.viewportSize().width === 390 ? page.touchscreen : page.mouse;
      if (pointer === page.touchscreen) await pointer.tap(...center(before[2]));
      else await pointer.click(...center(before[2]));
      assert(await page.locator('#team-picker').isHidden());
    }
    await page.mouse.move(...center(before[1]));
    await page.mouse.down();
    release();
    await add.waitFor();
    const after = await positions();
    await page.mouse.up();
    assert.deepEqual(after, before, 'List or Cards moved as Add appeared');
    assert(held);
    await page.locator('#clew-team-cards .team-agent-card').first().waitFor();
    assert(await page.locator('#team-picker').isHidden());
    console.log(JSON.stringify({ engine: page.context().browser().browserType().name(),
      width: page.viewportSize().width, before, after, opened: true }));
  } finally { release(); }
}
