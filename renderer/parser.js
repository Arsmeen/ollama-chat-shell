/*
 * OutputParser — splits a model reply into parts: text | code | thought.
 *
 * Instead of a set of independent regexes that "fight" each other over the same
 * pieces of text, this is a single left-to-right pass:
 *
 *   1. find the nearest block start (a thinking opening token or ```lang);
 *   2. inside a block look ONLY for its closing token — everything else (```, <think>,
 *      "endthouts" in the middle of the text, etc.) is plain content and cannot
 *      break anything;
 *   3. continue from where the block ended.
 *
 * All regexes live in parser-rules.json (see README, section "Parser rules").
 * Works both in the browser (window.OutputParser) and in Node (module.exports) — for tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OutputParser = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  let compiled = null;

  /* ---------- regex helpers ---------- */

  const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&');

  // "/source/flags" | {pattern, flags} | "source" (then flag i is used)
  function splitSpec(spec) {
    if (spec && typeof spec === 'object') {
      return { src: String(spec.pattern ?? ''), flags: String(spec.flags ?? '') };
    }
    if (typeof spec === 'string') {
      const m = /^\/([\s\S]+)\/([a-z]*)$/.exec(spec);
      return m ? { src: m[1], flags: m[2] } : { src: spec, flags: 'i' };
    }
    return null;
  }

  function build(spec, subs) {
    const s = splitSpec(spec);
    if (!s || !s.src) return null;
    let src = s.src;
    if (subs) for (const k in subs) src = src.split('{{' + k + '}}').join(subs[k]);
    const flags = Array.from(new Set((s.flags + 'g').replace(/[yd]/g, ''))).join('');
    return new RegExp(src, flags);
  }

  // a regex that matches the empty string would make the parser loop forever
  function matchesEmpty(re) {
    re.lastIndex = 0;
    const m = re.exec('');
    re.lastIndex = 0;
    return !!m;
  }

  function safeBuild(spec, where, subs) {
    try {
      const re = build(spec, subs);
      if (!re) throw new Error('empty pattern');
      if (matchesEmpty(re)) throw new Error('pattern matches empty string');
      return re;
    } catch (e) {
      console.warn('[parser-rules] ' + where + ': ' + e.message + ' — rule skipped');
      return null;
    }
  }

  /* ---------- configure ---------- */

  function configure(rules) {
    rules = rules || {};
    const out = { pre: [], strip: [], md: [], tables: null, thoughts: [], code: null, trimTextEdges: rules.trimTextEdges !== false };

    for (const [i, p] of (rules.preprocess || []).entries()) {
      try {
        const re = build(p.pattern);
        if (re) out.pre.push({ re, to: p.replace ?? '' });
      } catch (e) { console.warn('[parser-rules] preprocess[' + i + ']: ' + e.message); }
    }

    for (const [i, m] of (rules.markdown || []).entries()) {
      if (!m || m.pattern === undefined) continue;     // comment-only entries
      try {
        const re = build(m.pattern);
        if (re) out.md.push({ re, to: m.replace ?? '', inline: !!m.inline });
      } catch (e) { console.warn('[parser-rules] markdown[' + i + ']: ' + e.message + ' — rule skipped'); }
    }

    const tb = rules.tables;
    if (tb && tb.enabled !== false) {
      const dc = safeBuild(tb.delimiterCell || '/^\\s*:?-+:?\\s*$/', 'tables.delimiterCell');
      if (dc) {
        out.tables = {
          delimiterCell: new RegExp(dc.source, dc.flags.replace('g', '')),   // for .test()
          wrapClass:  tb.wrapClass  ?? 'md-table-wrap',
          tableClass: tb.tableClass ?? 'md-table',
          sepRowClass: tb.sepRowClass ?? 'sep',
          align: Object.assign({ left: 'al-l', center: 'al-c', right: 'al-r' }, tb.alignClasses)
        };
      }
    }

    for (const [i, spec] of (rules.strip || []).entries()) {
      const re = safeBuild(spec, 'strip[' + i + ']');
      if (re) out.strip.push(re);
    }

    for (const [i, t] of (rules.thoughts || []).entries()) {
      if (!t || t.enabled === false) continue;
      const name = t.name || 'thoughts[' + i + ']';
      const open = safeBuild(t.open, name + '.open');
      const close = safeBuild(t.close, name + '.close');
      if (!open || !close) continue;
      out.thoughts.push({
        name, open, close,
        label: t.label || 'Thoughts',
        closeMode: t.closeMode === 'last' ? 'last' : 'first',
        orphanClose: !!t.orphanClose
      });
    }

    const c = rules.code;
    if (c && c.enabled !== false) {
      const open = safeBuild(c.open, 'code.open');
      // close depends on the length of the opening fence, so check it with a probe value
      const closeSpec = c.close;
      const probe = safeBuild(closeSpec, 'code.close', { fence: '```', fenceChar: '`' });
      if (open && probe) out.code = { open, closeSpec, defaultLang: (c.defaultLang || 'code').toLowerCase() };
    }

    compiled = out;
    return out;
  }

  /* ---------- parse ---------- */

  function execFrom(re, text, pos) {
    re.lastIndex = pos;
    const m = re.exec(text);
    re.lastIndex = 0;
    return m;
  }

  function parse(text, opts) {
    text = String(text ?? '');
    const cfg = compiled;
    if (!cfg) return text.trim() ? [{ type: 'text', text }] : [];

    if (!opts || opts.preprocess !== false) {
      for (const p of cfg.pre) text = text.replace(p.re, p.to);
    }

    const parts = [];
    const n = text.length;
    let pos = 0;

    const pushText = s => {
      for (const re of cfg.strip) s = s.replace(re, '');
      if (cfg.trimTextEdges) s = s.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/(?:\r?\n[ \t]*)+$/, '');
      if (s.trim()) parts.push({ type: 'text', text: s });
    };

    // from/to = offsets of the whole block (with its tokens) in the parsed text
    const pushThought = (rule, content, closed, from, to) => {
      content = content.trim();
      // an empty <think></think> (qwen3 /no_think) is not rendered (unless keepEmpty is set)
      if (!content && !(opts && opts.keepEmpty)) return;
      parts.push({ type: 'thought', rule: rule.name, label: rule.label, text: content, closed, from, to });
    };

    while (pos < n) {
      /* 1. nearest event: thoughts start / code start / "orphan" closing tag */
      let best = null;
      const consider = (kind, rule, m) => {
        if (m && (!best || m.index < best.m.index)) best = { kind, rule, m };
      };

      for (const r of cfg.thoughts) consider('thought', r, execFrom(r.open, text, pos));
      if (cfg.code) consider('code', cfg.code, execFrom(cfg.code.open, text, pos));
      if (pos === 0 && !parts.length) {
        // for some models (qwen3, r1 in certain templates) <think> is part of the prompt,
        // and the reply only contains "...thoughts...</think>"
        for (const r of cfg.thoughts) if (r.orphanClose) consider('orphan', r, execFrom(r.close, text, pos));
      }

      if (!best) { pushText(text.slice(pos)); break; }

      const { kind, rule, m } = best;

      /* 2a. "orphan" closing tag: everything before it is thoughts */
      if (kind === 'orphan') {
        pushThought(rule, text.slice(0, m.index), true, 0, m.index + m[0].length);
        pos = m.index + m[0].length;
        continue;
      }

      if (m.index > pos) pushText(text.slice(pos, m.index));
      const start = m.index + m[0].length;

      /* 2b. thoughts */
      if (kind === 'thought') {
        let regionEnd = n;
        if (rule.closeMode === 'last') {
          // "last closing" — but no further than the next opening of the same block
          const nextOpen = execFrom(rule.open, text, start);
          if (nextOpen) regionEnd = nextOpen.index;
        }

        let closeM = null;
        let from = start;
        for (;;) {
          const c = execFrom(rule.close, text, from);
          if (!c || c.index + c[0].length > regionEnd) break;
          closeM = c;
          if (rule.closeMode !== 'last') break;
          from = Math.max(c.index + c[0].length, c.index + 1);
        }

        if (closeM) {
          pushThought(rule, text.slice(start, closeM.index), true, m.index, closeM.index + closeM[0].length);
          pos = closeM.index + closeM[0].length;
        } else {
          // not closed (reply cut off / stream still going) — everything up to the region boundary is thoughts
          pushThought(rule, text.slice(start, regionEnd), false, m.index, regionEnd);
          pos = regionEnd;
        }
        continue;
      }

      /* 2c. code */
      const g = m.groups || {};
      const fence = g.fence || '';
      const lang = (g.lang || '').toLowerCase() || rule.defaultLang;
      const closeRe = safeBuild(rule.closeSpec, 'code.close', {
        fence: escapeRe(fence),
        fenceChar: fence ? escapeRe(fence[0]) : ''
      });
      const closeM = closeRe ? execFrom(closeRe, text, start) : null;

      if (closeM) {
        parts.push({ type: 'code', lang, text: text.slice(start, closeM.index), closed: true });
        pos = closeM.index + closeM[0].length;
      } else {
        parts.push({ type: 'code', lang, text: text.slice(start), closed: false });
        pos = n;
      }
    }

    return parts;
  }

  /* ---------- tables (GitHub-flavoured markdown) ---------- */

  // "| a | b |" -> ['a', 'b']; \| is a literal pipe inside a cell
  function splitRow(line) {
    let s = line.replace(/\r$/, '').trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const cells = [];
    let cur = '';
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; }
      else if (s[i] === '|') { cells.push(cur.trim()); cur = ''; }
      else cur += s[i];
    }
    cells.push(cur.trim());
    return cells;
  }

  // A line made only of "---", ":--", "--:", ":-:" cells (and containing a pipe, so a lone --- stays a rule)
  function isDelimiterRow(line, t) {
    return line.includes('|') && splitRow(line).every(c => t.delimiterCell.test(c));
  }

  function renderTable(head, aligns, rows, t, inline) {
    const cls = i => (aligns[i] && t.align[aligns[i]]) ? ' class="' + t.align[aligns[i]] + '"' : '';
    const th = head.map((c, i) => '<th' + cls(i) + '>' + inline(c) + '</th>').join('');
    const trs = rows.map(r =>
      '<tr' + (r.sep ? ' class="' + t.sepRowClass + '"' : '') + '>' +
      r.cells.map((c, i) => '<td' + cls(i) + '>' + inline(c) + '</td>').join('') + '</tr>').join('');
    // no whitespace between the tags: the chat bubble uses white-space: pre-wrap
    return '<div class="' + t.wrapClass + '"><table class="' + t.tableClass + '"><thead><tr>' + th + '</tr></thead>' +
           (trs ? '<tbody>' + trs + '</tbody>' : '') + '</table></div>';
  }

  /*
   * Finds tables in `text`; every table is passed through `emit(html)` and the returned
   * string (a placeholder) takes its place. A table is: a header row, a delimiter row with
   * the same number of columns, then rows while the lines contain a pipe. Rows are padded /
   * cut to the header width. A delimiter-like row in the middle of the body is not shown, it
   * only marks the next row with the "sep" class.
   */
  function convertTables(text, emit, inline) {
    const t = compiled.tables;
    if (!t || !text.includes('|')) return text;
    const lines = text.split('\n');
    const out = [];                  // strings; table placeholders are {t: string}
    for (let i = 0; i < lines.length;) {
      const line = lines[i], next = lines[i + 1];
      if (next !== undefined && line.includes('|') && !isDelimiterRow(line, t) && isDelimiterRow(next, t)) {
        const head = splitRow(line), delim = splitRow(next);
        if (head.length === delim.length) {
          const aligns = delim.map(c => {
            const l = c.startsWith(':'), r = c.endsWith(':');
            return l && r ? 'center' : r ? 'right' : l ? 'left' : '';
          });
          const rows = [];
          let j = i + 2, sep = false;
          while (j < lines.length && lines[j].includes('|')) {
            const cells = splitRow(lines[j]);
            if (cells.every(c => t.delimiterCell.test(c))) sep = true;
            else {
              while (cells.length < head.length) cells.push('');
              rows.push({ cells: cells.slice(0, head.length), sep });
              sep = false;
            }
            j++;
          }
          while (out.length && typeof out[out.length - 1] === 'string' && !out[out.length - 1].trim()) out.pop();
          out.push({ t: emit(renderTable(head, aligns, rows, t, inline)) });
          while (j < lines.length && !lines[j].trim()) j++;
          i = j;
          continue;
        }
      }
      out.push(line);
      i++;
    }
    // The placeholder stays on its own line, so line-based rules (headings, lists, ...)
    // can neither swallow the table nor be swallowed by it
    return out.map(p => typeof p === 'string' ? p : p.t).join('\n');
  }

  // Applies the "markdown" replacement rules (parser-rules.json) to a piece of plain text
  function markdown(text) {
    if (!compiled) return text;
    const inlineRules = compiled.md.filter(r => r.inline);
    const apply = (s, rules) => { for (const r of rules) s = s.replace(r.re, r.to); return s; };

    // tables first; their HTML is kept out of the other rules (placeholders) so that
    // e.g. "5 * 3 | 2 * 4" cannot be turned into italics across two cells
    const tables = [];
    text = convertTables(text, html => '\uFFF9' + (tables.push(html) - 1) + '\uFFFA', c => apply(c, inlineRules));
    text = apply(text, compiled.md);
    // a table is a block element: the line breaks around it are not needed any more
    return text.replace(/\n?\uFFF9(\d+)\uFFFA\n?/g, (m, i) => tables[+i]);
  }

  // Returns the text with all thinking blocks cut out (used to keep thoughts out of the
  // prompt context). Works on the ORIGINAL text: no entity decoding, no service-token
  // stripping, everything outside the thinking blocks is left exactly as it was.
  function stripThoughts(text) {
    text = String(text ?? '');
    if (!compiled) return text;
    const blocks = parse(text, { preprocess: false, keepEmpty: true }).filter(p => p.type === 'thought');
    if (!blocks.length) return text;
    let out = '', last = 0;
    for (const b of blocks) { out += text.slice(last, b.from); last = b.to; }
    out += text.slice(last);
    return out.replace(/^\s+/, '');         // no blank lines left where the block used to be
  }

  return { configure, parse, markdown, stripThoughts, isConfigured: () => !!compiled };
});
