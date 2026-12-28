// A reply made in several tool rounds has many thought blocks. Join everything from the first
// thought to the last one into a single block; pictures stay visible after it.
function merge(text, open = '```thoughts\n', close = '\nendthouts```\n') {
  const from = text.indexOf(open), to = text.lastIndexOf(close);
  if (from < 0 || to < from || text.indexOf(open, from + open.length) < 0) return text;   // at most one block
  let inner = text.slice(from + open.length, to).split(open).join('\n').split(close).join('\n');
  // tool frames and the pictures / tracks, in their order
  const shown = /^(~{4,})tool-[\w-]+\n[\s\S]*?\n\1\n?|^`(?:🖼|🎵) [^`\n]*`\n?/gm;
  const pictures = inner.match(shown) || [];
  inner = inner.replace(shown, '').replace(/\n{3,}/g, '\n\n');
  return text.slice(0, from) + open + inner + close + pictures.join('') + text.slice(to + close.length);
}
module.exports = { merge };
