import { describe, expect, it } from 'vitest';
import { NICK_TONE, nickSummary } from '../nickSummary';
import type { ZaloAccount } from '../types';

const nick = (id: string, status: ZaloAccount['status'] = 'connected'): ZaloAccount => ({ id, name: id, kind: 'personal', status });

describe('nickSummary', () => {
  it.each([
    ['đủ nick', [nick('a'), nick('b')], ['a', 'b'], false, '2 nick đang nối', NICK_TONE.ok],
    ['một nick rớt', [nick('a'), nick('b', 'error')], ['a', 'b'], false, '1/2 nick đang nối', NICK_TONE.warn],
    ['đang ẩn bớt nick', [nick('a'), nick('b')], ['a'], false, 'Đang xem 1/2 nick', NICK_TONE.ok],
    ['nick đã ngắt không tính', [nick('a'), nick('b', 'disconnected')], ['a', 'b'], false, '1 nick đang nối', NICK_TONE.ok],
    ['chương trình giữ phiên dừng', [nick('a'), nick('b')], ['a', 'b'], true, 'Mất kết nối', NICK_TONE.bad],
    ['chưa có nick', [], [], false, 'Chưa nối nick nào', NICK_TONE.bad],
  ] as const)('%s', (_name, accounts, selected, offline, text, color) => {
    expect(nickSummary(accounts, selected, offline)).toEqual({ text, color });
  });
});
