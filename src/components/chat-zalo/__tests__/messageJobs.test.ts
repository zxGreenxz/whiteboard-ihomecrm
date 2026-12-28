import { expect, it, vi } from 'vitest';
import { messageJobs, type MessageHandlers, type MessageJobs } from '../messageJobs';
import type { ZaloMessage } from '../types';

const all = { onReact: vi.fn(), onReply: vi.fn(), onShare: vi.fn(), onRecall: vi.fn(), onDelete: vi.fn(), onResend: vi.fn() } satisfies MessageHandlers;
const names = (jobs: MessageJobs | null) => jobs && Object.entries(jobs).filter(([, value]) => Boolean(value)).map(([key]) => key).sort();
const text = (values: Partial<ZaloMessage>): ZaloMessage => ({ id: 'm1', dir: 'in', text: 'Chào em', tick: 'sent', ...values });

it.each<[string, ZaloMessage[], string[] | null]>([
  ['tin khách', [text({})], ['copy', 'onDelete', 'onReact', 'onReply', 'onShare']],
  ['tin của mình', [text({ dir: 'out' })], ['copy', 'onDelete', 'onReact', 'onRecall', 'onReply', 'onShare']],
  ['tin chưa gửi được', [text({ dir: 'out', tick: 'failed' })], ['copy', 'onDelete', 'onResend', 'onShare']],
  ['tin vừa bấm gửi, CRM chưa ghi', [text({ id: undefined, dir: 'out', tick: 'pending' })], ['copy']],
  ['tin còn chờ gửi', [text({ dir: 'out', tick: 'pending' })], ['copy', 'onShare']],
  ['chùm ảnh còn một tấm chờ gửi', [text({ id: 'a', dir: 'out', type: 'image', text: undefined, mediaUrl: 'a' }), text({ id: 'b', dir: 'out', type: 'image', text: undefined, mediaUrl: 'b', tick: 'pending' })], ['onShare', 'save']],
  ['ảnh không chú thích', [text({ type: 'image', text: '[Hình ảnh]', mediaUrl: 'a' })], ['onDelete', 'onReact', 'onReply', 'onShare', 'save']],
  ['sticker', [text({ type: 'sticker', text: '[Sticker]', mediaUrl: 'a' })], ['onDelete', 'onReact', 'onReply']],
  ['sticker còn chờ gửi', [text({ type: 'sticker', text: '[Sticker]', dir: 'out', tick: 'pending' })], null],
  ['dòng thông báo', [text({ type: 'sys' })], null],
])('%s', (_name, messages, expected) => { expect(names(messageJobs(messages, all))).toEqual(expected); });

it('chỉ xem thì còn chép chữ và lưu về máy, không có cả hai thì không mở menu', () => {
  expect(names(messageJobs([text({})], {}))).toEqual(['copy']);
  expect(names(messageJobs([text({ type: 'video', text: '[Video]', mediaUrl: 'v' })], {}))).toEqual(['save']);
  expect(messageJobs([text({ type: 'voice', text: '[Tin nhắn thoại]', mediaUrl: 'v' })], {})).toBeNull();
});

it('một ảnh trong chùm hỏng thì cả chùm được gửi lại, không cho thu hồi', () => {
  const photo = (id: string, tick: ZaloMessage['tick']) => text({ id, dir: 'out', type: 'image', text: '[Hình ảnh]', mediaUrl: id, tick });
  expect(names(messageJobs([photo('a', 'sent'), photo('b', 'failed')], all))).toEqual(['onDelete', 'onResend', 'onShare', 'save']);
});

it('chép chữ: chú thích của ảnh, nội dung thẻ kèm đường link', () => {
  expect(messageJobs([text({ type: 'image', text: '[Hình ảnh]' }), text({ type: 'image', text: 'Phòng 302' })], {})?.copy).toBe('Phòng 302');
  expect(messageJobs([text({ card: { kind: 'link', title: 'Phòng trống', description: 'Cập nhật hôm nay', href: 'https://ihome.vn', thumb: null } })], {})?.copy)
    .toBe('Phòng trống\nCập nhật hôm nay\nhttps://ihome.vn');
  expect(messageJobs([text({ card: { kind: 'contact', title: 'Anh Nam', description: '{"phone":"84900000302"}', href: null, thumb: null } })], {})?.copy).toBe('Anh Nam');
});
