import { vnTodayISO } from './vnDate';

export interface MeterReadingOrder {
  id: string;
  reading_date: string;
  created_at: string;
}

/** Chỉ số lập trước kỳ mang ngày cuối tháng, nhưng có thể đã được thay bằng số chốt khi trả phòng. */
export function pickLatestReading<T extends MeterReadingOrder>(rows: readonly T[]): T | undefined {
  let latest: { row: T; day: string; time: number; micros: number } | undefined;

  for (const row of rows) {
    const created = new Date(row.created_at);
    const createdDay = vnTodayISO(created);
    const day = row.reading_date < createdDay ? row.reading_date : createdDay;
    const time = created.getTime();
    // JavaScript Date chỉ giữ đến mili giây; timestamptz giữ thêm ba chữ số.
    const micros = Number((row.created_at.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0'));
    const order = latest ? (
      day.localeCompare(latest.day)
      || time - latest.time
      || micros - latest.micros
      || row.id.localeCompare(latest.row.id)
    ) : 1;

    if (order > 0) latest = { row, day, time, micros };
  }

  return latest?.row;
}
