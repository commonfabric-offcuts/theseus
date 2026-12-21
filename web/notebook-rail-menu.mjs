import { notebookMenuItems } from './notebook-page.mjs';
import { notebookActionEnvelope } from './notebook-writing.mjs';
import { notebookSheetMenuItems } from './notebook-sheet.mjs';
import { pageLink } from './links.mjs';
import { copyText, copyLinkWithNotice } from './message-menu.mjs';
import { copyWordsChoice, hasClipboardWords, notebookClipboard } from './copy-words.mjs';
import { openNotebookMenu } from './notebook-menu.mjs';

// The rail borrows the actual page list. Metadata suffices to draw an unopened
// page's choices; only an explicit choice may ask the sheet to open its writer.
function syncLoadedStar(loaded, source) {
  const w = loaded?.writing;
  if (w?.pageState && !w.actionPending && !w.actionRunning &&
      Number.isSafeInteger(source?.star_revision) && source.star_revision > (w.pageState.star_revision ?? 0)) {
    w.pageState = { ...w.pageState, starred: Boolean(source.starred), star_revision: source.star_revision };
    if ((loaded.pendingStarVersion ?? 0) <= source.star_revision) loaded.pendingStarVersion = 0;
    loaded.writingChanged?.();
  }
}

export class NotebookRailMenu {
  constructor({ loaded, open, layout, mode, current, changed, notice, noticeLine, tag = null, copy = copyText, show = openNotebookMenu }) {
    Object.assign(this, { loaded, open, layout, mode, current, changed, notice, noticeLine, copy, show, tag });
  }
  items(source, choose, doc, row) {
    const id = source.source_ref.id, loaded = this.loaded(id);
    syncLoadedStar(loaded, source);
    const page = loaded ?? {
      writing: { pageState: source, deleted: source.deleted, reading: !source.reader_may_write },
      readOnly: !source.reader_may_write, mode: this.mode(id), drafted: () => source.draft === true,
      copyWordsItem: typeof source.body === 'string' ? () => this.copyWords(source, {doc}) : null,
      menuExtras: position => notebookSheetMenuItems(this.layout(), position),
    };
    const items = loaded ? loaded.menuItems({ rail: true }) : notebookMenuItems(page);
    // A loaded writer can predate the menu's permission read.
    const choices = items.filter(item => item.key !== 'delete' || source.reader_may_delete && !source.deleted)
      .map(item => ({ ...item, act: () => choose(item.key, item.label) }));
    const target = row?.railTagResource?.target;
    if (this.tag && !source.deleted && source.owner_scope.kind === 'topic' && target?.page_id === id &&
        target.topic_id === source.owner_scope.id) {
      const beforeStart = choices.findIndex(item => item.place === 'start');
      choices.splice(beforeStart < 0 ? choices.length : beforeStart, 0,
        { key: 'tags', label: 'Tags…', glyph: 'dossier', act: () => choose('tags', 'Tags…') });
    }
    return choices;
  }
  copyWords(source, {doc, handles, notice = this.notice} = {}) {
    const choice = copyWordsChoice({ empty: !hasClipboardWords(source.body),
      contents: () => notebookClipboard(source.body, this.mode(source.source_ref.id), null, doc),
      status: notice, doc, current: () => !handles || this.current(handles) });
    return { ...choice, key: 'copy-text' };
  }
  async act(source, key, label, row, commands, handles, notice) {
    if (!this.current(handles)) return false;
    if (key === 'tags') return this.tag?.(row) ?? false;
    const id = source.source_ref.id, loaded = this.loaded(id);
    syncLoadedStar(loaded, source);
    const invoke = async (page, choice) => {
      if (key !== 'delete' || !row?.openResource) return choice.act();
      if (!source.reader_may_delete || source.deleted) throw Error('The page changed. Open its menu again.');
      const writer = page.writing;
      await choice.act();
      if (this.current(handles)) page.deleteUI?.offerUndo(writer);
    };
    const choiceOf = page => page?.menuItems({rail:true}).find(item => item.key === key && item.label === label && !item.disabled);
    if (key === 'copy-text') {
      const choice = loaded ? loaded.copyWordsItem({notice}) : this.copyWords(source, {doc:row.ownerDocument, handles, notice});
      if (choice.label !== label || choice.disabled) throw Error('The page changed. Open its menu again.');
      return choice.act();
    }
    if (loaded) {
      const choice = choiceOf(loaded);
      if (!choice) throw Error('The page changed. Open its menu again.');
      return invoke(loaded, choice);
    }
    if (key === 'star') {
      await commands.send(handles, notebookActionEnvelope(handles.bootstrap, id, source, 'memory.star', { starred: !source.starred }));
      if (this.current(handles)) { this.notice('Saved.'); this.changed(); } return;
    }
    if (key === 'copy') {
      const link = pageLink(source.owner_scope, id), line = this.noticeLine?.();
      await copyLinkWithNotice(link, { copy: text => this.copy(text), line, notice: words => this.notice(words), selectionHint: false,
        current: () => this.current(handles) && this.noticeLine?.() === line });
      return;
    }
    // Opening may wait for reading/recovery. A departed run cannot invoke a
    // returned writer, and a changed choice must be made again from that writer.
    if (!await this.open(id, { opener: row }) || !this.current(handles)) return false;
    const page = this.loaded(id), choice = choiceOf(page);
    if (!choice) throw Error('The page changed. Open its menu again.');
    // Delete acts on arrival too: the opened page's own Delete runs it through the delete owner, which keeps its Undo.
    if (['text', 'cards', 'rename', 'start-topic', 'start-dossier', 'move-page', 'copy-page', 'delete'].includes(key)) return invoke(page, choice);
    this.show({ anchor: page.more, items: page.menuItems(), label: 'This page', sheet: true, focusKey: key, doc: page.doc });
  }
}
