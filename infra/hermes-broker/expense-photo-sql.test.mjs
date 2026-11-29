import test from 'node:test';
import assert from 'node:assert/strict';
import { expenseSetup, binding, file, USER, ORG, BUILDING, OTHER_BUILDING, rid, uid } from './expense-write-fixture.mjs';

test('expense.add_photo binds the confirmed image to one visible voucher and the uploader organization', { timeout: 120000 }, async t => {
  const { db, call, rollbackCase } = await expenseSetup(t);
  const migration = file('hermes_expense_photo_write_v1');
  const action = 'expense.add_photo', bucket = 'income-expense-attachments', hash = 'b'.repeat(64);
  const voucher = uid(94), other = uid(95), orgScope = uid(96), otherOrg = uid(97);
  const firstUpload = uid(98), retryUpload = uid(99);
  const params = { voucherCode: 'PC018029', photoRef: 'zimg_' + 'c'.repeat(32), sha256: hash, mime: 'image/jpeg', bytes: 2400 };
  const run = (phase, request, input, confirmed = {}) => call(
    'SELECT public.hermes_expense_photo_write_v1($1,$2,$3,$4,$5,$6,$7,$8) result',
    [binding, action, phase, request, input, confirmed.resolved ?? null, confirmed.basis ?? null,
      phase === 'apply' ? confirmed.uploadId ?? firstUpload : null]);
  const objectName = (request, uploadId = firstUpload) => USER + '/hermes-' + request + '-' + uploadId + '-' + hash + '.jpg';
  const url = request => 'https://example.supabase.co/storage/v1/object/public/' + bucket + '/' + objectName(request);
  // External Storage rows and add-only web writer fixture. Actual Hermes guards, RLS resolver and receipts run below.
  await db.exec(`CREATE SCHEMA storage;
    CREATE TABLE storage.objects(bucket_id text,name text,owner_id text,owner uuid,metadata jsonb,user_metadata jsonb,archived_at timestamptz,is_delete_marker boolean);
    CREATE TABLE app_private.storage_object_links(bucket_id text,object_name text,organization_id uuid,owner_user_id uuid,derivation text);
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object(
      'session_id',current_setting('request.jwt.claim.session',true),'iss','https://example.supabase.co/auth/v1') $$;
    CREATE FUNCTION public.annotate_income_expense_v1(id uuid,additions jsonb,removals jsonb,note text,note_mode text,request text)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
    BEGIN
      IF removals IS NOT NULL OR note IS NOT NULL OR note_mode<>'APPEND' OR jsonb_array_length(additions)<>1 THEN
        RAISE EXCEPTION 'Invalid append-only call'; END IF;
      UPDATE public.income_expenses v SET attachments=COALESCE(v.attachments,'[]')||additions
        WHERE v.id=$1 AND v.user_id=auth.uid();
      IF NOT FOUND THEN RAISE EXCEPTION 'Không có quyền bổ sung ảnh/ghi chú cho phiếu này' USING ERRCODE='42501'; END IF;
      RETURN jsonb_build_object('id',$1,'changed',true);
    END $$;`);
  await db.exec(migration);
  await db.exec(migration);
  for (const table of ['hermes_connections', 'hermes_org_policies']) {
    await db.query('UPDATE app_private.' + table + ' SET action_capabilities=array_append(action_capabilities,$1)', ['income_expenses.add_photo']);
  }
  for (const [id, building] of [[voucher, BUILDING], [other, OTHER_BUILDING]]) {
    await db.query(`INSERT INTO public.income_expenses(id,organization_id,user_id,code,type,name,building_id,voucher_date,attachments)
      VALUES($1,$2,$3,$4,'EXPENSE','fixture',$5,current_date,'["existing"]')`, [id, ORG, USER, params.voucherCode, building]);
  }
  const attachCount = async () => (await db.query('SELECT attachments FROM public.income_expenses WHERE id=$1', [voucher])).rows[0].attachments;
  async function upload(request, overrides = {}) {
    const data = { owner: USER, organization: ORG, sha256: hash, bytes: params.bytes, mime: params.mime, archived: null, ...overrides };
    await db.query('INSERT INTO storage.objects(bucket_id,name,owner_id,metadata,user_metadata,archived_at) VALUES($1,$2,$3,$4,$5,$6)',
      [bucket, objectName(request, data.uploadId), data.owner, { size: data.bytes, mimetype: data.mime }, { sha256: data.sha256 }, data.archived]);
    await db.query('INSERT INTO app_private.storage_object_links VALUES($1,$2,$3,$4,$5)',
      [bucket, objectName(request, data.uploadId), data.organization, data.owner, 'fixture']);
  }
  await t.test('preview rolls back, apply appends only, quarantine links scoped, replays once', () => rollbackCase(async () => {
    const request = rid(380), preview = await run('auto', request, params);
    assert.equal(preview.kind, 'preview'); assert.equal(preview.resolved.voucherId, voucher); assert.equal(preview.confirm, 'required');
    assert.equal(preview.preview.photoRef, params.photoRef);
    const another = { ...params, photoRef: 'zimg_' + 'a'.repeat(32), sha256: 'f'.repeat(64) };
    const otherPhoto = await run('preview', request, another);
    assert.equal(otherPhoto.preview.photoRef, another.photoRef); assert.notEqual(otherPhoto.basis, preview.basis);
    assert.ok(preview.preview.summary.includes(params.photoRef)); assert.ok(otherPhoto.preview.summary.includes(another.photoRef));
    assert.deepEqual(await attachCount(), ['existing']);
    assert.equal((await run('apply', request, { ...params, photoRef: 'zimg_' + 'a'.repeat(32) }, preview)).reason, 'state_changed');
    assert.equal((await run('apply', request, params, { ...preview, resolved: { ...preview.resolved, voucherId: other } })).reason, 'state_changed');
    await upload(request, { organization: null });
    const applied = await run('apply', request, params, preview);
    assert.equal(applied.kind, 'applied'); assert.equal(applied.result.attached, true);
    assert.equal(applied.result.uploadId, firstUpload);
    await upload(request, { uploadId: retryUpload });
    assert.deepEqual(await run('apply', request, params, { ...preview, uploadId: retryUpload }), applied);
    assert.equal((await run('apply', request, { ...params, bytes: 1200 }, preview)).reason, 'request_conflict');
    assert.deepEqual(await attachCount(), ['existing', url(request)]);
    assert.equal((await db.query('SELECT organization_id FROM app_private.storage_object_links')).rows[0].organization_id, ORG);
  }));
  await t.test('missing, foreign, stale, mismatched objects cannot become a voucher attachment', () => rollbackCase(async () => {
    const cases = [null, { owner: uid(88) }, { organization: otherOrg }, { sha256: 'd'.repeat(64) },
      { bytes: params.bytes + 1 }, { mime: 'image/png' }, { archived: '2026-01-01' }];
    for (const [index, overrides] of cases.entries()) {
      const request = rid(390 + index), preview = await run('preview', request, params);
      if (overrides) await upload(request, overrides);
      assert.equal((await run('apply', request, params, preview)).reason, 'evidence_required', JSON.stringify(overrides));
    }
    assert.deepEqual(await attachCount(), ['existing']);
  }));
  await t.test('duplicate codes require a target building, RLS and the actual web writer decide on every call', () => rollbackCase(async () => {
    const request = rid(406);
    await db.query("INSERT INTO public.authorization_scopes(id,organization_id,scope_type) VALUES($1,$2,'ORGANIZATION')", [orgScope, ORG]);
    for (const table of ['hermes_org_policies','hermes_connections']) {
      await db.query('UPDATE app_private.' + table + ' SET scope_ids=array_append(scope_ids,$1)', [orgScope]);
    }
    assert.equal((await run('preview', request, params)).kind, 'needs_input');
    const chosen = { ...params, buildingName: 'Toà A' };
    const preview = await run('preview', request, chosen);
    assert.equal(preview.resolved.voucherId, voucher);
    const otherPreview = await run('preview', request, { ...chosen, buildingName: 'Toà B' });
    assert.equal(otherPreview.resolved.voucherId, other);
    for (const [result, buildingName] of [[preview, 'Toà A'], [otherPreview, 'Toà B']]) {
      assert.equal(result.preview.code, params.voucherCode); assert.equal(result.preview.building, buildingName);
      assert.ok(result.preview.summary.includes(buildingName));
    }
    await upload(request);
    await db.query('UPDATE public.income_expenses SET user_id=$1 WHERE id=$2', [uid(78), voucher]);
    assert.equal((await run('apply', request, chosen, preview)).reason, 'not_allowed');
    assert.deepEqual(await attachCount(), ['existing']);
    assert.equal((await run('preview', rid(407), chosen)).reason, 'not_allowed');
  }));

  await db.exec(file('hermes_voucher_photo_batch_v1'));
  await db.exec(file('hermes_voucher_photo_batch_v1'));
  // The web RPC owns per-voucher permission and supplement history. The fixture keeps its
  // output and denies one target so that a failure on the sixth write must roll back all six.
  await db.exec(`CREATE TABLE public.fixture_photo_batch(voucher uuid, urls jsonb);
    CREATE OR REPLACE FUNCTION public.append_income_expense_supplement_v1(p_voucher uuid,p_note text DEFAULT NULL,
      p_attachments jsonb DEFAULT '[]',p_idempotency_key text DEFAULT NULL)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
    BEGIN
      IF NOT EXISTS(SELECT 1 FROM public.income_expenses WHERE id=p_voucher AND user_id=auth.uid()) THEN
        RAISE EXCEPTION 'Không có quyền bổ sung phiếu' USING ERRCODE='42501'; END IF;
      INSERT INTO public.fixture_photo_batch VALUES(p_voucher,p_attachments);
      RETURN jsonb_build_object('income_expense_id',p_voucher,'id',gen_random_uuid());
    END $$;`);
  const vouchers = Array.from({length:6}, (_,index) => ({voucherCode:'PCFIX' + (index+1)}));
  const photos = [params, {...params, photoRef:'zimg_'+'e'.repeat(32), sha256:'e'.repeat(64)}]
    .map(({photoRef, sha256, mime, bytes}) => ({photoRef, sha256, mime, bytes}));
  const batch = { vouchers, photos };
  for (const [i, {voucherCode}] of vouchers.entries()) {
    await db.query(`INSERT INTO public.income_expenses(id,organization_id,user_id,code,type,name,building_id,voucher_date)
      VALUES($1,$2,$3,$4,'EXPENSE','fixture',$5,current_date)`, [uid(480+i), ORG, USER, voucherCode, BUILDING]);
  }
  const batchRun = (request, input=batch, uploadId=firstUpload) => call(
    "SELECT public.hermes_voucher_photo_batch_v1($1,'expense.attach_photos','auto',$2,$3,NULL,NULL,$4) result",
    [binding,request,input,uploadId]);
  async function batchUpload(request) {
    for (const image of photos) {
      const path = USER+'/hermes-'+request+'-'+firstUpload+'-'+image.sha256+'.jpg';
      await db.query('INSERT INTO storage.objects(bucket_id,name,owner_id,metadata,user_metadata) VALUES($1,$2,$3,$4,$5)',
        [bucket,path,USER,{size:image.bytes,mimetype:image.mime},{sha256:image.sha256}]);
    }
  }
  await t.test('one request attaches two images to all six vouchers and replay preserves six supplements', () => rollbackCase(async () => {
    const request=rid(490);
    await batchUpload(request);
    const applied=await batchRun(request);
    assert.equal(applied.kind,'applied',JSON.stringify(applied));
    assert.deepEqual(applied.result.voucherCodes,vouchers.map(v=>v.voucherCode));
    assert.equal(applied.result.voucherCount,6);
    assert.equal(applied.result.photoCount,2);
    assert.deepEqual(await batchRun(request,batch,retryUpload),applied);
    const rows=(await db.query('SELECT voucher,urls FROM public.fixture_photo_batch ORDER BY voucher')).rows;
    assert.deepEqual(rows.map(row=>row.voucher),vouchers.map((_,i)=>uid(480+i)));
    for (const row of rows) assert.deepEqual(row.urls,photos.map(image=>
      'https://example.supabase.co/storage/v1/object/public/'+bucket+'/'+USER+'/hermes-'+request+'-'+firstUpload+'-'+image.sha256+'.jpg'));
    assert.equal((await batchRun(request,{vouchers:vouchers.slice(1),photos})).reason,'request_conflict');
  }));
  await t.test('the explicitly named building must contain each voucher even when its code is unique', () => rollbackCase(async () => {
    const request=rid(492);
    await db.query("INSERT INTO public.authorization_scopes(id,organization_id,scope_type) VALUES($1,$2,'ORGANIZATION')", [orgScope, ORG]);
    for (const table of ['hermes_org_policies','hermes_connections']) {
      await db.query('UPDATE app_private.' + table + ' SET scope_ids=array_append(scope_ids,$1)', [orgScope]);
    }
    await batchUpload(request);
    const wrongBuilding={vouchers:[...vouchers.slice(0,5),{...vouchers[5],buildingName:'Toà B'}],photos};
    assert.notEqual((await batchRun(request,wrongBuilding)).kind,'applied');
    assert.equal((await db.query('SELECT count(*)::int n FROM public.fixture_photo_batch')).rows[0].n,0);
    assert.equal((await batchRun(request,{vouchers:vouchers.map(v=>({...v,buildingName:'Toà A'})),photos})).kind,'applied');
  }));
  await t.test('denied sixth voucher rolls back all writes and missing image creates no supplements', () => rollbackCase(async () => {
    const request=rid(491);
    assert.equal((await batchRun(request)).reason,'evidence_required');
    await batchUpload(request);
    await db.query('UPDATE public.income_expenses SET user_id=$1 WHERE id=$2',[uid(78),uid(485)]);
    const denied=await batchRun(request);
    assert.equal(denied.reason,'not_allowed',JSON.stringify(denied));
    assert.equal((await db.query('SELECT count(*)::int n FROM public.fixture_photo_batch')).rows[0].n,0);
  }));
});
