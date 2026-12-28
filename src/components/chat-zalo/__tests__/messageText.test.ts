import { describe, expect, it } from 'vitest';
import { captionOf, clock, contactPhone, fileBadge, fileName, fileSize, mentionNames, messageSummary, plainLabel, segmentText } from '../messageText';
import type { ZaloCard, ZaloMessage } from '../types';

const flat = (text: string, options?: Parameters<typeof segmentText>[1]) =>
  segmentText(text, options).map(segment => [segment.kind, segment.pieces.map(piece => piece.hit ? `«${piece.text}»` : piece.text).join('')]);
const card = (values: Partial<ZaloCard>): ZaloCard => ({ kind: 'contact', title: null, description: null, href: null, thumb: null, ...values });

describe('tách chữ của tin', () => {
  it('link bấm được, dấu câu sau link vẫn là của câu', () => {
    const segments = segmentText('Anh xem https://ihome.vn/phong?a=1, còn 2 phòng (www.zalo.me).');
    expect(segments.filter(segment => segment.kind === 'link').map(segment => segment.href)).toEqual(['https://ihome.vn/phong?a=1', 'https://www.zalo.me']);
    expect(segments.map(segment => segment.pieces.map(piece => piece.text).join('')).join('')).toBe('Anh xem https://ihome.vn/phong?a=1, còn 2 phòng (www.zalo.me).');
  });

  it('nhận tên miền viết trần, bỏ qua email và chữ dính liền', () => {
    expect(flat('zalo.me/0900000302 hoặc ihome.vn')).toEqual([['link', 'zalo.me/0900000302'], ['text', ' hoặc '], ['link', 'ihome.vn']]);
    expect(flat('thư tới an@gmail.com nhé')).toEqual([['text', 'thư tới an@gmail.com nhé']]);
    expect(flat('giá 4.500.000 đ, phòng.app thì không')).toEqual([['text', 'giá 4.500.000 đ, phòng.app thì không']]);
  });

  it('giữ ngoặc đóng khi link có ngoặc mở', () => {
    expect(segmentText('https://vi.wikipedia.org/wiki/A_(B)').map(segment => segment.href)).toEqual(['https://vi.wikipedia.org/wiki/A_(B)']);
  });

  it('gõ không dấu vẫn tô đúng chữ có dấu, kể cả trong link', () => {
    expect(flat('Phòng có máy lạnh, phong thuỷ tốt', { term: 'phong' })).toEqual([['text', '«Phòng» có máy lạnh, «phong» thuỷ tốt']]);
    expect(flat('xem ihome.vn', { term: 'ihome' })).toEqual([['text', 'xem '], ['link', '«ihome».vn']]);
    // Chữ gõ kiểu tách dấu: phần dấu đứng sau vẫn đi cùng chữ được tô.
    expect(flat('Tiền'.normalize('NFD'), { term: 'tien' })).toEqual([['text', `«${'Tiền'.normalize('NFD')}»`]]);
    expect(flat('abc', { term: '  ' })).toEqual([['text', 'abc']]);
  });

  it('tô lời nhắc tên, tên dài thắng tên ngắn, không nhận nhầm chữ dài hơn', () => {
    const names = mentionNames({ 1: { name: 'An' }, 2: { name: 'An Phát' }, 3: {} });
    expect(names).toEqual(['An Phát', 'Tất cả', 'All', 'An']);
    expect(flat('@An Phát ơi, @An xem giúp @Anh nhé @Tất cả', { names })).toEqual([
      ['mention', '@An Phát'], ['text', ' ơi, '], ['mention', '@An'], ['text', ' xem giúp @Anh nhé '], ['mention', '@Tất cả'],
    ]);
  });
});

describe('gọi tên một tin', () => {
  it.each<[ZaloMessage, string]>([
    [{ text: 'Chiều nay có ai qua sửa không em?' }, 'Chiều nay có ai qua sửa không em?'],
    [{ type: 'image', text: '[Hình ảnh]' }, 'Ảnh'],
    [{ type: 'image', text: 'Vòi nước bị rò' }, 'Vòi nước bị rò'],
    [{ type: 'video', text: '[Video]', mediaMeta: { duration: 12_000 } }, 'Video 0:12'],
    [{ type: 'voice', text: '[Tin nhắn thoại]', mediaMeta: { duration_ms: 74_000 } }, 'Tin thoại 1:14'],
    [{ type: 'file', text: '[Tệp đính kèm]', mediaMeta: { filename: 'Hop-dong.pdf' } }, 'Hop-dong.pdf'],
    [{ type: 'sticker', text: '[Sticker]' }, 'Sticker'],
    [{ text: '[Danh thiếp] Anh Nam', card: card({ title: 'Anh Nam' }) }, 'Danh thiếp Anh Nam'],
    [{ text: 'x', card: card({ kind: 'link', title: null, href: 'https://www.ihome.vn/a' }) }, 'ihome.vn'],
    [{ text: '[Vị trí]' }, 'Vị trí'],
    [{}, 'Tin nhắn'],
  ])('%o là «%s»', (message, expected) => { expect(messageSummary(message)).toBe(expected); });

  it('chùm ảnh thì nói số ảnh, có chú thích thì nói chú thích', () => {
    const photos: ZaloMessage[] = [{ type: 'image', text: '[Hình ảnh]' }, { type: 'image' }];
    expect(messageSummary(photos[0]!, photos)).toBe('2 ảnh');
    expect(messageSummary(photos[0]!, [...photos, { type: 'image', text: 'Phòng 302' }])).toBe('Phòng 302');
  });

  it('chú thích là chữ người gửi, không phải nhãn máy ghi hay tên tệp', () => {
    expect(captionOf({ type: 'image', text: '[Hình ảnh]' })).toBe('');
    expect(captionOf({ type: 'file', text: 'a.pdf', label: 'a.pdf' })).toBe('');
    expect(captionOf({ type: 'file', text: 'Hợp đồng của chị', mediaMeta: { filename: 'a.pdf' } })).toBe('Hợp đồng của chị');
    expect(plainLabel('[Hình ảnh]')).toBe('Hình ảnh');
    expect(plainLabel('[302] còn trống')).toBe('[302] còn trống');
  });
});

describe('chi tiết tệp và danh thiếp', () => {
  it('độ dài, dung lượng, loại tệp', () => {
    expect([clock(undefined), clock(400), clock(14_200), clock(3_725_000)]).toEqual(['', '0:01', '0:14', '62:05']);
    expect([fileSize(undefined), fileSize(900), fileSize(820 * 1024), fileSize(1.25 * 1024 * 1024)]).toEqual(['', '1 KB', '820 KB', '1,3 MB']);
    expect(['Bảng giá.XLSX', 'a.pdf', 'don.docx', 'x.zip', 'khong-duoi'].map(name => fileBadge(name).text)).toEqual(['XLS', 'PDF', 'DOC', 'ZIP', 'TỆP']);
    expect(fileName({ type: 'file', text: 'Tệp của khách.pdf', label: 'Tệp của khách.pdf' })).toBe('Tệp của khách.pdf');
  });

  it.each([
    ['{"caption":"x","phone":"84900000302","gUid":"1"}', '0900000302'],
    ['{"phone":"0900 000 302"', '0900000302'],
    ['Số điện thoại 0900000302', '0900000302'],
    ['{"gUid":"84900000302123"}', ''],
    ['Không có số', ''],
  ])('số trong mô tả danh thiếp %s', (description, expected) => { expect(contactPhone(card({ description }))).toBe(expected); });
});
