// @vitest-environment jsdom
// Nghiệm thu hình và độ bền của phần «Vật tư đã dùng»: cỡ ô bấm trên điện thoại, thứ tự nút, dữ liệu tới muộn, bấm đúp.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialJobsToAnswer from '@/components/materials/flow/MaterialJobsToAnswer';
import { JobMaterials } from '@/components/tasks/JobMaterials';
import { useMaterialFlowInbox, useMaterialMatchData } from '@/hooks/materials/useMaterialFlow';
import { phieu, viec } from '@/lib/materials/__tests__/mauKhoVatTu';
import { chonVatTu, datLaiMayChu, giuCuaGhi, go, hien, mayChu } from './mayChuKhoGia';

vi.mock('@/lib/materials/flowApi', async () => (await import('./mayChuKhoGia')).flowApiGia);
vi.mock('@/contexts/OrganizationContext', async () => (await import('./mayChuKhoGia')).congTyGia);
vi.mock('@/hooks/materials/useMaterialVoucherAi', async () => (await import('./mayChuKhoGia')).aiGia);
vi.mock('@/hooks/materials/useMaterialFlow', async goc => ({
  ...(await goc<typeof import('@/hooks/materials/useMaterialFlow')>()), useMaterialFlowAccess: (await import('./mayChuKhoGia')).quyenGia,
}));
vi.mock('sonner', async () => (await import('./mayChuKhoGia')).thongBaoGia);
vi.mock('@/components/materials/MaterialUsageSection', () => ({ default: () => <p>Hộp vật tư cũ</p> }));
vi.mock('../MaterialSearchPicker', async () => ({ default: (await import('./mayChuKhoGia')).BoChonGia }));
vi.mock('../VoucherReceiptDialog', async () => ({ default: (await import('./mayChuKhoGia')).BangNhapKhoGia }));

const VUNG = { name: 'Vật tư đã dùng' };
const nut = (khung: HTMLElement, ten: string | RegExp) => within(khung).getByRole('button', { name: ten });
const lop = (o: Element | null | undefined) => ` ${o?.getAttribute('class') ?? ''} `;
const coLop = (o: Element | null | undefined, mau: RegExp) => mau.test(lop(o));
const CAO_48 = /\s(min-)?h-(12|14)\s/;
const CAO_40 = /\s(min-)?h-(10|11|12|14)\s/;
const HET_NGANG = /\sw-full\s/;
const truoc = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

beforeEach(datLaiMayChu);
afterEach(cleanup);

describe('khối «Vật tư đã dùng» trên điện thoại', () => {
  const xong = vi.fn();
  beforeEach(() => xong.mockReset());
  const mo = async () => {
    const ket = hien(<JobMaterials id="cv-1" onDone={xong} doneButton={<button type="button" onClick={xong}>Xong</button>} />);
    return { ...ket, vung: await screen.findByRole('region', VUNG) };
  };
  const coPhieu = () => {
    mayChu.phieu = [phieu()];
    mayChu.viec = [viec({ voucher_ids: ['pc-1'] })];
  };

  it('ô tích là Checkbox của repo, 24 px, nằm trong nhãn để cả hàng bấm được', async () => {
    coPhieu();
    const { vung } = await mo();
    const o = within(vung).getAllByRole('checkbox');
    expect(o.length).toBeGreaterThan(0);
    for (const mot of o) {
      expect(mot.tagName).toBe('BUTTON');
      expect(coLop(mot, /\s(size-6|h-6 w-6|w-6 h-6)\s/) || (coLop(mot, /\sh-6\s/) && coLop(mot, /\sw-6\s/)), lop(mot)).toBe(true);
      const nhan = mot.closest('label') ?? vung.querySelector(`label[for="${mot.id}"]`);
      expect(nhan, 'phải có <label> cho ô tích').not.toBeNull();
    }
  });

  it('nút chính hết bề ngang, cao 48; «Để sau» đứng ngay dưới, hết bề ngang; từ 640 px mới co lại', async () => {
    coPhieu();
    const { vung } = await mo();
    const chinh = nut(vung, 'Lưu 1 món và xong');
    const sau = nut(vung, 'Để sau');
    for (const [ten, o, cao] of [['chính', chinh, CAO_48], ['để sau', sau, CAO_40]] as const) {
      expect(coLop(o, cao), `${ten}: ${lop(o)}`).toBe(true);
      expect(coLop(o, HET_NGANG), `${ten}: ${lop(o)}`).toBe(true);
      expect(coLop(o, /\ssm:w-auto\s/), `${ten}: ${lop(o)}`).toBe(true);
    }
    expect(truoc(chinh, sau)).toBe(true);
    expect(truoc(nut(vung, /Thêm món/), chinh)).toBe(true);
  });

  it('mọi nút trong khối cao từ 40 px', async () => {
    coPhieu();
    const { vung } = await mo();
    const thap = within(vung).getAllByRole('button').filter(o => !coLop(o, CAO_40) && !coLop(o, /\s(size-10|size-11)\s/));
    expect(thap.map(o => `${o.getAttribute('aria-label') ?? o.textContent}: ${lop(o)}`)).toEqual([]);
  });

  it('«Đổi món» chỉ có ở hàng đang tích; «Bỏ …» chỉ có ở hàng tự thêm', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh' })];
    const { vung } = await mo();
    const co = (ten: RegExp) => within(vung).queryAllByRole('button', { name: ten }).length;
    expect(co(/Đổi món|Chọn món khác/)).toBe(within(vung).getAllByRole('checkbox', { checked: true }).length);
    expect(co(/^Bỏ /)).toBe(0);
    fireEvent.click(within(vung).getByRole('checkbox', { name: 'bóng đèn' }));
    expect(co(/Đổi món|Chọn món khác/)).toBe(0);
    fireEvent.click(nut(vung, /Thêm món/));
    chonVatTu(vung, 'dây điện');
    expect(co(/^Bỏ /)).toBe(1);
    nut(vung, 'Bỏ dây điện');
  });

  it('kho còn đủ thì chữ nhạt, thiếu mới tô màu cảnh báo', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh' })];
    const { vung } = await mo();
    const dong = () => within(vung).getByText(/kho còn 3/i);
    expect(coLop(dong(), /amber|destructive|red|orange/), lop(dong())).toBe(false);
    go(vung, 'Số lượng bóng đèn', '5');
    expect(coLop(dong(), /amber|destructive|red|orange/), lop(dong())).toBe(true);
  });

  it('phiếu chi của phòng vừa xuất hiện lúc khối đang mở: thêm hàng, giữ hàng đang sửa, không vỡ', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh' })];
    const { vung, queryClient } = await mo();
    go(vung, 'Số lượng bóng đèn', '2');
    mayChu.phieu = [phieu()];
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh', voucher_ids: ['pc-1'] })];
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['material-flow'] }); });
    await waitFor(() => expect(within(screen.getByRole('region', VUNG)).getByRole('checkbox', { name: 'bộ xả bồn rửa chén' })).toBeTruthy());
    const sau = screen.getByRole('region', VUNG);
    expect((within(sau).getByLabelText('Số lượng bóng đèn') as HTMLInputElement).value).toBe('2');
    expect(screen.queryByRole('button', { name: /Thêm \/ sửa vật tư/ })).toBeNull();
  });

  it('«Bớt 1» khi còn 1 thì bỏ tích hàng, không để số 0 rồi báo lỗi', async () => {
    mayChu.viec = [viec({ title: 'thay bóng đèn nhà vệ sinh' })];
    const { vung } = await mo();
    fireEvent.click(nut(vung, 'Bớt 1 bóng đèn'));
    expect(within(vung).getByRole('checkbox', { name: 'bóng đèn' }).getAttribute('aria-checked')).toBe('false');
    expect(within(vung).queryByRole('alert')).toBeNull();
    fireEvent.click(within(vung).getByRole('checkbox', { name: 'bóng đèn' }));
    expect((within(vung).getByLabelText('Số lượng bóng đèn') as HTMLInputElement).value).toBe('1');
  });
});

describe('thẻ việc trong tab «Cần ghi»', () => {
  function Khung() {
    const inbox = useMaterialFlowInbox();
    const match = useMaterialMatchData();
    if (!inbox.data || !match.data) return <p>chờ</p>;
    return <div data-testid="khung"><MaterialJobsToAnswer inbox={inbox.data} matchData={match.data} onOpenVoucher={() => undefined} /></div>;
  }
  const mo = async () => {
    hien(<Khung />);
    return screen.findByTestId('khung');
  };
  const hang = (chu: string): HTMLElement => {
    const thay = screen.getAllByRole('listitem').find(x => x.textContent?.includes(chu));
    if (!thay) throw new Error(`không có hàng «${chu}»`);
    return thay;
  };
  beforeEach(() => {
    mayChu.phieu = [phieu()];
    mayChu.viec = [viec({ voucher_ids: ['pc-1'] }), viec({ id: 'cv-2', code: 'CV-2', title: 'thông cống nhà tắm', room_name: 'G04' })];
  });

  it('đang ghi một việc thì mọi nút của thẻ đó khoá; bấm đúp «Không dùng vật tư» chỉ gửi một lần', async () => {
    await mo();
    const tha = giuCuaGhi();
    const the = hang('thông cống');
    const khong = nut(the, 'Không dùng vật tư') as HTMLButtonElement;
    fireEvent.click(khong);
    fireEvent.click(khong);
    await waitFor(() => expect(within(the).getAllByRole('button').every(o => (o as HTMLButtonElement).disabled)).toBe(true));
    expect(within(hang('bộ xả bồn rửa chén bị rỉ nước')).getAllByRole('button').some(o => !(o as HTMLButtonElement).disabled), 'thẻ khác vẫn bấm được').toBe(true);
    await act(async () => { tha(); await Promise.resolve(); });
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    expect(mayChu.goi.quyet).toHaveLength(1);
  });

  it('danh sách là danh sách thật: chỉ chứa thẻ việc, nút hàng loạt nằm ngoài; nút của thẻ cao từ 40 px', async () => {
    mayChu.viec.push(viec({ id: 'cv-3', code: 'CV-3', title: 'sửa decor phòng', room_name: 'G05' }));
    await mo();
    const ds = screen.getByRole('list');
    for (const con of [...ds.children]) expect(con.getAttribute('role') === 'listitem' || con.tagName === 'LI', con.outerHTML.slice(0, 80)).toBe(true);
    expect(within(ds).queryByRole('button', { name: /^Đánh dấu/ })).toBeNull();
    const thap = within(ds).getAllByRole('button').filter(o => !coLop(o, CAO_40));
    expect(thap.map(o => `${o.textContent}: ${lop(o)}`)).toEqual([]);
  });
});
