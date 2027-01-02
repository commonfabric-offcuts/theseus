const currentThread = '.thread-title-button, #thread-more, #held-more, #window-actions, [data-thread-choice]';
export const rails = '#threads a[data-thread-id], #topic-list a[data-thread-id], #all-threads a[data-thread-id], #outline a[data-topic-id], ' + currentThread;
export const threadId = node => node?.matches(currentThread) ? node.ownerDocument.getElementById('messages').dataset.threadId :
  node?.dataset.threadId;

// The link owns the keyboard shortcut and focus stop. Keep pointer hits on
// the glyph separate from the row's title, count and navigation.
export function railActions(doc) {
  const dots = doc.createElement('i');
  dots.className = 'rail-actions';
  dots.setAttribute('aria-hidden', 'true');
  return dots;
}

// Pages loaded by More are outside the reader's working set. Retain only
// the action fields owned by the list, never a fetched message.
export const pagedThreads = new WeakMap();

export const hasMessageActions = item => item && !item.removal && !item.withheld && !item.withdrawal &&
  !item.acts?.trashed && !item.stack_position?.trashed;
