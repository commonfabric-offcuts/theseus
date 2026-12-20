// A retry must address exactly the original operation. In particular a heading
// button and a card can have the same label but act on different sets of roots.
export function noticeDisabled(page, archive, root) {
  const pending = page.action;
  if (page.busy) return true;
  if (pending) return pending.archive !== archive || pending.root !== root;
  return Boolean(root && archive && page.awaitingUnstar?.(root));
}

export function noticeTools(doc, page, root, group) {
  if (!group) {
    group = doc.createElement('div');
    group.className = 'notice-actions';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Notice actions');
    for (const name of ['Dossier', 'Archive']) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = name;
      button.dataset.noticeAction = name.toLowerCase();
      group.append(button);
    }
    const more = doc.createElement('button');
    more.type = 'button';
    more.textContent = '⋯';
    more.dataset.tool = 'menu';
    more.setAttribute('aria-label', 'More for this message');
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    group.append(more);
  }
  for (const button of group.children) {
    if (button.dataset.tool === 'menu') {
      button.onclick = () => page.more(root, button);
      continue;
    }
    const archive = button.dataset.noticeAction === 'archive';
    button.disabled = noticeDisabled(page, archive, root);
    button.onclick = () => page.putAway(archive, root);
  }
  return group;
}

export function updateNoticeControls(page, list) {
  for (const [index, button] of page.controls.entries())
    button.disabled = noticeDisabled(page, Boolean(index), null);
  // An enabled message menu cannot retry a pending placement.
  const buttons = list.querySelectorAll('[data-notice-card] .notice-actions [data-notice-action]');
  for (const button of buttons)
    button.disabled = noticeDisabled(page, button.dataset.noticeAction === 'archive',
      button.closest('[data-notice-card]').dataset.dossier);
  noticeRetry(page, [...buttons].some(button => !button.disabled));
}

// A live reply can promote the card while its receipt is being checked.
// Keep the original operation reachable even after the card disappears.
export function noticeRetry(page, hasAction, host = page.header) {
  if (page.busy || !page.action?.root || hasAction) {
    page.retry?.remove();
    page.retry = null;
  } else if (!page.retry) {
    const { root, archive } = page.action;
    const retry = page.retry = page.header.ownerDocument.createElement('button');
    retry.type = 'button';
    retry.textContent = archive ? 'Retry Archive' : 'Retry Dossier';
    retry.onclick = () => page.putAway(archive, root);
  }
  if (page.retry && page.retry.parentElement !== host) host.append(page.retry);
}

export function noticeChange(topic, rows, archive, root) {
  // Clearing New alone leaves a post in Notices. Close into Dossiers using
  // the same kept position as the original card tool, fenced at the read.
  if (root && !archive) {
    const { seq, aside_revision } = rows[0].notice;
    return { kind: 'stack.aside', target: { message_id: root }, revision: aside_revision,
      args: { through: seq, keep: true } };
  }
  const targets = rows.map(({ root_id, notice }) => ({
    message_id: root_id, through: notice.seq, ...(archive && { revision: notice.aside_revision }),
  }));
  return { kind: 'stack.batch', target: { topic_id: topic },
    args: { act: archive ? 'stack.aside' : 'stack.clear_new', targets,
      ...(archive && { clear_new: true, notices_only: true }) } };
}
