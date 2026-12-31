'use strict';
// Menu "Tools": call one of the model's tools by hand and see what it answers.
(() => {
  let tools = [], overlay = null, running = false;
  const kept = new Map();                              // what was typed for a tool, while the app runs
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;      // tool texts are shown as text only
    return e;
  };
  let ui = null;

  function build() {
    overlay = el('div'); overlay.id = 'toolTester';
    const box = el('div', 'tt-box'), head = el('div', 'tt-row');
    ui = { select: el('select'), about: el('div', 'tt-about'), fields: el('div'), raw: el('textarea'), run: el('button', '', 'Run'),
      stop: el('button', '', 'Cancel'), status: el('span', 'tt-status'), out: el('pre', 'tt-out'), media: el('div', 'tt-media') };
    const close = el('button', '', '✕'); close.title = 'Close (a running tool goes on)';
    close.onclick = () => { overlay.hidden = true; };
    head.append(ui.select, close);
    const raw = el('details');
    ui.raw.rows = 4; ui.raw.placeholder = '{"name": "value"}  — used instead of the fields when not empty';
    raw.append(el('summary', '', 'Arguments as JSON'), ui.raw);
    const actions = el('div', 'tt-row tt-actions'); actions.append(ui.run, ui.stop, ui.status);
    const copy = el('button', 'tt-copy', 'copy answer');
    copy.onclick = () => navigator.clipboard.writeText(ui.out.textContent).catch(e => console.warn('[copy]', e.message));
    box.append(head, ui.about, ui.fields, raw, actions, copy, ui.out, ui.media);
    overlay.appendChild(box);
    overlay.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') overlay.hidden = true; });
    document.body.appendChild(overlay);
    ui.select.onchange = () => show(ui.select.value);
    ui.run.onclick = run;
    ui.stop.onclick = () => window.api.toolStop();
    ui.stop.disabled = true;
  }

  // one input per parameter of the tool's schema
  function field(name, s, required) {
    const row = el('label', 'tt-field');
    const type = Array.isArray(s.type) ? s.type[0] : s.type;
    row.append(el('span', 'tt-name', name + (required ? ' *' : '')), el('span', 'tt-hint', [type, s.description].filter(Boolean).join(' · ')));
    let input;
    if (s.enum || type === 'boolean') {
      input = el('select');
      for (const v of ['', ...(s.enum || ['true', 'false'])]) input.appendChild(new Option(v === '' ? '—' : v, v));
    } else if (type === 'integer' || type === 'number') {
      input = el('input'); input.type = 'number'; input.step = type === 'integer' ? '1' : 'any';
    } else if (type === 'string' && !/^(content|prompt|negative|lyrics|style|command|code)$/.test(name)) {
      input = el('input'); input.type = 'text';
    } else {
      input = el('textarea'); input.rows = 3;
      if (type === 'array') input.placeholder = s.items?.type === 'string' ? 'one per line, or JSON' : 'JSON, e.g. [{ … }]';
      if (type === 'object') input.placeholder = 'JSON, e.g. { … }';
    }
    input.dataset.name = name;
    input.dataset.type = type || '';
    input.dataset.items = s.items?.type || '';
    row.appendChild(input);
    return row;
  }

  // the values of the form as arguments; empty fields are left out
  function collect() {
    if (ui.raw.value.trim()) return JSON.parse(ui.raw.value);
    const args = {};
    for (const i of ui.fields.querySelectorAll('[data-name]')) {
      const v = i.value, { name, type, items } = i.dataset;
      if (v === '') continue;
      if (type === 'integer' || type === 'number') args[name] = Number(v);
      else if (type === 'boolean') args[name] = v === 'true';
      else if (type === 'string') args[name] = v;
      else if (type === 'array' && items === 'string' && !v.trim().startsWith('[')) args[name] = v.split('\n').map(x => x.trim()).filter(Boolean);
      else if (type === 'array' || type === 'object') {
        try { args[name] = JSON.parse(v); } catch { throw new Error(`"${name}" has to be JSON`); }
      } else {
        try { args[name] = JSON.parse(v); } catch { args[name] = v; }
      }
    }
    return args;
  }

  let current = '';
  function remember() {
    if (current) kept.set(current, { raw: ui.raw.value, values: [...ui.fields.querySelectorAll('[data-name]')].map(i => [i.dataset.name, i.value]) });
  }
  function show(name) {
    remember();
    const t = tools.find(x => x.name === name) || tools[0];
    current = t?.name || '';
    ui.select.value = current;
    ui.about.textContent = t ? t.description || '' : 'No tools: see "enabled" and "mcp_servers" in tools.json.';
    const schema = t?.parameters || {}, required = schema.required || [];
    ui.fields.replaceChildren(...Object.entries(schema.properties || {}).map(([k, s]) => field(k, s, required.includes(k))));
    const old = kept.get(current);
    ui.raw.value = old?.raw || '';
    for (const [n, v] of old?.values || []) {
      const i = [...ui.fields.querySelectorAll('[data-name]')].find(x => x.dataset.name === n);
      if (i) i.value = v;
    }
    ui.run.disabled = running || !t;
  }

  async function addMedia(result, pictures) {
    ui.media.replaceChildren();
    const image = src => { const i = el('img', 'gen-img'); i.src = src; i.onclick = () => i.classList.toggle('shown'); ui.media.appendChild(i); };
    for (const data of pictures) image(`data:image/${data.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${data}`);
    const found = new Set(result.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/view\?[^\s),]+|chat-image:[\w.%-]+|chat-audio:[\w.%-]+/g) || []);
    for (const url of found) {
      try {
        if (url.startsWith('chat-audio:')) {
          const a = el('audio'); a.controls = true;
          a.src = URL.createObjectURL(new Blob([await window.api.getAudio(url)], { type: url.endsWith('.flac') ? 'audio/flac' : 'audio/mpeg' }));
          ui.media.appendChild(a);
        } else image(await window.api.getPicture(url));
      } catch (e) { ui.media.appendChild(el('div', '', `${url}: ${e.message}`)); }
    }
  }

  async function run() {
    let args;
    try { args = collect(); }
    catch (e) { ui.status.textContent = 'Not run: ' + e.message; return; }
    const name = current, started = Date.now();
    running = true; ui.run.disabled = true; ui.stop.disabled = false; ui.select.disabled = true;
    ui.out.textContent = ''; ui.media.replaceChildren();
    const tick = () => { ui.status.textContent = `Running ${name}… ${Math.round((Date.now() - started) / 1000)} s`; };
    tick();
    const timer = setInterval(tick, 1000);
    try {
      const r = await window.api.toolRun(name, args);
      // the frames meant for the person (prompts, settings) come after the answer
      const frames = (r.shown || []).map(b => b.replace(/^~{4,}tool-([\w-]+)\n([\s\S]*?)\n~{4,}\n?$/, '--- $1 ---\n$2'));
      ui.out.textContent = r.error || [r.result, ...frames].join('\n\n');
      ui.status.textContent = r.error ? 'Not run' : `${/^Error:/.test(r.result) ? 'Failed' : 'Done'} in ${((Date.now() - started) / 1000).toFixed(1)} s`;
      if (!r.error) await addMedia(r.result, r.images || []);
    } catch (e) {
      ui.status.textContent = 'Failed';
      ui.out.textContent = e.message;
    } finally {
      clearInterval(timer);
      running = false; ui.run.disabled = false; ui.stop.disabled = true; ui.select.disabled = false;
    }
  }

  window.api.onToolTest(async name => {
    if (!overlay) build();
    overlay.hidden = false;
    if (running) return;
    ui.status.textContent = 'Loading the tools…';
    try { tools = await window.api.toolList(); }
    catch (e) { ui.status.textContent = e.message; return; }
    ui.status.textContent = '';
    remember();
    const wanted = name || current;
    current = '';                                      // the fields are rebuilt, what was typed is kept
    ui.select.replaceChildren(...tools.map(t => new Option(t.name, t.name)));
    show(wanted);
    ui.select.focus();
  });
})();
