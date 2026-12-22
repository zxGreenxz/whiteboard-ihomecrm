// Đóng extensions/tam-tru thành gói cài tải từ web: public/downloads/ihome-tam-tru.zip.
// manifest.json nằm ngay gốc gói: giải nén xong chọn thư mục đó là Chrome nhận.
// Ngày trong gói cố định nên cùng mã nguồn luôn ra cùng một tệp.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import PizZip from 'pizzip';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const source = resolve(root, 'extensions/tam-tru');
const output = resolve(root, 'public/downloads/ihome-tam-tru.zip');
const date = new Date(2026, 0, 1);

const files = readdirSync(source, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => relative(source, resolve(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  .filter((name) => !name.startsWith('test/') && !name.endsWith('.md'))
  .sort();

const zip = new PizZip();
for (const name of files) {
  const bytes = readFileSync(resolve(source, name));
  // Checkout Windows có thể đổi LF thành CRLF; gói luôn giữ LF như trong Git.
  const content = /\.(js|json|css)$/.test(name) ? Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n')) : bytes;
  zip.file(name, content, { date, createFolders: false });
}
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }));
console.log(`${relative(root, output)}: ${files.length} tệp, bản ${JSON.parse(zip.file('manifest.json').asText()).version}`);
