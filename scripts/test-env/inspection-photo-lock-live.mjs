#!/usr/bin/env node
// T1.10 — thành viên thường xoá / ghi đè / dời ảnh `…/inspections/…` qua Storage API THẬT bị từ chối.
//
//   node scripts/test-env/inspection-photo-lock-live.mjs          # chỉ in hướng dẫn, không chạm TEST
//   node scripts/test-env/inspection-photo-lock-live.mjs --ghi    # GHI TEST: tải 5 tệp nhỏ rồi dọn
//
// Chạy sau khi TEST đã có 20261217163902_kiem_tra_nha_theo_tang (#623) và
// 20261218092123_khoa_anh_kiem_tra_va_gio_chup, ngoài lúc các nhánh khác đang ghi TEST.
// Mức SQL của cùng phép kiểm (kèm cờ giờ chụp): scripts/tests/test-inspection-photo-lock-live.sql.
//
// Hai tài khoản DEMO cùng công ty (demo.* giữ mật khẩu production trên TEST — hau-ky.mjs), mật khẩu lấy từ
// FLEET_PASS_QUANLY / FLEET_PASS_CHUNHA (env, không có thì vault). Không in khoá, không in mật khẩu.
//   - người làm (quản lý) tải `<uid>/inspections/<phiên giả>/…jpg`, `<uid>/jobs/<việc giả>/…jpg`, `<uid>/…-dinh-kem.jpg`
//   - người cùng công ty (chủ nhà) gọi remove ảnh bằng chứng  ⇒ Storage trả danh sách rỗng, object còn nguyên
//   - chính người làm gọi remove, upsert ghi đè, move          ⇒ không xoá / không đổi / không dời được
//   - đối chứng: mỗi người gỡ được tệp đính kèm thường của chính mình (phép kiểm không xanh rỗng)
// Dọn: secret key (service_role, vượt RLS) xoá mọi tệp của lượt chạy, rồi xoá dòng liên kết kho của chúng.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { giaTriVault } from '../lib/vault.mjs';
import { batBuocDichTest, credential, ketNoi, kiemCongCu, lit, psqlJson } from './lib.mjs';
import { markTestCleanupRequired, withTestCleanup, withTestLock } from './lock.mjs';

const DEMO_ORG = 'dddd0000-0000-4000-8000-000000000001';
const BUCKET = 'job-attachments';
const SUBMIT_MD5 = '07a87e79bd29a39ff6945293992963d8';
const ACTORS = Object.freeze({
  lam: { email: 'demo.quanly@username.ihomecrm.local', secret: 'FLEET_PASS_QUANLY' },
  cungCongTy: { email: 'demo.chunha@username.ihomecrm.local', secret: 'FLEET_PASS_CHUNHA' },
});
// JPEG tối thiểu (SOI … EOI); hai kích thước khác nhau để nhận ra ghi đè.
const jpeg = (extra) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(extra, 0x20), Buffer.from([0xff, 0xd9])]);

if (!process.argv.includes('--ghi')) {
  console.log('Chỉ chuẩn bị, không chạm TEST. Thêm --ghi để chạy T1.10 (tải 5 tệp nhỏ vào TEST rồi dọn).');
  process.exit(0);
}

async function main() {
  kiemCongCu();
  const cred = credential();
  assert(cred.testSecretKey, 'Thiếu TEST_SUPABASE_SECRET_KEY (cần để dọn tệp thử)');
  assert(cred.testPublishableKey, 'Thiếu TEST_SUPABASE_PUBLISHABLE_KEY');
  const { test } = await ketNoi(cred);
  await batBuocDichTest(cred, test);
  const origin = `https://${cred.testRef}.supabase.co`;

  const [pre] = psqlJson(test, `SELECT
      (SELECT is_demo FROM public.organizations WHERE id = ${lit(DEMO_ORG)}) AS demo,
      to_regclass('test_env.danh_dau') IS NOT NULL AS danh_dau,
      (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
         AND policyname IN ('job_attachments_evidence_no_delete', 'job_attachments_evidence_no_update'))::int AS policies,
      (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
        WHERE oid = to_regprocedure('public.submit_inspection_photo(uuid,text,text,text,numeric,numeric,timestamp with time zone)')) AS submit_md5,
      (SELECT jsonb_object_agg(u.email, u.id) FROM auth.users u JOIN public.organization_memberships m
         ON m.user_id = u.id AND m.organization_id = ${lit(DEMO_ORG)} AND m.status = 'ACTIVE'
        WHERE u.email IN (${lit(ACTORS.lam.email)}, ${lit(ACTORS.cungCongTy.email)})) AS ids`);
  assert.equal(pre?.demo, true, 'TEST thiếu công ty DEMO');
  assert.equal(pre.danh_dau, true, 'Không phải TEST (thiếu test_env.danh_dau)');
  assert.equal(pre.policies, 2, 'Migration 20261218092123 chưa áp lên TEST — chưa có gì để kiểm');
  assert.equal(pre.submit_md5, SUBMIT_MD5, 'submit_inspection_photo trên TEST không phải thân của 20261218092123');
  const ids = { lam: pre.ids?.[ACTORS.lam.email], cungCongTy: pre.ids?.[ACTORS.cungCongTy.email] };
  assert(ids.lam && ids.cungCongTy && ids.lam !== ids.cungCongTy, 'Thiếu tài khoản DEMO');

  const login = async ({ email, secret }) => {
    const password = process.env[secret]?.trim() || giaTriVault(secret);
    assert(password, `Thiếu ${secret} (env hoặc vault)`);
    const r = await fetch(`${origin}/auth/v1/token?grant_type=password`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { apikey: cred.testPublishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    assert(r.ok, `Đăng nhập DEMO trên TEST lỗi HTTP ${r.status}`);
    return (await r.json()).access_token;
  };
  const token = { lam: await login(ACTORS.lam), cungCongTy: await login(ACTORS.cungCongTy) };

  const storage = (bearer, path, init = {}) => fetch(`${origin}/storage/v1/${path}`, {
    redirect: 'error', signal: AbortSignal.timeout(45_000), ...init,
    headers: { apikey: bearer === cred.testSecretKey ? cred.testSecretKey : cred.testPublishableKey,
      authorization: `Bearer ${bearer}`, ...init.headers },
  });
  const upload = (bearer, name, body, upsert = false) => storage(bearer, `object/${BUCKET}/${name}`, {
    method: 'POST', body, headers: { 'content-type': 'image/jpeg', 'x-upsert': String(upsert) },
  });
  const remove = async (bearer, names) => {
    const r = await storage(bearer, `object/${BUCKET}`, {
      method: 'DELETE', body: JSON.stringify({ prefixes: names }), headers: { 'content-type': 'application/json' },
    });
    const body = await r.json().catch(() => null);
    return { status: r.status, removed: Array.isArray(body) ? body.map((o) => o.name) : null };
  };
  const state = (names) => Object.fromEntries(psqlJson(test, `SELECT name, updated_at::text AS updated_at,
      metadata->>'size' AS size FROM storage.objects WHERE bucket_id = ${lit(BUCKET)}
      AND name IN (${names.map(lit).join(', ')})`).map((o) => [o.name, o]));

  const run = `t1010-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`;
  const files = {
    insp: `${ids.lam}/inspections/${randomUUID()}/${run}-a.jpg`,
    job: `${ids.lam}/jobs/${randomUUID()}/${run}-b.jpg`,
    nestedInsp: `${ids.lam}/x/${ids.lam}/inspections/${randomUUID()}/${run}-c.jpg`,
    plainLam: `${ids.lam}/${run}-dinh-kem.jpg`,
    plainPeer: `${ids.cungCongTy}/${run}-dinh-kem.jpg`,
  };
  const evidence = [files.insp, files.job, files.nestedInsp];
  const all = Object.values(files);
  const moved = `${ids.lam}/${run}-da-doi.jpg`;

  return withTestLock({ cred, test }, async (lease) => {
    markTestCleanupRequired(lease, test, undefined, () => ({ kind: 'inspection-photo-lock', run, bucket: BUCKET, names: [...all, moved] }));
    try {
      for (const name of [...evidence, files.plainLam]) {
        const r = await upload(token.lam, name, jpeg(16));
        assert(r.ok, `Tải tệp thử lỗi HTTP ${r.status}`);
      }
      const r0 = await upload(token.cungCongTy, files.plainPeer, jpeg(16));
      assert(r0.ok, `Tải tệp thử (người cùng công ty) lỗi HTTP ${r0.status}`);
      const before = state(evidence);
      assert.equal(Object.keys(before).length, 3, 'Thiếu object bằng chứng sau khi tải');

      // 1. Người cùng công ty xoá ảnh bằng chứng (T1.10).
      const peer = await remove(token.cungCongTy, evidence);
      assert.deepEqual(peer.removed, [], `T1.10: người cùng công ty xoá được ${JSON.stringify(peer.removed)}`);
      // 2. Chính người chụp xoá.
      const own = await remove(token.lam, evidence);
      assert.deepEqual(own.removed, [], `Chính người chụp xoá được ${JSON.stringify(own.removed)}`);
      // 3. Ghi đè bằng upsert.
      const over = await upload(token.lam, files.insp, jpeg(64), true);
      assert(!over.ok, `Ghi đè ảnh kiểm tra được (HTTP ${over.status})`);
      // 4. Dời ảnh ra khỏi thư mục bằng chứng.
      const mv = await storage(token.lam, 'object/move', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bucketId: BUCKET, sourceKey: files.insp, destinationKey: moved }),
      });
      assert(!mv.ok, `Dời ảnh kiểm tra được (HTTP ${mv.status})`);
      assert.deepEqual(state(evidence), before, 'Object bằng chứng bị đổi sau các lần thử');
      assert.equal(Object.keys(state([moved])).length, 0, 'Có object ở đích dời');

      // Đối chứng: gỡ tệp đính kèm thường của chính mình vẫn được.
      for (const [who, name] of [['lam', files.plainLam], ['cungCongTy', files.plainPeer]]) {
        const ctl = await remove(token[who], [name]);
        assert.deepEqual(ctl.removed, [name], `Đối chứng: ${who} không gỡ được tệp đính kèm của mình (HTTP ${ctl.status})`);
      }
      console.log('T1.10 PASS: xoá (người cùng công ty + chính chủ), ghi đè, dời ảnh bằng chứng đều bị từ chối; đối chứng gỡ tệp thường đạt.');
    } finally {
      await withTestCleanup(lease, test, async (_cleanupLease, runSql) => {
        const left = Object.keys(state([...all, moved]));
        if (left.length) {
          const svc = await remove(cred.testSecretKey, left);
          assert.equal(svc.removed?.length, left.length, `Dọn bằng service_role thiếu (HTTP ${svc.status})`);
        }
        await runSql(`DELETE FROM app_private.storage_object_links WHERE bucket_id = ${lit(BUCKET)}
          AND object_name IN (${[...all, moved].map(lit).join(', ')});`);
        assert.equal(Object.keys(state([...all, moved])).length, 0, 'Còn tệp thử sau khi dọn');
      });
    }
  });
}

main().then(() => process.exit(process.exitCode || 0), (e) => {
  console.error(`❌ ${e.message}`);
  process.exit(process.exitCode || 1);
});
