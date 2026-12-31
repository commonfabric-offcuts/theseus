import { askTitle } from './dossier-waits.mjs';
import { linkHref } from './rail-links.mjs';
import { finishPaint, finishUnpainted, timingCall } from './action-timing.mjs';
import { busyCode } from './api.mjs';
import { bindingOf, readFailure } from './freshness.mjs';
import { openMessageMenu, copyText, copyLinkWithNotice } from './message-menu.mjs';
import { openNotebookMenu } from './notebook-menu.mjs';
import { OutcomeFollowing } from './outcome-following.mjs';
import { outcomeMenuItems } from './outcome-menu-items.mjs';
import { hasPlacement, routeHref } from './topic-navigation.mjs';
import { dossierMenuRoute } from './menu-route.mjs';
import { RailMenuCommands } from './rail-menu-commands.mjs';
import { topicBatchItems, topicMenuItems } from './topic-menu-items.mjs';
import { topicFieldFences, topicUpdateEnvelope } from './topic-state.mjs';
import { railHotkeysFor } from './rail-hotkeys.mjs';
import { reportScriptFault } from './page-notices.mjs';
import { showDossierUndo, wrapRailArchive } from './dossier-undo-notice.mjs';
import { railDeleteTarget, railFocus, railArchivePlan, deleteRailFolders, restoreRailFolders,
  railArchiveWords, railRestoreWords, refreshRailArchive } from './rail-archive.mjs';
import { placementWords } from './folder-selection.mjs';
import { noteAt } from './press-note.mjs';

import { starredPictureMenu } from './image-rail-menu.mjs';
import { menuDoor as railMenuDoor } from './menu-door.mjs';

export const menuDoor = railMenuDoor;

function askHeading(row) {
  const badge = row.querySelector?.('.rail-need, .ol-conversation-waiting, [data-needs]');
  if (badge?.dataset.needs) return askTitle(Number(badge.dataset.needs));
  return badge?.getAttribute('title') || undefined;
}

export class OutlineMenus {
  constructor(outline, { show = openMessageMenu, copy = copyText } = {}) {
    Object.assign(this, { outline, show, copy }); this.serial = 0; this.commands = new RailMenuCommands();
    this.cancelDoor = menuDoor(outline.list, target => this.row(target), (row, at) => this.open(row, at),
      { clearSecondarySelection: true, guardSheetRelease: true, ignoreOutsideSelection: row => Boolean(row.dataset.topicId) });
    this.dismissPointer = event => {
      if (this.pending && !this.pending.contains(event.target)) { ++this.serial; this.pending = null; }
    };
    this.dismissKey = event => {
      const row = !this.pending && railDeleteTarget(outline, event);
      if (row) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) this.archiveRail(row);
        return;
      }
      if (this.pending && event.key === 'Escape') { ++this.serial; this.pending = null; }
    };
    outline.doc.addEventListener('pointerdown', this.dismissPointer, true);
    outline.doc.addEventListener('keydown', this.dismissKey, true);
  }
  dispose() {
    this.reset();
    this.topicBatchAfterClose = null;
    const { doc } = this.outline;
    doc.removeEventListener?.('pointerdown', this.dismissPointer, true);
    doc.removeEventListener?.('keydown', this.dismissKey, true);
  }
  row(target) {
    if (!this.outline.handles || target.closest?.('[inert], input, textarea, select, [contenteditable]')) return null;
    if (target.matches?.('.ol-row') && this.outline.list.contains(target)) return target.querySelector('a.ol-name');
    const row = target.closest?.('a.ol-name, a.ol-conversation-control, button.ol-folder-name, a.ol-dossier[data-dossier-id], a[data-topic-id], a.ol-page[data-page-id], a.ol-image[data-image-key], button.reference[data-page-id]');
    return row && this.outline.list.contains(row) ? row : null;
  }
  reset() {
    this.cancelHome?.(); this.cancelHome = this.home = null;
    ++this.serial; this.pending = null; this.cancelDoor(); this.menu?.close(false); this.menu = null;
    this.dismissUndo?.();
    this.dismissUndo = this.dismissRestored = null;
  }
  bindHome(handles, opened) {
    this.cancelHome?.();
    const root = handles.homeOutcomes.host.closest('#outcome-navigation');
    this.home = { handles, opened, root };
    // menuDoor cancels an in-progress gesture but retains its listeners.
    // Reusing this navigation element must not install a second door.
    this.homeDoors ??= new WeakMap();
    if (!this.homeDoors.has(root)) this.homeDoors.set(root, menuDoor(root,
      target => this.home?.root === root && this.home.handles.current() && target.closest('a.nav-item[data-workspace-id]'),
      (row, at) => this.open(row, at, { home: this.home }),
      { clearSecondarySelection: true, guardSheetRelease: true }));
    this.cancelHome = this.homeDoors.get(root);
  }
  async homeAction(home, workspace, key, revision, current) {
    const { handles } = home, { id } = workspace;
    const { homeOutcomes, bootstrap } = handles;
    try {
      if (key === 'copy') return await handles.copyOutcomeLink(id);
      if (key === 'dim') return this.outline.dimming.toggleOutcome(id);
      if (['completed', 'archived', 'open'].includes(key)) {
        await this.commands.end(handles, workspace, key);
        if (handles.current()) await homeOutcomes.load();
        return;
      }
      // The editor, folder creator, order and handover picker need an active
      // outline. Carry this one choice through the guarded in-place move.
      await handles.openOutcomeChoice(workspace, { id, key, revision, binding: bindingOf(bootstrap) });
    } catch (error) {
      if (current() && !error.checking) this.notice(error, homeOutcomes.host);
    }
  }
  resumeTopicBatch(handles) {
    const finish = this.topicBatchAfterClose;
    this.topicBatchAfterClose = null;
    finish?.(handles);
  }
  notice(words, anchor) {
    if (words instanceof Error) {
      if (reportScriptFault(words)) return;
      words = words.message;
    }
    if (anchor && noteAt(anchor, words)) return;
    this.outline.message.textContent = words;
    this.outline.message.hidden = !words;
  }
  copyLink(link, handles, selectionHint = true) {
    return copyLinkWithNotice(link, { copy: text => this.copy(text), line: this.outline.message, notice: words => this.notice(words),
      current: () => this.outline.handles === handles, selectionHint });
  }
  folderAt(row, outcome) {
    return outcome?.folders.rows.get(row.closest('.ol-folder')?.dataset.folderId);
  }
  aliasAction(row, outcome, current) {
    const outline = this.outline, selection = outline.folderSelection;
    const item = outline.loadedTopic?.(row), where = this.folderAt(row, outcome);
    if (!selection || !where?.rail || !row.hasAttribute('data-folder-alias') ||
        item?.id !== row.dataset.topicId || !hasPlacement(item) || item.home === where.folder.id) return null;
    // The folder-scoped list proves this placement even if the topic's
    // general projection only includes a prefix of its aliases.
    return { key: 'unalias', label: 'Remove alias', glyph: 'close',
      disabled: !selection.ready(outline.handles),
      act: () => {
        const now = outline.loadedTopic(row);
        if (current() && this.folderAt(row, outcome) === where &&
            now?.id === item.id && hasPlacement(now) && now.home !== where.folder.id &&
            row.hasAttribute('data-folder-alias')) {
          where.button.focus({ preventScroll: true });
          selection.place('unalias', where.folder.id, where.folder.name, { outcome, ids: [item.id] });
        }
      } };
  }
  linkItems(row, items, current) {
    // The header is a button. Rail links already encode their landing, including
    // unread or waiting messages and the exact starred dossier.
    const tile = row.matches?.('button.ol-tile');
    const link = tile ? this.outline.outcomes.get(row.dataset.workspaceId)?.name : row;
    if (!link) return []; // The outcome vanished while its menu was loading.
    const href = row.id === 'topic-menu' ? routeHref({ kind: 'topic', id: row.dataset.topicId }) : linkHref(link);
    if (!href) return items;
    const { doc, drawerMedia } = this.outline;
    const open = { key: 'open-link-tab', label: 'Open in new tab', glyph: 'openpage',
      ...(!drawerMedia?.matches && !tile && { keys: '⌘-click' }),
      act: () => { if (current()) doc.defaultView.open(href, '_blank', 'noopener'); } };
    if (items.length) items[0] = { separator: true, ...items[0] };
    return [open, ...items];
  }
  showFolderMenu(row, at, items, label, options = {}) {
    const { doc } = this.outline;
    this.pending = null;
    this.menu = this.show({ anchor: row, at, items, label, doc, win: doc.defaultView,
      sheet: true, fit: true, selectRow: false, heading: options.onBack ? undefined : askHeading(row),
      markExpanded: !row.matches('.ol-folder-name'), scrollContainer: at ? row.closest('.rail') : null, ...options });
  }
  selectionMenu(row, at, outcome, current, focusKey) {
    const selection = this.outline.folderSelection, ids = [...selection.ids], folderIds = [...selection.folderIds];
    const matchesSelection = () => selection.outcome?.id === outcome.id && selection.size === ids.length + folderIds.length &&
      ids.every(id => selection.ids.has(id)) && folderIds.every(id => selection.folderIds.has(id));
    const sameSelection = () => current() && matchesSelection();
    const disabled = !selection.ready(this.outline.handles);
    const choices = (mode, label, key) => {
      if (!sameSelection()) return;
      const folders = [...outcome.folders.rows.values()].map(({ folder }) => folder);
      const items = selection.destinations(folders, mode).map(({ id: dest, name, here }) => ({
        key: dest ?? 'top', label: here ? `${name} · here` : name, disabled: here,
        glyph: dest ? 'dossier-closed' : 'up', act: () => {
          if (sameSelection() && (dest === null || outcome.folders.rows.has(dest))) selection.place(mode, dest, name);
        } }));
      const onBack = () => sameSelection() && this.open(row, at, { focusKey: key });
      items.push({ key: 'back', label: 'Back', glyph: 'undo', separator: true, act: onBack });
      this.showFolderMenu(row, at, items, label, { onBack });
    };
    const items = [
      { key: 'new-folder', label: `New folder with ${placementWords(ids.length, folderIds.length)}`, glyph: 'add',
        keys: selection.mac ? '⇧⌘N' : 'Ctrl+Shift+N', disabled,
        act: () => sameSelection() && selection.place('create', null, null, { outcome, ids, folderIds, source: row }) },
      { key: 'move', label: 'Move to', glyph: 'moveto', submenu: true, disabled,
        act: () => choices('move', 'Move to', 'move') },
      { key: 'alias', label: 'Alias in', glyph: 'link', submenu: true,
        disabled: disabled || folderIds.length > 0 || !outcome.folders.rows.size,
        tooltip: folderIds.length ? 'Aliases are for topics.' : undefined,
        act: () => choices('alias', 'Alias in', 'alias') },
    ];
    if (folderIds.length) items.push({ key: 'archive-selection', label: 'Archive topics and delete folders', glyph: 'trash',
      disabled, act: () => sameSelection() && this.archiveRail(row) });
    const alias = this.aliasAction(row, outcome, sameSelection);
    if (alias) items.push(alias);
    items.push({ key: 'topic-actions', label: 'Topic actions', glyph: 'settings', separator: true,
      act: () => {
        if (!sameSelection()) return;
        if (ids.length + folderIds.length === 1) return this.open(row, at, { topicOnly: true });
        return this.openTopicBatch(row, at, outcome, ids, sameSelection, matchesSelection);
      } });
    const menu = selection.size === 1 && !folderIds.length ? this.linkItems(row, items, sameSelection) : items;
    this.showFolderMenu(row, at, menu, folderIds.length ? 'Selected folders and topics' : 'Selected topics', { focusKey });
  }
  async openTopicBatch(row, at, outcome, ids, sameSelection, matchesSelection) {
    const { handles, folderSelection: selection } = this.outline;
    const heading = `${ids.length} ${ids.length === 1 ? 'topic' : 'topics'} selected`;
    const onBack = () => sameSelection() && this.open(row, at, { focusKey: 'topic-actions' });
    const back = { key: 'back', label: 'Back', glyph: 'undo', separator: true, act: onBack };
    this.showFolderMenu(row, at, [back], 'Topic actions', { heading, onBack, status: 'Checking…' });
    const menu = this.menu;
    const currentMenu = () => sameSelection() && this.menu === menu && menu?.root?.isConnected !== false;
    const { entries, unavailable } = await this.batchTopics(handles, selection, outcome, ids, currentMenu);
    if (!currentMenu()) return;
    const items = topicBatchItems(entries, handles.bootstrap.actor).map(choice => ({
      ...choice, label: `${choice.label} · ${choice.entries.length}`,
      disabled: Boolean(this.topicBatch),
      act: () => sameSelection() && this.runTopicBatch(handles, selection, outcome, choice, matchesSelection),
    }));
    menu?.close(false);
    this.showFolderMenu(row, at, [...items, back], 'Topic actions', { heading, onBack, requirePress: true,
      status: unavailable ? `Couldn't check ${unavailable} ${unavailable === 1 ? 'topic' : 'topics'}.` : null });
  }
  async batchTopics(handles, selection, outcome, ids, current) {
    const rows = new Map([...selection.marked].map(link => [link.dataset.topicId, link]));
    const entries = [];
    let unavailable = 0;
    for (let start = 0; start < ids.length && current(); start += 4) {
      const batch = await Promise.allSettled(ids.slice(start, start + 4).map(async id => {
        const answer = await handles.view('topic', { topic_id: id }, 'foreground');
        const topic = answer.topic;
        if (answer.instance_id !== handles.bootstrap.instance_id || topic?.id !== id || topic.workspace_id !== outcome.id) {
          throw Error('The topic could not be confirmed.');
        }
        const link = rows.get(id);
        return { topic, dimmed: this.outline.dimming?.topicDimmed(outcome.id, id),
          unread: link && this.outline.loadedTopic?.(link)?.unread,
          pending: this.commands.retained(handles, 'topic.update', { topic_id: id }),
          reading: this.commands.retained(handles, 'topic.read_through', { topic_id: id }) };
      }));
      for (const result of batch) {
        if (result.status === 'fulfilled') entries.push(result.value);
        else ++unavailable;
      }
    }
    return { entries, unavailable };
  }
  archiveRail(row, withSelection = true) {
    const { handles, folderSelection: selection, outcomes } = this.outline;
    const outcome = outcomes?.get(row.closest('.ol-outcome')?.dataset.workspaceId);
    if (!outcome || !selection?.ready(handles) || this.topicBatch || this.preparingArchive) return;
    const selected = withSelection && !selection.surface && selection.outcome === outcome && selection.hasRow(row);
    const rail = railArchivePlan(this.outline, outcome, row, selected);
    const current = () => this.outline.handles === handles && selection.ready(handles) && rail.matches() &&
      row.isConnected && outcomes.get(outcome.id) === outcome;
    this.preparingArchive = true;
    return this.perform(handles, async () => {
      const { entries, unavailable } = await this.batchTopics(handles, selection, outcome, rail.ids, current);
      if (!current()) return;
      const eligible = topicBatchItems(entries, handles.bootstrap.actor).find(item => item.key === 'archive')?.entries ?? [];
      rail.kept = entries.length - eligible.length;
      rail.unavailable = unavailable;
      const choice = { field: 'archived', value: true, past: 'Archived', entries: eligible, rail };
      await this.runTopicBatch(handles, selection, outcome, choice, rail.matches);
    }).finally(() => { this.preparingArchive = false; });
  }
  async runTopicBatch(handles, selection, outcome, choice, matchesSelection) {
    if (this.topicBatch) return;
    this.topicBatch = true;
    const fromRun = this.outline.run;
    this.topicBatchAfterClose = null;
    const { field, value, entries } = choice;
    const active = () => this.outline.handles === handles && handles.readable?.() !== false;
    const closes = field === 'archived' && value || field === 'state' && value === 'done';
    const openId = closes && handles.route?.kind === 'topic' ? handles.route.id : null;
    const failed = new Set(), archiveUndo = [];
    let saved = 0, unconfirmed = 0, closedOpen = false;
    const open = entries.find(entry => entry.topic.id === openId);
    const checkDeparture = openId && choice.rail?.checkOpen === openId && !open;
    const stillHere = checkDeparture && handles.navigationCurrent?.();
    const ordered = open ? [...entries.filter(entry => entry !== open), open] : entries;
    try {
      if (choice.rail) await deleteRailFolders(choice.rail, selection, outcome, handles, this.commands, active);
      for (const { topic } of ordered) {
        if (!active()) break;
        try {
          if (field === 'read') {
            if (!await this.commands.readTopic(handles, topic.id, active)) continue;
          } else if (field === 'dimmed') {
            const dimming = this.outline.dimming;
            const before = dimming?.topicDimmed(outcome.id, topic.id);
            if (before === value) continue;
            if (typeof before !== 'boolean' || !dimming.setTopicDimmed(outcome.id, topic.id, value)) {
              failed.add(topic.id); continue;
            }
          } else {
            const args = field === 'state' ? { state: value, keep_note: true } : { archived: value };
            const envelope = topicUpdateEnvelope(handles.bootstrap, topic, args, topicFieldFences(topic, field));
            const useClose = topic.id === openId && handles.closeTopic;
            if (useClose) closedOpen = true;
            const receipt = useClose ? await handles.closeTopic(topic, envelope) : await this.commands.send(handles, envelope);
            if (receipt?.status !== 'committed' || receipt.result?.topic_id !== topic.id || receipt.result[field] !== value) {
              if (receipt?.status !== 'rejected') ++unconfirmed;
              failed.add(topic.id); continue;
            }
            if (field === 'archived' && value) archiveUndo.push({ topic, receipt, useClose: Boolean(useClose) });
          }
          ++saved;
        } catch (error) {
          if (error.receipt?.status !== 'rejected') ++unconfirmed;
          failed.add(topic.id);
        }
      }
      // A folder receipt only counts archived topics. Confirm the displayed
      // topic itself was archived before leaving it. Do not close a kept home
      // or override a newer navigation, and never send a second topic write.
      if (checkDeparture && active() && choice.rail.deleted.some(result => result.topics_archived)) {
        try {
          const answer = await handles.view('topic', { topic_id: openId }, 'foreground');
          if (active() && stillHere?.() !== false && answer.instance_id === handles.bootstrap.instance_id &&
              answer.topic?.id === openId && answer.topic.workspace_id === outcome.id && answer.topic.archived === true) {
            closedOpen = true;
            await handles.open({ kind: 'workspace', id: outcome.id }, outcome.item.title);
          }
        } catch (error) {
          // A failed read or departure must not discard the confirmed Undo.
          if (active() && !reportScriptFault(error)) this.notice(new Error('Could not check the open topic. Reopen it to see its status.', { cause: error }));
        }
      }
      const binding = bindingOf(handles.bootstrap);
      const sameReader = next => next && next.readable?.() !== false &&
        JSON.stringify(bindingOf(next.bootstrap)) === JSON.stringify(binding);
      const destination = next => this.outline.run === fromRun + 1 &&
        next?.route?.kind === 'workspace' && next.route.id === outcome.id;
      const arrived = next => closedOpen && destination(next) && sameReader(next);
      const result = { selection, outcome, choice, matchesSelection, failed, unconfirmed, saved, archiveUndo, sameReader };
      const now = this.outline.handles;
      if (arrived(now)) {
        this.showTopicBatchResult(now, result, true);
      } else if (active() || closedOpen && this.outline.run === fromRun + 1 && (!now || destination(now))) {
        if (closedOpen) {
          // Closing the open topic can retire its page before the last receipt arrives.
          this.topicBatchAfterClose = next => {
            if (arrived(next)) this.showTopicBatchResult(next, result, true);
          };
        }
        if (active()) this.showTopicBatchResult(now, result);
      }
    } finally {
      this.topicBatch = false;
    }
  }
  showTopicBatchResult(now, result, departed = false) {
    const { selection, outcome, choice, matchesSelection, failed, unconfirmed, saved, archiveUndo, sameReader } = result;
    const rail = choice.rail;
    const keptSelection = (!rail || rail.selected) && (matchesSelection() || departed && !selection.size);
    if (keptSelection) {
      selection.clear();
      if (failed.size) {
        selection.outcome = this.outline.outcomes.get(outcome.id) ?? outcome;
        selection.ids = new Set(failed);
        selection.paint();
      }
    }
    if (rail) {
      if (saved || rail.deleted.length) {
        void refreshRailArchive(this.outline, now, outcome, rail).catch(error => this.notice(error));
        if (!departed) now.menuChanged?.();
      }
    } else if (choice.field === 'dimmed') this.outline.dimming?.paint();
    else if (saved && !departed) { this.outline.reload(); now.menuChanged?.(); }
    const { past } = choice;
    const failures = failed.size - unconfirmed;
    const words = [saved || failed.size ? `${past} ${saved} of ${saved + failed.size}.` : 'Nothing needed to change.'];
    const retained = count => keptSelection ? ` and ${count === 1 ? 'is' : 'are'} still selected` : '';
    if (failures) words.push(`${failures} couldn't be ${past.toLowerCase()}${retained(failures)}.`);
    if (unconfirmed) words.push(`${unconfirmed} ${unconfirmed === 1 ? 'is' : 'are'} unconfirmed${keptSelection ? ' and still selected' : ''}.`);
    this.dismissUndo?.();
    const folderUndos = rail?.deleted.length ?? 0;
    const undo = archiveUndo.length || folderUndos ? async () => {
      const owner = this.outline.handles;
      if (!sameReader(owner)) return;
      const active = () => this.outline.handles === owner && owner.readable?.() !== false;
      // Capture the person's place before the first inverse can yield.
      const undoFocus = rail && railFocus(this.outline);
      const folders = folderUndos ? await restoreRailFolders(rail, selection, owner, this.commands, active) : null;
      let restored = folders?.restored ?? 0;
      for (const { topic, receipt, useClose } of archiveUndo) {
        if (this.outline.handles !== owner || owner.readable?.() === false) break;
        try {
          if (useClose) {
            if (await owner.undoTopicClose?.(receipt.operation_id)) ++restored;
          } else {
            const envelope = topicUpdateEnvelope(owner.bootstrap, topic, { archived: false }, { archived: true });
            const { result } = await this.commands.send(owner, envelope);
            if (result?.topic_id === topic.id && result.archived === false) ++restored;
          }
        } catch { /* Leave any topic the service did not restore as it stands. */ }
      }
      if (this.outline.handles === owner) {
        if (restored) {
          if (rail) void refreshRailArchive(this.outline, owner, outcome, rail, undoFocus).catch(error => this.notice(error));
          else this.outline.reload();
          owner.menuChanged?.();
        }
        const total = archiveUndo.length + folderUndos;
        this.dismissUndo = rail ? showDossierUndo(this.outline.doc, railRestoreWords(restored, total, folders),
          null, undefined, 'Undo', { tone: restored === total ? 'note' : 'trouble', onNotice: wrapRailArchive })
          : showDossierUndo(this.outline.doc, `Brought back ${restored} of ${total}.`);
        if (rail && restored === total) this.dismissRestored = this.dismissUndo;
      }
    } : null;
    const status = rail ? railArchiveWords(rail, archiveUndo, failed.size, unconfirmed) : words.join(' ');
    const trouble = failed.size || rail?.refused || rail?.unknown || rail?.unavailable;
    this.dismissUndo = showDossierUndo(this.outline.doc, status, undo, undefined, 'Undo',
      { tone: trouble ? 'trouble' : undefined, preserveFocus: Boolean(rail), onNotice: rail ? wrapRailArchive : undefined });
  }
  async open(row, at = null, { topicOnly = false, focusKey = null, home = null } = {}) {
    const outline = this.outline, handles = home?.handles ?? outline.handles, serial = ++this.serial;
    if (!handles || row.isConnected === false || handles.readable?.() === false) return;
    if (!home && outline.folderSelection?.moves?.attention(row)) return;
    this.dismissRestored?.();
    this.dismissRestored = null;
    this.menu?.close(false); this.menu = null; this.pending = row;
    const workspaceId = row.dataset.workspaceId, target = row.pageTarget, topicId = row.dataset.topicId, pageId = row.dataset.pageId;
    const outcome = outline.outcomes?.get(row.closest?.('.ol-outcome')?.dataset.workspaceId);
    const folder = this.folderAt(row, outcome);
    const current = () => serial === this.serial && (home ? handles.current() : outline.handles === handles) && handles.readable?.() !== false && row.isConnected !== false &&
      (workspaceId ? row.dataset.workspaceId === workspaceId : topicId ? row.dataset.topicId === topicId : row.pageTarget === target && row.dataset.pageId === pageId);
    if (row.matches?.('a.ol-conversation-control')) {
      this.showFolderMenu(row, at, this.linkItems(row, [], current), 'Conversation');
      return;
    }
    if (row.starredPicture) {
      const items = starredPictureMenu(outline.doc, handles, row.starredPicture, current, words => this.notice(words, row));
      this.showFolderMenu(row, at, items, 'Image');
      return;
    }
    const selection = outline.folderSelection;
    if (row.matches?.('button.ol-folder-name') && folder?.button === row) {
      const disabled = !selection.ready(handles);
      const revision = folder.folder.revision;
      const parent = outcome.folders.rows.get(folder.folder.parent_id)?.folder.name ?? 'the top level';
      const sameFolder = () => current() && folder.folder.revision === revision &&
        outcome.folders.rows.get(folder.folder.id) === folder;
      const act = mode => () => sameFolder() &&
        selection.changeFolder(mode, outcome, folder);
      const folderMoves = outline.folderMoves;
      const choices = () => folderMoves.targets(outcome, folder)?.destinations() ?? [];
      const moveMenu = () => {
        if (!sameFolder()) return;
        const items = choices().map(({ id, name, here, description }) => ({
          key: id ?? 'top', label: here ? `${name} · here` : name, disabled: here,
          description, tooltip: description ? `${name} (${description})` : name,
          glyph: id === null ? 'up' : 'dossier-closed',
          act: () => sameFolder() && folderMoves.move(outcome, folder, folderMoves.targets(outcome, folder)?.place(id)),
        }));
        const onBack = () => sameFolder() && this.open(row, at, { focusKey: 'move-folder' });
        items.push({ key: 'back', label: 'Back', glyph: 'undo', separator: true, act: onBack });
        this.showFolderMenu(row, at, items, 'Move folder to', { onBack });
      };
      const selected = selection.outcome === outcome && !selection.surface && selection.hasRow(row) && selection.size > 1;
      const members = selected ? [...selection.marked] : [];
      this.showFolderMenu(row, at, [
        { key: 'new-topic-inside', label: 'New topic inside', glyph: 'topic',
          act: () => sameFolder() && folder.newTopic.click() },
        { key: 'new-folder-inside', label: 'New folder inside', glyph: 'folder-plus', disabled, act: act('inside') },
        { key: 'rename-folder', label: 'Rename folder', glyph: 'pencil', disabled, act: act('rename') },
        { key: 'move-folder', label: 'Move to', glyph: 'moveto', submenu: true,
          disabled: !folderMoves.ready(outcome, handles) || !choices().some(choice => !choice.here), act: moveMenu },
        ...(selected ? [{ key: 'archive-selection', glyph: 'trash', disabled, separator: true,
          label: selection.ids.size ? 'Archive topics and delete folders' : 'Delete selected folders',
          act: () => sameFolder() && members.length === selection.marked.size &&
            members.every(link => selection.marked.has(link)) && this.archiveRail(row) }] : []),
        { key: 'ungroup-folder', label: 'Ungroup', glyph: 'up', separator: true, disabled,
          description: `Its topics and subfolders move up to ${parent}.`, act: act('delete') },
        { key: 'delete-folder', label: 'Delete folder', glyph: 'trash', disabled,
          description: 'Also archives the topics inside.',
          keys: outline.phone ? undefined : selection.mac ? '⌘⌫' : 'Ctrl+Backspace',
          act: () => sameFolder() && this.archiveRail(row, false) },
      ], 'This folder', { focusKey });
      return;
    }
    if (!topicOnly && topicId && outcome && selection?.outcome === outcome && selection.ids.has(topicId)) {
      this.selectionMenu(row, at, outcome, current, focusKey);
      return;
    }
    const topicItems = (topic, includeUnavailable = false) => topicMenuItems(topic, { actor: handles.bootstrap.actor, includeUnavailable,
      readingMode: row.id === 'topic-menu',
      act: key => current() && this.perform(handles, () => this.topicAction(topic, key, handles, row)) });
    const label = workspaceId ? 'This outcome' : topicId ? 'This topic' : pageId ? 'This page' : 'This message';
    const hotkeys = !home && !row.matches?.('button.ol-tile') ? railHotkeysFor(outline.doc) : null;
    const withRailActions = items => {
      if (topicId) {
        const dimmed = outline.dimming?.dimmed(row);
        if (typeof dimmed === 'boolean') {
          const choice = { key: 'dim', label: dimmed ? 'Undim' : 'Dim', glyph: 'all',
            act: () => current() && this.perform(handles, () => outline.dimming.toggle(row)) };
          const copy = items.findIndex(item => item.key === 'copy');
          items.splice(copy < 0 ? items.length : copy, 0, choice);
        }
      }
      const alias = topicId ? this.aliasAction(row, outcome, current) : null;
      if (alias) items.push(alias);
      items.push(...(hotkeys?.menuItems(row, current) ?? []));
      return pageId ? items : this.linkItems(row, items, current);
    };
    let pageTitle;
    const show = (items, status = null) => {
      const render = pageId && this.show === openMessageMenu ? openNotebookMenu : this.show;
      const menu = render({ anchor: row, at, items, label, sheet: true, heading: askHeading(row),
        ...(workspaceId && { fit: true, markExpanded: !row.matches?.('a.ol-name') }),
        ...(row.openResource && { heading: pageTitle || row.title, markExpanded: false }), doc: outline.doc, win: outline.doc.defaultView,
        scrollContainer: at ? row.closest?.('.rail') : null, status });
      hotkeys?.decorateMenu(menu, items, at);
      return menu;
    };
    let provisional = null;
    try {
      let items;
      if (workspaceId) {
        const answer = await handles.view('workspace', { workspace_id: workspaceId }, 'foreground');
        if (!current()) return;
        if (answer.instance_id !== handles.bootstrap.instance_id || answer.workspace?.id !== workspaceId) throw Error('The outcome could not be confirmed.');
        let following = home ? null : outline.following;
        let dimmed = home ? null : outline.dimming?.dimmed(row);
        if (home && handles.bootstrap.actor_kind === 'human') {
          try {
            const preference = await handles.view('unfollowed_outcomes', {}, 'foreground');
            if (!current()) return;
            following = new OutcomeFollowing();
            following.accept(preference, handles.bootstrap.instance_id);
          } catch (error) {
            if (!current()) return;
            if (readFailure(error).code !== 'UNKNOWN_VIEW') throw error;
          }
          outline.dimming.bind(handles.bootstrap.instance_id, handles.bootstrap.actor, handles);
          dimmed = outline.dimming.dimmedOutcome(workspaceId);
        }
        const visibility = outline.outcomeVisibility?.(workspaceId, home);
        items = outcomeMenuItems(answer.workspace, { actor: handles.bootstrap.actor, dimmed, following,
          act: (key, revision) => current() && (home
            ? this.homeAction(home, answer.workspace, key, revision, current)
            : this.perform(handles, () => this.outcomeAction(answer.workspace, key, row, handles, revision))) });
        if (visibility) {
          items[0].separator = true;
          items.unshift({ ...visibility, separator: false, act: () => {
            if (!current()) return;
            const latest = outline.outcomeVisibility(workspaceId, home);
            if (!latest.disabled && latest.key === visibility.key) latest.act();
          } });
        }
      } else if (topicId) {
        const cached = outline.loadedTopic?.(row);
        if (cached?.id === topicId && cached.kind !== 'conversation') {
          // Hold every action's place from the first paint. The fresh topic
          // decides which actions can run and supplies their field fences.
          const actions = withRailActions(topicItems(cached, true)).map(item =>
            ({ ...item, awaiting: !['open-link-tab', 'settings', 'copy'].includes(item.key) }));
          this.menu = provisional = show(actions, 'Checking…');
          if (provisional) this.pending = null;
        }
        const answer = await handles.view('topic', { topic_id: topicId }, 'foreground');
        if (!current()) return;
        if (answer.instance_id !== handles.bootstrap.instance_id || answer.topic?.id !== topicId) {
          throw Object.assign(Error('The topic could not be confirmed.'), { code: 'INVALID_BINDING' });
        }
        items = topicItems(answer.topic);
      } else if (pageId) {
        const scope=row.notebookScope??{kind:'topic',id:target?.id};
        const answer = await handles.view('memory_current', { item_id: pageId }, 'foreground');
        if (!current()) return;
        if (answer.instance_id !== handles.bootstrap.instance_id || answer.source_ref?.kind !== 'memory' || answer.source_ref.id !== pageId ||
            !['topic','workspace'].includes(scope.kind) || answer.owner_scope?.kind !== scope.kind || answer.owner_scope.id !== scope.id) throw Error('The Notebook page could not be confirmed.');
        pageTitle = answer.title;
        items = handles.notebookMenu(answer, row, (key, label) => current() && this.perform(handles, () => handles.notebookMenuAction(answer, key, label, row, this.commands, words => this.notice(words))));
        if (row.openResource) items.unshift({ key: 'open', label: 'Open in window', glyph: 'openpage',
          act: () => current() && row.openResource() });
      } else {
        if (target?.kind !== 'topic' || target.message !== row.dataset.dossierId) return;
        const answer = await handles.view('topic_messages', { topic_id: target.id, message_ids: [target.message] }, 'foreground');
        if (!current()) return;
        const item = answer.items?.[0];
        if (answer.instance_id !== handles.bootstrap.instance_id || answer.items?.length !== 1 || item.id !== target.message ||
            item.topic_id !== target.id || item.stack_position?.root_id !== target.message) throw Error('The dossier could not be confirmed.');
        items = handles.dossierMenu(item, row, (key, label) => this.perform(handles, () => this.dossierAction(item, key, label, row, handles)), words => this.notice(words));
      }
      if (!current()) return;
      items = withRailActions(items);
      if (provisional) provisional.settle(items);
      else if (items.length) this.menu = show(items);
    } catch (error) {
      if (!current()) return;
      if (provisional) {
        const { kind, code } = readFailure(error);
        const accessChanged = ['forbidden', 'authority', 'reconnect'].includes(kind);
        const words = accessChanged ? 'Topic access changed.' :
          busyCode(code) ? 'Topic is busy. Reopen to retry.' :
          kind === 'retry' ? 'Topic read unavailable. Reopen to retry.' : 'Could not check topic. Reopen to retry.';
        provisional.settle(accessChanged ? [] : null, words);
      } else if (home) this.notice(error, row);
      else if (!reportScriptFault(error)) this.notice(Error(`The menu could not be opened: ${error.message}`, { cause: error }));
    }
    finally { if (serial === this.serial) this.pending = null; }
  }
  async topicAction(topic, key, handles, opener) {
    if (this.outline.handles !== handles || handles.readable?.() === false) throw Error('The page changed. Open the menu again.');
    if (key === 'archive' && !topic.archived && this.outline.folderSelection &&
        opener?.matches('a.nav-item[data-topic-id]') && this.outline.list.contains(opener)) {
      const batch = this.archiveRail(opener, false);
      if (batch) return batch;
    }
    if (key === 'copy') {
      const link = new URL(routeHref({ kind: 'topic', id: topic.id }), this.outline.doc.defaultView.location.href).href;
      await this.copyLink(link, handles, false);
      return;
    }
    if (key === 'up' || key === 'down') return this.outline.moveTopic(topic.id, key === 'up' ? -1 : 1, opener);
    if (key === 'rename' && !this.outline.phone && opener?.matches('a.nav-item[data-topic-id]')) {
      const outcome = this.outline.outcomes.get(opener.closest('.ol-outcome')?.dataset.workspaceId);
      if (outcome && this.outline.topicRename.allows(outcome, topic)) return this.outline.topicRename.start(outcome, topic, opener);
    }
    if (handles.route?.kind === 'topic' && handles.route.id === topic.id && handles.topicMenuAction &&
        await handles.topicMenuAction(topic, key, opener) !== false) return;
    if (this.outline.handles !== handles || handles.readable?.() === false) return;
    if (key === 'rename' || key === 'settings') return this.outline.open({ kind: 'topic', id: topic.id, act: 'topic-' + key }, topic.title);
    if (key === 'state' || key === 'archive') {
      const field = key === 'state' ? 'state' : 'archived';
      const args = key === 'state' ? { state: topic.state === 'done' ? 'active' : 'done', keep_note: true } : { archived: !topic.archived };
      const envelope = topicUpdateEnvelope(handles.bootstrap, topic, args, topicFieldFences(topic, field));
      if (handles.closeTopic && (args.archived === true || args.state === 'done')) await handles.closeTopic(topic, envelope);
      else await this.commands.send(handles, envelope);
    } else if (key === 'read') {
      if (!await this.commands.readTopic(handles, topic.id, () => this.outline.handles === handles && handles.readable?.() !== false)) return;
    } else return false;
    if (this.outline.handles === handles) { this.notice('Saved.'); this.outline.reload(); handles.menuChanged?.(); }
  }
  async outcomeAction(workspace, key, row, handles, revision) {
    if (this.outline.handles !== handles) { this.notice('The page changed. Open the menu again.'); return; }
    if (key === 'copy') {
      const link = new URL(routeHref({ kind: 'workspace', id: workspace.id }), this.outline.doc.defaultView.location.href).href;
      await this.copyLink(link, handles);
      return;
    }
    if (key === 'new-topic' || key === 'new-folder') {
      const outcome = this.outline.outcomes.get(workspace.id);
      if (!outcome) return;
      if (outcome.li.hidden) this.outline.setOpen(outcome, true);
      if (key === 'new-topic') return outcome.newTopic.click();
      return this.outline.createFolder(workspace.id);
    }
    if (key === 'dim') return this.outline.dimming?.toggle(row);
    if (key === 'follow') return this.outline.setUnfollowed(workspace.id, false, revision);
    if (key === 'unfollow' || key === 'stand-in') return this.outline.chooseStandIn(workspace, key === 'stand-in');
    if (key === 'up' || key === 'down') { this.outline.moveOutcome(workspace.id, key === 'up' ? -1 : 1); return; }
    if (key === 'rename') {
      if (handles.route?.kind === 'workspace' && handles.route.id === workspace.id && handles.outcomeMenuChoice) {
        return handles.outcomeMenuChoice(key);
      }
      return this.outline.open({ kind: 'workspace', id: workspace.id, act: 'outcome-rename' }, workspace.title);
    }
    if (key === 'onboarding') return this.outline.open({ kind: 'workspace', id: workspace.id, act: 'onboarding' }, workspace.title);
    await this.commands.end(handles, workspace, key);
    if (this.outline.handles === handles) { this.notice('Outcome updated.'); this.outline.reload(); }
  }
  // Refresh already owns the read. Observe its actual row, without making
  // the menu or Undo wait for that read, or timing compensating writes.
  async railStar(handles, item, starred, save) {
    const timing = timingCall(handles, 'beginTiming', 'star');
    const observation = timing && { timing, sent: false, confirmed: true };
    const current = () => this.outline.handles === handles && handles.current?.() !== false && handles.readable?.() !== false;
    let restore;
    try { restore = await save(observation); }
    catch (error) {
      // A linked Unfold can fail after Star committed, before any rail refresh.
      if (starred && observation?.sent && observation.confirmed) timingCall(timing, 'finish', 'incomplete', 'retired');
      else timingCall(timing, 'finish', 'failed', error.receipt ? 'refused' : 'unknown');
      throw error;
    }
    if (this.outline.handles !== handles || !starred && handles.readable?.() === false) {
      timingCall(timing, 'finish', 'incomplete', 'retired');
      return;
    }
    if (starred) this.notice('Saved.');
    handles.menuChanged?.();
    const rail = this.outline.dossiers, state = rail.states?.get(item.topic_id), before = state?.stars;
    const refreshed = rail.refresh();
    if (timing) {
      const retire = () => timingCall(timing, 'finish', 'incomplete', 'retired');
      Promise.resolve(refreshed).then(() => {
        if (!observation.sent || !observation.confirmed || !current() || rail !== this.outline.dossiers ||
            !state || state !== rail.states.get(item.topic_id) || state.error || state.stale || !state.box.isConnected ||
            state.stars === before || state.busy) return retire();
        const id = item.stack_position?.root_id ?? item.id;
        const listed = state.stars.some(star => star.dossier.id === id);
        if (listed !== starred || Boolean(state.links.get(id)?.isConnected) !== starred) return retire();
        finishPaint(timing, 'star_confirmed_dom');
      }).catch(retire);
    }
    return restore;
  }
  async dossierAction(item, key, label, row, handles) {
    if (key === 'Copy Link') {
      const link = new URL(routeHref({ kind: 'topic', id: item.topic_id, message: item.id }), this.outline.doc.defaultView.location.href).href;
      await this.copyLink(link, handles);
      return;
    }
    if (key === 'star' && label === 'Unstar') {
      const current = () => this.outline.handles === handles && handles.readable?.() !== false;
      const refresh = () => { handles.menuChanged?.(); this.outline.dossiers.refresh(); };
      const restore = await this.railStar(handles, item, false, observation => this.commands.unstar(handles, item, observation));
      if (!current() || !restore) return;
      this.dismissUndo?.();
      const reverse = () => {
        this.dismissUndo?.();
        if (current()) this.perform(handles, async () => { await restore(); if (current()) refresh(); });
        return false;
      };
      const undo = handles.rememberDossierUndo?.(reverse, { kind: 'rail-dossier-unstar' }) ?? reverse;
      const title = row.title || 'Dossier';
      this.dismissUndo = showDossierUndo(this.outline.doc, `Unstarred “${title}”`, undo, title, 'Undo');
      return;
    }
    if (handles.route?.kind === 'topic' && handles.route.id === item.topic_id && handles.dossierMenuChoice &&
        await handles.dossierMenuChoice(item.id, key, label, row) !== false) return;
    if (key === 'star') return this.railStar(handles, item, true,
      observation => this.commands.message(handles, item, key, label, observation?.timing, observation));
    if (key === 'fold') {
      const timing = label !== 'Unfold' ? timingCall(handles, 'beginTiming', 'fold') : null;
      try {
        await this.commands.message(handles, item, key, label, timing);
        if (this.outline.handles === handles) {
          this.notice('Saved.');
          handles.menuChanged?.();
          this.outline.dossiers.refresh();
          finishPaint(timing, 'fold_dom');
        }
      } finally { finishUnpainted(timing, 'fold_dom'); }
      return;
    }
    if (key === 'Mark read' || key === 'Mark unread') return handles.markMenu(item, key === 'Mark unread');
    return this.outline.open({ kind: 'topic', id: item.topic_id, message: item.id, land: true, ...dossierMenuRoute(key) }, row.title);
  }
  async perform(handles, act) {
    if (this.outline.handles !== handles || handles.readable?.() === false) { this.notice('The page changed. Open the menu again.'); return; }
    try {
      if (await act() === false && this.outline.handles === handles) this.notice('The action was not performed because the destination did not open.');
    } catch (error) {
      if (this.outline.handles === handles && !error.checking && !reportScriptFault(error))
        this.notice(Error(`The action could not be performed: ${error.message}`, { cause: error }));
    }
  }
}
