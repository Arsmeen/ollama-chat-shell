// File tools. Nothing outside home_dir can be reached, also not through links.
const fs = require('fs');
const path = require('path');
const confirm = require('./confirm.js');

const exists = p => { try { fs.lstatSync(p); return true; } catch { return false; } };
const outside = (root, p) => { const r = path.relative(root, p); return r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r); };

function resolve(cfg, name) {
  const root = fs.realpathSync(cfg.home);
  const target = path.resolve(root, String(name || '.'));
  if (outside(root, target)) throw new Error('path is outside the home folder');
  let found = target;
  while (!exists(found)) found = path.dirname(found);
  const real = fs.realpathSync(found);                 // throws on a broken link
  if (outside(root, real)) throw new Error('path is outside the home folder');
  return path.join(real, path.relative(found, target));
}

const str = d => ({ type: 'string', description: d });
const rel = str('path relative to the home folder');

module.exports = {
  list_dir: {
    description: 'List a folder inside the home folder. Folders end with "/".',
    parameters: { type: 'object', properties: { path: rel } },
    run: ({ path: p }, cfg) => fs.readdirSync(resolve(cfg, p), { withFileTypes: true })
      .map(e => e.name + (e.isDirectory() ? '/' : '')).join('\n') || '(empty)'
  },
  read_file: {
    description: 'Read a text file inside the home folder. Long files come in parts: pass offset to continue.',
    parameters: { type: 'object', properties: { path: rel, offset: { type: 'integer', description: 'first character' } }, required: ['path'] },
    run({ path: p, offset }, cfg) {
      const file = resolve(cfg, p);
      if (fs.statSync(file).size > 2e6) throw new Error('file is larger than 2 MB');
      const text = fs.readFileSync(file, 'utf8');
      if (text.includes('\0')) throw new Error('not a text file');
      const from = Math.max(0, Number(offset) || 0), size = (Number(cfg.max_result_chars) || 6000) - 100;
      const more = from + size < text.length;
      return text.slice(from, from + size) + (more ? `\n[more: offset=${from + size} of ${text.length}]` : '');
    }
  },
  write_file: {
    description: 'Create or replace a text file inside the home folder. Give the whole new content. The user is asked to allow it.',
    parameters: { type: 'object', properties: { path: rel, content: str('full text of the file') }, required: ['path', 'content'] },
    async run({ path: p, content }, cfg, signal) {
      if (typeof content !== 'string') throw new Error('content is missing');
      const file = resolve(cfg, p), old = fs.existsSync(file);
      const cut = content.length > 1500 ? `\n… (${content.length - 1500} more characters not shown)` : '';
      if (cfg.auto_approve !== true && !await confirm(`${old ? 'Replace' : 'Create'} this file?\n${file}`, content.slice(0, 1500) + cut)) return 'The user denied the write.';
      if (signal?.aborted) return 'Cancelled.';
      const target = resolve(cfg, p);                  // checked again after the dialog
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (old) fs.copyFileSync(target, target + '.bak');
      fs.writeFileSync(target, content, 'utf8');
      return 'Saved.';
    }
  }
};

// list of skills for the system message: name and first line of each
module.exports.skills = home => {
  try {
    const dir = resolve({ home }, 'skills');
    return fs.readdirSync(dir).filter(f => f.endsWith('.md')).slice(0, 50).map(f => {
      const first = fs.readFileSync(resolve({ home }, 'skills/' + f), 'utf8').split('\n')[0].replace(/^[#\s\uFEFF]+/, '').trim();
      return `- skills/${f}: ${first.slice(0, 150)}`;
    });
  } catch { return []; }
};
