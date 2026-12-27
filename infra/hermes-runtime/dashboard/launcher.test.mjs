import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { planTools, validatePack, availableSkills, IMAGE, IMAGE_CONFIG, PROFILE, ENV_FILE, createArgs, validateTarget, validateOwned, validateAuthFile, validatePrivateFile, validateAppConfigFile, proxyArgs, proxyStdio } from './launcher.mjs';

const readAsset = name => readFile(new URL('./' + name, import.meta.url));
const [lock, installer] = await Promise.all([readAsset('tools.lock.json'), readAsset('prepare-tools.py')]);
const plan = planTools(lock, installer);
const ownerId = 'a'.repeat(64), workerId = 'b'.repeat(64), containerId = 'c'.repeat(64);
function fixture() {
  return {
    owner: { Id: ownerId, Name: '/hermes-owner', Image: IMAGE_CONFIG, Config: { Image: IMAGE, User: '10003:10003' },
      State: { Running: true, Pid: 1200 }, HostConfig: { NetworkMode: `container:${workerId}` },
      Mounts: [{ Type: 'bind', Source: PROFILE, Destination: '/home/hermes', RW: true }] },
    worker: { Id: workerId, Name: '/ihome-zalo-worker', State: { Running: true, Pid: 1100 }, HostConfig: { NetworkMode: 'bridge' } },
    image: { Id: IMAGE_CONFIG, RepoDigests: [IMAGE], Os: 'linux', Architecture: 'amd64' },
    namespaces: { owner: 'net:[2222]', worker: 'net:[2222]' },
  };
}
const validate = f => validateTarget(f.owner, f.worker, f.image, f.namespaces);
function ownedFixture() {
  const record = { version: 1, containerId, ownerId, image: IMAGE };
  const container = { Id: containerId, Name: '/ihome-hermes-dashboard', Config: { Image: IMAGE,
    Labels: { 'io.ihome.hermes.dashboard': 'owner-v1', 'io.ihome.hermes.owner-id': ownerId } },
  HostConfig: { NetworkMode: `container:${ownerId}`, PidMode: `container:${ownerId}` } };
  return { record, container };
}
test('dashboard joins verified owner namespaces with private bind and bounded resources', () => {
  const args = createArgs(validate(fixture()), plan);
  assert.equal(args[args.indexOf('--network') + 1], `container:${ownerId}`);
  assert.equal(args[args.indexOf('--pid') + 1], `container:${ownerId}`);
  assert.equal(args[args.indexOf('--env-file') + 1], ENV_FILE);
  assert.equal(args[args.indexOf('--entrypoint') + 1], '/opt/hermes/.venv/bin/hermes');
  assert.ok(args.includes('HERMES_WRITE_SAFE_ROOT=/home/hermes/.hermes'));
  assert.equal(args[args.indexOf('--mount') + 1], `type=bind,src=${PROFILE},dst=/home/hermes`);
  for (const value of ['--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges:true', '--memory=1280m', '--memory-swap=1280m', '--pids-limit=384', '--cpus=2', 'OPENBLAS_NUM_THREADS=1', 'OMP_NUM_THREADS=2']) assert.ok(args.includes(value));
  assert.ok(args.includes(IMAGE));
  assert.deepEqual(args.slice(-10), ['--profile', 'owner', 'dashboard', '--isolated', '--no-open', '--skip-build', '--host', '127.0.0.1', '--port', '9119']);
  assert.ok(!args.some(arg => /0\.0\.0\.0|docker\.sock|--privileged|--publish|PASSWORD_HASH=|AUTH_SECRET=/.test(arg)));
});
test('only the Dashboard gets the read-only ChatGPT image and native tool settings', async () => {
  const args = createArgs(validate(fixture()), plan);
  const file = fileURLToPath(new URL('./app-config.json', import.meta.url));
  const init = fileURLToPath(new URL('./terminal-tools.sh', import.meta.url));
  const mounts = args.flatMap((arg, i) => arg === '--mount' ? [args[i + 1]] : []);
  assert.deepEqual(mounts, [
    `type=bind,src=${PROFILE},dst=/home/hermes`,
    `type=bind,src=${file},dst=/etc/hermes/config.yaml,readonly`,
    `type=bind,src=${init},dst=/etc/hermes/terminal-tools.sh,readonly`,
    `type=bind,src=${plan.directory},dst=/opt/ihome-tools,readonly`,
    `type=bind,src=${plan.directory}/ihome-tools.pth,dst=/opt/hermes/.venv/lib/python3.14/site-packages/ihome-tools.pth,readonly`,
    ...plan.skills.map(s => `type=bind,src=${plan.directory}/skills/${s},dst=/home/hermes/.hermes/profiles/owner/skills/${s},readonly`),
  ]);
  // Keep all other settings (especially CRM, auth, approvals and chat model) inherited.
  const { agent: { system_prompt, ...agent }, terminal, browser, web, stt, tts, voice, toolsets, kanban, ...rest } = JSON.parse(await readFile(file, 'utf8'));
  assert.match(system_prompt, /HERMES_HOME/);
  assert.match(system_prompt, /workspace\/exports/);
  assert.deepEqual(terminal, { shell_init_files: ['/etc/hermes/terminal-tools.sh'] });
  assert.deepEqual(toolsets, ['hermes-cli', 'kanban']);
  assert.deepEqual(kanban, { auto_subscribe_on_create: false, dispatch_in_gateway: false,
    notify_in_gateway: false, auto_decompose: false, review_dispatch: false });
  assert.deepEqual(browser, { inactivity_timeout: 45 });
  assert.deepEqual(web, { extract_backend: 'parallel', provider_tier: { parallel: 'free' } });
  assert.deepEqual(voice, { client_direct: false });
  assert.deepEqual(stt, { enabled: true, provider: 'local', language: 'vi',
    local: { model: '/opt/ihome-tools/models/whisper', language: 'vi', device: 'cpu', compute_type: 'int8', unload_after_idle_seconds: 45 } });
  assert.deepEqual(tts, { provider: 'piper', piper: { voice: 'vi_VN-vais1000-medium', voices_dir: '/opt/ihome-tools/models/piper' } });
  assert.deepEqual({ agent, ...rest }, {
    agent: {
      disabled_toolsets: ['ihome_zalo_assistant', 'ihome_zalo_photos'],
      execution_guidance: 'auto',
      image_input_mode: 'auto',
    },
    image_gen: { provider: 'openai-codex' },
  });
  assert.ok(!args.some(arg => /HERMES_(?:TUI_TOOLSETS|IGNORE_RULES|YOLO|MANAGED_DIR)=/.test(arg)));
});
test('Dashboard login shells use the pinned Python and OCR tools without dropping the existing PATH', async () => {
  const shell = (await readAsset('terminal-tools.sh')).toString('utf8');
  const commands = shell.split('\n').filter(line => line && !line.startsWith('#'));
  assert.deepEqual(commands, ['export PATH="/opt/ihome-tools/bin:/opt/hermes/.venv/bin${PATH:+:$PATH}"']);
  if (process.platform !== 'win32') {
    const path = execFileSync('/bin/sh', ['-c', shell + '\nprintf "%s" "$PATH"'], {
      encoding: 'utf8', env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
    });
    assert.equal(path, '/opt/ihome-tools/bin:/opt/hermes/.venv/bin:/usr/local/bin:/usr/bin:/bin');
  }
  const { agent } = JSON.parse(await readAsset('app-config.json'));
  assert.match(agent.system_prompt, /DejaVuSans\.ttf/);
  assert.match(agent.system_prompt, /pdftotext/);
});
test('toolpacks are bound to the release inputs and pinned image and are immutable', () => {
  assert.notEqual(planTools(lock, Buffer.concat([installer, Buffer.from(' ')])).key, plan.key);
  const manifest = JSON.parse(lock);
  for (const entry of ['productivity/google-workspace', 'productivity/pdf', 'productivity/weekly-review-planning',
    'productivity/document-to-action-items', 'productivity/xlsx', 'productivity/docx', 'productivity/powerpoint']) {
    assert.ok(plan.skills.includes(entry));
  }
  for (const change of [{ schema: 2 }, { image: 'latest' }, { skills: ['../a'] }, { skills: ['a/b,c'] }, { skills: ['a/b', 'a/b'] }]) {
    assert.throws(() => planTools(JSON.stringify({ ...manifest, ...change }), installer), /invalid_tools_lock/);
  }
  const stat = { isDirectory: () => true, isSymbolicLink: () => false, mode: 0o40555, uid: 0 };
  validatePack(stat, plan.key + '\n', plan);
  for (const change of [{ uid: 10003 }, { mode: 0o40755 }, { isDirectory: () => false }, { isSymbolicLink: () => true }]) {
    assert.throws(() => validatePack({ ...stat, ...change }, plan.key + '\n', plan), /invalid_toolpack/);
  }
  assert.throws(() => validatePack(stat, 'wrong\n', plan), /invalid_toolpack/);
  assert.throws(() => createArgs(validate(fixture()), { ...plan, directory: '/tmp' }), /invalid_toolpack_path/);
});
test('each optional artifact has an approved HTTPS origin, exact byte size and SHA-256', () => {
  const manifest = JSON.parse(lock);
  for (const [kind, host] of Object.entries({ wheels: 'files.pythonhosted.org', debs: 'deb.debian.org', models: 'huggingface.co' })) {
    const entries = manifest[kind];
    assert.ok(entries.length > 0);
    assert.equal(new Set(entries.map(([name]) => name)).size, entries.length);
    for (const [name, version, url, hash, size] of entries) {
      assert.equal(new URL(url).origin, 'https://' + host);
      assert.match(hash, /^[a-f0-9]{64}$/);
      assert.ok(Number.isInteger(size) && size > 0 && size <= 256 * 2 ** 20);
      if (kind === 'models') {
        assert.ok(url.includes('/resolve/' + version + '/'));
        assert.match(version, /^[0-9a-f]{40}$/);
        assert.match(name, /^(piper|whisper)\/[A-Za-z0-9][A-Za-z0-9._-]*$/);
      }
    }
  }
});
test('mount only in owner, preserve existing skills, reject symlinks and unverifiable paths', async () => {
  const io = {
    realpath: async dir => { assert.equal(dir, PROFILE + '/.hermes/profiles/owner/skills/productivity'); return dir; },
    lstat: async dir => {
      if (dir.endsWith('/docx')) throw Object.assign(new Error(), { code: 'ENOENT' });
      return { isDirectory: () => true, isSymbolicLink: () => dir.endsWith('/link') };
    },
    readdir: async dir => dir.endsWith('/xlsx') ? ['SKILL.md'] : [],
  };
  const skills = ['productivity/docx', 'productivity/pdf', 'productivity/xlsx'];
  assert.deepEqual(await availableSkills(skills, io), skills.slice(0, 2));
  await assert.rejects(availableSkills(['productivity/link'], io), /unsafe_skill_mount/);
  await assert.rejects(availableSkills(skills, { ...io, realpath: async () => '/tmp' }), /unsafe_skill_category/);
  await assert.rejects(availableSkills(skills, { ...io, lstat: async () => { throw Error('denied'); } }), /denied/);
});
test('app settings must be a root-owned regular file readable by the unprivileged Dashboard', () => {
  const info = { isFile: () => true, isSymbolicLink: () => false, uid: 0, nlink: 1, mode: 0o100644 };
  validateAppConfigFile(info);
  validateAppConfigFile({ ...info, mode: 0o100444 });
  for (const change of [{ uid: 10003 }, { nlink: 2 }, { mode: 0o100600 }, { mode: 0o100664 },
    { isFile: () => false }, { isSymbolicLink: () => true }]) {
    assert.throws(() => validateAppConfigFile({ ...info, ...change }), /app_config_permissions/);
  }
});
test('target mutations reject wrong profile, image, user, namespace and absent prerequisites', () => {
  const mutations = [f => { f.owner.Config.Image = 'nousresearch/hermes-agent:latest'; },
    f => { f.image.RepoDigests = []; }, f => { f.image.Architecture = 'arm64'; }, f => { f.image.Id = 'sha256:wrong'; },
    f => { f.owner.Config.User = '0:0'; }, f => { f.owner.Mounts[0].Source += '/another'; },
    f => { f.owner.Mounts[0].RW = false; }, f => { f.owner.HostConfig.NetworkMode = 'host'; },
    f => { f.worker.Name = '/unrelated'; }, f => { f.namespaces.worker = 'net:[9999]'; }];
  for (const mutate of mutations) { const f = fixture(); mutate(f); assert.throws(() => validate(f)); }
  const stopped = fixture(); stopped.owner.State.Running = false;
  assert.throws(() => validate(stopped), error => error.exitCode === 75);
  const contentStore = fixture(); contentStore.owner.Image = IMAGE.split('@')[1];
  assert.equal(validate(contentStore).ownerId, ownerId);
});
test('a restored owner can reference the exact pinned image by its Docker ID', () => {
  const restored = fixture();
  const manifest = IMAGE.split('@')[1];
  restored.image.Id = manifest;
  restored.owner.Config.Image = restored.owner.Image = manifest;
  assert.equal(validate(restored).ownerId, ownerId);

  restored.owner.Config.Image = 'sha256:' + '0'.repeat(64);
  assert.throws(() => validate(restored), /image_pin_mismatch/);
  restored.owner.Config.Image = restored.owner.Image = restored.image.Id = 'sha256:' + '0'.repeat(64);
  assert.throws(() => validate(restored), /image_pin_mismatch/);
});
test('stop authorization is tied to recorded CID, exact labels, image and namespaces', () => {
  const good = ownedFixture(); assert.equal(validateOwned(good.container, good.record), good.container);
  for (const mutate of [f => { f.container.Id = 'd'.repeat(64); }, f => { f.container.Config.Labels = {}; },
    f => { f.container.Config.Image += '-wrong'; }, f => { f.container.HostConfig.PidMode = 'host'; },
    f => { f.record.ownerId = workerId; }]) {
    const f = ownedFixture(); mutate(f); assert.throws(() => validateOwned(f.container, f.record));
  }
});
test('proxy duplicates the systemd listener and replaces LISTEN_PID for its live namespace child', () => {
  const f = fixture(); f.owner.State.Pid = 9911;
  assert.deepEqual(proxyArgs(validate(f)), ['/bin/sh', '-ec',
    'export LISTEN_PID=$$; exec /usr/bin/nsenter --target "$1" --net -- /lib/systemd/systemd-socket-proxyd --connections-max=64 127.0.0.1:9119',
    'hermes-dashboard-proxy', '9911']);
  assert.deepEqual(proxyStdio(), ['ignore', 'inherit', 'inherit', 3]);
  assert.throws(() => proxyArgs({ ownerPid: 0 }));
  assert.throws(() => proxyArgs({ ownerPid: '9911; arbitrary-command' }));
});
test('auth env requires hashed credentials and rejects unrelated inherited flags', () => {
  const auth = ['HERMES_DASHBOARD_PUBLIC_URL=https://crm-hermes.chillhome.io.vn',
    'HERMES_DASHBOARD_BASIC_AUTH_USERNAME=fixture', 'HERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH=scrypt$16384$8$1$c2FsdA==$aGFzaA==',
    `HERMES_DASHBOARD_BASIC_AUTH_SECRET=${'x'.repeat(43)}`].join('\n');
  validateAuthFile(auth);
  for (const text of [auth + '\nHERMES_DESKTOP=1', auth.replace('https://crm-hermes', 'http://crm-hermes'),
    auth.replace('PASSWORD_HASH=scrypt$16384$8$1$c2FsdA==$aGFzaA==', 'PASSWORD=plaintext'), auth + '\n' + auth.split('\n')[0]]) assert.throws(() => validateAuthFile(text));
  const info = { isFile: () => true, isSymbolicLink: () => false, uid: 0, nlink: 1, mode: 0o100600 };
  validatePrivateFile(info);
  for (const change of [{ uid: 10003 }, { nlink: 2 }, { mode: 0o100644 }, { isSymbolicLink: () => true }]) assert.throws(() => validatePrivateFile({ ...info, ...change }));
});
test('systemd stop and restart propagate to the loopback socket and namespace proxy', async () => {
  const load = name => readFile(new URL(name, import.meta.url), 'utf8');
  const [service, socket, proxy] = await Promise.all(['hermes-dashboard.service', 'hermes-dashboard-proxy.socket', 'hermes-dashboard-proxy.service'].map(load));
  assert.match(service, /ExecStop=.*launcher\.mjs stop/);
  assert.match(service, /Restart=on-failure/); assert.match(service, /RestartPreventExitStatus=78/);
  assert.match(service, /StateDirectory=ihome-hermes-dashboard/);
  assert.match(service, /WorkingDirectory=\/opt\/ihome-hermes-dashboard\/current/);
  for (const unit of [service, proxy]) {
    assert.match(unit, /ExecStart=\/opt\/ihome-hermes\/node\/bin\/node \/opt\/ihome-hermes-dashboard\/current\/launcher\.mjs/);
    assert.ok(!unit.includes('/opt/ihome-hermes/current'));
  }
  assert.match(service, /ExecStop=.*\/opt\/ihome-hermes-dashboard\/current\/launcher\.mjs stop/);
  for (const unit of [socket, proxy]) { assert.match(unit, /PartOf=hermes-dashboard\.service/); assert.match(unit, /BindsTo=hermes-dashboard\.service/); }
  assert.match(socket, /ListenStream=127\.0\.0\.1:19119/);
  assert.match(proxy, /launcher\.mjs proxy/);
});
