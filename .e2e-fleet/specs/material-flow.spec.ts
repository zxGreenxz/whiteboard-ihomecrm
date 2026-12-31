import { randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { login, trackConsoleErrors, USERS } from './auth';
import { queryTestFixture as sql } from '../support/test-project-sql';

/**
 * Kho vật tư từ phiếu chi tới công việc, chạy thật trong công ty DEMO của TEST:
 * lập phiếu chi mua đồ ⇒ bảng «Nhập kho» tự mở ⇒ một chạm vừa nhập vừa ghi dùng cho việc
 * ⇒ sửa phần dùng ⇒ việc khác lấy món đó từ tồn kho ⇒ đổi món ngay trên dòng của phiếu chi
 * ⇒ ghi việc không dùng vật tư rồi hoàn tác.
 *
 * Phòng, món, việc đều tạo riêng cho lượt chạy và dọn ở cuối. Phiếu chi được huỷ bằng đúng cửa của ứng dụng.
 */
const ORG = 'dddd0000-0000-4000-8000-000000000001';
const HOUSE = 'DEMO Toà B';
const EXPENSE = 'Mua đồ điện nước';

test.use({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Ho_Chi_Minh', serviceWorkers: 'block' });

/** Chữ cái thường, không có số, để tên món không bị hiểu thành số lượng. */
const letters = (length: number) => Array.from({ length }, () => 'bcdfghjklmnpqrstvxz'[randomInt(19)]).join('');
const uuid = (value: unknown) => {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw new Error('Thiếu mã dữ liệu thử TEST');
  return value;
};
const rpcDone = (page: Page, name: string) => page.waitForResponse((response) =>
  response.request().method() === 'POST' && new URL(response.url()).pathname === `/rest/v1/rpc/${name}`);

interface Fixture {
  actor: string; house: string; material: string; other: string; mark: string;
  roomA: string; roomB: string; roomC: string; repair: string; replace: string; clean: string; swap: string;
}

async function seed(): Promise<Fixture> {
  const mark = letters(7);
  const [base] = await sql<{ actor: string; house: string; job_type: string }>(`
    SELECT (SELECT u.id FROM auth.users u JOIN public.organization_memberships m ON m.user_id=u.id
        WHERE u.email='${USERS.chunha}' AND m.organization_id='${ORG}' AND m.status='ACTIVE') AS actor,
      (SELECT id FROM public.buildings WHERE organization_id='${ORG}' AND name='${HOUSE}') AS house,
      (SELECT id FROM public.job_types WHERE organization_id='${ORG}' AND is_repair LIMIT 1) AS job_type;`, true);
  const fixture: Fixture = {
    actor: uuid(base?.actor), house: uuid(base?.house), mark, material: randomUUID(), other: randomUUID(),
    roomA: randomUUID(), roomB: randomUUID(), roomC: randomUUID(),
    repair: randomUUID(), replace: randomUUID(), clean: randomUUID(), swap: randomUUID(),
  };
  const jobType = uuid(base?.job_type);
  const job = (id: string, room: string, title: string) => `('${id}','${ORG}','${fixture.actor}','E2E-${id.slice(0, 8)}',
    '${title}','COMPLETED',now(),'${jobType}','${fixture.house}','${room}','${fixture.actor}')`;
  await sql(`BEGIN;
    INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES
      ('${fixture.roomA}','${ORG}','${fixture.house}','E2E-kho-${mark}-A',0,0),
      ('${fixture.roomB}','${ORG}','${fixture.house}','E2E-kho-${mark}-B',0,0),
      ('${fixture.roomC}','${ORG}','${fixture.house}','E2E-kho-${mark}-C',0,0);
    INSERT INTO public.materials(id,organization_id,user_id,name,unit) VALUES
      ('${fixture.material}','${ORG}','${fixture.actor}','Vòi xịt ${mark}','cái'),
      ('${fixture.other}','${ORG}','${fixture.actor}','Dây cấp ${mark}','sợi');
    INSERT INTO public.jobs(id,organization_id,user_id,code,title,status,completion_time,job_type_id,building_id,room_id,assignee_id) VALUES
      ${job(fixture.repair, fixture.roomA, `Sửa vòi xịt ${mark}`)},
      ${job(fixture.replace, fixture.roomB, `Thay vòi xịt ${mark}`)},
      ${job(fixture.clean, fixture.roomB, `Thông bồn cầu ${mark}`)},
      ${job(fixture.swap, fixture.roomC, `Lắp vòi xịt ${mark}`)};
    COMMIT;`);
  return fixture;
}

async function cleanup(fixture: Fixture, vouchers: readonly string[]) {
  const jobs = [fixture.repair, fixture.replace, fixture.clean, fixture.swap].map((id) => `'${id}'`).join(',');
  const rooms = [fixture.roomA, fixture.roomB, fixture.roomC].map((id) => `'${id}'`).join(',');
  const materials = `'${fixture.material}','${fixture.other}'`;
  const ids = vouchers.map((id) => `'${uuid(id)}'`).join(',') || 'NULL';
  await sql(`BEGIN;
    DELETE FROM public.material_flow_reviews WHERE job_id IN (${jobs}) OR income_expense_id IN (${ids});
    UPDATE public.material_purchase_items SET used_usage_id=NULL,used_quantity=0,used_added=0
      WHERE purchase_id IN (SELECT id FROM public.material_purchases WHERE income_expense_id IN (${ids}));
    DELETE FROM public.material_purchases WHERE income_expense_id IN (${ids});
    DELETE FROM public.material_usages WHERE job_id IN (${jobs});
    DELETE FROM public.material_aliases WHERE material_id IN (${materials});
    DELETE FROM public.materials WHERE id IN (${materials});
    DELETE FROM public.jobs WHERE id IN (${jobs}) AND organization_id='${ORG}';
    COMMIT;`);
  for (const id of vouchers) {
    await sql(`BEGIN;
      SELECT set_config('request.jwt.claims','{"sub":"${fixture.actor}","role":"authenticated"}',true);
      SELECT public.thu_chi_huy_v1(jsonb_build_object('voucherId','${uuid(id)}','reason','E2E dọn phiếu thử kho vật tư',
        'idempotencyKey','${randomUUID()}'));
      COMMIT;`);
  }
  // Phiếu đã huỷ bị khoá và còn trỏ vào phòng, nên phòng chỉ ẩn đi như các bài thử tiền khác.
  await sql(`UPDATE public.rooms SET deleted_at=now() WHERE id IN (${rooms}) AND organization_id='${ORG}';`);
  const [left] = await sql<{ count: string }>(`SELECT (SELECT count(*) FROM public.materials WHERE id IN (${materials}))
    + (SELECT count(*) FROM public.jobs WHERE id IN (${jobs})) + (SELECT count(*) FROM public.rooms WHERE id IN (${rooms}) AND deleted_at IS NULL)
    + (SELECT count(*) FROM public.income_expenses WHERE id IN (${ids}) AND approval_status<>'CANCELLED') AS count;`, true);
  expect(Number(left?.count), 'Đã dọn hết dữ liệu thử').toBe(0);
}

/** Phiếu nhập, phần dùng cho từng việc và tồn hiện tại, đọc thẳng từ cơ sở dữ liệu. */
async function ledger(fixture: Fixture, voucher: string) {
  const [row] = await sql<Record<string, string | null>>(`
    SELECT m.on_hand::float8::text AS on_hand,
      (SELECT string_agg(concat_ws('/',i.quantity::float8,COALESCE(i.paid_amount,i.line_total)::float8),',')
        FROM public.material_purchase_items i JOIN public.material_purchases p ON p.id=i.purchase_id
        WHERE p.income_expense_id='${uuid(voucher)}') AS bought,
      (SELECT sum(ui.quantity)::float8::text FROM public.material_usage_items ui JOIN public.material_usages u ON u.id=ui.usage_id
        WHERE u.job_id='${fixture.repair}') AS repair,
      (SELECT sum(ui.quantity)::float8::text FROM public.material_usage_items ui JOIN public.material_usages u ON u.id=ui.usage_id
        WHERE u.job_id='${fixture.replace}') AS replaced,
      (SELECT state FROM public.material_flow_reviews WHERE job_id='${fixture.clean}') AS clean
    FROM public.materials m WHERE m.id='${fixture.material}';`, true);
  return row;
}

/** Món thật sự vào kho và món ghi cho việc lắp, khi người dùng đổi món ngay trên dòng của phiếu chi. Tồn: món cũ, món mới. */
async function swapped(fixture: Fixture, voucher: string) {
  const [row] = await sql<Record<string, string | null>>(`
    SELECT (SELECT string_agg(concat_ws('/',i.material_id,i.quantity::float8),',') FROM public.material_purchase_items i
        JOIN public.material_purchases p ON p.id=i.purchase_id WHERE p.income_expense_id='${uuid(voucher)}') AS bought,
      (SELECT string_agg(concat_ws('/',ui.material_id,ui.quantity::float8),',') FROM public.material_usage_items ui
        JOIN public.material_usages u ON u.id=ui.usage_id WHERE u.job_id='${fixture.swap}') AS used,
      (SELECT string_agg(m.on_hand::float8::text,',' ORDER BY m.id='${fixture.other}') FROM public.materials m
        WHERE m.id IN ('${fixture.material}','${fixture.other}')) AS on_hand;`, true);
  return row;
}

async function createExpense(page: Page, fixture: Fixture, name: string, room: 'A' | 'C') {
  await page.goto('/income-expense', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Thêm phiếu' }).click();
  await page.getByRole('menuitem', { name: 'Thêm phiếu lẻ' }).click();
  const form = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /THÊM PHIẾU THU\/CHI/i }) });
  await form.getByRole('tab', { name: 'Phiếu chi' }).click();
  await form.getByRole('combobox', { name: 'Tòa nhà *' }).click();
  await page.getByRole('option', { name: HOUSE, exact: true }).click();
  await form.getByRole('combobox', { name: 'Phòng', exact: true }).click();
  await page.getByRole('option', { name: `E2E-kho-${fixture.mark}-${room}`, exact: true }).click();
  await form.getByRole('textbox', { name: /Tên phiếu chi/i }).fill(name);
  await form.getByRole('button', { name: 'Thêm hạng mục' }).click();
  await page.getByRole('checkbox', { name: EXPENSE, exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận' }).click();
  await form.getByRole('textbox', { name: 'Số tiền' }).first().fill('150000');
  const [saved] = await Promise.all([rpcDone(page, 'create_income_expense_v1'), page.getByTestId('ie-form-save').click()]);
  expect(saved.status(), await saved.text()).toBe(200);
  return uuid((await saved.json()).id);
}

test('phiếu chi mua đồ vào kho, dùng cho việc và trừ tồn trong một luồng', async ({ page }) => {
  test.setTimeout(300_000);
  const errors = trackConsoleErrors(page);
  const fixture = await seed();
  const vouchers: string[] = [];
  const material = `Vòi xịt ${fixture.mark}`;
  const other = `Dây cấp ${fixture.mark}`;
  const name = `3 vòi xịt ${fixture.mark}`;
  const second = `2 vòi xịt ${fixture.mark}`;
  try {
    await login(page, 'chunha');
    const dialog = page.getByTestId('voucher-receipt-dialog');

    await test.step('Lưu phiếu chi xong thì bảng Nhập kho tự mở, một chạm nhập và ghi dùng cho việc', async () => {
      vouchers.push(await createExpense(page, fixture, name, 'A'));
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(name);
      await expect(dialog.getByRole('button', { name: material })).toBeVisible();
      await expect(dialog.getByRole('textbox', { name: /^Số lượng/ })).toHaveValue('3');
      await expect(dialog.getByRole('combobox', { name: 'Dùng cho' })).toHaveValue(`JOB:${fixture.repair}`);
      const [received] = await Promise.all([
        rpcDone(page, 'material_receive_voucher_v1'),
        dialog.getByRole('button', { name: 'Nhập kho 1 món' }).click(),
      ]);
      expect(received.status(), await received.text()).toBe(200);
      await expect(page.getByText(/Đã nhập kho 1 món từ phiếu/)).toBeVisible();
      await expect(dialog).toHaveCount(0);
      expect(await ledger(fixture, vouchers[0])).toEqual({ on_hand: '0', bought: '3/150000', repair: '3', replaced: null, clean: null });
    });

    await test.step('Mở lại phiếu chi, sửa còn dùng một cái thì hai cái về kho', async () => {
      await page.goto(`/income-expense/voucher/${vouchers[0]}`);
      const block = page.getByTestId('voucher-material-block');
      await expect(block).toContainText(`${material} ×3 · dùng cho Sửa vòi xịt ${fixture.mark}`);
      await block.getByRole('button', { name: 'Sửa', exact: true }).click();
      await dialog.getByRole('textbox', { name: 'Dùng ngay' }).fill('1');
      await expect(dialog).toContainText('cất kho 2');
      const [updated] = await Promise.all([
        rpcDone(page, 'material_receive_voucher_v1'),
        dialog.getByRole('button', { name: 'Lưu thay đổi' }).click(),
      ]);
      expect(updated.status(), await updated.text()).toBe(200);
      await expect(dialog).toHaveCount(0);
      expect(await ledger(fixture, vouchers[0])).toEqual({ on_hand: '2', bought: '3/150000', repair: '1', replaced: null, clean: null });
    });

    await test.step('Lập phiếu thứ hai rồi đóng bảng thì chưa ghi gì, phiếu nằm lại ở Cần ghi', async () => {
      vouchers.push(await createExpense(page, fixture, second, 'C'));
      await expect(dialog).toContainText(second);
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toHaveCount(0);
      expect(await swapped(fixture, vouchers[1])).toEqual({ bought: null, used: null, on_hand: '2,0' });
    });

    await page.setViewportSize({ width: 390, height: 844 });
    /** Hàng mở đầu bằng đúng tên đó; phiếu chi có thể nhắc tên việc ở phần sau. */
    const row = (title: string) => page.getByRole('listitem').filter({ hasText: new RegExp(`^\\s*${title}`) });

    await test.step('Trên điện thoại, việc khác được gợi ý đúng món đang tồn và trừ kho', async () => {
      await page.goto('/materials/inbox');
      const replace = row(`Thay vòi xịt ${fixture.mark}`);
      await expect(replace).toContainText(`${material} ×1`);
      await expect(page.getByText(name, { exact: true }), 'phiếu đã nhập không còn trong Cần ghi').toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'không tràn ngang').toBe(true);
      const [answered] = await Promise.all([
        rpcDone(page, 'material_job_answer_v1'),
        replace.getByRole('button', { name: 'Lưu 1 món' }).click(),
      ]);
      expect(answered.status(), await answered.text()).toBe(200);
      await expect(replace).toHaveCount(0);
      expect(await ledger(fixture, vouchers[0])).toEqual({ on_hand: '1', bought: '3/150000', repair: '1', replaced: '1', clean: null });
    });

    await test.step('Đổi món trên dòng của phiếu chi: kho nhập và việc ghi đúng món vừa đổi', async () => {
      const swap = row(`Lắp vòi xịt ${fixture.mark}`);
      await expect(swap).toContainText(`${material} ×2`);
      await swap.getByRole('button', { name: 'Chọn món' }).click();
      await swap.getByRole('button', { name: 'Đổi món' }).click();
      await swap.getByRole('combobox', { name: 'Tìm vật tư' }).fill(other);
      await swap.getByRole('option', { name: other }).click();
      await expect(swap.getByRole('checkbox', { name: other })).toBeChecked();
      const [answered] = await Promise.all([
        rpcDone(page, 'material_job_answer_v1'),
        swap.getByRole('button', { name: 'Lưu 1 món và xong' }).click(),
      ]);
      expect(answered.status(), await answered.text()).toBe(200);
      await expect(swap).toHaveCount(0);
      await expect(row(second), 'phiếu đã nhập kèm lượt trả lời việc').toHaveCount(0);
      expect(await swapped(fixture, vouchers[1])).toEqual({ bought: `${fixture.other}/2`, used: `${fixture.other}/2`, on_hand: '1,0' });
    });

    await test.step('Việc không dùng vật tư ghi một chạm và hoàn tác được', async () => {
      const clean = row(`Thông bồn cầu ${fixture.mark}`);
      const [skipped] = await Promise.all([
        rpcDone(page, 'material_flow_decide_v1'),
        clean.getByRole('button', { name: 'Không dùng vật tư' }).click(),
      ]);
      expect(skipped.status(), await skipped.text()).toBe(200);
      await expect(clean).toHaveCount(0);
      expect((await ledger(fixture, vouchers[0]))?.clean).toBe('SKIP');
      const [undone] = await Promise.all([
        rpcDone(page, 'material_flow_decide_v1'),
        page.getByRole('button', { name: 'Hoàn tác' }).last().click(),
      ]);
      expect(undone.status(), await undone.text()).toBe(200);
      await expect(clean).toBeVisible();
      expect((await ledger(fixture, vouchers[0]))?.clean).toBeNull();
    });

    expect(errors, 'Không có lỗi console trong cả luồng').toEqual([]);
  } finally {
    await cleanup(fixture, vouchers);
  }
});
