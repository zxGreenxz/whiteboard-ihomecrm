/** Dạng rút gọn dùng trên các thẻ và dòng số tiền ở điện thoại. */
export function compactAmount(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "tỷ";
  if (a >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "tr";
  if (a >= 1e3) return (n / 1e3).toFixed(0) + "k";
  return n.toLocaleString("vi-VN");
}

const handoverCurrency = new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" });

export function formatHandoverAmount(amount: number | null | undefined): string {
  return handoverCurrency.format(amount || 0);
}
