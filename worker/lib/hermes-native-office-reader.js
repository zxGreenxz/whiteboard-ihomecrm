import { unzipSync, strFromU8 } from 'fflate';
import { SaxesParser } from 'saxes';

const assert = ok => { if (!ok) throw new Error('unsupported_document'); };
function unpack(bytes, format) {
  let count = 0, size = 0;
  const seen = new Set();
  return unzipSync(bytes, { filter: file => {
    assert(++count <= 1500 && !seen.has(file.name) && !file.name.includes('..') && !file.name.includes('\\'));
    seen.add(file.name);
    if (!(format === 'docx' ? file.name === 'word/document.xml' : /^xl\/(sharedStrings|workbook|worksheets\/sheet\d+)\.xml$/.test(file.name))) return false;
    size += file.originalSize;
    assert(size <= 12 * 1024 ** 2 && file.originalSize > 0);
    return true;
  } });
}
function parse(bytes, open, text, close) {
  assert(bytes);
  const parser = new SaxesParser();
  const tag = node => node.name.split(':').at(-1);
  let depth = 0;
  parser.on('doctype', () => assert(false));
  parser.on('opentag', node => { assert(++depth < 96); open(tag(node), node.attributes); });
  parser.on('text', text); parser.on('cdata', text);
  parser.on('closetag', node => { depth--; close(tag(node)); });
  parser.write(strFromU8(bytes)).close();
}
function readExcel(parts) {
  const shared = [], rows = [];
  let value = '', inside = false, row, index, type;
  if (parts['xl/sharedStrings.xml']) {
    parse(parts['xl/sharedStrings.xml'], name => {
      if (name === 'si') value = '';
      if (name === 't') inside = true;
    }, t => { if (inside) value += t; }, name => {
      if (name === 't') inside = false;
      if (name === 'si') { assert(shared.length < 100000); shared.push(value); }
    });
  }
  const sheets = Object.keys(parts).filter(k => k.startsWith('xl/worksheets/')).sort((a,b) => a.localeCompare(b, 'en', { numeric: true }));
  assert(sheets.length && sheets.length <= 64 && parts['xl/workbook.xml']);
  let total = 0;
  for (const path of sheets) {
    if (sheets.length > 1) rows.push(['[' + path.slice(14,-4) + ']']);
    parse(parts[path], (name, attrs) => {
      if (name === 'row') row = [];
      if (name === 'c') {
        assert(row);
        const col = /^([A-Z]{1,3})\d+$/.exec(attrs.r ?? '')?.[1];
        index = col ? [...col].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
        assert(index >= row.length && index < 256);
        value = ''; type = attrs.t;
      }
      if (name === 'v' || name === 't') inside = true;
    }, t => { if (inside) value += t; }, name => {
      if (name === 'v' || name === 't') inside = false;
      if (name === 'c') {
        if (type === 's') { assert(/^\d+$/.test(value) && shared[Number(value)] !== undefined); value = shared[Number(value)]; }
        total += value.length + index - row.length + 1;
        assert(total <= 500000);
        while (row.length < index) row.push('');
        row.push(value);
      }
      if (name === 'row') { assert(row && rows.length < 20000); if (row.length) rows.push(row); row = null; }
    });
  }
  return { rows, text: rows.map(r => r.join('\t')).join('\n'), note: 'Giá trị lưu trong ô, chưa tính lại công thức. Ngày tháng có thể là số Excel.' };
}
async function readPdf(bytes) {
  assert(Buffer.from(bytes.subarray(0,5)).toString() === '%PDF-');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const job = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, disableFontFace: true,
    stopAtErrors: true, useWorkerFetch: false, isOffscreenCanvasSupported: false, verbosity: 0 });
  try {
    const pdf = await job.promise;
    assert(pdf.numPages <= 150);
    let text = '';
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      text += content.items.map(v => (v.str ?? '') + (v.hasEOL ? '\n' : '')).join('') + '\n';
      page.cleanup();
      assert(text.length <= 500000);
    }
    return { text, note: 'Chỉ lớp chữ của PDF. Không có OCR cho trang quét.' };
  } finally { await job.destroy(); }
}
function csv(text) {
  const rows = [];
  let row = [], quoted = false, s = '';
  const sep = text.split('\n', 1)[0].includes(';') && !text.split('\n', 1)[0].includes(',') ? ';' : ',';
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n';
    if (c === '"') {
      if (quoted && text[i+1] === '"') { s += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (c === sep || c === '\n')) {
      assert(row.length < 256 && rows.length < 20000);
      row.push(s.replace(/\r$/, '')); s = '';
      if (c === '\n') { if (i < text.length || row.length > 1 || row[0]) rows.push(row); row = []; }
    } else s += c;
  }
  assert(!quoted);
  return rows;
}
export async function extract(format, bytes) {
  let result;
  if (format === 'pdf') result = await readPdf(bytes);
  else if (format === 'txt' || format === 'csv') {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    result = { text, ...(format === 'csv' ? { rows: csv(text) } : {}) };
  } else {
    const parts = unpack(bytes, format);
    if (format === 'xlsx') result = readExcel(parts);
    else {
      assert(format === 'docx');
      let text = '', inside = false;
      parse(parts['word/document.xml'], name => {
        if (name === 't') inside = true;
        if (name === 'tab') text += '\t';
        if (name === 'br') text += '\n';
      }, s => { if (inside) text += s; }, name => {
        if (name === 't') inside = false;
        if (name === 'p') text += '\n';
      });
      result = { text, note: 'Nội dung văn bản chính của Word.' };
    }
  }
  assert(result.text.trim() && result.text.length <= 500000 && !result.text.includes('\0'));
  return result;
}
