import type { SyncTable } from "@/lib/realtime/syncTables";

/**
 * Kiểu dùng chung cho descriptor realtime, tách ra để 5 module domain khai được
 * mà không import ngược vào hub (vòng import).
 */
export interface SyncEntry {
  table: SyncTable;
  /** Prefix query key sẽ invalidate khi bảng đổi. */
  keys: readonly (readonly unknown[])[];
}
