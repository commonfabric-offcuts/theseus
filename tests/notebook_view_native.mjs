import assert from 'node:assert/strict';

// A topic's page link opens the remembered view (Text on a fresh page).
// Use the sheet's own menu, including on a docked sheet without inline tools.
export const sheet = '#notebook-sheet-dialog';
export const sheetPage = sheet + ' .notebook-sheet-page:not([hidden])';
export const pageAction = key => `.message-menu-list.notebook-palette [data-notebook-action="${key}"]`;

export async function chooseSheetAction(p, until, key, press = selector => p.point(selector)) {
  const more = sheet + ' button.notebook-menu', choice = pageAction(key);
  const available = selector => p.evaluate(`(b => b && !b.disabled && b.getClientRects().length)(document.querySelector(${JSON.stringify(selector)}))`);
  await until(() => available(more), 'the Notebook sheet menu is available');
  await press(more);
  await until(() => available(choice), 'the sheet offers ' + key);
  await press(choice);
  await until(() => p.evaluate("!document.querySelector('.message-menu-list.notebook-palette')"), 'the Notebook menu closes');
}

export async function showSheetCards(p, until, press) {
  await chooseSheetAction(p, until, 'cards', press);
  assert.equal(await p.evaluate(`document.querySelector('${sheetPage} .notebook-text-panel').hidden`), true, 'Cards replaces Text');
}

// Topics always show their own resources. Workspace pages live on the
// outcome's Notebook tab, including on phones (0804ff09b).
export const knowledge = '#topic-knowledge .knowledge-resources';
export const tileFor = id => `${knowledge} a[data-page-id="${id}"]`;
export const workspaceRow = id => `#outcome-references-list .reference[data-id="${id}"]`;

async function selectTab(p, until, tab, panel) {
  await until(() => p.evaluate(`document.body.dataset.ready==='true' && document.querySelector('${tab}')?.checkVisibility()`), tab + ' is available');
  if (await p.evaluate(`document.querySelector('${tab}').getAttribute('aria-selected')!=='true'`)) {
    await p.evaluate(`document.querySelector('${tab}').scrollIntoView({block:'nearest',behavior:'instant'})`);
    await p.point(tab);
  }
  await until(() => p.evaluate(`document.querySelector('${tab}').getAttribute('aria-selected')==='true' && document.querySelector('${panel}')?.checkVisibility()`), panel + ' is visible');
}

export async function showKnowledge(p, until) {
  await selectTab(p, until, '[role=tab][aria-controls=topic-knowledge]', knowledge);
  assert.equal(await p.evaluate("document.querySelectorAll('#things .things-scope').length"),0,'topic Knowledge has fixed scope');
}

export async function showWorkspace(p, until) {
  if (await p.evaluate("matchMedia('(min-width:1100px)').matches")) {
    await until(() => p.evaluate("document.body.dataset.ready==='true' && document.querySelector('#outcome-references')?.checkVisibility()"), 'workspace Notebook beside topics');
  } else await selectTab(p, until, '#outcome-tab-notes', '#outcome-references');
}

export async function revealTile(p, until, id) {
  await showKnowledge(p, until);
  const selector = tileFor(id);
  const more = knowledge + ' .knowledge-resource-more[aria-expanded=false]';
  await until(() => p.evaluate(`document.querySelector('${selector}')?.checkVisibility() || document.querySelector('${more}')?.checkVisibility()`),'the page or more resources appear');
  if (!await p.evaluate(`document.querySelector('${selector}')?.checkVisibility()`)) {
    await p.evaluate(`document.querySelector('${more}').scrollIntoView({block:'center',behavior:'instant'})`);
    await p.point(more);
  }
  await until(() => p.evaluate(`document.querySelector('${selector}')?.checkVisibility()`),'the topic lists its Notebook page');
  return selector;
}

export async function showFeed(p, until) {
  await until(() => p.evaluate("document.body.dataset.ready==='true'"), 'topic ready');
  if (await p.evaluate("document.body.hasAttribute('data-topic-knowledge')")) {
    await selectTab(p, until, '[role=tab][aria-controls=messages]', '#messages');
  }
}

export const notebookRail = '#things .things-sec[data-key="notebook"]';
export const topicRow = id => `${notebookRail} a[data-page-id="${id}"]`;

export async function showTopicRail(p, until) {
  await showFeed(p, until);
  if (await p.evaluate("!matchMedia('(min-width:1181px)').matches && !document.documentElement.hasAttribute('data-things-open')")) {
    await until(() => p.evaluate("document.querySelector('#things-open')?.checkVisibility()"), 'the topic rail control shows');
    await p.point('#things-open');
  }
  await until(() => p.evaluate(`document.querySelector('${notebookRail}')?.checkVisibility()`), 'the topic rail lists its Notebook');
  if (!await p.evaluate(`document.querySelector('${notebookRail}').open`)) await p.point(notebookRail + ' > summary');
  assert.equal(await p.evaluate("document.querySelectorAll('#things .things-scope').length"), 0, 'the rail is scoped to the topic');
}
