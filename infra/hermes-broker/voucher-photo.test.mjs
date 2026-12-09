import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { createVoucherPhotos, applyVoucherPhoto } from './voucher-photo.mjs';
import { createActionReads } from './action-adapter.mjs';
import { expenseCatalog } from './expense-actions-contract.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const token = 'hc_' + 'a'.repeat(43), ref = 'zimg_' + '0'.repeat(32);
const id = '12345678-1234-4234-8234-123456781234';
const identity = { id, userId: id, epoch: 1 };
// Standalone synthetic JPEG envelope with a 100x100 SOF; the bridge validates image containers.
const bytes = Buffer.from('ffd8ffc00011080064006403012200021101031101ffda0008010100003f00123456ffd9','hex');
const mime = 'image/jpeg';
const metadata = { photoRef: ref, bytes: bytes.length, mime, sha256: hash(bytes) };
const binding = { connectionId: id, tokenDigest: hash(token), expectedEpoch: 1, expectedPolicyVersion: 0,
  expectedMembershipId: id, expectedAuthorizationVersion: 1, expectedSessionRevision: 1 };

test('the selected image is private to the live connection and epoch, with a bounded lifetime', async t => {
  let now = 1;
  const photos = createVoucherPhotos({ clock: () => now });
  const server = createServer((req,res) => photos.receive(req,res, async key => {
    if (key !== token) throw Object.assign(Error(), { code:'forbidden' }); return identity;
  }));
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => { photos.close(); server.closeAllConnections(); server.close(); });
  const url = 'http://127.0.0.1:' + server.address().port;
  const send = (data, key = token, type = mime) => fetch(url, { method: 'POST', body: data, headers: {
    authorization: 'Bearer '+key,'content-type':type,'x-photo-ref':ref } });
  assert.equal((await send(bytes,'no')).status,401);
  assert.equal((await send(bytes,'hc_'+'b'.repeat(43))).status,403);
  assert.equal((await send(bytes,token,'image/png')).status,400);
  assert.deepEqual(await (await send(bytes)).json(),metadata);
  assert.deepEqual(photos.resolve(binding,metadata).data,bytes);
  for (const changed of [{ tokenDigest: hash('other') },{ expectedEpoch:2 },{ connectionId:'other' }])
    assert.throws(() => photos.resolve({...binding,...changed},metadata), { reason:'photo_unavailable' });
  assert.throws(() => photos.resolve(binding,{...metadata,sha256:'0'.repeat(64)}),{reason:'photo_unavailable'});
  const other = Buffer.from(bytes); other[other.length-4] = 8;
  assert.equal((await send(other)).status,409);
  now += 300_000;
  assert.throws(() => photos.resolve(binding,metadata),{reason:'photo_unavailable'});
});

// Review #611 lượt 2 (luật tách phiếu lẻ / bảng kê của 3b): lệnh bảng kê KHÔNG giữ chỗ trong kho ảnh (worker / CRM không chuẩn bị ảnh
// nào khi cấp lệnh). Kể cả khi mô hình đã chuẩn bị đủ 6 ảnh cho bảng kê rồi đổi sang expense.create kèm photos, chuẩn bị lại CÙNG mã ảnh
// không bị trần 6 ảnh mỗi kết nối chặn (chỉ ảnh thứ bảy KHÁC mã mới bị 429).
test('re-staging the same six photo refs is never blocked by the six-photo cap; only a seventh different ref is', async t => {
  const photos = createVoucherPhotos({ clock: () => 1 });
  const server = createServer((req,res) => photos.receive(req,res, async () => identity));
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => { photos.close(); server.closeAllConnections(); server.close(); });
  const url = 'http://127.0.0.1:' + server.address().port;
  const refOf = index => 'zimg_' + String(index).repeat(32);
  const send = index => fetch(url, { method: 'POST', body: bytes, headers: { authorization: 'Bearer ' + token, 'content-type': mime, 'x-photo-ref': refOf(index) } });
  for (let index = 1; index <= 6; index++) assert.equal((await send(index)).status, 200, index);
  assert.equal((await send(7)).status, 429);
  for (let index = 1; index <= 6; index++) assert.deepEqual(await (await send(index)).json(), { ...metadata, photoRef: refOf(index) }, index);
});

const photo = { meta:metadata, data:bytes, uid:id };
const accessToken = 'e30.' + Buffer.from(JSON.stringify({role:'authenticated',sub:id,session_id:id})).toString('base64url') + '.sig';
const storageConfig = { url:'https://fixture.invalid', publishableKey:'sb_publishable_fixture' };
test('preview dispatches only SQL, apply uploads using the caller JWT before SQL', async () => {
  const calls = [];
  const reads = createActionReads({...storageConfig, catalog:expenseCatalog(), voucherPhotos:{ resolve:() => photo },
    dependencyScope:{track:fn=>fn()}, fetch:async (url,options) => {
      calls.push({url,options});
      if (!url.includes('/rpc/')) return Response.json({ Key: 'ok' });
      const args = JSON.parse(options.body);
      return Response.json(args.p_upload_id ? { kind: 'applied', result: { attached: true, uploadId: args.p_upload_id } } : {kind:'preview'});
    }});
  const params = {...metadata, voucherCode:'TEST'};
  const request = {op:'run',action:'expense.add_photo',requestId:id,phase:'preview',params};
  const options = { signal:new AbortController().signal, onDispatch(){},onRejected(){} };
  await reads.execute('run',{binding,accessToken,input:request},options);
  assert.deepEqual(calls.map(c=>new URL(c.url).pathname),['/rest/v1/rpc/hermes_expense_photo_write_v1']);
  await reads.execute('run',{binding,accessToken,input:{...request,phase:'apply',basis:'x',resolved:{}}},options);
  assert.equal(calls.length,3);
  const uploadId = JSON.parse(calls[2].options.body).p_upload_id;
  assert.equal(new URL(calls[1].url).pathname,'/storage/v1/object/income-expense-attachments/'+id+'/hermes-'+id+'-'+uploadId+'-'+hash(bytes)+'.jpg');
  assert.equal(calls[1].options.headers.authorization,'Bearer '+accessToken);
  assert.equal(calls[1].options.headers['x-upsert'],'false');
  assert.deepEqual(JSON.parse(Buffer.from(calls[1].options.headers['x-metadata'],'base64')),{sha256:hash(bytes)});
  assert.deepEqual(calls[1].options.body,bytes);
  assert.ok(calls[2].url.endsWith('/hermes_expense_photo_write_v1'));
});

test('confirmed refusal and replay delete only this attempt; a lost DB acknowledgement preserves its evidence', async () => {
  for (const finish of ['refused', 'replay', 'lost', 'acl']) {
    const calls = [];
    const fetch = async (url, opt) => {
      calls.push({url,opt});
      return Response.json(opt.method === 'DELETE' ? [{name:JSON.parse(opt.body).prefixes[0]}] : {});
    };
    const run = () => applyVoucherPhoto({...storageConfig,photo,requestId:id,accessToken,signal:AbortSignal.timeout(1000),fetch},
      async (_uploadId, dispatch, reject) => {
        dispatch();
        if (finish === 'lost') throw Error('missing ACK');
        if (finish === 'acl') { reject(); throw Error('denied'); }
        if (finish === 'refused') return {kind:'rejected',reason:'state_changed'};
        return {kind:'applied',result:{attached:true,uploadId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}};
      });
    if (finish === 'lost' || finish === 'acl') await assert.rejects(run());
    else {
      const result = await run();
      if (finish === 'replay') assert.deepEqual(result.result,{attached:true});
    }
    assert.deepEqual(calls.map(x=>x.opt.method),finish === 'lost' ? ['POST'] : ['POST','DELETE']);
    if (finish !== 'lost') {
      const [key] = JSON.parse(calls[1].opt.body).prefixes;
      assert.ok(calls[0].url.endsWith('/'+key));
    }
  }
});

test('a lost upload receipt triggers cleanup; an empty delete receipt is reported as unverified', async () => {
  for (const acknowledged of [false,true]) {
    const methods = [];
    const fetch = async (_url,opt) => {
      methods.push(opt.method);
      if (opt.method === 'POST') throw Error('lost upload receipt');
      return Response.json(acknowledged ? [{name:JSON.parse(opt.body).prefixes[0]}] : []);
    };
    await assert.rejects(() => applyVoucherPhoto({...storageConfig,photo,requestId:id,accessToken,
      signal:AbortSignal.timeout(1000),fetch},() => assert.fail('DB must not run')),
    {reason:acknowledged ? 'photo_upload_failed' : 'photo_cleanup_failed'});
    assert.deepEqual(methods,['POST','DELETE']);
  }
});

test('bảng kê chỉ ghi sau grant nội bộ của đúng order, kết nối và bộ chứng từ; retry đã ghi bỏ qua cache', async () => {
  const secondBytes = Buffer.from('second synthetic proof');
  const second = { ...photo, data: secondBytes, meta: { ...metadata, photoRef: 'zimg_' + 'f'.repeat(32),
    sha256: hash(secondBytes), bytes: secondBytes.length } };
  const params = { orderId: id, items: [{ sourceRow: 1, buildingName: 'Tòa thử', amount: 10000, content: 'Vệ sinh máy' }],
    photos: [metadata, second.meta], totals: { count: 1, expense: 10000, offset: 0, paid: 10000 } };
  const input = { op: 'run', action: 'expense.statement_create', requestId: id, phase: 'auto', params };
  const hooks = { signal: AbortSignal.timeout(4000), onDispatch(){}, onRejected(){} };
  const grant = 'e'.repeat(64);
  // 04/12/2026: unsaid = ngày lập chung mà tin lệnh không nói (dữ kiện đúng khuôn đi qua); forged = dữ kiện lệch khuôn ⇒ backend_unavailable.
  for (const mode of ['missing', 'refused', 'unsaid', 'forged', 'fresh', 'replay']) {
    const calls = [];
    const reads = createActionReads({ ...storageConfig, catalog: expenseCatalog(), dependencyScope: { track: fn => fn() },
      statementOrders: mode === 'missing' ? undefined : { async call(op, args) {
        assert.equal(op, 'bindExpenseStatement');
        assert.deepEqual(args, { binding, requestId: id, params });
        calls.push('bind');
        if (mode === 'unsaid') return { outcome: 'rejected', reason: 'invalid_params', facts: { field: 'voucherDate', why: 'not_said' } };
        if (mode === 'forged') return { outcome: 'rejected', reason: 'invalid_params', facts: { field: 'voucherDate', why: 'tok-PRIVATE' } };
        return mode === 'refused' ? { outcome: 'rejected', reason: 'request_conflict' } : { grant, replay: mode === 'replay' };
      } },
      voucherPhotos: { resolve(actor, image) {
        assert.equal(mode, 'fresh'); assert.deepEqual(actor, binding);
        return [photo, second].find(item => item.meta.sha256 === image.sha256);
      } },
      fetch: async (url, opts) => {
        assert.equal(opts.headers.authorization, 'Bearer ' + accessToken);
        if (!url.includes('/rpc/')) { calls.push('upload'); return new Response(null,{ status: 200 }); }
        const args = JSON.parse(opts.body);
        if (url.endsWith('/rpc/hermes_action_status_v1')) {
          assert.equal(mode, 'replay'); calls.push('status');
          assert.deepEqual(args, { p_binding: binding, p_request_id: id });
          return Response.json({ kind: 'status', outcome: 'applied', action: input.action, result: { voucherCount: 1 } });
        }
        calls.push('apply');
        assert.ok(url.endsWith('/rpc/hermes_expense_statement_v1')); assert.deepEqual(args.p_params, params);
        assert.deepEqual([args.p_phase,args.p_grant,args.p_request_id,args.p_binding], ['auto',grant,id,binding]);
        return Response.json({ kind: 'applied', result: { voucherCount: 1, uploadId: args.p_upload_id } });
      } });
    const operation = reads.execute('run', { binding, accessToken, input }, hooks);
    if (mode === 'missing') await assert.rejects(operation, { reason: 'action_disabled' });
    else if (mode === 'refused') assert.deepEqual(await operation, { kind: 'rejected', reason: 'request_conflict' });
    else if (mode === 'unsaid') assert.deepEqual(await operation, { kind: 'rejected', reason: 'invalid_params', facts: { field: 'voucherDate', why: 'not_said' } });
    else if (mode === 'forged') await assert.rejects(operation, { code: 'backend_unavailable' });
    else assert.deepEqual(await operation, { kind: 'applied', result: { voucherCount: 1 } });
    assert.deepEqual(calls, { missing: [], refused: ['bind'], unsaid: ['bind'], forged: ['bind'], fresh: ['bind','upload','upload','apply'], replay: ['bind','status'] }[mode]);
  }
});

// Đợt 3a (20261209083407): lượt chỉ {orderId} ⇒ hàm gắn trả kế hoạch đã gắn (params); ảnh lấy theo photoRef của kế hoạch đó, bước ghi nhận đúng
// kế hoạch đó (không phải {orderId}); mọi kết quả sau khi gắn kèm statementPlan. Khuôn trả lệch (thiếu params, params của lệnh khác, lượt đủ kế
// hoạch mà có params) ⇒ backend_unavailable; lệnh chưa có kế hoạch ⇒ facts plan/missing.
test('bảng kê lượt {orderId}: kế hoạch đã gắn đi xuống bước ghi và về runtime; khuôn trả của hàm gắn bị kiểm', async () => {
  const secondBytes = Buffer.from('second synthetic proof');
  const second = { ...photo, data: secondBytes, meta: { ...metadata, photoRef: 'zimg_' + 'f'.repeat(32), sha256: hash(secondBytes), bytes: secondBytes.length } };
  const stored = { orderId: id, items: [{ sourceRow: 1, buildingName: 'Tòa thử', amount: 10000, content: 'Vệ sinh máy' }],
    photos: [metadata, second.meta], totals: { count: 1, expense: 10001, offset: 0, paid: 10000 } };
  const input = { op: 'run', action: 'expense.statement_create', requestId: id, phase: 'auto', params: { orderId: id } };
  const hooks = { signal: AbortSignal.timeout(4000), onDispatch(){}, onRejected(){} };
  const grant = 'e'.repeat(64);
  for (const mode of ['fresh', 'replay', 'missing', 'noParams', 'otherOrder']) {
    const calls = [];
    const reads = createActionReads({ ...storageConfig, catalog: expenseCatalog(), dependencyScope: { track: fn => fn() },
      statementOrders: { async call(op, args) {
        assert.deepEqual([op, args], ['bindExpenseStatement', { binding, requestId: id, params: { orderId: id } }]);
        calls.push('bind');
        if (mode === 'missing') return { outcome: 'rejected', reason: 'invalid_params', facts: { field: 'plan', why: 'missing' } };
        if (mode === 'noParams') return { grant, replay: false };
        return { grant, replay: mode === 'replay', params: mode === 'otherOrder' ? { ...stored, orderId: metadata.photoRef } : stored };
      } },
      voucherPhotos: { resolve(actor, image) {
        assert.equal(mode, 'fresh'); calls.push('resolve:' + image.photoRef);
        return [photo, second].find(item => item.meta.sha256 === image.sha256);
      } },
      fetch: async (url, opts) => {
        if (opts.method === 'DELETE') { calls.push('delete'); return Response.json(JSON.parse(opts.body).prefixes.map(name => ({ name }))); }
        if (!url.includes('/rpc/')) { calls.push('upload'); return new Response(null, { status: 200 }); }
        const args = JSON.parse(opts.body);
        if (url.endsWith('/rpc/hermes_action_status_v1')) { calls.push('status'); return Response.json({ kind: 'status', outcome: 'applied', action: input.action, result: { voucherCount: 1 } }); }
        calls.push('apply'); assert.deepEqual([args.p_params, args.p_grant], [stored, grant], 'bước ghi nhận kế hoạch đã gắn');
        return Response.json({ kind: 'preview', preview: { voucherCount: 1 } });
      } });
    const operation = reads.execute('run', { binding, accessToken, input }, hooks);
    if (mode === 'fresh') assert.deepEqual(await operation, { kind: 'preview', preview: { voucherCount: 1 }, statementPlan: stored });
    else if (mode === 'replay') assert.deepEqual(await operation, { kind: 'applied', result: { voucherCount: 1 }, statementPlan: stored });
    else if (mode === 'missing') assert.deepEqual(await operation, { kind: 'rejected', reason: 'invalid_params', facts: { field: 'plan', why: 'missing' } });
    else await assert.rejects(operation, { code: 'backend_unavailable' }, mode);
    assert.deepEqual(calls, { fresh: ['bind', 'resolve:' + metadata.photoRef, 'resolve:' + second.meta.photoRef, 'upload', 'upload', 'apply', 'delete'],
      replay: ['bind', 'status'], missing: ['bind'], noParams: ['bind'], otherOrder: ['bind'] }[mode], mode);
  }
  // Lượt đủ kế hoạch mà hàm gắn trả params ⇒ khuôn lệch (chỉ lượt {orderId} mới nhận kế hoạch từ SQL).
  const full = createActionReads({ ...storageConfig, catalog: expenseCatalog(), dependencyScope: { track: fn => fn() },
    statementOrders: { async call() { return { grant, replay: false, params: stored }; } }, voucherPhotos: { resolve: assert.fail }, fetch: assert.fail });
  await assert.rejects(full.execute('run', { binding, accessToken, input: { ...input, params: stored } }, hooks), { code: 'backend_unavailable' });
});

test('batch uses one RPC with the caller JWT after uploading both distinct photos; a failed second upload cleans the first', async () => {
  const second = { ...photo, data: Buffer.from('another fixture'), meta: { ...metadata,
    photoRef: 'zimg_'+'e'.repeat(32), sha256: hash(Buffer.from('another fixture')) } };
  const vouchers = Array.from({length:6}, (_,i) => ({voucherCode:'PCFIX'+(i+1)}));
  const params = { vouchers, photos: [photo.meta, second.meta] };
  const request = {op:'run',action:'expense.attach_photos',requestId:id,phase:'auto',params};
  const hooks = {signal:AbortSignal.timeout(2000),onDispatch(){},onRejected(){}};
  for (const denied of [false,true]) {
    const calls=[];
    const reads=createActionReads({...storageConfig,catalog:expenseCatalog(),dependencyScope:{track:fn=>fn()},
      voucherPhotos:{resolve:(owner,p)=>{
        assert.deepEqual(owner,binding);
        return [photo,second].find(image=>image.meta.photoRef===p.photoRef);
      }},
      fetch:async (url,options)=>{
        calls.push({url,options});
        assert.equal(options.headers.authorization,'Bearer '+accessToken);
        if (options.method==='DELETE') return Response.json(JSON.parse(options.body).prefixes.map(name=>({name})));
        if (!url.includes('/rpc/')) return new Response(null,{status:denied && calls.length===2 ? 403 : 200});
        const args=JSON.parse(options.body);
        assert.deepEqual(args.p_params,params);
        assert.equal(args.p_phase,'auto');
        return Response.json({kind:'applied',result:{voucherCount:6,photoCount:2,uploadId:args.p_upload_id}});
      }});
    const operation=reads.execute('run',{accessToken,binding,input:request},hooks);
    if (denied) {
      await assert.rejects(operation,{code:'forbidden'});
      assert.equal(calls[2].options.method,'DELETE');
      assert.deepEqual(JSON.parse(calls[2].options.body).prefixes,[calls[0].url.split('income-expense-attachments/')[1]]);
    } else {
      assert.deepEqual(await operation,{kind:'applied',result:{voucherCount:6,photoCount:2}});
      assert.ok(calls[2].url.endsWith('/rpc/hermes_voucher_photo_batch_v1'));
    }
    assert.equal(calls.length,3);
  }
});
