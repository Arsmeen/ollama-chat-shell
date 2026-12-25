// Color themes. theme.json (next to config.json) keeps the chosen theme and all palettes.
const fs = require('fs');
const path = require('path');

const KEYS = 'bg text panel border input accent sys-bg sys-text user-bg user-text user-border ai-bg ai-text ai-border code-bg code-head code-text thought-bg thought-head'.split(' ');
const make = list => Object.fromEntries(list.split(' ').map((c, i) => [KEYS[i], c]));
const PRESETS = {
  light: make('#ffffff #000000 #eeeeee #dddddd #ffffff #007bff #f2f2f2 #555555 #ffffff #000000 #dcdcdc #e8f4ff #034c7c #c2e1ff #fffef1 #f6ffe8 #000000 #fafafa #eeeeee'),
  dark:  make('#1e1f22 #e3e3e3 #35373c #44464d #2b2d31 #2f6fd0 #2b2d31 #b5bac1 #33353a #eeeeee #4a4d55 #1f2b3a #cfe6ff #2f4a66 #23271f #2d3328 #e8eadf #26272b #303136'),
  beige: make('#f5eedc #3b3128 #e8dcc0 #d5c6a5 #fbf6e9 #8a6d3b #ebe1c8 #6b5d49 #fffaf0 #3b3128 #d9caa8 #efe3c6 #4a3a22 #d3bf93 #fbf5e4 #efe5cb #33291d #f1e8d3 #e6d9bb')
};
const file = () => path.join(process.cwd(), 'theme.json');

// "custom" is the palette of the color editor; base = the preset it was made from
function load() {
  let saved = {}, broken = false;
  try { if (fs.existsSync(file())) saved = JSON.parse(fs.readFileSync(file(), 'utf8').replace(/^\uFEFF/, '')); }
  catch (e) { broken = true; console.warn('[theme] theme.json is invalid:', e.message); }
  const themes = {};
  for (const n of Object.keys(PRESETS)) themes[n] = { ...PRESETS[n], ...saved.themes?.[n] };
  if (saved.themes?.custom) themes.custom = { ...PRESETS.light, ...saved.themes.custom };
  return { theme: themes[saved.theme] ? saved.theme : 'light', base: PRESETS[saved.base] ? saved.base : 'light', themes, broken };
}
function write({ theme, base, themes, broken }) {
  if (!broken) fs.writeFileSync(file(), JSON.stringify({ theme, base, themes }, null, 2));
}
function save(name) {
  const t = load();
  write({ ...t, theme: name || t.theme });
}
// switches to the custom palette; the first time it is a copy of the theme in use
function startCustom() {
  const t = load();
  if (!t.themes.custom) { t.themes.custom = { ...t.themes[t.theme] }; t.base = t.theme; }
  write({ ...t, theme: 'custom' });
}
function saveCustom(colors) {
  const t = load();
  t.themes.custom = { ...t.themes.custom, ...colors };
  write({ ...t, theme: 'custom' });
}
function reset(base) {
  if (!PRESETS[base]) return;
  const t = load();
  t.themes.custom = { ...PRESETS[base] };
  write({ ...t, base, theme: 'custom' });
}
function current() {
  const t = load();
  const colors = t.themes[t.theme];
  const [r, g, b] = [1, 3, 5].map(i => parseInt(String(colors.bg).slice(i, i + 2), 16));
  return { theme: t.theme, base: t.base, broken: t.broken, colors, dark: r * 0.3 + g * 0.6 + b * 0.1 < 128 };
}
module.exports = { load, save, startCustom, saveCustom, reset, current, file };
