const views = ['cards', 'chat'];
const counts = [5, 7, 15, 30];

// Bootstrap and the topic read can arrive in either order. Resolve following
// fields with the newest confirmed Settings, even on a late page or receipt.
export function learnDefaults(paging, value, settings) {
  const previous = paging.preferences;
  if (!value || !views.includes(value.default_view) || !counts.includes(value.reply_count) ||
      !Number.isSafeInteger(value.default_revision) ||
      value.default_revision < (previous?.default_revision ?? 0)) return false;
  const { default_view, default_revision, reply_count, dossier_overrides } = value;
  paging.preferences = { default_view, default_revision, reply_count };
  if (dossier_overrides) {
    paging.preferences.dossier_overrides = dossier_overrides;
    let latest = value.dossier_settings;
    for (const next of [settings, previous?.dossier_settings])
      if (validSettings(next) && next.revision > (latest?.revision ?? -1)) latest = next;
    if (applyReadingSettings(paging, latest)) return true;
  }
  paging.chatFill?.changed();
  return true;
}

export function defaultChoices({ default_view, reply_count, dossier_overrides, dossier_settings }, save) {
  const choose = (field, choice, effective) => {
    const follows = choice === dossier_settings?.[field];
    if (choice !== effective || (follows && dossier_overrides?.[field] != null))
      save({ [field]: follows ? null : choice });
  };
  return [
    ...views.map(view => ({ key: 'new-' + view, label: view === 'chat' ? 'New dossiers as Chat' : 'New dossiers as Cards',
      glyph: view === 'chat' ? 'conversation' : 'stack', checked: view === default_view,
      act: () => choose('view', view, default_view) })),
    ...counts.map(count => ({ key: 'recent-' + count, label: 'Show ' + count + ' recent replies in Chat',
      glyph: 'latest', checked: count === reply_count, act: () => choose('count', count, reply_count) })),
  ];
}

// Retain an unanswered operation for a retry of the same choice. A different
// choice still competes at the original revision, so it cannot overwrite a
// commitment whose receipt we lost.
export function defaultRequest(paging, args, instance_id, { authority_id, authority_epoch }, operationId) {
  const { default_revision } = paging.preferences;
  const last = paging.pendingDefault;
  if (last?.expected.default_revision === default_revision && last.args.view === args.view &&
      last.args.count === args.count && last.expected.authority.authority_id === authority_id &&
      last.expected.authority.authority_epoch === authority_epoch) return last;
  return paging.pendingDefault = {
    v: 1, instance_id, operation_id: operationId(), kind: 'dossier_defaults.set',
    target: { topic_id: paging.topicId }, args, expected: { default_revision, authority: { authority_id, authority_epoch } },
  };
}

export function matchesDefault(value, args, settings) {
  // A reread can show the requested effective value while the old explicit
  // override is still present. Confirm the actual choice when available.
  const overrides = value.dossier_overrides;
  return Object.keys(args).every(field => {
    if (overrides && overrides[field] !== args[field]) return false;
    const effective = field === 'view' ? value.default_view : value.reply_count;
    return effective === (args[field] ?? settings?.[field]);
  });
}

export function receiveDefault(paging, request, receipt, settings) {
  if (request !== paging.pendingDefault || receipt?.instance_id !== request.instance_id ||
      receipt.operation_id !== request.operation_id || receipt.kind !== request.kind ||
      receipt.recorded !== true || !['committed', 'rejected'].includes(receipt.status)) return false;
  const result = receipt.result;
  if (receipt.status === 'rejected') { paging.pendingDefault = null; return false; }
  if (!result || result.default_revision !== request.expected.default_revision + Number(result.changed) ||
      !matchesDefault(result, request.args, settings)) return false;
  const prefs = paging.preferences;
  const effective = prefs.dossier_overrides ? { ...result, dossier_settings: prefs.dossier_settings,
    dossier_overrides: { ...prefs.dossier_overrides, ...request.args } } : result;
  if (!learnDefaults(paging, effective, settings)) return false;
  paging.pendingDefault = null;
  return true;
}

function validSettings(value) {
  return value && Number.isSafeInteger(value.revision) && value.revision >= 0 &&
    views.includes(value.view) && counts.includes(value.count);
}

// The menu shows effective choices, including an override that now coincides
// with Settings. Picking the Settings value again clears just that override.
export function applyReadingSettings(paging, settings) {
  const prefs = paging?.preferences;
  if (!prefs?.dossier_overrides || !validSettings(settings) || prefs.dossier_settings?.revision >= settings.revision) return;
  const { view, count } = prefs.dossier_overrides;
  paging.preferences = { ...prefs, dossier_settings: settings,
    default_view: view ?? settings.view, reply_count: count ?? settings.count };
  if (prefs.reply_count !== paging.preferences.reply_count) {
    paging.chatFill?.changed();
    return true;
  }
  return false;
}

export function settingsRequest(last, settings, args, instance_id, { authority_id, authority_epoch }, operationId) {
  const expected = last?.expected;
  if (expected?.settings_revision === settings.revision && last.instance_id === instance_id &&
      expected.authority.authority_id === authority_id && expected.authority.authority_epoch === authority_epoch &&
      last.args.view === args.view && last.args.count === args.count) return last;
  return { v: 1, instance_id, operation_id: operationId(), kind: 'dossier_settings.set', target: {}, args,
    expected: { settings_revision: settings.revision, authority: { authority_id, authority_epoch } } };
}

// Only Core snapshots and an exact command receipt may change the selected
// buttons. In particular, a lost response must not silently invert a choice.
export function readingSettings({ doc, bootstrap, current, authority, send, refresh, changed, operationId }) {
  let value = bootstrap.dossier_settings, pending, saving = false, closed = false;
  if (!validSettings(value)) return null;
  const buttons = [], groups = [];
  const active = () => !closed && current();
  const paint = () => {
    for (const { button, field, choice } of buttons) {
      button.setAttribute('aria-pressed', String(value[field] === choice));
      button.disabled = saving;
    }
  };
  const learn = next => {
    if (!active() || !validSettings(next) || next.revision <= value.revision) return;
    value = { revision: next.revision, view: next.view, count: next.count };
    paint();
    changed(value);
  };
  async function save(field, choice, notice) {
    if (!active() || saving || value[field] === choice) return;
    const request = pending = settingsRequest(pending, value, { [field]: choice }, bootstrap.instance_id, authority(), operationId);
    saving = true;
    notice.hidden = true;
    notice.textContent = '';
    paint();
    // Check again may confirm a write after the original call has unwound.
    function accept(receipt) {
      if (!active() || pending !== request || receipt?.recorded !== true ||
          receipt.operation_id !== request.operation_id || receipt.instance_id !== request.instance_id ||
          receipt.kind !== request.kind) return false;
      if (receipt.status === 'rejected') pending = null;
      const result = receipt.result;
      if (receipt.status !== 'committed' || receipt.error || !validSettings(result) || result[field] !== choice ||
          result.revision !== request.expected.settings_revision + Number(result.changed)) return false;
      pending = null;
      notice.hidden = true;
      learn(result);
      return true;
    }
    try {
      let receipt;
      try { receipt = await send(request, { onChecked: accept }); }
      catch (error) { receipt = error?.details; }
      if (!active() || accept(receipt)) return;
      // Reconcile a competing device or an unknown result. Keep the operation
      // ID on an ambiguous retry at the same revision.
      try { learn(await refresh()); } catch { /* keep the last confirmed choices */ }
      if (active() && value[field] !== choice) {
        notice.hidden = false;
        notice.textContent = 'Could not confirm this setting. Try again.';
      }
    } finally {
      saving = false;
      if (!closed) paint();
    }
  }
  for (const [name, field, choices] of [['newDossiers', 'view', views], ['chatReplies', 'count', counts]]) {
    const row = doc.querySelector('#settings-dialog [data-pref="' + name + '"]');
    const group = doc.createElement('span'), notice = doc.createElement('span');
    group.className = 'look-switch';
    group.dataset.switch = name;
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', row.querySelector('strong').textContent);
    group.setAttribute('aria-describedby', 'pref-' + name);
    notice.id = 'status-' + name;
    notice.setAttribute('role', 'status');
    notice.hidden = true;
    for (const choice of choices) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.dataset.value = String(choice);
      button.textContent = field === 'view' ? choice === 'chat' ? 'Chat' : 'Cards' : String(choice);
      button.onclick = () => save(field, choice, notice);
      buttons.push({ button, field, choice });
      group.append(button);
    }
    groups.push(group, notice);
    row.append(group, notice);
  }
  paint();
  return { get value() { return value; }, observe: learn, dispose() { closed = true; groups.forEach(element => element.remove()); } };
}
