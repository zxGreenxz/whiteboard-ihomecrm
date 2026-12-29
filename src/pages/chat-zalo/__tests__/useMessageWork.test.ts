// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZaloConversation, ZaloMessage } from '@/components/chat-zalo/types';

const work = vi.hoisted(() => ({ react: vi.fn(), recall: vi.fn(), remove: vi.fn(), resend: vi.fn(), text: vi.fn(), media: vi.fn(), sticker: vi.fn(), typing: vi.fn() }));
vi.mock('@/hooks/useZaloChat', () => ({
  useReactMessage: () => ({ mutate: work.react }), useRecallMessage: () => ({ mutateAsync: work.recall }), useSendZaloMessage: () => ({ mutateAsync: work.text }),
}));
vi.mock('@/hooks/chat-zalo/useZaloConversationActions', () => ({ useDeleteMessageForMe: () => ({ mutateAsync: work.remove }), useThreadPresence: () => ({ sendTyping: work.typing }) }));
vi.mock('@/hooks/chat-zalo/useResendZaloMessages', () => ({ useResendZaloMessages: () => ({ mutateAsync: work.resend, isPending: false }) }));
vi.mock('@/hooks/chat-zalo/useZaloMedia', () => ({ useSendZaloMedia: () => ({ mutateAsync: work.media }), useSendZaloSticker: () => ({ mutate: work.sticker }) }));
import { useChatSender, useMessageWork } from '../useMessageWork';

const message = (id: string) => ({ id, dir: 'out', tick: 'failed' }) as ZaloMessage;
const ask = { onShare: vi.fn(), onMessagePhone: vi.fn() };
beforeEach(() => { Object.values(work).forEach(call => call.mockReset()); });

describe('việc với từng tin', () => {
  it('bấm thu hồi hai lần liền chỉ gửi một yêu cầu; việc hỏng thì bấm lại được', async () => {
    let fail = (_reason: Error) => {};
    work.recall.mockImplementationOnce(() => new Promise((_done, reject) => { fail = reject; })).mockResolvedValue(undefined);
    const { result } = renderHook(() => useMessageWork('hoa', ask));
    const recall = () => result.current.handlers.onRecall?.([message('m1')]);
    recall(); recall();
    expect(work.recall).toHaveBeenCalledTimes(1); expect(work.recall).toHaveBeenCalledWith({ messageIds: ['m1'], conversationId: 'hoa' });
    await act(async () => fail(new Error('mất mạng')));
    recall();
    expect(work.recall).toHaveBeenCalledTimes(2);
  });

  it('gửi lại tin chưa rõ khách đã nhận chưa: hỏi trước, đồng ý mới gửi', async () => {
    work.resend.mockResolvedValueOnce('unsure').mockResolvedValueOnce('sent');
    const { result } = renderHook(() => useMessageWork('hoa', ask));
    await act(async () => result.current.handlers.onResend?.([message('m1')]));
    expect(result.current.doubt.open).toBe(true); expect(work.resend.mock.calls[0]?.[0]).not.toHaveProperty('sure');
    await act(async () => result.current.doubt.confirm());
    expect(work.resend).toHaveBeenLastCalledWith({ conversationId: 'hoa', messages: [message('m1')], sure: true });
    expect(result.current.doubt.open).toBe(false);
  });
});

describe('gửi vào cuộc chat', () => {
  it('chỉ được xem thì không có gì để gửi', () => {
    expect(renderHook(() => useChatSender(false)).result.current).toBeUndefined();
  });

  it('gửi vào cuộc chat ghi trong lời gọi; cuộc chat không còn nick thì báo thay vì gửi nhầm', async () => {
    const { result, rerender } = renderHook(() => useChatSender(true));
    const sender = result.current!;
    rerender(); expect(result.current).toBe(sender);
    const photo = new File(['x'], 'a.png');
    await sender.files({ id: 'hoa', accountId: 'a' } as ZaloConversation, 'image', [photo], 'Dạ đây ạ');
    expect(work.media).toHaveBeenCalledWith({ conversationId: 'hoa', accountId: 'a', kind: 'image', attachments: [{ file: photo }], caption: 'Dạ đây ạ' });
    await expect(sender.files({ id: 'cu', accountId: null } as ZaloConversation, 'image', [photo], '')).rejects.toThrow('không còn nick');
    expect(work.media).toHaveBeenCalledTimes(1);
  });
});
