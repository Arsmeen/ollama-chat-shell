// logging.js
const iconv = require('iconv-lite');

/**
 * Universal output that automatically
 * re-encodes text for old Windows consoles.
 *
 * Example:
 *   const log = require('./logging');
 *   log('Hello, world!', 42);
 */
function log(...args) {
  const msg = args.join(' ');
  if (process.platform === 'win32') {
    const enc  = process.env.TERM_PROGRAM ? 'cp1251' : 'cp866';
    const buff = iconv.encode(msg + '\n', enc);   // ← correct
    process.stdout.write(buff);
  } else {
    console.log(msg);
  }
}

module.exports = log;          // export as the default function
