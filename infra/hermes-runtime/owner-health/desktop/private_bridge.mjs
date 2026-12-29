// Run only as the private child of scripts/with-cred.mjs. No account secrets in GUI.
// The alias and vault lookup follow worker/README.md. ssh -G never authenticates.
import { execFileSync, spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

async function transfer() {
  if (process.platform !== 'win32' || process.argv.length !== 2 || process.stdin.isTTY || process.stdout.isTTY) {
    throw new Error();
  }
  const { docVault } = await import(pathToFileURL(resolve('scripts/lib/vault.mjs')).href);
  const env = isolated(process.env);
  const config = execFileSync(join(env.SystemRoot, 'System32/OpenSSH/ssh.exe'),
    ['-G', '-T', '-o', 'BatchMode=yes', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', 'ihome-vps'],
    { encoding: 'utf8', windowsHide: true, timeout: 7000,
      env: configEnvironment(process.env), stdio: ['ignore', 'pipe', 'ignore'] });
  const header = verifiedHeader(config, docVault());
  const child = spawn(join(env.LOCALAPPDATA, 'Programs', 'Python', 'Python312', 'python.exe'),
    ['-I', '-B', '-X', 'utf8', join(here, 'ssh_worker.py')], {
      cwd: here, windowsHide: true, shell: false, env, stdio: ['pipe', 'inherit', 'ignore'],
    });
  connectPipes(child, process, header);
}

export function verifiedHeader(config, record) {
  const sshField = name => config.match(new RegExp('^' + name + ' (.+)$', 'm'))?.[1].trim();
  const section = record.split(/^#{1,6}\s+/m).find(s => /^VPS iHomeCRM\s*\(NAT\)/i.test(s));
  const entry = section?.split(/\r?\n/).find(s => /SSH\*\*:/.test(s) && /password\s*`/i.test(s));
  const endpoint = entry?.match(/SSH\*\*:\s*`([^:` ]+):(\d+)`/i);
  const user = entry?.match(/\buser\s*`([^`]+)`/i)?.[1];
  const password = entry?.match(/\bpassword\s*`([^`]+)`/i)?.[1];
  if (!password || !endpoint || endpoint[1] !== sshField('hostname') ||
      endpoint[2] !== sshField('port') || user !== sshField('user')) {
    throw new Error();
  }
  return JSON.stringify([endpoint[1], Number(endpoint[2]), user, password]) + '\n';
}

export function isolated(source) {
  return Object.fromEntries(['SystemRoot', 'USERPROFILE', 'LOCALAPPDATA', 'TEMP', 'TMP', 'HOMEDRIVE', 'HOMEPATH']
    .filter(key => source[key]).map(key => [key, source[key]]));
}

// Windows OpenSSH requires ProgramData even when only expanding an alias.
// Scope it to ssh -G. The Python worker keeps its original environment.
export function configEnvironment(source) {
  const env = isolated(source);
  if (source.ProgramData) env.ProgramData = source.ProgramData;
  return env;
}

export function connectPipes(child, owner, header) {
  const fail = () => {
    owner.exitCode = 1;
    owner.stdin.destroy();
    child.stdin.destroy();
  };
  child.on('error', fail);
  child.stdin.on('error', fail);
  owner.stdin.on('error', fail);
  child.on('close', code => {
    if (code !== 0) owner.exitCode = 1;
    owner.stdin.destroy();
  });
  child.stdin.write(header);
  owner.stdin.pipe(child.stdin);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  transfer().catch(() => { process.exitCode = 1; });
}
