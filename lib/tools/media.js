// Length of an audio file in seconds, read from the file itself (no extra packages).
// mp3, wav, flac, ogg/opus, m4a/mp4. null = not known.
const fs = require('fs');

const AUDIO = /\.(mp3|wav|flac|ogg|oga|opus|m4a|mp4|aac)$/i;

function wav(b) {
  let rate = 0;
  for (let p = 12; p + 8 <= b.length;) {
    const id = b.toString('latin1', p, p + 4), size = b.readUInt32LE(p + 4);
    if (id === 'fmt ') rate = b.readUInt32LE(p + 16);              // bytes per second
    if (id === 'data') return rate ? Math.min(size, b.length - p - 8) / rate : null;
    p += 8 + size + (size & 1);
  }
  return null;
}

function flac(b, start) {
  const p = start + 8;                                             // STREAMINFO is always the first block
  const rate = (b[p + 10] << 12) | (b[p + 11] << 4) | (b[p + 12] >> 4);
  const samples = (b[p + 13] & 15) * 2 ** 32 + b.readUInt32BE(p + 14);
  return rate && samples ? samples / rate : null;
}

// every frame is counted: right for any bitrate, with or without a length in the header
function mp3(b, start) {
  const rates = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  const bitrates = {                                               // kbit/s, [MPEG1 or 2][layer]
    '1-1': [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], '1-2': [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    '1-3': [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], '2-1': [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    '2-2': [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], '2-3': [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
  const frame = p => {
    if (p + 4 > b.length || b[p] !== 0xff || (b[p + 1] & 0xe0) !== 0xe0) return null;
    const version = (b[p + 1] >> 3) & 3, layer = 4 - ((b[p + 1] >> 1) & 3), br = b[p + 2] >> 4, sr = (b[p + 2] >> 2) & 3, pad = (b[p + 2] >> 1) & 1;
    if (version === 1 || layer === 4 || br === 0 || br === 15 || sr === 3) return null;
    const rate = rates[version][sr], bit = bitrates[`${version === 3 ? 1 : 2}-${layer}`][br - 1] * 1000;
    const samples = layer === 1 ? 384 : layer === 3 && version !== 3 ? 576 : 1152;
    const size = layer === 1 ? (Math.floor(12 * bit / rate) + pad) * 4 : Math.floor(samples / 8 * bit / rate) + pad;
    return { size, seconds: samples / rate };
  };
  let total = 0, found = false;
  for (let p = start; p + 4 <= b.length;) {
    const f = frame(p);
    // the first frame has to be followed by another one, so that stray bytes are not taken for sound
    if (!f || (!found && p + f.size + 4 <= b.length && !frame(p + f.size))) { p++; continue; }
    found = true; total += f.seconds; p += f.size;
  }
  return found ? total : null;
}

// Ogg: the position of the last page, in samples
function ogg(b) {
  const opus = b.indexOf('OpusHead'), vorbis = b.indexOf('\x01vorbis');
  const rate = opus >= 0 ? 48000 : vorbis >= 0 ? b.readUInt32LE(vorbis + 12) : 0;
  const last = b.lastIndexOf('OggS');
  if (!rate || last < 0) return null;
  const skip = opus >= 0 ? b.readUInt16LE(opus + 10) : 0;
  return (Number(b.readBigUInt64LE(last + 6)) - skip) / rate;
}

// MP4 / M4A: the movie header inside "moov"
function mp4(b) {
  const box = (from, to, name) => {
    for (let p = from; p + 8 <= to;) {
      let size = b.readUInt32BE(p), head = 8;
      if (size === 1) { size = Number(b.readBigUInt64BE(p + 8)); head = 16; }
      if (size === 0) size = to - p;
      if (size < head) return null;
      if (b.toString('latin1', p + 4, p + 8) === name) return [p + head, p + size];
      p += size;
    }
    return null;
  };
  const moov = box(0, b.length, 'moov'), mvhd = moov && box(moov[0], moov[1], 'mvhd');
  if (!mvhd) return null;
  const p = mvhd[0], long = b[p] === 1;
  const scale = b.readUInt32BE(p + (long ? 20 : 12));
  const length = long ? Number(b.readBigUInt64BE(p + 24)) : b.readUInt32BE(p + 16);
  return scale ? length / scale : null;
}

function duration(file) {
  if (!AUDIO.test(file) || fs.statSync(file).size > 5e8) return null;
  try {
    const b = fs.readFileSync(file);
    // an ID3 tag may stand in front of mp3 (and sometimes flac)
    const start = b.toString('latin1', 0, 3) === 'ID3' ? 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]) : 0;
    const kind = b.toString('latin1', start, start + 4);
    if (kind === 'fLaC') return flac(b, start);
    if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE') return wav(b);
    if (kind === 'OggS') return ogg(b);
    if (b.toString('latin1', 4, 8) === 'ftyp') return mp4(b);
    return /\.mp3$/i.test(file) ? mp3(b, start) : null;
  } catch { return null; }                                         // a damaged file
}

module.exports = { duration, AUDIO };
