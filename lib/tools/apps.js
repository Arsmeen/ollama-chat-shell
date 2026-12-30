// Programs the model may start and look at: "apps" in config.json. It can only pick a name from that
// list, never a path or arguments.
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, spawnSync, execFile } = require('child_process');
const confirm = require('./confirm.js');

let apps = {};
const configure = conf => {
  apps = Object.fromEntries(Object.entries(conf || {}).filter(([, a]) => a?.path && a.enabled !== false));
};
// %LOCALAPPDATA% and the like may be used in "path"
const file = a => String(a.path).replace(/%([^%]+)%/g, (m, name) =>
  process.env[Object.keys(process.env).find(k => k.toLowerCase() === name.toLowerCase())] ?? m).replace(/\\/g, path.sep);
const processName = a => String(a.process || path.basename(file(a)));
const installed = () => Object.keys(apps).filter(n => fs.existsSync(file(apps[n])));
const withScreenshot = () => Object.keys(apps).filter(n => apps[n].screenshot === true);
const get = name => Object.hasOwn(apps, name) ? apps[name] : null;

// names of the running processes, lower case
function running() {
  const win = process.platform === 'win32';
  return new Promise(done => execFile(win ? 'tasklist' : 'ps', win ? ['/fo', 'csv', '/nh'] : ['-A', '-o', 'comm='],
    { windowsHide: true, maxBuffer: 1e7, timeout: 20000 }, (e, out) => done(new Set(String(out || '').split(/\r?\n/)
      .map(l => (win ? l.split('","')[0].replace(/^"/, '') : path.basename(l.trim())).toLowerCase())))));
}

// "port" or "url" in the settings tell when a program is ready (and whether it is already there)
const watched = a => !!(a.port || a.url);
async function up(a) {
  for (const url of [].concat(a.url || [])) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(3000) })).ok) return true; } catch {}
  }
  return !a.url && !!a.port && new Promise(done => {
    const socket = net.connect({ host: '127.0.0.1', port: Number(a.port) });
    const finish = ok => { socket.destroy(); done(ok); };
    socket.setTimeout(3000, () => finish(false));
    socket.once('connect', () => finish(true)).once('error', () => finish(false));
  });
}

const hidden = new Map();                  // name -> process started without a window, ends with the chat
const gone = c => !!c.failed || c.exitCode !== null || c.signalCode !== null;
function kill(child, sync) {
  if (process.platform === 'win32') (sync ? spawnSync : spawn)('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
  else child.kill();
}
process.on('exit', () => { for (const c of hidden.values()) if (!gone(c)) kill(c, true); });

// "env" of an entry, without empty values and unchanged "C:/path/to/..." examples
const ownEnv = a => Object.fromEntries(Object.entries(a.env || {}).filter(([, v]) => v && !/^c:[\\/]path[\\/]to[\\/]/i.test(v)));

function start(name) {
  const a = apps[name], exe = file(a), script = /\.(bat|cmd)$/i.test(exe);
  const child = spawn(script ? 'cmd.exe' : exe, [...(script ? ['/d', '/c', exe] : []), ...[].concat(a.args || []).map(String)],
    { cwd: a.cwd || path.dirname(exe), env: { ...process.env, ...ownEnv(a) }, windowsHide: a.hidden === true, detached: a.hidden !== true,
      stdio: a.hidden === true ? ['ignore', 'pipe', 'pipe'] : 'ignore' });
  child.once('error', e => { child.failed = e.message; });
  child.output = '';
  child.ready = !a.wait_for;
  if (a.hidden === true) {
    // the output is read all the time (a full pipe would stop the program) and keeps the last lines for errors
    for (const stream of [child.stdout, child.stderr]) stream?.on('data', d => {
      child.output = (child.output + d).slice(-2000);
      if (a.wait_for && child.output.includes(a.wait_for)) child.ready = true;
    });
    hidden.set(name, child);
  } else child.unref();
  return child;
}

const pause = (ms, signal) => new Promise(done => {
  const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); done(); };
  const timer = setTimeout(finish, ms);
  signal?.addEventListener('abort', finish);
});

async function launch(name, signal) {
  const a = apps[name];
  if (watched(a) && await up(a)) return `${name} is already running.`;
  let child = hidden.get(name), mine = false;
  if (child && gone(child)) child = null;
  // without a window there is nothing to find by name (several programs are "python.exe")
  const open = !child && a.hidden !== true && (await running()).has(processName(a).toLowerCase());
  if (open && !watched(a)) return `${name} is already running.`;
  if (!child && !open) {
    if (!fs.existsSync(file(a))) throw new Error(`the path of "${name}" in config.json does not exist`);
    if (signal?.aborted) return 'Cancelled.';
    child = start(name);
    mine = true;
  }
  const wait = watched(a) ? (Number(a.wait_sec) || 240) * 1000 : 2500, end = Date.now() + wait;
  for (;;) {
    // Cancel stops what this call has started
    if (signal?.aborted) { if (mine) kill(child); return 'Cancelled.'; }
    if (child && gone(child) && (child.failed || child.exitCode !== 0 || a.hidden === true))
      throw new Error(`${name} ended at once (${child.failed || 'code ' + child.exitCode}). ${child.output.slice(-600)}`);
    if (watched(a) && (!child || child.ready) && await up(a)) return `${name} is running and ready.`;
    if (Date.now() >= end) break;
    await pause(500, signal);
  }
  if (!watched(a)) return `${name} was started. It may need a minute to be ready; tools of its MCP server (if any) appear from the next message of the user.`;
  if (await up(a)) return `${name} is running.`;
  throw new Error(`${name} does not answer after ${wait / 1000} s (check "port" / "url" in config.json). ${child?.output.slice(-600) || ''}`);
}

// programs with "needed_by" are started when such a tool is called: "web" or the name of an MCP server
async function ensure(need, signal) {
  const started = [];
  for (const [name, a] of Object.entries(apps)) {
    if (![].concat(a.needed_by || []).includes(need) || !watched(a) || !fs.existsSync(file(a)) || await up(a)) continue;
    console.log('[apps]', await launch(name, signal));
    started.push(name);
  }
  return started;
}

const tool = {
  start_app: {
    description: 'Start a program of the user (e.g. after it crashed).',      // the names are added in index.js
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    async run({ name }, cfg, signal) {
      if (!get(name)) throw new Error('unknown program. Known: ' + installed().join(', '));
      if (cfg.auto_approve !== true && !await confirm(`Start the program "${name}"?`, file(apps[name]))) return 'The user denied it.';
      return launch(name, signal);
    }
  }
};

// "autostart": true = started together with the chat
async function autostart() {
  for (const name of installed().filter(n => apps[n].autostart === true)) {
    try { console.log('[apps]', await launch(name)); }
    catch (e) { console.warn('[apps]', name, e.message); }
  }
}

module.exports = { configure, ensure, installed, withScreenshot, get, processName, running, autostart, tools: tool };
