// A reply made in several tool rounds has many thought blocks. Join everything from the first
// thought to the last one into a single block; pictures stay visible after it.
function merge(text, open = '```thoughts\n', close = '\nendthouts```\n') {
  const from = text.indexOf(open), to = text.lastIndexOf(close);
  if (from < 0 || to < from || text.indexOf(open, from + open.length) < 0) return text;   // at most one block
  let inner = text.slice(from + open.length, to).split(open).join('\n').split(close).join('\n');
  const pictures = inner.match(/`(🖼|🎵) [^`\n]*`\n?/g) || [];
  inner = inner.replace(/`(🖼|🎵) [^`\n]*`\n?/g, '').replace(/\n{3,}/g, '\n\n');
  return text.slice(0, from) + open + inner + close + pictures.join('') + text.slice(to + close.length);
}
module.exports = { merge };
