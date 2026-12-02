import { queryTestFixture } from '../support/test-project-sql';
import { readFileSync } from 'node:fs';

const DEMO_ORG_ID = 'dddd0000-0000-4000-8000-000000000001';
const DEMO_OWNER_EMAIL = process.env.FLEET_EMAIL_CHUNHA || 'demo.chunha@username.ihomecrm.local';
const DEMO_STAFF_EMAIL = process.env.FLEET_EMAIL_QUANLY || 'demo.quanly@username.ihomecrm.local';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface AdminConfig {
  pat: string;
  projectRef: string;
}

interface FeatureState {
  feature_key: string;
  mode: string;
  route: string;
  config_version: number | string;
  max_operation_count: number | string;
  max_single_amount_vnd: number | string;
  max_total_amount_vnd: number | string;
  used_count: number | string;
  used_amount: number | string;
}

interface RawPreflightRow {
  schema_ready: boolean;
  actor_id: string | null;
  flags: FeatureState[] | null;
  fixture: {
    building_id: string;
    building_name: string;
    room_id: string;
    room_name: string;
    customer_id: string;
    customer_name: string;
    customer_phone: string;
    receiving_account_id: string;
    receiving_account_name: string;
    fixed_service_names: string[];
    fixed_service_total: number | string;
  } | null;
}

export interface AccountingFixture {
  buildingId: string;
  buildingName: string;
  roomId: string;
  roomName: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  receivingAccountId: string;
  receivingAccountName: string;
  fixedServiceNames: string[];
  fixedServiceTotal: number;
}

export interface AccountingPreflight {
  ready: boolean;
  reason: string;
  managementProjectRef: string;
  actorId: string | null;
  fixture: AccountingFixture | null;
}

export interface AccountingState {
  invoiceTotal: number;
  invoicePaid: number;
  invoiceStatus: string;
  invoiceDeposit: number;
  collectionStatus: string;
  tenderCount: number;
  tenderMethods: string[];
  pnlAllocated: number;
  depositAllocated: number;
  sourcePnl: number;
  sourceDeposit: number;
  reversalPnl: number;
  reversalDeposit: number;
  activeReceiptCount: number;
  reversedPaymentCount: number;
  invalidReversalCount: number;
}

export interface CustomerCreditState {
  collectionGross: number;
  collectionApplied: number;
  collectionCredit: number;
  collectionChange: number;
  tenderMethods: string[];
  tenderCredit: number;
  lotAmount: number;
  lotRemaining: number;
  lotStatus: string;
  ledgerBalance: number;
}

function readOptional(url: URL): string | null {
  try {
    return readFileSync(url, 'utf8');
  } catch {
    return null;
  }
}

function loadAdminConfig(): AdminConfig {
  if (process.env.TEST_ENV_ONLY === '1') return { pat: '', projectRef: 'hzulujxgonszuleqticb' };
  const localConfig = readOptional(new URL('../../CLAUDE.local.md', import.meta.url));
  const pat =
    process.env.SUPABASE_PAT?.trim() ||
    localConfig?.match(/\bsbp_[A-Za-z0-9_-]+\b/)?.[0];
  if (!pat) {
    throw new Error(
      'Thiếu Supabase PAT: đặt SUPABASE_PAT hoặc cấu hình CLAUDE.local.md để preflight/cleanup E2E.',
    );
  }

  let projectRef = process.env.SUPABASE_PROJECT_REF?.trim();
  if (!projectRef) {
    projectRef = readOptional(new URL('../../supabase/.temp/project-ref', import.meta.url))?.trim();
  }
  if (!projectRef) {
    const linked = readOptional(
      new URL('../../supabase/.temp/linked-project.json', import.meta.url),
    );
    if (linked) {
      try {
        projectRef = JSON.parse(linked).ref;
      } catch {
        projectRef = undefined;
      }
    }
  }
  if (!projectRef || !/^[a-z0-9]+$/i.test(projectRef)) {
    throw new Error('Thiếu hoặc sai SUPABASE_PROJECT_REF cho E2E accounting chain.');
  }
  return { pat, projectRef };
}

function redact(value: string, secret: string): string {
  return value.replaceAll(secret, '[REDACTED]');
}

async function runSql<T>(query: string, config = loadAdminConfig()): Promise<T[]> {
  if (process.env.TEST_ENV_ONLY === '1') return queryTestFixture<T>(query);
  const { pat, projectRef } = config;
  const response = await fetch(
    `https://api.supabase.com/v1/projects/${projectRef}/database/query`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pat}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query }),
    },
  );
  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `Supabase Management SQL lỗi ${response.status}: ${redact(body, pat).slice(0, 3000)}`,
    );
  }
  try {
    return JSON.parse(body) as T[];
  } catch {
    throw new Error(`Supabase Management SQL trả JSON không hợp lệ: ${body.slice(0, 500)}`);
  }
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function uuidLiteral(value: string): string {
  if (!UUID_RE.test(value)) throw new Error(`UUID fixture không hợp lệ: ${value}`);
  return `${sqlLiteral(value)}::uuid`;
}

function number(value: number | string | null | undefined): number {
  return Number(value) || 0;
}

/**
 * Soft-delete sổ quỹ do fixture E2E tạo (đúng cách app xoá sổ). Chỉ nhận tên
 * mang tiền tố fixture và chỉ đụng org DEMO — sổ thật không thể lọt vào.
 */
const FLEET_SALARY_FIXTURE_NOTE = 'FLEET_FIXTURE salary-mobile-period';

/**
 * Bảo đảm tài khoản DEMO `quanly` CÓ cấu hình hưởng lương để spec lương chạy được
 * thay vì skip. Idempotent: có dòng active rồi (dù ai tạo) thì không đụng;
 * dòng do fixture tạo mang `note` nhận diện để cleanup chỉ xoá đúng nó.
 * effective_from lùi 3 tháng để nút "Tháng trước" có kỳ để lùi.
 * organization_id PHẢI có: bảng không tự điền, và thiếu nó thì mọi thao tác ghi
 * lương (thêm Thưởng/Trừ, trả lương) báo "Không xác định được tổ chức của nhân
 * viên" — cấu hình tạo qua app luôn mang org.
 */
export async function ensureDemoSalaryConfig(): Promise<'existing' | 'created'> {
  const rows = await runSql<{ existing: number; created: number }>(`
WITH staff AS (
  SELECT id FROM auth.users WHERE email = ${sqlLiteral(DEMO_STAFF_EMAIL)}
), owner AS (
  SELECT id FROM auth.users WHERE email = ${sqlLiteral(DEMO_OWNER_EMAIL)}
), existing AS (
  SELECT count(*)::int AS n FROM public.manager_salary_config c, staff
  WHERE c.staff_id = staff.id AND c.is_active = true
    AND (c.effective_to IS NULL OR c.effective_to >= date_trunc('month', CURRENT_DATE)::date)
), ins AS (
  INSERT INTO public.manager_salary_config
    (user_id, staff_id, base_salary, default_room_rent, income_goal, role_title, note, effective_from, is_active, organization_id)
  SELECT owner.id, staff.id, 8000000, 0, 0, 'Quản lý vận hành (fixture E2E)',
         ${sqlLiteral(FLEET_SALARY_FIXTURE_NOTE)},
         (date_trunc('month', CURRENT_DATE) - interval '3 months')::date, true,
         ${sqlLiteral(DEMO_ORG_ID)}::uuid
  FROM staff, owner, existing
  WHERE existing.n = 0
  RETURNING id
)
SELECT existing.n AS existing, (SELECT count(*)::int FROM ins) AS created FROM existing;
`);
  const row = rows[0];
  if (!row) throw new Error('ensureDemoSalaryConfig: không đọc được kết quả');
  return number(row.existing) > 0 ? 'existing' : 'created';
}

/** Xoá đúng dòng do fixture trên tạo (theo `note`), không đụng cấu hình thật. */
export async function cleanupDemoSalaryConfig(): Promise<number> {
  const rows = await runSql<{ deleted: number }>(`
WITH del AS (
  DELETE FROM public.manager_salary_config
  WHERE note = ${sqlLiteral(FLEET_SALARY_FIXTURE_NOTE)}
    AND staff_id = (SELECT id FROM auth.users WHERE email = ${sqlLiteral(DEMO_STAFF_EMAIL)})
  RETURNING id
)
SELECT count(*)::int AS deleted FROM del;
`);
  return number(rows[0]?.deleted);
}

const DEMO_SALARY_STAFF = `(SELECT id FROM auth.users WHERE email = ${sqlLiteral(DEMO_STAFF_EMAIL)})`;

/** id các dòng salary_monthly của DEMO quanly — chụp TRƯỚC spec để chỉ dọn dòng spec tạo. */
export async function demoSalaryMonthlyIds(): Promise<string[]> {
  const rows = await runSql<{ id: string }>(`
SELECT sm.id::text AS id FROM public.salary_monthly sm
WHERE sm.staff_id = ${DEMO_SALARY_STAFF}
  AND sm.organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid;
`);
  return rows.map((r) => r.id);
}

/** id người hưởng lương fixture (DEMO quanly) — ô chọn người nhận chỉ hiện tên, không hiện chức danh fixture. */
export async function demoSalaryStaffId(): Promise<string> {
  const rows = await runSql<{ id: string }>(`SELECT ${DEMO_SALARY_STAFF}::text AS id;`);
  const id = rows[0]?.id;
  if (!id) throw new Error('Không tìm thấy tài khoản demo.quanly cho fixture lương.');
  return id;
}

/**
 * Dọn dữ liệu lương spec tạo trên DEMO quanly: khoản Thưởng/Trừ mang tiền tố
 * fixture `E2E fleet `, rồi dòng salary_monthly nháp mà spec làm phát sinh (không
 * có trong `keepMonthlyIds`, còn DRAFT, không phiếu chi, không còn khoản nào).
 * Khoản thật và kỳ đã chốt không thể lọt vào.
 */
export async function cleanupDemoSalaryFixture(
  labelPrefix: string,
  keepMonthlyIds: string[],
): Promise<{ adjustments: number; monthly: number }> {
  if (!labelPrefix.startsWith('E2E fleet ')) {
    throw new Error(`Từ chối dọn khoản lương không thuộc fixture E2E: ${labelPrefix}`);
  }
  keepMonthlyIds.forEach((id) => uuidLiteral(id));
  const keep = keepMonthlyIds.length
    ? `AND sm.id NOT IN (${keepMonthlyIds.map((id) => uuidLiteral(id)).join(', ')})`
    : '';
  const rows = await runSql<{ adjustments: number; monthly: number }>(`
WITH adj AS (
  DELETE FROM public.salary_adjustments a
  USING public.salary_monthly sm
  WHERE a.salary_monthly_id = sm.id
    AND sm.staff_id = ${DEMO_SALARY_STAFF}
    AND sm.organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid
    AND a.label LIKE ${sqlLiteral(labelPrefix.replaceAll('%', '') + '%')}
  RETURNING a.id
), mon AS (
  DELETE FROM public.salary_monthly sm
  WHERE sm.staff_id = ${DEMO_SALARY_STAFF}
    AND sm.organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid
    AND sm.status = 'DRAFT'
    AND sm.payout_voucher_id IS NULL
    ${keep}
    AND NOT EXISTS (
      SELECT 1 FROM public.salary_adjustments a2
      WHERE a2.salary_monthly_id = sm.id AND a2.id NOT IN (SELECT id FROM adj)
    )
  RETURNING sm.id
)
SELECT (SELECT count(*)::int FROM adj) AS adjustments, (SELECT count(*)::int FROM mon) AS monthly;
`);
  return { adjustments: number(rows[0]?.adjustments), monthly: number(rows[0]?.monthly) };
}

/**
 * Đặt biệt danh cho dòng cấu hình lương DO FIXTURE TẠO (theo `note`) — màn lương khớp
 * "người nhận" của phiếu hoa hồng chưa gán ô QL bằng biệt danh hoặc tên gọi. Chủ công
 * ty DEMO KHÔNG đọc được họ tên demo.quanly (màn lương hiện tên dự phòng "Quản lý"),
 * nên không có biệt danh thì khớp tên không bao giờ xảy ra. Cấu hình thật không bị đụng:
 * trả 'khong-phai-fixture' để spec báo rõ thay vì đổi dữ liệu thật.
 */
export async function setDemoSalaryFixtureAlias(alias: string): Promise<'da-dat' | 'khong-phai-fixture'> {
  const rows = await runSql<{ id: string }>(`
UPDATE public.manager_salary_config
   SET alias = ${sqlLiteral(alias)}
 WHERE note = ${sqlLiteral(FLEET_SALARY_FIXTURE_NOTE)}
   AND staff_id = ${DEMO_SALARY_STAFF}
   AND organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid
RETURNING id::text AS id;`);
  return rows.length ? 'da-dat' : 'khong-phai-fixture';
}

export interface SalaryCommissionFixtureIds {
  actorId: string;
  roomId: string;
  customerId: string;
}

function salaryFixtureSql(ids: SalaryCommissionFixtureIds) {
  if (process.env.TEST_ENV_ONLY !== '1') throw new Error('Salary commission fixture requires TEST_ENV_ONLY=1');
  if (process.env.FLEET_USER_ID_CHUNHA && ids.actorId !== process.env.FLEET_USER_ID_CHUNHA) {
    throw new Error('Salary commission fixture owner differs from the browser actor');
  }
  return {
    actor: uuidLiteral(ids.actorId), room: uuidLiteral(ids.roomId), customer: uuidLiteral(ids.customerId),
    org: uuidLiteral(DEMO_ORG_ID), marker: sqlLiteral('e2e-hhql-' + ids.roomId),
  };
}

export async function createDemoCommissionManagerFixture(ids: SalaryCommissionFixtureIds) {
  const { actor, room, customer, org, marker } = salaryFixtureSql(ids);
  const [scope] = await queryTestFixture<{ account_id: string; today: string; month_end: string }>(`BEGIN;
    DO $setup$ DECLARE building uuid; BEGIN
      SELECT b.id INTO STRICT building FROM public.buildings b
        JOIN public.organization_memberships m ON m.organization_id=b.organization_id AND m.user_id=${actor}
        JOIN auth.users u ON u.id=m.user_id AND u.email=${sqlLiteral(DEMO_OWNER_EMAIL)} AND u.deleted_at IS NULL
        JOIN public.organizations o ON o.id=m.organization_id AND o.is_demo
        WHERE m.status='ACTIVE' AND m.revoked_at IS NULL AND m.member_type='OWNER'
          AND b.organization_id=${org} AND b.deleted_at IS NULL AND NOT b.is_virtual
          AND (SELECT allowed FROM app_private.authorize_tenant_action_v3(${actor},${org},'contracts.create',b.id,NULL))
        ORDER BY b.id LIMIT 1;
      INSERT INTO public.rooms(id,organization_id,building_id,name,description,rent_price,deposit_amount,status)
        VALUES(${room},${org},building,${marker},${marker},5000000,0,'AVAILABLE');
      INSERT INTO public.customers(id,organization_id,user_id,full_name,phone,notes)
        VALUES(${customer},${org},${actor},${marker},
          '09'||lpad((('x'||substr(${customer}::text,1,8))::bit(32)::bigint%100000000)::text,8,'0'),${marker});
    END $setup$;
    SELECT a.id AS account_id,public.org_today_v1(${org})::text AS today,
      (date_trunc('month',public.org_today_v1(${org}))+interval '1 month - 1 day')::date::text AS month_end
      FROM public.accounts a JOIN public.cashbook_possession_bindings p ON p.cashbook_id=a.id AND p.organization_id=a.organization_id
      JOIN public.organization_memberships m ON m.id=p.membership_id AND m.organization_id=a.organization_id
      WHERE a.organization_id=${org} AND a.deleted_at IS NULL AND NOT a.is_virtual
        AND m.user_id=${actor} AND m.status='ACTIVE' AND m.revoked_at IS NULL
        AND p.possession_kind='CUSTODIAN' AND p.valid_from<=now() AND (p.valid_to IS NULL OR p.valid_to>now())
      ORDER BY a.id LIMIT 1;
    COMMIT;`);
  if (!scope) throw new Error('Missing real TEST DEMO cashbook in the owner’s scope');
  return scope;
}

/** Cancel the fixture voucher and finalize its contract through the business writers, retaining signed history. */
export async function cleanupDemoCommissionManagerFixture(ids: SalaryCommissionFixtureIds, staffId: string) {
  const { actor, room, customer, org, marker } = salaryFixtureSql(ids);
  const staff = uuidLiteral(staffId);
  await queryTestFixture(`BEGIN;
    SET LOCAL lock_timeout='10s';
    SELECT set_config('request.jwt.claim.sub', ${actor}::text, true);
    DO $cleanup$
    DECLARE r public.rooms%ROWTYPE; c public.contracts%ROWTYPE; v public.income_expenses%ROWTYPE; receipt jsonb; debt numeric;
    BEGIN
      SELECT * INTO r FROM public.rooms WHERE id=${room} FOR UPDATE;
      IF NOT FOUND THEN
        IF EXISTS(SELECT FROM public.customers WHERE id=${customer}) THEN RAISE EXCEPTION 'Salary fixture customer has no owned room'; END IF;
        RETURN;
      END IF;
      IF r.organization_id IS DISTINCT FROM ${org} OR r.description IS DISTINCT FROM ${marker}
        OR NOT EXISTS(SELECT FROM public.customers WHERE id=${customer} AND user_id=${actor} AND organization_id=${org} AND notes=${marker})
        THEN RAISE EXCEPTION 'Salary room or customer does not match its TEST fixture'; END IF;
      IF (SELECT count(*) FROM public.contracts WHERE room_id=r.id)>1 THEN RAISE EXCEPTION 'Unexpected additional salary fixture contract'; END IF;
      SELECT * INTO c FROM public.contracts WHERE room_id=r.id FOR UPDATE;
      IF c.id IS NOT NULL AND (c.organization_id IS DISTINCT FROM ${org} OR c.notes IS DISTINCT FROM ${marker}
        OR NOT EXISTS(SELECT FROM app_private.canonical_write_operations op WHERE op.subject_id=c.id AND op.actor_id=${actor}
          AND op.organization_id=${org} AND op.operation='contract.create.v2' AND op.idempotency_key=${marker} AND op.completed_at IS NOT NULL)
        OR (SELECT count(*) FROM public.contract_customers WHERE contract_id=c.id)<>1
        OR NOT EXISTS(SELECT FROM public.contract_customers WHERE contract_id=c.id AND customer_id=${customer}))
        THEN RAISE EXCEPTION 'Salary fixture contract ownership mismatch'; END IF;
      IF EXISTS(SELECT FROM public.contract_customers WHERE customer_id=${customer} AND contract_id IS DISTINCT FROM c.id)
        OR EXISTS(SELECT FROM public.invoices WHERE (room_id=r.id OR contract_id=c.id)
          AND (contract_id IS DISTINCT FROM c.id OR organization_id IS DISTINCT FROM ${org} OR room_id IS DISTINCT FROM r.id OR coalesce(paid_amount,0)<>0))
        OR EXISTS(SELECT FROM public.room_reservations WHERE room_id=r.id AND status='HOLD')
        OR EXISTS(SELECT FROM public.room_next_claims WHERE room_id=r.id AND status='LIVE')
        THEN RAISE EXCEPTION 'Unrelated salary fixture customer, invoice or room claim'; END IF;
      FOR v IN SELECT * FROM public.income_expenses WHERE room_id=r.id OR contract_id=c.id FOR UPDATE LOOP
        IF c.id IS NULL OR v.organization_id IS DISTINCT FROM ${org} OR v.contract_id IS DISTINCT FROM c.id OR v.user_id IS DISTINCT FROM ${actor}
          OR v.type IS DISTINCT FROM 'EXPENSE' OR v.commission_kind IS DISTINCT FROM 'sale' OR v.invoice_id IS NOT NULL
          OR v.approval_status NOT IN ('UNAPPROVED','CANCELLED')
          OR NOT EXISTS(SELECT FROM public.income_expense_items WHERE income_expense_id=v.id AND organization_id=${org} AND description=${marker})
          OR EXISTS(SELECT FROM public.income_expense_postings WHERE voucher_id=v.id)
          OR EXISTS(SELECT FROM app_private.salary_commission_inclusions WHERE voucher_id=v.id)
          OR EXISTS(SELECT FROM app_private.commission_manager_links WHERE voucher_id=v.id AND
            (organization_id IS DISTINCT FROM ${org} OR manager_id IS DISTINCT FROM ${staff} OR created_by IS DISTINCT FROM ${actor} OR updated_by IS DISTINCT FROM ${actor}))
          THEN RAISE EXCEPTION 'Unrelated salary commission; refusing fixture teardown'; END IF;
        IF v.approval_status='UNAPPROVED' THEN PERFORM public.ie_compat_cancel_v2(ARRAY[v.id],${marker}); END IF;
      END LOOP;
      IF c.status IN ('ACTIVE','EXTENDED') THEN
        SELECT coalesce(sum(greatest(0,total_amount-coalesce(paid_amount,0))),0) INTO debt FROM public.invoices
          WHERE organization_id=${org} AND contract_id=c.id AND deleted_at IS NULL AND status IN ('APPROVED','PARTIAL_PAID','OVERDUE');
        receipt := public.confirm_contract_return_v2(${org},c.id,c.updated_at,${marker},greatest(public.org_today_v1(${org}),c.start_date),
          'EARLY_RETURN','IMMEDIATE',jsonb_build_object('deposit_refund',0,'outstanding_debt',debt,'penalty_fee',0,'excess_rent',0,
            'shortfall_mode','DEBT','refund_items','[]'::jsonb,'extra_charges','[]'::jsonb,'notes',${marker}),
          jsonb_build_object('state','MISSING','reason','Phòng TEST không có đồng hồ','readings','[]'::jsonb),${marker},
          jsonb_build_object('early_reason','LANDLORD_AGREEMENT'));
        IF receipt->>'state' IS DISTINCT FROM 'FINALIZED' THEN RAISE EXCEPTION 'Salary fixture exit did not finalize'; END IF;
      END IF;
      IF c.id IS NOT NULL AND NOT EXISTS(SELECT FROM public.contracts final JOIN public.contract_exit_cases e ON e.contract_id=final.id
        WHERE final.id=c.id AND final.status='TERMINATED' AND final.organization_id=${org} AND e.organization_id=${org}
          AND e.room_at_handover_id=r.id AND e.physical_actor=${actor} AND e.physical_idempotency_key=${marker} AND e.state='FINALIZED')
        THEN RAISE EXCEPTION 'Salary fixture has no finalized, owned contract return'; END IF;
      IF EXISTS(SELECT FROM public.income_expenses WHERE (contract_id=c.id OR room_id=r.id) AND commission_kind='sale' AND approval_status IS DISTINCT FROM 'CANCELLED')
        THEN RAISE EXCEPTION 'Salary fixture commission is still active'; END IF;
      UPDATE public.rooms SET deleted_at=coalesce(deleted_at,now()) WHERE id=r.id AND organization_id=${org} AND description=${marker};
      UPDATE public.customers SET deleted_at=coalesce(deleted_at,now()) WHERE id=${customer} AND organization_id=${org} AND notes=${marker};
      IF EXISTS(SELECT FROM public.rooms WHERE id=r.id AND deleted_at IS NULL)
        OR EXISTS(SELECT FROM public.customers WHERE id=${customer} AND deleted_at IS NULL)
        THEN RAISE EXCEPTION 'Salary fixture room or customer remains visible'; END IF;
    END $cleanup$;
    COMMIT;`);
}

/**
 * Dọn khoản định kỳ + số ghi đè do spec lương tạo (app_private, migration
 * 20260927081925). Chỉ org DEMO, chỉ bản ghi có lý do mang tiền tố fixture.
 * Bảng chưa có (migration chưa áp) ⇒ không làm gì, trả 'chua-ap-migration'.
 * Xoá cứng: nút "Xoá khoản" trên UI chỉ đánh dấu deleted_at.
 */
export async function cleanupDemoSalaryExtras(
  reasonPrefix: string,
): Promise<{ versions: number; items: number; overrides: number } | 'chua-ap-migration'> {
  if (!reasonPrefix.startsWith('E2E fleet ')) {
    throw new Error(`Từ chối dọn dữ liệu lương không thuộc fixture E2E: ${reasonPrefix}`);
  }
  const co = await runSql<{ ok: boolean }>(
    `SELECT to_regclass('app_private.salary_line_overrides') IS NOT NULL AS ok;`,
  );
  if (!co[0]?.ok) return 'chua-ap-migration';
  const like = sqlLiteral(reasonPrefix.replaceAll('%', '') + '%');
  const org = `${sqlLiteral(DEMO_ORG_ID)}::uuid`;
  // Câu riêng từng bảng: FK phiên bản → khoản là RESTRICT (kiểm ngay), còn các
  // DELETE trong cùng một câu CTE không có thứ tự chạy xác định.
  const rows = await runSql<{ versions: number; items: number; overrides: number }>(`
CREATE TEMP TABLE e2e_sal_items ON COMMIT DROP AS
  SELECT DISTINCT v.item_id FROM app_private.salary_recurring_item_versions v
  WHERE v.organization_id = ${org} AND v.reason LIKE ${like};
CREATE TEMP TABLE e2e_sal_dem (bang text, n int) ON COMMIT DROP;
WITH d AS (DELETE FROM app_private.salary_recurring_item_versions
           WHERE organization_id = ${org} AND item_id IN (SELECT item_id FROM e2e_sal_items) RETURNING 1)
INSERT INTO e2e_sal_dem SELECT 'versions', count(*) FROM d;
WITH d AS (DELETE FROM app_private.salary_recurring_items
           WHERE organization_id = ${org} AND id IN (SELECT item_id FROM e2e_sal_items) RETURNING 1)
INSERT INTO e2e_sal_dem SELECT 'items', count(*) FROM d;
WITH d AS (DELETE FROM app_private.salary_line_overrides
           WHERE organization_id = ${org} AND reason LIKE ${like} RETURNING 1)
INSERT INTO e2e_sal_dem SELECT 'overrides', count(*) FROM d;
SELECT (SELECT n FROM e2e_sal_dem WHERE bang = 'versions') AS versions,
       (SELECT n FROM e2e_sal_dem WHERE bang = 'items') AS items,
       (SELECT n FROM e2e_sal_dem WHERE bang = 'overrides') AS overrides;
`);
  return {
    versions: number(rows[0]?.versions),
    items: number(rows[0]?.items),
    overrides: number(rows[0]?.overrides),
  };
}

export async function cleanupFleetCashbook(name: string): Promise<void> {
  if (!name.startsWith('E2E Fleet ')) {
    throw new Error(`Từ chối dọn sổ quỹ không thuộc fixture E2E: ${name}`);
  }
  await runSql(`
UPDATE public.accounts
SET deleted_at = now()
WHERE organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid
  AND name = ${sqlLiteral(name)}
  AND deleted_at IS NULL;
`);
}

export async function getAccountingPreflight(
  plannedRent: number,
  plannedDeposit: number,
): Promise<AccountingPreflight> {
  const adminConfig = loadAdminConfig();
  const roomId = process.env.FLEET_CI_ACCOUNTING_ROOM;
  const customerId = process.env.FLEET_CI_ACCOUNTING_CUSTOMER;
  if ((process.env.FLEET_ATTESTED_TEST_SHA || roomId || customerId) && !(roomId && customerId)) {
    throw new Error('Cần đủ phòng và khách riêng cho bài kiểm thu tiền trên TEST.');
  }
  const rows = await runSql<RawPreflightRow>(`
WITH params AS (
  SELECT
    ${sqlLiteral(DEMO_ORG_ID)}::uuid AS organization_id,
    (SELECT id FROM auth.users WHERE email = ${sqlLiteral(DEMO_OWNER_EMAIL)}) AS actor_id
),
schema_state AS (
  SELECT
    to_regprocedure('public.create_contract_v2(jsonb,text)') IS NOT NULL
    AND to_regprocedure('public.record_invoice_collection_v5(uuid,date,jsonb,text,boolean,text,text,numeric,text)') IS NOT NULL
    AND to_regprocedure('public.reverse_invoice_collection_v5(uuid,date,text,text)') IS NOT NULL
    AND to_regprocedure('app_private.count_invalid_payment_reversals_v1(uuid)') IS NOT NULL
    AND to_regclass('public.active_payment_receipts') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'get_income_expense_layer_stats'
    )
    AND EXISTS (
      SELECT 1 FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'fa_monthly_pnl_accrual'
    ) AS ready
),
feature_state AS (
  SELECT
    feature.feature_key,
    feature.mode,
    app_private.evaluate_feature_route(feature.feature_key, params.organization_id) AS route,
    feature.config_version,
    feature.max_operation_count,
    feature.max_single_amount_vnd,
    feature.max_total_amount_vnd,
    count(operation.id) AS used_count,
    COALESCE(sum(operation.amount_vnd), 0) AS used_amount
  FROM params
  JOIN app_private.server_feature_flags feature
    ON feature.feature_key IN (
      'contract.create.v2',
      'invoice.collection.v5',
      'invoice.collection.reverse.v5'
    )
  LEFT JOIN app_private.server_feature_flag_operations operation
    ON operation.feature_key = feature.feature_key
   AND operation.config_version = feature.config_version
  GROUP BY feature.feature_key, feature.mode, feature.config_version,
           feature.max_operation_count, feature.max_single_amount_vnd,
           feature.max_total_amount_vnd, params.organization_id
),
eligible_room AS (
  SELECT
    building.id AS building_id,
    building.name AS building_name,
    room.id AS room_id,
    room.name AS room_name,
    account.id AS receiving_account_id,
    account.name AS receiving_account_name,
    COALESCE((
      SELECT jsonb_agg(service.name ORDER BY service.name)
      FROM public.building_services link
      JOIN public.services service ON service.id = link.service_id
      WHERE link.building_id = building.id
        AND link.is_active
        AND service.type <> 'METER_READING'
        AND COALESCE(link.unit_price_override, service.unit_price, 0) > 0
    ), '[]'::jsonb) AS fixed_service_names,
    COALESCE((
      SELECT sum(COALESCE(link.unit_price_override, service.unit_price, 0))
      FROM public.building_services link
      JOIN public.services service ON service.id = link.service_id
      WHERE link.building_id = building.id
        AND link.is_active
        AND service.type <> 'METER_READING'
    ), 0) AS fixed_service_total
  FROM params
  JOIN public.buildings building
    ON building.organization_id = params.organization_id
   AND building.deleted_at IS NULL
   AND NOT building.is_virtual
  JOIN public.rooms room
    ON room.building_id = building.id
   AND room.deleted_at IS NULL
   AND room.status = 'AVAILABLE'
   ${roomId ? 'AND room.id = ' + uuidLiteral(roomId) : ''}
  JOIN public.accounts account
    ON account.id = building.default_account_id_tt
   AND account.organization_id = params.organization_id
   AND account.deleted_at IS NULL
   AND NOT account.is_virtual
  WHERE params.actor_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.contracts contract
      WHERE contract.room_id = room.id
        AND contract.deleted_at IS NULL
        AND contract.status = 'ACTIVE'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.income_expenses voucher
      WHERE voucher.room_id = room.id
        AND voucher.contract_id IS NULL
        AND voucher.deleted_at IS NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.invoices invoice
      WHERE invoice.room_id = room.id
        AND invoice.deleted_at IS NULL
        AND invoice.billing_month = to_char(public.vn_local_date(clock_timestamp()), 'YYYY-MM')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.income_expenses voucher
      WHERE voucher.room_id = room.id
        AND voucher.deleted_at IS NULL
        AND to_char(voucher.voucher_date, 'YYYY-MM') =
            to_char(public.vn_local_date(clock_timestamp()), 'YYYY-MM')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.room_reservation_holds hold
      WHERE hold.room_id = room.id
        AND hold.status = 'PENDING_APPROVAL'
    )
    AND COALESCE((
      SELECT allowed FROM app_private.authorize_tenant_action_v3(
        params.actor_id, params.organization_id, 'contracts.create', building.id, NULL
      )
    ), false)
    AND COALESCE((
      SELECT allowed FROM app_private.authorize_tenant_action_v3(
        params.actor_id, params.organization_id, 'invoices.create', building.id, NULL
      )
    ), false)
    AND COALESCE((
      SELECT allowed FROM app_private.authorize_tenant_action_v3(
        params.actor_id, params.organization_id, 'thu_tien.collect', building.id, account.id
      )
    ), false)
    AND COALESCE((
      SELECT allowed FROM app_private.authorize_tenant_action_v3(
        params.actor_id, params.organization_id, 'thu_tien.undo', building.id, account.id
      )
    ), false)
  ORDER BY building.name, room.name
  LIMIT 1
),
customer AS (
  SELECT id, full_name, phone
  FROM params
  JOIN public.customers customer
    ON customer.organization_id = params.organization_id
   AND customer.deleted_at IS NULL
   ${customerId ? 'AND customer.id = ' + uuidLiteral(customerId) + ' AND customer.user_id = params.actor_id' : ''}
  ORDER BY customer.full_name, customer.id
  LIMIT 1
)
SELECT
  (SELECT ready FROM schema_state) AS schema_ready,
  (SELECT actor_id FROM params) AS actor_id,
  COALESCE((SELECT jsonb_agg(to_jsonb(feature_state) ORDER BY feature_key) FROM feature_state), '[]'::jsonb) AS flags,
  (
    SELECT jsonb_build_object(
      'building_id', room.building_id,
      'building_name', room.building_name,
      'room_id', room.room_id,
      'room_name', room.room_name,
      'customer_id', customer.id,
      'customer_name', customer.full_name,
      'customer_phone', customer.phone,
      'receiving_account_id', room.receiving_account_id,
      'receiving_account_name', room.receiving_account_name,
      'fixed_service_names', room.fixed_service_names,
      'fixed_service_total', room.fixed_service_total
    )
    FROM eligible_room room CROSS JOIN customer
  ) AS fixture;
`, adminConfig);

  const row = rows[0];
  if (!row) {
    return {
      ready: false,
      reason: 'Preflight SQL không trả dữ liệu.',
      managementProjectRef: adminConfig.projectRef,
      actorId: null,
      fixture: null,
    };
  }

  const rawFixture = row.fixture;
  const fixture: AccountingFixture | null = rawFixture
    ? {
        buildingId: rawFixture.building_id,
        buildingName: rawFixture.building_name,
        roomId: rawFixture.room_id,
        roomName: rawFixture.room_name,
        customerId: rawFixture.customer_id,
        customerName: rawFixture.customer_name,
        customerPhone: rawFixture.customer_phone,
        receivingAccountId: rawFixture.receiving_account_id,
        receivingAccountName: rawFixture.receiving_account_name,
        fixedServiceNames: rawFixture.fixed_service_names ?? [],
        fixedServiceTotal: number(rawFixture.fixed_service_total),
      }
    : null;

  const reasons: string[] = [];
  if (!row.schema_ready) reasons.push('thiếu RPC/view accounting rollout hoặc RPC kiểm chứng lợi nhuận');
  if (!row.actor_id) reasons.push(`không tìm thấy ${DEMO_OWNER_EMAIL}`);
  if (!fixture) reasons.push('không có phòng/khách/sổ quỹ DEMO đủ điều kiện và quyền');

  const flags = row.flags ?? [];
  const byKey = new Map(flags.map((flag) => [flag.feature_key, flag]));
  for (const key of [
    'contract.create.v2',
    'invoice.collection.v5',
    'invoice.collection.reverse.v5',
  ]) {
    const flag = byKey.get(key);
    if (!flag) reasons.push(`feature ${key} chưa được cấu hình`);
    else if (flag.route !== 'CANONICAL') reasons.push(`feature ${key} đang ở route ${flag.route}`);
  }

  if (fixture) {
    const estimatedAmount = plannedRent + plannedDeposit + fixture.fixedServiceTotal;
    for (const key of ['contract.create.v2', 'invoice.collection.v5']) {
      const flag = byKey.get(key);
      if (!flag || flag.mode !== 'CANARY') continue;
      const countRemaining = number(flag.max_operation_count) - number(flag.used_count);
      const amountRemaining = number(flag.max_total_amount_vnd) - number(flag.used_amount);
      if (countRemaining < 1) reasons.push(`canary ${key} đã hết lượt`);
      if (number(flag.max_single_amount_vnd) < estimatedAmount) {
        reasons.push(`canary ${key} không đủ hạn mức mỗi lần cho ${estimatedAmount}đ`);
      }
      if (amountRemaining < estimatedAmount) {
        reasons.push(`canary ${key} không đủ hạn mức tổng còn lại cho ${estimatedAmount}đ`);
      }
    }
  }

  return {
    ready: reasons.length === 0,
    reason: reasons.length === 0 ? 'Accounting rollout DEMO sẵn sàng.' : reasons.join('; '),
    managementProjectRef: adminConfig.projectRef,
    actorId: row.actor_id,
    fixture,
  };
}

export async function inspectAccountingState(
  invoiceId: string,
  collectionId: string,
): Promise<AccountingState> {
  const rows = await runSql<Record<string, unknown>>(`
WITH target_payments AS (
  SELECT payment.id, payment.reversed_at
  FROM public.payments payment
  WHERE payment.invoice_id = ${uuidLiteral(invoiceId)}
    AND payment.collection_id = ${uuidLiteral(collectionId)}
), target_allocations AS (
  SELECT allocation.accounting_class, allocation.amount
  FROM public.invoice_payment_allocations allocation
  WHERE allocation.collection_id = ${uuidLiteral(collectionId)}
), source_items AS (
  SELECT item.accounting_class, item.amount
  FROM public.income_expense_items item
  JOIN public.income_expenses voucher ON voucher.id = item.income_expense_id
  WHERE voucher.payment_collection_id = ${uuidLiteral(collectionId)}
    AND voucher.type = 'INCOME'
), reversal_items AS (
  SELECT item.accounting_class, item.amount
  FROM public.income_expense_items item
  JOIN public.income_expenses voucher ON voucher.id = item.income_expense_id
  WHERE voucher.payment_collection_id = ${uuidLiteral(collectionId)}
    AND voucher.type = 'EXPENSE'
    AND voucher.system_source = 'invoice.collection.reverse.v5'
)
SELECT
  invoice.total_amount AS invoice_total,
  invoice.paid_amount AS invoice_paid,
  invoice.status AS invoice_status,
  COALESCE((
    SELECT sum(item.amount) FROM public.invoice_items item
    WHERE item.invoice_id = invoice.id AND item.accounting_class = 'DEPOSIT'
  ), 0) AS invoice_deposit,
  collection.status AS collection_status,
  (SELECT count(*) FROM public.invoice_payment_tenders tender WHERE tender.collection_id = collection.id) AS tender_count,
  COALESCE((
    SELECT jsonb_agg(tender.payment_method ORDER BY tender.line_index)
    FROM public.invoice_payment_tenders tender WHERE tender.collection_id = collection.id
  ), '[]'::jsonb) AS tender_methods,
  COALESCE((SELECT sum(amount) FROM target_allocations WHERE accounting_class = 'PNL'), 0) AS pnl_allocated,
  COALESCE((SELECT sum(amount) FROM target_allocations WHERE accounting_class = 'DEPOSIT'), 0) AS deposit_allocated,
  COALESCE((SELECT sum(amount) FROM source_items WHERE accounting_class = 'PNL'), 0) AS source_pnl,
  COALESCE((SELECT sum(amount) FROM source_items WHERE accounting_class = 'DEPOSIT'), 0) AS source_deposit,
  COALESCE((SELECT sum(amount) FROM reversal_items WHERE accounting_class = 'PNL'), 0) AS reversal_pnl,
  COALESCE((SELECT sum(amount) FROM reversal_items WHERE accounting_class = 'DEPOSIT'), 0) AS reversal_deposit,
  (SELECT count(*) FROM public.active_payment_receipts receipt WHERE receipt.invoice_id = invoice.id) AS active_receipt_count,
  (SELECT count(*) FROM target_payments WHERE reversed_at IS NOT NULL) AS reversed_payment_count,
  COALESCE((
    SELECT sum(app_private.count_invalid_payment_reversals_v1(payment.id))
    FROM target_payments payment
  ), 0) AS invalid_reversal_count
FROM public.invoices invoice
JOIN public.invoice_payment_collections collection
  ON collection.id = ${uuidLiteral(collectionId)}
 AND collection.invoice_id = invoice.id
WHERE invoice.id = ${uuidLiteral(invoiceId)}
  AND invoice.organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid;
`);
  const row = rows[0];
  if (!row) throw new Error('Không tìm thấy invoice/collection E2E trong org DEMO.');
  return {
    invoiceTotal: number(row.invoice_total as string),
    invoicePaid: number(row.invoice_paid as string),
    invoiceStatus: String(row.invoice_status ?? ''),
    invoiceDeposit: number(row.invoice_deposit as string),
    collectionStatus: String(row.collection_status ?? ''),
    tenderCount: number(row.tender_count as string),
    tenderMethods: (row.tender_methods as string[]) ?? [],
    pnlAllocated: number(row.pnl_allocated as string),
    depositAllocated: number(row.deposit_allocated as string),
    sourcePnl: number(row.source_pnl as string),
    sourceDeposit: number(row.source_deposit as string),
    reversalPnl: number(row.reversal_pnl as string),
    reversalDeposit: number(row.reversal_deposit as string),
    activeReceiptCount: number(row.active_receipt_count as string),
    reversedPaymentCount: number(row.reversed_payment_count as string),
    invalidReversalCount: number(row.invalid_reversal_count as string),
  };
}

export async function inspectCustomerCreditState(
  invoiceId: string,
  collectionId: string,
): Promise<CustomerCreditState> {
  const rows = await runSql<Record<string, unknown>>(`
SELECT
  collection.gross_amount AS collection_gross,
  collection.applied_amount AS collection_applied,
  collection.credit_amount AS collection_credit,
  collection.change_amount AS collection_change,
  COALESCE((
    SELECT jsonb_agg(tender.payment_method ORDER BY tender.line_index)
    FROM public.invoice_payment_tenders tender
    WHERE tender.collection_id = collection.id
  ), '[]'::jsonb) AS tender_methods,
  COALESCE((
    SELECT sum(tender.credit_amount)
    FROM public.invoice_payment_tenders tender
    WHERE tender.collection_id = collection.id
  ), 0) AS tender_credit,
  lot.amount AS lot_amount,
  lot.remaining_amount AS lot_remaining,
  lot.status AS lot_status,
  COALESCE((
    SELECT sum(excess.amount)
    FROM public.excess_amounts excess
    WHERE excess.credit_lot_id = lot.id
  ), 0) AS ledger_balance
FROM public.invoice_payment_collections collection
JOIN public.invoices invoice ON invoice.id = collection.invoice_id
JOIN public.customer_credit_lots lot ON lot.source_collection_id = collection.id
WHERE collection.id = ${uuidLiteral(collectionId)}
  AND invoice.id = ${uuidLiteral(invoiceId)}
  AND invoice.organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid;
`);
  const row = rows[0];
  if (!row) throw new Error('Không tìm thấy customer credit E2E trong org DEMO.');
  return {
    collectionGross: number(row.collection_gross as string),
    collectionApplied: number(row.collection_applied as string),
    collectionCredit: number(row.collection_credit as string),
    collectionChange: number(row.collection_change as string),
    tenderMethods: (row.tender_methods as string[]) ?? [],
    tenderCredit: number(row.tender_credit as string),
    lotAmount: number(row.lot_amount as string),
    lotRemaining: number(row.lot_remaining as string),
    lotStatus: String(row.lot_status ?? ''),
    ledgerBalance: number(row.ledger_balance as string),
  };
}

const fixtureDeleteGuards = {
  'app_private.income_expense_flow_ownership': ['a00_flow_ownership_immutable', 'income_expense_id IN (SELECT id FROM _e2e_vouchers)'],
  'public.income_expense_posting_lines': ['a00_income_expense_posting_lines_immutable', 'posting_id IN (SELECT id FROM _e2e_postings)'],
  'public.income_expense_postings': ['a00_income_expense_postings_immutable', 'id IN (SELECT id FROM _e2e_postings)'],
  'public.finance_invoice_component_allocations': ['finance_invoice_component_allocations_immutable_guard',
    'collection_id IN (SELECT id FROM _e2e_collections) OR invoice_id IN (SELECT id FROM _e2e_invoices)'],
  'public.finance_invoice_components': ['finance_invoice_components_immutable_guard', 'invoice_id IN (SELECT id FROM _e2e_invoices)'],
  'public.finance_invoice_component_manifests': ['finance_invoice_component_manifests_immutable_guard', 'invoice_id IN (SELECT id FROM _e2e_invoices)'],
} as const;

/** Suspend just the immutable guard for this fixture's rows and restore its original firing mode. */
export function deleteAccountingFixtureRows(table: keyof typeof fixtureDeleteGuards): string {
  const [trigger, predicate] = fixtureDeleteGuards[table];
  return `DO $fixture_delete$
  DECLARE original_mode "char";
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM ${table} WHERE ${predicate}) THEN RETURN; END IF;
    LOCK TABLE ${table} IN SHARE ROW EXCLUSIVE MODE;
    SELECT tgenabled INTO STRICT original_mode FROM pg_catalog.pg_trigger
      WHERE tgrelid = '${table}'::regclass AND tgname = '${trigger}' AND NOT tgisinternal;
    IF current_setting('session_replication_role') <> 'origin' OR original_mode NOT IN ('O','A','R','D') THEN
      RAISE EXCEPTION 'Unexpected accounting trigger execution mode for %.%', '${table}', '${trigger}';
    END IF;
    IF original_mode IN ('O','A') THEN ALTER TABLE ${table} DISABLE TRIGGER ${trigger}; END IF;
    DELETE FROM ${table} WHERE ${predicate};
    IF original_mode = 'A' THEN ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${trigger};
    ELSIF original_mode = 'O' THEN ALTER TABLE ${table} ENABLE TRIGGER ${trigger}; END IF;
    IF (SELECT tgenabled FROM pg_catalog.pg_trigger WHERE tgrelid = '${table}'::regclass AND tgname = '${trigger}')
      IS DISTINCT FROM original_mode THEN RAISE EXCEPTION 'Accounting fixture trigger mode changed'; END IF;
  END $fixture_delete$;`;
}

export async function cleanupAccountingFixture(
  marker: string,
  contractId: string | null,
  scope: { actorId: string; roomId: string },
): Promise<void> {
  if (!/^\[E2E-ACCOUNTING:[a-zA-Z0-9-]+\]$/.test(marker)) {
    throw new Error('Từ chối cleanup accounting khi marker không thuộc fixture E2E.');
  }
  const contractIdLiteral = contractId ? uuidLiteral(contractId) : 'NULL::uuid';

  await runSql(`
BEGIN;
SET LOCAL statement_timeout = '2min';
SET LOCAL lock_timeout = '10s';
SELECT id FROM public.rooms
WHERE id = ${uuidLiteral(scope.roomId)} AND organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid
FOR UPDATE;
SELECT id FROM public.contracts
WHERE room_id = ${uuidLiteral(scope.roomId)} AND organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid
  AND notes LIKE ${sqlLiteral(marker)} || '%'
FOR UPDATE;

CREATE TEMP TABLE _e2e_cleanup_input ON COMMIT DROP AS
SELECT ${contractIdLiteral} AS contract_id;

CREATE TEMP TABLE _e2e_contracts ON COMMIT DROP AS
SELECT contract.id, contract.room_id
FROM public.contracts contract
WHERE contract.organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid
  -- SO THEO TIỀN TỐ, không so bằng. Ứng dụng NỐI THÊM dòng vào ghi chú hợp
  -- đồng sau khi tạo: applyDepositAdjustmentNote chèn "[Điều chỉnh cọc] …"
  -- khi cọc lệch tiền thuê, nên phép so BẰNG không còn khớp và bước dọn
  -- ngã ở "could not find the exact committed contract", để fixture lại trên
  -- DEMO. Dấu hiệu luôn đứng ĐẦU ghi chú nên tiền tố là phép so đúng.
  -- (Đo 17/09/2026; án lệ đã ghi từ 13–14/09.)
  AND contract.notes LIKE ${sqlLiteral(marker)} || '%'
  AND (
    (SELECT contract_id FROM _e2e_cleanup_input) IS NULL
    OR contract.id = (SELECT contract_id FROM _e2e_cleanup_input)
  );
ALTER TABLE _e2e_contracts ADD PRIMARY KEY (id);

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM _e2e_contracts c WHERE c.room_id IS DISTINCT FROM ${uuidLiteral(scope.roomId)}
    OR NOT EXISTS (SELECT 1 FROM app_private.canonical_write_operations op
      WHERE op.organization_id=${sqlLiteral(DEMO_ORG_ID)}::uuid AND op.operation='contract.create.v2'
        AND op.subject_id=c.id AND op.actor_id=${uuidLiteral(scope.actorId)} AND op.completed_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'Accounting fixture room or canonical actor does not match';
  END IF;
  IF (SELECT contract_id FROM _e2e_cleanup_input) IS NULL THEN
    IF (SELECT count(*) FROM _e2e_contracts) > 1 THEN
      RAISE EXCEPTION 'Accounting E2E cleanup marker matched multiple DEMO contracts';
    END IF;
  ELSE
    IF (SELECT count(*) FROM _e2e_contracts) <> 1 THEN
      RAISE EXCEPTION 'Accounting E2E cleanup could not find the exact committed contract';
    END IF;

    IF (
      SELECT count(*)
      FROM public.contracts contract
      WHERE contract.organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid
        AND contract.notes LIKE ${sqlLiteral(marker)} || '%'
    ) <> 1 THEN
      RAISE EXCEPTION 'Accounting E2E cleanup marker is not unique inside the DEMO org';
    END IF;
  END IF;
END
$guard$;

CREATE TEMP TABLE _e2e_invoices ON COMMIT DROP AS
SELECT invoice.id
FROM public.invoices invoice
WHERE invoice.contract_id IN (SELECT id FROM _e2e_contracts);
ALTER TABLE _e2e_invoices ADD PRIMARY KEY (id);

CREATE TEMP TABLE _e2e_collections ON COMMIT DROP AS
SELECT collection.id
FROM public.invoice_payment_collections collection
WHERE collection.invoice_id IN (SELECT id FROM _e2e_invoices)
   OR collection.contract_id IN (SELECT id FROM _e2e_contracts);
ALTER TABLE _e2e_collections ADD PRIMARY KEY (id);

CREATE TEMP TABLE _e2e_tenders ON COMMIT DROP AS
SELECT tender.id
FROM public.invoice_payment_tenders tender
WHERE tender.collection_id IN (SELECT id FROM _e2e_collections);
ALTER TABLE _e2e_tenders ADD PRIMARY KEY (id);

CREATE TEMP TABLE _e2e_payments ON COMMIT DROP AS
SELECT payment.id
FROM public.payments payment
WHERE payment.invoice_id IN (SELECT id FROM _e2e_invoices)
   OR payment.collection_id IN (SELECT id FROM _e2e_collections)
   OR payment.tender_id IN (SELECT id FROM _e2e_tenders);
ALTER TABLE _e2e_payments ADD PRIMARY KEY (id);

INSERT INTO _e2e_payments (id)
SELECT tender.payment_id
FROM public.invoice_payment_tenders tender
WHERE tender.id IN (SELECT id FROM _e2e_tenders)
  AND tender.payment_id IS NOT NULL
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE _e2e_vouchers ON COMMIT DROP AS
WITH RECURSIVE fixture_voucher AS (
  SELECT voucher.id
  FROM public.income_expenses voucher
  WHERE voucher.contract_id IN (SELECT id FROM _e2e_contracts)
     OR voucher.invoice_id IN (SELECT id FROM _e2e_invoices)
     OR voucher.payment_id IN (SELECT id FROM _e2e_payments)
     OR voucher.payment_collection_id IN (SELECT id FROM _e2e_collections)
     OR voucher.id IN (
       SELECT tender.voucher_id FROM public.invoice_payment_tenders tender
       WHERE tender.id IN (SELECT id FROM _e2e_tenders)
         AND tender.voucher_id IS NOT NULL
     )
  UNION
  SELECT child.id
  FROM public.income_expenses child
  JOIN fixture_voucher parent ON child.reversal_of_income_expense_id = parent.id
)
SELECT id FROM fixture_voucher;
ALTER TABLE _e2e_vouchers ADD PRIMARY KEY (id);

CREATE TEMP TABLE _e2e_postings ON COMMIT DROP AS
SELECT posting.id
FROM public.income_expense_postings posting
WHERE posting.voucher_id IN (SELECT id FROM _e2e_vouchers)
   OR posting.external_source_id IN (SELECT id FROM _e2e_collections)
   OR posting.external_source_line_id IN (SELECT id FROM _e2e_tenders);
ALTER TABLE _e2e_postings ADD PRIMARY KEY (id);

CREATE TEMP TABLE _e2e_evidence ON COMMIT DROP AS
SELECT DISTINCT evidence.id
FROM public.finance_evidence_objects evidence
LEFT JOIN public.finance_evidence_system_sources source
  ON source.evidence_id = evidence.id
LEFT JOIN public.income_expense_posting_evidence link
  ON link.evidence_id = evidence.id
WHERE source.collection_id IN (SELECT id FROM _e2e_collections)
   OR source.tender_id IN (SELECT id FROM _e2e_tenders)
   OR source.payment_id IN (SELECT id FROM _e2e_payments)
   OR link.posting_id IN (SELECT id FROM _e2e_postings);
ALTER TABLE _e2e_evidence ADD PRIMARY KEY (id);

CREATE TEMP TABLE _e2e_excess ON COMMIT DROP AS
SELECT excess.id
FROM public.excess_amounts excess
WHERE excess.contract_id IN (SELECT id FROM _e2e_contracts)
   OR excess.source_invoice_id IN (SELECT id FROM _e2e_invoices)
   OR excess.source_payment_id IN (SELECT id FROM _e2e_payments);
ALTER TABLE _e2e_excess ADD PRIMARY KEY (id);

CREATE TEMP TABLE _e2e_credit_lots ON COMMIT DROP AS
SELECT lot.id
FROM public.customer_credit_lots lot
WHERE lot.contract_id IN (SELECT id FROM _e2e_contracts)
   OR lot.source_collection_id IN (SELECT id FROM _e2e_collections)
   OR lot.source_tender_id IN (SELECT id FROM _e2e_tenders)
   OR lot.source_payment_id IN (SELECT id FROM _e2e_payments)
   OR lot.source_excess_amount_id IN (SELECT id FROM _e2e_excess);
ALTER TABLE _e2e_credit_lots ADD PRIMARY KEY (id);

DO $credit_boundary$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.invoices invoice JOIN _e2e_invoices fixture USING (id)
    WHERE invoice.organization_id IS DISTINCT FROM ${sqlLiteral(DEMO_ORG_ID)}::uuid
      OR invoice.room_id IS DISTINCT FROM ${uuidLiteral(scope.roomId)}
  ) OR EXISTS (
    SELECT 1 FROM public.invoice_payment_collections collection JOIN _e2e_collections fixture USING (id)
    WHERE collection.organization_id IS DISTINCT FROM ${sqlLiteral(DEMO_ORG_ID)}::uuid
      OR collection.actor_id IS DISTINCT FROM ${uuidLiteral(scope.actorId)}
      OR (collection.reversed_by IS NOT NULL AND collection.reversed_by <> ${uuidLiteral(scope.actorId)})
  ) OR EXISTS (
    SELECT 1 FROM public.income_expenses voucher JOIN _e2e_vouchers fixture USING (id)
    WHERE voucher.organization_id IS DISTINCT FROM ${sqlLiteral(DEMO_ORG_ID)}::uuid
      OR voucher.room_id IS DISTINCT FROM ${uuidLiteral(scope.roomId)}
      OR NOT EXISTS (SELECT 1 FROM _e2e_contracts contract WHERE contract.id = voucher.contract_id)
      OR coalesce(voucher.approved_by, voucher.user_id) IS DISTINCT FROM ${uuidLiteral(scope.actorId)}
  ) OR EXISTS (
    SELECT 1 FROM public.income_expense_postings posting JOIN _e2e_postings fixture USING (id)
    WHERE posting.organization_id IS DISTINCT FROM ${sqlLiteral(DEMO_ORG_ID)}::uuid
      OR posting.posted_by_user_id IS DISTINCT FROM ${uuidLiteral(scope.actorId)}
  ) THEN
    RAISE EXCEPTION 'Accounting E2E financial row outside fixture ownership';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.customer_credit_applications application
    WHERE (
      application.invoice_id IN (SELECT id FROM _e2e_invoices)
      OR application.excess_amount_id IN (SELECT id FROM _e2e_excess)
      OR application.reversal_excess_amount_id IN (SELECT id FROM _e2e_excess)
    )
      AND application.credit_lot_id NOT IN (SELECT id FROM _e2e_credit_lots)
  ) THEN
    RAISE EXCEPTION 'Accounting E2E cleanup crossed into a non-fixture credit lot';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.customer_credit_applications application
    WHERE application.credit_lot_id IN (SELECT id FROM _e2e_credit_lots)
      AND (
        (application.invoice_id IS NOT NULL AND application.invoice_id NOT IN (SELECT id FROM _e2e_invoices))
        OR (application.excess_amount_id IS NOT NULL AND application.excess_amount_id NOT IN (SELECT id FROM _e2e_excess))
        OR (application.reversal_excess_amount_id IS NOT NULL AND application.reversal_excess_amount_id NOT IN (SELECT id FROM _e2e_excess))
      )
  ) THEN
    RAISE EXCEPTION 'Accounting E2E credit was consumed outside the fixture';
  END IF;
END
$credit_boundary$;

CREATE TEMP TABLE _e2e_canonical ON COMMIT DROP AS
SELECT operation.organization_id, operation.operation, operation.subject_scope,
       operation.actor_id, operation.idempotency_key
FROM app_private.canonical_write_operations operation
WHERE operation.organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid
  AND (
    (
      operation.operation = 'contract.create.v2'
      AND operation.subject_id IN (SELECT id FROM _e2e_contracts)
    )
    OR (
      operation.operation = 'invoice.collection.v5'
      AND operation.subject_id IN (SELECT id FROM _e2e_collections)
      AND operation.subject_scope IN (SELECT id::text FROM _e2e_invoices)
    )
    OR (
      operation.operation = 'invoice.collection.reverse.v5'
      AND operation.subject_id IN (SELECT id FROM _e2e_collections)
      AND operation.subject_scope IN (SELECT id::text FROM _e2e_collections)
    )
  );

DELETE FROM app_private.server_feature_flag_operations feature_operation
USING _e2e_canonical operation
WHERE operation.operation IN ('contract.create.v2', 'invoice.collection.v5')
  AND feature_operation.feature_key = operation.operation
  AND feature_operation.organization_id = operation.organization_id
  AND feature_operation.operation_key = md5(concat_ws(
    '|', operation.operation, operation.organization_id::text,
    operation.subject_scope, operation.actor_id::text, operation.idempotency_key
  ));

SELECT app_private.begin_accounting_chain_write_v1();

-- Gỡ ownership của đúng fixture trước khi tháo các FK payload. Guard canonical
-- từ chối mọi UPDATE/DELETE payload khi ownership còn tồn tại, kể cả core xid.
-- Ownership là audit append-only; cleanup admin của fixture DEMO phải tạm tắt
-- trigger trên riêng bảng này trong cùng transaction rồi bật lại ngay. ALTER là
-- transactional nên bất kỳ lỗi nào phía sau cũng khôi phục trigger tự động.
${deleteAccountingFixtureRows('app_private.income_expense_flow_ownership')}

UPDATE public.payments
SET collection_id = NULL, tender_id = NULL, reversed_by_collection_id = NULL
WHERE id IN (SELECT id FROM _e2e_payments);

UPDATE public.income_expenses
SET payment_collection_id = NULL,
    reversal_of_income_expense_id = NULL,
    posting_id = NULL,
    active_posting_id_v2 = NULL
WHERE id IN (SELECT id FROM _e2e_vouchers);

UPDATE public.excess_amounts
SET credit_lot_id = NULL
WHERE id IN (SELECT id FROM _e2e_excess);

DELETE FROM public.customer_credit_applications application
WHERE application.credit_lot_id IN (SELECT id FROM _e2e_credit_lots)
   OR application.invoice_id IN (SELECT id FROM _e2e_invoices)
   OR application.excess_amount_id IN (SELECT id FROM _e2e_excess)
   OR application.reversal_excess_amount_id IN (SELECT id FROM _e2e_excess);
DELETE FROM public.invoice_payment_allocations allocation
WHERE allocation.collection_id IN (SELECT id FROM _e2e_collections)
   OR allocation.tender_id IN (SELECT id FROM _e2e_tenders)
   OR allocation.voucher_id IN (SELECT id FROM _e2e_vouchers);
DELETE FROM public.contract_deposit_links link
WHERE link.contract_id IN (SELECT id FROM _e2e_contracts)
   OR link.income_expense_id IN (SELECT id FROM _e2e_vouchers);
DELETE FROM app_private.payment_reversals reversal
WHERE reversal.original_payment_id IN (SELECT id FROM _e2e_payments)
   OR reversal.reversal_voucher_id IN (SELECT id FROM _e2e_vouchers);
DELETE FROM public.income_expense_posting_evidence link
WHERE link.posting_id IN (SELECT id FROM _e2e_postings)
   OR link.evidence_id IN (SELECT id FROM _e2e_evidence);
DELETE FROM public.finance_evidence_system_sources source
WHERE source.evidence_id IN (SELECT id FROM _e2e_evidence)
   OR source.collection_id IN (SELECT id FROM _e2e_collections)
   OR source.tender_id IN (SELECT id FROM _e2e_tenders)
   OR source.payment_id IN (SELECT id FROM _e2e_payments);
${deleteAccountingFixtureRows('public.income_expense_posting_lines')}
${deleteAccountingFixtureRows('public.income_expense_postings')}
DELETE FROM public.finance_evidence_objects evidence
WHERE evidence.id IN (SELECT id FROM _e2e_evidence);
${deleteAccountingFixtureRows('public.finance_invoice_component_allocations')}
${deleteAccountingFixtureRows('public.finance_invoice_components')}
DELETE FROM public.customer_credit_lots lot
WHERE lot.id IN (SELECT id FROM _e2e_credit_lots);
DELETE FROM public.excess_amounts excess
WHERE excess.id IN (SELECT id FROM _e2e_excess);
DELETE FROM public.invoice_payment_tenders tender
WHERE tender.id IN (SELECT id FROM _e2e_tenders);
DELETE FROM public.income_expense_items item
WHERE item.income_expense_id IN (SELECT id FROM _e2e_vouchers);
DELETE FROM public.income_expenses voucher
WHERE voucher.id IN (SELECT id FROM _e2e_vouchers);
DELETE FROM public.payments payment
WHERE payment.id IN (SELECT id FROM _e2e_payments);
DELETE FROM public.invoice_payment_collections collection
WHERE collection.id IN (SELECT id FROM _e2e_collections);
${deleteAccountingFixtureRows('public.finance_invoice_component_manifests')}

-- Finance V2 (24/07): canonical_write_operations là ledger APPEND-ONLY —
-- guard_canonical_write_operation() chặn DELETE (55000) kể cả replica role.
-- Dòng audit ledger của fixture là vô hại (không FK treo, không đụng balance)
-- nên KHÔNG xoá nữa; xoá sẽ làm cleanup nổ và bỏ lại toàn bộ rác phía trên.

SELECT app_private.end_accounting_chain_write_v1();

DELETE FROM public.notifications notification
WHERE notification.invoice_id IN (SELECT id FROM _e2e_invoices)
   OR notification.contract_id IN (SELECT id FROM _e2e_contracts);
-- invoice_audit_log (26/07): trigger a00_audit_append_only chặn DELETE (55000)
-- — cùng án lệ canonical_write_operations phía trên. Bảng KHÔNG có FK tới
-- invoices nên dòng audit mồ côi của fixture vô hại; xoá sẽ làm cleanup nổ
-- và rollback toàn bộ (bỏ lại contract/invoice/collection rác trong org DEMO).
DELETE FROM public.invoice_items item
WHERE item.invoice_id IN (SELECT id FROM _e2e_invoices);
DELETE FROM public.invoices invoice
WHERE invoice.id IN (SELECT id FROM _e2e_invoices);
UPDATE public.room_reservation_holds hold
SET contract_id = NULL, status = 'EXPIRED'
WHERE hold.contract_id IN (SELECT id FROM _e2e_contracts);
DELETE FROM public.contracts contract
WHERE contract.id IN (SELECT id FROM _e2e_contracts);
UPDATE public.rooms room
SET status = 'AVAILABLE'
WHERE room.id IN (SELECT room_id FROM _e2e_contracts)
  AND room.status IN ('AVAILABLE','OCCUPIED')
  AND (app_private.reservation_room_availability_blockers_v1(room.id,NULL) - 'ROOM_UNAVAILABLE') = '[]'::jsonb;

DO $verify$
BEGIN
  IF EXISTS (SELECT 1 FROM public.rooms r JOIN _e2e_contracts c ON c.room_id=r.id WHERE r.status IS DISTINCT FROM 'AVAILABLE')
    THEN RAISE EXCEPTION 'Accounting fixture room has an independent claim or changed status'; END IF;
  IF EXISTS (SELECT 1 FROM public.invoices WHERE id IN (SELECT id FROM _e2e_invoices))
    OR EXISTS (SELECT 1 FROM public.income_expenses WHERE id IN (SELECT id FROM _e2e_vouchers))
    OR EXISTS (SELECT 1 FROM public.income_expense_postings WHERE id IN (SELECT id FROM _e2e_postings))
    OR EXISTS (SELECT 1 FROM public.invoice_payment_collections WHERE id IN (SELECT id FROM _e2e_collections))
    OR EXISTS (SELECT 1 FROM public.customer_credit_lots WHERE id IN (SELECT id FROM _e2e_credit_lots))
    THEN RAISE EXCEPTION 'Accounting fixture cleanup left financial records'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.contracts contract
    WHERE contract.id = (SELECT contract_id FROM _e2e_cleanup_input)
      AND contract.organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid
  ) THEN
    RAISE EXCEPTION 'Accounting E2E cleanup failed to remove the committed contract';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.contracts contract
    WHERE contract.organization_id = ${sqlLiteral(DEMO_ORG_ID)}::uuid
      AND contract.notes LIKE ${sqlLiteral(marker)} || '%'
  ) THEN
    RAISE EXCEPTION 'Accounting E2E cleanup left the fixture marker behind';
  END IF;
END
$verify$;

COMMIT;
`);
}
