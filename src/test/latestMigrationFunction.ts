import { readFileSync, readdirSync } from 'node:fs';

/** Thân đang có hiệu lực của một hàm: định nghĩa trong tệp migration MỚI NHẤT có hàm đó. Đọc tệp cố định thì người sửa hàm bằng
 *  tệp mới không bao giờ bị phép so bắt. */
export function latestMigrationFunction(name: string): string {
  const opening = `create or replace function ${name}(`.toLowerCase();
  for (const file of readdirSync('supabase/migrations').filter((entry) => entry.endsWith('.sql')).sort().reverse()) {
    const sql = readFileSync(`supabase/migrations/${file}`, 'utf8').replace(/\r\n/g, '\n');
    const from = sql.toLowerCase().lastIndexOf(opening);
    // Vá thân bằng pg_get_functiondef + EXECUTE thì tệp không chứa định nghĩa mới: báo lỗi, đừng lặng lẽ trả thân cũ.
    if (from < 0 && sql.includes('pg_get_functiondef') && sql.includes(name)) throw new Error(`${file}: vá ${name} bằng pg_get_functiondef, phép so này không đọc được`);
    if (from < 0) continue;
    const body = /\bas\s+(\$\w*\$)[\s\S]*?\1[^;]*;/i.exec(sql.slice(from));
    if (!body) throw new Error(`${file}: không đọc được thân ${name}`);
    return sql.slice(from, from + body.index + body[0].length);
  }
  throw new Error(`Không có migration nào định nghĩa ${name}`);
}
