/**
 * Shared BibTeX parser, serializer, citation formatter, and mention detector.
 * Pure ES module usable in both Node.js (server/scripts) and modern browsers.
 */

const FIELD_ORDER = [
  'title',
  'author',
  'year',
  'booktitle',
  'journal',
  'eprint',
  'archivePrefix',
  'primaryClass',
  'volume',
  'number',
  'pages',
  'publisher',
  'doi',
  'url',
  'note',
];

function skipWhitespace(str, idx) {
  while (idx < str.length && /\s/.test(str[idx])) idx++;
  return idx;
}

function parseBracedValue(str, idx) {
  // str[idx] === '{'
  let depth = 0;
  const start = idx + 1;
  idx++;
  while (idx < str.length) {
    const ch = str[idx];
    if (ch === '\\' && idx + 1 < str.length) {
      idx += 2;
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      if (depth === 0) {
        return { value: str.slice(start, idx), nextIdx: idx + 1 };
      }
      depth--;
    }
    idx++;
  }
  return { value: str.slice(start), nextIdx: str.length };
}

function parseQuotedValue(str, idx) {
  // str[idx] === '"'
  let depth = 0;
  const start = idx + 1;
  idx++;
  while (idx < str.length) {
    const ch = str[idx];
    if (ch === '\\' && idx + 1 < str.length) {
      idx += 2;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}' && depth > 0) depth--;
    else if (ch === '"' && depth === 0) {
      return { value: str.slice(start, idx), nextIdx: idx + 1 };
    }
    idx++;
  }
  return { value: str.slice(start), nextIdx: str.length };
}

function parseBareValue(str, idx, closeChar) {
  const start = idx;
  while (idx < str.length && str[idx] !== ',' && str[idx] !== closeChar && str[idx] !== '#') {
    idx++;
  }
  return { value: str.slice(start, idx).trim(), nextIdx: idx };
}

/**
 * Parse a BibTeX string into an array of structured entries.
 * Handles nested braces, quoted values, bare values, string concatenation (#),
 * and `@article{...}` or `@article(...)` delimiters.
 */
export function parseBibTeX(bibText) {
  const text = String(bibText || '');
  const entries = [];
  let idx = 0;

  while (idx < text.length) {
    const at = text.indexOf('@', idx);
    if (at === -1) break;
    idx = at + 1;

    const typeStart = idx;
    while (idx < text.length && /[a-zA-Z0-9_-]/.test(text[idx])) idx++;
    const type = text.slice(typeStart, idx).trim().toLowerCase();
    idx = skipWhitespace(text, idx);

    if (!type || (text[idx] !== '{' && text[idx] !== '(')) {
      continue;
    }

    const openChar = text[idx];
    const closeChar = openChar === '{' ? '}' : ')';
    idx++;

    // Skip @comment / @preamble / @string cleanly
    if (type === 'comment' || type === 'preamble' || type === 'string') {
      let depth = 1;
      while (idx < text.length && depth > 0) {
        if (text[idx] === openChar) depth++;
        else if (text[idx] === closeChar) depth--;
        idx++;
      }
      continue;
    }

    idx = skipWhitespace(text, idx);
    const keyStart = idx;
    while (idx < text.length && text[idx] !== ',' && text[idx] !== closeChar) idx++;
    const key = text.slice(keyStart, idx).trim();

    if (idx >= text.length || text[idx] === closeChar) {
      if (key) entries.push({ key, type, fields: {} });
      idx++;
      continue;
    }

    // Consume comma after citation key
    idx++;
    const fields = {};

    while (idx < text.length) {
      idx = skipWhitespace(text, idx);
      if (idx >= text.length) break;
      if (text[idx] === closeChar) {
        idx++;
        break;
      }
      if (text[idx] === ',') {
        idx++;
        continue;
      }

      const nameStart = idx;
      while (idx < text.length && /[a-zA-Z0-9_:-]/.test(text[idx])) idx++;
      const fieldName = text.slice(nameStart, idx).trim();
      idx = skipWhitespace(text, idx);

      if (!fieldName || text[idx] !== '=') {
        // Recover gracefully to next comma or closing delimiter
        while (idx < text.length && text[idx] !== ',' && text[idx] !== closeChar) idx++;
        continue;
      }

      idx++; // skip '='
      const parts = [];
      while (idx < text.length) {
        idx = skipWhitespace(text, idx);
        if (idx >= text.length) break;
        const ch = text[idx];
        let parsed;
        if (ch === '{') {
          parsed = parseBracedValue(text, idx);
        } else if (ch === '"') {
          parsed = parseQuotedValue(text, idx);
        } else {
          parsed = parseBareValue(text, idx, closeChar);
        }
        parts.push(parsed.value.replace(/\s+/g, ' ').trim());
        idx = skipWhitespace(text, parsed.nextIdx);
        if (text[idx] === '#') {
          idx++;
          continue;
        }
        break;
      }

      // Normalize standard BibTeX field name casing while preserving archivePrefix/primaryClass
      const lower = fieldName.toLowerCase();
      const canonical =
        lower === 'archiveprefix'
          ? 'archivePrefix'
          : lower === 'primaryclass'
            ? 'primaryClass'
            : lower;

      if (canonical) {
        fields[canonical] = parts.join('');
      }

      idx = skipWhitespace(text, idx);
      if (text[idx] === ',') {
        idx++;
      } else if (text[idx] === closeChar) {
        idx++;
        break;
      }
    }

    if (key) {
      entries.push({ key, type, fields });
    }
  }

  return entries;
}

/**
 * Serialize a single BibTeX entry cleanly for Overleaf/LaTeX compatibility.
 */
export function serializeBibEntry(entry) {
  const type = String(entry.type || 'misc').trim().toLowerCase();
  const key = String(entry.key || 'untitled').trim();
  const fields = entry.fields || {};

  const keys = Object.keys(fields).filter(k => {
    const val = fields[k];
    return val !== undefined && val !== null && String(val).trim() !== '';
  });

  keys.sort((a, b) => {
    const ia = FIELD_ORDER.indexOf(a);
    const ib = FIELD_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });

  const lines = keys.map(k => {
    const val = String(fields[k]).trim();
    return `  ${k} = {${val}},`;
  });

  if (lines.length === 0) {
    return `@${type}{${key},\n}`;
  }
  return `@${type}{${key},\n${lines.join('\n')}\n}`;
}

/**
 * Serialize an array of BibTeX entries into a clean `.bib` file.
 */
export function serializeBibTeX(entries) {
  return (entries || []).map(serializeBibEntry).join('\n\n') + (entries && entries.length ? '\n' : '');
}

/**
 * Parse the BibTeX `author` field into structured author records.
 */
export function parseAuthors(authorStr) {
  const raw = String(authorStr || '').trim();
  if (!raw) return [];
  return raw
    .split(/\s+and\s+/i)
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => {
      if (part.toLowerCase() === 'others') {
        return { raw: 'others', last: 'et al.', first: '', isOthers: true };
      }
      if (part.includes(',')) {
        const [last, ...rest] = part.split(',');
        return {
          raw: part,
          last: last.trim(),
          first: rest.join(',').trim(),
          isOthers: false,
        };
      }
      const tokens = part.split(/\s+/);
      const last = tokens.pop() || '';
      return {
        raw: part,
        last,
        first: tokens.join(' '),
        isOthers: false,
      };
    });
}

function getInitials(firstName) {
  if (!firstName) return '';
  return firstName
    .split(/[\s-]+/)
    .filter(Boolean)
    .map(t => t[0].toUpperCase() + '.')
    .join(' ');
}

function formatAuthorShort(entry) {
  const authors = parseAuthors(entry?.fields?.author);
  const year = entry?.fields?.year || 'n.d.';
  if (authors.length === 0) return `${entry?.key || 'Ref'}, ${year}`;
  const hasOthers = authors.some(a => a.isOthers);
  const real = authors.filter(a => !a.isOthers);
  if (real.length === 0) return `${entry?.key || 'Ref'}, ${year}`;
  if (real.length === 1 && !hasOthers) return `${real[0].last}, ${year}`;
  if (real.length === 2 && !hasOthers) return `${real[0].last} & ${real[1].last}, ${year}`;
  return `${real[0].last} et al., ${year}`;
}

function formatAuthorsAPA(authorStr) {
  const authors = parseAuthors(authorStr);
  if (authors.length === 0) return 'Unknown';
  const hasOthers = authors.some(a => a.isOthers);
  const real = authors.filter(a => !a.isOthers).map(a => {
    const init = getInitials(a.first);
    return init ? `${a.last}, ${init}` : a.last;
  });
  if (hasOthers) {
    return `${real.join(', ')}, et al.`;
  }
  if (real.length === 1) return real[0];
  if (real.length === 2) return `${real[0]}, & ${real[1]}`;
  return `${real.slice(0, -1).join(', ')}, & ${real[real.length - 1]}`;
}

function formatAuthorsGBT(authorStr) {
  const authors = parseAuthors(authorStr);
  if (authors.length === 0) return 'Unknown';
  const hasOthers = authors.some(a => a.isOthers);
  const real = authors.filter(a => !a.isOthers).map(a => {
    const init = getInitials(a.first).replace(/\./g, '').replace(/\s+/g, '');
    return init ? `${a.last} ${init}` : a.last;
  });
  if (real.length > 3 || hasOthers) {
    return `${real.slice(0, 3).join(', ')}, et al`;
  }
  return real.join(', ');
}

const GENERIC_TITLE_FIRST_WORD =
  /^(A|An|The|On|In|For|Of|To|Towards|Beyond|Revisiting|Rethinking|Understanding|Improving|Learning|Scaling|Training|Evaluating|Benchmarking|Survey|Empirical|Efficient|Effective|Fast|Large|Deep|Unified|Adaptive|Dynamic|Online|Offline|End-to-End)$/i;

/**
 * Compact display label for reference chips:
 * prefers explicit shorttitle / distinctive short system name before colon (e.g. "DeepSeekMath", "AReaL"),
 * otherwise falls back to "Author et al., Year" style.
 */
export function getRefShortLabel(entry) {
  if (!entry) return '';
  const f = entry.fields || {};
  const explicit = (f.shorttitle || f.shortname || '').replace(/[{}]/g, '').trim();
  if (explicit) return explicit;

  const title = (f.title || '').replace(/[{}]/g, '').trim();
  if (title.includes(':')) {
    const prefix = title.split(':')[0].trim();
    const words = prefix.split(/\s+/).filter(Boolean);
    if (prefix.length >= 2 && prefix.length <= 24) {
      if (words.length === 1 && !GENERIC_TITLE_FIRST_WORD.test(words[0])) {
        return prefix;
      }
      if (
        words.length === 2 &&
        !GENERIC_TITLE_FIRST_WORD.test(words[0]) &&
        !/^(of|for|in|on|with|and|to|a|an|the)$/i.test(words[1]) &&
        /[A-Z].*[A-Z]|[0-9-]/.test(prefix)
      ) {
        return prefix;
      }
    }
  }
  return formatAuthorShort(entry);
}

export function getVenueLabel(entry) {
  const f = entry?.fields || {};
  if (f.booktitle && f.eprint) return `${f.booktitle} / arXiv:${f.eprint}`;
  if (f.booktitle) return f.booktitle;
  if (f.journal && f.eprint) return `${f.journal} (${f.eprint})`;
  if (f.journal) return f.journal;
  if (f.eprint) return `arXiv:${f.eprint}`;
  return f.publisher || 'Preprint';
}

/**
 * Google-Scholar-style citation formatter.
 * Supported styles: 'cite' | 'inline' | 'bibtex' | 'apa' | 'gbt'
 */
export function formatCitation(entry, style = 'apa') {
  if (!entry) return '';
  const f = entry.fields || {};
  const title = (f.title || '').replace(/[{}]/g, '').trim();
  const year = (f.year || 'n.d.').trim();
  const venue = getVenueLabel(entry);

  switch (style) {
    case 'cite':
      return `\\cite{${entry.key}}`;
    case 'inline':
      return formatAuthorShort(entry);
    case 'bibtex':
      return serializeBibEntry(entry);
    case 'gbt': {
      const typeMark = entry.type === 'inproceedings' ? '[C]' : entry.type === 'article' ? '[J]' : '[EB/OL]';
      return `[1] ${formatAuthorsGBT(f.author)}. ${title}${typeMark}. ${venue}, ${year}.`;
    }
    case 'apa':
    default: {
      const venuePart = venue ? ` ${venue}.` : '';
      return `${formatAuthorsAPA(f.author)} (${year}). ${title}.${venuePart}`;
    }
  }
}

/**
 * Strip HTML tags to plain text for citation scanning.
 */
function stripHtml(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');
}

/**
 * Detect BibTeX keys referenced inside a piece of HTML/text.
 * Matches:
 *  1) Explicit \cite{k1, k2}
 *  2) "FirstAuthor et al., Year" or "FirstAuthor & SecondAuthor, Year" or "FirstAuthor, Year"
 *  3) Distinctive system names paired with known entry keys (e.g. "vLLM", "Megatron-LM")
 */
export function extractCitationKeys(htmlOrText, entries) {
  const plain = stripHtml(htmlOrText);
  const found = new Set();
  const validKeys = new Set((entries || []).map(e => e.key));

  // 1. Explicit \cite{...} / \citep{...} / \citet{...}
  const citeRe = /\\cite[a-zA-Z]*\{([^}]+)\}/g;
  let m;
  while ((m = citeRe.exec(plain)) !== null) {
    m[1]
      .split(',')
      .map(s => s.trim())
      .forEach(k => {
        if (validKeys.has(k)) found.add(k);
      });
  }

  // 2. Author + year or distinctive title prefix matches
  for (const entry of entries || []) {
    const authors = parseAuthors(entry?.fields?.author).filter(a => !a.isOthers);
    const year = String(entry?.fields?.year || '').trim();
    const firstLast = authors[0]?.last || '';
    const secondLast = authors[1]?.last || '';

    if (firstLast && year) {
      const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const patterns = [
        new RegExp(`\\b${esc(firstLast)}\\s+et\\s+al\\.?\\s*,?\\s*\\(?${esc(year)}\\)?`, 'i'),
        new RegExp(`\\b${esc(firstLast)}\\s*,\\s*\\(?${esc(year)}\\)?`, 'i'),
        new RegExp(`\\b${esc(firstLast)}\\s*\\(${esc(year)}\\)`, 'i'),
      ];
      if (secondLast) {
        patterns.push(
          new RegExp(`\\b${esc(firstLast)}\\s*(?:&|and)\\s*${esc(secondLast)}\\s*,?\\s*\\(?${esc(year)}\\)?`, 'i')
        );
      }
      if (patterns.some(re => re.test(plain))) {
        found.add(entry.key);
        continue;
      }
    }

    // 3. Distinctive system name match before colon in title (e.g. "vLLM", "Megatron-LM", "SGLang")
    const title = String(entry?.fields?.title || '').replace(/[{}]/g, '');
    const sysPrefix = title.split(':')[0]?.trim();
    if (sysPrefix && sysPrefix.length >= 4 && !/^(A\s|An\s|The\s|On\s|Towards\s)/i.test(sysPrefix)) {
      const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${esc(sysPrefix)}\\b`).test(plain)) {
        found.add(entry.key);
      }
    }
  }

  return Array.from(found);
}
