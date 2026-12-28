// «Lưu về máy» cho ảnh, video, tệp trong cuộc chat. iPhone lưu ảnh qua bảng chia sẻ, máy khác tải thẳng về; máy chủ Zalo
// không cho lấy ảnh thì mở ảnh ra trang riêng để người dùng tự lưu.
import { toast } from 'sonner';
import { createSignedUrlFromStored, openStoredFile } from '@/lib/storage';
import { linkMediaAnToan } from '@/lib/zaloContent';
import { fetchMedia, PER_SHARE, readDevice, saveToDownloads, savingWay, shareFiles } from '@/pages/phong-trong/sale-link/photoFiles';
import type { ZaloMessage } from './types';

const WAIT_FOR_TAP_MS = 20_000;

const openAlone = (url: string | undefined, noun: string) =>
  toast.error(`Chưa lưu được ${noun} về máy.`, {
    description: `Mở ra trang riêng rồi nhấn giữ vào ${noun} để lưu.`,
    duration: WAIT_FOR_TAP_MS,
    action: url ? { label: `Mở ${noun}`, onClick: () => { window.open(url, '_blank', 'noopener,noreferrer'); } } : undefined,
  });

/** Bảng chia sẻ của iPhone chỉ mở ngay trong cú bấm. Lấy ảnh lâu thì cú bấm đầu hết hiệu lực, phải mời bấm thêm một lần. */
async function handOver(files: File[], url: string | undefined, noun: string, tapped = false): Promise<void> {
  const rest = files.slice(PER_SHARE);
  const outcome = await shareFiles(files.slice(0, PER_SHARE));
  const again = (left: File[], text: string) => toast(text, {
    duration: WAIT_FOR_TAP_MS, action: { label: 'Lưu', onClick: () => { void handOver(left, url, noun, true); } },
  });
  if (outcome === 'refused') {
    if (tapped) openAlone(url, noun);
    else again(files, `Đã lấy xong ${noun}. Bấm Lưu để cất vào máy.`);
  } else if (outcome === 'done' && rest.length) again(rest, `Còn ${rest.length} ảnh nữa.`);
}

/** Lưu ảnh, video của một tin (hoặc cả chùm ảnh). Tệp thì mở bản gốc để trình duyệt tải. */
export async function saveMessages(messages: readonly ZaloMessage[]): Promise<void> {
  const first = messages[0];
  if (!first) return;
  if (first.type === 'file') { await openStoredFile(first.localUrl || first.mediaUrl || ''); return; }
  const noun = first.type === 'video' ? 'video' : 'ảnh';
  const urls = (await Promise.all(messages.map(message => createSignedUrlFromStored(message.localUrl || message.mediaUrl || ''))))
    .map(linkMediaAnToan);
  const way = savingWay(readDevice());
  if (way === 'hold') { openAlone(urls[0], noun); return; }
  const stamp = (first.createdAt ?? new Date().toISOString()).slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const files: File[] = [];
  let missing: string | undefined;
  await Promise.all(urls.map(async (url, index) => {
    try {
      if (!url) throw new Error('Tin không có đường dẫn tệp');
      files.push(await fetchMedia(url, `zalo-${stamp}${urls.length > 1 ? `-${index + 1}` : ''}`, undefined, 'no-referrer'));
    } catch { missing ??= url; /* tấm không lấy được: mời mở ra trang riêng ở cuối hàm */ }
  }));
  if (files.length) {
    if (way === 'share') await handOver(files, urls[0], noun);
    else {
      await saveToDownloads(files);
      toast.success(files.length > 1 ? `Đã lưu ${files.length} ảnh về máy.` : `Đã lưu ${noun} về máy.`);
    }
  }
  if (files.length < urls.length) openAlone(missing, noun);
}
