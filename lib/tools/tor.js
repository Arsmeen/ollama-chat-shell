// A new exit address of Tor: the command NEWNYM on its control port, or else a restart of the
// tor program the chat has started.
const fs = require('fs');
const net = require('net');
const web = require('./net.js');
const apps = require('./apps.js');
const browser = require('./browser.js');

const pause = ms => new Promise(r => setTimeout(r, ms));
let last = 0;                                   // Tor accepts NEWNYM once in 10 seconds

function newnym(port, password, signal) {
  return new Promise((ok, no) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const end = (f, v) => { signal?.removeEventListener('abort', onAbort); socket.destroy(); f(v); };
    const onAbort = () => end(no, new Error('cancelled'));
    signal?.addEventListener('abort', onAbort);
    socket.setTimeout(10000, () => end(no, new Error('no answer')));
    socket.on('error', e => end(no, e)).on('close', () => no(new Error('the connection was closed')));
    let buffer = '', step = 0;
    const send = line => socket.write(line + '\r\n');
    socket.on('connect', () => send('PROTOCOLINFO 1'));
    socket.on('data', d => {
      buffer += d;
      if (!/(^|\n)\d{3} [^\n]*\n$/.test(buffer)) return;      // the last line of an answer has a space
      const text = buffer; buffer = '';
      if (!/(^|\n)250 /.test(text)) return end(no, new Error('Tor refused: ' + text.trim().slice(0, 200)));
      try {
        if (step === 0) {
          const methods = /METHODS=([A-Z,]+)/.exec(text)?.[1].split(',') || [];
          const cookie = /COOKIEFILE="((?:\\.|[^"\\])*)"/.exec(text)?.[1].replace(/\\(.)/g, '$1');
          if (password) send(`AUTHENTICATE "${password.replace(/["\\]/g, '\\$&')}"`);
          else if (methods.includes('NULL')) send('AUTHENTICATE');
          else if (cookie) send('AUTHENTICATE ' + fs.readFileSync(cookie).toString('hex'));
          else throw new Error('the control port wants a password: tools.json "tor": { "password": "..." }');
        } else if (step === 1) send('SIGNAL NEWNYM');
        else return end(ok);
        step++;
      } catch (e) { end(no, e); }
    });
  });
}

// the address the sites see now; '' if it cannot be told
async function address(cfg, signal) {
  const short = AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]);   // an extra, not worth a long wait
  try { return String(JSON.parse(await web.get('https://check.torproject.org/api/ip', cfg.proxy, short)).IP || ''); }
  catch { return ''; }
}

const tools = {
  tor_new_ip: {
    description: 'Change the exit IP address of Tor, e.g. when a site or a search shows a captcha or blocks. Try it once or twice, then give up. ' +
      'The browser is closed: open the page again.',
    parameters: { type: 'object', properties: {} },
    async run(_args, cfg, signal) {
      const proxyPort = Number(/:(\d+)\/?$/.exec(cfg.proxy || '')?.[1]);
      const port = Number(cfg.tor?.control_port) || (proxyPort === 9150 ? 9151 : 9051);
      const before = await address(cfg, signal);
      await browser.close();                    // its open connections would keep the old address
      let how;
      try {
        await pause(Math.max(0, last + 10500 - Date.now()));
        await newnym(port, String(cfg.tor?.password || ''), signal);
        how = 'Tor was asked for new circuits';
      } catch (e) {
        if (signal?.aborted) return 'Cancelled.';
        const name = apps.forPort(proxyPort);
        if (!name) throw new Error(`no control port ${port} (${e.message}). Start Tor with --ControlPort ${port} --CookieAuthentication 1`);
        await apps.restart(name, signal);
        how = 'Tor was restarted (no control port: ' + e.message + ')';
      }
      last = Date.now();
      await (await web.session(cfg.proxy)).closeAllConnections();
      await pause(3000);
      const after = await address(cfg, signal);
      return `${how}. The browser is closed. Address: ${before || 'unknown'} -> ${after || 'unknown'}` +
        (before && before === after ? ' (the same one: you may try once more)' : '');
    }
  }
};

module.exports = { tools, newnym };
