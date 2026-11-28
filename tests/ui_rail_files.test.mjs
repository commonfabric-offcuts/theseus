import assert from 'node:assert/strict';
import test from 'node:test';
import { RailFiles } from '../web/rail-files.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const click = { preventDefault() {}, stopPropagation() {} };

function fixture() {
  const doc = miniDocument(), make = doc.createElement;
  doc.createElement = tag => Object.assign(make(tag), { after() {}, click() {}, ownerDocument: doc });
  doc.createElementNS = (_, tag) => doc.createElement(tag);
  const storage = new Map(), media = new Map(), operations = new Map(), sends = [], reads = [];
  const result = (r, value) => ({ instance_id: r.instance_id, kind: r.kind, operation_id: r.operation_id,
    recorded: true, status: 'committed', result: value });
  const topic = { id: 'topic-a' };
  const api = {
    async command(request) {
      sends.push(request);
      if (request.kind === 'media.begin') {
        media.set(request.target.media_id, request.args);
        return result(request, { media_id: request.target.media_id, media_revision: 1, state: 'pending' });
      }
      assert.equal(request.kind, 'message.post');
      operations.set(request.operation_id, result(request, { message_id: 'm-file', topic }));
      throw Error('The reply was lost.');
    },
    async upload(request) {
      const id = request.target.media_id;
      return result(request, { ...media.get(id), media_id: id, media_revision: 2, state: 'ready' });
    },
    async view(name, args) {
      reads.push([name, args]);
      return operations.get(args.operation_id);
    },
  };
  const bootstrap = { instance_id: 'instance', actor: 'person',
    authority: { authority_id: 'authority', authority_epoch: 'epoch' },
    limits: { attachment_count: 8, attachment_bytes: 1024, media_name_utf8_bytes: 100,
      image_bytes: 1024, media_file_bytes: 1024 } };
  const rail = { doc, win: { sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key) } }, handles: { api, bootstrap, topic, addFilesAllowed: () => true },
    sections: new Map([['images', { summary: doc.createElement('summary') }]]), changed() {} };
  return { rail, storage, sends, reads };
}

test('a cancelled picker or a picker belonging to a departed topic sends nothing', async () => {
  const f = fixture(), files = new RailFiles(f.rail);
  files.add.onclick(click);
  files.input.oncancel();
  files.input.files = [];
  await files.input.onchange();
  files.add.onclick(click);
  f.rail.handles = { ...f.rail.handles, topic: { id: 'topic-b' } };
  files.input.files = [new File(['one'], 'one.txt')];
  await files.input.onchange();
  assert.deepEqual(f.sends, []);
  assert.equal(f.storage.size, 0);
});

test('a file batch sends one ordinary message and the reopened control checks that exact post', async () => {
  const f = fixture(), files = new RailFiles(f.rail);
  files.add.onclick(click);
  files.input.files = [new File(['one'], 'one.txt'), new File(['two'], 'two.txt')];
  await files.input.onchange();
  const [first, second, post] = f.sends;
  assert.equal(f.sends.length, 3);
  assert.equal(post.kind, 'message.post');
  assert.deepEqual(post.target, { topic_id: 'topic-a' });
  assert.deepEqual(post.args, { body: 'Added 2 files.', attachments: [first, second].map(r => ({ id: r.target.media_id })) });
  assert.equal(f.storage.size, 1);
  const reopened = new RailFiles(f.rail);
  reopened.paint();
  await reopened.retry.onclick();
  assert.deepEqual(f.reads, [['operation', { operation_id: post.operation_id }]]);
  assert.equal(f.sends.length, 3);
  assert.equal(f.storage.size, 0);
});

function holdUpload(api) {
  const upload = api.upload;
  let release;
  const waiting = new Promise(resolve => {
    api.upload = request => new Promise(done => {
      release = async () => done(await upload(request));
      resolve();
    });
  });
  return { waiting, release: () => release() };
}

test('a publication receipt after Cancel cannot recreate its saved post', async () => {
  const f = fixture(), files = new RailFiles(f.rail), upload = holdUpload(f.rail.handles.api);
  files.add.onclick(click);
  files.input.files = [new File(['one'], 'one.txt')];
  const sending = files.input.onchange();
  await upload.waiting;
  files.cancel.onclick();
  await upload.release();
  await sending;
  assert.equal(f.storage.size, 0);
  assert.equal(files.batch(f.rail.handles), null);
  assert.deepEqual(f.sends.map(r => r.kind), ['media.begin']);
});

test('a completed upload repaints Retry in a newly opened view of the original topic', async () => {
  const f = fixture(), files = new RailFiles(f.rail), original = f.rail.handles;
  const upload = holdUpload(original.api);
  files.add.onclick(click);
  files.input.files = [new File(['one'], 'one.txt')];
  const sending = files.input.onchange();
  await upload.waiting;
  f.rail.handles = { ...original, topic: { id: 'topic-b' } };
  files.paint();
  assert.equal(files.add.disabled, false);
  f.rail.handles = { ...original };
  files.paint();
  assert.equal(files.retry.hidden, true);
  await upload.release();
  await sending;
  assert.equal(files.retry.hidden, false);
  assert.equal(f.storage.size, 0);
  assert.deepEqual(f.sends.map(r => r.kind), ['media.begin']);
});
