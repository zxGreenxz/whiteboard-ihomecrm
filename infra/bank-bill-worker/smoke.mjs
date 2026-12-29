// Input is a synthetic PNG sent over stdin. Never use an actual receipt for this test.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isolate } from './run.mjs';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const bytes = Buffer.concat(chunks);
const expected = { amount:'1345000', day:'2026-12-10' };
const proof = await isolate(bytes, expected);
assert.equal(proof?.at, expected.day + 'T15:03:24');
assert.equal(proof.tail,'4567');
assert.equal(proof.payerTag, createHash('sha256').update('NGUYEN VAN AN').digest('hex'));
assert.equal(proof.accountTag, createHash('sha256').update('MB:000001234567').digest('hex'));
assert.equal(proof.photo, createHash('sha256').update(bytes).digest('hex'));
assert.equal(await isolate(bytes,{...expected,amount:'1345001'}),null);
assert.equal(await isolate(Buffer.from('unsupported image'),expected),null);
console.log('OCR verified with synthetic input');
