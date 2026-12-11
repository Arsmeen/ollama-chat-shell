const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const OutputParser = require('../renderer/parser.js');   // configured in main.js with parser-rules.json

// Get the path to the main history file
function handleFile(cfg) {
  const dir = cfg.history_dir || './chat_history';
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `ChatHistory.json.gz`);
}

// Get the path for a dated archive history file
function datedFile(cfg) {
  const dir = cfg.history_dir || './chat_history';
  const date = new Date().toISOString().slice(0, 10);
  let n = 0, file;
  do {
    file = path.join(dir, `ChatHistory_${date}${n ? '_' + n : ''}.json.gz`);
    n++;
  } while (fs.existsSync(file));
  return file;
}

// Limit the array by characters from the end (keep the fresh ones)
function limitByChars(arr, maxChars) {
  if (!maxChars || maxChars < 1000) return arr;
  let out = [];
  let len = 0;
  for (let i = arr.length - 1; i >= 0; i--) {
    const msg = JSON.stringify(arr[i]);
    len += msg.length;
    if (len > maxChars) break;
    out.unshift(arr[i]);
  }
  return out;
}

// Save a new entry (and rotate if needed)
function addEntry(cfg, entry) {
  const file = handleFile(cfg);
  let data = [];
  if (fs.existsSync(file)) {
    data = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
  }
  data.push({ ts: Date.now(), ...entry });

  // Size check
  const maxSize = (cfg.history_max_file_kb || 500) * 1024;
  const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(data)));
  if (gzBuf.length > maxSize) {
    // Trim the history
    const trimmed = limitByChars(data, cfg.history_max_chars || 3000);
    // Archive the old part into a separate dated file
    fs.writeFileSync(datedFile(cfg), gzBuf);
    // Overwrite the main file with only the fresh entries
    const newGz = zlib.gzipSync(Buffer.from(JSON.stringify(trimmed)));
    fs.writeFileSync(file, newGz);
  } else {
    fs.writeFileSync(file, gzBuf);
  }
}

// One history entry as prompt text. Thinking blocks are left out unless
// history_include_thoughts is true in config.json (they only waste context).
function formatEntry(cfg, e) {
  const ai = cfg.history_include_thoughts ? e.ai : OutputParser.stripThoughts(e.ai);
  return `User: ${e.user}\nAssistant: ${ai}`;
}

// Extract the array for the prompt context
function loadContext(cfg) {
  const file = handleFile(cfg);
  if (!fs.existsSync(file)) return cfg.start_prompt || '';
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
  const concat = raw.map(e => formatEntry(cfg, e)).join('\n');
  return (cfg.start_prompt || '') + '\n' + concat.slice(-(cfg.history_max_chars || 3000));
}

// Get all entries of the current history
function loadDayEntries(cfg) {
  const file = handleFile(cfg);
  return fs.existsSync(file)
    ? JSON.parse(zlib.gunzipSync(fs.readFileSync(file)))
    : [];
}

module.exports = { addEntry, loadContext, loadDayEntries, formatEntry };