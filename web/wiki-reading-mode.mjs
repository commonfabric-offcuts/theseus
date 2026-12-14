import { attemptOf } from './api.mjs';

const modes = [
  ['off', 'Off', name => `${name} doesn’t follow this topic.`],
  ['nightly', 'Nightly', name => `One review a night in “${name} · tonight”.`],
  ['live', 'As it happens', name => `${name} follows the topic as messages arrive.`],
];

export async function wikiSettingReceipt(send, request) {
  const { wikiReceipt } = await import('./wiki-new-page.mjs');
  return wikiReceipt(async command => {
    try { return await send(command); }
    catch (error) {
      const result = attemptOf(error)?.details;
      if (result?.recorded && result.operation_id === command.operation_id) return result;
      throw error;
    }
  }, request);
}

export async function showWikiReadingMode(host, topicId, controls, changed) {
  const { current, read, envelope, send, pendingActions } = controls;
  const doc = host.ownerDocument;
  const heading = doc.createElement('h3');
  heading.textContent = 'Wiki reading mode';
  heading.tabIndex = -1;
  const status = doc.createElement('p');
  status.className = 'notice quiet';
  status.setAttribute('role', 'status');
  const select = doc.createElement('select');
  select.setAttribute('aria-label', 'Keeper');
  const buttons = doc.createElement('div');
  buttons.className = 'state-chips';
  buttons.setAttribute('role', 'group');
  host.replaceChildren(heading, select, buttons, status);
  select.hidden = true;
  heading.focus();
  const binding = envelope({ expected: {} });
  const setupKey = JSON.stringify(['wiki-reading', binding.instance_id, binding.expected.authority, topicId]);
  let keepers, choice, version, busy = false, reading = 0;

  async function load() {
    const serial = ++reading;
    const keeper = keepers.find(({ id }) => id === select.value);
    heading.textContent = `${keeper.name} reads this topic`;
    buttons.replaceChildren();
    status.textContent = 'Reading mode…';
    try {
      const data = await read('knowledge_reading_mode', { topic_id: topicId, keeper_id: keeper.id });
      if (!current() || serial !== reading) return;
      if (data.topic_id !== topicId || data.keeper_id !== keeper.id) throw Error('Couldn’t confirm the reading mode.');
      choice = data.mode;
      version = data.topic_revision;
      paint(keeper);
    } catch (error) {
      if (current() && serial === reading) return status.textContent = error.message;
    }
  }

  function paint(keeper) {
    const pending = pendingActions.get(setupKey);
    select.disabled = busy || Boolean(pending);
    buttons.setAttribute('aria-label', heading.textContent);
    const controls = modes.map(([mode, label]) => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'choice-chip';
      button.textContent = pending?.args.mode === mode && !busy ? `Retry ${label}` : label;
      button.setAttribute('aria-pressed', String(choice === mode));
      button.disabled = busy || Boolean(pending && pending.args.mode !== mode);
      button.onclick = () => save(keeper, mode);
      return button;
    });
    buttons.replaceChildren(...controls);
    if (!busy && !pending) status.textContent = modes.find(([mode]) => mode === choice)[2](keeper.name);
  }

  async function save(keeper, mode) {
    if (!current() || busy) return;
    const pending = pendingActions.get(setupKey);
    if (!pending && mode === choice) return;
    const request = pending ?? envelope({
      operation_id: crypto.randomUUID(), kind: 'wiki.reading_mode_set', target: { topic_id: topicId },
      expected: { topic_revision: version }, args: { keeper_id: keeper.id, mode },
    });
    pendingActions.set(setupKey, request);
    busy = true;
    paint(keeper);
    status.textContent = 'Saving reading mode…';
    let issue = '';
    try {
      const result = await wikiSettingReceipt(send, request);
      if (result.topic_id !== topicId || result.keeper_id !== keeper.id || result.mode !== mode) {
        throw Error('Couldn’t confirm the saved reading mode.');
      }
      pendingActions.delete(setupKey);
      if (result.topic_revision >= version) {
        choice = result.mode;
        version = result.topic_revision;
      }
      if (current()) {
        if (pending) issue = await load();
        changed();
      }
    } catch (error) {
      if (error.recorded) pendingActions.delete(setupKey);
      if (current()) {
        if (error.recorded) await load();
        issue = error.message;
      }
    } finally {
      busy = false;
      if (current()) {
        paint(keeper);
        if (issue) status.textContent = issue;
        [...buttons.children].find(button => button.getAttribute('aria-pressed') === 'true')?.focus();
      }
    }
  }

  status.textContent = 'Finding Wiki keepers…';
  try {
    const setup = await read('knowledge_wiki_setup', { topic_id: topicId });
    if (!current()) return;
    if (setup.topic_id !== topicId || !setup.can_create) throw Error('You can no longer change this reading mode.');
    keepers = setup.keepers;
    if (!keepers.length) { status.textContent = 'No Wiki keeper is available in this outcome.'; return; }
    for (const keeper of keepers) select.add(new Option(keeper.name, keeper.id));
    select.hidden = keepers.length === 1;
    const pending = pendingActions.get(setupKey);
    if (pending && keepers.some(keeper => keeper.id === pending.args.keeper_id)) select.value = pending.args.keeper_id;
    else if (pending) pendingActions.delete(setupKey);
    select.onchange = load;
    await load();
  } catch (error) {
    if (current()) status.textContent = error.message;
  }
}
