export const rails = '#threads a[data-thread-id], #all-threads a[data-thread-id], #outline a[data-topic-id], #thread-title';
export const threadId = node => node?.id === 'thread-title' ? node.ownerDocument.getElementById('messages').dataset.threadId :
  node?.dataset.threadId;
