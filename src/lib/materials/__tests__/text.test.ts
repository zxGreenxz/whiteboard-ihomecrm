import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { foldMaterialText, splitVoucherTitle } from '../text';

it('gấp chữ trùng hàm SQL với chữ dựng sẵn, tổ hợp và khoảng trắng', async () => {
  const sql = readFileSync('supabase/migrations/20261021132433_hermes_write_name_resolve_v1.sql', 'utf8');
  const fold = sql.match(/CREATE OR REPLACE FUNCTION public\.hermes_name_fold_v1\([\s\S]*?\$fn\$;/)?.[0];
  if (!fold) throw new Error('Không đọc được hàm gấp chữ SQL.');
  const db = new PGlite();
  try {
    await db.exec(fold);
    for (const input of [null, '', '  Vòi   NƯỚC\tĐà Nẵng  ', 'ĐÈN bán nguyệt', 'a\n\tb', 'Vòi nước'.normalize('NFD')]) {
      const result = await db.query<{ value: string }>('SELECT public.hermes_name_fold_v1($1) value', [input]);
      expect(foldMaterialText(input), JSON.stringify(input)).toBe(result.rows[0]?.value);
    }
  } finally {
    await db.close();
  }
}, 30_000);

it('giữ số lượng và đơn vị khi bỏ mã phòng giữa hai món', () => {
  const place = { buildingCode: '12AB', roomName: 'G03', typeNames: ['Mua vật tư nước'] };
  expect(splitVoucherTitle('mua 5 bộ nhấn xả bồn cầu G03-12AB + băng keo lụa', place)).toEqual([
    { text: 'nhấn xả bồn cầu', quantity: 5, unit: 'bộ' },
    { text: 'băng keo lụa', quantity: null, unit: null },
  ]);
});
