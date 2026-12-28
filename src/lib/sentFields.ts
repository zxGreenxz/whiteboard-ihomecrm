// So nội dung đang gửi với dòng đọc lại trên máy chủ, dùng khi gửi lại đúng mã cũ sau một lần mất phản hồi.

/** Hai cột máy chủ tự đặt (trigger BEFORE INSERT), khác nội dung người dùng nhập. */
const SERVER_OWNED: readonly string[] = ['user_id', 'organization_id'];
/** Khoá của object jsonb được xếp lại vì máy chủ không giữ thứ tự; ô bỏ trống (`undefined`) và `null` là một. */
const canonical = (value: unknown): string => JSON.stringify(value ?? null, (_key, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);

export function sentFieldsMatch(saved: object, sent: object): boolean {
  const row = saved as Record<string, unknown>;
  return Object.entries(sent).every(([key, value]) => SERVER_OWNED.includes(key) || canonical(row[key]) === canonical(value));
}

/**
 * Mã này từng được gửi với nội dung khác (`prints`: dấu vân tay của MỌI lần đã gửi, gồm lần này) mà dòng trên máy chủ không
 * khớp nội dung đang gửi: một lần trước đã ghi, phần sửa sau đó chưa được lưu. Chưa sửa gì thì không so, để chỗ máy chủ
 * chuẩn hoá khác đi không thành báo nhầm.
 */
export function savedBeforeEdit(saved: object, sent: object, prints: readonly string[]): boolean {
  return new Set(prints).size > 1 && !sentFieldsMatch(saved, sent);
}
