import { expect, test, type Page } from '@playwright/test';
import { createServer, optimizeDeps, transformWithEsbuild, type ViteDevServer } from 'vite';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Browser regression for the real dialog, hook, RPC serializer and readback panel.
// Like ct01-download.spec.ts, the route uses synthetic same-origin REST responses.
// No credentials, organization writes, real authorization or database persistence
// are exercised; unknown REST calls and every external request fail the test.
const ORG_ID = 'dddd0000-0000-4000-8000-000000000001';
const CONTRACT_ID = 'e2e00000-0000-4000-8000-000000000001';
const ROOM_ID = 'e2e00000-0000-4000-8000-000000000002';
const BUILDING_ID = 'e2e00000-0000-4000-8000-000000000003';
const CASE_ID = 'e2e00000-0000-4000-8000-000000000004';
const UPDATED_AT = '2026-09-29T03:00:00.000Z';
const STAFF_ID = 'e2e00000-0000-4000-8000-000000000005';
const STOCK = [
  { id: 'e2e00000-0000-4000-8000-000000000006', name: 'Tủ lạnh', quantity: 1, condition: 'GOOD', updated_at: UPDATED_AT },
  { id: 'e2e00000-0000-4000-8000-000000000007', name: 'Ghế gỗ', quantity: 4, condition: 'GOOD', updated_at: UPDATED_AT },
];
const KINDS = [
  { value: 'NATURAL_EXPIRY', label: 'Hết hạn hợp đồng', sample: 'Khách trả phòng do hết hạn hợp đồng.' },
  { value: 'EARLY_RETURN', label: 'Trả phòng trước hạn', sample: 'Khách trả phòng trước thời hạn hợp đồng.' },
  { value: 'FORFEIT', label: 'Bỏ cọc', sample: 'Khách trả phòng và bỏ cọc.' },
] as const;

let server: ViteDevServer;
let base: string;
test.describe.configure({ mode: 'serial' });
test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 1000 } });

test.beforeAll(async () => {
  // Cold Tailwind and Vite compilation belong to this worker setup only.
  // Keep the default 90 s limit for each browser interaction test.
  test.setTimeout(360_000);
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const cssPath = path.join(await mkdtemp(path.join(tmpdir(), 'return-note-browser-')), 'app.css');
  execFileSync(process.execPath, [path.join(root, 'node_modules/tailwindcss/lib/cli.js'),
    '-i', path.join(root, 'src/index.css'), '-o', cssPath, '-c', path.join(root, 'tailwind.config.ts')],
  { cwd: root, stdio: 'pipe' });
  const css = await readFile(cssPath);
  const contract = {
    id: CONTRACT_ID, organization_id: ORG_ID, room_id: ROOM_ID, updated_at: UPDATED_AT,
    contract_number: 'E2E-NOI-DUNG-THANH-LY', status: 'ACTIVE',
    start_date: '2026-01-01', end_date: '2026-09-29', expected_move_out_date: null,
    total_deposit: 4_000_000, deposit_paid: 4_000_000, rent_price: 2_000_000,
    contract_customers: [], contract_services: [],
    room: { id: ROOM_ID, name: 'Phòng thử UI', building_id: BUILDING_ID,
      building: { id: BUILDING_ID, name: 'Tòa thử UI' } },
  };
  const modules: Record<string, string> = {
    '/__return_note_fixture.tsx': `
      import React, {useState} from 'react'; import {createRoot} from 'react-dom/client';
      import {MemoryRouter} from 'react-router-dom'; import {Toaster} from 'sonner';
      import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
      import {TerminateDialog} from '@/components/contracts/TerminateDialog';
      import {ContractExitCasePanel} from '@/components/contracts/ContractExitCasePanel';
      const contract = ${JSON.stringify(contract)};
      const qc = new QueryClient({defaultOptions:{queries:{retry:false}}});
      function Fixture() {
        const [open, setOpen] = useState(location.hash !== '#saved');
        return <><ContractExitCasePanel contract={contract}/>
          <TerminateDialog open={open} onOpenChange={value => {setOpen(value); if(!value) location.hash='saved';}} contract={contract}/>
          <Toaster/></>;
      }
      createRoot(document.getElementById('root')).render(<QueryClientProvider client={qc}><MemoryRouter><Fixture/></MemoryRouter></QueryClientProvider>);
    `,
    '@/contexts/OrganizationContext': `export const useOrganization=()=>({selectedOrganizationId:'${ORG_ID}'});`,
    '@/hooks/useMyPermissions': 'export const useMyPermissions=()=>({data:{contracts:{view:true,terminate:true,edit:false}}});',
    '@/hooks/useContracts': `
      const data=[];
      export const useUnpaidInvoices=()=>({data});
      const contract=${JSON.stringify(contract)};
      export const useContract=(id)=>{
        if (id !== contract.id) throw new Error('Unexpected contract in return-note fixture');
        return {data:contract,refetch:async()=>({data:contract,isError:false})};
      };
    `,
    '@/hooks/useInvoices': 'export const useExcessAmount=()=>({data:0});',
    '@/hooks/useAccounts': 'const data=[]; export const useAccounts=()=>({data});',
    '@/hooks/useMeters': 'const data=[]; export const useMeters=()=>({data,isPending:false,isError:false});',
    '@/hooks/useBuildingServices': 'const data=[]; export const useBuildingServices=()=>({data});',
    '@/components/contracts/ContractTransferLinkPanel': 'export function ContractTransferLinkPanel(){return null;}',
    '@/components/contracts/ContractMeterBoundaryPanel': 'export function ContractMeterBoundaryPanel(){return null;}',
    '@/integrations/supabase/client': `import {createClient} from '@supabase/supabase-js'; export const supabase=createClient(location.origin,'synthetic-fixture-key',{auth:{persistSession:false,autoRefreshToken:false}});`,
  };
  server = await createServer({
    configFile: false, root, cacheDir: path.join(root, 'node_modules/.vite-return-note-browser'),
    optimizeDeps: { noDiscovery: true, entries: [], include: [
      'react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client',
      'react-router-dom', 'react-hook-form', '@hookform/resolvers/zod', 'zod', 'lucide-react',
      'sonner', '@supabase/supabase-js', '@tanstack/react-query', '@radix-ui/react-dialog',
      '@radix-ui/react-alert-dialog', '@radix-ui/react-label', '@radix-ui/react-radio-group',
      '@radix-ui/react-select', '@radix-ui/react-slot', '@radix-ui/react-popover',
      'class-variance-authority', 'clsx', 'tailwind-merge', 'date-fns', 'react-day-picker',
    ] },
    resolve: { alias: [
      ...Object.keys(modules).filter(id => id.startsWith('@')).map(id => ({ find: id, replacement: `virtual:return-note:${id}` })),
      { find: '@', replacement: path.join(root, 'src') },
    ] },
    plugins: [{
      name: 'contract-return-note-browser-fixture', enforce: 'pre',
      resolveId(id) {
        if (id === './ContractTransferLinkPanel' || id === './ContractMeterBoundaryPanel') {
          return `\0return-note:@/components/contracts/${id.slice(2)}`;
        }
        if (id in modules) return `\0return-note:${id}`;
        if (id.startsWith('virtual:return-note:')) return `\0return-note:${id.slice('virtual:return-note:'.length)}`;
      },
      async load(id) {
        if (id.startsWith('\0return-note:')) return (await transformWithEsbuild(
          modules[id.slice('\0return-note:'.length)], 'fixture.tsx', { loader: 'tsx', jsx: 'automatic' },
        )).code;
      },
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (req.url === '/__return_note.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); return; }
          if (!req.url?.startsWith('/__return_note.html')) return next();
          res.setHeader('Content-Type', 'text/html');
          res.end(await vite.transformIndexHtml('/__return_note.html', '<html><head><meta charset="UTF-8"><link rel="stylesheet" href="/__return_note.css"></head><body><div id="root"></div><script type="module" src="/__return_note_fixture.tsx"></script></body></html>'));
        });
      },
    }], server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
  });
  // Finish the cold dependency build before the first page requests versioned modules.
  await optimizeDeps(server.config);
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  base = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => { await server?.close(); });

interface Audit {
  errors: string[];
  blocked: string[];
  writes: Record<string, unknown>[];
  drafts: Record<string, unknown>[];
  handovers: Record<string, unknown>[];
  order: string[];
  /** Đồ trong kho của phòng; mặc định phòng chưa khai tài sản. */
  stock: typeof STOCK;
  reads: number;
}
const audits = new Map<Page, Audit>();

test.beforeEach(async ({ page }) => {
  const audit: Audit = { errors: [], blocked: [], writes: [], drafts: [], handovers: [], order: [], stock: [], reads: 0 };
  audits.set(page, audit);
  let saved: Record<string, unknown> | null = null;
  // Nháp bước quyết toán (20261030104546): lưu/đọc/bỏ trên bộ nhớ của route, version tăng như sequence máy chủ.
  let draft: Record<string, unknown> | null = null;
  page.on('pageerror', error => audit.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') audit.errors.push(message.text()); });
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([^/]+)$/)?.[1];
    if (url.origin === base && rpc) {
      expect(request.method()).toBe('POST');
      const body = request.postDataJSON() as Record<string, unknown>;
      if (rpc === 'room_transfer_electric_charges_v1') {
        expect(body).toStrictEqual({ p_building_id: BUILDING_ID, p_contract_id: CONTRACT_ID });
        return route.fulfill({ json: [] });
      }
      expect(body.p_organization_id).toBe(ORG_ID);
      if (rpc === 'confirm_contract_return_v2') {
        if (body.p_initial_kind === 'EARLY_RETURN') expect(body.p_early_terms).toEqual({ early_reason: 'LANDLORD_AGREEMENT' });
        audit.writes.push(body);
        audit.order.push(rpc);
        saved = {
          id: CASE_ID, organization_id: ORG_ID, building_id: BUILDING_ID,
          contract_id: CONTRACT_ID, room_at_handover_id: ROOM_ID,
          actual_move_out_on: body.p_actual_move_out_on,
          initial_kind: body.p_initial_kind, current_kind: body.p_initial_kind,
          return_note: body.p_return_note, settlement_mode: body.p_settlement_mode,
          state: body.p_settlement_mode === 'DEFERRED' ? 'PENDING' : 'FINALIZED',
          version: 1, created_at: UPDATED_AT, updated_at: UPDATED_AT,
          settlement_result: null, kind_history: [],
        };
        return route.fulfill({ json: saved });
      }
      if (rpc === 'list_contract_exit_cases_v1') {
        expect(body.p_contract_id).toBe(CONTRACT_ID);
        audit.reads++;
        return route.fulfill({ json: { items: saved ? [saved] : [], total: saved ? 1 : 0, limit: 1, offset: 0 } });
      }
      if (rpc === 'read_contract_exit_early_terms_v1') {
        if (saved?.current_kind !== 'EARLY_RETURN') return route.fulfill({ json: [] });
        return route.fulfill({ json: [{ exit_case_id: CASE_ID, contract_id: CONTRACT_ID, organization_id: ORG_ID,
          building_id: BUILDING_ID, room_id: ROOM_ID, early_reason: 'LANDLORD_AGREEMENT', sale_name: null,
          deposit_base: 4000000, broker_fee: 0, fee_applied_at: null, hold_until: null, reopened_at: null,
          reopened_by: null, reopened_by_name: null, expiry_notified_at: null, new_contract_id: null, new_contract_number: null,
          linked_at: null, new_contract_deposit_paid: null, new_contract_total_deposit: null, new_contract_start_date: null,
          new_contract_billing_start: null, support_amount: 0, commission_voucher_id: null, commission_code: null,
          commission_approval_status: null, version: 1, created_by: STAFF_ID, created_by_name: null, created_at: UPDATED_AT,
          updated_at: UPDATED_AT, old_contract_number: null, old_customer_name: null, building_name: null, room_name: null,
          actual_move_out_on: saved.actual_move_out_on, exit_state: saved.state, exit_version: 1, current_kind: saved.current_kind,
          old_contract_deposit_paid: 4000000, pending_link: false, hold_open: false, history: [] }] });
      }
      if (rpc === 'record_asset_handover_v1') {
        audit.handovers.push(body);
        audit.order.push(rpc);
        return route.fulfill({ json: { id: 'e2e00000-0000-4000-8000-000000000008', contract_id: CONTRACT_ID, room_id: ROOM_ID,
          type: body.p_type, handover_date: body.p_handover_date, created_at: UPDATED_AT, room_name: 'Phòng thử UI', building_name: 'Tòa thử UI',
          customer_name: null, actor_name: 'Nhân viên thử UI', notes: null, items: { version: 1, items: body.p_items }, photos: [],
          voided_at: null, void_reason: null, exit_case_id: CASE_ID } });
      }
      if (rpc === 'read_contract_transfer_links_v1') return route.fulfill({ json: [] });
      if (rpc === 'list_contract_exit_settlement_drafts_v1') {
        expect(body.p_case_ids).toEqual([CASE_ID]);
        return route.fulfill({ json: draft ? [{ case_id: CASE_ID, version: draft.version, updated_at: draft.updated_at,
          updated_by: STAFF_ID, updated_by_name: draft.updated_by_name }] : [] });
      }
      if (rpc === 'get_contract_exit_settlement_draft_v1') {
        expect(body.p_case_id).toBe(CASE_ID);
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(draft) });
      }
      if (rpc === 'save_contract_exit_settlement_draft_v1') {
        expect(body.p_case_id).toBe(CASE_ID);
        expect(body.p_expected_version).toBe(draft ? draft.version : null);
        audit.drafts.push(body);
        draft = { case_id: CASE_ID, case_version: 1, version: Number(draft?.version ?? 40) + 1, payload: body.p_payload,
          created_at: UPDATED_AT, created_by: STAFF_ID, updated_at: UPDATED_AT, updated_by: STAFF_ID, updated_by_name: 'Nhân viên thử UI' };
        return route.fulfill({ json: draft });
      }
    }
    // Nguồn chỉ số lúc trả phòng đi qua edge function chụp đồng hồ (từ 23/10/2026): phòng thử không có đồng hồ.
    if (url.origin === base && url.pathname === '/functions/v1/meter-capture-worker' && request.method() === 'POST') {
      expect(request.postDataJSON()).toMatchObject({ action: 'rpc', organizationId: ORG_ID, rpcAction: 'resolveBilling',
        payload: { contractId: CONTRACT_ID, purpose: 'MOVE_OUT' } });
      return route.fulfill({ json: { meters: [] } });
    }
    // Hợp đồng thử chưa từng gia hạn. Bước quyết toán đọc giá qua hook thật.
    if (url.origin === base && url.pathname === '/rest/v1/contract_extensions' && request.method() === 'GET') {
      expect(url.searchParams.getAll('contract_id')).toEqual([`eq.${CONTRACT_ID}`]);
      expect(url.searchParams.getAll('status')).toEqual(['eq.COMPLETED']);
      return route.fulfill({ json: [] });
    }
    if (url.origin === base && url.pathname === '/rest/v1/meters' && request.method() === 'GET') {
      return route.fulfill({ json: [] });
    }
    if (url.origin === base && url.pathname === '/rest/v1/assets' && request.method() === 'GET') return route.fulfill({ json: audit.stock });
    if (url.origin === base && url.pathname === '/rest/v1/asset_handovers' && request.method() === 'GET') return route.fulfill({ json: [] });
    if (url.origin === base && !url.pathname.startsWith('/rest/') && ['GET', 'HEAD'].includes(request.method())) {
      return route.continue();
    }
    audit.blocked.push(`${request.method()} ${url.origin}${url.pathname}`);
    return route.abort('blockedbyclient');
  });
});

test.afterEach(async ({ page }, testInfo) => {
  const audit = audits.get(page)!;
  await testInfo.attach('return-note-browser-audit.json', { body: JSON.stringify(audit, null, 2), contentType: 'application/json' });
  expect(audit.blocked, 'Only declared synthetic REST calls may run').toEqual([]);
  expect(audit.errors, 'Browser console and uncaught errors').toEqual([]);
  audits.delete(page);
});

async function openReturn(page: Page) {
  await page.goto(`${base}/__return_note.html`);
  const dialog = page.getByRole('dialog', { name: 'Thanh lý hợp đồng', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('nội dung bắt buộc: chọn loại không tự điền, khoảng trắng khóa cả hai nhánh', async ({ page }) => {
  const dialog = await openReturn(page);
  const note = dialog.getByRole('textbox', { name: /Nội dung thanh lý/ });
  const defer = dialog.getByRole('button', { name: 'Trả phòng, quyết toán sau', exact: true });
  const immediate = dialog.getByRole('button', { name: 'Tiếp tục quyết toán ngay', exact: true });
  await expect(note).toHaveAttribute('required', '');
  await expect(note).toHaveValue('');
  await expect(defer).toBeDisabled();
  await expect(immediate).toBeDisabled();
  for (const kind of KINDS) {
    await dialog.getByRole('radio', { name: kind.label, exact: true }).check();
    await expect(note).toHaveValue('');
    await expect(defer).toBeDisabled();
    await expect(immediate).toBeDisabled();
  }
  await note.fill('   \n\t ');
  await expect(defer).toBeDisabled();
  await expect(immediate).toBeDisabled();
  await note.fill('Khách đã bàn giao phòng; hẹn đối chiếu điện nước ngày mai.');
  await expect(defer).toBeEnabled();
  await expect(immediate).toBeEnabled();
  expect(audits.get(page)!.writes).toEqual([]);
});

test('mỗi loại có mẫu để dùng; đổi loại giữ nguyên nội dung đã nhập', async ({ page }) => {
  const dialog = await openReturn(page);
  const note = dialog.getByRole('textbox', { name: /Nội dung thanh lý/ });
  const templates = dialog.getByRole('button', { name: 'Dùng nội dung mẫu', exact: true });
  await expect(templates).toHaveCount(0);
  const samples: string[] = [];
  for (let index = 0; index < KINDS.length; index++) {
    await dialog.getByRole('radio', { name: KINDS[index].label, exact: true }).check();
    await expect(templates).toHaveCount(1);
    await expect(dialog.getByText(KINDS[index].sample, { exact: true })).toBeVisible();
    await templates.click();
    const sample = await note.inputValue();
    expect(sample).toBe(KINDS[index].sample);
    await expect(dialog.getByText(sample, { exact: true }).first()).toBeVisible();
    samples.push(sample);
  }
  expect(new Set(samples).size).toBe(3);
  const custom = 'Khách trả trước hạn do chuyển công tác; giữ nội dung nhân viên nhập.';
  await note.fill(custom);
  for (const kind of KINDS) {
    await dialog.getByRole('radio', { name: kind.label, exact: true }).check();
    await expect(note).toHaveValue(custom);
  }
  expect(audits.get(page)!.writes).toEqual([]);
});

test('quyết toán sau gửi p_return_note và đọc lại nội dung trong hồ sơ', async ({ page }) => {
  const dialog = await openReturn(page);
  const note = 'Khách bàn giao chìa khóa.\nHẹn bổ sung chỉ số nước ngày mai.';
  await dialog.getByRole('radio', { name: 'Trả phòng trước hạn', exact: true }).check();
  await dialog.getByRole('radio', { name: 'Chủ nhà hỗ trợ thanh lý sớm' }).check();
  await dialog.getByRole('textbox', { name: /Nội dung thanh lý/ }).fill(`  ${note}  `);
  await dialog.getByRole('button', { name: 'Trả phòng, quyết toán sau', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(audits.get(page)!.writes).toHaveLength(1);
  expect(audits.get(page)!.writes[0]).toMatchObject({
    p_contract_id: CONTRACT_ID, p_expected_contract_updated_at: UPDATED_AT,
    p_initial_kind: 'EARLY_RETURN', p_settlement_mode: 'DEFERRED', p_return_note: note, p_settlement: null,
  });
  const panel = page.getByRole('region', { name: 'Hồ sơ trả phòng', exact: true });
  await expect(panel.getByText(note, { exact: true })).toBeVisible();
  const reads = audits.get(page)!.reads;
  await page.reload();
  await expect(panel.getByText(note, { exact: true })).toBeVisible();
  expect(audits.get(page)!.reads).toBeGreaterThan(reads);
  await panel.getByRole('button', { name: 'Quyết toán hồ sơ này', exact: true }).click();
  const reopen = page.getByRole('dialog', { name: 'Quyết toán hồ sơ đã trả phòng', exact: true });
  await expect(reopen.getByText(note, { exact: true })).toBeVisible();
  await expect(reopen.getByRole('textbox', { name: /Nội dung thanh lý/ })).toHaveCount(0);
  await expect(reopen.getByRole('button', { name: 'Tiếp tục quyết toán', exact: true })).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath('return-note-readback.png'), animations: 'disabled' });
});

test('mobile 390px: nhập và dùng mẫu không tràn ngang, cuộn tới hai hành động', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openReturn(page);
  const note = dialog.getByRole('textbox', { name: /Nội dung thanh lý/ });
  await dialog.getByRole('radio', { name: 'Trả phòng trước hạn', exact: true }).check();
  await dialog.getByRole('radio', { name: 'Chủ nhà hỗ trợ thanh lý sớm' }).check();
  await dialog.getByRole('button', { name: 'Dùng nội dung mẫu', exact: true }).click();
  await expect(note).toHaveValue(KINDS[1].sample);
  await note.fill('Khách giao đủ chìa khóa.\nHẹn đối chiếu điện nước sau khi nhận hóa đơn.');
  for (const name of ['Trả phòng, quyết toán sau', 'Tiếp tục quyết toán ngay']) {
    const button = dialog.getByRole('button', { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport();
    await expect(button).toBeEnabled();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  expect(await dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await dialog.screenshot({ path: test.info().outputPath('return-note-mobile.png'), animations: 'disabled' });
});

test('lưu nháp ở bước quyết toán: hồ sơ vẫn chờ, "Mở bản nháp" điền lại đúng số, không quyết toán', async ({ page }) => {
  const dialog = await openReturn(page);
  await dialog.getByRole('radio', { name: 'Trả phòng trước hạn', exact: true }).check();
  await dialog.getByRole('radio', { name: 'Chủ nhà hỗ trợ thanh lý sớm' }).check();
  await dialog.getByRole('textbox', { name: /Nội dung thanh lý/ }).fill('Khách trả sớm, hẹn đối chiếu sau.');
  await dialog.getByRole('button', { name: 'Trả phòng, quyết toán sau', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const panel = page.getByRole('region', { name: 'Hồ sơ trả phòng', exact: true });
  await expect(panel.getByRole('button', { name: 'Mở bản nháp', exact: true })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Quyết toán hồ sơ này', exact: true }).click();
  await page.getByRole('dialog', { name: 'Quyết toán hồ sơ đã trả phòng', exact: true })
    .getByRole('button', { name: 'Tiếp tục quyết toán', exact: true }).click();
  const settlement = page.getByRole('dialog', { name: 'Quyết toán — Khách rời phòng', exact: true });
  const notes = settlement.getByPlaceholder('Ghi chú thanh lý...');
  await notes.fill('Nháp: chờ khách xác nhận số điện');
  // Xoá ngày "không ở" = không hoàn tiền ngày không ở; mở lại nháp phải giữ đúng như vậy, không tự gợi ý lại.
  const refund = settlement.locator('div.rounded-xl', { hasText: 'Thêm khoản hoàn khác' }).first();
  await refund.getByPlaceholder('dd/mm/yyyy').first().fill('');
  await settlement.getByRole('button', { name: 'Lưu nháp', exact: true }).click();
  await expect(settlement).not.toBeVisible();
  const audit = audits.get(page)!;
  expect(audit.writes, 'Lưu nháp không quyết toán').toHaveLength(1);
  expect(audit.drafts).toHaveLength(1);
  expect(audit.drafts[0]).toMatchObject({ p_case_id: CASE_ID, p_expected_version: null, p_payload: {
    schema: 1, kind: 'EARLY_RETURN', changeReason: '',
    moveOut: { depositRefund: 4_000_000, excessRent: 0, notes: 'Nháp: chờ khách xác nhận số điện', shortfallMode: 'PAID' } } });
  await panel.getByRole('button', { name: 'Mở bản nháp', exact: true }).click();
  const resumed = page.getByRole('dialog', { name: 'Quyết toán — Khách rời phòng', exact: true });
  await expect(resumed.getByText(/Đang mở bản nháp lưu lúc .* bởi Nhân viên thử UI/)).toBeVisible();
  await expect(resumed.getByPlaceholder('Ghi chú thanh lý...')).toHaveValue('Nháp: chờ khách xác nhận số điện');
  const savedRefund = (audit.drafts[0].p_payload as { refund: { fromDate: string; toDate: string } }).refund;
  await resumed.getByRole('button', { name: 'Lưu nháp', exact: true }).click();
  await expect(resumed).not.toBeVisible();
  expect(audit.drafts).toHaveLength(2);
  expect(audit.drafts[1]).toMatchObject({ p_expected_version: 41, p_payload: { refund: savedRefund } });
  expect(audit.writes).toHaveLength(1);
  await page.screenshot({ path: test.info().outputPath('return-note-draft.png'), animations: 'disabled' });
});

test('kiểm đồ khách trả: món mất thành dòng gợi ý chưa tính tiền, thanh lý xong mới ghi biên bản', async ({ page }) => {
  audits.get(page)!.stock = STOCK;
  const dialog = await openReturn(page);
  await dialog.getByRole('radio', { name: 'Hết hạn hợp đồng', exact: true }).check();
  await dialog.getByRole('textbox', { name: /Nội dung thanh lý/ }).fill('Khách trả phòng, thiếu một ghế.');
  await dialog.getByRole('radiogroup', { name: /Ghế gỗ/ }).getByRole('radio', { name: 'Mất', exact: true }).click();
  await dialog.getByLabel('SL mất', { exact: true }).fill('1');
  await dialog.getByRole('button', { name: 'Tiếp tục quyết toán ngay', exact: true }).click();
  const settlement = page.getByRole('dialog', { name: /Quyết toán — Khách/ });
  await expect(settlement.locator('input[value="Đền mất: Ghế gỗ (1 cái)"]')).toBeVisible();
  await settlement.getByRole('button', { name: /Lập hoá đơn & [Tt]hanh lý/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Xác nhận thanh lý', exact: true }).click();
  await expect(settlement).not.toBeVisible();
  const audit = audits.get(page)!;
  // Trả phòng xong hộp đổi tiêu đề sang bước lưu biên bản rồi mới gửi lệnh lưu, nên phải chờ lệnh đó.
  await expect.poll(() => audit.order).toEqual(['confirm_contract_return_v2', 'record_asset_handover_v1']);
  expect(JSON.stringify(audit.writes[0].p_settlement)).not.toContain('Ghế gỗ');
  expect(audit.handovers[0]).toMatchObject({ p_contract_id: CONTRACT_ID, p_room_id: ROOM_ID, p_type: 'CHECK_OUT', p_items: [
    { name: 'Tủ lạnh', quantity: 1, result: 'OK' }, { name: 'Ghế gỗ', quantity: 4, result: 'MISSING', affected_quantity: 1 }] });
});

for (const kind of KINDS) {
  test(`quyết toán ngay ${kind.label}: qua lại bước vẫn giữ nội dung và gửi đủ tham số RPC`, async ({ page }) => {
    const dialog = await openReturn(page);
    const note = `Nội dung riêng cho ${kind.label}: đã kiểm tra bàn giao.`;
    await dialog.getByRole('radio', { name: kind.label, exact: true }).check();
    if (kind.value === 'EARLY_RETURN') await dialog.getByRole('radio', { name: 'Chủ nhà hỗ trợ thanh lý sớm' }).check();
    await dialog.getByRole('textbox', { name: /Nội dung thanh lý/ }).fill(note);
    await dialog.getByRole('button', { name: 'Tiếp tục quyết toán ngay', exact: true }).click();
    const settlement = page.getByRole('dialog', { name: /Quyết toán — Khách/ });
    await settlement.getByRole('button', { name: 'Quay lại', exact: true }).click();
    await expect(dialog.getByRole('textbox', { name: /Nội dung thanh lý/ })).toHaveValue(note);
    await dialog.getByRole('button', { name: 'Tiếp tục quyết toán ngay', exact: true }).click();
    await settlement.getByRole('button', { name: /Lập hoá đơn & [Tt]hanh lý/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Xác nhận thanh lý', exact: true }).click();
    await expect(settlement).not.toBeVisible();
    expect(audits.get(page)!.writes).toHaveLength(1);
    expect(audits.get(page)!.writes[0]).toMatchObject({
      p_contract_id: CONTRACT_ID, p_initial_kind: kind.value,
      p_settlement_mode: 'IMMEDIATE', p_return_note: note,
    });
    expect(audits.get(page)!.writes[0].p_settlement).toEqual(expect.any(Object));
    await expect(page.getByRole('region', { name: 'Hồ sơ trả phòng', exact: true }).getByText(note, { exact: true })).toBeVisible();
  });
}
