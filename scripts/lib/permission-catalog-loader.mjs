import { join } from 'node:path';

/** Keep the Vite importer in the current worktree, never inside node_modules. */
export function permissionLoaderPath(repoRoot) {
  return join(repoRoot, '.tmp-permission-catalog', '__perm-keys.mts');
}

/**
 * Khoá quyền của trang ĐÃ GỠ khỏi web mà permission_definitions vẫn còn giữ.
 *
 * Trang mất thì hộp phân quyền không được chào mời quyền của nó nữa, nhưng tắt khoá trong
 * database là việc của một migration riêng. Trong lúc chờ, khoá phải KHAI từng cái ở đây kèm
 * lý do: gate chỉ bỏ qua đúng các khoá này, mọi khoá thiếu nhãn khác vẫn đỏ như cũ. Khi
 * migration tắt khoá xong thì gate nhắc xoá dòng khai.
 */
const TRANG_KHACH_HEN_DA_GO =
  'trang Khách hẹn gỡ khỏi web 22/12/2026; khoá còn bật trong permission_definitions tới khi có migration tắt riêng; bot Hermes đã tắt 23/12/2026';
export const KHOA_CUA_TRANG_DA_GO = Object.freeze(Object.fromEntries(
  ['view', 'create', 'edit', 'delete', 'convert', 'export'].map((action) => [`leads.${action}`, TRANG_KHACH_HEN_DA_GO]),
));

/**
 * So khoá của database với nhãn trên web, tách riêng khoá của trang đã gỡ.
 * `daGoMaConNhan`: vừa khai đã gỡ vừa còn nhãn — hai nơi nói ngược nhau, phải sửa một.
 */
export function soKhoaQuyen(dbKeys, feKeys, daGo = KHOA_CUA_TRANG_DA_GO) {
  const db = new Set(dbKeys);
  const fe = new Set(feKeys);
  const khai = new Set(Object.keys(daGo));
  return {
    thieuNhan: [...db].filter((k) => !fe.has(k) && !khai.has(k)).sort(),
    nhanMoCoi: [...fe].filter((k) => !db.has(k)).sort(),
    daGoConTrongDb: [...khai].filter((k) => db.has(k) && !fe.has(k)).sort(),
    daGoMaConNhan: [...khai].filter((k) => fe.has(k)).sort(),
    khaiThua: [...khai].filter((k) => !db.has(k)).sort(),
  };
}
