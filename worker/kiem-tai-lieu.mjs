import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssistant, generateImage, officeJob } from './lib/hermes-native-assistant.js';
import { zipSync, strToU8 } from 'fflate';
import { createCanvas } from '@napi-rs/canvas';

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
