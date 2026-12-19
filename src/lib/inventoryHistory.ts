import { fetchAllRows, type PagedQueryBuilder } from "@/lib/supabaseFetchAll";

/** Giữ nguyên lỗi quyền/kết nối và thông báo riêng khi phản hồi thiếu danh sách. */
export async function inventoryHistory<T>(label: string, page: PagedQueryBuilder): Promise<T[]> {
  const rows = await fetchAllRows<T>(async (from, to) => {
    const result = await page(from, to);
    if (!result.error && !Array.isArray(result.data)) {
      throw new TypeError(`Chưa xác nhận được ${label}. Tải lại để kiểm tra.`);
    }
    return result;
  }, { label });
  if (!rows) throw new Error(`Không thể tải ${label}.`);
  return rows;
}
