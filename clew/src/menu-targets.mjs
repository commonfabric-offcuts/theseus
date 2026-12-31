const currentThread = '.thread-title-button, #thread-more, #held-more, #window-actions, [data-thread-choice]';
export const rails = '#threads a[data-thread-id], #all-threads a[data-thread-id], #outline a[data-topic-id], ' + currentThread;
export const threadId = node => node?.matches(currentThread) ? node.ownerDocument.getElementById('messages').dataset.threadId :
  node?.dataset.threadId;
