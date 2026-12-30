import { authorityPair } from './creation.mjs';
import { bindingOf } from './freshness.mjs';

const choices = ['automatic', 'calendar', 'list'];
const valid = value => choices.includes(value?.view) && Number.isSafeInteger(value.revision) && value.revision >= 0;

export function dossierRailSetting({ doc, shell, bootstrap, current, waitForPeople, authority, send, refresh, changed, operationId }) {
  const initial = bootstrap.dossier_rail_view;
  if (bootstrap.actor_kind !== 'human' || !valid(initial)) return null;
  // A topic's bootstrap can start before an earlier save settles. Keep its
  // confirmed revision and outstanding operation across moves by this reader.
  const key = JSON.stringify(bindingOf(bootstrap));
  if (shell.railView?.key !== key || initial.revision > shell.railView.value.revision) {
    shell.railView = { key, value: initial };
  }
  const state = shell.railView;
  let shown = state.value.view;
  const row = doc.querySelector('#settings-dialog [data-pref="dossierRailView"]');
  const group = doc.createElement('span'), status = doc.createElement('span');
  group.className = 'look-switch';
  group.dataset.switch = 'dossierRailView';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Dossiers view');
  group.setAttribute('aria-describedby', 'pref-dossierRailView');
  status.id = 'status-dossierRailView';
  status.setAttribute('role', 'status');
  status.textContent = 'Could not confirm this setting. Try again.';
  const mounted = () => state.notify === notify && state === shell.railView;
  function paint() {
    for (const button of group.children) {
      button.setAttribute('aria-pressed', String(button.dataset.value === state.value.view));
      button.disabled = Boolean(state.saving);
    }
    status.hidden = !state.failed;
    if (shown !== state.value.view) {
      shown = state.value.view;
      changed(shown);
    }
  }
  function notify() {
    if (current()) paint();
    else waitForPeople().then(() => {
      if (mounted() && current()) paint();
    }, () => {}); // Signed out.
  }
  function learn(next) {
    if (!valid(next) || next.revision <= state.value.revision) return;
    state.value = { view: next.view, revision: next.revision };
    state.pending = null;
    state.failed = false;
    state.notify?.();
  }
  async function choose(view) {
    if (!mounted() || !current() || state.saving || state.value.view === view) return;
    const pin = authorityPair(authority()), pending = state.pending;
    // Reuse an unconfirmed attempt only for the same choice and authority.
    if (pending?.args.view !== view || pending.expected.authority.authority_id !== pin.authority_id ||
        pending.expected.authority.authority_epoch !== pin.authority_epoch) {
      state.pending = { v: 1, instance_id: bootstrap.instance_id, operation_id: operationId(),
        kind: 'dossier_rail_view.set', target: {}, args: { view },
        expected: { authority: pin, rail_view_revision: state.value.revision } };
    }
    const request = state.pending;
    state.saving = true;
    state.failed = false;
    paint();
    function accept(receipt) {
      if (state.pending !== request || receipt?.recorded !== true || receipt.kind !== request.kind ||
          receipt.instance_id !== request.instance_id || receipt.operation_id !== request.operation_id) return;
      if (receipt.status === 'rejected') state.pending = null;
      const result = receipt.result;
      if (receipt.status !== 'committed' || receipt.error || !valid(result) || result.changed !== true ||
          result.view !== view || result.revision !== request.expected.rail_view_revision + 1) return;
      learn(result);
    }
    try {
      let receipt;
      try { receipt = await send(request, { onChecked: accept }); }
      catch (error) { receipt = error?.details; }
      accept(receipt);
      if (state.value.view !== view) {
        // A competing device can win the revision, or the reply can be lost.
        try { learn(await state.refresh?.()); } catch { /* Keep the last confirmed choice. */ }
        state.failed = state.value.view !== view;
      }
    } finally {
      state.saving = false;
      state.notify?.();
    }
  }
  for (const view of choices) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.dataset.value = view;
    button.textContent = view[0].toUpperCase() + view.slice(1);
    button.onclick = () => choose(view);
    group.append(button);
  }
  state.notify = notify;
  state.refresh = refresh;
  paint();
  row.append(group, status);
  return {
    get view() { return state.value.view; },
    dispose() {
      if (state.notify === notify) state.notify = state.refresh = null;
      group.remove();
      status.remove();
    },
  };
}
