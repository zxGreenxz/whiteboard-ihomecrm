import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter, once } from 'node:events';
import { configEnvironment, connectPipes, isolated, verifiedHeader } from './private_bridge.mjs';

const server = 'host.example.invalid';
const config = 'hostname ' + server + '\nuser test\nport 2200\n';
const quoted = value => String.fromCharCode(96) + value + String.fromCharCode(96);
const record = '# VPS iHomeCRM (NAT)\n**SSH**: ' + quoted(server + ':2200') +
  ' user ' + quoted('test') + ' password ' + quoted('synthetic-fixture');

test('the local alias must match all three documented fields before starting SSH', () => {
  assert.deepEqual(JSON.parse(verifiedHeader(config, record)), [server, 2200, 'test', 'synthetic-fixture']);
  for (const part of [server, '2200', 'test']) {
    assert.throws(() => verifiedHeader(config.replace(part, 'wrong'), record));
  }
  assert.throws(() => verifiedHeader(config, ''));
  assert.deepEqual(isolated({ TEMP: 'tmp', NODE_OPTIONS: 'bogus', GH_TOKEN: 'fixture', PATH: 'untrusted' }),
    { TEMP: 'tmp' });
});

test('only the Windows OpenSSH configuration check receives ProgramData', () => {
  const source = { SystemRoot: 'system', ProgramData: 'common data', TEMP: 'tmp',
    PATH: 'untrusted', NODE_OPTIONS: 'untrusted', GH_TOKEN: 'fixture', PYTHONPATH: 'untrusted' };
  const worker = isolated(source);
  assert.deepEqual(configEnvironment(source), { SystemRoot: 'system', TEMP: 'tmp', ProgramData: 'common data' });
  assert.deepEqual(worker, { SystemRoot: 'system', TEMP: 'tmp' });
  assert.deepEqual(isolated(source), worker);
  assert.deepEqual(configEnvironment({ TEMP: 'tmp' }), { TEMP: 'tmp' });
});

test('the child sees one header and one request, and gets EOF when the GUI cancels', async () => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough() });
  const owner = { stdin: new PassThrough() };
  let got = '';
  child.stdin.setEncoding('utf8');
  child.stdin.on('data', part => { got += part; });
  const finish = once(child.stdin, 'end');
  connectPipes(child, owner, verifiedHeader(config, record));
  owner.stdin.write('{"op":"status"}\n');
  assert.equal(child.stdin.writableEnded, false);
  owner.stdin.end();
  await finish;
  assert.equal(got, verifiedHeader(config, record) + '{"op":"status"}\n');
  child.emit('close', 1);
  assert.equal(owner.exitCode, 1);
  assert.equal(owner.stdin.destroyed, true);
});
