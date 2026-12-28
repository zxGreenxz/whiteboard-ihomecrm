// @vitest-environment jsdom
// Dựng thật khung chat và dòng tin: tìm trong cuộc chat, và lượt gửi xong muộn khi đã sang cuộc chat khác.
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ChatThread from '../ChatThread';
import { createChatDrafts } from '../chatDrafts';
import type { ZaloConversation, ZaloMessage } from '../types';

vi.mock('@/hooks/chat-zalo/useZaloCrmProfile', () => ({ useZaloCrmSummary: () => ({ data: undefined }) }));
vi.mock('@/hooks/chat-zalo/useSignedMediaUrl', () => ({ useSignedMediaUrl: () => null }));
vi.mock('@/hooks/chat-zalo/useZaloMedia', () => ({
  ZaloMediaSendError: class extends Error {}, MAX_ALBUM: 12, MAX_MEDIA_BYTES: 1, useStickerSearch: () => ({ mutate: vi.fn(), isPending: false }),
}));

const say = (id: string, text: string): ZaloMessage => ({ id, dir: 'in', text, createdAt: '2026-12-28T05:00:00Z', time: '12:00' });
const chat = (id: string, ...messages: ZaloMessage[]) => ({
  id, name: `Khách ${id}`, accountId: 'nick', phone: '', initials: id, tone: 'emerald', profile: { kind: 'unknown' }, messages, isGroup: false, isSalePartner: false,
}) as unknown as ZaloConversation;
const hoa = chat('hoa', say('1', 'Chị gửi tiền phòng rồi nhé'), say('2', 'Dạ em cảm ơn chị'));
const minh = chat('minh', say('3', 'Tiền phòng tháng này bao nhiêu em'));
const loaded = { data: [], status: 'success', fetchStatus: 'idle', isLoading: false, isError: false, error: null, refetch: vi.fn() } as const;
const drafts = createChatDrafts();
const sender = { text: vi.fn(), files: vi.fn(), voice: vi.fn(), sticker: vi.fn(), typing: vi.fn() };

/** Như ở trang thật: đang tìm hay không là do trang giữ, mở cuộc chat khác thì thôi tìm. */
function Page() {
  const [conv, setConv] = useState(hoa);
  const [searching, setSearching] = useState(false);
  return (
    <>
      <button type="button" onClick={() => { setConv(minh); setSearching(false); }}>Sang anh Minh</button>
      <ChatThread
        conv={conv} messagesQuery={loaded} unreadAtOpen={0} drafts={drafts} sender={sender} actions={{}} covered={false}
        onBack={vi.fn()} onProfile={vi.fn()} searching={searching} onSearching={setSearching}
      />
    </>
  );
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const find = (text: string) => fireEvent.change(screen.getByLabelText('Tìm trong cuộc chat'), { target: { value: text } });
const marks = () => [...document.querySelectorAll('mark')].map(mark => mark.textContent);

beforeEach(() => { Element.prototype.scrollTo = vi.fn(); Element.prototype.scrollIntoView = vi.fn(); });
afterEach(cleanup);

it('máy tính: thanh tìm mở ra đóng vào được nhiều lần, ô soạn vẫn nguyên', () => {
  const warned = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  render(<Page />);
  fireEvent.change(screen.getByLabelText('Nội dung tin nhắn'), { target: { value: 'Dạ' } });
  for (const close of ['Đóng tìm', 'Tìm tin', 'Đóng tìm']) {
    press('Tìm tin'); expect(screen.getAllByRole('search')).toHaveLength(1);
    find('tien phong'); expect(marks()).toEqual(['tiền phòng']);
    press(close); expect(screen.queryByRole('search')).toBeNull(); expect(marks()).toEqual([]);
  }
  expect(screen.getByLabelText<HTMLTextAreaElement>('Nội dung tin nhắn').value).toBe('Dạ');
  expect(warned.mock.calls.flat().join(' ')).not.toContain('same key');
  warned.mockRestore();
});

it('sang cuộc chat khác thì chữ đang tìm không tô theo sang', () => {
  render(<Page />);
  press('Tìm tin'); find('tien phong'); expect(marks()).toEqual(['tiền phòng']);
  press('Sang anh Minh');
  expect(screen.getByText('Tiền phòng tháng này bao nhiêu em')).toBeTruthy(); expect(marks()).toEqual([]);
  press('Tìm tin'); expect(marks()).toEqual([]);
});

it('gửi xong muộn thì chỉ cuộc chat đã gửi về tin mới nhất, cuộc đang đọc đứng yên', async () => {
  let arrived = () => {};
  sender.files.mockReturnValueOnce(new Promise<void>(resolve => { arrived = resolve; }));
  drafts.update('hoa', { text: 'Dạ em gửi', files: [{ file: new File(['x'], 'bang-gia.pdf') }], kind: 'file', reply: { messageId: '1', quote: { name: 'Khách hoa', text: 'Chị gửi tiền phòng rồi nhé' } } });
  render(<Page />);
  const talk = () => screen.getByRole('log');
  talk().scrollTop = -500; press('Gửi'); expect(talk().scrollTop).toBe(0);
  press('Sang anh Minh'); talk().scrollTop = -500;
  // Tệp tới nơi rồi chữ trả lời mới đi tiếp, lúc này người dùng đang đọc cuộc chat khác.
  await act(async () => arrived());
  expect(sender.text).toHaveBeenCalledWith(hoa, expect.objectContaining({ body: 'Dạ em gửi' }));
  expect(talk().scrollTop).toBe(-500);
});
