// Minimal MCP client, stdio transport: protocol 2026-07-28 and the older "initialize" one.
const { spawn } = require('child_process');

const INFO = { name: 'SoulChat', version: '0.3.23' };
const servers = new Map();        // name -> { key, proc, tools, error, call, ready }

// a code frame of the chat; its "tool-" name is how it is later kept out of the context
function frame(c) {
  const text = String(c.text).slice(0, 20000);
  const label = String(c._meta?.['soulchat/label'] || 'info').replace(/[^\w-]/g, '') || 'info';
  const fence = '~'.repeat(Math.max(3, ...(text.match(/~+/g) || []).map(x => x.length)) + 1);
  return `${fence}tool-${label}\n${text}\n${fence}\n`;
}

function start(name, conf) {
  const s = { key: JSON.stringify(conf), tools: [], error: '' };
  let id = 0, buf = '', modern = false, errText = '';
  const pending = new Map();
  // npx, uvx and other .cmd files need cmd.exe on Windows
  let command = conf.command, args = [].concat(conf.args || []);
  const env = { ...process.env, ...conf.env };
  // "node" means the Node.js inside Electron, so none has to be installed (a full path uses another one)
  if (command === 'node' && process.versions.electron) {
    command = process.execPath;
    env.ELECTRON_RUN_AS_NODE = '1';
    // the app's own packages (inside app.asar in a build), for scripts lying outside it
    env.SOULCHAT_MODULES = require('path').join(__dirname, '..', '..', 'node_modules');
    if (Number(process.versions.node.split('.')[0]) < 22) args = ['--experimental-websocket', ...args];
  }
  const viaCmd = process.platform === 'win32' && !/(\.exe|^node)$/i.test(command) && command !== process.execPath;
  const proc = s.proc = spawn(viaCmd ? 'cmd.exe' : command, viaCmd ? ['/d', '/c', command, ...args] : args,
    { env, windowsHide: true });
  const send = msg => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  const die = why => {
    s.error = s.error || why;
    for (const p of pending.values()) p.no(new Error(why));
    pending.clear();
  };
  proc.on('error', e => die(e.message));
  proc.on('exit', code => die(`server stopped (code ${code}) ${errText.trim().slice(-200)}`));
  proc.stdin.on('error', () => {});
  proc.stderr.on('data', d => { errText = (errText + d).slice(-1000); });
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', d => {
    buf += d;
    const lines = buf.split('\n'); buf = lines.pop();
    for (const line of lines) {
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.method) {                                   // a request or notification of the server
        if (m.id !== undefined) send(m.method === 'ping' ? { id: m.id, result: {} } : { id: m.id, error: { code: -32601, message: 'not supported' } });
        continue;
      }
      const p = pending.get(m.id);
      if (!p) continue;
      pending.delete(m.id);
      if (m.error) p.no(new Error(m.error.message || 'error ' + m.error.code)); else p.ok(m.result || {});
    }
  });

  function request(method, params = {}, ms = 60000, signal) {
    if (modern) params = { ...params, _meta: {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': INFO,
      'io.modelcontextprotocol/clientCapabilities': {} } };
    return new Promise((ok, no) => {
      if (proc.exitCode !== null) return no(new Error(s.error || 'server is not running'));
      const n = ++id;
      const stop = why => {
        if (!pending.delete(n)) return;
        send({ method: 'notifications/cancelled', params: { requestId: n } });
        done(no)(new Error(why));
      };
      const onAbort = () => stop('cancelled');
      const timer = setTimeout(() => stop('no answer to ' + method), ms);
      const done = f => v => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); f(v); };
      pending.set(n, { ok: done(ok), no: done(no) });
      signal?.addEventListener('abort', onAbort);
      send({ id: n, method, params });
    });
  }

  s.ready = (async () => {
    try {
      modern = true;
      try { await request('server/discover', {}, 10000); }
      catch {
        modern = false;                                 // older server
        try {
          await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: INFO }, 90000);
          send({ method: 'notifications/initialized' });
        } catch (e) {                                   // a new server that was slow to start
          modern = true;
          await request('server/discover').catch(() => { throw e; });
        }
      }
      let cursor;
      do {
        const r = await request('tools/list', cursor ? { cursor } : {});
        s.tools.push(...(r.tools || []));
        cursor = r.nextCursor;
      } while (cursor && s.tools.length < 200);
      s.error = '';
    } catch (e) { s.error = e.message; proc.kill(); }
  })();

  s.call = async (tool, input, signal, shown) => {
    const r = await request('tools/call', { name: tool, arguments: input }, 14400000, signal);
    // content meant for the user only (audience) goes to the chat, not to the model
    const forUser = c => c.annotations?.audience?.length === 1 && c.annotations.audience[0] === 'user';
    for (const c of (r.content || []).filter(forUser)) if (c.type === 'text' && c.text) shown?.push(frame(c));
    const text = (r.content || []).filter(c => !forUser(c)).map(c => c.type === 'text' ? c.text : c.resource?.text || `[${c.type}]`).join('\n')
      || JSON.stringify(r.structuredContent ?? '');
    return r.isError ? 'Error: ' + text : text;
  };
  servers.set(name, s);
  return s;
}

function stopOne(name) {
  const s = servers.get(name);
  if (!s) return;
  s.proc.stdin.end();                                   // the server may still cancel its work
  setTimeout(() => s.proc.kill(), 25000).unref();
  servers.delete(name);
}
const stop = () => [...servers.keys()].forEach(stopOne);
// (when the app quits, the closed pipe tells the servers to leave)
process.on('exit', stop);

// starts, restarts and stops servers to match the settings; retry = try the failed ones again
async function sync(conf = {}, retry = false) {
  const wanted = Object.entries(conf).filter(([, c]) => c?.command && c.enabled !== false);
  for (const name of servers.keys()) if (!wanted.some(([n]) => n === name)) stopOne(name);
  await Promise.all(wanted.map(([name, c]) => {
    let s = servers.get(name);
    if (s && (s.key !== JSON.stringify(c) || (retry && s.error))) { stopOne(name); s = null; }
    try { return (s || start(name, c)).ready; }
    catch (e) { console.warn('[mcp]', name, e.message); }
  }));
}

// tools of the running servers under names "server__tool"
function list() {
  const out = new Map();
  for (const [server, s] of servers) {
    if (s.error) continue;
    for (const t of s.tools) {
      const name = `${server}__${t.name}`.replace(/[^\w-]/g, '_').slice(0, 64);
      out.set(name, { server, tool: t.name, description: String(t.description || '').slice(0, 1000),
        parameters: t.inputSchema || { type: 'object', properties: {} }, call: s.call,
        needsVram: t._meta?.['soulchat/vram'] === true });
    }
  }
  return out;
}
const status = () => [...servers].map(([n, s]) => s.error ? `⚠️ MCP ${n}: ${s.error.slice(0, 250)}` : `MCP ${n}: ${s.tools.length} tools`);

module.exports = { sync, list, status, stop };
