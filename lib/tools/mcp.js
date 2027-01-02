// Minimal MCP client, stdio transport: protocol 2026-07-28 and the older "initialize" one.
const { spawn } = require('child_process');
const http = require('http');

const INFO = { name: 'SoulChat', version: '0.4.34' };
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
      if (m.method === 'notifications/progress') {       // a part of a long call is ready
        pending.get(m.params?.progressToken)?.progress?.(String(m.params.message || ''));
        continue;
      }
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

  function request(method, params = {}, ms = 60000, signal, progress) {
    if (modern) params = { ...params, _meta: { ...params._meta,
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
      pending.set(n, { ok: done(ok), no: done(no), progress });
      if (progress) params = { ...params, _meta: { ...params._meta, progressToken: n } };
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
      await listTools(s, request);
    } catch (e) { s.error = e.message; proc.kill(); }
  })();

  s.call = (tool, input, signal, shown, images, meta, progress) =>
    request('tools/call', { name: tool, arguments: input, ...(meta && { _meta: meta }) }, 14400000, signal, progress).then(r => result(r, shown, images));
  s.close = () => {
    proc.stdin.end();                                   // the server may still cancel its work
    setTimeout(() => proc.kill(), 25000).unref();
  };
  servers.set(name, s);
  return s;
}

async function listTools(s, request) {
  const all = [];
  let cursor;
  do {
    const r = await request('tools/list', cursor ? { cursor } : {});
    all.push(...(r.tools || []));
    cursor = r.nextCursor;
  } while (cursor && all.length < 200);
  s.tools = all;
  s.error = '';
}

// what a tool call returned: text for the model, frames for the person, pictures for the model
function result(r, shown, images) {
  // content meant for the user only (audience) goes to the chat, not to the model
  const forUser = c => c.annotations?.audience?.length === 1 && c.annotations.audience[0] === 'user';
  for (const c of (r.content || []).filter(forUser)) if (c.type === 'text' && c.text) shown?.push(frame(c));
  const text = (r.content || []).filter(c => !forUser(c)).map(c => {
    if (c.type === 'image' && images && images.length < 4 && /^image\/(png|jpe?g)$/.test(c.mimeType) && c.data) {
      images.push(c.data);
      return `[picture ${images.length}: you see it in the next message]`;
    }
    return c.type === 'text' ? c.text : c.resource?.text || `[${c.type}]`;
  }).join('\n') || JSON.stringify(r.structuredContent ?? '');
  return r.isError ? 'Error: ' + text : text;
}

/* ---------- Streamable HTTP ("url" instead of "command"): a server inside a running program ---------- */
function startHttp(name, conf) {
  const s = { key: JSON.stringify(conf), tools: [], error: '', url: conf.url };
  let id = 0, session = '', version = '';

  // one POST; the answer is JSON or a stream of events holding it
  function post(message, ms, signal) {
    const url = new URL(conf.url);
    // on this computer only: the other web traffic of the tools has to go through the proxy
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      return Promise.reject(new Error('"url" must be http on 127.0.0.1 or localhost'));
    const body = JSON.stringify({ jsonrpc: '2.0', ...message });
    return new Promise((ok, no) => {
      if (signal?.aborted) return no(new Error('cancelled'));
      let timer;
      const end = (f, v) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); f(v); req.destroy(); };
      const req = http.request(url, { method: 'POST', headers: {
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Content-Length': Buffer.byteLength(body),
        ...(session && { 'Mcp-Session-Id': session }), ...(version && { 'MCP-Protocol-Version': version }), ...conf.headers } }, res => {
        if (res.headers['mcp-session-id']) session = res.headers['mcp-session-id'];
        if (res.statusCode >= 400) return end(no, Object.assign(new Error('HTTP ' + res.statusCode), { status: res.statusCode }));
        if (message.id === undefined) return end(ok, null);
        const stream = /event-stream/.test(res.headers['content-type'] || '');
        let text = '';
        const answer = json => {
          let m; try { m = JSON.parse(json); } catch { return false; }
          if (m.id !== message.id || m.method) return false;
          if (m.error) end(no, new Error(m.error.message || 'error ' + m.error.code)); else end(ok, m.result || {});
          return true;
        };
        res.setEncoding('utf8');
        res.on('data', d => {
          text += d;
          if (!stream) return;
          const events = text.split(/\r?\n\r?\n/); text = events.pop();
          events.some(e => answer(e.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n')));
        });
        res.on('end', () => { if (stream || !answer(text)) end(no, new Error('the server gave no answer')); });
        res.on('error', e => end(no, e));
      });
      const cancel = why => {
        if (message.id !== undefined) post({ method: 'notifications/cancelled', params: { requestId: message.id } }, 5000).catch(() => {});
        end(no, new Error(why));
      };
      const onAbort = () => cancel('cancelled');
      timer = setTimeout(() => cancel('no answer to ' + message.method), ms);
      signal?.addEventListener('abort', onAbort);
      req.on('error', e => end(no, e));
      req.end(body);
    });
  }
  const request = (method, params = {}, ms = 30000, signal) => post({ id: ++id, method, params }, ms, signal);

  async function connect() {
    session = version = '';
    const r = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: INFO }, 10000);
    version = r.protocolVersion || '2025-06-18';
    await post({ method: 'notifications/initialized' }, 10000);
    await listTools(s, request);
  }
  const failed = e => { s.error = e.message || 'not reachable'; };
  s.ready = connect().catch(failed);

  s.call = async (tool, input, signal, shown, images, meta) => {
    const run = () => request('tools/call', { name: tool, arguments: input, ...(meta && { _meta: meta }) }, 14400000, signal);
    try {
      if (s.error) await connect();                     // the program was restarted meanwhile
      let r;
      try { r = await run(); }
      catch (e) {                                       // 404 = it forgot our session, nothing was run
        if (e.status !== 404) throw e;
        await connect();
        r = await run();
      }
      return result(r, shown, images);
    } catch (e) {
      if (!e.code) throw e;
      failed(e);                                        // no connection: try again with the next message
      throw new Error(`the program behind "${name}" does not answer (${e.code}). It may have crashed or be closed.`);
    }
  };
  s.close = () => {};
  servers.set(name, s);
  return s;
}

function stopOne(name) {
  const s = servers.get(name);
  if (!s) return;
  s.close();
  servers.delete(name);
}
const stop = () => [...servers.keys()].forEach(stopOne);
// (when the app quits, the closed pipe tells the servers to leave)
process.on('exit', stop);

// starts, restarts and stops servers to match the settings; retry = try the failed ones again
async function sync(conf = {}, retry = false) {
  const wanted = Object.entries(conf).filter(([, c]) => (c?.command || c?.url) && c.enabled !== false);
  for (const name of servers.keys()) if (!wanted.some(([n]) => n === name)) stopOne(name);
  await Promise.all(wanted.map(([name, c]) => {
    let s = servers.get(name);
    if (s && (s.key !== JSON.stringify(c) || (s.error && (retry || c.url)))) { stopOne(name); s = null; }
    try { return (s || (c.url ? startHttp : start)(name, c)).ready; }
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
        needsVram: t._meta?.['soulchat/vram'] === true, dry: t._meta?.['soulchat/dry'] === true });
    }
  }
  return out;
}
const status = () => [...servers].map(([n, s]) => s.error ? `⚠️ MCP ${n}: ${s.error.slice(0, 250)}` : `MCP ${n}: ${s.tools.length} tools`);

module.exports = { sync, list, status, stop };
