// File tools. The model works in home_dir and in folders listed in chat_history/folder-access.log.
// Cancel rule: anything that goes on outside (a command) is stopped by the abort signal.
const fs = require('fs');
const path = require('path');
const sandbox = require('./sandbox.js');
const shares = require('./forget-shares.js');
const confirm = require('./confirm.js');
const guard = require('./blocked.js');
const media = require('./media.js');

// replies (by their abort signal) in which access was refused: no more folders are asked for in them
const refused = new WeakSet();
const NO_ACCESS = 'Do not try parent folders, other paths or commands to get there: tell the user that there is no access.';
const historyDir = () => path.dirname(process.env.SOULCHAT_IMAGES || path.resolve('chat_history', 'images'));
const exists = p => { try { fs.lstatSync(p); return true; } catch { return false; } };
const inside = (root, p) => { const r = path.relative(root, p); return !(r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r)); };
const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
// granted folders live in the log: they last as long as their lines (and chat_history) do
const accessLog = () => path.join(historyDir(), 'folder-access.log');
const lines = () => { try { return fs.readFileSync(accessLog(), 'utf8').split('\n').map(l => l.split('\t').map(x => x.trim())); } catch { return []; } };
function granted() {
  return [...new Set(lines().map(l => l[1]).filter(d => d && exists(d)))];
}
// names of the folders inside the sandbox: third column of the log (may be edited), else the folder's name
const slug = s => String(s).replace(/[^\p{L}\p{N}_.-]+/gu, '_').replace(/^\.+/, '') || 'folder';
function mounts(cfg) {
  const named = new Map(lines().filter(l => l[2]).map(l => [l[1], l[2]])), used = new Set();
  const apps = [process.cwd(), path.join(__dirname, '..', '..')].map(real);
  return [real(cfg.home), ...granted()]
    .filter(d => !apps.some(app => inside(d, app)))          // never mount a folder that holds the app
    .filter(d => !guard.blocked(cfg, d) && !guard.holdsBlocked(cfg, d))      // nor protected system folders
    .map((d, i) => {
      const base = slug(i ? named.get(d) || path.basename(d) : 'home');
      let alias = base;
      for (let n = 2; used.has(alias); n++) alias = base + '_' + n;
      used.add(alias);
      return { dir: d, alias };
    });
}
const folderMap = cfg => mounts(cfg).map(m => `/folders/${m.alias} = ${m.dir}`).join('\n');
const ok = (cfg, title, detail) => cfg.auto_approve === true || confirm(title, detail);

// real path of a path that may not exist yet; links are followed
function locate(cfg, name) {
  let wanted = String(name || '.');
  // a path as seen inside the sandbox means the folder behind it, not a folder on the disk
  const inBox = /^[\\/]folders(?:[\\/]+([^\\/]+))?(.*)$/.exec(wanted);
  if (inBox) {
    const m = mounts(cfg).find(x => x.alias === inBox[1]);
    if (!m) throw new Error(`there is no sandbox folder ${wanted}. Known:\n${folderMap(cfg)}`);
    wanted = path.join(m.dir, inBox[2]);
  }
  const target = path.resolve(real(cfg.home), wanted);
  let found = target;
  while (!exists(found)) found = path.dirname(found);
  return path.join(fs.realpathSync(found), path.relative(found, target));
}

// the app's own folder holds settings and keys: closed, apart from home_dir and the pictures
function forbidden(cfg, p) {
  const open = [cfg.home, path.join(historyDir(), 'images')].map(real);
  // folders inside chat_history may be granted; the files lying right in it (messages, the log) stay closed
  const hist = real(historyDir()), parts = inside(hist, p) ? path.relative(hist, p).split(path.sep) : [''];
  if (parts[0] && (parts.length > 1 || (exists(p) && fs.statSync(p).isDirectory()))) return false;
  return [process.cwd(), path.join(__dirname, '..', '..')].map(real).some(app => inside(app, p)) && !open.some(d => inside(d, p));
}

async function resolve(cfg, name, signal) {
  const p = locate(cfg, name);
  const refuse = why => { if (signal) refused.add(signal); throw new Error(`${why}. ${NO_ACCESS}`); };
  if (forbidden(cfg, p)) refuse('NO ACCESS: the folder of the app itself is closed: ' + p);
  if (guard.blocked(cfg, p)) throw new Error(guard.message(p));       // before any access given earlier
  if ([real(cfg.home), ...granted()].some(root => inside(root, p))) return p;
  if (signal && refused.has(signal)) refuse('NO ACCESS: access was already refused in this reply');
  let dir = p;
  while (!exists(dir) || !fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
  if (guard.blocked(cfg, dir)) throw new Error(guard.message(dir));
  if (!await ok(cfg, 'Give the model access to this folder (and its subfolders)? It lasts until you remove it from chat_history/folder-access.log.', dir))
    refuse('NO ACCESS: the user denied access to ' + dir);
  try {
    fs.mkdirSync(historyDir(), { recursive: true });
    fs.appendFileSync(accessLog(), `${new Date().toISOString()}\t${dir}\t${slug(path.basename(dir))}\n`);
  } catch (e) { console.warn('[files]', e.message); }
  return p;
}

// a track of the chat itself, named as in "[audio file: name]": no folder access is needed to look at it
function chatAudio(name) {
  const wanted = String(name).trim().replace(/^\[audio file:\s*|\]$/g, '');
  if (!wanted || /[\\/]/.test(wanted)) return null;
  return ['reference', 'output'].map(d => path.join(historyDir(), 'audio', d, wanted)).find(exists) || null;
}

const when = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ');
const bytes = n => n < 1024 ? `${n} B` : `${(n / 1024 ** (n < 1048576 ? 1 : n < 1073741824 ? 2 : 3)).toFixed(1)} ${n < 1048576 ? 'KB' : n < 1073741824 ? 'MB' : 'GB'} (${n} bytes)`;
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')} (${s.toFixed(1)} s)`;

function describeFile(file) {
  const s = fs.statSync(file), lines = [file];
  if (s.isDirectory()) lines.push(`folder, ${fs.readdirSync(file).length} entries`);
  else {
    lines.push('size: ' + bytes(s.size));
    const length = media.duration(file);
    if (media.AUDIO.test(file)) lines.push('duration: ' + (length === null ? 'unknown' : clock(length)));
    if (/\.(png|jpe?g)$/i.test(file)) {
      try {
        const { width, height } = require('electron').nativeImage.createFromPath(file).getSize();
        if (width) lines.push(`picture: ${width}x${height}`);
      } catch {}
    }
  }
  lines.push('created: ' + when(s.birthtime), 'modified: ' + when(s.mtime));
  return lines.join('\n');
}

const str = d => ({ type: 'string', description: d });
const where = str('absolute path, or relative to the home folder');
const params = (properties, required = []) => ({ type: 'object', properties, required });

const tools = {
  list_dir: {
    description: 'List a folder. Folders end with "/". Any folder can be named: the user is asked for access.',
    parameters: params({ path: where, offset: { type: 'integer', description: 'first entry, for long folders' } }),
    async run({ path: p, offset }, cfg, signal) {
      const all = fs.readdirSync(await resolve(cfg, p, signal), { withFileTypes: true }).map(e => e.name + (e.isDirectory() ? '/' : ''));
      const from = Math.max(0, Number(offset) || 0), part = all.slice(from, from + 150);
      return (part.join('\n') || '(empty)') + (from + 150 < all.length ? `\n[${all.length} entries, more: offset=${from + 150}]` : '');
    }
  },
  file_info: {
    description: 'Size, creation and modification time of files or folders (at most 20), duration of audio, size of pictures. ' +
      'A track of the chat can be given by its name alone, from "[audio file: name]".',
    parameters: params({ paths: { type: 'array', items: where } }, ['paths']),
    async run({ paths }, cfg, signal) {
      const list = [].concat(paths || []).filter(Boolean);
      if (!list.length || list.length > 20) throw new Error('give 1 to 20 paths');
      const out = [];
      for (const p of list) {
        try { out.push(describeFile(chatAudio(p) || await resolve(cfg, p, signal))); }
        catch (e) { out.push(`${p}: ${e.message}`); }
        if (signal?.aborted) break;
      }
      return out.join('\n\n');
    }
  },
  read_file: {
    description: 'Read a text file. Long files come in parts: pass offset to continue.',
    parameters: params({ path: where, offset: { type: 'integer', description: 'first character' } }, ['path']),
    async run({ path: p, offset }, cfg, signal) {
      const file = await resolve(cfg, p, signal);
      if (fs.statSync(file).size > 2e6) throw new Error('file is larger than 2 MB');
      const text = fs.readFileSync(file, 'utf8');
      if (text.includes('\0')) throw new Error('not a text file');
      const from = Math.max(0, Number(offset) || 0), size = (Number(cfg.max_result_chars) || 6000) - 100;
      return text.slice(from, from + size) + (from + size < text.length ? `\n[more: offset=${from + size} of ${text.length}]` : '');
    }
  },
  write_file: {
    description: 'Create or replace a text file. Give the whole new content.',
    parameters: params({ path: where, content: str('full text of the file') }, ['path', 'content']),
    async run({ path: p, content }, cfg, signal) {
      if (typeof content !== 'string') throw new Error('content is missing');
      const file = await resolve(cfg, p, signal), old = exists(file);
      const cut = content.length > 1500 ? `\n… (${content.length - 1500} more characters not shown)` : '';
      if (!await ok(cfg, `${old ? 'Replace' : 'Create'} this file?\n${file}`, content.slice(0, 1500) + cut)) return 'The user denied the write.';
      if (signal?.aborted) return 'Cancelled.';
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (old) fs.copyFileSync(file, file + '.bak');
      fs.writeFileSync(file, content, 'utf8');
      return 'Saved.';
    }
  },
  manage_files: {
    description: 'Move, rename, copy, create folders, delete (to the recycle bin). Put many operations in one call (at most 40). Nothing is overwritten.',
    parameters: params({ operations: { type: 'array', items: params({
      op: { type: 'string', enum: ['move', 'copy', 'mkdir', 'delete'] }, from: where, to: where }, ['op']) } }, ['operations']),
    async run({ operations }, cfg, signal) {
      if (!Array.isArray(operations) || !operations.length || operations.length > 40) throw new Error('give 1 to 40 operations');
      const list = [];
      for (const o of operations) {
        const need = o.op === 'mkdir' ? ['to'] : o.op === 'delete' ? ['from'] : ['from', 'to'];
        if (!['move', 'copy', 'mkdir', 'delete'].includes(o.op) || need.some(k => !o[k])) throw new Error('bad operation: ' + JSON.stringify(o));
        const item = { op: o.op };
        for (const k of need) item[k] = await resolve(cfg, o[k], signal);
        if (['move', 'delete'].includes(o.op) && [real(cfg.home), ...granted()].includes(item.from)) throw new Error('an opened folder itself cannot be moved or deleted');
        if (item.from && [process.cwd(), __dirname].some(a => inside(item.from, real(a)))) throw new Error('this folder contains the app itself');
        if (['move', 'delete'].includes(o.op) && guard.holdsBlocked(cfg, item.from)) throw new Error(guard.message(item.from + ' (it holds a protected folder)'));
        list.push(item);
      }
      const text = list.map(o => [o.op, o.from, o.to].filter(Boolean).join('  →  ')).join('\n');
      if (!await ok(cfg, `Do these ${list.length} file operations?`, text)) return 'The user denied the operations.';
      const done = [];
      for (const o of list) {
        if (signal?.aborted) break;
        try {
          if (o.op === 'mkdir') fs.mkdirSync(o.to, { recursive: true });
          else if (o.op === 'delete') await require('electron').shell.trashItem(o.from);
          else {
            if (exists(o.to)) throw new Error('target exists');
            fs.mkdirSync(path.dirname(o.to), { recursive: true });
            if (o.op === 'copy') fs.cpSync(o.from, o.to, { recursive: true });
            else try { fs.renameSync(o.from, o.to); }
            catch (e) {                                       // another drive
              if (e.code !== 'EXDEV') throw e;
              fs.cpSync(o.from, o.to, { recursive: true }); fs.rmSync(o.from, { recursive: true });
            }
          }
          done.push('ok ' + o.op + ' ' + path.basename(o.from || o.to));
        } catch (e) { done.push(`FAILED ${o.op} ${o.from || o.to}: ${e.message}`); }
      }
      return done.join('\n') || 'Cancelled.';
    }
  },
  view_image: {
    description: 'Look at pictures (png, jpg), at most 4 per call. You will see them in the next message.',
    parameters: params({ paths: { type: 'array', items: where } }, ['paths']),
    async run({ paths }, cfg, signal, images) {
      const { nativeImage } = require('electron');
      const seen = [];
      for (const p of [].concat(paths || []).slice(0, 4)) {
        const file = await resolve(cfg, p, signal);
        let img = nativeImage.createFromPath(file);
        if (img.isEmpty()) { seen.push(`${file}: cannot open (only png and jpg)`); continue; }
        const { width, height } = img.getSize();
        if (Math.max(width, height) > 896) img = img.resize(width > height ? { width: 896 } : { height: 896 });
        images.push(img.toJPEG(85).toString('base64'));
        seen.push(`picture ${images.length}: ${file} (${width}x${height})`);
      }
      return seen.join('\n');
    }
  },
  run_command: {
    description: 'Run a console command or script (Windows: cmd.exe) in a folder, e.g. ffmpeg to process a picture. 2 minutes at most.',
    parameters: params({ command: str('the command line'), folder: where }, ['command']),
    async run({ command, folder }, cfg, signal) {
      command = String(command || '');
      if (!command || command.length > 1500) throw new Error('the command is empty or too long');
      const mode = cfg.command_sandbox ?? 'docker';
      if (!['docker', 'free'].includes(mode)) throw new Error('"command_sandbox" in tools.json must be "docker" or "free"');
      if (signal && refused.has(signal)) throw new Error('NO ACCESS was given in this reply, so no commands either');
      const cwd = await resolve(cfg, folder, signal);
      const all = mode === 'docker' ? mounts(cfg) : [];
      const m = all.find(x => inside(x.dir, cwd));
      if (mode === 'docker' && !m) throw new Error('this folder cannot be given to the sandbox');
      const title = mode === 'docker'
        ? 'Run this command in the Docker sandbox? It can change files in the opened folders.'
        : 'Run this command WITHOUT a sandbox? It can do everything you can, in ANY folder.';
      const allowed = cfg.auto_approve === true || await confirm(title, `${command}\n\nin ${cwd}`, { once: mode === 'free' });
      if (!allowed) return 'The user denied the command.';
      if (signal?.aborted) return 'Cancelled.';
      if (mode === 'docker' && cfg.docker_forget_shares === true) shares.record(all.map(x => x.dir));
      const r = mode === 'docker'
        ? await sandbox.inDocker(cfg, command, all, path.posix.join('/folders', m.alias, path.relative(m.dir, cwd).split(path.sep).join('/')), signal)
        : await sandbox.exec(command, [], { cwd, shell: true, signal });
      if (typeof r === 'string') return r;
      return `${r.why || 'exit code ' + r.code}\n${r.out}` + (mode === 'docker' ? `\nFolders:\n${folderMap(cfg)}` : '');
    }
  },
  sandbox_install: {
    description: 'Install programs into the command sandbox.',
    parameters: params({ packages: { type: 'array', items: str('name from the available list') } }, ['packages']),
    run: ({ packages }, cfg, signal) => sandbox.install(cfg, packages, signal)
  }
};

// list of skills for the system message: name and first line of each
const skills = home => {
  try {
    const dir = path.join(real(home), 'skills');
    return fs.readdirSync(dir).filter(f => f.endsWith('.md') && inside(real(home), real(path.join(dir, f)))).slice(0, 50).map(f => {
      const first = fs.readFileSync(path.join(dir, f), 'utf8').split('\n')[0].replace(/^[#\s\uFEFF]+/, '').trim();
      return `- skills/${f}: ${first.slice(0, 150)}`;
    });
  } catch { return []; }
};

module.exports = { tools, skills, folders: granted, folderMap };
