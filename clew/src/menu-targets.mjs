export const rails = '#threads a[data-thread-id], #topic-list a[data-thread-id], #all-threads a[data-thread-id], #outline a[data-topic-id], #thread-title, #held-more, #window-actions';
export const threadId = node => node?.id === 'thread-title' || node?.id === 'held-more' || node?.id === 'window-actions' ? node.ownerDocument.getElementById('messages').dataset.threadId :
  node?.dataset.threadId;
