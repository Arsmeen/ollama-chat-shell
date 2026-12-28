const path = require('path');
const fs = require('fs');
const AdmZip = require('adm-zip');

// Folder containing the archives (check the path!)
const zipsDir = path.join(__dirname, '..', 'out', 'make', 'zip', 'win32', 'x64');
const configPath = path.join(__dirname, '..', 'config.json');
const parseRulesPath = path.join(__dirname, '..', 'parser-rules.json');
const toolsConfigPath = path.join(__dirname, '..', 'tools.json');

if (!fs.existsSync(configPath)) {
  console.error('Not found config.json:', configPath);
  process.exit(1);
}
if (!fs.existsSync(parseRulesPath)) {
  console.error('Not found parser-rules.json:', parseRulesPath);
  process.exit(1);
}

if (!fs.existsSync(toolsConfigPath)) {
  console.error('Not found tools.json:', toolsConfigPath);
  process.exit(1);
}

const files = fs.readdirSync(zipsDir)
  .filter(f => /^SoulChat-win32-x64.*\.zip$/.test(f));

if (files.length === 0) {
  console.log('No archives found in:', zipsDir);
  process.exit(0);
}

// IMPORTANT: a new file or folder that the app needs next to the exe must be added here.
const root = path.join(__dirname, '..');
const json = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));

const folders = [['lib/tools', 'lib/tools'], ['mcp-servers', 'mcp-servers'], ['comfy_nodes', 'comfy_nodes']];          // [folder on disk, folder in the archive]
const extra = [];                                      // single files

// skills of the model (only them, not the other files of the home folder)
const home = json(toolsConfigPath).home_dir;
if (home && !path.isAbsolute(home)) folders.push([path.join(home, 'skills'), path.join(home, 'skills')]);

// prompt files named in system_prompt
for (const item of [].concat(json(configPath).system_prompt ?? [])) {
  const m = /^file:\s*(.+)$/i.exec(item) || /^(\S+\.(?:md|markdown|txt|json|ya?ml|prompt))$/i.exec(item);
  if (!m || path.isAbsolute(m[1])) continue;
  if (fs.existsSync(path.join(root, m[1]))) extra.push(m[1].trim());
  else console.warn('WARNING: prompt file not found:', m[1]);
}
if (fs.existsSync(path.join(root, 'theme.json'))) extra.push('theme.json');

// Add needed files to every archive
files.forEach(f => {
  const zipPath = path.join(zipsDir, f);
  const zip = new AdmZip(zipPath);
  zip.addLocalFile(configPath, '');
  zip.addLocalFile(parseRulesPath, '');
  zip.addLocalFile(toolsConfigPath, '');
  for (const name of extra) {
    const dir = path.dirname(name);
    zip.addLocalFile(path.join(root, name), dir === '.' ? '' : dir);
  }
  for (const [from, to] of folders) {
    const dir = path.join(root, from);
    if (fs.existsSync(dir)) zip.addLocalFolder(dir, to.replace(/\\/g, '/').replace(/^\.\//, ''));
  }
  zip.writeZip(zipPath);
  console.log('Added configs, lib/tools, skills and prompt files to:', zipPath);
});

console.log('Ready!');
