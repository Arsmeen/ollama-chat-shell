// Pictures the user attaches. One that is already in chat_history/images is used from there; a new
// one is copied to chat_history/imagesattached and removed again when no message needs it.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const base = cfg => path.resolve(cfg.history_dir || './chat_history');
const folders = cfg => ({ images: path.join(base(cfg), 'images'), attached: path.join(base(cfg), 'imagesattached') });
// how a sent message names an attached picture (the same encoding as in renderer.js)
const encode = name => encodeURIComponent(name).replace(/[_!~*'()]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const namesIn = text => [...String(text ?? '').matchAll(/`📎 chat-attach:([\w.%-]+)`/g)].flatMap(m => {
  try { return [path.basename(decodeURIComponent(m[1]))]; } catch { return []; }
});

function sameContent(dir, buf) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch {}
  return names.find(n => {
    try {
      const file = path.join(dir, n), s = fs.statSync(file);
      return s.isFile() && s.size === buf.length && fs.readFileSync(file).equals(buf);
    } catch { return false; }
  });
}

// -> the name under which the chat knows the picture
function store(cfg, { name, data }) {
  const { images, attached } = folders(cfg), buf = Buffer.from(data, 'base64');
  const there = sameContent(images, buf) || sameContent(attached, buf);
  if (there) return there;
  const clean = path.basename(String(name)).replace(/[<>:"/\\|?*`\u0000-\u001f]/g, '_').replace(/^[. ]+|[. ]+$/g, '') || 'picture.png';
  const ext = path.extname(clean), stem = clean.slice(0, clean.length - ext.length);
  fs.mkdirSync(attached, { recursive: true });
  for (let n = 1; ; n++) {
    const stored = n > 1 ? `${stem} (${n})${ext}` : clean;
    if (fs.existsSync(path.join(images, stored)) || fs.existsSync(path.join(attached, stored))) continue;
    fs.writeFileSync(path.join(attached, stored), buf, { flag: 'wx' });
    return stored;
  }
}

// is the picture in any message of the history, the archived files too? When unsure: yes.
function inHistory(cfg, name, exceptTs) {
  try {
    return fs.readdirSync(base(cfg)).filter(f => /^ChatHistory.*\.json\.gz$/.test(f)).some(f =>
      JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(base(cfg), f))))
        .some(e => !(exceptTs && e.ts === exceptTs) && namesIn(e.user).includes(name)));
  } catch (e) { console.warn('[attachments]', e.message); return true; }
}

// removes a copy from imagesattached (never anything else) if no message of the history has it
async function release(cfg, name, trash, exceptTs) {
  const file = path.join(folders(cfg).attached, path.basename(String(name)));
  if (!fs.existsSync(file) || inHistory(cfg, path.basename(file), exceptTs)) return;
  await trash(file).catch(e => console.warn('[attachments]', e.message));
}

// copies left over from messages that were never sent (the app was closed)
async function cleanup(cfg, trash) {
  let names = [];
  try { names = fs.readdirSync(folders(cfg).attached); } catch {}
  for (const name of names) await release(cfg, name, trash);
}

module.exports = { store, release, cleanup, namesIn, encode };
