// Downloads a file into the home folder or a granted folder. Only through the proxy, like all
// web traffic of the tools. Nothing is overwritten and nothing is run.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('./net.js');
const files = require('./files.js');
const confirm = require('./confirm.js');

const size = n => n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;

function safeName(name) {
  let s = String(name || '').split(/[\\/]/).pop().replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  if (s.length > 180) s = s.slice(0, 180 - path.extname(s).length) + path.extname(s);
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = '_' + s;
  return s || 'download';
}
// the name the server offers, else the last part of the address
function offeredName(header, url) {
  const m = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(header || '') || /filename="?([^";]+)"?/i.exec(header || '');
  let name = m ? m[1].trim() : new URL(url).pathname.split('/').pop();
  try { name = decodeURIComponent(name); } catch {}
  return name;
}
const freeName = (dir, name) => {
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  for (let n = 1; ; n++) {
    const file = path.join(dir, n > 1 ? `${stem} (${n})${ext}` : name);
    if (!fs.existsSync(file) && !fs.existsSync(file + '.part')) return file;
  }
};

module.exports = {
  download_file: {
    description: 'Download a file from the web into a folder (through the proxy). Returns the saved path, size and sha256. ' +
      'Nothing is overwritten. Never run a downloaded file unless the user asks.',
    parameters: { type: 'object', properties: {
      url: { type: 'string', description: 'direct http(s) address of the file' },
      folder: { type: 'string', description: 'where to save, default the home folder' },
      filename: { type: 'string', description: 'default: the name the server offers' } }, required: ['url'] },
    async run({ url, folder, filename }, cfg, signal) {
      net.check(url, cfg.proxy);
      const dir = await files.resolve(cfg, folder || '.', signal);
      if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) throw new Error('"folder" is a file');
      const skills = path.relative(path.join(cfg.home, 'skills'), dir);
      if (!skills.startsWith('..') && !path.isAbsolute(skills)) throw new Error('nothing is downloaded into the skills folder');
      if (cfg.auto_approve !== true && !await confirm('Download a file from the web?', `${url}\n→ ${dir}${filename ? '\nname: ' + safeName(filename) : ''}`))
        return 'The user denied the download.';
      if (signal?.aborted) return 'Cancelled.';

      const ctl = new AbortController(), stop = () => ctl.abort();
      signal?.addEventListener('abort', stop);
      let timer, part, handle;
      const alive = () => { clearTimeout(timer); timer = setTimeout(stop, 120000); };     // silence, not total time
      try {
        alive();
        const res = await (await net.session(cfg.proxy)).fetch(new URL(url).href, { signal: ctl.signal, credentials: 'omit' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const limit = (Number(cfg.max_download_gb) || 20) * 1073741824;
        const expected = res.headers.get('content-encoding') ? 0 : Number(res.headers.get('content-length')) || 0;
        if (expected > limit) throw new Error(`the file is ${size(expected)}, the limit is "max_download_gb" in tools.json`);
        fs.mkdirSync(dir, { recursive: true });
        const free = fs.statfsSync?.(dir);
        if (free && expected > free.bavail * free.bsize) throw new Error(`not enough free space for ${size(expected)}`);
        const name = safeName(filename || offeredName(res.headers.get('content-disposition'), res.url || url));
        const target = freeName(dir, name);
        handle = await fs.promises.open(target + '.part', 'wx');
        part = target + '.part';
        const hash = crypto.createHash('sha256'), reader = res.body.getReader();
        let total = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > limit) throw new Error('the file is larger than "max_download_gb" in tools.json');
          await handle.writeFile(value);
          hash.update(value);
          alive();
        }
        if (ctl.signal.aborted) throw new Error('stopped');
        if (expected && total < expected) throw new Error(`the download broke off at ${size(total)} of ${size(expected)}`);
        await handle.close();
        handle = null;
        const final = fs.existsSync(target) ? freeName(dir, name) : target;
        fs.renameSync(part, final);
        part = null;
        const type = res.headers.get('content-type') || 'unknown';
        return `Saved: ${final}\nsize: ${size(total)} (${total} bytes)\ntype: ${type}\nsha256: ${hash.digest('hex')}` +
          (/text\/html/i.test(type) ? '\nNote: this is a web page, maybe not the file that was wanted.' : '');
      } catch (e) {
        if (signal?.aborted) return 'Cancelled, the unfinished file was removed.';
        throw new Error(ctl.signal.aborted ? 'no data for 120 s, stopped' : e.message);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        ctl.abort();
        await handle?.close().catch(() => {});
        if (part) fs.rmSync(part, { force: true });                  // our own unfinished file
      }
    }
  }
};
// for the browser; not a tool, so not enumerable
Object.defineProperty(module.exports, 'helpers', { value: { safeName, freeName, size } });
