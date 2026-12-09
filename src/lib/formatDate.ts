import { format } from "date-fns";

/**
 * Ở tệp riêng, không gộp lại vào `utils.ts`: `utils.ts` (có `cn`) nằm trong chunk entry, nên một
 * import `date-fns` ở đó kéo bộ định dạng và locale en-US (khoảng 15 kB) vào lần tải đầu, dù không
 * màn nào của entry định dạng ngày.
 */
export function formatDate(date: string | Date, formatStr: string = "dd/MM/yyyy"): string {
  return format(new Date(date), formatStr);
}
