#!/usr/bin/env node
// Replay FORWARD LANE (mọi migration > cutoff) lên đích diễn tập vừa khôi phục
// baseline, rồi đối chiếu với SỔ KỲ VỌNG — hai chiều, khớp cả thông điệp.
//
// VÌ SAO "APPLY SẠCH 100%" KHÔNG PHẢI TIÊU CHÍ
//   Baseline là SCHEMA-ONLY (manifest ghi containsData: false), còn nhiều
//   migration của repo này KHẲNG ĐỊNH TRÊN DỮ LIỆU THẬT trước khi dám chạy:
//   "Chỉ xoá được 0 dòng — quá ít so với 165.548", "Không có người dùng thường
//   nào để nghiệm thu. DỪNG." Trên database rỗng, DỪNG là chúng làm ĐÚNG việc;
//   ép chúng xanh là tự tạo một phép kiểm không bao giờ xanh, hoặc tệ hơn —
//   seed dữ liệu giả cho qua, tức làm mù chính chốt đo của migration.
//
//   Tiêu chí đúng (đo 13/08/2026, 39 file): SỐ LỖI SCHEMA THẬT = 0. File nào
//   dừng-vì-dữ-liệu hay chết-theo (cascade) thì khai trong
//   supabase/baseline/forward-lane-expectations.json kèm why + thông điệp.
//
// VÌ SAO ĐỐI CHIẾU HAI CHIỀU VÀ KHỚP THÔNG ĐIỆP
//   · File có entry mà CHẠY SẠCH → đỏ. Nghĩa là môi trường diễn tập vừa "dễ
//     hơn thực tế" (ai đó seed dữ liệu?) hoặc entry đã thối. Cả hai đáng biết.
//   · File dừng nhưng SAI thông điệp → đỏ. Một file dung-vi-du-lieu chết vì
//     lý do KHÁC (lỗi schema mới) mà chỉ so "có lỗi/không" thì lỗi mới được
//     entry cũ che mất — đúng lớp xanh-rỗng mà bài diễn tập sinh ra để chống.
//   · Entry mồ côi (không khớp file nào trên đĩa) → đỏ. Sổ đang nói về thứ
//     không tồn tại.
//
//   node scripts/dien-tap-forward-lane.mjs --dich "postgresql://…"
//   PSQL_DOCKER=<container> node scripts/dien-tap-forward-lane.mjs --dich "…"
//
// Chạy SAU dien-tap-khoi-phuc-baseline.mjs trên CÙNG đích. KHÔNG idempotent:
// replay lần hai trên cùng database sẽ khác kết quả (nhiều file đã có hiệu
// ứng) — muốn chạy lại thì khôi phục baseline lại từ đầu.
// Thoát: 0 = khớp sổ kỳ vọng · 1 = lệch · 3 = không kiểm được.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { giaiMoc, taoTruyVanRetirement } from "./check-forward-migration-idempotent.mjs";
import { chanProduction, coPsql, goiPsql } from "./lib/goi-psql-dich.mjs";
import { HERMES_RESTORE_BEFORE, HERMES_RESTORE_SOURCES, assertHermesRestoreStops, buildHermesRestoreFixture } from "./lib/restore-hermes-prerequisites.mjs";
import { splitSqlStatements } from "./network-center-function-bodies.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = join(repoRoot, "supabase", "migrations");
const POLICY = join(repoRoot, "supabase", "migration-policy.json");
const KY_VONG = join(repoRoot, "supabase", "baseline", "forward-lane-expectations.json");
const MANIFEST = join(repoRoot, "supabase", "baseline", "manifest.json");
const ACL_FIXTURE = join(repoRoot, "supabase", "baseline", "restore-settlement-acl-fixture.json");
const ACL_FIXTURE_SHA256 = "d2cf8ca8a71190720627e5804feb47c1e478b29d399a13a17e83ae1b36d89b41";
const RESTORE_GROUP = "restore-before-contract-settlement-2026-09-21";
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const literal = (s) => s === null ? "NULL" : "'" + s.replaceAll("'", "''") + "'";

// Baseline explicitly discarded ACL. Reconstruct ONLY the measured missing
// privileges, before the feature's original SQL; never replace function bodies.
// Both ends are catalog assertions, so a different raw baseline fails closed.
export function taoFixtureAcl(text, digest, group) {
  // JSON checkout may use CRLF on Windows; pin its canonical LF text.
  if (sha256(text.replaceAll("\r\n", "\n")) !== digest) throw Error("drill ACL fixture digest mismatch");
  const fixture = JSON.parse(text);
  if (!group || fixture.groupId !== group.id || fixture.firstMigration !== group.migrations[0].file
    || fixture.functions?.length !== 22 || new Set(fixture.functions.map(f => f.signature)).size !== 22) throw Error("drill ACL fixture shape mismatch");
  const roleList = (acl, owner) => {
    if (acl === null) return ["PUBLIC", owner];
    if (!/^\{[a-z_=X/,]+\}$/.test(acl)) throw Error("drill ACL fixture invalid ACL");
    return acl.slice(1, -1).split(",").map(item => {
      const [role, privilege] = item.split("=");
      if (privilege !== `X/${owner}` || (role && !/^[a-z_]+$/.test(role))) throw Error("drill ACL fixture invalid grant");
      return role || "PUBLIC";
    });
  };
  for (const f of fixture.functions) {
    if (!/^(public|app_private)\.[a-z_0-9]+\([a-z_0-9,\[\]]*\)$/.test(f.signature)
      || !/^[a-f0-9]{32}$/.test(f.before?.md5) || f.before.md5 !== f.after?.md5
      || f.before.owner !== "postgres" || f.after.owner !== "postgres") throw Error("drill ACL fixture changes definition/owner");
    roleList(f.before.acl, f.before.owner); roleList(f.after.acl, f.after.owner);
    const target = group.witness.functions.find(t => t.signature === f.signature);
    if (target && ["md5", "owner", "acl"].some(k => f.after[k] !== target.after[k])) throw Error("drill ACL fixture disagrees with retirement witness");
  }
  if (!group.witness.functions.every(f => fixture.functions.some(t => t.signature === f.signature))) throw Error("drill ACL fixture missing restored target");
  const guard = (state) => `DO $drill_acl$ DECLARE f record; p record; BEGIN
 FOR f IN SELECT * FROM (VALUES ${fixture.functions.map(f => `(${[f.signature, f[state].md5, f[state].owner, f[state].acl].map(literal).join(",")})`).join(",\n")}) e(signature,md5,owner,acl) LOOP
 SELECT md5(pg_get_functiondef(oid)) AS md5,proowner::regrole::text AS owner,proacl::text AS acl INTO p FROM pg_proc WHERE oid=to_regprocedure(f.signature);
 IF NOT FOUND OR p.md5 IS DISTINCT FROM f.md5 OR p.owner IS DISTINCT FROM f.owner OR p.acl IS DISTINCT FROM f.acl THEN RAISE EXCEPTION 'drill ACL ${state} drift: %',f.signature; END IF;
 END LOOP; END $drill_acl$;`;
  const changes = fixture.functions.filter(f => f.before.acl !== f.after.acl).map(f => {
    if (f.after.acl === null) throw Error("drill ACL fixture cannot reconstruct NULL ACL");
    return `REVOKE ALL ON FUNCTION ${f.signature} FROM ${roleList(f.before.acl, f.before.owner).join(",")};\n` +
      roleList(f.after.acl, f.after.owner).map(role => `GRANT EXECUTE ON FUNCTION ${f.signature} TO ${role};`).join("\n");
  });
  return `BEGIN;\nSET LOCAL search_path=public,pg_catalog;\nDO $role$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=${literal(group.witness.role)}) THEN RAISE EXCEPTION 'drill ACL reader role exists before feature'; END IF; END $role$;\n${guard("before")}\n${changes.join("\n")}\n${guard("after")}\nCOMMIT;`;
}

export function kiemCatalogPhucHoi(group, catalog, restored) {
  const w = group.witness;
  if (!catalog || catalog.functions?.length !== 44 || catalog.triggers?.length !== 5 || catalog.rolePresent !== !restored) throw Error("drill restore catalog size/role drift");
  const fn = new Map(catalog.functions.map(f => [f.signature, f]));
  const tr = new Map(catalog.triggers.map(t => [`${t.relation}:${t.name}`, t]));
  if (fn.size !== 44 || tr.size !== 5 || w.functions.length !== 14 || w.removedFunctions.length !== 30 || w.removedTriggers.length !== 3 || w.retainedTriggers.length !== 2) throw Error("drill restore catalog duplicates/manifest drift");
  for (const f of [...w.functions.map(f => ({ signature: f.signature, ...f[restored ? "after" : "before"] })), ...w.removedFunctions.map(f => restored ? { signature: f.signature, md5: null, owner: null, acl: null } : f)]) {
    if (!fn.has(f.signature) || ["md5", "owner", "acl"].some(k => fn.get(f.signature)[k] !== f[k])) throw Error(`drill restore catalog function drift: ${f.signature}`);
  }
  for (const t of [...w.removedTriggers.map(t => restored ? { ...t, md5: null, enabled: null } : t), ...w.retainedTriggers]) {
    const actual = tr.get(`${t.relation}:${t.name}`);
    if (!actual || ["md5", "enabled"].some(k => actual[k] !== t[k])) throw Error(`drill restore catalog trigger drift: ${t.name}`);
  }
}

/** Sàn chống rỗng: forward lane hiện 39 file — quét ra dưới mức này nghĩa là
 *  cutoff/glob hỏng chứ không phải lane teo lại, và "0 lệch" khi đó vô nghĩa. */
export const TOI_THIEU_FILE = 10;

export function docCutoff() {
  const p = JSON.parse(readFileSync(POLICY, "utf8"));
  return String(p.provisionalCutoff?.version ?? "");
}

/** Chỉ file .sql có version 14 chữ số SAU cutoff, theo thứ tự apply. */
export function chonFileForwardLane(tenTrenDia, cutoff) {
  return tenTrenDia
    .filter((t) => {
      const m = t.match(/^(\d{14})_.+\.sql$/);
      return Boolean(m) && m[1] > cutoff;
    })
    .sort();
}

const lifecycleFile = "20261021171251_nhac_viec_server_lifecycle_v1.sql";
const invoiceFile = "20261021183549_invoice_effective_outstanding_v1.sql";
const windowFile = "20261219105635_thong_bao_hang_loat_va_khung_gio.sql";

// Tên file xếp nhắc việc trước công thức nợ, ngược thứ tự đã áp. Giữ nguyên
// lần dừng đầu trong sổ. Chỉ chạy lại SQL gốc khi công thức vừa chạy sạch.
export function lifecycleFixture(source, invoice, results, ledger) {
  const sql = source.replaceAll("\r\n", "\n");
  if (sha256(sql) !== "fe3daf8710d213b85724bd87d272fc9680d503875d234b1d0d799fbc767478cc"
      || sha256(invoice.replaceAll("\r\n", "\n")) !== "19865fa07bd85ecac87b4b3c978e41a71e651d009aa8240ad0c0a389da026734")
    throw Error("Sai nguồn nhắc việc hoặc công thức nợ");
  const stop = results.find(r => r.ten === lifecycleFile);
  const prerequisite = results.at(-1);
  const expected = ledger[lifecycleFile];
  if (stop?.ok !== false || prerequisite?.ten !== invoiceFile || prerequisite.ok !== true
      || expected?.kyVong !== "dung-vi-thu-tu-ap"
      || expected.thongDiep !== "cần công thức nợ chung 20261021183549_invoice_effective_outstanding_v1"
      || !doiChieuKyVong([stop], { [lifecycleFile]: expected }).dat)
    throw Error("Sai điểm dừng nhắc việc hoặc chưa áp công thức nợ");
  return sql + `
DO $check_lifecycle$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
      WHERE oid = to_regprocedure('public.lifecycle_reminder_claim_v1(integer)'))
        IS DISTINCT FROM '55f995dbbcb3adcc9d0bbea92289bf49'
     OR to_regprocedure('app_private.lifecycle_family_event_v1(text)') IS NULL THEN
    RAISE EXCEPTION 'Sai phiên bản nhắc việc sau khi phục hồi';
  END IF;
END $check_lifecycle$;
`;
}

const publicInvoiceFile = "20260808100000_bo_sdt_khoi_payload_cong_khai.sql";
const refundFile = "20261219152338_ly_do_hoan_va_ngay_han_hoa_don.sql";

// Lần chạy trên baseline rỗng vẫn phải dừng vì không có payload để đo.
// Chạy lại đúng DDL và khối nghiệm thu với một khách mẫu, sau đó chỉ giữ DDL.
// ROLLBACK TO loại cả dữ liệu phát sinh từ trigger trước COMMIT của file gốc.
export function publicInvoiceFixture(source, stop, ledger) {
  const sql = source.replaceAll("\r\n", "\n");
  const expected = ledger[publicInvoiceFile];
  if (sha256(sql) !== "ee6ce0e77688401244d8dc33dc05084a800103852cac4e6733d4eb8d1042c8e5"
      || stop.ten !== publicInvoiceFile || stop.ok !== false
      || expected?.kyVong !== "dung-vi-du-lieu" || expected.thongDiep !== "phép nghiệm thu đang MÙ"
      || !doiChieuKyVong([stop], { [publicInvoiceFile]: expected }).dat)
    throw Error("Sai nguồn hoặc điểm dừng hóa đơn công khai");
  return sql.replace("DO $nghiem_thu$", () => `SAVEPOINT sample_public_invoice;
DO $sample$
DECLARE
  org uuid := gen_random_uuid();
  actor uuid := gen_random_uuid();
  customer uuid;
  contract uuid;
  code text;
  payload jsonb;
BEGIN
  IF EXISTS (SELECT FROM public.contracts) THEN
    RAISE EXCEPTION 'Diễn tập hóa đơn cần database không có hợp đồng';
  END IF;
  INSERT INTO auth.users(id) VALUES (actor);
  INSERT INTO public.organizations(id,slug,name) VALUES (org,'drill-invoice','Drill');
  INSERT INTO public.customers(organization_id,user_id,full_name,phone)
    VALUES (org,actor,'Drill','0000000000') RETURNING id INTO customer;
  INSERT INTO public.contracts(organization_id,user_id,signed_date,start_date,end_date,rent_price)
    VALUES (org,actor,current_date,current_date,current_date+1,0) RETURNING id,public_code INTO contract,code;
  INSERT INTO public.contract_customers(organization_id,contract_id,customer_id,is_representative)
    VALUES (org,contract,customer,true);
  payload := public.get_public_latest_invoice_by_code(code);
  IF payload #>> '{customer,full_name}' IS DISTINCT FROM 'Drill' OR payload->'customer' ? 'phone' THEN
    RAISE EXCEPTION 'Mẫu hóa đơn không có tên hoặc còn số điện thoại';
  END IF;
END $sample$;
DO $nghiem_thu$`).replace("\nCOMMIT;", () => `
ROLLBACK TO SAVEPOINT sample_public_invoice;
DO $verify_public_invoice$
BEGIN
  IF EXISTS (SELECT FROM public.contracts)
     OR md5(replace(pg_get_functiondef('public.get_public_latest_invoice_by_contract(uuid)'::regprocedure),chr(13),''))
        IS DISTINCT FROM '0f8fbd20bcceb7c7464cc487f69ea092' THEN
    RAISE EXCEPTION 'Sai phiên bản hóa đơn sau khi bỏ dữ liệu diễn tập';
  END IF;
END $verify_public_invoice$;
COMMIT;`);
}

export const workAIFile = "20261218163344_hom_nay_ai_va_phan_cong_zalo.sql";
// Chỉ trên đích diễn tập đã qua chanProduction. Đo lỗi thật trước, sau đó replay
// nguyên file với marker TEST trong một DB rỗng để có đủ bảng cho các bản kế tiếp.
export function workAIFixture(source, stop, ledger) {
  const sql = source.replaceAll("\r\n", "\n");
  const sha = createHash("sha256").update(sql).digest("hex");
  if (sha !== "947b918813caa07193867f9152449bcb455f98c7398661b4387e8ab8de1a8901"
      || stop.ten !== workAIFile || stop.ok || !ledger[workAIFile]
      || !doiChieuKyVong([stop], { [workAIFile]: ledger[workAIFile] }).dat)
    throw Error("Sai nguồn hoặc điểm dừng AI");
  return [
    "CREATE SCHEMA test_env;",
    "CREATE TABLE test_env.danh_dau(ref text);",
    sql,
    "DROP TABLE test_env.danh_dau;",
    "DROP SCHEMA test_env;",
    "DO $$ BEGIN IF to_regclass('app_private.work_ai_queue') IS NULL OR to_regprocedure('app_private.work_ai_day_v1(uuid,uuid,date)') IS NULL THEN RAISE EXCEPTION 'Thiếu dữ liệu nền AI'; END IF; END $$;",
  ].join("\n");
}

const zaloOrgFile = "20260813100000_zalo_khu_rieng_theo_cong_ty.sql";
const zaloMediaFile = "20260813110000_zalo_gui_media_va_idempotency.sql";
const zaloRoomFile = "20261225123633_zalo_goi_y_phong_hom_nay.sql";
const zaloEvidenceFile = "20261226132613_work_evidence_and_salary_owner.sql";
const zaloReminderFile = "20261227153529_nhac_quan_ly_gop_y_ai_16h.sql";

function zaloMediaStatements(source, results, ledger, patterns) {
  const sql = source.replaceAll("\r\n", "\n");
  if (sha256(sql) !== HERMES_RESTORE_SOURCES[zaloMediaFile]) throw Error("Sai nguồn media Zalo");
  const stops = results.filter(r => r.ten === zaloOrgFile || r.ten === zaloMediaFile);
  const org = ledger[zaloOrgFile], media = ledger[zaloMediaFile];
  if (stops.length !== 2 || stops[0].ten !== zaloOrgFile || stops[1].ten !== zaloMediaFile
      || stops.some(r => r.ok !== false)
      || org?.kyVong !== "dung-vi-du-lieu" || org.thongDiep !== "Không có người dùng org DEMO để nghiệm thu"
      || media?.kyVong !== "cascade" || media.tu !== zaloOrgFile
      || media.thongDiep !== "zalo_authorized_org_ids(unknown) does not exist"
      || !doiChieuKyVong(stops, { [zaloOrgFile]: org, [zaloMediaFile]: media }).dat)
    throw Error("Sai điểm dừng Zalo trước khi phục hồi cột");
  const statements = splitSqlStatements(sql).map(s => s.replace(/^(?:\s|--[^\n]*(?:\n|$))*/, ""));
  return patterns.map(pattern => {
    const matches = statements.filter(s => pattern.test(s));
    if (matches.length !== 1) throw Error("Sai DDL gốc Zalo: " + pattern);
    return matches[0];
  });
}

// Hermes đã dựng is_sale_partner và zalo_raw. Phục hồi thêm đúng cờ mà trigger
// theo nick cần và CHECK nhận tin thoại. Không tạo helper quyền hoặc bucket giả.
export function zaloRoomFixture(source, results, ledger) {
  const ddl = zaloMediaStatements(source, results, ledger, [
    /^ALTER TABLE public\.zalo_messages DROP CONSTRAINT IF EXISTS zalo_messages_msg_type_check$/,
    /^ALTER TABLE public\.zalo_messages ADD CONSTRAINT zalo_messages_msg_type_check\s+CHECK /,
    /^ALTER TABLE public\.zalo_conversations ADD COLUMN IF NOT EXISTS marked_unread boolean NOT NULL DEFAULT false$/,
    /^COMMENT ON COLUMN public\.zalo_conversations\.marked_unread IS /,
  ]);
  const msgCheck = voice => `EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.zalo_messages'::regclass
    AND conname='zalo_messages_msg_type_check' AND convalidated AND pg_get_constraintdef(oid)=
    $check$CHECK ((msg_type = ANY (ARRAY['text'::text, 'image'::text, 'file'::text, 'sticker'::text, 'sys'::text, 'video'::text${voice ? ", 'voice'::text" : ""}])))$check$)`;
  return `BEGIN;
DO $before_zalo$ BEGIN
  IF current_user <> 'postgres' OR EXISTS (SELECT FROM public.zalo_conversations) OR EXISTS (SELECT FROM public.zalo_messages)
     OR EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.zalo_conversations'::regclass
       AND attname IN ('marked_unread','work_alias','work_building') AND NOT attisdropped)
     OR NOT ${msgCheck(false)} THEN
    RAISE EXCEPTION 'Sai trạng thái trước phục hồi Zalo';
  END IF;
END $before_zalo$;
${ddl.join(";\n")};
DO $after_zalo$ BEGIN
  IF (SELECT count(*) FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid='public.zalo_conversations'::regclass AND a.attname IN ('marked_unread','is_sale_partner')
        AND NOT a.attisdropped AND a.atttypid='boolean'::regtype AND a.attnotnull AND pg_get_expr(d.adbin,d.adrelid)='false') <> 2
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.zalo_messages'::regclass
       AND attname='hidden_at' AND NOT attisdropped AND atttypid='timestamptz'::regtype)
     OR NOT ${msgCheck(true)} THEN
    RAISE EXCEPTION 'Sai trạng thái sau phục hồi Zalo';
  END IF;
END $after_zalo$;
COMMIT;`;
}

// Chỉ dựng khóa chống gửi trùng sau khi đã đo lỗi thiếu cột ở bước chứng cứ.
export function zaloReminderFixture(source, results, ledger) {
  const ddl = zaloMediaStatements(source, results, ledger, [
    /^ALTER TABLE public\.zalo_messages ADD COLUMN IF NOT EXISTS client_dedup_key text$/,
    /^COMMENT ON COLUMN public\.zalo_messages\.client_dedup_key IS\s+/,
    /^CREATE UNIQUE INDEX IF NOT EXISTS zalo_messages_client_dedup_uidx\s+ON public\.zalo_messages\(conversation_id, client_dedup_key\)\s+WHERE client_dedup_key IS NOT NULL$/,
  ]);
  const evidence = ledger[zaloEvidenceFile];
  const stops = results.filter(r => r.ten === zaloEvidenceFile);
  if (stops.length !== 1 || stops[0].ok !== false || evidence?.kyVong !== "cascade"
      || evidence.tu !== zaloMediaFile || evidence.thongDiep !== "column z.client_dedup_key does not exist"
      || !doiChieuKyVong(stops, { [zaloEvidenceFile]: evidence }).dat)
    throw Error("Sai điểm dừng chứng cứ Zalo trước khi phục hồi khóa chống gửi trùng");
  return `BEGIN;
DO $before_key$ BEGIN
  IF current_user <> 'postgres' OR EXISTS (SELECT FROM public.zalo_messages)
     OR to_regclass('public.zalo_messages_client_dedup_uidx') IS NOT NULL
     OR EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.zalo_messages'::regclass
       AND attname='client_dedup_key' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Sai trạng thái trước phục hồi khóa chống gửi trùng';
  END IF;
END $before_key$;
${ddl.join(";\n")};
DO $after_key$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.zalo_messages'::regclass
       AND attname='client_dedup_key' AND NOT attisdropped AND atttypid='text'::regtype AND NOT attnotnull AND NOT atthasdef)
     OR NOT EXISTS (SELECT FROM pg_index WHERE indexrelid='public.zalo_messages_client_dedup_uidx'::regclass
       AND indrelid='public.zalo_messages'::regclass AND indisvalid AND indisunique AND indisready
       AND indnatts=2 AND pg_get_indexdef(indexrelid,1,false)='conversation_id'
       AND pg_get_indexdef(indexrelid,2,false)='client_dedup_key'
       AND pg_get_expr(indpred,indrelid)='(client_dedup_key IS NOT NULL)') THEN
    RAISE EXCEPTION 'Sai trạng thái sau phục hồi khóa chống gửi trùng';
  END IF;
END $after_key$;
COMMIT;`;
}

function dauLoi(stderr) {
  const dong = String(stderr || "").split(/\r?\n/).find((l) => /ERROR|FATAL/.test(l));
  return (dong || String(stderr || "").trim().split(/\r?\n/)[0] || "(không có stderr)").slice(0, 220);
}

// Forward lane áp cả file trong MỘT giao dịch: hỏng ở đâu thì cuộn lại từ đầu. psql thì chạy
// từng câu, nên file dừng giữa chừng để lại hàm đã tạo mà chưa có quyền — trạng thái production
// không bao giờ có. Từ mốc này, file không tự mở giao dịch được bọc giống lane. Các file cũ giữ
// cách chạy cũ vì thông điệp trong sổ kỳ vọng của chúng đã đo theo cách đó.
export const MOC_BOC_GIAO_DICH = "20261226132500";
export function thamSoGiaoDich(ten, sql) {
  return ten >= MOC_BOC_GIAO_DICH && !/^\s*BEGIN\s*;/im.test(sql) ? ["--single-transaction"] : [];
}

/**
 * Đối chiếu kết quả chạy với sổ kỳ vọng. Thuần tuý, không I/O — test được.
 * ketQua: [{ ten, ok, stderr }] theo thứ tự chạy.
 *
 * `phamVi` (28/08/2026): Set tên file thuộc diff của push đang kiểm; `null` =
 * strict toàn bộ (hành vi cũ). Drill kích hoạt bởi paths supabase/migrations/**
 * nên migration của phiên A thiếu entry từng làm PR của phiên B đỏ. Replay vẫn
 * TUẦN TỰ TOÀN BỘ (tính đúng của lane phụ thuộc chuỗi), chỉ phần đối chiếu là
 * scoped: lệch ở file NGOÀI phạm vi hạ xuống `LECH-NGOAI-PHAM-VI` — in đầy đủ
 * chi tiết nhưng không đánh trượt; mọi chiều với file TRONG phạm vi giữ cứng.
 * Nợ cảnh báo tích tụ được quét bởi run cron strict hàng tuần (xem workflow).
 *
 * Trả { dat, dong: [{ ten, trangThai, chiTiet? }] } với trangThai:
 *   'chay-sach' | 'dung-dung-ky-vong' | 'LECH' | 'LECH-NGOAI-PHAM-VI'.
 */
export function doiChieuKyVong(ketQua, kyVong, phamVi = null) {
  const dong = [];
  const daCham = new Set();
  const nhanLech = (ten) => (phamVi && !phamVi.has(ten) ? "LECH-NGOAI-PHAM-VI" : "LECH");
  for (const k of ketQua) {
    daCham.add(k.ten);
    const e = kyVong[k.ten];
    if (!e) {
      if (k.ok) dong.push({ ten: k.ten, trangThai: "chay-sach" });
      else
        dong.push({
          ten: k.ten,
          trangThai: nhanLech(k.ten),
          chiTiet: `LỖI mà không có trong sổ kỳ vọng — lỗi schema thật, hoặc khẳng định dữ liệu mới chưa được phân loại: ${dauLoi(k.stderr)}`,
        });
    } else if (k.ok) {
      dong.push({
        ten: k.ten,
        trangThai: nhanLech(k.ten),
        chiTiet: `sổ kỳ vọng nói phải DỪNG (${e.kyVong}) mà lại chạy sạch — môi trường diễn tập "dễ hơn thực tế", hoặc entry đã thối`,
      });
    } else if (!String(k.stderr || "").includes(e.thongDiep)) {
      dong.push({
        ten: k.ten,
        trangThai: nhanLech(k.ten),
        chiTiet: `dừng nhưng SAI thông điệp — kỳ vọng chứa "${e.thongDiep}", nhận: ${dauLoi(k.stderr)}`,
      });
    } else {
      dong.push({ ten: k.ten, trangThai: "dung-dung-ky-vong" });
    }
  }
  for (const ten of Object.keys(kyVong)) {
    if (!daCham.has(ten)) {
      dong.push({
        ten,
        trangThai: nhanLech(ten),
        chiTiet: "entry trong sổ kỳ vọng không khớp file nào sau cutoff trên đĩa — file đã bị đổi tên/xoá, hoặc entry gõ sai tên",
      });
    }
  }
  return { dat: dong.every((d) => d.trangThai !== "LECH"), dong };
}

function main(argv) {
  const dich = argv[argv.indexOf("--dich") + 1];
  if (!dich || !/^postgres(ql)?:\/\//.test(dich)) {
    console.error('Dùng: node scripts/dien-tap-forward-lane.mjs --dich "postgresql://…"');
    return 3;
  }
  if (!coPsql()) {
    console.error("❌ Không tìm thấy psql. Cài PostgreSQL client 17+, HOẶC đặt PSQL_DOCKER=<container>.");
    return 3;
  }
  for (const p of [POLICY, KY_VONG, MANIFEST]) {
    if (!existsSync(p)) {
      console.error(`❌ Thiếu ${p.replace(repoRoot, ".")} — không đối chiếu được.`);
      return 3;
    }
  }
  try {
    chanProduction(dich, MANIFEST);
  } catch (e) {
    console.error(`❌ ${e.message}`);
    return 3;
  }

  const cutoff = docCutoff();
  if (!/^\d{14}$/.test(cutoff)) {
    console.error(`❌ Cutoff đọc từ migration-policy.json không hợp lệ: "${cutoff}"`);
    return 3;
  }
  const files = chonFileForwardLane(readdirSync(MIGRATIONS), cutoff);
  if (files.length < TOI_THIEU_FILE) {
    console.error(`❌ Chỉ quét ra ${files.length} file sau cutoff ${cutoff} (sàn ${TOI_THIEU_FILE}) — glob/cutoff hỏng, "0 lệch" lúc này vô nghĩa.`);
    return 3;
  }

  const kyVong = JSON.parse(readFileSync(KY_VONG, "utf8")).expectations ?? {};
  let restoreGroup; let fixtureSql; let hermesFixtureSql;
  try {
    const groups = JSON.parse(readFileSync(POLICY, "utf8")).idempotencyRetirements?.filter(g => g.id === RESTORE_GROUP);
    if (groups?.length !== 1) throw Error("drill restore retirement group missing/duplicate");
    restoreGroup = groups[0];
    // This fixture is for a disposable, local drill only, never a remote DB.
    if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(dich).hostname)) throw Error("drill ACL fixture requires a local disposable database");
    fixtureSql = taoFixtureAcl(readFileSync(ACL_FIXTURE, "utf8"), ACL_FIXTURE_SHA256, restoreGroup);
    for (const file of [lifecycleFile, invoiceFile, windowFile, publicInvoiceFile, refundFile, zaloRoomFile, zaloEvidenceFile, zaloReminderFile]) {
      if (!files.includes(file)) throw Error("Thiếu file diễn tập: " + file);
    }
    if (!files.includes(HERMES_RESTORE_BEFORE)) throw Error("Hermes restore boundary missing");
    hermesFixtureSql = buildHermesRestoreFixture(Object.fromEntries(Object.keys(HERMES_RESTORE_SOURCES).map(file => {
      if (!files.includes(file) || file >= HERMES_RESTORE_BEFORE) throw Error(`Hermes restore source outside lane: ${file}`);
      return [file, readFileSync(join(MIGRATIONS, file), "utf8")];
    })));
    for (const f of [...restoreGroup.migrations, restoreGroup.compensation]) {
      if (!files.includes(f.file) || sha256(readFileSync(join(MIGRATIONS, f.file), "utf8")) !== f.sha256) throw Error(`drill immutable migration digest mismatch: ${f.file}`);
    }
  } catch (error) {
    console.error(`❌ Không dựng được scenario phục hồi: ${error.message}`);
    return 3;
  }

  // --moc <ref>: đối chiếu CỨNG chỉ cho file thuộc diff moc..HEAD (28/08/2026)
  // — xem chú thích doiChieuKyVong. Replay vẫn tuần tự đủ. Dùng diff ĐẦY ĐỦ
  // (không --diff-filter=A): file bị xoá/đổi tên trong push này cũng thuộc
  // trách nhiệm của nó, entry mồ côi tương ứng phải cứng.
  const iMoc = argv.indexOf("--moc");
  let phamVi = null;
  if (iMoc >= 0) {
    const coRef = (r) => {
      try {
        execFileSync("git", ["rev-parse", "--verify", "-q", `${r}^{commit}`], {
          cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
        });
        return true;
      } catch { return false; }
    };
    const moc = giaiMoc(argv[iMoc + 1] ?? "", coRef);
    if (moc.kieu === "scoped") {
      phamVi = new Set(
        execFileSync("git", ["diff", "--name-only", `${moc.moc}..HEAD`, "--", "supabase/migrations"], {
          cwd: repoRoot, encoding: "utf8",
        }).split("\n").filter(Boolean).map((p) => p.replace(/\\/g, "/").split("/").pop()),
      );
      console.log(`Đối chiếu CỨNG cho ${phamVi.size} file thuộc diff ${moc.moc}..HEAD; lệch ở file ngoài diff chỉ cảnh báo.`);
    } else {
      console.log(`⚠ --moc: ${moc.lyDo} — đối chiếu STRICT toàn bộ (chiều an toàn).`);
    }
  }

  console.log(`Replay forward lane: ${files.length} file sau cutoff ${cutoff}`);
  console.log(`  đích: ${dich.replace(/:[^:@/]+@/, ":***@")}\n`);

  const t0 = Date.now();
  const ketQua = [];
  const psqlOptions = { encoding: "utf8", timeout: 5 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 };
  const checkCatalog = (restored) => {
    const r = goiPsql(["-d", dich, "-t", "-A", "-v", "ON_ERROR_STOP=1", "-c", taoTruyVanRetirement(restoreGroup)], psqlOptions);
    if (r.status !== 0) throw Error(`drill catalog query failed: ${dauLoi(r.stderr)}`);
    kiemCatalogPhucHoi(restoreGroup, JSON.parse(String(r.stdout).trim()), restored);
  };
  for (const ten of files) {
    if (ten === zaloRoomFile || ten === zaloReminderFile) {
      try {
        const fixture = ten === zaloRoomFile ? zaloRoomFixture : zaloReminderFixture;
        const input = fixture(readFileSync(join(MIGRATIONS, zaloMediaFile), "utf8"), ketQua, kyVong);
        const rebuilt = goiPsql(["-d", dich, "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], { ...psqlOptions, input });
        if (rebuilt.status !== 0) throw Error(dauLoi(rebuilt.stderr));
        console.log(ten === zaloRoomFile
          ? "→ Zalo giữ nguyên hai lần dừng, đã kiểm cờ chưa đọc và CHECK tin thoại trước khi áp gợi ý phòng."
          : "→ Đã đo lỗi chứng cứ và kiểm khóa chống gửi trùng Zalo trước lịch nhắc quản lý.");
      } catch (error) {
        console.error("❌ Không khôi phục được điều kiện Zalo", error.message);
        return 1;
      }
    }
    if (ten === HERMES_RESTORE_BEFORE) {
      try {
        assertHermesRestoreStops(ketQua, kyVong);
        const r = goiPsql(["-d", dich, "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], { ...psqlOptions, input: hermesFixtureSql });
        if (r.status !== 0) throw Error(dauLoi(r.stderr));
        console.log("→ Fixture Hermes PASS: 3 cascade stops giữ nguyên; dựng lease rỗng + queue.result + provider nguyên source đã pin, kiểm structure/body/owner/ACL/RLS trước Hermes.");
      } catch (error) {
        // Mandatory even outside --moc, just like the retirement scenario.
        console.error(`❌ Fixture prerequisite Hermes thất bại: ${error.message}`);
        return 1;
      }
    }
    if (ten === restoreGroup.migrations[0].file) {
      console.log("→ RAW baseline --no-acl không giữ ACL production: fixture cục bộ kiểm 22 hash/owner/ACL, khôi phục đúng 15 ACL; không đổi body hay dữ liệu.");
      const r = goiPsql(["-d", dich, "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], { ...psqlOptions, input: fixtureSql });
      if (r.status !== 0) {
        console.error(`❌ Fixture ACL lệch trạng thái baseline đã đo: ${dauLoi(r.stderr)}`);
        return 1;
      }
    }
    if (ten === restoreGroup.compensation.file) {
      try {
        checkCatalog(false);
        for (let replay = 1; replay <= 2; replay++) {
          const r = goiPsql(["-d", dich, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(MIGRATIONS, ten)], psqlOptions);
          if (r.status !== 0) throw Error(`compensation replay ${replay}: ${dauLoi(r.stderr)}`);
          checkCatalog(true);
        }
        console.log("→ Scenario phục hồi PASS: 15 SQL gốc dựng đủ witness 44 hàm/5 trigger/role; compensation nguyên digest chạy 2 lượt và witness sau mỗi lượt khớp.");
        ketQua.push({ ten, ok: true, stderr: "" });
      } catch (error) {
        // This gate is mandatory even outside --moc scope; no expected failure.
        console.error(`❌ Scenario phục hồi thất bại: ${error.message}`);
        return 1;
      }
      continue;
    }
    // Docker đã dùng stdin. Dùng cùng đường đọc với psql cài trực tiếp
    // để đối chiếu chính xác cả tiền tố psql:<stdin>:<dòng> trong sổ lỗi.
    const sql = readFileSync(join(MIGRATIONS, ten), "utf8");
    const r = goiPsql(["-d", dich, "-q", "-v", "ON_ERROR_STOP=1", ...thamSoGiaoDich(ten, sql), "-f", "-"], {
      ...psqlOptions, input: sql,
    });
    if (r.status !== 0 && restoreGroup.migrations.some(m => m.file === ten)) {
      console.error(`❌ Migration dựng đầu vào scenario phải chạy sạch, kể cả ngoài --moc: ${ten}: ${dauLoi(r.stderr)}`);
      return 1;
    }
    const stop = { ten, ok: r.status === 0, stderr: String(r.stderr || "") };
    ketQua.push(stop);
    if ((ten === zaloRoomFile || ten === zaloReminderFile) && !stop.ok) {
      console.error("❌ Không áp được " + ten + " sau phục hồi Zalo", dauLoi(stop.stderr));
      return 1;
    }
    if (ten === publicInvoiceFile) {
      try {
        const input = publicInvoiceFixture(readFileSync(join(MIGRATIONS, ten), "utf8"), stop, kyVong);
        const rebuilt = goiPsql(["-d", dich, "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], { ...psqlOptions, input });
        if (rebuilt.status !== 0) throw Error(dauLoi(rebuilt.stderr));
        console.log("→ Hóa đơn công khai đã kiểm tên, loại số điện thoại và hoàn tác dữ liệu mẫu.");
      } catch (error) {
        console.error("❌ Không khôi phục được hàm hóa đơn công khai", error.message);
        return 1;
      }
    }
    // Khi chỉ đổi script diễn tập, --moc không chứa file SQL phụ thuộc này.
    if (ten === refundFile && !stop.ok) {
      console.error("❌ Không áp được ngày hạn và lý do hoàn sau phục hồi", dauLoi(stop.stderr));
      return 1;
    }
    if (ten === invoiceFile) {
      try {
        const input = lifecycleFixture(readFileSync(join(MIGRATIONS, lifecycleFile), "utf8"),
          readFileSync(join(MIGRATIONS, invoiceFile), "utf8"), ketQua, kyVong);
        const rebuilt = goiPsql(["-d", dich, "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], { ...psqlOptions, input });
        if (rebuilt.status !== 0) throw Error(dauLoi(rebuilt.stderr));
        console.log("→ Giữ lần dừng nhắc việc, chạy lại sau công thức nợ và xác nhận đúng phiên bản hàm.");
      } catch (error) {
        console.error("❌ Không khôi phục được nhắc việc", error.message);
        return 1;
      }
    }
    // Bản cài giờ đẩy sử dụng trực tiếp hàm vừa phục hồi, phải chạy sạch cả ngoài --moc.
    if (ten === windowFile && !stop.ok) {
      console.error("❌ Không áp được khung giờ thông báo sau phục hồi", dauLoi(stop.stderr));
      return 1;
    }
    if (ten === workAIFile && !stop.ok) {
      try {
        const input = workAIFixture(readFileSync(join(MIGRATIONS, ten), "utf8"), stop, kyVong);
        const rebuilt = goiPsql(["-d", dich, "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], { ...psqlOptions, input });
        if (rebuilt.status !== 0) throw Error(dauLoi(rebuilt.stderr));
        console.log("→ AI giữ nguyên lỗi thiếu cron. Replay lần hai theo chế độ TEST đã dựng bảng và hàm, không tạo lịch.");
      } catch (error) {
        console.error("❌ Không dựng lại được AI sau lỗi cron", error.message);
        return 1;
      }
    }
  }

  const { dat, dong } = doiChieuKyVong(ketQua, kyVong, phamVi);
  const dem = { "chay-sach": 0, "dung-dung-ky-vong": 0, LECH: 0, "LECH-NGOAI-PHAM-VI": 0 };
  for (const d of dong) {
    dem[d.trangThai] += 1;
    if (d.trangThai === "LECH") console.error(`  ✗ ${d.ten}\n      ${d.chiTiet}`);
    // In ĐẦY ĐỦ chi tiết cho lệch ngoài phạm vi — hạ mức không có nghĩa là giấu.
    if (d.trangThai === "LECH-NGOAI-PHAM-VI") console.warn(`  ⚠ ${d.ten} (ngoài diff — không đánh trượt)\n      ${d.chiTiet}`);
  }
  console.log(
    `\n${Math.round((Date.now() - t0) / 1000)}s · ${dem["chay-sach"]} chạy sạch · ${dem["dung-dung-ky-vong"]} dừng đúng kỳ vọng · ${dem.LECH} LỆCH` +
      (phamVi ? ` · ${dem["LECH-NGOAI-PHAM-VI"]} lệch ngoài diff (cảnh báo — cron tuần sẽ quét strict)` : ""),
  );
  if (!dat) {
    console.error("\n❌ Forward lane LỆCH sổ kỳ vọng — xem từng dòng ✗ ở trên.");
    return 1;
  }
  console.log("✅ Forward lane khớp sổ kỳ vọng trên baseline có fixture ACL lịch sử; scenario phục hồi đã kiểm 2 lượt. Baseline RAW tự nó không bảo toàn ACL.");
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv));
}
