// @vitest-environment node
// Hoa hồng nhân viên ĐÃ DUYỆT chưa chi chuyển sang trả qua lương được kể cả khi tháng lợi nhuận và sổ quỹ đã chốt —
// migration 20261222054737 (chủ chốt 22/12/2026: chỉ đổi sổ giữ phiếu, không đổi lợi nhuận).
// Thân gốc của năm hàm lấy từ các migration đứng trước bản vá; migration tự ghim md5 nên bản
// gốc lệch production thì bước kiểm trước của nó đỏ ngay ở đây. Bài này kiểm cửa hẹp và ba trigger trên PostgreSQL
// nhúng; hai RPC gán quản lý / chốt lương với chồng trigger thật kiểm ở scripts/tests/test-commission-to-salary-live.sql
// trên TEST. Mọi mã phiếu, số tiền, tên ở đây là giả.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const db = new PGlite();
const read = (path: string) => readFileSync(path, "utf8").replace(/\r/g, "");
const MIG_DIR = "supabase/migrations";
const FILE = "20261222054737_hoa_hong_da_duyet_chua_chi_chuyen_sang_tra_qua_luong.sql";
const migration = read(join(MIG_DIR, FILE));
const BEFORE_FIX = readdirSync(MIG_DIR).filter((f) => f.endsWith(".sql") && f < FILE).sort().map((f) => [f, read(join(MIG_DIR, f))] as const);
/** Migration đổi tên hai RPC lương thành thân trong; thân nằm ở câu CREATE dưới tên cũ, trước migration này. */
const DOI_TEN = "20260930112705_rent_support_salary_source_bridge.sql";

/** Câu CREATE cuối cùng của hàm trong các migration trước `truoc`: từ đầu câu tới thẻ dollar đóng thân. */
function liveBeforeFix(name: string, truoc = FILE) {
  const re = new RegExp(`^CREATE OR REPLACE FUNCTION ${name.replace(/\./g, "\\.")}\\s*\\(`, "gim");
  let hit: { text: string; start: number } | null = null;
  for (const [file, text] of BEFORE_FIX) if (file < truoc) for (const m of text.matchAll(re)) hit = { text, start: m.index ?? 0 };
  if (!hit) throw Error(name);
  const tag = /\$[A-Za-z_]*\$/.exec(hit.text.slice(hit.start))?.[0];
  const open = tag ? hit.text.indexOf(tag, hit.start) : -1;
  const end = open < 0 || !tag ? -1 : hit.text.indexOf(tag, open + tag.length);
  if (!tag || end < 0) throw Error(name);
  return hit.text.slice(hit.start, end + tag.length) + ";";
}

/** Khoá sổ quỹ: production được vá tại chỗ (20260827100000) nên không có câu CREATE đủ thân ⇒ lấy thân mới, gỡ khối vừa thêm. */
function checkLockGoc() {
  const dau = migration.indexOf("CREATE OR REPLACE FUNCTION public.income_expenses_check_lock()");
  const than = migration.slice(dau, migration.indexOf("$function$;", dau) + "$function$;".length);
  const [a, b] = ["  -- 22/12/2026: chuyển hoa hồng", "  -- Mọi cặp (sổ, ngày)"].map((x) => than.indexOf(x));
  if (dau < 0 || a < 0 || b < a) throw Error("income_expenses_check_lock");
  return than.slice(0, a) + than.slice(b);
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1), ORG_KHAC = id(2), TOA = id(11), SO_THAT = id(31), SO_KHAC = id(32), SO_AO = id(33), SO_AO_KHAC = id(34);
const NGUOI = id(41);

let n = 100;
type Phieu = Partial<Record<"type" | "approval_status" | "posting_mode" | "posting_status" | "review_state", string | null>> & { canonical?: boolean; daXoa?: boolean };
async function phieu(p: Phieu = {}) {
  const pid = id(n++);
  const row = { type: "EXPENSE", approval_status: "APPROVED", posting_mode: "CASHBOOK", posting_status: "UNPOSTED", review_state: "RESOLVED", ...p };
  // Dữ liệu dựng khi chưa có khoá nào: tắt trigger trong lúc chèn.
  await db.exec("alter table public.income_expenses disable trigger user");
  await db.query(
    `insert into public.income_expenses(id, organization_id, building_id, code, type, voucher_date, approval_status, total_amount,
       account_id, posting_mode, posting_status, review_state, deleted_at)
     values ($1,$2,$3,$4,$5,'2026-11-10',$6,2650000,$7,$8,$9,$10,$11)`,
    [pid, ORG, TOA, `PX${n}`, row.type, row.approval_status, SO_THAT, row.posting_mode, row.posting_status, row.review_state, p.daXoa ? "2026-11-20" : null],
  );
  await db.exec("alter table public.income_expenses enable trigger user");
  if (p.canonical !== false) await db.query("insert into app_private.income_expense_flow_ownership values ($1)", [pid]);
  return pid;
}
const doc = async (pid: string) => (await db.query<{ r: Record<string, unknown> }>("select to_jsonb(ie) as r from public.income_expenses ie where id = $1", [pid])).rows[0].r;

const CHUYEN = `account_id = '${SO_AO}', posting_mode = 'NON_CASH', posting_status = 'NOT_APPLICABLE', approval_version = approval_version + 1, updated_at = now()`;
/** Chạy UPDATE như writer: mở cửa, ghi, đóng cửa trong một transaction. Trả lỗi hoặc null; luôn ROLLBACK trừ khi giữ. */
async function ghi(pid: string, set: string, { scope = "COMMISSION_TO_SALARY" as string | null, giu = false } = {}) {
  await db.exec("begin");
  try {
    if (scope) await db.query("select app_private.begin_ie_flex_write_v1($1, $2)", [pid, scope]);
    await db.exec(`update public.income_expenses set ${set} where id = '${pid}'`);
    if (scope) await db.query("select app_private.end_ie_flex_write_v1($1)", [pid]);
    await db.exec(giu ? "commit" : "rollback");
    return null;
  } catch (e) {
    await db.exec("rollback");
    return e as { code?: string; message: string };
  }
}
async function khoa({ ln = false, so = false }) {
  await db.query("update qa.khoa set ln = $1, so = $2", [ln, so]);
}

let truocBanVa: { code?: string; message: string } | null;

beforeAll(async () => {
  await db.exec(`
    -- Hai RPC lương không chạy ở bài này nên không dựng hết bảng của chúng.
    set check_function_bodies = off;
    create role anon; create role authenticated; create role service_role;
    create schema app_private; create schema auth; create schema qa;
    create function auth.uid() returns uuid language sql stable as $$ select '${NGUOI}'::uuid $$;
    create table qa.khoa(ln boolean, so boolean); insert into qa.khoa values (false, false);
    create table public.accounts(id uuid primary key, organization_id uuid, name text, is_virtual boolean);
    insert into public.accounts values ('${SO_THAT}','${ORG}','Sổ A',false), ('${SO_KHAC}','${ORG}','Sổ B',false),
      ('${SO_AO}','${ORG}','Sổ ảo hoa hồng',true), ('${SO_AO_KHAC}','${ORG_KHAC}','Sổ ảo công ty khác',true);
    create table public.income_expenses(
      id uuid primary key, organization_id uuid, building_id uuid, code text, type text, voucher_date date, approval_status text,
      approved_at timestamptz, total_amount numeric, notes text, attachments jsonb default '[]', account_id uuid,
      change_account_id uuid, rounding_account_id uuid, contract_id uuid, handover_id uuid,
      posting_mode text, posting_status text, review_state text, approval_version bigint not null default 3, posting_version bigint default 1,
      active_posting_id_v2 uuid, posting_id uuid, reversed_by_posting_id uuid, posted_at_v2 timestamptz,
      repeat_cycle text default 'NONE', repeat_infinity boolean default false, repeat_count int default 0,
      repeat_remaining int default 0, repeat_next_date date, deleted_at timestamptz, updated_at timestamptz default now());
    create table public.income_expense_postings(id uuid primary key default gen_random_uuid(), voucher_id uuid, account_id uuid,
      event_kind text, reversal_of_id uuid);
    create table app_private.income_expense_flow_ownership(income_expense_id uuid primary key);
    create function app_private.is_income_expense_flow_owned(p_id uuid) returns boolean language sql stable
      as $$ select exists (select 1 from app_private.income_expense_flow_ownership where income_expense_id = p_id) $$;
    create table app_private.ie_transition_authorization(income_expense_id uuid primary key, xid xid8, purpose text);
    create table app_private.ie_flex_writer_xids (
      transaction_id xid8 not null, backend_pid integer not null, income_expense_id uuid not null, scope text not null,
      opened_at timestamptz not null default now(),
      primary key (transaction_id, backend_pid, income_expense_id),
      constraint ie_flex_writer_xids_scope_chk check (scope in ('ANNOTATE', 'FLEX_EDIT', 'LINK_CONTRACT',
        'SALE_BONUS_DEPOSIT', 'CASHBOOK_MOVE', 'HANDOVER', 'STOP_RECURRING', 'REVISE', 'COLLECT_GPS')));
    create table app_private.salary_commission_books(organization_id uuid primary key, account_id uuid);
    insert into app_private.salary_commission_books values ('${ORG}','${SO_AO}'), ('${ORG_KHAC}','${SO_AO_KHAC}');
    create table app_private.salary_commission_inclusions(voucher_id uuid, period_month date, staff_id uuid);
    -- Khoá tháng lợi nhuận và khoá sổ quỹ: bản giả bật / tắt được, cùng câu lỗi mở đầu với bản thật.
    create function app_private.profit_month_locked_v1(uuid, date) returns boolean language sql stable as $$ select ln from qa.khoa $$;
    create function app_private.ie_profit_period_locked_month_v1(public.income_expenses, boolean) returns date language sql stable as $$ select null::date $$;
    create function app_private.assert_profit_month_open_v2(uuid, date, text) returns void language plpgsql
      as $$ begin if (select ln from qa.khoa) then raise exception '[PROFIT_LOCKED] %', $3; end if; end $$;
    create function app_private.raise_profit_period_locked_v1(uuid, date) returns void language plpgsql as $$ begin raise exception '[PROFIT_LOCKED]'; end $$;
    create function app_private.cashbook_closed_through_v1(p uuid) returns date language sql stable
      as $$ select case when (select so from qa.khoa) and p = '${SO_THAT}' then date '2026-11-30' end $$;
    -- Hàm khác migration đòi phải có mặt (không chạy ở bài này).
    create function app_private.salary_commission_book_v1(uuid) returns uuid language sql as $$ select null::uuid $$;
    create function app_private.ie_actor_is_company_owner_v1(uuid, uuid) returns boolean language sql as $$ select false $$;
    create function app_private.assert_period_open_for_edit_v1(uuid, text) returns void language sql as $$ select $$;
    create function public.can_do_on_building(text, text, uuid) returns boolean language sql as $$ select false $$;
    create function public.lock_salary_month_v1(date, jsonb, text) returns jsonb language sql as $$ select '{}'::jsonb $$;
    ${liveBeforeFix("app_private.begin_ie_flex_write_v1")}
    ${liveBeforeFix("app_private.end_ie_flex_write_v1")}
    ${liveBeforeFix("app_private.guard_income_expense_owned_payload")}
    ${liveBeforeFix("public.income_expenses_check_profit_lock")}
    ${checkLockGoc()}
    ${liveBeforeFix("public.assign_commission_manager_v1", DOI_TEN).replace("public.assign_commission_manager_v1", "app_private.rent_support_salary_assign_before_v1")}
    ${liveBeforeFix("public.lock_salary_month_v2", DOI_TEN).replace("public.lock_salary_month_v2", "app_private.rent_support_salary_lock_before_v2")}
    revoke all on function app_private.rent_support_salary_assign_before_v1(uuid,uuid,bigint,text) from public;
    revoke all on function app_private.rent_support_salary_lock_before_v2(date,jsonb,text) from public;
    create trigger a00_ie_owned_payload_freeze before update or delete on public.income_expenses
      for each row execute function app_private.guard_income_expense_owned_payload();
    create trigger a02_ie_profit_lock_upd before update on public.income_expenses
      for each row execute function public.income_expenses_check_profit_lock();
    create trigger trg_ie_check_lock_upd before update on public.income_expenses
      for each row execute function public.income_expenses_check_lock();
  `);
  const kep = await phieu();
  await khoa({ ln: true });
  truocBanVa = await ghi(kep, CHUYEN, { scope: null });
  await khoa({});
  await db.exec(migration);
  // Lane phát hành chạy lại được: lượt hai phải qua đúng bước ghim md5 của chính nó.
  await db.exec(migration);
}, 60_000);
afterAll(async () => { await db.close(); });

describe("cửa chuyển hoa hồng đã duyệt chưa chi sang trả qua lương", () => {
  it("trước bản vá: phiếu kẹt, không đường nào đổi sổ được", () => {
    expect(truocBanVa?.message).toMatch(/frozen/);
  });

  it.each([
    ["phiếu canonical, chưa chi", {}],
    ["phiếu canonical, lần chi đã hoàn tác", { posting_status: "REVERSED" }],
    ["phiếu cũ không niêm phong", { canonical: false }],
  ] as [string, Phieu][])("%s: qua được khi CẢ tháng lợi nhuận lẫn sổ quỹ đã chốt, chỉ đổi 5 cột", async (_ten, p) => {
    const pid = await phieu(p);
    const truoc = await doc(pid);
    await khoa({ ln: true, so: true });
    expect(await ghi(pid, CHUYEN, { giu: true })).toBeNull();
    await khoa({});
    const sau = await doc(pid);
    const doi = Object.keys(sau).filter((k) => JSON.stringify(sau[k]) !== JSON.stringify(truoc[k])).sort();
    expect(doi.filter((k) => k !== "updated_at")).toEqual(["account_id", "approval_version", "posting_mode", "posting_status"]);
    expect(sau).toMatchObject({ account_id: SO_AO, posting_mode: "NON_CASH", posting_status: "NOT_APPLICABLE", approval_status: "APPROVED", total_amount: 2650000 });
  });

  it("không mở cửa ⇒ vẫn bị khoá như cũ; mở cửa KHÁC cũng không mượn được", async () => {
    const pid = await phieu({ canonical: false });
    await khoa({ ln: true });
    expect((await ghi(pid, CHUYEN, { scope: null }))?.message).toContain("[PROFIT_LOCKED]");
    expect((await ghi(pid, CHUYEN, { scope: "REVISE" }))?.message).toContain("[PROFIT_LOCKED]");
    await khoa({ so: true });
    expect((await ghi(pid, CHUYEN, { scope: null }))?.message).toContain("[CASHBOOK_CLOSED]");
    await khoa({});
  });

  it.each([
    ["kèm đổi số tiền", {}, `${CHUYEN}, total_amount = 1`],
    ["kèm đổi ngày phiếu", {}, `${CHUYEN}, voucher_date = '2026-12-01'`],
    ["kèm huỷ duyệt", {}, `${CHUYEN}, approval_status = 'UNAPPROVED'`],
    ["kèm sửa ghi chú", {}, `${CHUYEN}, notes = 'x'`],
    ["sang sổ thật khác", {}, CHUYEN.replace(SO_AO, SO_KHAC)],
    ["sang sổ ảo của công ty khác", {}, CHUYEN.replace(SO_AO, SO_AO_KHAC)],
    ["vẫn để dấu sổ quỹ", {}, `account_id = '${SO_AO}', approval_version = approval_version + 1`],
    ["không lên phiên bản duyệt", {}, CHUYEN.replace("approval_version + 1", "approval_version")],
    ["phiếu ĐÃ chi", { posting_status: "POSTED" }, CHUYEN],
    ["phiếu còn chờ duyệt", { approval_status: "UNAPPROVED" }, CHUYEN],
    ["phiếu đã huỷ", { approval_status: "CANCELLED" }, CHUYEN],
    ["phiếu đã xoá", { daXoa: true }, CHUYEN],
    ["phiếu thu", { type: "INCOME" }, CHUYEN],
    ["phiếu đã ở sổ ảo", { posting_mode: "NON_CASH", posting_status: "NOT_APPLICABLE" }, CHUYEN],
  ] as [string, Phieu, string][])("từ chối: %s", async (_ten, p, set) => {
    for (const canonical of [true, false]) {
      const err = await ghi(await phieu({ ...p, canonical }), set);
      expect(err?.message ?? "KHÔNG bị chặn").toContain("commission to salary scope may only move");
      expect(err?.code).toBe("55000");
    }
  });

  it("còn bút toán sống ⇒ từ chối dù dấu ghi sổ nói chưa chi; bút toán đã đảo thì qua", async () => {
    const pid = await phieu();
    const { rows } = await db.query<{ id: string }>("insert into public.income_expense_postings(voucher_id, account_id, event_kind) values ($1,$2,'POSTING') returning id", [pid, SO_THAT]);
    expect((await ghi(pid, CHUYEN))?.message).toContain("commission to salary scope");
    await db.query("insert into public.income_expense_postings(voucher_id, account_id, event_kind, reversal_of_id) values ($1,$2,'REVERSAL',$3)", [pid, SO_THAT, rows[0].id]);
    expect(await ghi(pid, CHUYEN)).toBeNull();
  });

  it("giữ đủ chín cửa cũ và chỉ thêm một cửa", async () => {
    const { rows } = await db.query<{ d: string }>("select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'ie_flex_writer_xids_scope_chk'");
    expect([...rows[0].d.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).sort()).toEqual(["ANNOTATE", "CASHBOOK_MOVE", "COLLECT_GPS",
      "COMMISSION_TO_SALARY", "FLEX_EDIT", "HANDOVER", "LINK_CONTRACT", "REVISE", "SALE_BONUS_DEPOSIT", "STOP_RECURRING"]);
  });

  it("thân hàm đang chạy khác bản đã rà ⇒ migration tự dừng, không đè", async () => {
    await db.exec("begin");
    await db.exec("create or replace function public.income_expenses_check_lock() returns trigger language plpgsql as $x$ begin return new; end $x$");
    await expect(db.exec(migration.replace(/^(BEGIN|COMMIT);$/gm, ""))).rejects.toThrow(/KHÁC bản đã rà/);
    await db.exec("rollback");
  });
});
