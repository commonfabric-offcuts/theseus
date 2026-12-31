import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverContent } from './src/cover-content.mjs';
import { threadsOf } from './src/threads.mjs';

const strip = '| Slot | Work |\n|---|---|\n| Now | [Read](https://example.org/) |\n| NEXT | A \\| B |';

test('How supplies steps ahead of other fields, preserving Markdown, extra sections and Unicode', () => {
  const item = coverContent({ birth: { nature: 'feature', done_when: 'Checked.' },
    stands: 'Ready.', sections: [{ key: 'how', text: '🌱 First\n\n' + strip + '\n\nThen.' },
      { key: 'what', text: 'Work' }, { key: 'who', text: '  ' }] });
  assert.equal(item.kind, 'Build');
  assert.equal(item.done, 'Checked.');
  assert.equal(item.now, '[Read](https://example.org/)');
  assert.equal(item.next, 'A | B');
  assert.deepEqual(item.tabs.map(tab => tab.key), ['what', 'how']);
  assert.match(item.tabs[1].text, /^🌱 First\s+Then\.$/);
  assert.deepEqual(coverContent({ sections: [{ key: 'how', text: strip }] }).tabs, []);
});

test('never discard a mixed table or interpret a code example as progress', () => {
  const mixed = strip + '\n| Waiting | Tickets |';
  const example = ['~~~', strip, '~~~'].join('\n');
  assert.equal(coverContent({ stands: example }).now, undefined);
  assert.equal(coverContent({ stands: mixed }).stands, mixed);
  assert.equal(coverContent({ stands: mixed }).next, 'A | B');
  const other = strip.replace('Work', 'Status').replace('A \\| B', 'Done');
  const item = coverContent({ stands: other, sections: [{ key: 'how', text: strip }] });
  assert.equal(item.next, 'A | B');
  assert.equal(item.stands, other);
});

test('an unloaded root supplies its cover and refresh revision from the thread projection', () => {
  const leaf = { id: 'leaf', reply_to: 'root', seq: 4, author_id: 'leaf-author', body: 'Reply.',
    stack_position: { root_id: 'root', at: { acts: 3, messages: 4 },
      cover: { stands: 'Still here.', refresh_revision: 3 }, cover_revision: 9 } };
  const [thread] = threadsOf({ reader: 'reader', messages: new Map([['leaf', leaf]]) });
  assert.equal(thread.id, 'root');
  assert.equal(thread.cover.stands, 'Still here.');
  assert.equal(thread.cover.revision, 9);
  assert.equal(thread.cover.refresh_revision, 3);
});
