// Docker Desktop remembers every folder that was mounted (FilesharingDirectories).
// record() notes the ones the chat brought in; run as a script (when the chat quits) it removes them.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const settings = () => process.env.DOCKER_SETTINGS || path.join(process.env.APPDATA || '', 'Docker', 'settings-store.json');
const ours = () => path.resolve('sandbox', 'shares.json');
const read = (file, other) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return other; } };
const key = p => path.resolve(String(p)).toLowerCase();

// call before a container starts: folders not yet in Docker's list are the chat's
function record(dirs) {
  const list = read(settings(), {}).FilesharingDirectories;
  if (!Array.isArray(list)) return;
  const known = new Set(list.map(key)), mine = read(ours(), []);
  const add = dirs.filter(d => !known.has(key(d)) && !mine.some(m => key(m) === key(d)));
  if (!add.length) return;
  fs.mkdirSync(path.dirname(ours()), { recursive: true });
  fs.writeFileSync(ours(), JSON.stringify([...mine, ...add]));
}

function forget() {
  const mine = read(ours(), []);
  if (!mine.length) return;
  const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', timeout: 120000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let running = null;
  try { running = docker('ps', '-q').trim(); } catch {}          // null: the engine is not running
  if (running) return;                                            // other containers work: try next time
  if (running !== null) docker('desktop', 'stop');                // a running Docker would write its list back
  const conf = read(settings());
  if (!Array.isArray(conf?.FilesharingDirectories)) return;
  const drop = new Set(mine.map(key));
  conf.FilesharingDirectories = conf.FilesharingDirectories.filter(d => !drop.has(key(d)));
  fs.writeFileSync(settings() + '.tmp', JSON.stringify(conf, null, 2));
  fs.renameSync(settings() + '.tmp', settings());
  fs.rmSync(ours(), { force: true });
}

module.exports = { record };
if (require.main === module) try { forget(); } catch (e) { console.warn('[forget-shares]', e.message); }
