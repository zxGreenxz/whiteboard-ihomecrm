// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MeterReadingsPage from './MeterReadingsPage';
import MeterReadingsMobilePage from './MeterReadingsMobilePage';

const rooms = [
  { id: 'r1', building_id: 'a', name: 'L03' },
  { id: 'r2', building_id: 'a', name: 'L05' },
  { id: 'r3', building_id: 'a', name: 'MB' },
  { id: 'r4', building_id: 'b', name: 'L03 ' },
  { id: 'r5', building_id: 'b', name: 'MB' },
];

vi.mock('@/hooks/useRooms', () => ({
  useRooms: (id?: string) => ({ data: rooms.filter(r => !id || r.building_id === id) }),
}));
vi.mock('@/hooks/useBuildings', () => ({ useBuildings: () => ({ data: [{ id: 'a', name: 'Nhà A' }, { id: 'b', name: 'Nhà B' }] }) }));
vi.mock('@/hooks/use-mobile', () => ({ usePhoneViewport: () => false }));
vi.mock('@/components/layout/MainLayout', () => ({ default: ({ children }: React.PropsWithChildren) => <main>{children}</main> }));
vi.mock('@/components/meter-readings/MeterReadingForm', () => ({ default: () => null }));
vi.mock('@/components/meter-readings/MeterReadingImportDialog', () => ({ default: () => null }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org' }) }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: vi.fn() }));

// Giữ nguyên trang, thanh lọc, React Query và cách Supabase tạo URL. Chỉ thay máy chủ.
const request = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('@/integrations/supabase/client', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  return { supabase: createClient('https://test.invalid', 'fixture', {
    auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: request },
  }) };
});

function row(code: string, room: number, type: string, usage: number, status = 'APPROVED', month = '2026-12') {
  const { id, building_id, name } = rooms[room];
  return {
    id: code, reading_code: code, building_id, room_id: id, room_name: name,
    meter_id: id + type, meter_code: 'CT-' + code, meter_type: type, status,
    consumption: usage, reading_date: month + '-01', settlement_month: month,
  };
}
const readings = [
  row('A03', 0, 'ELECTRICITY', 195),
  row('A05', 1, 'ELECTRICITY', 88),
  row('AW', 0, 'WATER', 7, 'UNAPPROVED'),
  row('B03', 3, 'ELECTRICITY', 12),
  row('BG', 4, 'GAS', 3, 'UNAPPROVED'),
  row('NOV', 0, 'ELECTRICITY', 50, 'APPROVED', '2026-11'),
];
const storageKey = 'flt:meter-readings:filters';

function serve(rows = readings) {
  const meters = [...readings.slice(0, 5), row('AMB', 2, 'ELECTRICITY', 0)]
    .map(r => ({ ...r, status: 'ACTIVE', id: r.meter_id, code: r.meter_code }));
  request.mockImplementation(async input => {
    const { pathname, searchParams } = new URL(String(input));
    const source = pathname === '/rest/v1/meters' ? meters : rows;
    const result = source.filter(r => Object.entries(r).every(([field, value]) => {
      const filter = searchParams.get(field);
      if (!filter) return true;
      if (filter.startsWith('in.(')) return filter.slice(4, -1).split(',').includes(String(value));
      return filter === 'eq.' + value;
    }));
    const start = Number(searchParams.get('offset'));
    const end = start + Number(searchParams.get('limit'));
    return Response.json(result.slice(start, end), { headers: { 'Content-Range': '*/' + result.length } });
  });
}

function show(phone = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>
    {phone ? <MeterReadingsMobilePage /> : <MeterReadingsPage />}
  </MemoryRouter></QueryClientProvider>);
}

function choose(label: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }));
}

async function checkRows(...codes: string[]) {
  if (!codes.length) await screen.findByText('Chưa có chỉ số nào');
  await waitFor(() => {
    const displayed = [...document.querySelectorAll('tbody tr')].map(tr => tr.querySelector('td:nth-child(2) span')?.textContent);
    expect(displayed).toEqual(codes);
  });
}

const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  sessionStorage.setItem(storageKey, JSON.stringify({ month: '2026-12' }));
  serve();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  if (originalScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScroll);
  else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  request.mockReset();
});

it('chọn phòng thật sự đổi từng dòng, loại bỏ phòng khác và bỏ chọn dòng cũ', async () => {
  show();
  await checkRows('A03', 'A05', 'AW', 'B03', 'BG');
  choose('Tòa nhà', 'Nhà A');
  choose('Loại công tơ', 'Điện');
  await checkRows('A03', 'A05');
  fireEvent.click(screen.getAllByRole('checkbox')[1]);
  expect(screen.getByText('Đã chọn 1 mục')).toBeTruthy();
  choose('Phòng', 'L03');
  await checkRows('A03');
  expect(screen.queryByText('Đã chọn 1 mục')).toBeNull();
  expect(await screen.findByText('195', { selector: 'div' })).toBeTruthy();
  choose('Phòng', 'MB');
  await checkRows();
  choose('Phòng', 'L05');
  await checkRows('A05');
  choose('Tòa nhà', 'Tất cả tòa nhà');
  await checkRows('A03', 'A05', 'B03');
  expect(screen.getByLabelText('Phòng').textContent).toBe('Tất cả phòng');
  choose('Phòng', 'L03');
  await checkRows('A03', 'B03');
});

it('giao cả năm bộ lọc, đổi kỳ, xoá từng điều kiện và khôi phục bộ lọc khi tải lại', async () => {
  const first = show();
  choose('Tòa nhà', 'Nhà A');
  choose('Phòng', 'L03');
  choose('Loại công tơ', 'Nước');
  choose('Trạng thái', 'Chưa duyệt');
  await checkRows('AW');
  expect(await screen.findByText('7', { selector: 'div' })).toBeTruthy();
  first.unmount();
  show();
  await checkRows('AW');
  choose('Trạng thái', 'Đã duyệt');
  await checkRows();
  choose('Loại công tơ', 'Tất cả loại');
  await checkRows('A03');
  fireEvent.change(screen.getByLabelText('Tháng chốt'), { target: { value: '2026-11' } });
  await checkRows('NOV');
  fireEvent.change(screen.getByLabelText('Tháng chốt'), { target: { value: '' } });
  await checkRows('A03', 'NOV');
  expect(await screen.findByText('Chọn tháng để xem')).toBeTruthy();
  choose('Trạng thái', 'Tất cả trạng thái');
  choose('Phòng', 'Tất cả phòng');
  await checkRows('A03', 'A05', 'AW', 'NOV');
  choose('Tòa nhà', 'Tất cả tòa nhà');
  choose('Loại công tơ', 'Gas');
  await checkRows('BG');
  await waitFor(() => expect(screen.getByText('Tổng tiêu thụ gas').parentElement?.nextElementSibling?.textContent).toBe('3 m³'));
});

it('lọc từ trang 2 về trang 1, số liệu cộng cả các trang, không đếm lượt chuyển phòng như chốt tháng', async () => {
  serve([...Array.from({ length: 21 }, (_, n) => row('L' + n, 1, 'ELECTRICITY', 10)), readings[0], row('CPH1', 2, 'ELECTRICITY', 3)]);
  show();
  expect(await screen.findByText('408', { selector: 'div' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Trang sau' }));
  await checkRows('L20', 'A03', 'CPH1');
  choose('Phòng', 'MB');
  await checkRows('CPH1');
  await waitFor(() => expect(screen.getByText('Công tơ chưa chốt').parentElement?.nextElementSibling?.textContent).toBe('2'));
  expect(screen.getByText('Trang 1 / 1')).toBeTruthy();
});

it('điện thoại giữ lọc từ máy tính, đổi phòng, loại, trạng thái, tháng và xoá phòng khi đổi toà', async () => {
  sessionStorage.setItem(storageKey, JSON.stringify({ month: '2026-12', room_ids: ['r1', 'r4'], meter_type: 'ELECTRICITY' }));
  show(true);
  const check = async (...codes: string[]) => waitFor(() => {
    expect([...document.querySelectorAll('.mtr-sub')].map(n => n.textContent?.split(' · ')[0])).toEqual(codes);
  });
  await check('A03', 'B03');
  expect((screen.getByLabelText('Phòng') as HTMLSelectElement).value).toBe('L03');
  fireEvent.change(screen.getByLabelText('Loại công tơ'), { target: { value: '' } });
  await check('A03', 'AW', 'B03');
  fireEvent.click(screen.getByRole('button', { name: 'Chưa duyệt' }));
  await check('AW');
  const type = screen.getByLabelText('Loại công tơ');
  fireEvent.change(type, { target: { value: 'WATER' } });
  await waitFor(() => expect(screen.getByText('m³ nước').previousElementSibling?.textContent).toBe('7'));
  fireEvent.change(screen.getByLabelText('Phòng'), { target: { value: 'MB' } });
  fireEvent.change(type, { target: { value: 'GAS' } });
  await check('BG');
  await waitFor(() => expect(screen.getByText('m³ gas').previousElementSibling?.textContent).toBe('3'));
  fireEvent.change(type, { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Toà nhà'), { target: { value: 'a' } });
  await check('AW');
  fireEvent.click(screen.getByRole('button', { name: 'Tất cả' }));
  fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '' } });
  await check('A03', 'A05', 'AW', 'NOV');
});
