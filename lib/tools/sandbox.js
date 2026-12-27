// Commands run either in a throwaway Docker container ("docker") or directly on the computer ("free").
// Cancel rule: the abort signal kills the process tree and removes the container.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const confirm = require('./confirm.js');

const IMAGE = 'soulchat-sandbox';
const dir = () => path.resolve('sandbox');              // Dockerfile and the list of installed packages
const installed = () => { try { return JSON.parse(fs.readFileSync(path.join(dir(), 'installed.json'), 'utf8')); } catch { return []; } };

function exec(file, args, { cwd, shell, signal, ms = 120000, onStop } = {}) {
  return new Promise(done => {
    if (signal?.aborted) return done({ code: -1, out: '', why: 'cancelled' });
    const win = process.platform === 'win32';
    const proc = spawn(file, args, { cwd, shell, windowsHide: true, detached: !win });
    let out = '', why = '';
    const stop = reason => {
      why = reason;
      onStop?.();
      if (win) spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { windowsHide: true });
      else try { process.kill(-proc.pid, 'SIGKILL'); } catch {}
    };
    const onAbort = () => stop('cancelled');
    const timer = setTimeout(() => stop('stopped: it took too long'), ms);
    signal?.addEventListener('abort', onAbort);
    proc.stdout.on('data', d => { out = (out + d).slice(-4000); });
    proc.stderr.on('data', d => { out = (out + d).slice(-4000); });
    proc.stdin.end();
    const finish = code => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); done({ code, out, why }); };
    proc.on('error', e => { out += e.message; finish(-1); });
    proc.on('close', finish);
  });
}

async function engine(cfg, signal) {
  const up = async () => (await exec('docker', ['info', '--format', 'ok'], { signal, ms: 30000 })).code === 0;
  if (await up()) return;
  if (cfg.auto_approve === true || await confirm('Docker is not running. Start Docker Desktop?', 'docker desktop start')) {
    await exec('docker', ['desktop', 'start'], { signal, ms: 180000 });
    if (await up()) return;
  }
  throw new Error('Docker is not available, so the command was NOT run. The user has to start Docker.');
}

// one RUN per package, in the order of installation, so that earlier layers are reused
async function build(cfg, names, signal) {
  const catalog = cfg.sandbox_packages || {};
  const lines = ['FROM debian:trixie-slim'];
  for (const name of names) {
    const apt = [].concat(catalog[name] || []);
    if (!apt.length || !apt.every(p => /^[a-z0-9][a-z0-9.+-]*$/.test(p))) throw new Error('not in sandbox_packages or a bad package name: ' + name);
    lines.push(`RUN apt-get update && apt-get install -y --no-install-recommends ${apt.join(' ')}`);
  }
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(path.join(dir(), 'Dockerfile'), lines.join('\n') + '\n');
  const r = await exec('docker', ['build', '-t', IMAGE, dir()], { signal, ms: 900000 });
  if (r.code !== 0) throw new Error(`the image was not built (${r.why || 'exit code ' + r.code}): ${r.out.slice(-800)}`);
  fs.writeFileSync(path.join(dir(), 'installed.json'), JSON.stringify(names));
}
const BUILD_NOTE = 'It downloads from the internet directly (NOT through your proxy) and may take several minutes.';

async function install(cfg, packages, signal) {
  const have = installed();
  const add = [].concat(packages || []).filter(n => !have.includes(n));
  if (!add.length) return 'Already installed: ' + have.join(', ');
  const unknown = add.filter(n => !Object.hasOwn(cfg.sandbox_packages || {}, n));
  if (unknown.length) throw new Error(`not available: ${unknown.join(', ')}. Available: ${Object.keys(cfg.sandbox_packages || {}).join(', ') || 'nothing'}`);
  await engine(cfg, signal);
  if (cfg.auto_approve !== true && !await confirm(`Install into the command sandbox: ${add.join(', ')}?`, BUILD_NOTE)) return 'The user denied the installation.';
  await build(cfg, [...have, ...add], signal);
  return 'Installed: ' + add.join(', ');
}

// mounts: [{ dir, alias }], only these folders exist for the command
async function inDocker(cfg, command, mounts, workdir, signal) {
  await engine(cfg, signal);
  if ((await exec('docker', ['image', 'inspect', IMAGE, '--format', 'ok'], { signal })).code !== 0) {
    if (cfg.auto_approve !== true && !await confirm('Build the command sandbox image?', BUILD_NOTE)) return 'The user denied building the sandbox.';
    await build(cfg, installed(), signal);
  }
  const name = `soulchat-${process.pid}-${Date.now()}`;
  const args = ['run', '--rm', '--name', name, '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--memory', String(cfg.sandbox_memory || '4g'), '--pids-limit', '256',
    ...mounts.flatMap(m => ['-v', `${m.dir}:/folders/${m.alias}`]), '-w', workdir, IMAGE, 'sh', '-c', command];
  return exec('docker', args, { signal, onStop: () => spawn('docker', ['rm', '-f', name], { windowsHide: true }) });
}

module.exports = { exec, install, inDocker, installed };
