/** Trả về bộ chọn mới, không thay đổi bộ chọn đang được React hiển thị. */
export function toggleSetItem<T>(items: ReadonlySet<T>, item: T): Set<T> {
  const next = new Set(items);
  if (next.has(item)) next.delete(item);
  else next.add(item);
  return next;
}
