#!/usr/bin/env node
// Cài cạnh fleet-netwatch.sh. Chỉ xử lý worker đổi ID, kể cả khi nhà cung cấp model đang lỗi.
// Không nhập token, không đổi quyền, không đụng container đã dừng hay bản lưu. Mọi lần ghi
// đi qua chính khóa và expectedRevision của bản fleet đang cài trên VPS.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const FLEET = '/opt/ihome-hermes/current/infra/hermes-fleet/fleet.mjs';
const CONFIG = '/etc/ihome-hermes-fleet/fleet.json';
const WORKER = 'ihome-zalo-worker';
const ID = /^[a-f0-9]{64}$/;
const check = (ok, reason) => { if (!ok) throw new Error(reason); };
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function execute(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      // Không ngắt fleet khi đang đổi container và giữ khóa.
      ...(args.includes('--apply') ? {} : { timeout: 30000 }) }).trim();
  } catch {
    throw new Error(command === 'docker' ? 'docker_unavailable' : 'fleet_command_failed');
  }
}

function readWorker(exec) {
  const format = '{{.Id}} {{.State.Status}} {{index .Config.Labels "com.ihomecrm.component"}} ' +
    '{{range .Mounts}}{{.Destination}}:{{.RW}} {{end}}';
  const [id, state, label, ...mounts] = exec('docker', ['inspect', '--format', format, WORKER]).split(' ');
  check(ID.test(id) && state === 'running' && label === 'zalo-worker' &&
    mounts.includes('/opt/ihome-zalo-worker/native-config:false') &&
    mounts.includes('/opt/ihome-zalo-worker/native-state:true'), 'worker_not_native_or_not_running');
  return id;
}

export function reconnect({ exec = execute, wait = sleep, locked = () => existsSync('/run/ihome-hermes-fleet.lock') } = {}) {
  // them-nguoi tự thay worker rồi nối lại các trợ lý trong cùng khóa. Không tranh lượt đó.
  if (locked()) return 'fleet_busy';
  const worker = readWorker(exec);
  const names = exec('docker', ['ps', '--filter', 'label=com.ihomecrm.component=hermes-sidecar',
    '--filter', 'status=running', '--format', '{{.Names}}']).split('\n')
    .filter(name => name && !/-(?:old|da-go)-\d{8}T\d{6}Z$/.test(name));
  check(names.every(name => /^[a-z0-9][a-z0-9_.-]{0,62}$/.test(name)), 'invalid_sidecar_name');
  const mode = name => exec('docker', ['inspect', '--format', '{{.HostConfig.NetworkMode}}', name]);
  const stale = names.filter(name => mode(name) !== 'container:' + worker);
  if (!stale.length) return 'unchanged';
  const fleet = (action, ...args) => JSON.parse(exec(process.execPath, [FLEET, action, '--config', CONFIG, ...args]));
  const targets = stale.flatMap(name => ['--chi', name]);
  const plan = fleet('tao-lai-sidecar', ...targets);
  // Chỉ định --chi có thể bật hồ sơ đang nghỉ. Từ chối nếu trạng thái đổi sau lúc liệt kê.
  check(plan.status === 'ready' && plan.workerId === worker && ID.test(plan.expectedRevision) &&
    plan.sidecars.length === stale.length && stale.every(name => plan.sidecars.some(row =>
      row.container === name && row.running && row.state === 'recreate' && !row.unpark &&
      row.violations.length === 0)), 'unexpected_reconnect_plan');
  check(readWorker(exec) === worker, 'worker_changed');
  const result = fleet('tao-lai-sidecar', ...targets, '--apply', '--expect', plan.expectedRevision);
  check(result.runtimeStatus === 'verified' && result.sidecars.length === stale.length &&
    stale.every(name => result.sidecars.some(row => row.container === name && row.running && row.currentNetwork)),
    'reconnect_unverified');
  // Lúc Docker vừa chạy, gateway có thể còn giữ trạng thái từ lần trước. Chờ Zalo và
  // minh chứng CRM sau lúc khởi động nếu hồ sơ có nhãn kết nối (owner cũ có thể thiếu).
  const started = new Map(stale.map(name => [name,
    Date.parse(exec('docker', ['inspect', '--format', '{{.State.StartedAt}}', name]))]));
  for (let i = 0; i < 18; i++) {
    wait(5000);
    check(readWorker(exec) === worker, 'worker_changed');
    const { assistants } = fleet('liet-ke');
    if (stale.every(name => assistants.some(row => row.container === name && row.running && row.currentNetwork &&
      !row.parked && (row.trial || (row.channel === 'có' && row.gateway === 'running' && row.zalo === 'connected')) &&
      (!row.connection || Date.parse(row.lastCrmCall?.any) >= started.get(name))))) return 'reconnected:' + stale.length;
  }
  throw new Error('gateway_or_crm_unverified');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const status = reconnect();
    if (status !== 'unchanged') console.log('hermes_netwatch', status);
  } catch (error) {
    console.error('hermes_netwatch', /^[a-z_]+$/.test(error.message) ? error.message : 'invalid_response');
    process.exitCode = 1;
  }
}
