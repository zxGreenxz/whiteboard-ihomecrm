/** Synthetic browser coverage of the real page, guard, hooks and validated API service.
 * Auth/transport and surrounding layout are isolated; no live data or network writes. */
import { expect, test, type Page } from '@playwright/test';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, transformWithEsbuild, type ViteDevServer } from 'vite';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import loadTailwindConfig from 'tailwindcss/loadConfig.js';
import { fixtureActor, fixtureEvent, fixtureSource, fixtureStatus } from '../../src/lib/bank-events/__tests__/fixtures';
const root = fileURLToPath(new URL('../..', import.meta.url));
const cacheDir = path.join(root, '.e2e-fleet/test-results', `bank-events-vite-${process.pid}`);
let server: ViteDevServer, base: string;
const orgId = '77777777-7777-4777-8777-777777777777';
const entry = `import React from 'react';
import {createRoot} from 'react-dom/client';
import {MemoryRouter,Route,Routes} from 'react-router-dom';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {RequireSuperAdmin} from '@/components/auth/RequireSuperAdmin';
import {ReconcileContext} from '@/lib/bank-reconcile/context';
import Page from '@/pages/bank-events/BankEventsPage';
import '@/index.css';
const scope = location.search === '?manual' ? {org:'${orgId}',actor:'${fixtureActor}',permissions:1,afterSave:()=>{}} : null;
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
    <MemoryRouter initialEntries={['/bien-dong-so-du']}>
      <Routes>
        <Route path='/bien-dong-so-du' element={<RequireSuperAdmin><ReconcileContext.Provider value={scope}><Page/></ReconcileContext.Provider></RequireSuperAdmin>}/>
        <Route path='/' element={<p>Không có quyền truy cập trang tổng</p>}/>
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>);`;
test.describe.configure({ mode: 'default' });
test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(async () => {
  const virtual = new Map([
    ['virtual:bank-auth', `export const useAuth=()=>({data:{id:'${fixtureActor}'},isLoading:false,error:null});`],
    ['virtual:bank-org', `export const useOrganization=()=>({organization:location.search === '?manual' ? {id:'${orgId}',name:'Công ty thử nghiệm'} : null});`],
    ['virtual:bank-layout', 'export default function Layout({children}){return children}'],
    ['virtual:bank-client', `
      async function post(url,body,signal) {
        const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
        return {data:await response.json(),error:null};
      }
      export const supabase={
        auth:{getSession:async()=>({data:{session:{access_token:'fixture-jwt',user:{id:'${fixtureActor}'}}},error:null})},
        rpc:(name,args)=>name.startsWith('bank_rec_')
          ? {abortSignal:signal=>post('/__bank-rpc',{name,args},signal)}
          : Promise.resolve({data:!location.search.includes('denied'),error:null}),
        functions:{invoke:(name,options)=>post('/__bank-api',options.body)}
      };`],
  ]);
  server = await createServer({ configFile: false, root, cacheDir, esbuild: { jsx: 'automatic' },
    css: { postcss: { plugins: [tailwindcss({ ...loadTailwindConfig(path.join(root, 'tailwind.config.ts')), content: [path.join(root, 'src/**/*.{ts,tsx}').replaceAll('\\', '/')] }), autoprefixer()] } },
    optimizeDeps: { entries: [], holdUntilCrawlEnd: true, include: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom/client', 'react-router-dom', '@tanstack/react-query', 'lucide-react', 'zod', '@radix-ui/react-dialog', '@radix-ui/react-tabs', '@radix-ui/react-switch', '@radix-ui/react-slot', '@radix-ui/react-label'] },
    resolve: { alias: [{ find: '@/contexts/OrganizationContext', replacement: 'virtual:bank-org' }, { find: '@/hooks/useAuth', replacement: 'virtual:bank-auth' }, { find: '@/components/layout/MainLayout', replacement: 'virtual:bank-layout' }, { find: '@/integrations/supabase/client', replacement: 'virtual:bank-client' }, { find: '@', replacement: path.join(root, 'src') }] },
    plugins: [{ name: 'bank-events-fixture', resolveId(id) { if (id === '/__bank.tsx' || virtual.has(id)) return '\0' + id; }, async load(id) { if (id === '\0/__bank.tsx') return (await transformWithEsbuild(entry, 'fixture.tsx', { loader: 'tsx', jsx: 'automatic' })).code; return virtual.get(id.slice(1)); }, configureServer(vite) { vite.middlewares.use(async (req, res, next) => { if (!req.url?.startsWith('/__bank.html')) return next(); res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(await vite.transformIndexHtml('/__bank.html', '<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head><body><div id="root"></div><script type="module" src="/__bank.tsx"></script></body></html>')); }); } }],
    server: { host: '127.0.0.1', watch: null, hmr: false },
  });
  await server.listen();
  await server.warmupRequest('/__bank.tsx');
  await server.waitForRequestsIdle();
  const address = server.httpServer?.address(); if (!address || typeof address === 'string') throw Error('No fixture port'); base = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => {
  try { await server?.close(); }
  finally { await rm(cacheDir, { recursive: true, force: true, maxRetries: 3 }); }
});

// Tóm tắt giả lập (không phải tin thật) để kiểm tổng hôm nay, lọc chiều tiền và bảng nhóm theo ngày.
const summary = { balance: null, account: null, description: null, bank: null, transactedAt: null };
const parsedEvents = [
  { ...fixtureEvent, id: '55555555-5555-4555-8555-555555555551', externalId: 'fixture-event-000000003', receivedAt: '2026-10-09T01:59:30Z', summaryStatus: 'parsed', summary: { ...summary, direction: 'in', amount: 5_500_000, balance: 12_000_000, bank: 'Vietcombank', account: '••4821', description: 'KHACH THU NGHIEM CK TIEN PHONG' } },
  { ...fixtureEvent, id: '55555555-5555-4555-8555-555555555552', externalId: 'fixture-event-000000002', receivedAt: '2026-10-09T01:58:30Z', summaryStatus: 'parsed', summary: { ...summary, direction: 'out', amount: 1_250_000, bank: 'MB', account: '••7730', description: 'THANH TOAN THU NGHIEM' } },
];
const arrival = { ...fixtureEvent, id: '55555555-5555-4555-8555-555555555553', externalId: 'fixture-event-000000004', receivedAt: '2026-10-09T02:00:30Z', summaryStatus: 'parsed', summary: { ...summary, direction: 'in', amount: 3_000_000, bank: 'Vietcombank', description: 'TIN MOI THU NGHIEM' } };

const older = { ...parsedEvents[0], id: '55555555-5555-4555-8555-555555555554', externalId: 'fixture-event-000000000', receivedAt: '2026-10-08T01:59:30Z', summary: { ...parsedEvents[0].summary, description: 'TIN CU THU NGHIEM' } };
const gatewayTest = { ...fixtureEvent, id: '55555555-5555-4555-8555-555555555555', externalId: 'fixture-event-000000005', receivedAt: '2026-10-09T02:01:30Z', eventType: 'gateway.test' };
const junk = (batch: number, length = 25) => Array.from({ length }, (_, i) => ({
  ...fixtureEvent, id: '66666666-6666-4666-8666-' + String(batch * 100 + i).padStart(12, '0'), externalId: 'junk-event-' + batch + '-' + i,
  receivedAt: '2026-10-09T02:00:00Z', summaryStatus: 'unparsed',
}));

async function setup(page: Page, emptySources = false) {
  const calls: Record<string, unknown>[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  let sources = emptySources ? [] : [{ ...fixtureSource }];
  const feed = { arrived: false, testArrived: false, hiddenOnlyPages: 0, partialToday: false };
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    if (url.origin !== base) { errors.push(`Unexpected external request ${url.origin}`); return route.abort(); }
    if (url.pathname !== '/__bank-api') return route.continue();
    const body = route.request().postDataJSON() as Record<string, unknown>; calls.push(body);
    let data: unknown;
    switch (body.action) {
      case 'status': data = fixtureStatus; break;
      case 'list_sources': data = { sources }; break;
      case 'list_events': {
        const list = [...(feed.testArrived ? [gatewayTest] : []), ...(feed.arrived ? [arrival] : []), ...parsedEvents, fixtureEvent];
        const batch = body.cursor ? Number(String(body.cursor).replace('skip-', '')) : 0;
        if (body.from && body.limit === 100) data = feed.partialToday
          ? { events: [...junk(0, 98), ...parsedEvents], nextCursor: 'more-today' }
          : { events: list, nextCursor: null };
        else if (body.query === 'khong-co') data = { events: [], nextCursor: null };
        else if (body.eventType === 'gateway.test') data = { events: [gatewayTest], nextCursor: null };
        else if (body.cursor === 'fixture-next-page') data = { events: [older], nextCursor: null };
        else if (batch < feed.hiddenOnlyPages) data = { events: junk(batch), nextCursor: 'skip-' + (batch + 1) };
        else data = { events: list, nextCursor: 'fixture-next-page' };
        break;
      }
      case 'get_event': data = { event: fixtureEvent, payload: { event: 'sms.received', sender: 'BANK-FIXTURE', body: 'NOI_DUNG_THU_NGHIEM_KHONG_PHAI_TIN_THAT' } }; break;
      case 'create_source': { const source = { ...fixtureSource, id: '44444444-4444-4444-8444-444444444444', name: String(body.name), deviceId: null }; sources.push(source); data = { source, token: 'fixture-token-' + 'x'.repeat(40) }; break; }
      case 'rotate_source': data = { source: sources.find(source => source.id === body.sourceId), token: 'fixture-rotated-' + 'y'.repeat(40) }; break;
      case 'set_source_enabled': sources = sources.map(source => source.id === body.sourceId ? { ...source, enabled: Boolean(body.enabled) } : source); data = { source: sources.find(source => source.id === body.sourceId) }; break;
      case 'revoke_source': sources = sources.map(source => source.id === body.sourceId ? { ...source, enabled: false, revokedAt: fixtureStatus.serverTime, credentialFingerprint: null, credentialCreatedAt: null } : source); data = { source: sources.find(source => source.id === body.sourceId) }; break;
      default: throw Error('Unplanned fixture action');
    }
    await route.fulfill({ json: { ok: true, data } });
  });
  return { calls, errors, feed };
}
const viewports = [{ width: 1440, height: 1000 }, { width: 390, height: 844 }];
for (const viewport of viewports) test(`inbox, raw detail and filters at ${viewport.width}px`, async ({ page }, info) => {
  const phone = viewport.width < 768;
  await page.setViewportSize(viewport); const evidence = await setup(page); await page.goto(base + '/__bank.html', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Biến động số dư', exact: true })).toBeVisible();
  const today = page.getByRole('region', { name: 'Tổng quan hôm nay' });
  await expect(today).toContainText('+5.500.000'); await expect(today).toContainText('−1.250.000');
  await expect(page.getByText('KHACH THU NGHIEM CK TIEN PHONG')).toBeVisible();
  await expect(page.getByText('Không phải tin biến động số dư').or(page.getByText('Chưa có tóm tắt'))).toHaveCount(0);
  await page.screenshot({ path: info.outputPath(`bank-events-inbox-${viewport.width}.png`), fullPage: true });
  expect(evidence.calls.some(call => call.action === 'get_event')).toBe(false);
  await page.getByRole('button', { name: 'Xem tin Điện thoại thử nghiệm fixture-e…000003' }).click();
  const detail = page.getByRole('dialog');
  await expect(detail).toContainText('+5.500.000 ₫');
  if (phone) {
    // Điện thoại: tóm tắt hiện ngay, nội dung nguyên văn chỉ tải (và ghi dấu vết đọc) khi bấm xem.
    expect(evidence.calls.some(call => call.action === 'get_event')).toBe(false);
    await detail.getByRole('button', { name: 'Xem nội dung nguyên văn' }).click();
  }
  await expect(detail).toContainText('NOI_DUNG_THU_NGHIEM_KHONG_PHAI_TIN_THAT');
  await page.screenshot({ path: info.outputPath(`bank-events-detail-${viewport.width}.png`), animations: 'disabled' });
  await detail.getByRole('button', { name: 'Close', exact: true }).click(); await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Tiền ra', exact: false }).first().click();
  await expect(page.getByText('THANH TOAN THU NGHIEM')).toBeVisible(); await expect(page.getByText('KHACH THU NGHIEM CK TIEN PHONG')).toHaveCount(0);
  await page.getByRole('button', { name: 'Tin đã ẩn', exact: true }).click();
  await expect(page.getByText('Chưa có tóm tắt')).toBeVisible();
  await expect(page.getByText('THANH TOAN THU NGHIEM')).toHaveCount(0);
  await page.getByRole('button', { name: /^Giao dịch/ }).click();
  await expect(page.getByText('KHACH THU NGHIEM CK TIEN PHONG')).toBeVisible();
  await page.getByRole('button', { name: phone ? 'Trang sau' : 'Sau', exact: true }).click();
  await expect(page.getByText('TIN CU THU NGHIEM')).toBeVisible();
  if (phone) await page.getByRole('button', { name: /^Bộ lọc/ }).click();
  await page.getByLabel('Tìm theo thông tin nguồn').fill('khong-co'); await page.getByLabel('Tìm theo thông tin nguồn').press('Enter');
  await expect(page.getByText('Chưa có dữ liệu phù hợp')).toBeVisible();
  expect(evidence.calls.some(call => call.action === 'list_events' && call.query === 'khong-co' && !call.cursor)).toBe(true);
  await page.screenshot({ path: info.outputPath(`bank-events-${viewport.width}.png`), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(evidence.errors).toEqual([]);
});
for (const viewport of viewports) test(`skip 25 hidden notices and restart filters at ${viewport.width}px`, async ({ page }) => {
  const phone = viewport.width < 768;
  await page.setViewportSize(viewport);
  const evidence = await setup(page);
  evidence.feed.hiddenOnlyPages = 1;
  evidence.feed.partialToday = true;
  await page.goto(base + '/__bank.html', { waitUntil: 'domcontentloaded' });
  const payment = page.getByText('KHACH THU NGHIEM CK TIEN PHONG');
  await expect(payment).toBeVisible();
  expect(evidence.calls.some(call => call.cursor === 'skip-1')).toBe(true);
  await expect(page.getByRole('status').filter({ hasText: '100 tin mới nhất' })).toBeVisible();
  const today = page.getByRole('region', { name: 'Tổng quan hôm nay' });
  await expect(today).toContainText('+5.500.000');
  await expect(today).toContainText('−1.250.000');
  await expect(page.getByText('Không phải tin biến động số dư')).toHaveCount(0);
  await page.getByRole('button', { name: phone ? 'Trang sau' : 'Sau', exact: true }).click();
  await expect(page.getByText('TIN CU THU NGHIEM')).toBeVisible();
  const hidden = page.getByRole('button', { name: 'Tin đã ẩn', exact: true });
  await hidden.click();
  await expect(page.getByText('Không phải tin biến động số dư')).toHaveCount(25);
  await expect(page.getByText('Trang 1 · tối đa 25 tin')).toBeVisible();
  await expect(payment).toHaveCount(0);
  if (phone) {
    await page.getByRole('button', { name: /^Bộ lọc/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Tin thử', exact: true }).click();
    await dialog.getByRole('button', { name: /^Xem 1 tin$/ }).click();
    await expect(dialog).toHaveCount(0);
  } else await page.getByLabel('Loại tin').selectOption('gateway.test');
  await expect(page.getByText('Tin thử từ nguồn')).toBeVisible();
  await expect(hidden).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /^Giao dịch/ }).click();
  await expect(payment).toBeVisible();
  await expect(page.getByText('Tin thử từ nguồn')).toHaveCount(0);
  await page.getByRole('button', { name: /^Tiền ra/ }).click();
  await expect(page.getByText('THANH TOAN THU NGHIEM')).toBeVisible();
  await expect(payment).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(evidence.calls.some(call => call.action === 'get_event' || call.cursor === 'more-today')).toBe(false);
  expect(evidence.errors).toEqual([]);
});
test('four hidden batches offer a continuation at the exact next cursor', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const evidence = await setup(page);
  evidence.feed.hiddenOnlyPages = 4;
  await page.goto(base + '/__bank.html', { waitUntil: 'domcontentloaded' });
  const limited = page.getByRole('status').filter({ hasText: '100 tin vừa kiểm tra' });
  await expect(limited).toBeVisible();
  expect(evidence.calls.some(call => call.cursor === 'skip-4')).toBe(false);
  await page.getByRole('button', { name: 'Sau', exact: true }).click();
  await expect(page.getByText('KHACH THU NGHIEM CK TIEN PHONG')).toBeVisible();
  expect(evidence.calls.some(call => call.cursor === 'skip-4')).toBe(true);
  await page.getByRole('button', { name: 'Trước', exact: true }).click();
  await expect(limited).toBeVisible();
  expect(evidence.errors).toEqual([]);
});
test('a newly received event is marked and announced without opening its raw content', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 }); const evidence = await setup(page); await page.goto(base + '/__bank.html', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('KHACH THU NGHIEM CK TIEN PHONG')).toBeVisible();
  const refresh = page.getByRole('button', { name: 'Làm mới' });
  const listCalls = () => evidence.calls.filter(call => call.action === 'list_events' && call.limit !== 100).length;
  const before = listCalls();
  evidence.feed.testArrived = true;
  await refresh.click();
  await expect.poll(listCalls).toBeGreaterThan(before);
  await expect(refresh).toBeEnabled();
  await expect(page.getByRole('status').filter({ hasText: 'Tin mới ·' })).toHaveCount(0);
  await expect(page.getByText('MỚI', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /fixture-e…000005/ })).toHaveCount(0);
  evidence.feed.arrived = true; await refresh.click();
  await expect(page.getByRole('status').filter({ hasText: 'Tin mới · Vietcombank' })).toContainText('+3.000.000');
  await expect(page.getByRole('button', { name: /fixture-e…000004/ })).toContainText('MỚI');
  await expect(page.getByRole('button', { name: /fixture-e…000003/ })).not.toContainText('MỚI');
  expect(evidence.calls.some(call => call.action === 'get_event')).toBe(false); expect(evidence.errors).toEqual([]);
});
for (const viewport of viewports) test(`source lifecycle shows credentials once and pauses/revokes with explicit actions at ${viewport.width}px`, async ({ page }, info) => {
  await page.setViewportSize(viewport); const evidence = await setup(page); await page.goto(base + '/__bank.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: viewport.width < 768 ? 'Nguồn' : 'Nguồn kết nối' }).click(); await page.getByRole('button', { name: 'Thêm nguồn' }).click();
  await page.getByLabel('Tên nguồn').fill('Nguồn mới giả lập'); await page.getByRole('button', { name: 'Tạo nguồn và cấp khóa' }).click();
  await expect(page.getByLabel('Khóa xác thực')).toHaveValue('fixture-token-' + 'x'.repeat(40));
  await page.getByRole('button', { name: 'Tôi đã lưu khóa · Đóng' }).click(); await expect(page.getByLabel('Khóa xác thực')).toHaveCount(0);
  await expect(page.getByText(/1 chưa kết nối/)).toBeVisible();
  await expect(page.getByText('Các nguồn đang bật đều ổn định')).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /Vận hành/ })).toContainText('!');
  const card = page.locator('article').filter({ hasText: 'Nguồn mới giả lập' });
  await card.getByRole('button', { name: 'Tạm dừng', exact: true }).click(); await expect(card.getByRole('button', { name: 'Bật lại' })).toBeVisible();
  await expect(page.getByText(/1 chưa kết nối/)).toHaveCount(0);
  await card.getByRole('button', { name: 'Thu hồi', exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Thu hồi nguồn', exact: true }).click(); await expect(card.getByText('Đã thu hồi', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath(`bank-events-sources-${viewport.width}.png`), fullPage: true, animations: 'disabled' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('tab', { name: 'Vận hành' }).click();
  await expect(page.getByText('https://fixture.example.test/webhooks/sms')).toBeVisible(); await expect(page.getByText('Đã cấu hình tiếp nhận')).toBeVisible();
  const downloads = page.getByRole('link', { name: /Tải app Android/ });
  await expect(downloads).toHaveCount(viewport.width < 768 ? 1 : 2);
  for (const link of await downloads.all()) {
    await expect(link).toBeVisible();
    await expect(link).toContainText('v2.1.0');
    await expect(link).toHaveAttribute('href', 'https://github.com/zxGreenxz/whiteboard-ihomecrm/releases/download/v2.1.0/ihome-gateway.apk');
  }
  await page.screenshot({ path: info.outputPath(`bank-events-operations-${viewport.width}.png`), fullPage: true, animations: 'disabled' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(evidence.calls.filter(call => call.action === 'create_source')).toHaveLength(1); expect(evidence.errors).toEqual([]);
});
for (const viewport of viewports) test(`manual cashbook binding before the first credit at ${viewport.width}px`, async ({ page }, info) => {
  await page.setViewportSize(viewport);
  const { errors } = await setup(page);
  const book = { accountId: '88888888-8888-4888-8888-888888888888', label: 'Sổ nhận tiền mẫu', k: 0 };
  const mapping = {
    sourceId: fixtureSource.id, accountId: book.accountId, label: book.label,
    mappingId: '99999999-9999-4999-8999-999999999999', receiverId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    bankCode: '@manual', tail4: null, singleAccount: true, observationId: null, senderRule: '@manual',
    channel: 'app', rev: 1, from: fixtureStatus.serverTime, to: null, seenAt: null, gap: null,
  };
  const writes: unknown[] = [];
  await page.route(base + '/__bank-rpc', async route => {
    const { name, args } = route.request().postDataJSON();
    let data: unknown;
    switch (name) {
      case 'bank_rec_settings_v1':
        expect(args.x).toBeNull();
        data = { enabled: false, canManage: true, confirmEnabled: false, aiEnabled: false, rev: 0 };
        break;
      case 'bank_rec_sources_v1':
        expect(args.f.catalogOrgId).toBe(orgId);
        data = { books: [book], rows: [], mappings: writes.length ? [mapping] : [], next: null,
          inspecting: 0, remaining: 0, paused: 0, errors: 0 };
        break;
      case 'bank_rec_map_v1':
        writes.push(args.x);
        data = { queued: 0, replayed: false, receiverId: mapping.receiverId };
        break;
      default: throw Error('Unexpected reconciliation RPC ' + name);
    }
    await route.fulfill({ json: { ok: true, data } });
  });
  await page.goto(base + '/__bank.html?manual', { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: viewport.width < 768 ? 'Nguồn' : 'Nguồn kết nối' }).click();
  const panel = page.getByRole('region', { name: 'Tài khoản nhận', exact: true });
  await expect(panel.getByRole('switch', { name: 'Dò tiền vào' })).toBeVisible();
  await panel.getByRole('button', { name: 'Ghép tay', exact: true }).click();
  await expect(panel.getByLabel('Chọn nguồn nhận tin')).toHaveValue(fixtureSource.id);
  const picker = panel.getByRole('combobox', { name: 'Sổ quỹ ghép tay' });
  const bind = panel.getByRole('button', { name: 'Ghép tay', exact: true });
  await expect(picker).toHaveValue('');
  await picker.selectOption(book.accountId);
  await expect(bind).toBeDisabled();
  await panel.getByRole('checkbox', { name: /chỉ nhận tin của một tài khoản/ }).check();
  await expect(bind).toBeEnabled();
  await panel.screenshot({ path: info.outputPath(`bank-events-manual-${viewport.width}.png`) });
  await expect(picker).toHaveValue(book.accountId);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await bind.click();
  const dialog = page.getByRole('dialog', { name: 'Ghép tay' });
  await expect(dialog).toContainText(fixtureSource.name);
  await expect(dialog).toContainText(book.label);
  await dialog.getByRole('button', { name: 'Hủy' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(0);
  await bind.click();
  await dialog.getByRole('button', { name: 'Ghép tay', exact: true }).click();
  const linked = panel.getByRole('article').filter({ hasText: 'Chờ tin tiền vào' });
  await expect(linked).toContainText(book.label);
  await expect(linked).toContainText(fixtureSource.name);
  expect(writes).toEqual([expect.objectContaining({ action: 'manual', sourceId: fixtureSource.id, orgId, accountId: book.accountId })]);
  await panel.screenshot({ path: info.outputPath(`bank-events-manual-saved-${viewport.width}.png`) });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

for (const viewport of viewports) test(`can connect the first source at ${viewport.width}px`, async ({ page }) => {
  await page.setViewportSize(viewport);
  const evidence = await setup(page, true);
  await page.goto(base + '/__bank.html', { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: viewport.width < 768 ? 'Nguồn' : 'Nguồn kết nối' }).click();
  await expect(page.getByRole('heading', { name: 'Kết nối nguồn tin đầu tiên' })).toBeVisible();
  await page.getByRole('button', { name: 'Thêm nguồn' }).click();
  await expect(page.getByLabel('Tên nguồn')).toBeVisible();
  expect(evidence.calls.some(call => call.action === 'create_source')).toBe(false);
  expect(evidence.errors).toEqual([]);
});

test('non-superadmin never mounts the inbox or calls the admin API', async ({ page }) => {
  const evidence = await setup(page); await page.goto(base + '/__bank.html?denied=owner-admin-sentinel', { waitUntil: 'domcontentloaded' }); await expect(page.getByText('Không có quyền truy cập trang tổng')).toBeVisible();
  expect(evidence.calls).toEqual([]); expect(evidence.errors).toEqual([]);
});
