import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import { saleRoomPatchSchema } from '@/lib/saleRoomOperations';
import { roomPhotoCount } from '@/lib/roomMedia';

const albumSchema = z.object({
  name: z.string().trim().min(1).max(80),
  images: z.array(z.string()),
});
const snapshotSchema = z.object({
  room_id: z.string().guid(),
  revision: z.string().regex(/^[a-f0-9]{32}$/),
  albums: z.array(albumSchema).min(1),
});
export type SaleAlbum = z.infer<typeof albumSchema>;
export type AlbumSnapshot = z.infer<typeof snapshotSchema>;

export function checkAlbums(albums: SaleAlbum[], previous: SaleAlbum[]) {
  const names = new Set<string>();
  for (const [i, album] of albums.entries()) {
    const name = album.name.trim();
    if (!name || name.length > 80) return `Nhập tên cho bộ ảnh thứ ${i + 1} (tối đa 80 ký tự).`;
    if (names.has(name.toLowerCase())) return `Tên “${name}” đã được sử dụng. Hãy chọn tên khác.`;
    names.add(name.toLowerCase());
    if (!album.images.length) return `Thêm ảnh vào “${name}” hoặc bỏ bộ trống trước khi lưu.`;
    if (!saleRoomPatchSchema.safeParse({ images: album.images }).success)
      return `Kiểm tra lại “${name}”. Mỗi bộ nhận tối đa 50 tệp hợp lệ.`;
  }
  const active = albums[0];
  if (!active) return 'Cần có một bộ ảnh mặc định.';
  if (JSON.stringify(active.images) !== JSON.stringify(previous[0]?.images)) {
    if (!roomPhotoCount(active.images)) return 'Bộ mặc định cần ít nhất một ảnh.';
    if (active.images.length > 12) return 'Zalo nhận tối đa 12 tệp. Hãy giảm số tệp hoặc chọn bộ mặc định khác.';
  }
  return '';
}

export async function roomSaleAlbums(organizationId: string, roomId: string, write?: { revision: string; albums: SaleAlbum[] }) {
  const scope = { p_organization_id: organizationId, p_room_id: roomId };
  const { data, error } = write
    ? await supabase.rpc('save_room_sale_albums_v1', { ...scope, p_expected_revision: write.revision, p_albums: write.albums })
    : await supabase.rpc('get_room_sale_albums_v1', scope);
  if (error) throw error;
  const result = snapshotSchema.parse(data);
  if (result.room_id !== roomId || (write && JSON.stringify(result.albums) !== JSON.stringify(write.albums)))
    throw new Error('Chưa đối chiếu được bộ ảnh vừa lưu.');
  return result;
}
