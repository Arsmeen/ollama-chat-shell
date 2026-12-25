// system_prompt: a string, or a list of texts and files ("file:name.md" or just "name.md")
const fs = require('fs');
const path = require('path');
const iconv = require('iconv-lite');

function read(file) {
  const buf = fs.readFileSync(file);
  if (buf[0] === 0xFF && buf[1] === 0xFE) return iconv.decode(buf, 'utf16le');
  if (buf.includes(0)) throw new Error('not a text file');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return iconv.decode(buf, 'win1251'); }
}

function load(value, dirs) {
  const parts = [], report = [];
  for (const item of [].concat(value ?? [])) {
    const s = String(item).trim();
    const m = /^file:\s*(.+)$/i.exec(s) || /^([^\s]+\.(?:md|markdown|txt|json|ya?ml|prompt))$/i.exec(s);
    if (!m) { if (s) parts.push(s); continue; }
    const name = m[1].trim();
    try {
      const file = dirs.map(d => path.resolve(d, name)).find(f => fs.existsSync(f));
      if (!file) throw new Error('file not found');
      const text = read(file).trim();
      if (!text) throw new Error('file is empty');
      parts.push(text);
      report.push(`✅ ${name} (${text.length} chars)`);
    } catch (e) { report.push(`⚠️ ${name}: ${e.message}`); }
  }
  const text = parts.join('\n\n');
  return { text, notice: report.length ? `System prompt, ${text.length} chars:\n${report.join('\n')}` : '' };
}
module.exports = { load };
