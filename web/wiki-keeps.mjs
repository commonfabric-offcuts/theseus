import { wikiSettingReceipt } from './wiki-reading-mode.mjs';

export function showWikiKeeps(host, wiki, { read, envelope, send, pendingActions, current, changed }) {
  const doc = host.ownerDocument;
  const words = doc.createElement('span');
  const line = doc.createElement('p');
  const caption = doc.createElement('p');
  const status = doc.createElement('p');
  const edit = doc.createElement('button');
  edit.type = 'button';
  edit.className = 'wiki-control wiki-keeps-pencil';
  edit.textContent = '✎';
  edit.setAttribute('aria-label', 'Edit Keeps');
  edit.hidden = true;
  caption.className = status.className = 'knowledge-status';
  status.setAttribute('role', 'status');
  line.className = 'wiki-keeps-line';
  line.append('Keeps: ', words, edit);
  host.replaceChildren(line, caption, status);
  words.textContent = wiki.keeps || 'Add what this Wiki keeps';

  const binding = envelope({ expected: {} });
  const key = JSON.stringify(['wiki-keeps', binding.instance_id, binding.expected.authority, wiki.id]);
  const active = () => current() && host.isConnected;
  let snapshot, busy = false;
  let captionRevision = 0;

  function paintKeeper(name) {
    if (!active()) return;
    captionRevision += 1;
    caption.textContent = name ? `${name} uses this to judge what’s worth keeping.` : '';
  }

  async function refresh() {
    const captionAtStart = captionRevision;
    const data = await read('knowledge_wiki', { wiki_id: wiki.id });
    if (!active()) return;
    if (data.wiki.id !== wiki.id || data.wiki.purpose !== 'keeps') throw Error('This Keeps Wiki could not be confirmed.');
    snapshot = data;
    words.textContent = data.wiki.keeps || 'Add what this Wiki keeps';
    if (captionRevision === captionAtStart) paintKeeper(data.reachable_keeper_name);
    edit.hidden = !data.can_update;
  }

  function start() {
    if (busy || !snapshot?.can_update || !active() || host.dataset.editing === 'true') return;
    host.dataset.editing = 'true';
    const form = doc.createElement('form');
    const input = doc.createElement('input');
    const save = doc.createElement('button');
    const cancel = doc.createElement('button');
    input.type = 'text';
    input.setAttribute('aria-label', 'What this Wiki keeps');
    const pending = pendingActions.get(key);
    input.value = pending?.args.keeps ?? snapshot.wiki.keeps;
    input.readOnly = Boolean(pending);
    save.type = 'submit';
    save.className = 'wiki-control';
    save.textContent = pending ? 'Retry save' : 'Save';
    // A phone has no Escape key.
    cancel.type = 'button';
    cancel.className = 'wiki-control';
    cancel.textContent = 'Cancel';
    cancel.disabled = Boolean(pending);
    cancel.onclick = stop;
    form.className = 'wiki-keeps-line';
    const actions = doc.createElement('span');
    actions.className = 'wiki-keeps-actions';
    actions.append(save, cancel);
    form.append(input, actions);
    line.hidden = true;
    line.after(form);
    input.focus();
    input.select();

    function stop() {
      delete host.dataset.editing;
      form.remove();
      line.hidden = false;
      status.textContent = '';
      edit.focus({ preventScroll: true });
    }

    form.onkeydown = event => {
      if (event.key !== 'Escape' || busy || pendingActions.has(key)) return;
      event.preventDefault();
      event.stopPropagation();
      stop();
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (!active() || busy) return;
      const pending = pendingActions.get(key);
      if (!pending && input.value === snapshot.wiki.keeps) { stop(); return; }
      const request = pending ?? envelope({ operation_id: crypto.randomUUID(), kind: 'wiki.update',
        target: { wiki_id: wiki.id }, expected: { topic_revision: snapshot.topic_revision }, args: { keeps: input.value } });
      pendingActions.set(key, request);
      busy = save.disabled = cancel.disabled = input.readOnly = true;
      status.textContent = 'Saving Keeps…';
      try {
        const result = await wikiSettingReceipt(send, request);
        if (result.wiki_id !== wiki.id) throw Error('Couldn’t confirm the saved Keeps text.');
        pendingActions.delete(key);
        if (!active()) return;
        if (result.topic_revision < snapshot.topic_revision) { stop(); return; }
        snapshot.wiki.keeps = request.args.keeps;
        snapshot.topic_revision = result.topic_revision;
        words.textContent = request.args.keeps || 'Add what this Wiki keeps';
        stop();
        if (pending) {
          try { await refresh(); }
          catch (error) { if (active()) status.textContent = `Keeps saved. ${error.message}`; }
        }
        if (active()) changed(snapshot.wiki.keeps);
      } catch (error) {
        if (error.recorded) pendingActions.delete(key);
        if (!active()) return;
        status.textContent = error.message;
        save.textContent = pendingActions.has(key) ? 'Retry save' : 'Save';
        if (error.recorded) {
          try { await refresh(); } catch (refreshError) { status.textContent = refreshError.message; }
        }
      } finally {
        busy = save.disabled = false;
        input.readOnly = cancel.disabled = pendingActions.has(key);
      }
    };
  }

  edit.onclick = start;
  paintKeeper(wiki.keeper?.name);
  void refresh().then(() => {
    if (active() && pendingActions.has(key)) start();
  }).catch(error => {
    if (active()) status.textContent = error.message;
  });
  return paintKeeper;
}
