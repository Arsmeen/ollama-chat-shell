// All web traffic of the tools goes through the proxy, there is no direct fallback.
let ses = null;

// throws if the address or the proxy setting is not acceptable
function check(url, proxy) {
  if (!/^(socks5|https?):\/\/[^,;\s]+$/.test(proxy || '')) throw new Error('web access is off: set "proxy" in tools.json');
  const u = new URL(url);
  const h = u.hostname;
  if (!/^https?:$/.test(u.protocol) || h.startsWith('[') || !h.includes('.') || /\.(local|localhost|internal)$/.test(h) ||
      /^(0|10|127)\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./.test(h)) throw new Error('address not allowed: web tools reach public sites only. For a local program (ComfyUI, Ollama) use start_app with action "status" or "restart"');
  return u;
}
// the network session of the tools: everything it fetches goes through the proxy
async function proxied(proxy) {
  const { session } = require('electron');
  ses = ses || session.fromPartition('llm-tools');
  await ses.setProxy({ proxyRules: proxy, proxyBypassRules: '<-loopback>' });
  return ses;
}

async function get(url, proxy, signal) {
  const u = check(url, proxy);
  await proxied(proxy);

  const ctl = new AbortController();
  const stop = () => ctl.abort();
  const timer = setTimeout(stop, 60000);
  signal?.addEventListener('abort', stop);
  try {
    const res = await ses.fetch(u.href, { signal: ctl.signal, credentials: 'omit' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const type = res.headers.get('content-type') || '';
    if (!/text|json|xml/i.test(type)) throw new Error('not a text page: ' + type);
    const chunks = []; let size = 0;
    const reader = res.body.getReader();
    while (size < 2e6) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value); size += value.length;
    }
    reader.cancel().catch(() => {});
    const charset = /charset=([\w-]+)/i.exec(type)?.[1] || 'utf-8';
    let dec; try { dec = new TextDecoder(charset); } catch { dec = new TextDecoder(); }
    return dec.decode(Buffer.concat(chunks));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const toText = html => String(html)
  .replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<\/(p|div|li|h\d|tr)>|<br\s*\/?>/gi, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&#(x?)([0-9a-f]+);/gi, (m, x, n) => { try { return String.fromCodePoint(parseInt(n, x ? 16 : 10)); } catch { return m; } })
  .replace(/&(\w+);/g, (m, n) => ENT[n] ?? m)
  .replace(/[ \t\r]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();

module.exports = { get, toText, check, session: proxied };
