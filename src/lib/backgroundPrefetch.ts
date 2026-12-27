/** Chỉ áp dụng khi tải nền. Điều hướng, thao tác trực tiếp và refetch dữ liệu đang xem vẫn chạy. */
export function allowBackgroundPrefetch(): boolean {
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return false;
  if (typeof navigator === "undefined") return true;
  const { connection } = navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  };
  return !connection?.saveData && connection?.effectiveType !== "slow-2g" && connection?.effectiveType !== "2g";
}
