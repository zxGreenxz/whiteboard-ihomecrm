import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createAssistant, validOperation } from '../lib/hermes-native-assistant.js';

vi.mock('node:child_process', () => ({ fork: vi.fn() }));

test('document references belong to one active DM, expire, and prevent arbitrary URLs, paths and external destinations', async () => {
  let clock = 0, hits = 0;
  const a = createAssistant({ convert: async (_, input) => ({ status:'read', untrustedText: input.data.toString() }), now: () => clock, fetchMedia: async () => { hits++; return new Response('abc'); } });
  const entry = {}, source = {}, current = () => true;
  const file = { title:'mau.txt',href:'https://f.zdn.vn/a' };
  assert.equal(a.remember(entry,source,{ ...file,href:'http://127.0.0.1/a' }),null);
  assert.equal(a.remember(entry,source,{ ...file,title:'bad.exe' }),null);
  const { ref } = a.remember(entry,source,file);
  const op = { action:'read',ref };
  for (const bad of [{ ...op, to:'200' },{ ...op, path:'/x' },{ ...op, format:'txt' },{ ...op,offset:-1 }])
    assert.equal(validOperation(bad),false);
  for (const pair of [[{},source],[entry,{}]]) assert.equal((await a.run(...pair,op,current)).status,'file_expired');
  assert.equal(hits,0);
  assert.equal((await a.run(entry,source,op,current)).untrustedText,'abc');
  clock = 900001;
  assert.equal((await a.run(entry,source,op,current)).status,'file_expired');
  assert.equal(hits,1);
});

function scanPages(page = 1) {
  return {
    status: 'scan_pages', pageCount: 9, nextPage: page < 7 ? page + 3 : null,
    batch: Array.from({ length: 3 }, (_, i) => ({ page: page + i, scan: true, layer: '\n', jpeg: '/9j/2Q==' })),
  };
}

// Exercise the real IPC adapter without launching a process or opening a network connection.
function pdfSession() {
  const entry = {}, source = {};
  const f = { entry, source, now: 0, active: true, bytes: 'scan-A', requests: [], downloads: 0, exitCode: 0 };
  fork.mockImplementation(() => {
    const child = new EventEmitter();
    child.send = message => {
      f.requests.push(message);
      const page = message.operation.page ?? 1;
      const reply = f.reply ?? { ...scanPages(page), ...(page === 1 && { verifiedBare: true }) };
      child.emit('message', reply);
      f.beforeExit?.();
      child.emit('exit', f.exitCode, null);
    };
    return child;
  });
  const assistant = createAssistant({
    now: () => f.now,
    fetchMedia: async () => {
      f.downloads++;
      f.duringDownload?.();
      return new Response(f.bytes, { headers: f.headers });
    },
  });
  const remember = (owner = entry, session = source, title = 'scan.pdf') =>
    assistant.remember(owner, session, { title, href: 'https://f.zdn.vn/file' }).ref;
  const ref = remember();
  const read = (params = {}, stage) => assistant.run(entry, source,
    Object.freeze({ action: 'read', ref, ...params }), () => f.active, stage);
  return Object.assign(f, { assistant, ref, remember, read });
}

test('only a later page of the same verified PDF gets a private IPC hint, never the caller', async () => {
  const f = pdfSession();
  assert.deepEqual(await f.read(), scanPages());
  assert.deepEqual(await f.read({ page: 4, offset: 0 }), scanPages(4));
  assert.deepEqual(await f.read({ page: 7 }), scanPages(7));
  assert.deepEqual(await f.read({ page: 1 }), scanPages());
  assert.deepEqual(f.requests.map(r => r.knownBarePageCount), [undefined, 9, 9, undefined]);
  assert.deepEqual(f.requests[1], {
    operation: { action: 'read', ref: f.ref, page: 4, offset: 0 },
    input: { format: 'pdf', data: Buffer.from('scan-A') }, knownBarePageCount: 9,
  });
  assert.equal(f.downloads, 4);
  for (const field of ['knownBarePageCount', 'verifiedBare', 'sha256', 'input', 'pdf']) {
    const operation = { action: 'read', ref: f.ref, page: 4, [field]: 9 };
    assert.equal(validOperation(operation), false);
    assert.deepEqual(await f.read(operation), { status: 'invalid_request' });
  }
  assert.deepEqual(await f.read({ page: 151 }), { status: 'invalid_request' });
  assert.equal(f.downloads, 4);
});

const replacedPdf = {
  status: 'file_expired',
  note: 'Tệp đã thay đổi. Bỏ phần đọc dở, yêu cầu gửi lại tệp rồi đọc từ đầu. Không tạo tài liệu từ các trang cũ.',
};

test('a same-length replacement expires just the original reference before processing any new page', async () => {
  const f = pdfSession();
  await f.read();
  await f.read({ ref: f.remember(), page: 4 });
  await f.read({ page: 4 });
  f.bytes = 'scan-B';
  assert.deepEqual(await f.read({ page: 7 }), replacedPdf);
  assert.deepEqual(await f.read({ page: 7 }), { status: 'file_expired' });
  assert.equal(f.downloads, 4);
  assert.deepEqual(await f.read({ ref: f.remember() }), scanPages());
  f.bytes = 'scan-A';
  assert.deepEqual(await f.read(), { status: 'file_expired' });
  assert.equal(f.downloads, 5);
  assert.deepEqual(f.requests.map(r => r.input.data.toString()), ['scan-A', 'scan-A', 'scan-A', 'scan-B']);
  assert.deepEqual(f.requests.map(r => r.knownBarePageCount), [undefined, undefined, 9, undefined]);
});

test('a committed PDF stays bound to its bytes across mixed scans, text offsets, retries and conversion', async () => {
  for (const params of [{ page: 4 }, { offset: 8000 }, {}, { action: 'convert', format: 'txt', title: 'test' }]) {
    const f = pdfSession();
    f.reply = params.page ? scanPages() : { status: 'read', untrustedText: 'A', nextOffset: 8000 };
    assert.deepEqual(await f.read(), f.reply);
    f.assistant.clearPdfHints(f.entry);
    f.bytes = 'scan-B';
    assert.deepEqual(await f.read(params), replacedPdf);
    assert.deepEqual(await f.read(), { status: 'file_expired' });
    assert.equal(f.requests.length, 1);
    assert.equal(f.downloads, 2);
  }
});

test('a conversion returning the first scan batch also pins the PDF and strips IPC fields', async () => {
  for (const replace of [true, false]) {
    const f = pdfSession();
    let commit;
    const result = await f.read({ action: 'convert', title: 'demo', format: 'txt' }, fn => { commit = fn; });
    assert.deepEqual(result, scanPages());
    assert.equal(commit(), true);
    if (replace) f.bytes = 'scan-B';
    assert.deepEqual(await f.read({ page: 4 }), replace ? replacedPdf : scanPages(4));
    if (replace) assert.deepEqual(await f.read({ page: 4 }), { status: 'file_expired' });
    assert.equal(f.downloads, 2);
    assert.equal(f.requests.length, replace ? 1 : 2);
    assert.ok(f.requests.every(r => r.knownBarePageCount === undefined));
  }
  const f = pdfSession();
  f.exitCode = 1;
  assert.deepEqual(await f.read({ action: 'convert', title: 'demo', format: 'txt' }), { status: 'processing_failed' });
  f.bytes = 'scan-B';
  f.exitCode = 0;
  assert.deepEqual(await f.read(), scanPages());
});

test('a failed or unauthorized read cannot bind bytes to a PDF reference', async () => {
  const f = pdfSession();
  f.reply = { status: 'unsupported_document' };
  await f.read();
  f.bytes = 'scan-B';
  f.reply = undefined;
  let commit;
  assert.deepEqual(await f.read({}, fn => { commit = fn; }), scanPages());
  assert.equal(commit(false), false);
  f.bytes = 'scan-C';
  assert.deepEqual(await f.read(), scanPages());
  assert.deepEqual(f.requests.map(r => r.knownBarePageCount), [undefined, undefined, undefined]);
});

test('scan-looking batches, malformed flags or a failed child cannot certify a PDF', async () => {
  for (const [fields, code] of [
    [{}, 0], [{ verifiedBare: 'true' }, 0], [{ verifiedBare: true, pageCount: 151 }, 0],
    [{ verifiedBare: true, nextPage: null }, 0], [{ verifiedBare: true }, 1], [{ verifiedBare: true }, null],
  ]) {
    const f = pdfSession();
    f.reply = { ...scanPages(), ...fields };
    f.exitCode = code;
    const result = await f.read();
    assert.equal(Object.hasOwn(result, 'verifiedBare'), false);
    if (code !== 0) assert.deepEqual(result, { status: 'processing_failed' });
    f.exitCode = 0;
    f.reply = undefined;
    assert.deepEqual(await f.read({ page: 4 }), scanPages(4));
    assert.equal(f.requests[1].knownBarePageCount, undefined);
  }
});

test('offset reads, conversion and other formats never receive a PDF shortcut', async () => {
  const f = pdfSession();
  await f.read();
  f.reply = { status: 'unsupported_document' };
  await f.read({ action: 'convert', format: 'txt', title: 'test' });
  await f.read({ offset: 8000 });
  await f.read({ ref: f.remember(f.entry, f.source, 'file.txt'), page: 4 });
  assert.equal(f.requests.length, 4);
  assert.ok(f.requests.every(r => r.knownBarePageCount === undefined));
});

test('the original lifetime survives later reads and oversized downloads release the busy slot', async () => {
  const f = pdfSession();
  f.headers = { 'content-length': String(8 * 1024 ** 2 + 1) };
  assert.deepEqual(await f.read(), { status: 'file_too_large' });
  f.headers = undefined;
  f.bytes = new Uint8Array(8 * 1024 ** 2 + 1);
  assert.deepEqual(await f.read(), { status: 'file_too_large' });
  assert.equal(f.requests.length, 0);
  f.bytes = 'scan-A';
  let overlapping;
  f.duringDownload = () => { f.duringDownload = undefined; overlapping = f.read(); };
  assert.deepEqual(await f.read(), scanPages());
  assert.deepEqual(await overlapping, { status: 'busy' });
  f.now = 899999;
  assert.deepEqual(await f.read({ page: 7 }), scanPages(7));
  assert.equal(f.requests[1].knownBarePageCount, 9);
  f.now++;
  assert.deepEqual(await f.read({ page: 7 }), { status: 'file_expired' });
  assert.equal(f.downloads, 4);
});

test('the file and source must still be live when downloading, rendering and committing the result', async () => {
  for (const point of ['duringDownload', 'beforeExit', 'commit']) {
    for (const reason of ['expiry', 'eviction', 'lost session']) {
      const f = pdfSession();
      const invalidate = () => {
        if (reason === 'expiry') f.now = 900000;
        if (reason === 'eviction') for (let i = 0; i < 12; i++) f.remember();
        if (reason === 'lost session') f.active = false;
      };
      let commit;
      if (point !== 'commit') f[point] = invalidate;
      const result = await f.read({}, fn => { commit = fn; });
      if (point === 'commit') {
        invalidate();
        assert.equal(commit(), false, reason);
      } else {
        assert.deepEqual(result, { status: 'file_expired' }, point + ' / ' + reason);
        assert.equal(f.requests.length, point === 'duringDownload' ? 0 : 1);
      }
    }
  }
});

test('a pending authorization cannot prime later reads or overwrite a newer result', async () => {
  const f = pdfSession();
  let older, newer;
  await f.read({}, commit => { older = commit; });
  let pending;
  await f.read({ page: 4 }, commit => { pending = commit; });
  assert.equal(f.requests[1].knownBarePageCount, undefined);
  f.bytes = 'scan-B';
  await f.read({}, commit => { newer = commit; });
  assert.equal(newer(), true);
  assert.equal(pending(), false);
  assert.equal(older(), false);
  await f.read({ page: 4 });
  assert.equal(f.requests[3].knownBarePageCount, 9);
});

test('revoked bindings discard both pending and committed hints without affecting another session', async () => {
  const f = pdfSession();
  const other = {}, owner = {};
  const read = (entry, source, ref, page) => f.assistant.run(entry, source, { action: 'read', ref, page }, () => true);
  await f.read();
  assert.deepEqual(await read(owner, other, f.ref, 4), { status: 'file_expired' });
  assert.deepEqual(await read(f.entry, other, f.ref, 4), { status: 'file_expired' });
  assert.equal(f.downloads, 1);
  await read(owner, other, f.remember(owner, other), 4);
  assert.equal(f.requests.at(-1).knownBarePageCount, undefined);
  const otherRef = f.remember(f.entry, other);
  await read(f.entry, other, otherRef, 1);
  let commit;
  await f.read({ ref: f.remember() }, fn => { commit = fn; });
  f.assistant.clearPdfHints(f.entry, f.source);
  assert.equal(commit(), false);
  await f.read({ page: 4 });
  assert.equal(f.requests.at(-1).knownBarePageCount, undefined);
  await read(f.entry, other, otherRef, 4);
  assert.equal(f.requests.at(-1).knownBarePageCount, 9);
  f.assistant.clearPdfHints(f.entry);
  await read(f.entry, other, otherRef, 7);
  assert.equal(f.requests.at(-1).knownBarePageCount, undefined);
});
