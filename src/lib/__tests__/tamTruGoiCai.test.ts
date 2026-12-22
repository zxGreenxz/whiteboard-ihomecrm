// Gói cài tải từ web phải đúng bằng mã nguồn extension: extension nạp tay nên máy
// nhân viên chạy đúng thứ nằm trong gói, gói cũ là CRM không nhận ra extension.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import PizZip from 'pizzip';
import { describe, expect, it } from 'vitest';
import { TAM_TRU_EXT_BAN, TAM_TRU_EXT_GOI_CAI } from '../tamTruBridge';

const NGUON = resolve(process.cwd(), 'extensions/tam-tru');
const goi = new PizZip(readFileSync(resolve(process.cwd(), `public${TAM_TRU_EXT_GOI_CAI}`)));
const tepTrongGoi = Object.values(goi.files).filter(f => !f.dir).map(f => f.name).sort();
const manifest = JSON.parse(goi.file('manifest.json')?.asText() ?? '{}');

describe('gói cài extension iHome Tạm trú', () => {
  it('có đủ tệp nguồn, bỏ thư mục test và tài liệu', () => {
    const nguon = readdirSync(NGUON, { recursive: true, withFileTypes: true })
      .filter(e => e.isFile())
      .map(e => resolve(e.parentPath, e.name).slice(NGUON.length + 1).replace(/\\/g, '/'))
      .filter(ten => !ten.startsWith('test/') && !ten.endsWith('.md')).sort();
    expect(tepTrongGoi).toEqual(nguon);
  });

  it.each(tepTrongGoi)('%s trùng mã nguồn', (ten) => {
    const trongGoi = Buffer.from(goi.file(ten)?.asUint8Array() ?? []);
    const nguon = readFileSync(resolve(NGUON, ten));
    if (/\.(js|json|css)$/.test(ten)) expect(trongGoi.toString('utf8')).toBe(nguon.toString('utf8').replace(/\r\n/g, '\n'));
    else expect(trongGoi.equals(nguon)).toBe(true);
  });

  it('đúng số bản hiện trên nút tải và chạy trên địa chỉ CRM hiện hành', () => {
    expect(manifest.version).toBe(TAM_TRU_EXT_BAN);
    expect(manifest.externally_connectable.matches).toContain('https://chillhome.io.vn/*');
    expect(manifest.content_scripts[0].matches).toContain('https://chillhome.io.vn/*');
  });
});
