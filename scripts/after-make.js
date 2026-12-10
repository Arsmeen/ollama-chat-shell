const path = require('path');
const fs = require('fs');
const AdmZip = require('adm-zip');

// Folder containing the archives (check the path!)
const zipsDir = path.join(__dirname, '..', 'out', 'make', 'zip', 'win32', 'x64');
const configPath = path.join(__dirname, '..', 'config.json');
const parseRulesPath = path.join(__dirname, '..', 'parser-rules.json');

if (!fs.existsSync(configPath)) {
  console.error('Not found config.json:', configPath);
  process.exit(1);
}
if (!fs.existsSync(parseRulesPath)) {
  console.error('Not found parser-rules.json:', parseRulesPath);
  process.exit(1);
}

const files = fs.readdirSync(zipsDir)
  .filter(f => /^SoulChat-win32-x64.*\.zip$/.test(f));

if (files.length === 0) {
  console.log('No archives found in:', zipsDir);
  process.exit(0);
}

// Add config.json and parser-rules.json to every archive
files.forEach(f => {
  const zipPath = path.join(zipsDir, f);
  const zip = new AdmZip(zipPath);
  zip.addLocalFile(configPath, '');
  zip.addLocalFile(parseRulesPath, '');
  zip.writeZip(zipPath);
  console.log('Adding config.json and parser-rules.json to:', zipPath);
});

console.log('Ready!');
