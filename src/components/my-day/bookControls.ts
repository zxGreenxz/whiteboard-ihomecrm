import type { Book } from "@/lib/workBook";
export interface Controls {
  org: string;
  book: Book;
  me: string;
  save: (action: string, data: Record<string, unknown>, confirm?: string) => void;
  run: (message: string, fn: () => Promise<unknown>) => void;
  reload: () => void;
}
export const box = "min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm";
export const btn =
  "inline-flex min-h-11 items-center justify-center rounded-xl border border-teal-200 bg-white px-3 py-2 text-sm font-semibold text-teal-800 disabled:opacity-50";
export const primary =
  "min-h-12 w-full rounded-xl bg-teal-800 px-3 py-2 font-semibold text-white disabled:opacity-40";
export const input =
  "mt-1 block min-h-12 w-full min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900";
export const muted = "text-sm leading-relaxed text-slate-600";
