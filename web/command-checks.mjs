import { AttemptError, Deadline, unconfirmed, noAnswer, sessionRefused, waitForConnection } from './api.mjs';
import { showLine } from './lines.mjs';
import { finishPageNotice } from './page-notices.mjs';
import { fileDigest } from './uploads.mjs';

// Describe the gesture, never the command name, an opaque ID or private writing.
const changes = {
  'stack.name': 'renaming the dossier', 'stack.join': 'joining dossiers', 'stack.level': 'changing the dossier view',
  'stack.place': 'moving the dossier', 'stack.move': 'moving the dossier', 'stack.hide': 'hiding dossiers',
  'stack.tag': 'changing the dossier tag', 'stack.batch_undo': 'undoing the dossier changes',
  'stack.clear_new': 'docking the dossier',
  'topic.pulse_cadence': 'saving the Wheelhouse schedule',
  'topic.pulse_refresh': 'requesting a Wheelhouse update',
  'message.fold_through': 'folding earlier messages', 'message.thumb': 'changing your thumbs-up',
  'message.answer': 'sending your answer', 'message.choose': 'sending your choice', 'message.react': 'changing your reaction',
  'message.send': 'sending your reply', 'message.post': 'posting your message', 'message.edit': 'editing your message',
  'message.design': 'changing the card design', 'message.unsend': 'taking back your message',
  'message.edit_open': 'opening your edit', 'message.edit_close': 'closing your edit',
  'message.edit_draft': 'saving your edit',
  'message.withdraw': 'withdrawing your message', 'message.resolve': 'resolving the request',
  'message.no_response': 'marking the request as needing no reply',
  'message.close_stale': 'closing the request', 'message.reopen_stale': 'reopening the request',
  'submission.prepare': 'preparing your reply', 'draft.save': 'saving your draft', 'note.save': 'saving your note',
  'submission.resolve': 'checking your reply',
  'opening.save': 'saving the topic draft', 'opening.publish': 'creating the topic', 'opening.discard': 'discarding the topic draft',
  'workspace.create': 'creating the outcome', 'workspace.update': 'changing the outcome',
  'workspace.member_set': 'changing the outcome team', 'workspace.coordinator_set': 'changing the coordinator',
  'workspace.agent_invite': 'inviting the agent', 'workspace.hosted_seat_add': 'adding the agent',
  'workspace.hosted_seat_end': 'ending the agent’s seat', 'workspace.hosted_seat_retry': 'retrying agent setup',
  'workspace.link_set': 'changing the link', 'workspace.link_batch_remove': 'removing links',
  'workspace.link_batch_undo': 'restoring links', 'workspace.delegation_set': 'changing who can post for the owner',
  'participation.set': 'changing the topic participants', 'responsibility.set': 'changing topic responsibility',
  'outcome.kind_set': 'changing the outcome type', 'outcome.reach': 'marking the outcome reached',
  'target.propose': 'proposing a target', 'target.settle': 'settling the target',
  'topic.read_through': 'marking the topic read', 'topic_pin.set': 'changing the topic pin',
  'outline.order_set': 'reordering the sidebar', 'rail.dimming_set': 'changing sidebar dimming',
  'outcome.color_set': 'changing the outcome color', 'dossier_order.set': 'changing the dossier order',
  'dossier_rail_view.set': 'saving your Dossiers view',
  'dossier_settings.set': 'saving your reading settings',
  'dossier_defaults.set': 'saving your dossier views',
  'person.prose_set': 'saving your agent reply preference',
  'folder.create': 'creating the folder', 'folder.rename': 'renaming the folder', 'folder.delete': 'deleting the folder',
  'folder.move': 'moving the folder', 'folder.move_undo': 'undoing the folder move',
  'folder.place_undo': 'undoing the move', 'folder.edit_undo': 'undoing the folder change',
  'media.begin': 'starting the upload', 'media.publish': 'uploading your file', 'memory.read': 'marking the page read',
  'memory.create': 'creating a Notebook page', 'memory.revise': 'editing the Notebook page',
  'memory.delete': 'deleting the Notebook page', 'memory.move': 'moving the Notebook page',
  'image.star': 'changing the picture star', 'memory.star': 'changing the page star', 'memory.copy': 'copying the Notebook page',
  'memory.batch': 'changing the selected pages', 'memory.batch_undo': 'undoing the page changes',
  'file.archive': 'archiving the file', 'color.set': 'changing the color',
  'wiki.create': 'creating a Wiki page', 'wiki.update': 'editing the Wiki page',
  'wiki.restore': 'restoring the Wiki page', 'wiki.archive': 'archiving the Wiki page',
  'wiki.file_dossier': 'filing the dossier', 'wiki.tell_keeper': 'telling the Wiki keeper',
  'wiki.reading_mode_set': 'changing the Wiki reading mode',
};

const areas = {
  agent: 'the agent', agent_roles: 'agent roles', agent_prompt: 'the agent instructions', outside_agent: 'agent access',
  knowledge: 'the Knowledge page', pipeline: 'the pipeline', people: 'account settings', for_you: 'For You', tool: 'the tool',
};

export function commandAction({ kind, args = {} }) {
  switch (kind) {
    case 'message.fold': return args.folded ? 'folding the message' : 'unfolding the message';
    case 'message.star': return args.starred ? 'starring the message' : 'unstarring the message';
    case 'message.mark': return args.marked ? 'marking the message unread' : 'marking the message read';
    case 'stack.trash': return args.trashed ? 'moving the dossier to Trash' : 'restoring the dossier from Trash';
    case 'stack.aside': return args.through === null ? 'bringing the dossier back' : args.keep ? 'docking the dossier' :
      args.done ? 'marking the dossier done' : 'archiving the dossier';
    case 'stack.batch': return args.act === 'stack.aside' && args.done ? 'marking dossiers done' :
      args.notices_only ? 'archiving notices' : args.act === 'stack.aside' ? 'archiving dossiers' :
      args.act === 'stack.cover_refresh' ? 'requesting cover updates' :
      args.act === 'stack.trash' ? 'moving dossiers to Trash' :
      args.act === 'message.star' ? (args.starred ? 'starring dossiers' : 'unstarring dossiers') :
      args.act === 'stack.clear_new' ? 'putting notices away' : 'changing the selected dossiers';
    case 'folder.place': return args.mode === 'alias' ? 'adding a folder alias' :
      args.mode === 'unalias' ? 'removing a folder alias' : 'moving the selection';
    case 'topic.update':
      if ('archived' in args) return args.archived ? 'archiving the topic' : 'restoring the topic';
      if ('state' in args) return args.state === 'done' ? 'marking the topic done' : 'changing the topic state';
      if ('waiting_on' in args) return 'changing who the topic is waiting on';
      if ('note' in args) return 'changing the topic note';
      return 'title' in args ? 'renaming the topic' : 'changing the topic';
    case 'workspace.update': if ('title' in args) return 'renaming the outcome'; break;
    case 'outcome.end_set': return args.state === 'archived' ? 'archiving the outcome' :
      args.state === 'completed' ? 'completing the outcome' : 'bringing the outcome back';
    case 'outcome.unfollow_set': return args.unfollowed ? 'unfollowing the outcome' : 'following the outcome';
  }
  const area = areas[kind?.split('.')[0]];
  return changes[kind] ?? (area ? `updating ${area}` : 'saving your change');
}

function matches(request, answer) {
  return answer?.instance_id === request.instance_id && answer.operation_id === request.operation_id &&
    answer.kind === request.kind && answer.recorded === true &&
    (answer.status === 'committed' && !answer.error && !!answer.result ||
      answer.status === 'rejected' && !!answer.error?.code && answer.error.code !== 'REQUEST_UNCONFIRMED');
}

// Operator posts live under the principal, not the current writer. Core
// requires the exact fingerprint of operatorPostCommand's saved envelope.
async function lookupArgs(request) {
  const { operation_id, for_actor, for_workspace } = request;
  if (!for_actor) return { operation_id };
  const canonical = JSON.stringify(request, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return { operation_id, for_actor, for_workspace, expected_fingerprint: await fileDigest(new Blob([canonical])) };
}

// Existing owners (feed acts and folder selections) keep their ordering,
// fences, Undo and retry policy. For other commands look up the original
// receipt. Only a scoped "unknown" can permit a second delivery here, and
// only for the idempotent, fenced gestures below. Never publish writing.
const retryUnknown = new Set(['message.mark', 'message.fold', 'message.star', 'topic.read_through', 'stack.clear_new',
  'topic.update', 'workspace.update', 'outcome.end_set', 'outcome.unfollow_set', 'outline.order_set', 'topic_pin.set']);

const privateSave = kind => kind === 'draft.save' || kind === 'note.save';

export class CommandChecks {
  constructor(api, host, current) {
    Object.assign(this, { api, host, current });
    this.pending = new Map();
  }

  place(host) {
    if (host === this.host) return;
    for (const line of this.host.querySelectorAll('.command-check')) host.append(line);
    this.host = host;
  }

  checking(id, checking) {
    const row = this.pending.get(id);
    if (row) this.paint(row, checking);
  }

  observe(id, answer, scope = {}) {
    const row = this.pending.get(id);
    if (!row || row.for_actor !== scope.for_actor || row.for_workspace !== scope.for_workspace || !matches(row, answer)) return;
    this.pending.delete(id);
    row.receipt = answer;
    const { line, action } = row;
    const doc = line.ownerDocument, focused = doc.activeElement === row.button;
    const destination = line.parentElement?.id === 'reader-updates' ? 'source-body' : 'main';
    // The feed checks whether another tab already saved the requested
    // fold and explains any remaining conflict on the card.
    if (answer.status === 'committed' || row.feedFold && answer.error.code === 'REVISION_CONFLICT') line.remove();
    else {
      const why = answer.error.code === 'REVISION_CONFLICT' ? 'It changed on another tab or device.' : 'Please try again.';
      if (!line.parentElement) this.host.append(line);
      showLine(line, `Theseus couldn’t finish ${action}. ${why}`);
    }
    if (focused) doc.getElementById(destination)?.focus({ preventScroll: true });
  }

  notice(request, action, checkAgain, held) {
    const { instance_id, operation_id, kind, for_actor, for_workspace } = request;
    const existing = this.pending.get(operation_id);
    if (existing) {
      if (held) this.hide(existing);
      else this.paint(existing, true);
      return existing;
    }
    const doc = this.host.ownerDocument;
    const line = doc.createElement('div'), button = doc.createElement('button');
    line.className = 'notice command-check';
    line.setAttribute('role', 'status');
    button.type = 'button';
    button.textContent = 'Check again';
    const row = { instance_id, operation_id, kind, for_actor, for_workspace, action, line, button,
      feedFold: kind === 'message.fold' && !!checkAgain, query: lookupArgs(request).catch(() => null) };
    this.pending.set(operation_id, row);
    button.onclick = () => {
      if (!this.active(row)) return;
      if (checkAgain) checkAgain();
      else if (row.resume) row.resume();
      else if (!row.reading) {
        this.paint(row, true);
        void this.lookup(row).then(answer => {
          this.offer(row);
          // Closing the notice removes it from observe() while the read
          // can still confirm the request for its original control.
          const receipt = row.receipt ?? answer;
          if (this.current() && matches(row, receipt)) row.onChecked?.(receipt);
        });
      }
    };
    if (!held) this.paint(row, true);
    return row;
  }

  hide(row) {
    if (this.pending.get(row.operation_id) !== row) return;
    row.line.remove();
    row.checking = undefined;
  }

  retire(row) {
    if (this.pending.get(row.operation_id) !== row) return;
    this.hide(row);
    this.pending.delete(row.operation_id);
  }

  // A gap can start while a receipt read is in flight or its retry timer
  // is running. Yield the line immediately, keeping the original lookup.
  hold() {
    for (const row of this.pending.values()) {
      if (row.checking === false && privateSave(row.kind)) this.offer(row);
      else if (row.checking && (row.reading || row.resume)) {
        this.hide(row);
        row.resume?.();
      }
    }
  }

  // A manual check may be idle or finishing when contact is lost. Keep
  // its original button without issuing another read on reconnection.
  offer(row, previous) {
    if (!privateSave(row.kind)) return this.paint(row, false);
    if (row.refused || !this.active(row)) return this.retire(row);
    const back = this.api.connectionGate?.();
    if (!back || back === previous) return this.paint(row, false);
    this.hide(row);
    void back.then(ready => {
      if (row.checking !== undefined || this.pending.get(row.operation_id) !== row) return;
      if (ready) this.offer(row, back);
      else this.retire(row);
    });
  }

  paint(row, checking) {
    if (row.receipt || row.checking === checking || this.pending.get(row.operation_id) !== row) return;
    row.checking = checking;
    if (!row.line.parentElement) this.host.append(row.line);
    const words = checking ? 'Theseus is checking whether it saved.' : 'Check again to see whether it saved.';
    const focused = row.line.ownerDocument.activeElement === row.button;
    showLine(row.line, [`Couldn’t confirm ${row.action}. ${words}`, row.button]);
    finishPageNotice(row.line, () => {
      row.line.remove();
      if (this.pending.get(row.operation_id) === row) this.pending.delete(row.operation_id);
    });
    if (focused) row.button.focus({ preventScroll: true });
  }

  active(row) {
    return this.current() && !this.api.signedOut && !this.api.peopleChecking &&
      (row.writerSave || (row.automaticRead ? row.automaticRead() : this.pending.get(row.operation_id) === row));
  }

  checksReceipt(request, options = {}) {
    return request.operation_id && !['message.deal', 'performance.record'].includes(request.kind) &&
      !(request.kind === 'topic.read_through' && options.automaticRead);
  }

  waiting(request, options = {}, held = false) {
    if (!this.current() || options.signal?.aborted) return null;
    // A sighting owns bounded checks without a page notice or retained button.
    if (request.kind === 'topic.read_through' && options.automaticRead) {
      return { automaticRead: options.automaticRead, query: lookupArgs(request) };
    }
    if (!this.checksReceipt(request, options)) return null;
    // Journaled writers own recovery beside the text, even after closing.
    // Keep the foreground receipt checks without mounting a second control.
    if ((request.kind === 'memory.revise' && options.notebookSave) ||
        (request.kind === 'message.edit' && options.messageEditSave)) {
      return { writerSave: true, query: lookupArgs(request) };
    }
    return this.notice(request, options.describe?.() ?? commandAction(request), options.checkAgain, held);
  }

  // A click during an automatic check joins it. A failed check is no
  // verdict and must not trap the caller (in particular a draft or navigation).
  lookup(row, heldReceipt = false) {
    if (row.reading) return row.reading;
    row.interrupted = null;
    const deadline = new Deadline(4000, 'Theseus couldn’t check yet.');
    row.reading = deadline.bound(row.query.then(args => args && this.current() && !this.api.signedOut
      ? this.api.view('operation', args, { readClass: row.automaticRead ? 'background' : 'foreground',
        heldReceipt, whileBusy: row.automaticRead, retryBusy: !row.automaticRead, signal: deadline.signal }) : null))
      .catch(error => {
        if (sessionRefused(error)) row.refused = true;
        else if (noAnswer(error)) row.interrupted = error;
        return null;
      }).finally(() => { row.reading = null; });
    return row.reading;
  }

  async afterRecovery(row, options, failure, back) {
    this.hide(row);
    try {
      for (;;) {
        await waitForConnection(back, options, failure);
        if (row.receipt) return row.receipt;
        if (!this.active(row)) throw failure;
        // A lost operation read may start a new gap. Keep the same hidden
        // row and only restart the lookup, never the original command.
        const answer = await this.lookup(row, true);
        if (row.receipt || !row.interrupted) return row.receipt ?? answer;
        // Another response may already have restored contact. Without
        // a new gap or a verdict, leave recovery to the original owner.
        const next = row.interrupted.reconnect || this.api.connectionGate?.();
        if (!next || next === back) throw failure;
        back = next;
      }
    } catch (error) {
      this.retire(row);
      throw error;
    }
  }

  async run(request, send, options = {}) {
    const { kind, instance_id, operation_id } = request;
    let failure;
    try {
      const answer = await send();
      this.observe(operation_id, answer, request);
      return answer;
    } catch (error) {
      if (!(error instanceof AttemptError) || error.beforeDispatch || !unconfirmed(error)) throw error;
      failure = error;
    }
    let back = noAnswer(failure) && (failure.reconnect || this.api.connectionGate?.());
    const row = this.waiting(request, options, !!back);
    if (!row) throw failure;
    failure.checking = true;
    if (!back && (options.checkAgain || row.automaticRead && !this.active(row))) throw failure;
    // After a dropped command, the first receipt read itself can prove
    // the outage. Let us own its reconnect wait outside the read deadline.
    const lookup = () => this.lookup(row, noAnswer(failure));
    const gate = () => row.interrupted?.reconnect || this.api.connectionGate?.();
    let answer;
    if (!back) {
      answer = await lookup();
      if (!answer) back = gate();
    }
    if (!back && !answer && !row.refused && this.active(row) && !options.signal?.aborted) {
      // Give a briefly unavailable service one more chance while the
      // original caller can still consume the receipt. A press checks now.
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 1200);
        row.resume = () => { clearTimeout(timer); resolve(); };
      });
      row.resume = null;
      back = gate();
      if (!back && this.active(row) && !options.signal?.aborted) {
        answer = await lookup();
        if (!answer) back = gate();
      }
    }
    if (back) {
      failure.reconnect = back;
      answer = await this.afterRecovery(row, options, failure, back);
    }
    if (row.receipt) return row.receipt;
    // Dismissing the line shouldn't lose an answer already in flight.
    if (matches(request, answer)) return answer;
    const unknown = answer?.instance_id === instance_id && answer.operation_id === operation_id &&
      answer.status === 'unknown' && answer.recorded === false && Object.keys(answer).length === 4;
    if (row.writerSave) {
      failure.checkedUnknown = unknown;
      throw failure;
    }
    if (retryUnknown.has(kind) && this.active(row) && !options.signal?.aborted && unknown) {
      // send closes over the immutable snapshot in Api.command.
      let retry;
      try { retry = await send(); }
      catch (error) {
        if (back && sessionRefused(error)) row.refused = true;
        if (back && error?.reconnect) {
          // A second interruption still owns the line, but never earns a
          // third delivery. Resolve this same operation once more.
          retry = await this.afterRecovery(row, options, error, error.reconnect);
        }
      }
      this.observe(operation_id, retry, request);
      if (matches(request, retry)) return retry;
    }
    if (row.automaticRead) throw failure;
    // After this point the original caller has unwound. A later button
    // press must also retire its retained request, particularly a read
    // boundary which must be captured afresh next time.
    if (row.refused || !this.active(row) || options.signal?.aborted) {
      this.retire(row);
      throw failure;
    }
    // The editor may resume its own private, fenced save after this exact
    // unknown. It must not repeat the receipt read or replay a public act.
    if (privateSave(kind)) {
      if (unknown && back) failure.checkedUnknown = true;
      // EditorSession supplies the retry flag even on its last attempt.
      // Its journal still owns the same save after that retry is spent.
      if (Object.hasOwn(options, 'retryPrivateSave')) {
        this.retire(row);
        throw failure;
      }
    }
    row.onChecked = options.onChecked;
    this.offer(row);
    throw failure;
  }
}
