// Pure document conversion, run in a bounded worker. No disk paths or URLs from chat.
import { zipSync, strToU8 } from 'fflate';
import { fileURLToPath } from 'node:url';

const assert = ok => { if (!ok) throw new Error('invalid_document'); };
const xml = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const tag = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = entries => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  entries.map(([type, path], i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + office + '/' + type + '" Target="' + path + '"/>').join('') + '</Relationships>';
function archive(main, files, types) {
  const parts = { ...files, '_rels/.rels': rels([['officeDocument', main]]),
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      Object.entries(types).map(([path, type]) => '<Override PartName="/' + path + '" ContentType="application/vnd.openxmlformats-officedocument.' + type + '+xml"/>').join('') + '</Types>' };
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(tag + v)]))));
}
function column(i) {
  let s = '';
  for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s;
  return s;
}
function excel(rows) {
  const width = Math.max(...rows.map(r => r.length));
  const cols = Array.from({ length: width }, (_, i) => {
    const size = Math.min(55, Math.max(12, ...rows.map(r => String(r[i] ?? '').length + 3)));
    return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + size + '" customWidth="1"/>';
  }).join('');
  const data = rows.map((r, i) => '<row r="' + (i + 1) + '">' + r.map((v, j) => {
    const start = '<c r="' + column(j) + (i + 1) + '" s="' + (i ? 0 : 1) + '"';
    return typeof v === 'number' ? start + '><v>' + v + '</v></c>' :
      start + ' t="inlineStr"><is><t xml:space="preserve">' + xml(v) + '</t></is></c>';
  }).join('') + '</row>').join('');
  const ns = ' xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  return archive('xl/workbook.xml', {
    'xl/workbook.xml': '<workbook' + ns + ' xmlns:r="' + office + '"><sheets><sheet name="Dữ liệu" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': rels([['worksheet', 'worksheets/sheet1.xml'], ['styles', 'styles.xml']]),
    'xl/styles.xml': '<styleSheet' + ns + '><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF105D61"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet' + ns + '><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' +
      cols + '</cols><sheetData>' + data + '</sheetData><autoFilter ref="A1:' + column(width - 1) + rows.length + '"/></worksheet>',
  }, { 'xl/workbook.xml': 'spreadsheetml.sheet.main', 'xl/worksheets/sheet1.xml': 'spreadsheetml.worksheet', 'xl/styles.xml': 'spreadsheetml.styles' });
}
function word(title, lines, rows) {
  const p = (s, header = false) => '<w:p><w:r>' + (header ? '<w:rPr><w:b/><w:color w:val="105D61"/><w:sz w:val="30"/></w:rPr>' : '') +
    String(s).split('\n').map(t => '<w:t xml:space="preserve">' + xml(t) + '</w:t>').join('<w:br/>') + '</w:r></w:p>';
  const width = Math.max(1, ...rows.map(row => row.length));
  const table = rows.length ? '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>' +
    '<w:gridCol/>'.repeat(width) + '</w:tblGrid>' + rows.map((r, i) => '<w:tr>' +
    Array.from({length: width}, (_, j) => '<w:tc><w:tcPr><w:shd w:fill="' + (!i ? 'B9E1DF' : i % 2 ? 'F2F7F7' : 'FFFFFF') +
      '"/></w:tcPr>' + p(r[j] ?? '') + '</w:tc>').join('') + '</w:tr>').join('') + '</w:tbl>' : '';
  return archive('word/document.xml', { 'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    p(title, true) + lines.map(line => p(line)).join('') + table + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>' },
  { 'word/document.xml': 'wordprocessingml.document.main' });
}
async function pdf(title, lines, rows) {
  const { default: PDF } = await import('pdfkit');
  const doc = new PDF({ size: 'A4', margin: 44, info: { Title: title } });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk)).once('end', () => resolve(Buffer.concat(chunks))).once('error', reject);
  });
  const font = weight => fileURLToPath(new URL('../fonts/BeVietnamPro-' + weight + '.ttf', import.meta.url));
  doc.font(font('Bold')).fontSize(19).fillColor('#105d61').text(title).moveDown(0.6);
  doc.font(font('Regular')).fontSize(10.5).fillColor('#172d39');
  for (const line of lines) doc.text(line, { paragraphGap: 6, lineGap: 2 });
  if (rows.length) {
    const n = Math.max(...rows.map(row => row.length));
    if (n > 8 || rows.some(r => r.some(v => String(v).length > 200))) {
      for (const row of rows) doc.text(row.join('  |  '), { paragraphGap: 6 });
    } else {
      const width = (doc.page.width - 88) / n;
      doc.fontSize(9);
      for (const [i, row] of rows.entries()) {
        const h = Math.max(...row.map(v => doc.heightOfString(String(v), { width: width - 10 }))) + 14;
        if (doc.y + h > doc.page.height - 46) doc.addPage();
        const y = doc.y;
        doc.rect(44, y, width * n, h).fill(i ? i % 2 ? '#eff6f7' : '#ffffff' : '#105d61');
        doc.fillColor(i ? '#172d39' : 'white');
        row.forEach((v, j) => doc.text(String(v), 49 + j * width, y + 6, { width: width - 10 }));
        doc.x = 44; doc.y = y + h;
      }
    }
  }
  doc.end();
  return done;
}
const cell = value => Number.isFinite(value) || (typeof value === 'string' && value.length <= 32000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value));
export async function render({ format, title, text = '', rows = [] }) {
  assert(typeof title === 'string' && title.trim() && title.length <= 120 && cell(title) && typeof text === 'string' &&
    text.length <= 120000 && Array.isArray(rows) && rows.length <= 2000 && rows.every(r =>
      Array.isArray(r) && r.length && r.length <= 64 && r.every(cell)) && (text.trim() || rows.length));
  const lines = text ? text.split(/\r?\n/) : [];
  assert(lines.length <= 3000 && lines.every(cell));
  if (format === 'xlsx') return excel([...lines.map(s => [s]), ...rows]);
  if (format === 'docx') return word(title, lines, rows);
  if (format === 'pdf') return pdf(title, lines, rows);
  if (format === 'txt') return Buffer.from([...lines, ...rows.map(r => r.join('\t'))].join('\n'));
  if (format === 'csv') return Buffer.from('\ufeff' + [...lines.map(s => [s]), ...rows].map(r => r.map(v =>
    '"' + (typeof v === 'string' && /^[\s]*[=+\-@]/u.test(v) ? "'" : '') + String(v).replaceAll('"', '""') + '"').join(',')).join('\r\n'));
  throw new Error('invalid_format');
}
