// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ShareholderForecast from '../ShareholderForecast';

const read = vi.hoisted(() => ({ forecast: vi.fn(), org: vi.fn(), permissions: vi.fn() }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: read.org }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: read.permissions }));
vi.mock('@/hooks/useShareholderForecast', () => ({ useShareholderForecast: read.forecast }));
vi.mock('@/hooks/useFeeConfigMatrix', () => ({ FEE_KINDS: [] }));

const base = {
  locked: false, mixed_salary_group: false, total_rooms: 1, occupied_rooms: 1, revenue: 20e6, expense: 8e6,
  profit: 12e6, booked_income: 20e6, booked_cost: 8e6, unknown_fees: [], rent_needs_review: false,
};
const forecast = {
  own: true, name: 'Cổ đông', shareholder_id: 'sh', choices: [], as_of: '2025-11-01T00:00:00Z',
  houses: [
    { ...base, id: 'a', name: 'Tòa A', share: 5e6, pool: 0, contributes_to_pool: false, locked: true },
    { ...base, id: 'b', name: 'Tòa B', share: 0, pool: 3e6, contributes_to_pool: true, unknown_fees: ['fee'] },
    { ...base, id: 'c', name: 'Tòa C', share: 0, pool: 0, contributes_to_pool: true, rent_needs_review: true },
  ],
};
const card = (name: string) => screen.getAllByText(name)[0].parentElement?.querySelector('p')?.textContent;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2025-12-15T00:00:00Z'));
  read.org.mockReturnValue({ selectedOrganizationId: 'org' });
  read.permissions.mockReturnValue({ data: {
    reports_finance: { profit_distribution: true }, shareholder_profit: { view_building_totals: true },
  } });
  read.forecast.mockReturnValue({ isError: false, data: forecast });
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('hiện bốn số theo tòa, đánh dấu cả kỳ góp bằng 0 và tách hai phần ở thẻ tổng', () => {
  render(<ShareholderForecast />);
  function row(name: string) { return within(screen.getByText(name).closest('summary')!); }
  const fund = row('Tòa B');
  expect(fund.getByText('Được chia').parentElement?.textContent).toBe('Được chia3');
  expect(fund.getByText('Doanh thu')).toBeTruthy();
  expect(fund.getByText('Chi phí')).toBeTruthy();
  expect(fund.getByText('Lợi nhuận')).toBeTruthy();
  expect(fund.queryByText('Góp quỹ')).toBeNull();
  expect(fund.getByRole('img', { name: 'Góp theo nhà' })).toBeTruthy();
  expect(row('Tòa C').getByRole('img', { name: 'Góp theo nhà' })).toBeTruthy();
  expect(row('Tòa A').queryByRole('img')).toBeNull();
  expect(card('Phần tôi được chia')).toContain('5 triệu');
  expect(card('Góp theo nhà')).toContain('3 triệu');
  expect(screen.getByText(/Tách biệt với quỹ lợi nhuận/)).toBeTruthy();
  expect(screen.queryByText(/Phần góp quỹ|quỹ chung/)).toBeNull();
});

it('đổi kỳ dùng ngay phạm vi RPC Dự kiến cho tổng, hàng, cảnh báo và số nhà đã chốt', () => {
  read.forecast.mockImplementation((_org, period) => ({
    data: period === '2025-11' ? { ...forecast, houses: [forecast.houses[0]] } : forecast,
  }));
  render(<ShareholderForecast />);
  expect(card('Doanh thu')).toContain('60 triệu');
  fireEvent.change(screen.getByLabelText('Tháng báo cáo'), { target: { value: '2025-11' } });
  expect(read.forecast).toHaveBeenLastCalledWith('org', '2025-11', null);
  expect(screen.getByText('Tòa A')).toBeTruthy();
  expect(screen.queryByText(/Tòa B|Tòa C|nhà còn chi phí|nhà cần đối chiếu/)).toBeNull();
  expect(screen.getByText('1/1 nhà đã chốt kỳ')).toBeTruthy();
  expect(screen.getByText('Doanh thu & lợi nhuận đã chốt')).toBeTruthy();
  expect(screen.getByText(/1 nhà góp vốn/)).toBeTruthy();
  expect(card('Doanh thu')).toContain('20 triệu');
  expect(card('Chi phí')).toContain('8 triệu');
  expect(card('Lợi nhuận')).toContain('12 triệu');
  expect(card('Phần tôi được chia')).toContain('5 triệu');
  expect(card('Góp theo nhà')).toContain('0 triệu');
  expect(screen.getByText(/Đã ghi nhận 20\.000\.000/)).toBeTruthy();
  expect(screen.getByText(/Đã ghi nhận 8\.000\.000/)).toBeTruthy();
});

it('giữ kỳ đã chọn khi quay lại tab và báo nguyên nhân phải tách nhóm lương', () => {
  read.forecast.mockReturnValue({ data: { ...forecast, houses: [
    { ...forecast.houses[1], mixed_salary_group: true }, forecast.houses[2],
  ] } });
  const view = render(<ShareholderForecast />);
  fireEvent.change(screen.getByLabelText('Tháng báo cáo'), { target: { value: '2025-11' } });
  view.unmount();
  render(<ShareholderForecast />);
  expect((screen.getByLabelText('Tháng báo cáo') as HTMLInputElement).value).toBe('2025-11');
  expect(read.forecast).toHaveBeenLastCalledWith('org', '2025-11', null);
  expect(screen.getByRole('alert').textContent).toContain('Tòa B đang chung nhóm lương với nhà vận hành hộ');
  expect(screen.getByRole('alert').textContent).toContain('Cần tách nhóm lương trước khi chốt');
  expect(screen.queryByText('Tòa A')).toBeNull();
  expect(screen.getByText('0/2 nhà đã chốt kỳ')).toBeTruthy();
  expect(card('Phần tôi được chia')).toContain('0 triệu');
  expect(card('Góp theo nhà')).toContain('3 triệu');
});

it('chỉ có nhà vận hành thì giải thích và không hiện các tổng bằng không', () => {
  read.forecast.mockReturnValue({ data: { ...forecast, houses: [] } });
  render(<ShareholderForecast />);
  expect(screen.getByText(/quyết toán riêng/)).toBeTruthy();
  expect(screen.queryByText(/triệu ₫|Tòa [ABC]|Chi tiết theo nhà/)).toBeNull();
});

it('ẩn dữ liệu đã lưu khi dự kiến lỗi và cho tải lại', () => {
  const refetch = vi.fn();
  read.forecast.mockReturnValue({ data: forecast, isError: true, error: { code: '42501' }, refetch });
  render(<ShareholderForecast />);
  expect(screen.getByRole('alert').textContent).toContain('Chưa đọc được dự báo');
  expect(screen.queryByText(/nhà góp vốn|triệu ₫|Tòa [ABC]/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
  expect(refetch).toHaveBeenCalledOnce();
});

it('đợi dự kiến, không lấy kỳ trước thay tháng đang xem', () => {
  read.forecast.mockReturnValue({ data: undefined, isLoading: true, fetchStatus: 'fetching' });
  const view = render(<ShareholderForecast />);
  expect(screen.queryByText(/nhà góp vốn|triệu ₫|Tòa [ABC]/)).toBeNull();
  read.forecast.mockReturnValue({ data: forecast, isPlaceholderData: true });
  view.rerender(<ShareholderForecast />);
  expect(screen.queryByText(/nhà góp vốn|triệu ₫|Tòa [ABC]/)).toBeNull();
});

it('giới hạn hàng và tổng theo cả hai quyền trên từng nhà, không hé lộ nhóm lương của nhà ngoài quyền', () => {
  read.permissions.mockReturnValue({ data: {
    reports_finance: { profit_distribution: { org_wide: false, building_ids: ['a', 'b'] } },
    shareholder_profit: { view_building_totals: { org_wide: false, building_ids: ['b', 'c'] } },
  } });
  read.forecast.mockReturnValue({ data: { ...forecast, houses: forecast.houses.map(h => ({
    ...h, mixed_salary_group: h.id === 'c',
  })) } });
  render(<ShareholderForecast />);
  expect(screen.getByText('Tòa B')).toBeTruthy();
  expect(screen.queryByText(/Tòa A|Tòa C|nhóm lương/)).toBeNull();
  expect(card('Doanh thu')).toContain('20 triệu');
  expect(card('Phần tôi được chia')).toContain('0 triệu');
  expect(card('Góp theo nhà')).toContain('3 triệu');
});

it('mất quyền xem số toà thì không đọc dự kiến', () => {
  read.permissions.mockReturnValue({ data: { reports_finance: { profit_distribution: true } } });
  render(<ShareholderForecast />);
  expect(screen.getByText(/chưa có quyền/)).toBeTruthy();
  expect(read.forecast).not.toHaveBeenCalled();
});

it('chưa chọn công ty thì không đọc dự kiến', () => {
  read.org.mockReturnValue({ selectedOrganizationId: null });
  render(<ShareholderForecast />);
  expect(read.forecast).not.toHaveBeenCalled();
});
