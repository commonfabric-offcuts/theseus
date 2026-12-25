// The picker receives labels only for the direct setter. Commands carry exact
// destination IDs, never display text or a client assertion of permission.
const date = ms => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const matches = (a, b) => a.channel === b.channel && a.to === b.to;

export function selectedRoutes(action) {
  const previous = action.schedule?.standing?.scope ?? action.last_destinations ?? [];
  return action.send_destinations?.filter(row => previous.some(dest => matches(dest, row)));
}

export function needsRoutes(state) {
  return !state.confirm && state.preset !== 'once' && Array.isArray(state.routes);
}

export function approvalNote({ action, state, note, destinations, node, button, owner, askAgain, changed }) {
  const plan = action.schedule;
  destinations.replaceChildren();
  note.replaceChildren();
  if (owner) {
    note.append('Only ' + owner + ' can change this');
    return;
  }
  if (state.confirm) {
    if (plan?.confirmation_reset) note.append('Asking again: the action changed');
    return;
  }
  if (!needsRoutes(state)) {
    if (action.risky) note.append('Runs without asking · ' + action.risky);
    return;
  }
  const selected = state.routes;
  const choices = action.send_destinations.filter(row => !selected.some(dest => matches(row, dest)));
  const approved = plan?.standing;
  if (approved) {
    const same = approved.scope.length === selected.length && selected.every(row => approved.scope.some(d => matches(d, row)));
    note.append(same ? 'Runs without asking · sends to ' + selected.map(r => r.label).join(', ') +
      ' · you approved ' + date(approved.at_ms) + ' · ' : 'Saving a different list restores asking · ',
      button('Ask again', askAgain));
  } else note.append(selected.length ? 'Runs without asking · ' + action.risky : 'Runs without asking. Each send still needs approval.');
  destinations.append(node('span', 'cover-send-label', 'Sends to'));
  for (const row of selected) {
    const chip = button(row.label + ' · iMessage ×', () => {
      state.routes = selected.filter(other => other !== row);
      changed();
      destinations.querySelector('select')?.focus();
    });
    chip.className = 'cover-send-chip';
    chip.setAttribute('aria-label', 'Remove ' + row.label + ' · iMessage');
    destinations.append(chip);
  }
  if (!action.send_destinations.length) {
    destinations.append(node('span', '', 'No approved destinations available.'));
  } else if (choices.length) {
    const select = node('select', 'cover-send-add');
    select.setAttribute('aria-label', 'Add approved destination');
    const prompt = node('option', '', '+ Add');
    prompt.value = '';
    prompt.disabled = true;
    prompt.selected = true;
    select.append(prompt);
    choices.forEach((row, index) => {
      const option = node('option', '', row.label + ' · iMessage');
      option.value = String(index);
      select.append(option);
    });
    select.onchange = () => {
      const row = choices[select.value];
      if (!row) return;
      state.routes = [...selected, row];
      changed();
      destinations.querySelector('button:last-of-type')?.focus();
    };
    destinations.append(select);
  }
}

export function approvalLine(doc, row) {
  const line = doc.createElement('div'), revoke = doc.createElement('button'), status = doc.createElement('span');
  line.className = 'cover-approval';
  status.setAttribute('role', 'status');
  revoke.type = 'button';
  let stamp, request, busy;
  return (action, ctx, services, revision, writable) => {
    const plan = action.schedule, approval = plan?.standing;
    if (!approval) { stamp = request = null; line.remove(); return; }
    const enabled = writable() && plan.set_by === ctx.viewer && approval.by === ctx.viewer;
    const next = JSON.stringify([ctx.rootId, action.id, revision, approval, plan.approval_revision, enabled,
      ctx.nameOf(approval.by)]);
    if (stamp === next) return;
    stamp = next;
    request = null;
    busy = revoke.disabled = false;
    status.textContent = '';
    revoke.textContent = 'Revoke';
    revoke.setAttribute('aria-label', 'Revoke approval for ' + action.text);
    const name = ctx.nameOf(approval.by);
    line.replaceChildren('Runs without asking · approved by ' + (name === 'You' ? 'you' : name) + ' ' + date(approval.at_ms));
    if (enabled) line.append(' ', revoke, status);
    if (!row.contains(line)) row.append(line);
    revoke.onclick = async event => {
      event.stopPropagation();
      if (!enabled || !writable() || busy || stamp !== next || !line.isConnected) return;
      busy = revoke.disabled = true;
      status.textContent = ' Revoking…';
      const sent = request ??= services.schedule(ctx.rootId, action.id, revision, { confirm_first: true });
      try {
        await services.send(sent, receipt => {
          if (request !== sent) return;
          request = null;
          if (receipt.status === 'committed') {
            line.replaceChildren('Asking before the next run');
            return;
          }
          busy = revoke.disabled = false;
          revoke.textContent = 'Revoke';
          status.textContent = ' ' + (receipt.error?.message ?? 'Couldn’t revoke approval.');
        });
      } catch {
        if (request !== sent) return;
        busy = revoke.disabled = false;
        revoke.textContent = 'Retry';
        status.textContent = ' Revocation unconfirmed. Retry sends the same request.';
      }
    };
  };
}
