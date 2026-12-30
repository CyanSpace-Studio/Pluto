/**
 * Shared pure-JS Markdown <-> Pluto HTML converter and language detector.
 * Usable in both Node.js (server.mjs) and browser ES modules.
 */

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function inlineMdToHtml(raw) {
  const stash = [];
  const hold = val => {
    const token = `@@PLMD${stash.length}@@`;
    stash.push(val);
    return token;
  };

  let s = String(raw || '');
  // Preserve inline code spans verbatim
  s = s.replace(/`([^`\n]+)`/g, (_, code) => hold(`<code>${escapeHtml(code)}</code>`));
  // Preserve inline <sub>/<sup> tags cleanly
  s = s.replace(/<(sub|sup)>([\s\S]*?)<\/\1>/gi, (_, tag, inner) =>
    hold(`<${tag.toLowerCase()}>${escapeHtml(inner)}</${tag.toLowerCase()}>`)
  );
  // Preserve inline images ![alt](url)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) =>
    hold(`<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" style="max-width:100%;border-radius:0.45rem;" />`)
  );
  // Preserve inline links [text](url)
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
    hold(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(label)}</a>`)
  );
  // Escape remaining raw HTML
  s = escapeHtml(s);
  // Bold + italic
  s = s.replace(/\*\*\*([\s\S]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  s = s.replace(/\*\*([\s\S]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([\s\S]+?)__/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  s = s.replace(/(^|[^a-zA-Z0-9])_([^_\n]+)_(?=[^a-zA-Z0-9]|$)/g, '$1<em>$2</em>');
  // Restore stashed inline HTML
  s = s.replace(/@@PLMD(\d+)@@/g, (_, idx) => stash[Number(idx)] || '');
  return s;
}

function isTableSeparator(line) {
  return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map(cell => cell.trim());
}

/**
 * Convert standard Markdown to Pluto's styled HTML blocks.
 */
export function mdToHtml(md) {
  const text = String(md || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  const lines = text.split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines
    if (!line.trim()) {
      i++;
      continue;
    }

    // Display math block: $$ ... $$
    if (line.trim().startsWith('$$')) {
      const rest = line.trim().slice(2);
      if (rest.includes('$$')) {
        const expr = rest.slice(0, rest.indexOf('$$')).trim();
        out.push(`<div class="math-block">${escapeHtml(expr)}</div>`);
        i++;
        continue;
      }
      const mathLines = [];
      if (rest.trim()) mathLines.push(rest);
      i++;
      while (i < lines.length && !lines[i].trim().includes('$$')) {
        mathLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        const endPart = lines[i].trim().split('$$')[0].trim();
        if (endPart) mathLines.push(endPart);
        i++;
      }
      out.push(`<div class="math-block">${escapeHtml(mathLines.join('\n').trim())}</div>`);
      continue;
    }

    // Pipe table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map(h => `<th>${inlineMdToHtml(h)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map(r => `<tr>${r.map(c => `<td>${inlineMdToHtml(c)}</td>`).join('')}</tr>`)
        .join('')}</tbody>`;
      out.push(`<div class="overflow-x-auto"><table class="booktabs">${thead}${tbody}</table></div>`);
      continue;
    }

    // Heading ### / ## / #
    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      out.push(`<h3 class="paper-serif">${inlineMdToHtml(hMatch[2].trim())}</h3>`);
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${qLines.map(inlineMdToHtml).join('<br/>')}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(`<li>${inlineMdToHtml(lines[i].replace(/^\s*[-*+]\s+/, '').trim())}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(`<li>${inlineMdToHtml(lines[i].replace(/^\s*\d+[.)]\s+/, '').trim())}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Standard paragraph
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('$$') &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      pLines.push(lines[i].trim());
      i++;
    }
    if (pLines.length) {
      out.push(`<p>${pLines.map(inlineMdToHtml).join(' ')}</p>`);
    }
  }

  return out.join('\n');
}

function inlineHtmlToMd(html) {
  let s = String(html || '');
  // Unwrap transient annotation marks
  s = s.replace(/<mark[^>]*>([\s\S]*?)<\/mark>/gi, '$1');
  // Preserve inline sub/sup tags since they are valid in Markdown
  const subSup = [];
  const hold = val => {
    const t = `@@PLHTML${subSup.length}@@`;
    subSup.push(val);
    return t;
  };
  s = s.replace(/<(sub|sup)>([\s\S]*?)<\/\1>/gi, (_, tag, inner) =>
    hold(`<${tag.toLowerCase()}>${inner}</${tag.toLowerCase()}>`)
  );
  s = s.replace(/<img\s+[^>]*src="([^"]+)"[^>]*alt="([^"]*)"[^>]*\/?>/gi, '![$2]($1)');
  s = s.replace(/<img\s+[^>]*alt="([^"]*)"[^>]*src="([^"]+)"[^>]*\/?>/gi, '![$1]($2)');
  s = s.replace(/<img\s+[^>]*src="([^"]+)"[^>]*\/?>/gi, '![]($1)');
  s = s.replace(/<a\s+[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)');
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, code) => `\`${decodeEntities(code)}\``);
  s = s.replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**');
  s = s.replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<span class="badge-(?:real|pending)">([\s\S]*?)<\/span>/gi, '[$1]');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/@@PLHTML(\d+)@@/g, (_, idx) => subSup[Number(idx)] || '');
  return s.trim();
}

/**
 * Convert Pluto HTML blocks into clean editable Markdown.
 */
export function htmlToMd(html) {
  let s = String(html || '').trim();
  if (!s) return '';

  const blocks = [];
  const hold = val => {
    const token = `\n\n@@PLBLK${blocks.length}@@\n\n`;
    blocks.push(val);
    return token;
  };

  // Unwrap transient highlight marks first
  s = s.replace(/<mark[^>]*>([\s\S]*?)<\/mark>/gi, '$1');

  // Tables -> Markdown pipe tables
  s = s.replace(/<div class="overflow-x-auto">\s*(<table[\s\S]*?<\/table>)\s*<\/div>/gi, '$1');
  s = s.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, tbl) => {
    const rows = [];
    const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let m;
    while ((m = trRe.exec(tbl)) !== null) {
      const cells = [];
      const cellRe = /<(th|td)[^>]*>([\s\S]*?)<\/\1>/gi;
      let cm;
      while ((cm = cellRe.exec(m[1])) !== null) {
        cells.push(inlineHtmlToMd(cm[2]).replace(/\s+/g, ' ').replace(/\|/g, '\\|'));
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return '';
    const hdr = `| ${rows[0].join(' | ')} |`;
    const sep = `| ${rows[0].map(() => '---').join(' | ')} |`;
    const body = rows.slice(1).map(r => `| ${r.join(' | ')} |`).join('\n');
    return hold(`${hdr}\n${sep}${body ? '\n' + body : ''}`);
  });

  // Display math blocks
  s = s.replace(/<div class="math-block"[^>]*>([\s\S]*?)<\/div>/gi, (_, inner) => {
    const expr = inlineHtmlToMd(inner).replace(/\s+/g, ' ').trim();
    return hold(`$$\n${expr}\n$$`);
  });

  // Unwrap theorem boxes keeping inner paragraphs intact
  s = s.replace(/<div class="theorem-box"[^>]*>([\s\S]*?)<\/div>/gi, '\n\n$1\n\n');

  // Headings
  s = s.replace(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi, (_, inner) =>
    hold(`### ${inlineHtmlToMd(inner)}`)
  );

  // Blockquotes
  s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const lines = inlineHtmlToMd(inner)
      .split('\n')
      .map(l => `> ${l}`);
    return hold(lines.join('\n'));
  });

  // Ordered lists
  s = s.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner) => {
    const items = [];
    const liRe = /<li[^>]*>([\s\S]*?)<\/li>/gi;
    let m;
    let idx = 1;
    while ((m = liRe.exec(inner)) !== null) {
      items.push(`${idx}. ${inlineHtmlToMd(m[1]).replace(/\n+/g, ' ')}`);
      idx++;
    }
    return hold(items.join('\n'));
  });

  // Unordered lists
  s = s.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_, inner) => {
    const items = [];
    const liRe = /<li[^>]*>([\s\S]*?)<\/li>/gi;
    let m;
    while ((m = liRe.exec(inner)) !== null) {
      items.push(`- ${inlineHtmlToMd(m[1]).replace(/\n+/g, ' ')}`);
    }
    return hold(items.join('\n'));
  });

  // Paragraphs
  s = s.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_, inner) => `\n\n${inlineHtmlToMd(inner)}\n\n`);

  // Any remaining bare tags
  s = s.replace(/<\/?div[^>]*>/gi, '\n\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);

  // Restore stashed blocks
  s = s.replace(/@@PLBLK(\d+)@@/g, (_, idx) => blocks[Number(idx)] || '');
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Detect primary language ('zh' | 'en') from raw text/Markdown.
 */
export function detectLanguage(text) {
  const plain = String(text || '').replace(/<[^>]+>/g, '').replace(/\s+/g, '');
  if (!plain.length) return 'zh';
  const cjkMatches = plain.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || [];
  if (cjkMatches.length >= 8 || cjkMatches.length / plain.length >= 0.15) {
    return 'zh';
  }
  return 'en';
}
