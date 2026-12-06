// Small, dependency-free Markdown renderer.
// All input is HTML-escaped first, so raw HTML in a board is shown as text (XSS-safe).
// Supports: headings, paragraphs, emphasis, strikethrough, inline code, fenced code,
// blockquotes, ordered/unordered/task lists (nested by indentation), tables, links,
// images, autolinks, horizontal rules and hard line breaks.
(function (global) {
  'use strict';

  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function safeUrl(url) {
    const u = url.trim();
    if (/^(https?:|mailto:|#|\/|\.\/|\.\.\/)/i.test(u) || !/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
    return '#';
  }

  // Inline formatting. `s` is raw (unescaped) text.
  function inline(s) {
    const slots = [];
    const hold = (html) => `\u0000${slots.push(html) - 1}\u0000`;

    // code spans first so their content is untouched
    s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, __, code) => hold(`<code>${esc(code.trim())}</code>`));
    // backslash escapes
    s = s.replace(/\\([\\`*_{}\[\]()#+\-.!~|>])/g, (_, c) => hold(esc(c)));
    s = esc(s);
    // images and links
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, alt, url, title) =>
      hold(`<img src="${safeUrl(url)}" alt="${alt}"${title ? ` title="${title}"` : ''}>`));
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, text, url, title) =>
      hold(`<a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${title}"` : ''}>${text}</a>`));
    // autolinks
    s = s.replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, (_, u) => hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`));
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, (_, pre, u) => pre + hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`));
    // emphasis
    s = s.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '<strong>$2</strong>');
    s = s.replace(/(^|[^*\w])\*(?=\S)([\s\S]*?\S)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^_\w])_(?=\S)([\s\S]*?\S)_(?![_\w])/g, '$1<em>$2</em>');
    s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
    // hard line breaks (two trailing spaces or backslash)
    s = s.replace(/( {2,}|\\)\n/g, '<br>\n');

    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[+i]);
  }

  const reHr = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const reHeading = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
  const reFence = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/;
  const reQuote = /^ {0,3}> ?/;
  const reList = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const reTableSep = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

  const splitRow = (line) => {
    let l = line.trim();
    if (l.startsWith('|')) l = l.slice(1);
    if (l.endsWith('|') && !l.endsWith('\\|')) l = l.slice(0, -1);
    return l.split(/(?<!\\)\|/).map((c) => c.trim());
  };

  function blocks(lines) {
    let out = '';
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];

      if (/^\s*$/.test(line)) { i++; continue; }

      // fenced code
      let m = line.match(reFence);
      if (m) {
        const fence = m[1];
        const lang = m[2];
        const code = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence)) code.push(lines[i++]);
        i++; // closing fence
        out += `<pre><code${lang ? ` class="language-${esc(lang)}"` : ''}>${esc(code.join('\n'))}</code></pre>\n`;
        continue;
      }

      // horizontal rule
      if (reHr.test(line)) { out += '<hr>\n'; i++; continue; }

      // ATX heading
      m = line.match(reHeading);
      if (m) {
        const lvl = m[1].length;
        out += `<h${lvl}>${inline(m[2] || '')}</h${lvl}>\n`;
        i++;
        continue;
      }

      // blockquote
      if (reQuote.test(line)) {
        const q = [];
        while (i < lines.length && !/^\s*$/.test(lines[i])) {
          q.push(lines[i].replace(reQuote, ''));
          i++;
        }
        out += `<blockquote>\n${blocks(q)}</blockquote>\n`;
        continue;
      }

      // table
      if (line.includes('|') && i + 1 < lines.length && reTableSep.test(lines[i + 1]) && lines[i + 1].includes('-')) {
        const head = splitRow(line);
        const aligns = splitRow(lines[i + 1]).map((c) =>
          c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : '');
        const a = (k) => (aligns[k] ? ` style="text-align:${aligns[k]}"` : '');
        let t = '<table>\n<thead><tr>' + head.map((c, k) => `<th${a(k)}>${inline(c)}</th>`).join('') + '</tr></thead>\n<tbody>\n';
        i += 2;
        while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
          const row = splitRow(lines[i]);
          t += '<tr>' + head.map((_, k) => `<td${a(k)}>${inline(row[k] || '')}</td>`).join('') + '</tr>\n';
          i++;
        }
        out += t + '</tbody>\n</table>\n';
        continue;
      }

      // list
      m = line.match(reList);
      if (m) {
        const res = list(lines, i);
        out += res.html;
        i = res.next;
        continue;
      }

      // setext headings / paragraph
      const para = [];
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !reFence.test(lines[i]) && !reHeading.test(lines[i]) &&
             !reQuote.test(lines[i]) && !(para.length && reList.test(lines[i]))) {
        if (para.length && /^ {0,3}=+\s*$/.test(lines[i])) { out += `<h1>${inline(para.join('\n'))}</h1>\n`; para.length = 0; i++; break; }
        if (para.length && /^ {0,3}-+\s*$/.test(lines[i])) { out += `<h2>${inline(para.join('\n'))}</h2>\n`; para.length = 0; i++; break; }
        if (para.length && reHr.test(lines[i])) break;
        para.push(lines[i]);
        i++;
      }
      if (para.length) out += `<p>${inline(para.join('\n'))}</p>\n`;
    }
    return out;
  }

  function list(lines, start) {
    const first = lines[start].match(reList);
    const indent = first[1].length;
    const ordered = /\d/.test(first[2]);
    const startNum = ordered ? parseInt(first[2], 10) : 1;
    const items = [];
    let i = start;
    let loose = false;

    while (i < lines.length) {
      const m = lines[i].match(reList);
      if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) break;
      const body = [m[3]];
      const contentIndent = m[1].length + m[2].length + 1;
      i++;
      while (i < lines.length) {
        const l = lines[i];
        if (/^\s*$/.test(l)) {
          // blank line: continue only if the next line is indented into this item
          const nxt = lines[i + 1];
          if (nxt !== undefined && /^\s*$/.test(nxt) === false && (nxt.match(/^ */)[0].length > indent)) {
            body.push('');
            loose = true;
            i++;
            continue;
          }
          break;
        }
        const lead = l.match(/^ */)[0].length;
        const lm = l.match(reList);
        if (lm && lead <= indent) break;
        if (lead > indent) { body.push(l.slice(Math.min(lead, contentIndent))); i++; continue; }
        if (!lm && !reHeading.test(l) && !reFence.test(l) && !reQuote.test(l)) { body.push(l.trim()); i++; continue; } // lazy continuation
        break;
      }
      items.push(body);
    }

    const tag = ordered ? 'ol' : 'ul';
    let html = `<${tag}${ordered && startNum !== 1 ? ` start="${startNum}"` : ''}>\n`;
    for (const body of items) {
      let task = '';
      const tm = body[0].match(/^\[([ xX])\]\s+(.*)$/);
      if (tm) { task = `<input type="checkbox" disabled${tm[1] !== ' ' ? ' checked' : ''}> `; body[0] = tm[2]; }
      const hasNested = body.slice(1).some((l) => reList.test(l) || reFence.test(l) || reQuote.test(l));
      let inner;
      if (!loose && !hasNested) {
        inner = inline(body.join('\n'));
      } else if (!loose) {
        // first paragraph inline, rest as blocks
        let k = 1;
        while (k < body.length && !reList.test(body[k]) && !reFence.test(body[k]) && !reQuote.test(body[k])) k++;
        inner = inline(body.slice(0, k).join('\n')) + '\n' + blocks(body.slice(k));
      } else {
        inner = blocks(body);
      }
      html += `<li${task ? ' class="task"' : ''}>${task}${inner}</li>\n`;
    }
    return { html: html + `</${tag}>\n`, next: i };
  }

  function render(src) {
    const lines = String(src || '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
    return blocks(lines);
  }

  global.renderMarkdown = render;
  if (typeof module !== 'undefined') module.exports = render;
})(typeof window !== 'undefined' ? window : globalThis);
