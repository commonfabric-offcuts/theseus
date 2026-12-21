import assert from 'node:assert/strict';

// The regular topic opener consumes the message address as soon as it
// resolves the source. Watch the move before sending, then check its UI.
export function watchPencilLanding(page) {
  let route;
  const moved = page.waitForURL(url => {
    const params = url.searchParams;
    if (params.get('land') !== 'dossier' || !params.has('topic') || !params.has('message')) return false;
    route = url;
    return true;
  });
  return async () => {
    await moved;
    await page.locator('#new-message-sheet[open]').waitFor({ state: 'detached' });
    await page.locator('body[data-ready=true]').waitFor();
    const id = route.searchParams.get('message');
    const root = page.locator('#messages .message-card[data-id="' + id + '"]');
    await root.waitFor();
    const reply = page.locator('#reply-' + id + '-writing-body:visible:not([readonly]):enabled');
    await reply.waitFor();
    const bounds = await root.boundingBox();
    assert.ok(bounds && bounds.y + bounds.height > 0 && bounds.y < page.viewportSize().height, 'new root is in view');
    return { route, id, root, reply };
  };
}
