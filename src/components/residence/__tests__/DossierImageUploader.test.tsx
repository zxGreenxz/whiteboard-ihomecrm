// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/storage-image', () => ({ StorageImage: ({ alt }: { alt: string }) => <img alt={alt} /> }));
vi.mock('@/lib/storage', () => ({ getPublicUrl: (b: string, p: string) => `${b}/${p}` }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: vi.fn() }));

import DossierImageUploader from '../DossierImageUploader';
import { DossierBusyError, DossierFileRejectedError, type ResidenceDossierFile } from '@/lib/residenceDossierFiles';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';

const file = (id: string): ResidenceDossierFile => ({
  id, kind: 'CT01', organization_id: 'o', building_id: 'b', customer_id: 'c', contract_id: 'ct',
  bucket_id: 'residence-docs', object_name: `u/${id}.webp`, file_name: `${id}.jpg`, content_type: 'image/webp',
  size_bytes: 1, sort_order: 0, created_at: '2026-09-15T00:00:00Z',
  lease_term_from: null, lease_term_to: null, lease_term_source: null,
});

afterEach(cleanup);

/** Giả lập Ctrl+V: jsdom không có ClipboardEvent kèm clipboardData, gắn tay như test QR CCCD. */
function paste(files: File[]) {
  const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, 'clipboardData', { value: { files, items: [] } });
  window.dispatchEvent(event);
  return event;
}

describe('DossierImageUploader', () => {
  it('chỉ đề xuất HEIC cho hồ sơ khách được đổi thành JPG', () => {
    const props = { files: [], canEdit: true, onUpload: vi.fn(), onRemove: vi.fn() };
    const view = render(<DossierImageUploader {...props} kind="LEASE" />);
    const picker = () => view.container.querySelector<HTMLInputElement>('input[multiple]')!;
    expect(picker().accept).toContain('image/heic');
    view.rerender(<DossierImageUploader {...props} kind="OWNERSHIP" />);
    expect(picker().accept).not.toMatch(/heic|heif|webp/);
  });

  it('có nút chụp ảnh (camera) và chọn tệp; tải từng tệp theo thứ tự', async () => {
    const onUpload = vi.fn().mockResolvedValue(undefined);
    render(<DossierImageUploader kind="CT01" files={[]} canEdit contractId="ct1" onUpload={onUpload} onRemove={vi.fn()} />);
    expect(screen.getByRole('button', { name: /chụp ảnh/i })).toBeTruthy();
    const capture = screen.getByLabelText(/chụp ảnh tờ khai/i) as HTMLInputElement;
    expect(capture.getAttribute('capture')).toBe('environment');
    expect(capture.getAttribute('accept')).toBe('image/*');

    const pick = screen.getByLabelText(/chọn tệp tờ khai/i) as HTMLInputElement;
    const a = new File(['a'], 'a.jpg', { type: 'image/jpeg' });
    const b = new File(['b'], 'b.png', { type: 'image/png' });
    fireEvent.change(pick, { target: { files: [a, b] } });

    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(2));
    expect(onUpload.mock.calls[0][0]).toMatchObject({ kind: 'CT01', contractId: 'ct1', file: a });
    expect(onUpload.mock.calls[1][0]).toMatchObject({ kind: 'CT01', contractId: 'ct1', file: b });
  });

  it('kết quả chưa rõ: báo lỗi, dừng tệp còn lại nhưng vẫn cho tải lại', async () => {
    const onUpload = vi.fn()
      .mockRejectedValueOnce(new FinancialWorkflowError('Chưa xác nhận được ảnh đã lưu hay chưa.', 'unknown', []))
      .mockResolvedValue(undefined);
    render(<DossierImageUploader kind="LEASE" files={[]} canEdit onUpload={onUpload} onRemove={vi.fn()} />);
    const pick = screen.getByLabelText(/chọn tệp hợp đồng/i) as HTMLInputElement;
    fireEvent.change(pick, { target: { files: [new File(['a'], 'a.jpg', { type: 'image/jpeg' }), new File(['b'], 'b.png', { type: 'image/png' })] } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Đã tải 0\/2 ảnh.*Chưa gửi các tệp: b\.png/));
    expect(onUpload).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: /chụp ảnh/i }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(pick, { target: { files: [new File(['c'], 'c.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    // Chọn ảnh mới là bỏ danh sách chờ thử lại của lượt trước.
    expect(screen.queryByRole('button', { name: /thử lại/i })).toBeNull();
  });

  // 04/12/2026: câu báo "Mạng chậm — … bấm Thử lại khi mạng ổn hơn" mà ô ảnh không có nút nào
  // để thử lại — nhân viên phải chụp lại tờ giấy. Nay giữ ảnh vừa chụp để gửi lại.
  it('mạng chậm quá hạn (rõ là chưa lưu): có nút «Thử lại ảnh chưa tải», bấm là gửi lại ĐÚNG ảnh vừa chụp', async () => {
    const quaHan = new FinancialWorkflowError('Mạng chậm — quá 90 giây chưa tải xong tệp. Tệp chưa được lưu; bấm Thử lại khi mạng ổn hơn.', 'failure', []);
    const onUpload = vi.fn().mockRejectedValueOnce(quaHan).mockResolvedValue(undefined);
    render(<DossierImageUploader kind="CT01" files={[]} canEdit contractId="ct1" onUpload={onUpload} onRemove={vi.fn()} />);
    const capture = screen.getByLabelText(/chụp ảnh tờ khai/i) as HTMLInputElement;
    const anh = new File(['a'], 'image.jpg', { type: 'image/jpeg' });
    fireEvent.change(capture, { target: { files: [anh] } });

    const thuLai = await screen.findByRole('button', { name: 'Thử lại ảnh chưa tải' });
    expect(screen.getByRole('alert').textContent).toMatch(/Đã tải 0\/1 ảnh\. image\.jpg: Mạng chậm.*bấm Thử lại/);
    fireEvent.click(thuLai);

    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(2));
    expect(onUpload.mock.calls[1][0]).toMatchObject({ kind: 'CT01', contractId: 'ct1', file: anh });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByRole('button', { name: /thử lại/i })).toBeNull();
  });

  it('thử lại vẫn hỏng thì nút còn đó; đang gửi thì ẩn nút để không bấm chồng', async () => {
    const quaHan = () => new FinancialWorkflowError('Mạng chậm — quá 90 giây chưa tải xong tệp.', 'failure', []);
    let nha: (error: unknown) => void = () => {};
    const onUpload = vi.fn()
      .mockRejectedValueOnce(quaHan())
      .mockImplementationOnce(() => new Promise((_, reject) => { nha = reject; }));
    render(<DossierImageUploader kind="LEASE" files={[]} canEdit onUpload={onUpload} onRemove={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/chụp ảnh hợp đồng/i), { target: { files: [new File(['a'], 'image.jpg', { type: 'image/jpeg' })] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Thử lại ảnh chưa tải' }));
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: /thử lại/i })).toBeNull();
    nha(quaHan());
    expect(await screen.findByRole('button', { name: 'Thử lại ảnh chưa tải' })).toBeTruthy();
  });

  it('nhiều ảnh: ảnh lỗi rõ và ảnh chưa tới lượt được giữ để thử lại; ảnh kết quả CHƯA RÕ thì không (tránh hai ảnh trùng)', async () => {
    const a = new File(['a'], 'a.jpg', { type: 'image/jpeg' });
    const b = new File(['b'], 'b.jpg', { type: 'image/jpeg' });
    const c = new File(['c'], 'c.jpg', { type: 'image/jpeg' });
    const onUpload = vi.fn()
      .mockRejectedValueOnce(new FinancialWorkflowError('Mạng chậm — quá 90 giây chưa tải xong tệp.', 'failure', []))
      .mockRejectedValueOnce(new FinancialWorkflowError('Chưa xác nhận được ảnh đã lưu hay chưa.', 'unknown', []))
      .mockResolvedValue(undefined);
    render(<DossierImageUploader kind="LEASE" files={[]} canEdit onUpload={onUpload} onRemove={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/chọn tệp hợp đồng/i), { target: { files: [a, b, c] } });

    fireEvent.click(await screen.findByRole('button', { name: 'Thử lại 2 ảnh chưa tải' }));
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(4));
    expect(onUpload.mock.calls[2][0].file).toBe(a);
    expect(onUpload.mock.calls[3][0].file).toBe(c);
  });

  // Mạng chậm, người dùng đóng rồi mở lại thẻ khách và chọn lại ảnh trong lúc lượt cũ còn gửi:
  // ảnh nào của lượt mới cũng vấp đúng một câu. Dừng ở ảnh đầu, giữ cả lượt để thử lại sau.
  it('lượt gửi trước của mục này còn chạy: dừng ở ảnh đầu, báo một lần, giữ MỌI ảnh để thử lại đúng thứ tự', async () => {
    const a = new File(['a'], 'a.jpg', { type: 'image/jpeg' });
    const b = new File(['b'], 'b.jpg', { type: 'image/jpeg' });
    const c = new File(['c'], 'c.jpg', { type: 'image/jpeg' });
    const onUpload = vi.fn()
      .mockRejectedValueOnce(new DossierBusyError('Lượt tải ảnh hồ sơ trước của mục này vẫn đang chạy. Chờ xong, xem lại kết quả rồi hãy làm tiếp.'))
      .mockResolvedValue(undefined);
    render(<DossierImageUploader kind="CT01" files={[]} canEdit contractId="ct1" onUpload={onUpload} onRemove={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/chọn tệp tờ khai/i), { target: { files: [a, b, c] } });

    const thuLai = await screen.findByRole('button', { name: 'Thử lại 3 ảnh chưa tải' });
    expect(onUpload).toHaveBeenCalledTimes(1);
    const cauBao = screen.getByRole('alert').textContent ?? '';
    expect(cauBao).toMatch(/Đã tải 0\/3 ảnh\. a\.jpg: Lượt tải ảnh hồ sơ trước của mục này vẫn đang chạy.*Chưa gửi các tệp: b\.jpg, c\.jpg\./);
    expect(cauBao.match(/vẫn đang chạy/g)).toHaveLength(1);
    // Không khoá nút: lượt kia xong là chọn ảnh hoặc thử lại được ngay.
    expect((screen.getByRole('button', { name: /chụp ảnh/i }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(thuLai);
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(4));
    // So theo TÊN: hai File của jsdom luôn «bằng nhau» với toEqual nên không phân biệt được thứ tự.
    expect(onUpload.mock.calls.slice(1).map(([input]) => input.file.name)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(onUpload.mock.calls[1][0].file).toBe(a);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  // Ô ảnh không gắn key theo hợp đồng: khách có hai phòng, đổi «Phòng kê khai» thì cùng một ô
  // nhận hợp đồng khác. Ảnh chờ thử lại của phòng A không được gửi sang hợp đồng phòng B.
  it('đổi phòng sau khi tải hỏng: «Thử lại» không theo sang phòng mới; quay về phòng cũ mới gửi lại, đúng hợp đồng cũ', async () => {
    const onUpload = vi.fn()
      .mockRejectedValueOnce(new FinancialWorkflowError('Mạng chậm — quá 90 giây chưa tải xong tệp.', 'failure', []))
      .mockResolvedValue(undefined);
    const o = (contractId: string) => <DossierImageUploader kind="LEASE" files={[]} canEdit contractId={contractId} onUpload={onUpload} onRemove={vi.fn()} />;
    const { rerender } = render(o('phong-a'));
    const anh = new File(['a'], 'image.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText(/chụp ảnh hợp đồng/i), { target: { files: [anh] } });
    await screen.findByRole('button', { name: 'Thử lại ảnh chưa tải' });

    rerender(o('phong-b'));
    expect(screen.queryByRole('button', { name: /thử lại/i })).toBeNull();
    // Lỗi vẫn hiện (không giấu), kèm lời chỉ về phòng cũ.
    expect(screen.getByRole('alert').textContent).toMatch(/Đã tải 0\/1 ảnh\. image\.jpg: Mạng chậm.*chọn lại phòng đó để thử lại/);
    expect(onUpload).toHaveBeenCalledTimes(1);

    rerender(o('phong-a'));
    expect(screen.getByRole('alert').textContent).not.toMatch(/chọn lại phòng đó/);
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại ảnh chưa tải' }));
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(2));
    expect(onUpload.mock.calls[1][0]).toMatchObject({ kind: 'LEASE', contractId: 'phong-a', file: anh });
  });

  it('kết quả CHƯA RÕ ở phòng A rồi sang phòng B: câu báo nói rõ nó thuộc phòng đã chọn lúc gửi (danh sách ảnh ở B không phải chỗ cần xem)', async () => {
    const onUpload = vi.fn().mockRejectedValueOnce(new FinancialWorkflowError('Chưa xác nhận được ảnh đã lưu hay chưa.', 'unknown', []));
    const o = (contractId: string) => <DossierImageUploader kind="LEASE" files={[]} canEdit contractId={contractId} onUpload={onUpload} onRemove={vi.fn()} />;
    const { rerender } = render(o('phong-a'));
    fireEvent.change(screen.getByLabelText(/chọn tệp hợp đồng/i), { target: { files: [new File(['a'], 'a.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Chưa xác nhận được ảnh/));
    expect(screen.getByRole('alert').textContent).not.toMatch(/thuộc phòng đã chọn lúc gửi/);

    rerender(o('phong-b'));
    expect(screen.getByRole('alert').textContent).toMatch(/Chưa xác nhận được ảnh.*Thông báo này thuộc phòng đã chọn lúc gửi — chọn lại phòng đó để xem danh sách ảnh/);
    expect(screen.queryByRole('button', { name: /thử lại/i })).toBeNull();
  });

  // Một lượt nhiều ảnh giữ `onUpload` và hợp đồng của LÚC BẮT ĐẦU. Nơi cha ghim toà vào `onUpload`
  // (uploadPinned của useDossierFileMutations), nên đổi phòng giữa lượt thì ảnh còn lại vẫn vào
  // đúng phòng lúc chọn ảnh — không đi bằng hàm của phòng mới (toà mới + hợp đồng cũ).
  it('đổi phòng giữa lượt nhiều ảnh: ảnh còn lại vẫn đi bằng `onUpload` và hợp đồng của lúc bắt đầu, không dùng hàm của phòng mới', async () => {
    let xong: () => void = () => {};
    const phongA = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { xong = resolve; }))
      .mockResolvedValue(undefined);
    const phongB = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<DossierImageUploader kind="CT01" files={[]} canEdit contractId="phong-a" onUpload={phongA} onRemove={vi.fn()} />);
    const a = new File(['a'], 'a.jpg', { type: 'image/jpeg' });
    const b = new File(['b'], 'b.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText(/chọn tệp tờ khai/i), { target: { files: [a, b] } });
    await waitFor(() => expect(phongA).toHaveBeenCalledTimes(1));

    rerender(<DossierImageUploader kind="CT01" files={[]} canEdit contractId="phong-b" onUpload={phongB} onRemove={vi.fn()} />);
    xong();
    await waitFor(() => expect(phongA).toHaveBeenCalledTimes(2));
    expect(phongA.mock.calls[1][0]).toMatchObject({ kind: 'CT01', contractId: 'phong-a', file: b });
    expect(phongB).not.toHaveBeenCalled();
    await waitFor(() => expect((screen.getByRole('button', { name: /chụp ảnh/i }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // Khối hồ sơ hiện khung chờ khi đổi sang phòng ở toà chưa tải dữ liệu ⇒ ô ảnh bị dỡ khỏi màn
  // hình giữa lượt. Vòng gửi vẫn chạy tiếp: ảnh còn lại không được rơi mất, và vẫn đúng hợp đồng cũ.
  it('ô ảnh bị dỡ khỏi màn hình giữa lượt: ảnh còn lại vẫn được gửi, đúng hợp đồng lúc bắt đầu', async () => {
    let xong: () => void = () => {};
    const onUpload = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { xong = resolve; }))
      .mockResolvedValue(undefined);
    const { unmount } = render(<DossierImageUploader kind="CT01" files={[]} canEdit contractId="phong-a" onUpload={onUpload} onRemove={vi.fn()} />);
    const a = new File(['a'], 'a.jpg', { type: 'image/jpeg' });
    const b = new File(['b'], 'b.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText(/chọn tệp tờ khai/i), { target: { files: [a, b] } });
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(1));

    unmount();
    xong();
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(2));
    expect(onUpload.mock.calls[1][0]).toMatchObject({ kind: 'CT01', contractId: 'phong-a', file: b });
  });

  it('kết quả chưa rõ với một ảnh duy nhất, hoặc lỗi do chính tệp: KHÔNG mời thử lại', async () => {
    const onUpload = vi.fn()
      .mockRejectedValueOnce(new FinancialWorkflowError('Chưa xác nhận được ảnh đã lưu hay chưa.', 'unknown', []))
      .mockRejectedValueOnce(new DossierFileRejectedError('Cổng DVC chỉ nhận ảnh JPG hoặc PNG.'));
    render(<DossierImageUploader kind="LEASE" files={[]} canEdit onUpload={onUpload} onRemove={vi.fn()} />);
    const pick = screen.getByLabelText(/chọn tệp hợp đồng/i) as HTMLInputElement;
    fireEvent.change(pick, { target: { files: [new File(['a'], 'a.jpg', { type: 'image/jpeg' })] } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Chưa xác nhận được ảnh/));
    expect(screen.queryByRole('button', { name: /thử lại/i })).toBeNull();

    fireEvent.change(pick, { target: { files: [new File(['w'], 'a.webp', { type: 'image/webp' })] } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Cổng DVC chỉ nhận ảnh JPG hoặc PNG/));
    expect(screen.queryByRole('button', { name: /thử lại/i })).toBeNull();
  });

  it('xóa lại ảnh thành công thì hết lỗi của ảnh đó, ảnh chưa rõ kết quả vẫn bị khóa', async () => {
    const onRemove = vi.fn()
      .mockRejectedValueOnce(new FinancialWorkflowError('Ảnh A chưa xóa.', 'failure', []))
      .mockRejectedValueOnce(new FinancialWorkflowError('Ảnh B chưa rõ kết quả.', 'unknown', []))
      .mockResolvedValue(undefined);
    const show = (ids: string[]) => <DossierImageUploader kind="LEASE" files={ids.map(file)} canEdit onUpload={vi.fn()} onRemove={onRemove} />;
    const view = render(show(['a', 'b']));
    const remove = () => screen.getAllByRole('button', { name: 'Xoá ảnh' }) as HTMLButtonElement[];
    const clickRemove = (i: number) => act(async () => { fireEvent.click(remove()[i]!); });
    await clickRemove(0);
    expect(screen.getByText('Ảnh A chưa xóa.')).toBeTruthy();
    await clickRemove(1);
    expect(screen.getByText('Ảnh B chưa rõ kết quả.')).toBeTruthy();
    await clickRemove(0);
    expect(onRemove.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'a']);
    view.rerender(show(['b']));
    expect(screen.queryByText('Ảnh A chưa xóa.')).toBeNull();
    expect(screen.getByText('Ảnh B chưa rõ kết quả.')).toBeTruthy();
    expect(remove()[0]!.disabled).toBe(true);
  });

  it('hiện thumbnail và xoá được khi có quyền', async () => {
    const onRemove = vi.fn().mockResolvedValue(undefined);
    render(<DossierImageUploader kind="LEASE" files={[file('f1'), file('f2')]} canEdit onUpload={vi.fn()} onRemove={onRemove} />);
    expect(screen.getByText(/2 ảnh/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Xoá ảnh' })[1]);
    await waitFor(() => expect(onRemove).toHaveBeenCalledWith('f2'));
  });

  it('dán ảnh bằng Ctrl+V khi con trỏ đang ở trên khối, bỏ qua tệp không phải ảnh', async () => {
    const onUpload = vi.fn().mockResolvedValue(undefined);
    render(<DossierImageUploader kind="LEASE" files={[]} canEdit contractId="ct1" onUpload={onUpload} onRemove={vi.fn()} />);
    const zone = document.querySelector('[data-dossier-kind="LEASE"]') as HTMLElement;
    const anh = new File(['x'], 'man-hinh.png', { type: 'image/png' });
    // Chưa đưa chuột vào khối: để yên, kẻo nuốt Ctrl+V của ô khác trên trang.
    expect(paste([anh]).defaultPrevented).toBe(false);
    expect(onUpload).not.toHaveBeenCalled();
    fireEvent.mouseEnter(zone);
    expect(zone.getAttribute('data-clipboard-image-paste-active')).toBe('true');
    const ev = paste([anh, new File(['t'], 'ghi-chu.txt', { type: 'text/plain' })]);
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(1));
    expect(onUpload.mock.calls[0][0]).toMatchObject({ kind: 'LEASE', contractId: 'ct1', file: anh });
    fireEvent.mouseLeave(zone);
    expect(zone.getAttribute('data-clipboard-image-paste-active')).toBe('false');
  });

  it('không có quyền thì không nhận dán; có nội dung con thì hiện dưới hàng ảnh', () => {
    const onUpload = vi.fn();
    render(
      <DossierImageUploader kind="LEASE" files={[file('f1')]} canEdit={false} onUpload={onUpload} onRemove={vi.fn()}>
        <p>Hợp đồng ghi đến 14/09/2028</p>
      </DossierImageUploader>,
    );
    const zone = document.querySelector('[data-dossier-kind="LEASE"]') as HTMLElement;
    fireEvent.mouseEnter(zone);
    expect(paste([new File(['x'], 'a.png', { type: 'image/png' })]).defaultPrevented).toBe(false);
    expect(onUpload).not.toHaveBeenCalled();
    expect(screen.getByText(/Hợp đồng ghi đến 14\/09\/2028/)).toBeTruthy();
  });

  it('không có quyền thì chỉ xem', () => {
    render(<DossierImageUploader kind="OWNERSHIP" files={[file('f1')]} canEdit={false} onUpload={vi.fn()} onRemove={vi.fn()} />);
    expect(document.querySelector('input[type=file]')).toBeNull();
    expect(screen.queryByRole('button', { name: /chụp ảnh/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xoá ảnh' })).toBeNull();
    expect(screen.getAllByRole('img')).toHaveLength(1);
  });
});
