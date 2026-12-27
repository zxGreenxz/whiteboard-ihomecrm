import { expect, test, type Page } from '@playwright/test';
import { cleanupTestInvoices, createTestInvoice } from '../support/ui-invoice-fixture';
import { testPublicApi } from '../support/test-project-sql';
import { login, trackConsoleErrors } from './auth';

type Invoice = Awaited<ReturnType<typeof createTestInvoice>>;
type State = Awaited<ReturnType<Invoice['read']>>;
type Source = State['previous_debt_sources'][number];
type Due = Source & { month: string };

const RENT = 200_000;
const vnd = (amount: number) => amount.toLocaleString('vi-VN') + ' đ';
const currency = (amount: number) => amount.toLocaleString('vi-VN', { style: 'currency', currency: 'VND' });
const period = (month: string) => month.split('-').reverse().join('/');
const sum = (sources: Source[]) => sources.reduce((n, line) => n + line.amount, 0);
// Quy tắc tổng dương của hoá đơn: chỉ làm tròn lên nghìn nếu phần lẻ từ 900đ.
const total = (debt: number) => Math.floor((RENT + debt + 100) / 1000) * 1000;

test.afterEach(cleanupTestInvoices);

function sameSources(actual: Source[], expected: Source[]) {
  return Array.isArray(actual) && actual.length === expected.length &&
    expected.every(s => actual.some(row => row?.type === 'invoice' && row.id === s.id && row.amount === s.amount));
}

// Không cho lưu hoá đơn đã duyệt, gọi đường cũ sửa trực tiếp bảng hoặc ghi thử lần hai.
// Chỉ mở đúng một lần cập nhật nháp khi số tiền và từng nguồn đã được đối chiếu.
async function guardWrites(page: Page, invoice: Invoice) {
  let permitted: Due[] | undefined;
  let sent = 0;
  let blocked = false;
  const endpoint = invoice.origin + '/rest/v1/rpc/update_invoice_v1';
  const reads = new Set([
    'rpc/invoice_loss_report_v1', 'rpc/invoice_refundable_v1', 'rpc/invoice_adjustment_build_v1',
    'rpc/invoice_effective_outstanding_v1', 'rpc/invoice_amount_parts_v1',
    'rpc/invoice_statistics_v3', 'rpc/invoice_list_v1',
  ]);
  await page.route('**/rest/v1/**', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method())) return route.continue();
    const path = url.pathname.slice('/rest/v1/'.length);
    if (!path.includes('invoice') && path !== 'payments') return route.continue();
    if (reads.has(path) && url.origin === invoice.origin && req.method() === 'POST') return route.continue();
    if (!blocked && permitted && req.method() === 'POST' && req.url() === endpoint && !sent) {
      const args = req.postDataJSON();
      const debt = sum(permitted);
      if (args?.p_invoice_id === invoice.id && args.p_contract_id === invoice.contractId &&
          args.p_building_id === invoice.buildingId && args.p_notes === invoice.marker &&
          args.p_billing_month === invoice.month && args.p_subtotal === RENT && args.p_discount_amount === 0 &&
          args.p_items?.length === 1 && args.p_items[0]?.type === 'RENT' && args.p_items[0].amount === RENT &&
          args.p_previous_debt === debt && args.p_total_amount === total(debt) &&
          sameSources(args.p_previous_debt_sources, permitted)) {
        sent++;
        return route.continue();
      }
    }
    blocked = true;
    return route.abort('blockedbyclient');
  });
  return {
    allowDraft(sources: Due[]) { permitted = sources; },
    verify(count: number) {
      expect(blocked, 'Có thao tác ghi ngoài phạm vi hoá đơn thử').toBe(false);
      expect(sent).toBe(count);
    },
  };
}

async function openEditor(page: Page, invoice: Invoice, mode: 'Sửa' | 'Điều chỉnh') {
  await page.locator('button[title="Chỉnh sửa"]').click();
  const dialog = page.getByRole('dialog', { name: mode + ' hoá đơn', exact: true });
  await expect(dialog.getByText(invoice.number, { exact: true })).toBeVisible();
  const debt = dialog.locator('[aria-label="Nợ cũ kỳ trước"]');
  const block = debt.locator('xpath=../..');
  await expect(debt).toHaveAttribute('title', mode === 'Sửa' ? 'Máy tự tính từ hoá đơn cũ chưa tất toán' : 'Nguồn nợ giữ cố định');
  await expect(block.locator('input, textarea, [contenteditable=true]')).toHaveCount(0);
  return {
    dialog, debt, rows: block.getByRole('listitem'),
    reload: dialog.getByRole('button', { name: 'Tải lại nợ cũ', exact: true }),
    amount: dialog.getByTestId('invoice-entry-total'),
  };
}

async function checkDetail(page: Page, debt: number) {
  const row = (label: string) => page.getByRole('row').filter({ has: page.getByText(label, { exact: true }) });
  const previous = row('Nợ cũ kỳ trước');
  await expect(previous.getByRole('cell').last()).toHaveText(currency(debt));
  await expect(row('Tổng cộng').getByRole('cell').last()).toHaveText(currency(total(debt)));
  return previous;
}

test('đã duyệt: điều chỉnh giá phòng giữ nguyên nợ cũ và huỷ không đổi nguồn', async ({ page }) => {
  testPublicApi();
  const errors = trackConsoleErrors(page);
  await login(page, 'chunha');
  const debt = 170_000;
  const source = await createTestInvoice(page, { month: '2098-03', rent: debt });
  const issued = await createTestInvoice(page, { month: '2098-04', rent: RENT, debtFrom: source });
  const guard = await guardWrites(page, issued);

  await page.goto('/invoices/' + issued.id);
  const previous = await checkDetail(page, debt);
  await expect(previous).toContainText(source.number);
  const editor = await openEditor(page, issued, 'Điều chỉnh');
  await expect(editor.reload).toHaveCount(0);
  await expect(editor.debt).toHaveText(vnd(debt));
  await expect(editor.amount).toHaveText(vnd(RENT + debt));
  const price = editor.dialog.getByLabel('Giá phòng', { exact: true });
  await price.fill(String(RENT + 100_000));
  await price.blur();
  await expect(editor.amount).toHaveText(vnd(RENT + 100_000 + debt));
  await expect(editor.debt).toHaveText(vnd(debt));
  await editor.dialog.getByRole('button', { name: 'Hủy', exact: true }).click();
  await expect(editor.dialog).toBeHidden();
  const saved = await issued.read();
  expect(saved).toMatchObject({ status: 'APPROVED', previous_debt: debt, total_amount: RENT + debt, paid_amount: 0 });
  expect(sameSources(saved.previous_debt_sources, [{ type: 'invoice', id: source.id, amount: debt }])).toBe(true);
  guard.verify(0);
  expect(errors).toEqual([]);
});

// Hợp đồng DEMO có thể còn chứng từ mở từ trước. Đối chiếu độc lập từ số dư
// máy chủ trả về lúc bấm Tải lại, không lấy ô tổng trên giao diện làm chuẩn.
function outstanding(rows: (State & { id: string; billing_month: string })[]): Due[] {
  const carried = new Set<string>();
  for (const row of rows) {
    const links = row.previous_debt_sources ?? [];
    for (const link of links) if (link.type === 'invoice') carried.add(link.id);
    if (row.previous_debt > 0 && !links.length) {
      for (const old of rows) if (old.billing_month < row.billing_month) carried.add(old.id);
    }
  }
  return rows.map(row => ({
    id: row.id, type: 'invoice', month: row.billing_month, amount: row.total_amount - row.paid_amount,
  })).filter(row => !carried.has(row.id) && row.amount >= 10_000);
}

async function checkDraft(editor: Awaited<ReturnType<typeof openEditor>>, sources: Due[]) {
  await expect(editor.reload).toBeEnabled();
  await expect(editor.debt).toHaveText(vnd(sum(sources)));
  await expect(editor.amount).toHaveText(vnd(total(sum(sources))));
  await expect(editor.rows).toHaveCount(sources.length);
  for (const source of sources) {
    const match = editor.rows.filter({ hasText: period(source.month) });
    await expect(match.getByText(vnd(source.amount), { exact: true })).toBeVisible();
  }
}

test('nháp: tải lại nợ từ ba kỳ, lưu và mở lại đúng tổng cùng từng nguồn', async ({ page }) => {
  testPublicApi();
  const errors = trackConsoleErrors(page);
  await login(page, 'chunha');
  const seeded: Due[] = [];
  let contractId: string | undefined;
  for (const [month, rent] of [['2098-05', 4_570_000], ['2098-06', 900_000], ['2098-07', 300_000]] as const) {
    const current = await createTestInvoice(page, { month, rent, contractId });
    contractId = current.contractId;
    seeded.push({ id: current.id, type: 'invoice', month, amount: rent });
  }
  const draft = await createTestInvoice(page, { month: '2098-08', rent: RENT, draft: true, contractId });
  const guard = await guardWrites(page, draft);
  await page.goto('/invoices/' + draft.id);
  const editor = await openEditor(page, draft, 'Sửa');
  await checkDraft(editor, []);
  const [response] = await Promise.all([
    page.waitForResponse(res => {
      const u = new URL(res.url());
      return res.request().method() === 'GET' && u.origin === draft.origin && u.pathname === '/rest/v1/invoices' &&
        u.searchParams.get('contract_id') === 'eq.' + draft.contractId && u.searchParams.get('id') === 'neq.' + draft.id;
    }),
    editor.reload.click(),
  ]);
  expect(response.ok()).toBe(true);
  const sources = outstanding(await response.json());
  expect(sources.some(s => s.id === draft.id), 'Không cộng chính hoá đơn đang sửa').toBe(false);
  expect(seeded.every(f => sources.some(s => s.id === f.id && s.month === f.month && s.amount === f.amount)),
    'Đủ ba khoản thử đúng từng kỳ').toBe(true);
  await checkDraft(editor, sources);

  guard.allowDraft(sources);
  await editor.dialog.getByRole('button', { name: 'Lưu hoá đơn', exact: true }).click();
  await expect(editor.dialog).toBeHidden({ timeout: 30_000 });
  const saved = await draft.read();
  expect(saved).toMatchObject({ status: 'DRAFT', paid_amount: 0, previous_debt: sum(sources), total_amount: total(sum(sources)) });
  expect(sameSources(saved.previous_debt_sources, sources), 'Lưu đúng từng nguồn nợ và số tiền').toBe(true);

  await page.reload();
  const previous = await checkDetail(page, sum(sources));
  for (const source of seeded) await expect(previous).toContainText(period(source.month));
  const reopened = await openEditor(page, draft, 'Sửa');
  await checkDraft(reopened, sources);
  await reopened.dialog.getByRole('button', { name: 'Hủy', exact: true }).click();
  await expect(reopened.dialog).toBeHidden();
  guard.verify(1);
  expect(errors).toEqual([]);
});
