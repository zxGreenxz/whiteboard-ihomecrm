import test from 'node:test';
import assert from 'node:assert/strict';
import { expenseSetup, binding, file, code, rid, uid, USER, ORG } from './expense-write-fixture.mjs';

// Bot Zalo lập phiếu chi Đợt 4 (20261209145315): expense.create kèm 1–6 ảnh Zalo trong CÙNG một lần ghi. Bước ghi, lõi giải tên, biên nhận,
// guard là của các migration thật; hàm ghi web và annotate_income_expense_v1 là bản port (expense-write-fixture.mjs + dưới đây), kho
// Storage là bảng giả cùng cột. Số, tên, mã ở đây đều giả.
test('hermes_expense_create_photos_v1: phiếu và ảnh ghi trong một lần, không bao giờ "phiếu đã lập, ảnh mất"', { timeout: 240000 }, async t => {
  const f = await expenseSetup(t);
  const { db, call, run: plainRun, rollbackCase } = f;
  const bucket = 'income-expense-attachments', UPLOAD = uid(931), RETRY = uid(932), OTHER_ORG = uid(933);
  const item = (extra = {}) => ({ buildingName: 'toa a', roomName: 'P101', amount: 350000, content: 'mua vòi nước', category: 'sửa chữa', payee: 'anh thợ', ...extra });
  const photo = digit => ({ photoRef: 'zimg_' + digit.repeat(32), sha256: digit.repeat(64), mime: 'image/jpeg', bytes: 2400 });
  const photosOf = count => ['1', '2', '3', '4', '5', '6', '7'].slice(0, count).map(photo);
  const objectName = (request, image, uploadId = UPLOAD, owner = USER) => owner + '/hermes-' + request + '-' + uploadId + '-' + image.sha256 + '.jpg';
  const url = (request, image, uploadId = UPLOAD) => 'https://example.supabase.co/storage/v1/object/public/' + bucket + '/' + objectName(request, image, uploadId);
  const run = (phase, request, params, confirmed = {}) => call('SELECT public.hermes_expense_create_photos_v1($1,$2,$3,$4,$5,$6,$7,$8) result',
    [binding, 'expense.create', phase, request, params, confirmed.resolved ?? null, confirmed.basis ?? null,
      phase === 'apply' ? confirmed.uploadId ?? UPLOAD : null]);
  const trace = async () => (await db.query(`SELECT (SELECT count(*)::int FROM public.income_expenses) vouchers,
    (SELECT count(*)::int FROM app_private.hermes_action_receipts) receipts,
    (SELECT count(*)::int FROM app_private.storage_object_links WHERE organization_id IS NOT NULL) bound,
    (SELECT count(*)::int FROM public.income_expenses WHERE jsonb_array_length(attachments)>0) with_photos`)).rows[0];
  const attachments = async codes => (await db.query('SELECT code,attachments FROM public.income_expenses WHERE code=ANY($1::text[]) ORDER BY code', [codes])).rows;

  // Kho Storage giả (cột như storage.objects), JWT có issuer Supabase, annotate bản port: dán thêm (hợp nhất, ≤ 20 ảnh), người lập được
  // phép; fixture_annotate làm hỏng có chủ đích ở phiếu có tên (nội dung) đã nêu: raise (hàm web từ chối) hoặc skip (trả về mà không dán).
  await db.exec(`CREATE SCHEMA storage;
    CREATE TABLE storage.objects(bucket_id text,name text,owner_id text,owner uuid,metadata jsonb,user_metadata jsonb,archived_at timestamptz,is_delete_marker boolean);
    CREATE TABLE app_private.storage_object_links(bucket_id text,object_name text,organization_id uuid,owner_user_id uuid,derivation text);
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object(
      'session_id',current_setting('request.jwt.claim.session',true),'iss','https://example.supabase.co/auth/v1') $$;
    CREATE TABLE public.fixture_annotate(name text,mode text);
    CREATE FUNCTION public.annotate_income_expense_v1(p_voucher uuid,p_add_attachments jsonb,p_remove_attachments jsonb,p_notes text,p_note_mode text,p_idempotency_key text)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
    DECLARE v public.income_expenses; m text;
    BEGIN
      IF p_remove_attachments IS NOT NULL OR p_notes IS NOT NULL OR p_note_mode<>'APPEND' OR p_idempotency_key IS NULL THEN
        RAISE EXCEPTION 'Invalid append-only call'; END IF;
      SELECT * INTO v FROM public.income_expenses WHERE id=p_voucher;
      IF NOT FOUND OR v.user_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Không có quyền bổ sung ảnh/ghi chú cho phiếu này' USING ERRCODE='42501'; END IF;
      SELECT a.mode INTO m FROM public.fixture_annotate a WHERE a.name=v.name;
      IF m='raise' THEN RAISE EXCEPTION 'Không có quyền bổ sung ảnh/ghi chú cho phiếu này' USING ERRCODE='42501'; END IF;
      IF m IS DISTINCT FROM 'skip' THEN
        UPDATE public.income_expenses x SET attachments=COALESCE(x.attachments,'[]')||(SELECT COALESCE(jsonb_agg(a),'[]') FROM jsonb_array_elements(p_add_attachments) a
          WHERE NOT COALESCE(x.attachments,'[]') @> jsonb_build_array(a)) WHERE x.id=p_voucher;
        IF (SELECT jsonb_array_length(attachments) FROM public.income_expenses WHERE id=p_voucher)>20 THEN
          RAISE EXCEPTION 'Tối đa 20 ảnh chứng từ trên một phiếu' USING ERRCODE='22023'; END IF;
      END IF;
      RETURN jsonb_build_object('id',p_voucher,'changed',m IS DISTINCT FROM 'skip');
    END $$;`);
  // Thứ tự production: gắn ảnh một phiếu (khoá income_expenses.add_photo) → gắn ảnh lô (chính sách expense.attach_photos) → Đợt 4; mỗi tệp
  // chạy hai lần liền.
  for (const slug of ['hermes_expense_photo_write_v1', 'hermes_voucher_photo_batch_v1', 'hermes_expense_create_photos_v1']) {
    const sql = file(slug);
    await db.exec(sql); await db.exec(sql);
  }
  for (const table of ['hermes_connections', 'hermes_org_policies'])
    await db.query('UPDATE app_private.' + table + ' SET action_capabilities=array_append(action_capabilities,$1)', ['income_expenses.add_photo']);
  async function upload(request, images, overrides = {}) {
    for (const image of images) {
      const data = { owner: USER, organization: null, sha256: image.sha256, bytes: image.bytes, mime: image.mime, archived: null, deleted: false,
        uploadId: UPLOAD, request, ...(typeof overrides === 'function' ? overrides(image) : overrides) };
      if (data.skip) continue;
      const name = objectName(data.request, image, data.uploadId, data.nameOwner ?? USER);
      await db.query('INSERT INTO storage.objects(bucket_id,name,owner_id,metadata,user_metadata,archived_at,is_delete_marker) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [bucket, name, data.owner, { size: data.bytes, mimetype: data.mime }, { sha256: data.sha256 }, data.archived, data.deleted]);
      await db.query('INSERT INTO app_private.storage_object_links VALUES($1,$2,$3,$4,$5)', [bucket, name, data.organization, data.linkOwner ?? data.owner, 'fixture']);
    }
  }

  await t.test('1 ảnh: xem trước nói kèm ảnh và không để lại gì; ghi lập phiếu + gắn ảnh một lần; phát lại không lập hay gắn lần hai', () => rollbackCase(async () => {
    const request = rid(500), images = photosOf(1), params = { items: [item()], photos: images }, before = await trace();
    const preview = await run('preview', request, params);
    assert.equal(preview.kind, 'preview', JSON.stringify(preview)); assert.equal(preview.confirm, 'required');
    assert.equal(preview.preview.summary, 'Ghi 1 phiếu chi kèm 1 ảnh, tổng 350.000đ.');
    assert.equal(preview.preview.photoCount, 1);
    assert.equal(preview.preview.note, 'Kèm 1 ảnh Zalo: ảnh gắn vào phiếu trong cùng lần ghi; không gắn được ảnh thì không lập phiếu nào.');
    assert.match(preview.preview.items[0].willBe, /^VÀO SỔ NGAY/);
    // basis / resolved là của bản xem trước expense.create (ảnh không đổi lớp xác nhận; ảnh đã gắn vào token của connector).
    const plain = await plainRun('expense.create', 'preview', request, { items: [item()] });
    assert.equal(preview.basis, plain.basis); assert.deepEqual(preview.resolved, plain.resolved);
    assert.equal(plain.preview.note, 'Chưa nhận ảnh qua Zalo: sau khi ghi, thêm ảnh ở trang phiếu.', 'connector cũ: bản xem trước y như trước');
    assert.deepEqual(await trace(), before);
    await upload(request, images);
    const applied = await run('apply', request, params, preview);
    assert.equal(applied.kind, 'applied', JSON.stringify(applied));
    assert.equal(applied.result.photoCount, 1); assert.equal(applied.result.uploadId, UPLOAD);
    assert.equal(applied.result.vouchers.length, 1);
    const voucherCode = applied.result.vouchers[0].code;
    assert.deepEqual(await attachments([voucherCode]), [{ code: voucherCode, attachments: [url(request, images[0])] }]);
    const after = await trace();
    assert.deepEqual([after.vouchers - before.vouchers, after.receipts - before.receipts, after.bound - before.bound, after.with_photos - before.with_photos], [1, 1, 1, 1]);
    // Phát lại (connector tải lần nữa với uploadId khác): đúng kết quả cũ, kèm uploadId của lần đã dùng ⇒ connector xoá tệp mới.
    await upload(request, images, { uploadId: RETRY });
    assert.deepEqual(await run('apply', request, params, { ...preview, uploadId: RETRY }), applied);
    assert.deepEqual(await trace(), { ...after, bound: after.bound });
    assert.deepEqual(await attachments([voucherCode]), [{ code: voucherCode, attachments: [url(request, images[0])] }]);
    // Biên nhận ghi đầu vào CÓ ảnh: cùng requestId mà ảnh khác, hay connector cũ (không ảnh) ⇒ request_conflict, không lập thêm.
    assert.equal((await run('apply', request, { ...params, photos: photosOf(2) }, preview)).reason, 'request_conflict');
    assert.equal((await plainRun('expense.create', 'apply', request, { items: [item()] }, preview)).reason, 'request_conflict');
    const status = await call('SELECT public.hermes_action_status_v1($1,$2) result', [binding, request]);
    assert.equal(status.outcome, 'applied'); assert.equal(status.result.photoCount, 1);
    assert.deepEqual(await trace(), after);
  }));

  await t.test('6 ảnh, 2 khoản: mỗi phiếu đủ 6 ảnh; khoản chờ duyệt nói đã kèm ảnh thay vì "thêm ảnh ở trang phiếu"', () => rollbackCase(async () => {
    const request = rid(501), images = photosOf(6);
    const params = { items: [item({ amount: 1200000, content: 'sửa máy lạnh' }), item({ amount: 360000, content: 'thay bóng đèn' })], photos: images };
    const preview = await run('preview', request, params);
    assert.equal(preview.preview.summary.startsWith('Ghi 2 phiếu chi kèm 6 ảnh, tổng '), true, preview.preview.summary);
    assert.match(preview.preview.items[0].willBe, /^CHỜ DUYỆT: từ ngưỡng tự duyệt 600\.000đ trở lên; kèm 6 ảnh chứng từ$/);
    assert.ok(preview.preview.items.every(row => !row.willBe.includes('trang phiếu')));
    assert.match(preview.preview.note, /^Kèm 6 ảnh Zalo: ảnh gắn vào từng phiếu/);
    await upload(request, images);
    const applied = await run('apply', request, params, preview);
    assert.equal(applied.kind, 'applied', JSON.stringify(applied));
    assert.deepEqual(applied.result.vouchers.map(row => [row.approvalStatus, row.statusText.startsWith('Đã duyệt') ? 'ok' : row.statusText]),
      [['UNAPPROVED', 'Chờ duyệt (đã kèm 6 ảnh chứng từ)'], ['APPROVED', 'ok']]);
    const rows = await attachments(applied.result.vouchers.map(row => row.code));
    assert.equal(rows.length, 2);
    for (const row of rows) assert.deepEqual(row.attachments, images.map(image => url(request, image)));
    assert.equal((await trace()).bound, 6);
  }));

  await t.test('7 ảnh, ảnh trùng, ảnh sai khuôn, thiếu ảnh, pha lạ ⇒ 22023 trước khi chạm gì', () => rollbackCase(async () => {
    const before = await trace(), items = [item()];
    const bad = [photosOf(7), [], [photo('1'), photo('1')], [{ ...photo('1'), photoRef: 'zimg_X' }], [{ ...photo('1'), sha256: 'A'.repeat(64) }],
      [{ ...photo('1'), mime: 'image/gif' }], [{ ...photo('1'), bytes: 5 * 1024 * 1024 + 1 }], [{ ...photo('1'), bytes: '2400' }],
      [{ ...photo('1'), extra: true }], [{ ...photo('1'), bytes: 1.5 }]];
    for (const [index, photos] of bad.entries())
      await assert.rejects(run('preview', rid(510 + index), { items, photos }), code('22023'), JSON.stringify(photos).slice(0, 80));
    await assert.rejects(run('preview', rid(520), { items }), code('22023'), 'thiếu photos: dùng hermes_expense_write_v1');
    await assert.rejects(call("SELECT public.hermes_expense_create_photos_v1($1,'expense.create','auto',$2,$3) result", [binding, rid(521), { items, photos: photosOf(1) }]), code('22023'));
    await assert.rejects(call("SELECT public.hermes_expense_create_photos_v1($1,'expense.create','preview',$2,$3,NULL,NULL,$4) result",
      [binding, rid(522), { items, photos: photosOf(1) }, UPLOAD]), code('22023'), 'xem trước không mang uploadId');
    assert.deepEqual(await trace(), before);
  }));

  await t.test('ảnh của người khác / tin khác / tệp lệch ⇒ chưa lập phiếu nào, không ràng tệp nào', () => rollbackCase(async () => {
    const images = photosOf(2);
    const cases = [
      ['thiếu tệp thứ hai', image => image === images[1] ? { skip: true } : {}],
      ['tệp của người khác', { owner: uid(88), nameOwner: USER }],
      ['tệp của người khác dù dòng ràng ghi người lập', { owner: uid(88), nameOwner: USER, linkOwner: USER }],
      ['tệp tải cho lệnh khác', { request: rid(599) }],
      ['tệp đã ràng công ty khác', { organization: OTHER_ORG }],
      ['sha256 khác', { sha256: 'd'.repeat(64) }], ['cỡ khác', { bytes: 2401 }], ['loại khác', { mime: 'image/png' }],
      ['đã lưu trữ', { archived: '2026-01-01' }], ['dấu xoá', { deleted: true }],
    ];
    for (const [index, [label, overrides]] of cases.entries()) {
      const request = rid(530 + index), params = { items: [item()], photos: images };
      // Mỗi ca một uploadId riêng: tệp của ca trước không bao giờ khớp ca sau, chỉ đúng điều kiện đang kiểm làm tệp sai.
      const preview = await run('preview', request, params), uploadId = uid(940 + index);
      await upload(request, images, image => ({ uploadId, ...(typeof overrides === 'function' ? overrides(image) : overrides) }));
      const before = await trace();
      const outcome = await run('apply', request, params, { ...preview, uploadId });
      assert.deepEqual(outcome, { kind: 'rejected', reason: 'photo_upload_failed' }, label);
      const after = await trace();
      assert.deepEqual([after.vouchers, after.receipts, after.bound, after.with_photos], [before.vouchers, before.receipts, before.bound, before.with_photos], label);
    }
  }));

  await t.test('gắn ảnh hỏng giữa chừng (phiếu thứ hai) ⇒ cả lần ghi lùi: không phiếu, không biên nhận, không ràng tệp', () => rollbackCase(async () => {
    const images = photosOf(3);
    for (const [index, mode] of ['raise', 'skip'].entries()) {
      const request = rid(550 + index), params = { items: [item({ content: 'sơn tường' }), item({ content: 'thay khoá cửa' })], photos: images };
      await db.query('DELETE FROM public.fixture_annotate'); await db.query('INSERT INTO public.fixture_annotate VALUES($1,$2)', ['thay khoá cửa', mode]);
      const preview = await run('preview', request, params), before = await trace();
      await upload(request, images);
      const outcome = await run('apply', request, params, preview);
      assert.deepEqual(outcome, { kind: 'rejected', reason: mode === 'raise' ? 'not_allowed' : 'state_changed' }, mode);
      assert.deepEqual(await trace(), before, mode);
      assert.equal((await call('SELECT public.hermes_action_status_v1($1,$2) result', [binding, request])).outcome, 'not_found', mode);
    }
    await db.query('DELETE FROM public.fixture_annotate');
  }));

  await t.test('bước ghi không lập (basis / bản đã giải lệch, luồng hệ thống) ⇒ trả nguyên kết cục, ràng tệp cũng lùi', () => rollbackCase(async () => {
    const request = rid(560), images = photosOf(1), params = { items: [item()], photos: images };
    const preview = await run('preview', request, params);
    await upload(request, images);
    const before = await trace();
    assert.deepEqual(await run('apply', request, params, { ...preview, basis: 'x'.repeat(32) }), { kind: 'rejected', reason: 'state_changed' });
    assert.deepEqual(await run('apply', request, params, { ...preview, resolved: { items: [] } }), { kind: 'rejected', reason: 'not_allowed' });
    assert.deepEqual(await trace(), before);
    const system = await run('preview', rid(561), { items: [item({ content: 'chi hoa hồng môi giới', category: 'hoa hồng' })], photos: images });
    assert.equal(system.reason, 'web_only', JSON.stringify(system));
  }));

  await t.test('không có khoá gắn ảnh / issuer lạ ⇒ từ chối cả xem trước lẫn ghi, không ghi gì', () => rollbackCase(async () => {
    const request = rid(570), images = photosOf(1), params = { items: [item()], photos: images };
    const preview = await run('preview', request, params);
    await upload(request, images);
    const before = await trace();
    await db.query("UPDATE app_private.hermes_connections SET action_capabilities=array_remove(action_capabilities,'income_expenses.add_photo')");
    await assert.rejects(run('preview', rid(571), params), code('42501'));
    await assert.rejects(run('apply', request, params, preview), code('42501'));
    assert.equal((await plainRun('expense.create', 'preview', rid(572), { items: [item()] })).kind, 'preview', 'phiếu không ảnh vẫn lập được');
    await db.query("UPDATE app_private.hermes_connections SET action_capabilities=array_append(action_capabilities,'income_expenses.add_photo')");
    await db.exec(`CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object(
      'session_id',current_setting('request.jwt.claim.session',true),'iss','https://evil.example/auth/v1') $$;`);
    await assert.rejects(run('apply', request, params, preview), code('22023'));
    assert.deepEqual(await trace(), before);
  }));

  await t.test('connector cũ trên SQL mới: hermes_expense_write_v1 lập phiếu không ảnh y như trước; requestId đó không nhận ảnh', () => rollbackCase(async () => {
    const request = rid(580), plain = { items: [item()] };
    const preview = await plainRun('expense.create', 'preview', request, plain);
    assert.equal(preview.preview.summary, 'Ghi 1 phiếu chi, tổng 350.000đ.');
    const applied = await plainRun('expense.create', 'apply', request, plain, preview);
    assert.equal(applied.kind, 'applied'); assert.equal(applied.result.photoCount, undefined);
    assert.equal(applied.result.vouchers[0].statusText.startsWith('Đã duyệt'), true);
    assert.deepEqual(await plainRun('expense.create', 'apply', request, plain, preview), applied);
    await upload(request, photosOf(1));
    assert.equal((await run('apply', request, { ...plain, photos: photosOf(1) }, preview)).reason, 'request_conflict');
    assert.deepEqual(await attachments([applied.result.vouchers[0].code]), [{ code: applied.result.vouchers[0].code, attachments: [] }]);
    assert.equal((await db.query('SELECT count(*)::int n FROM app_private.storage_object_links WHERE organization_id IS NOT NULL')).rows[0].n, 0);
    // Hàm mới chỉ nhận expense.create.
    await assert.rejects(call("SELECT public.hermes_expense_create_photos_v1($1,'expense.note','preview',$2,$3) result",
      [binding, rid(581), { voucherCode: 'PC2610001', note: 'ghi chú', photos: photosOf(1) }]), error => ['22023', '42501'].includes(error.code));
  }));

  await t.test('quyền: vỏ INVOKER chạy được với authenticated, bước DEFINER không cho anon / PUBLIC', async () => {
    const rows = (await db.query(`SELECT p.proname,p.prosecdef,has_function_privilege('anon',p.oid,'EXECUTE') anon,
      has_function_privilege('authenticated',p.oid,'EXECUTE') auth,array_to_string(p.proconfig,',') config FROM pg_proc p
      WHERE p.proname IN ('hermes_expense_create_photos_v1','hermes_expense_create_photos_step_v1') ORDER BY p.proname`)).rows;
    assert.deepEqual(rows.map(row => [row.proname, row.prosecdef, row.anon, row.auth, row.config]), [
      ['hermes_expense_create_photos_step_v1', true, false, true, 'search_path=pg_catalog'],
      ['hermes_expense_create_photos_v1', false, false, true, 'search_path=pg_catalog, public']]);
  });
});
