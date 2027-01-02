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
  const open = [cfg.home, path.join(historyDir(), 'images'), path.join(historyDir(), 'imagesattached')].map(real);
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

const isLink = p => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };     // junctions too

// delete and move work on a link itself, not on the file or folder it points to
async function ownPath(cfg, name, signal, op) {
  const base = path.basename(String(name));
  if (['move', 'delete'].includes(op) && base && base !== '.' && base !== '..') {
    const parent = path.dirname(String(name));
    if (isLink(path.join(locate(cfg, parent), base))) return path.join(await resolve(cfg, parent, signal), base);
  }
  return resolve(cfg, name, signal);
}

// all files below a folder with one of the endings; links to folders are not followed
function filesBelow(dir, endings, recursive, out = [], depth = 0) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (recursive && depth < 12) filesBelow(p, endings, recursive, out, depth + 1); }
    else if (endings.some(x => e.name.toLowerCase().endsWith(x))) out.push(p);
    if (out.length > 3000) throw new Error('more than 3000 files: choose a smaller folder');
  }
  return out;
}
const sameFile = (a, b) => {
  try {
    const x = fs.statSync(a, { bigint: true }), y = fs.statSync(b, { bigint: true });     // follows links
    return x.ino === y.ino && x.dev === y.dev;
  } catch { return false; }
};
const taken = p => { try { fs.lstatSync(p); return true; } catch { return false; } };      // a broken link too

// a track of the chat itself, named as in "[audio file: name]": no folder access is needed to look at it
function chatAudio(name) {
  const wanted = String(name).trim().replace(/^\[audio file:\s*|\]$/g, '');
  if (!wanted || /[\\/]/.test(wanted)) return null;
  const picture = String(name).trim().replace(/^\[image file:\s*|\]$/g, '');
  return [...['reference', 'output'].map(d => path.join(historyDir(), 'audio', d, wanted)),
    path.join(historyDir(), 'images', picture), path.join(historyDir(), 'imagesattached', picture)].find(exists) || null;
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

// keeps every earlier version: name.bak1, name.bak2, ... (the highest number is the newest)
function backup(file) {
  const prefix = (path.basename(file) + '.bak').toLowerCase();
  const numbers = fs.readdirSync(path.dirname(file)).map(n => n.toLowerCase())
    .filter(n => n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length))).map(n => Number(n.slice(prefix.length)));
  const copy = `${file}.bak${Math.max(0, ...numbers) + 1}`;
  fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
  return copy;
}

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
      const copy = old ? backup(file) : null;
      fs.writeFileSync(file, content, 'utf8');
      return copy ? `Saved. The previous version: ${path.basename(copy)}` : 'Saved.';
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
        for (const k of need) item[k] = k === 'from' ? await ownPath(cfg, o[k], signal, o.op) : await resolve(cfg, o[k], signal);
        if (['move', 'delete'].includes(o.op) && [real(cfg.home), ...granted()].includes(item.from)) throw new Error('an opened folder itself cannot be moved or deleted');
        if (item.from && [process.cwd(), __dirname].some(a => inside(item.from, real(a)))) throw new Error('this folder contains the app itself');
        if (['move', 'delete'].includes(o.op) && !isLink(item.from) && guard.holdsBlocked(cfg, item.from)) throw new Error(guard.message(item.from + ' (it holds a protected folder)'));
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
  make_links: {
    description: 'Make links to files instead of copying them (e.g. model files for another ComfyUI): for single files, or for every ' +
      '.safetensors of a folder and its subfolders. The links lie right in the destination folder; existing files stay. ' +
      'Windows may ask the user for administrator rights.',
    parameters: params({ source: str('folder with the real files, or one file'), destination: str('folder that gets the links'),
      files: { type: 'array', items: where, description: 'single files to link, instead of or besides source' },
      link_type: { type: 'string', enum: ['symlink', 'hardlink'], description: 'default symlink; hardlink needs the same drive' },
      extensions: { type: 'array', items: { type: 'string' }, description: 'of a source folder, default [".safetensors"]' },
      subfolders: { type: 'boolean', description: 'also take files of subfolders, default true' },
      preview: { type: 'boolean', description: 'only tell what would be done' } }, ['destination']),
    async run({ source, files, destination, link_type, extensions, subfolders, preview }, cfg, signal) {
      const to = await resolve(cfg, destination, signal);
      if (exists(to) && !fs.statSync(to).isDirectory()) throw new Error('the destination is a file');
      const chosen = [];
      let folder = null;
      for (const item of [source, ...[].concat(files || [])].filter(Boolean)) {
        const p = await resolve(cfg, item, signal);
        if (!exists(p)) throw new Error('does not exist: ' + p);
        if (!fs.statSync(p).isDirectory()) chosen.push(p);
        else if (item === source) folder = p;
        else throw new Error('"files" takes files, not folders: ' + p);
      }
      if (!folder && !chosen.length) throw new Error('give "source" (a folder or a file) or "files"');
      if (folder) {
        if (inside(folder, to) || inside(to, folder)) throw new Error('one folder lies inside the other');
        const endings = [].concat(extensions || ['.safetensors']).map(x => '.' + String(x).toLowerCase().replace(/^[*.]+/, ''));
        chosen.push(...filesBelow(folder, endings, subfolders !== false).sort());
      }
      const hard = link_type === 'hardlink', plan = [], used = new Set();
      let skipped = 0;
      for (const file of new Set(chosen)) {
        const target = real(file);                              // a link in the source must not lead into closed places
        if (!exists(target) || forbidden(cfg, target) || guard.blocked(cfg, target)) { skipped++; continue; }
        // a taken name gets the name of the source's subfolder in front
        const names = [path.basename(file), `${path.basename(path.dirname(file))}_${path.basename(file)}`];
        let link = null;
        for (const name of names) {
          const p = path.join(to, name);
          if (taken(p) && sameFile(p, file)) break;              // already linked
          if (!taken(p) && !used.has(name.toLowerCase())) { link = p; used.add(name.toLowerCase()); break; }
        }
        if (link) plan.push([file, link]); else skipped++;
      }
      const list = plan.slice(0, 30).map(([f, l]) => `${path.basename(l)}  <-  ${f}`).join('\n') + (plan.length > 30 ? `\n… and ${plan.length - 30} more` : '');
      if (!plan.length) return `Nothing to link (${skipped} already there or skipped).`;
      if (preview) return `Would create ${plan.length} ${hard ? 'hard' : 'symbolic'} links in ${to}, skip ${skipped}:\n${list}`;
      if (!await ok(cfg, `Create ${plan.length} ${hard ? 'hard' : 'symbolic'} links in ${to}?`, list)) return 'The user denied it.';
      fs.mkdirSync(to, { recursive: true });
      let made = 0;
      const failed = [];
      for (const [i, [file, link]] of plan.entries()) {
        if (signal?.aborted) break;
        try { if (hard) fs.linkSync(file, link); else fs.symlinkSync(file, link, 'file'); made++; }
        catch (e) {
          if (e.code === 'EPERM' && !hard) {
            if (process.platform !== 'win32') return `Error: symbolic links are not allowed here (${made} made).`;
            // the usual UAC question, once for all the remaining links
            const rest = plan.slice(i);
            const allowed = await require('./elevate.js').linkAsAdmin(rest, signal);
            const done = rest.filter(([f, l]) => isLink(l) && sameFile(l, f)).length;
            made += done;
            if (!allowed && !done && !signal?.aborted) return `Error: administrator rights were not given (${made} links made). ` +
              'Without them: switch on Developer Mode in Windows, or use link_type "hardlink" within one drive.';
            if (done < rest.length) failed.push(`${rest.length - done} links could not be made with administrator rights`);
            break;
          }
          if (e.code === 'EXDEV') return 'Error: hard links only work within one drive. Use link_type "symlink".';
          failed.push(`${path.basename(link)}: ${e.message}`);
        }
      }
      return `Created ${made} links, skipped ${skipped}.` + (failed.length ? `\nFailed:\n${failed.slice(0, 10).join('\n')}` : '') +
        (signal?.aborted ? '\nCancelled.' : '');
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

module.exports = { tools, skills, folders: granted, folderMap, resolve };
