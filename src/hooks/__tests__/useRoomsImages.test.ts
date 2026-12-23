import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ select: [] as string[] }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options, useMutation: vi.fn(), useQueryClient: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => {
  const b: Record<string, unknown> = {};
  for (const step of ['is', 'eq', 'order', 'range']) b[step] = () => b;
  b.select = (columns: string) => { h.select.push(columns); return b; };
  b.then = (done: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null, count: 0 }).then(done);
  return b;
} } }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'u1' }) }));
import { useRooms, useRoomsWithImages } from '../useRooms';

type Query = { queryKey: unknown[]; queryFn: () => Promise<unknown> };
const columnsOf = async (query: unknown) => {
  h.select = [];
  await (query as Query).queryFn();
  return h.select[0].replace(/\s+/g, '');
};

describe('ảnh phòng không đi kèm danh sách phòng', () => {
  it('danh sách nhẹ có mọi cột của bảng rooms trừ images', async () => {
    const types = readFileSync('src/integrations/supabase/types.ts', 'utf8');
    const row = /\n {6}rooms: \{\s+Row: \{([\s\S]*?)\n {8}\}/.exec(types)![1];
    const columns = [...row.matchAll(/^\s+(\w+)\??:/gm)].map(match => match[1]);
    expect(columns).toContain('images');
    const light = await columnsOf(useRooms());
    // Thêm cột vào bảng rooms mà quên danh sách nhẹ thì đỏ ở đây.
    expect(light.replace(/,building:.*/, '').split(',').sort()).toEqual(columns.filter(column => column !== 'images').sort());
  });

  it('bản có ảnh lấy đủ cột, khoá riêng dưới cùng tiền tố ["rooms"]', async () => {
    expect(await columnsOf(useRoomsWithImages('b1'))).toMatch(/^\*,/);
    expect((useRoomsWithImages('b1') as unknown as Query).queryKey).toEqual(['rooms', 'building', 'b1', 'images']);
    expect((useRoomsWithImages() as unknown as Query).queryKey).toEqual(['rooms', 'images']);
    expect((useRooms('b1') as unknown as Query).queryKey).toEqual(['rooms', 'building', 'b1']);
    expect((useRooms() as unknown as Query).queryKey).toEqual(['rooms']);
  });

  it('màn nào GHI rooms.images từ danh sách thì phải đọc bản có ảnh', () => {
    // Đọc bản nhẹ rồi lưu lại là ghi images rỗng: mất sạch ảnh phòng.
    const users = readdirSync('src', { recursive: true, encoding: 'utf8' }).map(path => `src/${path.replace(/\\/g, '/')}`)
      .filter(path => path.endsWith('.tsx') && !path.includes('__tests__') && /useRoomsWithImages\(/.test(readFileSync(path, 'utf8'))).sort();
    expect(users).toEqual(['src/components/sale-phong/SaleImagesTab.tsx', 'src/components/sale-phong/mobile/MobileSaleInfo.tsx']);
    for (const path of users) expect(readFileSync(path, 'utf8'), path).not.toMatch(/\buseRooms\(/);
  }, 30_000); // đọc cả nghìn tệp: máy bận thì quá 5 giây mặc định
});
