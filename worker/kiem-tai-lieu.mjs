import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssistant, generateImage, officeJob } from './lib/hermes-native-assistant.js';
import { zipSync, strToU8 } from 'fflate';
import { createCanvas } from '@napi-rs/canvas';
import PDFDocument from 'pdfkit';

test('XLSX reads named tabs in workbook order and refuses external links', async () => {
  const sheet = n => strToU8('<worksheet><row><c r="A1"><v>'+n+'</v></c></row></worksheet>');
  const parts = {
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Tháng 12" r:id="r2"/><sheet name="Tháng 11" r:id="r1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="r1" Type="a/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Type="a/worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml':sheet(11),'xl/worksheets/sheet2.xml':sheet(12),
  };
  const read = () => officeJob({action:'read'},{format:'xlsx',data:Buffer.from(zipSync(parts))});
  assert.equal((await read()).untrustedText,'[Tháng 12]\n12\n[Tháng 11]\n11');
  parts['xl/_rels/workbook.xml.rels'] = strToU8('<Relationships><Relationship Id="r2" Type="a/worksheet" TargetMode="External" Target="https://example.com"/></Relationships>');
  assert.equal((await read()).status,'unsupported_document');
});
test('mixed PDF preserves its native text, renders scan pages in bounded batches and paginates them', async () => {
  const doc = new PDFDocument(), chunks=[];
  const done = new Promise(resolve => doc.on('end',()=>resolve(Buffer.concat(chunks))));
  doc.on('data',c=>chunks.push(c));
  doc.text('SAMPLE 00120');
  const scan = createCanvas(120,100);
  scan.getContext('2d').fillRect(0,0,50,40);
  for(let i=0;i<4;i++) doc.addPage().image(scan.toBuffer('image/png'),10,10,{width:500});
  doc.end();
  const input = {format:'pdf',data:await done};
  const result = await officeJob({action:'read'},input);
  assert.equal(result.status,'scan_pages');
  assert.match(result.batch[0].layer,/00120/);
  assert.equal(result.batch[0].jpeg,undefined);
  assert.equal(result.nextPage,5);
  assert.ok(result.batch.slice(1).every(p=>p.jpeg.startsWith('/9j/')));
  const last=await officeJob({action:'read',page:5},input);
  assert.equal(last.nextPage,null);
  assert.deepEqual(last.batch.map(x=>x.page),[5]);
});

async function scannedDocument(footer = '') {
  const doc = new PDFDocument({ autoFirstPage: false, size: [160, 130], margin: 0 });
  const chunks = [];
  const bytes = new Promise((resolve, reject) => doc.on('data', c => chunks.push(c))
    .once('end', () => resolve(Buffer.concat(chunks))).once('error', reject));
  const scan = createCanvas(60, 42);
  const ctx = scan.getContext('2d');
  for (let page = 1; page <= 7; page++) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 60, 42);
    ctx.fillStyle = '#164331';
    ctx.fillRect(4, 6, page * 6, 15);
    doc.addPage().image(scan.toBuffer('image/png'), 8, 5, { width: 120 });
  }
  if (footer) doc.fontSize(10).text(footer, 8, 105);
  doc.end();
  return { format: 'pdf', data: await bytes };
}

test('scan-only continuation keeps identical page data and confines the marker to the parent process', async () => {
  const input = await scannedDocument();
  const proof = {};
  const first = await officeJob({ action: 'read' }, input, proof);
  assert.equal(first.status, 'scan_pages');
  assert.equal(first.pageCount, 7);
  assert.equal(first.nextPage, 4);
  assert.equal(proof.verifiedBare, true);
  assert.deepEqual(Object.keys(first).sort(), ['batch', 'nextPage', 'pageCount', 'status']);
  const hint = { knownBarePageCount: first.pageCount };
  const page = { action: 'read', page: first.nextPage };
  const complete = await officeJob(page, input);
  const next = await officeJob(page, input, hint);
  assert.deepEqual(next, complete);
  assert.deepEqual(next.batch.map(p => p.page), [4, 5, 6]);
  assert.ok(next.batch.every(p => p.layer === '\n' && p.jpeg.startsWith('/9j/')));
  const last = await officeJob({ action: 'read', page: next.nextPage }, input, hint);
  assert.equal(last.nextPage, null);
  assert.deepEqual(last.batch.map(p => p.page), [7]);
  assert.equal((await officeJob({ action: 'read', page: 8 }, input, hint)).status, 'unsupported_document');
});

test('short text on a later scanned page prevents the scan-only shortcut for the whole PDF', async () => {
  const input = await scannedDocument('ID 00120');
  const proof = {};
  const first = await officeJob({ action: 'read' }, input, proof);
  assert.equal(first.nextPage, 4);
  assert.notEqual(proof.verifiedBare, true);
  const last = await officeJob({ action: 'read', page: 7 }, input, { knownBarePageCount: 6 });
  assert.equal(last.status, 'scan_pages');
  assert.match(last.batch[0].layer, /ID 00120/);
  assert.ok(last.batch[0].jpeg.startsWith('/9j/'));
});

const rows = [['Tên','Liên hệ','Nội dung'],['Nguyễn Trường','00123','=2+2']];
for (const format of ['xlsx','docx','pdf','csv','txt']) test('round trip ' + format + ' in isolated conversion process', async () => {
  const output = await officeJob({ action: 'create', title: 'Công việc', rows, format });
  assert.equal(output.status,'ready');
  const read = await officeJob({ action: 'read' }, { format, data: output.data });
  assert.equal(read.status,'read');
  assert.match(read.untrustedText,/Nguyễn Trường/);
  assert.match(read.untrustedText,/00123/);
  assert.match(read.untrustedText,format === 'csv' ? /'=2\+2/ : /=2\+2/);
  assert.equal(read.nextOffset,null);
});
test('reject malformed and entity-bearing documents, oversized inputs and unsupported file conversions', async () => {
  const data = Buffer.from(zipSync({ 'word/document.xml': strToU8('<!DOCTYPE d [<!ENTITY x "bad">]><d>&x;</d>') }));
  for (const input of [{ format:'docx',data },{ format:'xlsx',data:Buffer.from('not ZIP') },{ format:'pdf',data:Buffer.from('bad') }])
    assert.equal((await officeJob({ action:'read' },input)).status,'unsupported_document');
  const a = createAssistant({ fetchMedia: async () => new Response('x',{ headers: { 'content-length': 9 * 1024 ** 2 } }) });
  const e = {}, s = {}, file = a.remember(e,s,{ title:'x.pdf',href:'https://f.zdn.vn/a' });
  assert.equal((await a.run(e,s,{ action:'read',ref:file.ref },() => true)).status,'file_too_large');
});
test('local report chart is a real PNG with declared dimensions', async () => {
  const result = await officeJob({ action:'card', title:'Kết quả kiểm nhà', rows:[['Hoàn thành',10],['Đang xử lý',4]] });
  assert.equal(result.status,'ready');
  assert.equal(result.data.toString('ascii',1,4),'PNG');
  assert.equal(result.data.readUInt32BE(16),result.width);
  assert.equal(result.data.readUInt32BE(20),result.height);
});
test('AI images use a fixed destination and validated PNGs, no calls when unconfigured', async () => {
  assert.equal((await generateImage('x',{ key:'' })).status,'image_not_configured');
  const png = createCanvas(1024,1024).toBuffer('image/png');
  const output = await generateImage('Vườn cây',{ key:'fixture',model:'gpt-image-1.5',request:async (url,opts) => {
    assert.equal(url,'https://api.openai.com/v1/images/generations');
    assert.equal(JSON.parse(opts.body).prompt,'Vườn cây');
    assert.equal(opts.redirect,'error');
    return Response.json({ data:[{ b64_json:png.toString('base64') }] });
  } });
  assert.equal(output.status,'ready');
  assert.equal(output.width,1024);
});
