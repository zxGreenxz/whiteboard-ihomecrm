import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createAssistant, validOperation } from '../lib/hermes-native-assistant.js';

test('document references belong to one active DM, expire, and prevent arbitrary URLs, paths and external destinations', async () => {
  let clock = 0, hits = 0;
  const a = createAssistant({ convert: async (_, input) => ({ status:'read', untrustedText: input.data.toString() }), now: () => clock, fetchMedia: async () => { hits++; return new Response('abc'); } });
  const entry = {}, source = {}, current = () => true;
  const file = { title:'mau.txt',href:'https://f.zdn.vn/a' };
  assert.equal(a.remember(entry,source,{ ...file,href:'http://127.0.0.1/a' }),null);
  assert.equal(a.remember(entry,source,{ ...file,title:'bad.exe' }),null);
  const { ref } = a.remember(entry,source,file);
  const op = { action:'read',ref };
  for (const bad of [{ ...op, to:'200' },{ ...op, path:'/x' },{ ...op, format:'txt' },{ ...op,offset:-1 }])
    assert.equal(validOperation(bad),false);
  for (const pair of [[{},source],[entry,{}]]) assert.equal((await a.run(...pair,op,current)).status,'file_expired');
  assert.equal(hits,0);
  assert.equal((await a.run(entry,source,op,current)).untrustedText,'abc');
  clock = 900001;
  assert.equal((await a.run(entry,source,op,current)).status,'file_expired');
  assert.equal(hits,1);
});
