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
  const ts = Date.now();                       // also the name of the entry when it is deleted
  data.push({ ts, ...entry });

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
  return ts;
}

// the pictures and tracks a reply made (only the app's own marks, not what it only thought about)
function replyFiles(entry) {
  const text = OutputParser.stripThoughts(String(entry?.ai ?? ''));
  return [...new Set([...forModelSource(text).matchAll(/`(?:🖼|🎵) (chat-(?:image|audio):[\w.%-]+)`/g)].map(m => m[1]))];
}
const forModelSource = text => text.replace(/^(~{4,})tool-[\w-]+\n[\s\S]*?\n\1[ \t]*(?:\n|$)/gm, '');

const findEntry = (cfg, ts) => loadDayEntries(cfg).find(e => e.ts === ts) || null;

// takes one message and its reply out of the history, and so out of the context
function removeEntry(cfg, ts) {
  const data = loadDayEntries(cfg), rest = data.filter(e => e.ts !== ts);
  if (rest.length === data.length) return false;
  fs.writeFileSync(handleFile(cfg), zlib.gzipSync(Buffer.from(JSON.stringify(rest))));
  return true;
}

// Text as the model should read it: without the tool frames made for the person, and with
// audio addresses turned into plain file names (the model garbled the encoded ones).
function forModel(text) {
  return String(text ?? '')
    .replace(/^(~{4,})tool-[\w-]+\n[\s\S]*?\n\1[ \t]*(?:\n|$)/gm, '')
    .replace(/`?📎 chat-attach:([\w.%-]+)`?/g, (m, name) => {
      try { return `[image file: ${decodeURIComponent(name)}]`; } catch { return m; }
    })
    .replace(/`?🎵 (chat-audio:[\w.%-]+)`?/g, (m, url) => {
      try { return `[audio file: ${decodeURIComponent(url.slice(11)).split('/').pop()}]`; }
      catch { return m; }
    });
}

// One history entry as prompt text. Thinking blocks are left out unless
// history_include_thoughts is true in config.json (they only waste context).
function formatEntry(cfg, e) {
  const ai = cfg.history_include_thoughts ? e.ai : OutputParser.stripThoughts(e.ai);
  return `User: ${forModel(e.user)}\nAssistant: ${forModel(ai)}`;
}

/*
 * Which history entries go into the prompt: WHOLE messages (a pair "user + reply") only.
 *
 * history_max_chars  - the most characters the context may have.
 * history_max_hold   - reserve (in characters, 0 = off). When the context grows over
 *                      history_max_chars, the oldest messages are cut off until only
 *                      history_max_chars - history_max_hold are left. The new messages then
 *                      just get added at the end, and the beginning of the context stays
 *                      exactly the same until the limit is reached again.
 *
 * Why: Ollama can skip processing the part of the prompt that is the same as in the previous
 * request (the prefix). A context that slides by one message with every request has a different
 * beginning each time, so the whole history has to be processed again and again; with a
 * reserve the beginning stays unchanged for many requests in a row.
 *
 * Nothing has to be stored between requests: the entries are walked through from the oldest one
 * in the order they were added, applying the rule after each of them. The result is the same
 * as if the previous start had been remembered, also after a restart of the app.
 *
 * Returns the index of the first entry that goes into the context.
 */
function selectContextStart(cfg, texts) {
  const max    = cfg.history_max_chars || 3000;
  const hold   = Math.min(Math.max(Number(cfg.history_max_hold) || 0, 0), max);
  const target = max - hold;
  const size   = texts.map(t => t.length + 1);        // +1: the line break between entries

  let start = 0, total = 0;
  for (let i = 0; i < texts.length; i++) {
    total += size[i];
    if (total <= max) continue;

    while (start < i && total > target) { total -= size[start]; start++; }   // make room, keep the newest
    if (total > max) { total -= size[i]; start = i + 1; }                    // the newest alone does not fit
  }
  return start;
}

let lastStartTs = null;                                // for the log line only

// Extract the array for the prompt context
function loadContext(cfg) {
  const file = handleFile(cfg);
  if (!fs.existsSync(file)) return cfg.start_prompt || '';
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
  const texts = raw.map(e => formatEntry(cfg, e));
  const start = selectContextStart(cfg, texts);
  const concat = texts.slice(start).join('\n');

  const startTs = raw[start] ? raw[start].ts ?? start : null;
  console.log(`[history] context: ${raw.length - start} of ${raw.length} messages, ${concat.length.toLocaleString('en')} chars, ` +
              (lastStartTs === null ? 'first request' : startTs === lastStartTs ? 'beginning unchanged' : 'beginning moved'));
  lastStartTs = startTs;

  return (cfg.start_prompt || '') + '\n' + concat;
}

// Get all entries of the current history
function loadDayEntries(cfg) {
  const file = handleFile(cfg);
  return fs.existsSync(file)
    ? JSON.parse(zlib.gunzipSync(fs.readFileSync(file)))
    : [];
}

module.exports = { findEntry, removeEntry, replyFiles, addEntry, loadContext, loadDayEntries, formatEntry, selectContextStart, forModel };