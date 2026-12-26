"""Install pinned optional Hermes tools into an empty, private build mount.

Use --stage as host admin to run the build in the pinned non-root image. No
profile, Docker socket, accounts, or application credentials are mounted.
"""
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request

ROOT = Path('/build')
UV = Path('/opt/hermes/tools/uv-0.12.3-linux-x64/uv')
ORIGINS = {'debs': 'deb.debian.org', 'models': 'huggingface.co', 'wheels': 'files.pythonhosted.org'}
BINARIES = ('pdfinfo', 'pdfimages', 'pdftoppm', 'pdftotext', 'pdftocairo', 'pdfseparate',
            'pdfunite', 'pdffonts', 'tesseract')


def fetch(item):
    kind, record = item
    name, version, url, expected, size = record
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != 'https' or parsed.netloc != ORIGINS[kind] or not re.fullmatch('[a-f0-9]{64}', expected):
        raise ValueError('Unexpected download origin or digest')
    if kind == 'models':
        if not re.fullmatch(r'(piper|whisper)/[A-Za-z0-9][A-Za-z0-9._-]*', name) or '/resolve/' + version + '/' not in url:
            raise ValueError('Invalid model path or ref')
        dest = ROOT / 'models' / name
    else:
        dest = ROOT / 'cache' / (expected if kind == 'debs' else Path(parsed.path).name)
    if not 1 <= size <= 256 * 2**20 or dest.exists():
        raise ValueError('Unexpected artifact size or duplicate output')
    digest = hashlib.sha256()
    try:
        with urllib.request.urlopen(url, timeout=100) as src, dest.open('xb') as out:
            if not src.url.startswith('https://'):
                raise ValueError('Unexpected redirect')
            while data := src.read(512 * 1024):
                if out.tell() + len(data) > size:
                    raise ValueError('Oversized artifact')
                digest.update(data)
                out.write(data)
        if digest.hexdigest() != expected or dest.stat().st_size != size:
            raise ValueError('Wrong size or SHA-256')
    except Exception as err:
        print('failed', kind, name, type(err).__name__, getattr(err, 'code', ''), flush=True)
        raise
    return dest


def unpack_deb(path):
    with tempfile.TemporaryDirectory(dir=ROOT / 'cache') as temp:
        subprocess.run(['dpkg-deb', '-x', path, temp], check=True, timeout=60)
        usr = Path(temp) / 'usr'
        for file in usr.glob('lib/x86_64-linux-gnu/*.so*'):
            if not file.is_file() or not file.resolve().is_relative_to(usr):
                raise ValueError('Unexpected Debian library')
            shutil.copy2(file, ROOT / 'lib' / file.name, follow_symlinks=False)
        for name in BINARIES:
            tool = usr / 'bin' / name
            if tool.is_file() and not tool.is_symlink():
                shutil.copyfile(tool, ROOT / 'tools' / name)
        for directory in ('share/tesseract-ocr/5/tessdata', 'share/doc'):
            origin = usr / directory
            if origin.is_dir():
                shutil.copytree(origin, ROOT / origin.name, dirs_exist_ok=True, symlinks=True)


def build(lock):
    if os.getuid() == 0 or not any(
            line.split(' ')[4] == '/build' for line in Path('/proc/self/mountinfo').read_text().splitlines()):
        raise RuntimeError('Use a dedicated non-root builder')
    if lock['schema'] != 1 or any(ROOT.iterdir()):
        raise RuntimeError('Expected a fresh output mount and known lock file')
    os.umask(0o022)
    for name in ('lib', 'tools', 'bin', 'python', 'models/whisper', 'models/piper', 'cache'):
        (ROOT / name).mkdir(parents=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        fetched = {}
        for kind in ('debs', 'wheels', 'models'):
            fetched[kind] = list(pool.map(fetch, [(kind, entry) for entry in lock[kind]]))
            print('verified', kind, len(fetched[kind]), flush=True)
    for path in fetched['debs']:
        unpack_deb(path)
    # uv expands the wheels in a disposable cache. Keep that cache on the build
    # filesystem, not in the container's small memory-backed /tmp.
    os.environ['TMPDIR'] = str(ROOT / 'cache')
    os.environ['UV_CONCURRENT_INSTALLS'] = '2'
    os.environ['UV_CONCURRENT_DOWNLOADS'] = '2'
    result = subprocess.run([UV, '--offline', '--no-cache', 'pip', 'install', '--target', ROOT / 'python',
                    '--no-index', '--no-deps', '--only-binary', ':all:', '--link-mode', 'copy',
                    '--python', sys.executable, *fetched['wheels']], capture_output=True, text=True, timeout=180)
    if result.returncode:
        print('installer error', result.stderr[-500:].replace('\n', ' '), flush=True)
        raise RuntimeError('Offline wheel installation failed')
    shutil.rmtree(ROOT / 'cache')
    for name in BINARIES:
        tool = ROOT / 'tools' / name
        tool.chmod(0o755)
        # Scope the Debian libraries to these binaries, never change the loader for Hermes itself.
        launch = ROOT / 'bin' / name
        launch.write_text('#!/bin/sh\nexport LD_LIBRARY_PATH=/opt/ihome-tools/lib\n'
                          'export TESSDATA_PREFIX=/opt/ihome-tools/tessdata\n'
                          'exec /opt/ihome-tools/tools/' + name + ' "$@"\n', encoding='ascii')
        launch.chmod(0o755)
    (ROOT / 'ihome-tools.pth').write_text('/opt/ihome-tools/python\n', encoding='ascii')
    # Keep the upstream paths, including all helpers referenced by SKILL.md.
    # Only the Dashboard sees these read-only directories. No profile sync.
    for skill in lock['skills']:
        if not re.fullmatch('[a-z0-9-]+/[a-z0-9-]+', skill):
            raise ValueError('Invalid skill path')
        src = Path('/opt/hermes/skills') / skill
        if src.resolve() != src or not (src / 'SKILL.md').is_file() or any(p.is_symlink() for p in src.rglob('*')):
            raise ValueError('Unexpected bundled skill')
        shutil.copytree(src, ROOT / 'skills' / skill, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
    print('Bundled skills', len(lock['skills']), flush=True)


OUTPUT = Path('/opt/ihome-hermes-dashboard/toolpacks')


def seal(path):
    """Seal output only after Docker has exited and removed the isolated builder."""
    if path.is_symlink() or path.stat().st_uid != 65534:
        raise ValueError('Unexpected build directory')
    os.chown(path, 0, 0)
    path.chmod(0o700)
    for file in path.rglob('*'):
        info = file.lstat()
        if info.st_uid != 65534:
            raise ValueError('Unexpected build artifact owner')
        if file.is_symlink():
            if os.readlink(file).startswith('/') or not file.resolve().is_relative_to(path):
                # Debian documentation sometimes points to an unrelated system package.
                if file.relative_to(path).parts[0] == 'doc':
                    file.unlink()
                    continue
                raise ValueError('Unconfined symlink')
            os.lchown(file, 0, 0)
            continue
        if not (file.is_dir() or (file.is_file() and info.st_nlink == 1)):
            raise ValueError('Unexpected file type or hard link')
        os.chown(file, 0, 0)
        file.chmod(0o555 if file.is_dir() or info.st_mode & 0o111 else 0o444)


def stage():
    """Host-side entry point. Run from a reviewed, root-owned release."""
    if os.getuid() != 0:
        raise PermissionError('Staging requires the host administrator')
    here = Path(__file__).resolve()
    lock_file = here.with_name('tools.lock.json')
    OUTPUT.mkdir(mode=0o755, exist_ok=True)
    for item in (OUTPUT.parent, OUTPUT, here.parent, here, lock_file):
        if item.resolve() != item or item.stat().st_uid != 0 or item.stat().st_mode & 0o022:
            raise PermissionError('Unsafe release or toolpack path')
    lock, script = lock_file.read_bytes(), here.read_bytes()
    image = json.loads(lock)['image']
    if not re.fullmatch(r'nousresearch/hermes-agent@sha256:[a-f0-9]{64}', image):
        raise ValueError('Expected a pinned Hermes image')
    key = hashlib.sha256(lock + script).hexdigest()
    target = OUTPUT / key
    if target.exists() or target.is_symlink():
        raise FileExistsError('Refusing to replace a published toolpack')
    if shutil.disk_usage(OUTPUT).free < 3 * 2**30:
        raise OSError('Insufficient staging space')
    temp = Path(tempfile.mkdtemp(prefix='.staging-', dir=OUTPUT))
    os.chown(temp, 65534, 65534)
    print('Preparing', key, 'in', temp.name, flush=True)
    # No credentials, profile, socket or environment inherited by the container.
    subprocess.run([
        '/usr/bin/docker', 'run', '--rm', '--pull=never', '-i', '--user=65534:65534',
        '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges:true',
        '--network=bridge', '--cpus=1.3', '--memory=460m', '--memory-swap=460m', '--pids-limit=64',
        '--tmpfs', '/tmp:rw,nosuid,nodev,size=92m,mode=1777', '--env', 'HOME=/tmp/bench',
        '--env', 'UV_PYTHON_DOWNLOADS=never', '--env', 'UV_NO_CACHE=1',
        '--mount', f'type=bind,src={temp},dst=/build',
        '--entrypoint', '/opt/hermes/.venv/bin/python', image, '-B', '-c', script.decode('utf-8')
    ], input=lock, check=True, timeout=900)
    seal(temp)
    marker = temp / 'manifest.sha256'
    with marker.open('x', encoding='ascii') as f:
        f.write(key + '\n')
    marker.chmod(0o444)
    temp.chmod(0o555)
    temp.rename(target)
    print('Ready', key)


if __name__ == '__main__':
    if sys.argv[1:] == ['--stage']:
        stage()
    elif not sys.argv[1:]:
        build(json.load(sys.stdin))
    else:
        raise SystemExit('Expected --stage on the host or no arguments in the isolated builder')
