// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const io = vi.hoisted(() => ({ sign: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { storage: { from: vi.fn() } } }));
vi.mock('@/lib/signedUrlBatcher', () => ({ createSignedUrlBatched: io.sign }));
const oldImage = 'https://tryymsxyyckgbrmmvozx.supabase.co/storage/v1/object/public/income-expense-attachments/u/old.png';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_APP_ENV', 'test');
  vi.stubEnv('VITE_SUPABASE_URL', 'https://hzulujxgonszuleqticb.supabase.co');
  io.sign.mockReset().mockResolvedValue('https://hzulujxgonszuleqticb.supabase.co/missing-file');
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('chỉ ký ảnh phiếu gần vùng nhìn, bấm xem vẫn mở đúng danh sách', async () => {
  vi.stubEnv('VITE_APP_ENV', 'production');
  let enter!: (el: Element) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
      enter = target => callback([{ target, isIntersecting: true }]);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const { UtilityReceiptThumb } = await import('@/components/thu-tien/UtilityReceiptThumb');
  const client = new QueryClient();
  const open = vi.fn();
  const images = [oldImage, oldImage.replace('old.png', 'other.png')];
  const thumb = (attachments: string[]) =>
    <QueryClientProvider client={client}><UtilityReceiptThumb attachments={attachments} onView={open} /></QueryClientProvider>;
  const view = render(thumb(images));
  expect(io.sign).not.toHaveBeenCalled();
  act(() => enter(view.container.querySelector('[data-receipt-placeholder]')!));
  expect((await screen.findByRole('img')).getAttribute('loading')).toBe('eager');
  expect(io.sign).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button'));
  expect(open).toHaveBeenCalledWith(images);
  view.rerender(thumb([images[1]]));
  expect(screen.queryByRole('img')).toBeNull();
  expect(io.sign).toHaveBeenCalledTimes(1);
  client.clear();
});

it('trình duyệt không hỗ trợ theo dõi vùng nhìn vẫn xem được ảnh phiếu', async () => {
  vi.stubEnv('VITE_APP_ENV', 'production');
  vi.stubGlobal('IntersectionObserver', undefined);
  const { UtilityReceiptThumb } = await import('@/components/thu-tien/UtilityReceiptThumb');
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><UtilityReceiptThumb attachments={[oldImage]} onView={vi.fn()} /></QueryClientProvider>);
  expect(await screen.findByRole('img', { name: 'Ảnh phiếu chi' })).toBeTruthy();
  expect(io.sign).toHaveBeenCalledTimes(1);
  client.clear();
});

it.each(['income-expense-attachments', 'payment-receipts', 'job-attachments', 'customer-images', 'customer-id-cards', 'meter-images', 'residence-docs', 'document-templates', 'ui-references'])('thử ký lại %s, không dùng URL public hỏng làm ảnh', async bucket => {
  vi.stubEnv('VITE_APP_ENV', 'production');
  const { StorageImage } = await import('../storage-image');
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  io.sign.mockResolvedValueOnce(null).mockResolvedValueOnce('https://kho.test/signed/proof.png');
  render(<QueryClientProvider client={client}><StorageImage value={oldImage.replace('income-expense-attachments', bucket)} alt="Biên nhận" /></QueryClientProvider>);
  const img = await screen.findByRole('img', { name: 'Biên nhận' });
  expect(img.getAttribute('src')).toBe('https://kho.test/signed/proof.png');
  expect(io.sign).toHaveBeenCalledTimes(2);
  client.clear();
});

it('ảnh lỗi sau khi ký được cấp lại URL một lần, báo lỗi khi vẫn hỏng và đổi được ảnh', async () => {
  vi.stubEnv('VITE_APP_ENV', 'production');
  const { StorageImage } = await import('../storage-image');
  const client = new QueryClient();
  const onError = vi.fn();
  const photo = (value: string) => <QueryClientProvider client={client}>
    <StorageImage value={value} onError={onError} alt="Ảnh công việc" />
  </QueryClientProvider>;
  io.sign.mockResolvedValueOnce('https://kho.test/expired').mockResolvedValueOnce('https://kho.test/new');
  const view = render(photo(oldImage));
  fireEvent.error(await screen.findByAltText('Ảnh công việc'));
  await vi.waitFor(() => expect(screen.getByAltText('Ảnh công việc').getAttribute('src')).toBe('https://kho.test/new'));
  fireEvent.error(screen.getByAltText('Ảnh công việc'));
  expect(await screen.findByRole('img', { name: /Không tải được ảnh/ })).toBeTruthy();
  expect(onError).toHaveBeenCalledTimes(2);
  expect(io.sign).toHaveBeenCalledTimes(2);
  view.rerender(photo('blob:other'));
  expect(screen.getByAltText('Ảnh công việc').getAttribute('src')).toBe('blob:other');
  client.clear();
});

it('PDF viết hoa kèm tham số bị từ chối ký có thông báo và nút thử lại', async () => {
  vi.stubEnv('VITE_APP_ENV', 'production');
  const { AttachmentLightbox } = await import('../attachment-lightbox');
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  io.sign.mockResolvedValue(null);
  render(<QueryClientProvider client={client}><AttachmentLightbox attachments={[oldImage.replace('.png', '.PDF?v=2')]} index={0} onIndexChange={vi.fn()} /></QueryClientProvider>);
  const retry = await screen.findByRole('button', { name: /Thử lại/ });
  expect(document.querySelector('iframe')).toBeNull();
  io.sign.mockResolvedValue('https://kho.test/ok.pdf');
  fireEvent.click(retry);
  expect((await screen.findByTitle('Tệp PDF đính kèm')).getAttribute('src')).toBe('https://kho.test/ok.pdf');
  client.clear();
});

it('mở tệp riêng trong tab không có opener và đóng tab trắng nếu ký thất bại', async () => {
  vi.stubEnv('VITE_APP_ENV', 'production');
  const { openStoredFile } = await import('@/lib/storage');
  const tab = { opener: window, document: document.implementation.createHTMLDocument(), location: { replace: vi.fn() }, close: vi.fn() };
  const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
  try {
    io.sign.mockResolvedValueOnce('https://kho.test/ok.pdf').mockResolvedValueOnce(null);
    await openStoredFile(oldImage);
    expect(open).toHaveBeenCalledWith('', '_blank');
    expect(tab.opener).toBeNull();
    expect(tab.document.querySelector('meta[name=referrer]')?.getAttribute('content')).toBe('no-referrer');
    expect(tab.location.replace).toHaveBeenCalledWith('https://kho.test/ok.pdf');
    await openStoredFile(oldImage);
    expect(tab.close).toHaveBeenCalledOnce();
    expect(tab.location.replace).toHaveBeenCalledOnce();
  } finally { open.mockRestore(); }
});

it('ký bị từ chối thì báo không xem được, không gửi ảnh tới đường dẫn công khai', async () => {
  vi.stubEnv('VITE_APP_ENV', 'production');
  const { StorageImage } = await import('../storage-image');
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  io.sign.mockResolvedValue(null);
  render(<QueryClientProvider client={client}><StorageImage value={oldImage} alt="Xác nhận" /></QueryClientProvider>);
  expect(await screen.findByRole('img', { name: /Không tải được ảnh/ })).toBeTruthy();
  expect(document.querySelector('img')).toBeNull();
  expect(io.sign).toHaveBeenCalledTimes(2);
  client.clear();
});

it('ảnh clone có trạng thái TEST rõ ràng, không gửi URL vào img hay gọi ký', async () => {
  const { StorageImage } = await import('../storage-image');
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><StorageImage value={oldImage} alt="Chứng từ" /></QueryClientProvider>);
  expect(screen.getByText(/không có.*TEST/i)).toBeTruthy();
  expect(document.querySelector('img')).toBeNull();
  expect(io.sign).not.toHaveBeenCalled();
  client.clear();
});

it('PDF clone hiển thị thông báo TEST thay vì iframe trống hoặc tải production', async () => {
  const { AttachmentLightbox } = await import('../attachment-lightbox');
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><AttachmentLightbox attachments={[oldImage.replace('.png', '.pdf')]} index={0} onIndexChange={() => {}} /></QueryClientProvider>);
  expect(screen.getByText(/không có.*TEST/i)).toBeTruthy();
  expect(document.querySelector('iframe')).toBeNull();
  expect(io.sign).not.toHaveBeenCalled();
  client.clear();
});

it('avatar clone không đưa production URL vào bộ tải ảnh của Radix', async () => {
  const { Avatar, AvatarImage, AvatarFallback } = await import('../avatar');
  const imageSource = vi.spyOn(window.HTMLImageElement.prototype, 'src', 'set');
  render(<Avatar><AvatarImage src={oldImage.replace('income-expense-attachments', 'avatars')} alt="Nhân viên" /><AvatarFallback>NV</AvatarFallback></Avatar>);
  expect(imageSource.mock.calls.some(([url]) => String(url).includes('tryymsxyyckgbrmmvozx'))).toBe(false);
  imageSource.mockRestore();
});

it('mở file clone không tạo cửa sổ hay điều hướng đến production', async () => {
  const { openStoredFile } = await import('@/lib/storage');
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  await openStoredFile(oldImage);
  expect(open).not.toHaveBeenCalled();
  open.mockRestore();
});
