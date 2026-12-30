import { railTopicArrow } from './arrow-reach.mjs';
import { saveRailNameOnExit, trackRailNameWrite } from './quick-create.mjs';
import { managesTopic, topicFieldFences, topicUpdateEnvelope } from './topic-state.mjs';

// A plain first click acts immediately. The same retained row can use
// the browser's second click to rename even while the new page is opening.
export class RailRenameClick {
  constructor(doc, cancelPending = () => {}) {
    // Opening a folder removes its badge. A creation pencil can move
    // under that same point before the second press.
    const movedFolderControl = event => {
      const press = this.press, actions = event.target.closest?.('.ol-folder-actions');
      return Boolean(actions && press?.row.matches?.('.ol-folder-name') &&
        actions.parentElement === press.row.parentElement &&
        Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 4);
    };
    doc.addEventListener('pointerdown', event => {
      this.pointer = event.pointerType;
      cancelPending(event.target);
      const row = this.press?.row;
      if (row && (!row.contains(event.target) && !movedFolderControl(event) || event.button !== 0 ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) this.clear();
    }, true);
    doc.addEventListener('click', event => {
      if (event.detail < 2 || !movedFolderControl(event)) return;
      const previous = this.press;
      this.clear();
      event.preventDefault();
      event.stopPropagation();
      previous.rename();
    }, true);
    for (const type of ['dragstart', 'contextmenu', 'keydown', 'pointercancel']) {
      doc.addEventListener(type, () => {
        this.clear();
        cancelPending();
      }, true);
    }
  }

  clear() { this.press = null; }

  choose(row, event, { eligible, activate, rename }) {
    const previous = this.press;
    this.clear();
    if (event.detail === 0 || (event.pointerType || this.pointer) === 'touch') return activate();
    if (event.detail > 1 && previous?.row === row && row.isConnected !== false) return previous.rename();
    if (eligible && rename) this.press = { row, rename, x: event.clientX, y: event.clientY };
    return activate();
  }
}

// Leave the row in the layout, including its original baseline and marks.
// The form lives outside the link/button, so the input has its own focus and
// the link remains the outline's row for ordering and drag-and-drop.
export function railRenameOverlay(host, row, titleSelector, form) {
  const win = host.ownerDocument.defaultView;
  const position = () => {
    const title = row.querySelector(titleSelector);
    const bounds = row.getBoundingClientRect(), name = title?.getBoundingClientRect();
    if (!row.isConnected || !name || !bounds.height || !row.getClientRects().length) {
      form.hidden = true;
      return;
    }
    // Convert the title's viewport coordinates to the host's scrolled padding box.
    const container = host.getBoundingClientRect();
    const left = container.left + (host.clientLeft || 0) - (host.scrollLeft || 0);
    const top = container.top + (host.clientTop || 0) - (host.scrollTop || 0);
    const padding = parseFloat(win.getComputedStyle(row).paddingInlineEnd) || 0;
    form.style.left = `${name.left - left - 1}px`;
    form.style.top = `${name.top + name.height / 2 - top}px`;
    form.style.width = `${Math.max(24, bounds.right - name.left - Math.min(padding, 8) + 1)}px`;
    const type = win.getComputedStyle(title);
    form.style.fontSize = type.fontSize;
    form.style.fontWeight = type.fontWeight;
    form.hidden = false;
  };
  const size = win.ResizeObserver ? new win.ResizeObserver(position) : null;
  row.dataset.railRenaming = '';
  form.classList.add('ol-rail-rename');
  if (row.parentElement === host) row.after(form);
  else host.append(form);
  size?.observe(host);
  size?.observe(row);
  position();
  return {
    position,
    retarget(next) {
      size?.unobserve(row);
      delete row.dataset.railRenaming;
      row = next;
      row.dataset.railRenaming = '';
      size?.observe(row);
      position();
    },
    close() {
      size?.disconnect();
      delete row.dataset.railRenaming;
      form.remove();
    },
  };
}

const sessionOf = handles => {
  const bootstrap = handles?.bootstrap, authority = bootstrap?.authority;
  return authority && JSON.stringify([bootstrap.instance_id, bootstrap.actor, authority.authority_id, authority.authority_epoch]);
};

export class RailTopicRename {
  constructor(outline) {
    this.outline = outline;
    this.doc = outline.doc;
  }

  position() { this.editor?.overlay.position(); }

  clear() {
    this.opening = this.pending = null;
    this.editor?.close(false);
  }

  get hasWriting() { return Boolean(this.editor?.writing()); }

  closeIdle() {
    if (this.hasWriting) return false;
    this.clear();
    return true;
  }

  allows(outcome, topic) {
    const handles = this.outline.handles;
    const actor = handles?.bootstrap.actor;
    return this.outline.folderSelection.admits(handles) && topic?.kind !== 'conversation' &&
      topic?.id !== outcome.item.conversation_id &&
      managesTopic(topic, actor, outcome.item);
  }

  request(outcome, topic, row) {
    const handles = this.outline.handles;
    if (handles?.route?.kind === 'topic' && handles.route.id === topic.id)
      return this.start(outcome, topic, row);
    this.pending = { outcome, topic, row, from: handles, session: sessionOf(handles ?? { bootstrap: this.outline.bootstrap }) };
  }

  begin(feed) {
    this.opening = null;
    // The browser's second click can arrive before the first click retires
    // its old page. Carry that press across exactly one navigation.
    if (feed && this.pending?.from && this.pending.from === this.outline.handles) this.pending.from = null;
    else this.cancelPending();
  }

  cancelPending(target = null) {
    if (this.pending && (!target || !this.pending.row.contains(target))) this.pending = null;
    if (this.opening && (!target || !this.opening.row.contains(target))) this.opening = null;
  }

  resume(handles) {
    const pending = this.pending;
    this.pending = null;
    if (pending?.session && pending.session === sessionOf(handles) && pending.row.isConnected &&
        handles.route?.kind === 'topic' && handles.route.id === pending.topic.id)
      void this.start(pending.outcome, pending.topic, pending.row);
  }

  async start(outcome, topic, row) {
    if (!this.allows(outcome, topic) || !row.getClientRects().length) return;
    if (this.editor?.row === row) { this.editor.input.focus(); return; }
    if (this.hasWriting) {
      this.outline.tree.say('Finish the topic name you are editing first.');
      return;
    }
    if (this.outline.folderSelection.closeIdleRename() === false) {
      this.outline.tree.say('Finish the folder name you are editing first.');
      return;
    }
    this.editor?.close(false);
    const handles = this.outline.handles, current = this.outline.renameRowCurrent(row);
    const session = sessionOf(handles);
    const read = async owner => {
      const answer = await owner.view('topic', { topic_id: topic.id }, 'foreground');
      if (answer.instance_id !== owner.bootstrap.instance_id || answer.topic?.id !== topic.id ||
          answer.topic.workspace_id !== outcome.id) throw Error('This topic could not be confirmed.');
      return answer.topic;
    };
    if (topic.title_truncated) {
      const opening = this.opening = { row };
      try {
        topic = await read(handles);
        if (this.opening !== opening || !current() || this.hasWriting || !this.allows(outcome, topic)) return;
      } catch (error) {
        if (this.opening === opening && current()) this.outline.tree.say(error.message);
        return;
      } finally {
        if (this.opening === opening) this.opening = null;
      }
    } else this.opening = null;

    const form = this.doc.createElement('form'), input = this.doc.createElement('input');
    form.className = 'ol-folder-rename rail-line';
    input.type = 'text'; input.value = topic.title; input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Topic name');
    const notice = this.doc.createElement('span');
    notice.className = 'rail-rename-notice'; notice.hidden = true;
    notice.setAttribute('role', 'status');
    form.append(input, notice);
    const overlay = railRenameOverlay(outcome.topics, row, '.topic-rail-title', form);
    const close = (focus = true) => {
      stop();
      const restoreFocus = focus && form.contains(this.doc.activeElement);
      overlay.close();
      if (restoreFocus) row.focus({ preventScroll: true });
      if (this.editor?.row === row) this.editor = null;
    };
    const stop = saveRailNameOnExit(form, () => save(true), null, this.outline.listen);
    let envelope = null, busy = false, refused = false;
    this.editor = { row, input, overlay, close, writing: () => busy || Boolean(envelope) || input.value !== topic.title };

    const show = message => {
      notice.textContent = message;
      notice.hidden = false;
      input.setAttribute('aria-invalid', 'true');
    };
    const send = async (owner, background) => {
      const args = envelope.args;
      try {
        const receipt = await this.outline.menus.commands.send(owner, envelope);
        const result = receipt.result;
        if (result?.topic_id !== topic.id || !Number.isSafeInteger(result.version) || typeof result.title !== 'string')
          throw Error('The saved name could not be confirmed. Press Return to check it.');
        if (this.editor?.input === input) close(!background);
        const live = this.outline.handles;
        if (sessionOf(live) === session) {
          this.outline.renameTopicShown(outcome, result);
          live.menuChanged?.();
        }
      } catch (error) {
        if (this.editor?.input !== input) return;
        if (!error.receipt?.recorded) {
          show('The name is unconfirmed. Press Return to check it.');
          return;
        }
        envelope = null;
        refused = true;
        if (error.receipt.error?.code === 'REVISION_CONFLICT') {
          try {
            const latest = this.outline.handles;
            topic = await read(sessionOf(latest) === session ? latest : owner);
            if (this.editor?.input !== input) return;
            if (topic.title === args.title) { close(!background); return; }
            show(`The topic is now named “${topic.title}”. Your text is still here. Press Return to save it.`);
          } catch {
            show('The topic changed. Your text is still here. Reopen the topic before trying again.');
          }
        } else show(error.message);
      } finally {
        busy = false;
        input.readOnly = Boolean(envelope);
        input.removeAttribute('aria-busy');
      }
    };
    const save = background => {
      if (busy || background && (refused || envelope)) return;
      const title = input.value.trim();
      if (!envelope && (!title || title === topic.title)) { close(!background); return; }
      const owner = this.outline.handles;
      if (sessionOf(owner) !== session || !row.isConnected || !this.allows(outcome, topic)) {
        show('Rename is unavailable here. Your text is still here.');
        return;
      }
      envelope ??= topicUpdateEnvelope(owner.bootstrap, topic, { title }, topicFieldFences(topic, 'title'));
      busy = input.readOnly = true;
      input.setAttribute('aria-busy', 'true');
      notice.hidden = true;
      input.removeAttribute('aria-invalid');
      trackRailNameWrite(this.doc, send(owner, background));
    };
    input.oninput = () => { notice.hidden = true; input.removeAttribute('aria-invalid'); };
    input.onkeydown = event => {
      if (railTopicArrow(event, up => this.outline.leaveTopicName(row, up))) return;
      if (event.isComposing || event.keyCode === 229 || !['Escape', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') close();
      else if (!event.repeat) save(false);
    };
    form.onsubmit = event => { event.preventDefault(); save(false); };
    input.focus({ preventScroll: true }); input.select();
  }
}
