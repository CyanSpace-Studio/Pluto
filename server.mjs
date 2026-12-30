/**
 * Pluto v0.1: Lightweight zero-dependency local Research Studio server.
 * Serves the static ES-module UI from ./app and provides REST APIs backed by
 * plain files (papers/, library/) and local Git snapshots.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseBibTeX,
  serializeBibTeX,
  parseAuthors,
  getVenueLabel,
  extractCitationKeys,
} from './app/js/bibtex.js';
import { mdToHtml, detectLanguage } from './app/js/markdown.js';
import { createAiEngine } from './lib/aiEngine.mjs';
import { createDevAgent } from './lib/devAgent.mjs';
import { resolveDataDir, resolveAiConfigPath } from './lib/vault.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = __dirname;
const APP_DIR = path.join(ROOT, 'app');

function parseServerCliArgs(argv) {
  let dataDir = '';
  let port = null;
  let host = '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === '--data' || a === '-d') && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (a.startsWith('--data=')) {
      dataDir = a.slice(7);
    } else if ((a === '--port' || a === '-p') && argv[i + 1]) {
      port = Number(argv[++i]);
    } else if (a.startsWith('--port=')) {
      port = Number(a.slice(7));
    } else if ((a === '--host' || a === '-H') && argv[i + 1]) {
      host = argv[++i];
    } else if (a.startsWith('--host=')) {
      host = a.slice(7);
    }
  }
  return { dataDir, port, host };
}

const CLI_ARGS = parseServerCliArgs(process.argv.slice(2));
const DATA_DIR = resolveDataDir({ appRoot: ROOT, explicitDir: CLI_ARGS.dataDir });
const PAPERS_DIR = path.join(DATA_DIR, 'papers');
const LIB_DIR = path.join(DATA_DIR, 'library');
const BIB_PATH = path.join(LIB_DIR, 'references.bib');
const META_PATH = path.join(LIB_DIR, 'meta.json');
const REF_HISTORY_PATH = path.join(LIB_DIR, 'ref_history.json');
const AI_CONFIG_PATH = resolveAiConfigPath({ appRoot: ROOT, dataDir: DATA_DIR });
const PDF_SCRIPT_PATH = path.join(ROOT, 'scripts', 'extract_pdf.py');
const TYPESET_SCRIPT_PATH = path.join(ROOT, 'scripts', 'typeset_build.py');

const PORT = Number(CLI_ARGS.port || process.env.PORT || 4173);
const HOST = CLI_ARGS.host || process.env.HOST || '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.bib': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.md': 'text/markdown; charset=utf-8',
  '.tex': 'application/x-tex; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};

function isValidId(id) {
  return typeof id === 'string' && /^[a-z0-9_-]+$/i.test(id) && id.length <= 80;
}

function writeFileAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJson(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJsonAtomic(filePath, data) {
  writeFileAtomic(filePath, JSON.stringify(data, null, 2) + '\n');
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function readBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function getPaperPaths(paperId) {
  const dir = path.join(PAPERS_DIR, paperId);
  return {
    dir,
    paper: path.join(dir, 'paper.json'),
    cards: path.join(dir, 'cards.json'),
    figures: path.join(dir, 'figures.json'),
    review: path.join(dir, 'review.json'),
    cardHistory: path.join(dir, 'card_history.json'),
    sectionHistory: path.join(dir, 'section_history.json'),
    materials: path.join(dir, 'materials.json'),
    materialsDir: path.join(dir, 'materials'),
    materialHistory: path.join(dir, 'material_history.json'),
    typesetDir: path.join(dir, 'typeset'),
    typesetState: path.join(dir, 'typeset', 'state.json'),
    typesetHistory: path.join(dir, 'typeset', 'history.json'),
  };
}

const VALID_CARD_STATUSES = ['none', 'polishing', 'needs_data'];
const VALID_CARD_LAYOUTS = ['auto', 'horizontal', 'vertical'];
const VERSIONED_CARD_FIELDS = ['labelZh', 'labelEn', 'subheadingZh', 'subheadingEn', 'zh', 'en', 'figures', 'citations', 'tags', 'layout'];

function makeCardSnapshot(card, version, savedAt, extra = {}) {
  return {
    version,
    savedAt,
    message: extra.message || '',
    gitHash: extra.gitHash || '',
    labelZh: card.labelZh || '',
    labelEn: card.labelEn || '',
    subheadingZh: card.subheadingZh || '',
    subheadingEn: card.subheadingEn || '',
    zh: card.zh || '',
    en: card.en || '',
    figures: Array.isArray(card.figures) ? [...card.figures] : [],
    citations: Array.isArray(card.citations) ? [...card.citations] : [],
    tags: Array.isArray(card.tags) ? [...card.tags] : [],
    layout: VALID_CARD_LAYOUTS.includes(card.layout) ? card.layout : 'auto',
    ...extra,
  };
}

function makeSectionSnapshot(section, sectionCards, version, savedAt, extra = {}) {
  return {
    version,
    savedAt,
    message: extra.message || '',
    gitHash: extra.gitHash || '',
    section: section ? { ...section } : null,
    cards: JSON.parse(JSON.stringify(sectionCards || [])),
    ...extra,
  };
}

function makeRefSnapshot(entry, meta, version, savedAt, extra = {}) {
  return {
    version,
    savedAt,
    message: extra.message || '',
    gitHash: extra.gitHash || '',
    entry: entry ? JSON.parse(JSON.stringify(entry)) : null,
    meta: meta ? JSON.parse(JSON.stringify(meta)) : {},
    ...extra,
  };
}

function makeMaterialSnapshot(mat, version, savedAt, extra = {}) {
  return {
    version,
    savedAt,
    message: extra.message || '',
    gitHash: extra.gitHash || '',
    title: mat.title || '',
    type: mat.type || 'other',
    description: mat.description || '',
    tags: Array.isArray(mat.tags) ? [...mat.tags] : [],
    textContent: typeof mat.textContent === 'string' ? mat.textContent : '',
    ...extra,
  };
}

function ensureSectionBaseline(paths, paper, cards, secId) {
  const sec = (paper.sections || []).find(s => s.id === secId);
  if (!sec) return;
  const secHistMap = readJson(paths.sectionHistory, {}) || {};
  if (!Array.isArray(secHistMap[secId]) || secHistMap[secId].length === 0) {
    const secCards = (cards || []).filter(c => c.sectionId === secId);
    secHistMap[secId] = [
      makeSectionSnapshot(sec, secCards, sec.version || 1, paper.updatedAt || new Date().toISOString(), {
        message: '初始版本',
      }),
    ];
    writeJsonAtomic(paths.sectionHistory, secHistMap);
  }
}

function tryGitCommit(relPaths, commitMessage) {
  const gitDir = path.join(DATA_DIR, '.git');
  if (!fs.existsSync(gitDir)) return { committed: false, gitHash: '' };
  try {
    const existing = (relPaths || []).filter(p => fs.existsSync(path.join(DATA_DIR, p)));
    if (!existing.length) return { committed: false, gitHash: '' };
    execFileSync('git', ['add', '--', ...existing], { cwd: DATA_DIR });
    const staged = execFileSync('git', ['diff', '--cached', '--name-only'], {
      cwd: DATA_DIR,
      encoding: 'utf8',
    }).trim();
    if (!staged) {
      const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: DATA_DIR,
        encoding: 'utf8',
      }).trim();
      return { committed: false, gitHash: head };
    }
    execFileSync('git', ['commit', '-m', commitMessage], { cwd: DATA_DIR });
    const hash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: DATA_DIR,
      encoding: 'utf8',
    }).trim();
    return { committed: true, gitHash: hash };
  } catch {
    return { committed: false, gitHash: '' };
  }
}

function loadLibrary() {
  const rawBib = fs.existsSync(BIB_PATH) ? fs.readFileSync(BIB_PATH, 'utf8') : '';
  const meta = readJson(META_PATH, {}) || {};
  const entries = parseBibTeX(rawBib);
  return { entries, meta, rawBib };
}

function saveLibrary({ entries, meta, rawBib }) {
  let finalEntries = entries;
  let finalRaw = rawBib;
  if (typeof rawBib === 'string' && !Array.isArray(entries)) {
    finalEntries = parseBibTeX(rawBib);
    finalRaw = rawBib.endsWith('\n') ? rawBib : rawBib + '\n';
  } else if (Array.isArray(entries)) {
    finalRaw = serializeBibTeX(entries);
  } else {
    throw new Error('Must provide either entries array or rawBib string');
  }
  const finalMeta = meta && typeof meta === 'object' ? meta : {};
  writeFileAtomic(BIB_PATH, finalRaw);
  writeJsonAtomic(META_PATH, finalMeta);
  return { entries: finalEntries, meta: finalMeta, rawBib: finalRaw };
}

function escHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatReferenceLine(entry) {
  const f = entry.fields || {};
  const authors = parseAuthors(f.author);
  const authorStr = authors
    .map(a => {
      if (a.isOthers) return 'et al.';
      const init = a.first
        ? a.first
            .split(/[\s-]+/)
            .filter(Boolean)
            .map(t => t[0].toUpperCase() + '.')
            .join(' ')
        : '';
      return init ? `${a.last}, ${init}` : a.last;
    })
    .join(', ');
  const year = f.year || 'n.d.';
  const title = (f.title || '').replace(/[{}]/g, '').trim();
  const venue = getVenueLabel(entry);
  return `${escHtml(authorStr)} (${escHtml(year)}). ${escHtml(title)}. <em>${escHtml(venue)}</em>.`;
}

function buildStandaloneExportHtml({ paper, cards, figures, review, libEntries }) {
  const figById = new Map((figures || []).map(f => [f.id, f]));
  const sortedRefs = [...(libEntries || [])].sort((a, b) =>
    formatReferenceLine(a).localeCompare(formatReferenceLine(b))
  );
  const liveRefListHtml = sortedRefs.length
    ? `<ul class="ref-list">${sortedRefs.map(e => `<li>${formatReferenceLine(e)}</li>`).join('')}</ul>`
    : '';

  const exportSections = (paper.sections || []).map(sec => {
    const secCards = (cards || []).filter(c => c.sectionId === sec.id && c.kind !== 'figure');
    const zhParts = [];
    const enParts = [];
    for (const c of secCards) {
      if (c.subheadingZh) {
        zhParts.push(`<h3 class="paper-serif subheading">${c.subheadingZh}</h3>`);
      }
      if (c.subheadingEn) {
        enParts.push(`<h3 class="paper-serif subheading">${c.subheadingEn}</h3>`);
      }
      if (c.kind === 'references') {
        zhParts.push(c.zh || '');
        enParts.push(liveRefListHtml || c.en || '');
      } else {
        if (c.zh) zhParts.push(c.zh);
        if (c.en) enParts.push(c.en);
      }
    }
    const fig = sec.figureAfter ? figById.get(`fig-${sec.figureAfter}`) : null;
    return {
      id: sec.id,
      navZh: sec.navZh,
      navEn: sec.navEn,
      titleZh: sec.titleZh,
      titleEn: sec.titleEn,
      zh: zhParts.join('\n'),
      en: enParts.join('\n'),
      figure: fig || null,
    };
  });

  const safeDataJson = JSON.stringify({
    paper,
    sections: exportSections,
    initialReview: review || { annoMode: 'full', sectionNotes: {}, cardNotes: {}, inlineAnnos: [] },
  }).replace(/<\//g, '<\\/');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escHtml(paper.badge || paper.titleEn || paper.id)} | Exported by Pluto</title>
  <style>
    :root {
      --background: #f8fafc;
      --foreground: #0f172a;
      --card: #ffffff;
      --content: #f1f5f9;
      --border: #e2e8f0;
      --muted-foreground: #475569;
      --primary: #2563eb;
      --primary-foreground: #ffffff;
      --secondary: #e0e7ff;
      --secondary-foreground: #1e3a8a;
      --success: #059669;
      --warning: #d97706;
      --error: #dc2626;
      --code-foreground: #b91c1c;
      --chart-1: #0284c7;
      --chart-2: #7c3aed;
      --chart-3: #0d9488;
      --chart-4: #ea580c;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --background: #0b1120;
        --foreground: #e2e8f0;
        --card: #111827;
        --content: #1e293b;
        --border: #334155;
        --muted-foreground: #94a3b8;
        --primary: #60a5fa;
        --primary-foreground: #0b1120;
        --secondary: #1e3a8a;
        --secondary-foreground: #dbeafe;
        --success: #34d399;
        --warning: #fbbf24;
        --error: #f87171;
        --code-foreground: #fca5a5;
        --chart-1: #38bdf8;
        --chart-2: #a78bfa;
        --chart-3: #2dd4bf;
        --chart-4: #fb923c;
      }
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--background); color: var(--foreground); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif; line-height: 1.5; }
    header { position: sticky; top: 0; z-index: 30; background: color-mix(in srgb, var(--card) 94%, transparent); backdrop-filter: blur(8px); border-bottom: 1px solid var(--border); padding: 0.75rem 1rem; }
    .container { max-width: 80rem; margin: 0 auto; }
    .hdr-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; }
    .badge { font-size: 0.72rem; font-weight: 600; padding: 0.16rem 0.5rem; border-radius: 0.375rem; background: var(--secondary); color: var(--secondary-foreground); }
    .muted { color: var(--muted-foreground); font-size: 0.75rem; }
    h1 { margin: 0.3rem 0 0; font-size: 1.2rem; line-height: 1.35; }
    .paper-serif { font-family: "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Georgia, "Noto Serif SC", "Songti SC", "STSong", serif; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
    .seg { display: inline-flex; border: 1px solid var(--border); background: var(--content); border-radius: 0.5rem; padding: 2px; }
    .seg button { border: none; background: transparent; color: var(--muted-foreground); padding: 0.35rem 0.7rem; border-radius: 0.375rem; font-size: 0.75rem; cursor: pointer; font-weight: 500; }
    .seg button.active { background: var(--primary); color: var(--primary-foreground); font-weight: 600; }
    .btn-primary { border: none; background: var(--primary); color: var(--primary-foreground); padding: 0.42rem 0.75rem; border-radius: 0.5rem; font-size: 0.75rem; font-weight: 600; cursor: pointer; }
    nav#tocBar { display: flex; gap: 0.4rem; overflow-x: auto; margin-top: 0.65rem; padding-bottom: 2px; }
    nav#tocBar a { text-decoration: none; padding: 0.25rem 0.65rem; border-radius: 0.375rem; border: 1px solid var(--border); background: var(--content); color: var(--foreground); font-size: 0.75rem; white-space: nowrap; }
    nav#tocBar a:hover { background: var(--secondary); }
    main { max-width: 80rem; margin: 0 auto; padding: 1.25rem 1rem 3rem; display: flex; flex-direction: column; gap: 1.25rem; }
    article { scroll-margin-top: 7.5rem; background: var(--card); border: 1px solid var(--border); border-radius: 0.75rem; padding: 1.25rem 1.5rem; }
    .sec-hdr { display: flex; justify-content: space-between; align-items: center; padding-bottom: 0.5rem; margin-bottom: 0.9rem; border-bottom: 1px solid var(--border); }
    .sec-hdr h2 { margin: 0; font-size: 1.12rem; }
    .bilingual-grid { display: grid; grid-template-columns: 1fr; gap: 1.1rem; }
    @media (min-width: 1024px) { .bilingual-grid { grid-template-columns: 1fr 1fr; } }
    .lang-col { background: color-mix(in srgb, var(--content) 42%, transparent); border: 1px solid var(--border); border-radius: 0.5rem; padding: 1rem; min-width: 0; }
    .lang-label { font-size: 0.75rem; font-weight: 600; color: var(--muted-foreground); margin-bottom: 0.6rem; padding-bottom: 0.35rem; border-bottom: 1px solid var(--border); }
    .prose-body p { margin: 0 0 0.78rem; line-height: 1.82; font-size: 0.93rem; }
    .prose-body p:last-child { margin-bottom: 0; }
    .prose-body h3.subheading { margin: 1rem 0 0.45rem; font-size: 0.95rem; font-weight: 700; }
    .prose-body ul, .prose-body ol { padding-left: 1.35rem; margin: 0 0 0.78rem; }
    .prose-body li { margin-bottom: 0.42rem; line-height: 1.75; font-size: 0.92rem; }
    .prose-body ul { list-style-type: disc; }
    .prose-body ol { list-style-type: decimal; }
    .prose-body code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.83em; padding: 0.08rem 0.32rem; border-radius: 0.25rem; background: var(--content); color: var(--code-foreground); border: 1px solid var(--border); }
    .ref-list { list-style: none !important; padding-left: 0 !important; font-size: 0.78rem; color: var(--muted-foreground); }
    .ref-list li { margin-bottom: 0.35rem; line-height: 1.55; }
    .math-block { font-family: "Cambria Math", "Latin Modern Math", ui-serif, Georgia, serif; padding: 0.78rem 1rem; border-radius: 0.5rem; border: 1px solid var(--border); background: var(--content); overflow-x: auto; text-align: center; margin: 0.85rem 0; font-size: 0.94rem; line-height: 1.65; }
    .theorem-box { border-left: 3px solid var(--primary); background: color-mix(in srgb, var(--content) 82%, transparent); padding: 0.85rem 1.05rem; border-radius: 0 0.5rem 0.5rem 0; margin: 0.9rem 0; }
    .fig-card { border: 1px solid var(--border); background: var(--card); border-radius: 0.75rem; padding: 1rem 1.15rem; margin: 0; }
    .fig-hdr { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 0.5rem; font-size: 0.76rem; font-weight: 600; }
    .fig-scroll { overflow-x: auto; }
    .fig-scroll svg { width: 100%; height: auto; min-width: 680px; }
    .fig-caption { font-size: 0.78rem; line-height: 1.6; color: var(--muted-foreground); margin-top: 0.65rem; padding-top: 0.55rem; border-top: 1px solid var(--border); }
    .badge-real, .badge-pending { display: inline-block; padding: 0.04rem 0.4rem; border-radius: 9999px; font-size: 0.72rem; font-weight: 600; margin: 0 0.12rem; white-space: nowrap; }
    .badge-real { border: 1px solid var(--success); color: var(--success); background: color-mix(in srgb, var(--success) 10%, transparent); }
    .badge-pending { border: 1px solid var(--warning); color: var(--warning); background: color-mix(in srgb, var(--warning) 10%, transparent); }
    table.booktabs { width: 100%; border-collapse: collapse; font-size: 0.79rem; margin: 0.65rem 0 0.25rem; }
    table.booktabs thead th { border-top: 2px solid var(--foreground); border-bottom: 1px solid var(--foreground); padding: 0.46rem 0.52rem; font-weight: 600; text-align: left; white-space: nowrap; }
    table.booktabs tbody td { padding: 0.4rem 0.52rem; text-align: left; vertical-align: top; }
    table.booktabs tbody tr:last-child td { border-bottom: 2px solid var(--foreground); }
    table.booktabs tbody tr.row-sep td { border-top: 1px solid var(--border); }
    table.booktabs tbody tr.row-highlight { background: color-mix(in srgb, var(--primary) 8%, transparent); }
    table.booktabs th.num, table.booktabs td.num { text-align: right; font-variant-numeric: tabular-nums; }
    .overflow-x-auto { overflow-x: auto; }
    mark.anno-mark { background: color-mix(in srgb, var(--warning) 28%, transparent); color: inherit; border-bottom: 2px solid var(--warning); border-radius: 3px; padding: 0 2px; cursor: pointer; }
    .note-box { margin-top: 0.9rem; padding-top: 0.75rem; border-top: 1px solid var(--border); }
    .note-box textarea { width: 100%; font-size: 0.78rem; padding: 0.5rem 0.65rem; border-radius: 0.5rem; border: 1px solid var(--border); background: var(--background); color: var(--foreground); resize: vertical; }
    #toast { position: fixed; bottom: 1.25rem; right: 1.25rem; z-index: 70; display: none; padding: 0.6rem 1rem; border-radius: 0.5rem; background: var(--primary); color: var(--primary-foreground); font-size: 0.76rem; font-weight: 600; box-shadow: 0 8px 24px rgba(0,0,0,0.22); }
    svg text { font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", sans-serif; }
    .svg-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  </style>
</head>
<body>
  <header>
    <div class="container">
      <div class="hdr-top">
        <div>
          <span class="badge">${escHtml(paper.badge || paper.id)}</span>
          <span class="muted" style="margin-left:0.4rem;">Exported from Pluto (Offline)</span>
          <h1 id="paperTitle" class="paper-serif"></h1>
        </div>
        <div class="controls">
          <div class="seg">
            <button id="btn-zh" onclick="setMode('zh')">纯中文</button>
            <button id="btn-both" onclick="setMode('both')">中英对照</button>
            <button id="btn-en" onclick="setMode('en')">English</button>
          </div>
          <button class="btn-primary" onclick="copyNotes()">复制批注 (<span id="noteCount">0</span>)</button>
        </div>
      </div>
      <nav id="tocBar"></nav>
    </div>
  </header>
  <main id="mainContainer"></main>
  <div id="toast"></div>
  <script>
    const DATA = ${safeDataJson};
    let mode = 'both';
    let notes = Object.assign({}, DATA.initialReview.sectionNotes || {});
    const inlineAnnos = Array.isArray(DATA.initialReview.inlineAnnos) ? DATA.initialReview.inlineAnnos : [];
    const STORAGE_KEY = 'pluto_export_' + DATA.paper.id;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && saved.notes) notes = Object.assign(notes, saved.notes);
    } catch (_) {}
    function esc(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
    function updateCount() { document.getElementById('noteCount').textContent = Object.keys(notes).length + inlineAnnos.length; }
    function updateNote(secId, val) {
      const t = val.trim();
      if (t) notes[secId] = t; else delete notes[secId];
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ notes })); } catch (_) {}
      updateCount();
    }
    function showToast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg; el.style.display = 'block';
      clearTimeout(window._pt); window._pt = setTimeout(() => el.style.display = 'none', 2400);
    }
    function copyNotes() {
      const out = [];
      for (const s of DATA.sections) {
        const an = inlineAnnos.filter(a => a.secId === s.id);
        const sn = notes[s.id];
        if (!an.length && !sn) continue;
        out.push('【' + s.titleZh + '】');
        an.forEach((a, i) => out.push((i+1) + '. 原文：' + a.quote + '\\n批注：' + a.comment));
        if (sn) out.push('本节总评：' + sn);
      }
      if (!out.length) return showToast('暂无批注');
      navigator.clipboard?.writeText(out.join('\\n\\n')).then(() => showToast('已复制批注')).catch(() => showToast('复制失败'));
    }
    function setMode(m) {
      mode = m;
      ['zh','both','en'].forEach(k => document.getElementById('btn-'+k).className = k === m ? 'active' : '');
      document.getElementById('paperTitle').textContent = m === 'en' ? DATA.paper.titleEn : DATA.paper.titleZh;
      const isEn = m === 'en';
      document.getElementById('tocBar').innerHTML = DATA.sections.map(s => '<a href="#sec-'+s.id+'">'+esc(isEn?s.navEn:s.navZh)+'</a>').join('');
      document.getElementById('mainContainer').innerHTML = DATA.sections.map(s => {
        const body = m === 'zh'
          ? '<div class="prose-body paper-serif">'+s.zh+'</div>'
          : m === 'en'
            ? '<div class="prose-body paper-serif">'+s.en+'</div>'
            : '<div class="bilingual-grid"><div class="lang-col"><div class="lang-label">中文精写稿</div><div class="prose-body paper-serif">'+s.zh+'</div></div><div class="lang-col"><div class="lang-label">English Manuscript</div><div class="prose-body paper-serif">'+s.en+'</div></div></div>';
        const fig = s.figure ? '<figure class="fig-card"><div class="fig-hdr"><span>'+esc((isEn?s.figure.titleEn:s.figure.titleZh).replace(/\\u00b7|\\u2014/g,' '))+'</span></div><div class="fig-scroll">'+s.figure.svgHtml.replace(/\\u00b7/g,' ')+'</div><figcaption class="fig-caption">'+(isEn?s.figure.captionEn:s.figure.captionZh).replace(/\\u00b7|\\u2014/g,' ')+'</figcaption></figure>' : '';
        return '<article id="sec-'+s.id+'"><div class="sec-hdr"><h2 class="paper-serif">'+esc(isEn?s.titleEn:s.titleZh)+'</h2><span class="muted">'+(m==='both'?'中英对照':isEn?'EN':'中文')+'</span></div>'+body+'<div class="note-box"><textarea rows="2" placeholder="本节总评..." oninput="updateNote(\\''+s.id+'\\',this.value)">'+esc(notes[s.id]||'')+'</textarea></div></article>'+fig;
      }).join('');
      updateCount();
    }
    setMode('both');
  </script>
</body>
</html>`;
}

function getGitStatus() {
  const gitDir = path.join(DATA_DIR, '.git');
  if (!fs.existsSync(gitDir)) {
    return { initialized: false, branch: '', changes: [], commits: [] };
  }
  try {
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: DATA_DIR,
      encoding: 'utf8',
    }).trim();
    const statusRaw = execFileSync('git', ['status', '--short'], {
      cwd: DATA_DIR,
      encoding: 'utf8',
    }).trim();
    const changes = statusRaw
      ? statusRaw.split(/\r?\n/).map(line => ({
          status: line.slice(0, 2).trim(),
          path: line.slice(3).trim(),
        }))
      : [];
    let commits = [];
    try {
      const logRaw = execFileSync(
        'git',
        ['log', '-n', '12', '--pretty=format:%H|%h|%s|%ci'],
        { cwd: DATA_DIR, encoding: 'utf8' }
      ).trim();
      commits = logRaw
        ? logRaw.split(/\r?\n/).map(line => {
            const [hash, shortHash, message, date] = line.split('|');
            return { hash, shortHash, message, date };
          })
        : [];
    } catch {
      commits = [];
    }
    return { initialized: true, branch, changes, commits };
  } catch (err) {
    return { initialized: true, branch: '', changes: [], commits: [], error: err.message };
  }
}

function sanitizeTags(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const t = String(raw || '').trim();
    if (!t || t.length > 40 || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function htmlToMarkdown(html) {
  let s = String(html || '');
  s = s.replace(/<span class="badge-(?:real|pending)">([\s\S]*?)<\/span>/gi, '[$1]');
  s = s.replace(/<mark[^>]*>([\s\S]*?)<\/mark>/gi, '$1');
  s = s.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, tbl) => {
    const rows = [];
    const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let m;
    while ((m = trRe.exec(tbl)) !== null) {
      const cells = [];
      const cellRe = /<(th|td)[^>]*>([\s\S]*?)<\/\1>/gi;
      let cm;
      while ((cm = cellRe.exec(m[1])) !== null) {
        cells.push(decodeHtmlEntities(cm[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()));
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return '';
    const header = `| ${rows[0].join(' | ')} |`;
    const sep = `| ${rows[0].map(() => '---').join(' | ')} |`;
    const body = rows.slice(1).map(r => `| ${r.join(' | ')} |`).join('\n');
    return `\n\n${header}\n${sep}${body ? '\n' + body : ''}\n\n`;
  });
  s = s.replace(/<div class="math-block"[^>]*>([\s\S]*?)<\/div>/gi, (_, inner) => {
    const txt = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    return `\n\n> **Formula:** ${txt}\n\n`;
  });
  s = s.replace(/<div class="theorem-box"[^>]*>([\s\S]*?)<\/div>/gi, (_, inner) => `\n\n${inner.trim()}\n\n`);
  s = s.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n\n### $1\n\n');
  s = s.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, '**$1**');
  s = s.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, '**$1**');
  s = s.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, '*$1*');
  s = s.replace(/<i[^>]*>([\s\S]*?)<\/i>/gi, '*$1*');
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`');
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '- $1\n');
  s = s.replace(/<\/?(?:ul|ol|div)[^>]*>/gi, '\n');
  s = s.replace(/<img\s+[^>]*src="([^"]+)"[^>]*alt="([^"]*)"[^>]*\/?>/gi, '![$2]($1)');
  s = s.replace(/<img\s+[^>]*src="([^"]+)"[^>]*\/?>/gi, '![]($1)');
  s = s.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, '$1\n\n');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<sub>([\s\S]*?)<\/sub>/gi, '_$1');
  s = s.replace(/<sup>([\s\S]*?)<\/sup>/gi, '^$1');
  s = s.replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(s).replace(/\n{3,}/g, '\n\n').trim();
}

function escapeLatexText(s) {
  return String(s || '')
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([%$&#_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function htmlToLatex(html) {
  let s = String(html || '');
  const tokens = [];
  const stash = val => {
    const id = `@@PLUTOTOK${tokens.length}@@`;
    tokens.push(val);
    return id;
  };
  s = s.replace(/<span class="badge-(?:real|pending)">([\s\S]*?)<\/span>/gi, (_, t) => stash(`\\textsc{[${escapeLatexText(decodeHtmlEntities(t.trim()))}]}`));
  s = s.replace(/<mark[^>]*>([\s\S]*?)<\/mark>/gi, '$1');
  s = s.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, tbl) => {
    const rows = [];
    const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let m;
    while ((m = trRe.exec(tbl)) !== null) {
      const cells = [];
      const cellRe = /<(th|td)[^>]*>([\s\S]*?)<\/\1>/gi;
      let cm;
      while ((cm = cellRe.exec(m[1])) !== null) {
        cells.push(escapeLatexText(decodeHtmlEntities(cm[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())));
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return '';
    const cols = rows[0].length;
    const align = 'l' + 'r'.repeat(Math.max(0, cols - 1));
    const head = rows[0].join(' & ') + ' \\\\';
    const body = rows.slice(1).map(r => r.join(' & ') + ' \\\\').join('\n');
    return stash(`\n\\begin{table}[h]\n\\centering\n\\small\n\\begin{tabular}{${align}}\n\\toprule\n${head}\n\\midrule\n${body}\n\\bottomrule\n\\end{tabular}\n\\end{table}\n`);
  });
  s = s.replace(/<div class="math-block"[^>]*>([\s\S]*?)<\/div>/gi, (_, inner) => {
    const txt = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    return stash(`\n\\begin{equation*}\n% ${txt}\n\\end{equation*}\n`);
  });
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => stash(`\\texttt{${escapeLatexText(decodeHtmlEntities(inner))}}`));
  s = s.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, (_, inner) => stash(`\\textbf{${htmlToLatexInline(inner)}}`));
  s = s.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, (_, inner) => stash(`\\textit{${htmlToLatexInline(inner)}}`));
  s = s.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_, inner) => {
    const items = [];
    const liRe = /<li[^>]*>([\s\S]*?)<\/li>/gi;
    let m;
    while ((m = liRe.exec(inner)) !== null) items.push(`  \\item ${htmlToLatexInline(m[1])}`);
    return stash(`\n\\begin{itemize}\n${items.join('\n')}\n\\end{itemize}\n`);
  });
  s = s.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner) => {
    const items = [];
    const liRe = /<li[^>]*>([\s\S]*?)<\/li>/gi;
    let m;
    while ((m = liRe.exec(inner)) !== null) items.push(`  \\item ${htmlToLatexInline(m[1])}`);
    return stash(`\n\\begin{enumerate}\n${items.join('\n')}\n\\end{enumerate}\n`);
  });
  s = s.replace(/<div class="theorem-box"[^>]*>([\s\S]*?)<\/div>/gi, (_, inner) => `\n\n${inner}\n\n`);
  s = s.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_, inner) => `\n${htmlToLatexInline(inner)}\n\n`);
  s = s.replace(/<[^>]+>/g, '');
  let out = escapeLatexText(decodeHtmlEntities(s));
  out = out.replace(/@@PLUTOTOK(\d+)@@/g, (_, idx) => tokens[Number(idx)] || '');
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

function htmlToLatexInline(inner) {
  let s = String(inner || '');
  const tokens = [];
  const stash = val => {
    const id = `@@PLUTOIN${tokens.length}@@`;
    tokens.push(val);
    return id;
  };
  s = s.replace(/<span class="badge-(?:real|pending)">([\s\S]*?)<\/span>/gi, (_, t) => stash(`\\textsc{[${escapeLatexText(decodeHtmlEntities(t.trim()))}]}`));
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, x) => stash(`\\texttt{${escapeLatexText(decodeHtmlEntities(x))}}`));
  s = s.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, (_, x) => stash(`\\textbf{${escapeLatexText(decodeHtmlEntities(x.replace(/<[^>]+>/g, '')))}}`));
  s = s.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, (_, x) => stash(`\\textit{${escapeLatexText(decodeHtmlEntities(x.replace(/<[^>]+>/g, '')))}}`));
  s = s.replace(/<sub>([\s\S]*?)<\/sub>/gi, (_, x) => stash(`\\textsubscript{${escapeLatexText(decodeHtmlEntities(x.replace(/<[^>]+>/g, '')))}}`));
  s = s.replace(/<sup>([\s\S]*?)<\/sup>/gi, (_, x) => stash(`\\textsuperscript{${escapeLatexText(decodeHtmlEntities(x.replace(/<[^>]+>/g, '')))}}`));
  s = s.replace(/<[^>]+>/g, '');
  let out = escapeLatexText(decodeHtmlEntities(s));
  out = out.replace(/@@PLUTOIN(\d+)@@/g, (_, idx) => tokens[Number(idx)] || '');
  return out;
}

function buildMarkdownExport({ paper, cards, figures, lang }) {
  const isZhOnly = lang === 'zh';
  const isEnOnly = lang === 'en';
  const figById = new Map((figures || []).map(f => [f.id, f]));
  const lines = [];
  if (isZhOnly) lines.push(`# ${paper.titleZh || paper.id}`);
  else if (isEnOnly) lines.push(`# ${paper.titleEn || paper.id}`);
  else lines.push(`# ${paper.titleEn || paper.id}\n\n> ${paper.titleZh || ''}`);

  for (const sec of paper.sections || []) {
    const title = isZhOnly ? sec.titleZh : isEnOnly ? sec.titleEn : `${sec.titleEn} / ${sec.titleZh}`;
    lines.push(`\n## ${title}\n`);
    const secCards = (cards || []).filter(c => c.sectionId === sec.id && c.kind !== 'figure');
    for (const c of secCards) {
      if (!isEnOnly && c.subheadingZh) lines.push(`### ${c.subheadingZh}\n`);
      else if (isEnOnly && c.subheadingEn) lines.push(`### ${c.subheadingEn}\n`);
      if (isZhOnly) {
        if (c.zh) lines.push(htmlToMarkdown(c.zh) + '\n');
      } else if (isEnOnly) {
        if (c.en) lines.push(htmlToMarkdown(c.en) + '\n');
      } else {
        if (c.zh) lines.push(`**[中文]**\n\n${htmlToMarkdown(c.zh)}\n`);
        if (c.en) lines.push(`**[English]**\n\n${htmlToMarkdown(c.en)}\n`);
      }
    }
    if (sec.figureAfter) {
      const fig = figById.get(`fig-${sec.figureAfter}`);
      if (fig) {
        const cap = decodeHtmlEntities((isZhOnly ? fig.captionZh : fig.captionEn).replace(/<[^>]+>/g, '').trim());
        lines.push(`> **${isZhOnly ? fig.titleZh : fig.titleEn}**\n> ${cap}\n`);
      }
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function buildTypesetHtmlSource({ paper, cards, figures, lang = 'both' }) {
  const isZhOnly = lang === 'zh';
  const isEnOnly = lang === 'en';
  const title = isZhOnly ? paper.titleZh || paper.id : paper.titleEn || paper.titleZh || paper.id;
  const parts = [`<h1>${escHtml(title)}</h1>`];
  for (const sec of paper.sections || []) {
    const secTitle = isZhOnly ? sec.titleZh : isEnOnly ? sec.titleEn : `${sec.titleEn} / ${sec.titleZh}`;
    parts.push(`<h2>${escHtml(secTitle)}</h2>`);
    const secCards = (cards || []).filter(c => c.sectionId === sec.id && c.kind !== 'figure');
    for (const c of secCards) {
      if (!isEnOnly && c.subheadingZh) parts.push(`<h3>${escHtml(c.subheadingZh)}</h3>`);
      else if (isEnOnly && c.subheadingEn) parts.push(`<h3>${escHtml(c.subheadingEn)}</h3>`);
      if (isZhOnly) {
        if (c.zh) parts.push(c.zh);
      } else if (isEnOnly) {
        if (c.en) parts.push(c.en);
      } else {
        if (c.zh) parts.push(c.zh);
        if (c.en) parts.push(c.en);
      }
    }
  }
  return parts.join('\n\n') + '\n';
}

function buildLatexExport({ paper, cards, figures }) {
  const figById = new Map((figures || []).map(f => [f.id, f]));
  const body = [];
  for (const sec of paper.sections || []) {
    const secTitle = sec.titleEn || sec.titleZh || sec.id;
    if (/abstract/i.test(sec.id)) {
      const absCards = (cards || []).filter(c => c.sectionId === sec.id && c.kind !== 'figure');
      body.push(`\\begin{abstract}\n${absCards.map(c => htmlToLatex(c.en || c.zh)).join('\n\n')}\n\\end{abstract}\n`);
      continue;
    }
    if (/appendix/i.test(sec.id)) {
      body.push(`\\appendix\n\\section{${escapeLatexText(secTitle.replace(/^\d+[\s.–-]*/, ''))}}`);
    } else {
      body.push(`\\section{${escapeLatexText(secTitle.replace(/^\d+[\s.–-]*/, ''))}}`);
    }
    const secCards = (cards || []).filter(c => c.sectionId === sec.id && c.kind !== 'figure');
    for (const c of secCards) {
      if (c.kind === 'references') continue;
      if (c.subheadingEn) {
        body.push(`\\subsection{${escapeLatexText(c.subheadingEn.replace(/^[0-9A-Za-z.]+\s*/, ''))}}`);
      }
      const tex = htmlToLatex(c.en || c.zh);
      if (tex) body.push(tex + '\n');
    }
    if (sec.figureAfter) {
      const fig = figById.get(`fig-${sec.figureAfter}`);
      if (fig) {
        const cap = escapeLatexText(decodeHtmlEntities((fig.captionEn || fig.captionZh || '').replace(/<[^>]+>/g, '').trim()));
        body.push(`\\begin{figure}[h]\n\\centering\n% TODO: Insert ${fig.id} PDF/PNG asset\n\\caption{${cap}}\n\\label{fig:${fig.number}}\n\\end{figure}\n`);
      }
    }
  }
  const hasCjk = /[\u4e00-\u9fff]/.test(`${paper.titleEn || ''} ${body.join('\n')}`);
  return `\\documentclass[10pt]{article}
\\usepackage[utf8]{inputenc}
${hasCjk ? '\\usepackage{xeCJK}\n' : ''}\\usepackage{booktabs}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage{hyperref}

\\title{${escapeLatexText(paper.titleEn || paper.titleZh || paper.id)}}
\\author{}
\\date{}

\\begin{document}
\\maketitle

${body.join('\n\n')}

\\bibliographystyle{plainnat}
\\bibliography{references}
\\end{document}
`;
}

function slugifyPaperId(raw) {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `paper-${Date.now().toString(36)}`;
}

const aiEngine = createAiEngine({
  rootDir: ROOT,
  configPath: AI_CONFIG_PATH,
  readJson,
  writeJsonAtomic,
});

const devAgent = createDevAgent({
  appRoot: ROOT,
  dataDir: DATA_DIR,
  configPath: AI_CONFIG_PATH,
  host: HOST,
  port: PORT,
});

let restartScheduled = false;
function scheduleGracefulRestart() {
  if (restartScheduled) return;
  restartScheduled = true;
  const supervised = process.env.PLUTO_SUPERVISED === '1';
  setTimeout(() => {
    if (!supervised) {
      const helperPath = path.join(ROOT, 'lib', 'devRestart.mjs');
      const payload = JSON.stringify({
        oldPid: process.pid,
        serverPath: __filename,
        args: process.argv.slice(2),
        cwd: ROOT,
        env: {
          PORT: String(PORT),
          HOST,
          PLUTO_DATA_DIR: DATA_DIR,
        },
      });
      try {
        const helper = spawn(process.execPath, [helperPath, payload], {
          cwd: ROOT,
          detached: true,
          stdio: 'ignore',
        });
        helper.unref();
      } catch (err) {
        console.error('[Pluto restart helper failed]', err);
      }
    }
    try {
      server.closeAllConnections?.();
      server.close(() => process.exit(supervised ? 75 : 0));
    } catch {
      process.exit(supervised ? 75 : 0);
    }
    setTimeout(() => process.exit(supervised ? 75 : 0), 500).unref?.();
  }, 140);
}

function loadAiConfig() {
  return aiEngine.loadAiConfig();
}

function getPublicAiConfig() {
  return aiEngine.getPublicAiConfig();
}

function parseJsonLoose(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const stripped = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    return JSON.parse(stripped);
  } catch {}
  const m = stripped.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      return JSON.parse(m[0]);
    } catch {}
  }
  return null;
}

function getWorktreeGitRoot() {
  if (fs.existsSync(path.join(DATA_DIR, '.git'))) return DATA_DIR;
  if (fs.existsSync(path.join(ROOT, '.git'))) return ROOT;
  return '';
}

function tryCreateEphemeralWorktree(wtDir) {
  const gitRoot = getWorktreeGitRoot();
  if (!gitRoot) return false;
  try {
    fs.mkdirSync(path.dirname(wtDir), { recursive: true });
    execFileSync('git', ['worktree', 'add', '--detach', '--quiet', wtDir, 'HEAD'], { cwd: gitRoot });
    return true;
  } catch {
    return false;
  }
}

function cleanupEphemeralWorktree(wtDir) {
  const gitRoot = getWorktreeGitRoot();
  try {
    if (gitRoot) {
      execFileSync('git', ['worktree', 'remove', '--force', wtDir], { cwd: gitRoot });
      return;
    }
  } catch {}
  try {
    fs.rmSync(wtDir, { recursive: true, force: true });
  } catch {}
}

async function callConfiguredAI(opts) {
  return aiEngine.callConfiguredAI(opts);
}

function parseMarkdownToPaper({ paperId, titleZh, titleEn, content, lang, libEntries }) {
  const text = String(content || '').replace(/\r\n/g, '\n').trim();
  const detectedLang = lang === 'en' || lang === 'zh' ? lang : detectLanguage(text);
  const isZh = detectedLang === 'zh';
  const sections = [];
  const cards = [];

  let curSec = null;
  let curSub = '';
  let paraBuf = [];
  let secIdx = 0;
  let docTitle = '';

  const ensureSection = heading => {
    secIdx++;
    const sid = `sec-${secIdx}`;
    const clean = heading.trim() || (isZh ? `第 ${secIdx} 节` : `Section ${secIdx}`);
    const sec = {
      id: sid,
      navZh: clean.slice(0, 14),
      navEn: clean.slice(0, 14),
      titleZh: clean,
      titleEn: clean,
      figureAfter: null,
    };
    sections.push(sec);
    curSec = sec;
    curSub = '';
    return sec;
  };

  const flushParagraph = () => {
    const raw = paraBuf.join('\n').trim();
    paraBuf = [];
    if (!raw) return;
    if (!curSec) ensureSection(isZh ? '正文' : 'Draft');
    const cIdx = cards.filter(c => c.sectionId === curSec.id).length + 1;
    const html = mdToHtml(raw) || `<p>${escHtml(raw)}</p>`;
    const plain = raw.replace(/[#>*_`]/g, '').replace(/\s+/g, ' ').trim();
    const shortLabel = plain.slice(0, 24) + (plain.length > 24 ? '...' : '');
    const pLang = detectLanguage(plain);
    cards.push({
      id: `${curSec.id}-${cIdx}`,
      sectionId: curSec.id,
      kind: 'prose',
      labelZh: shortLabel,
      labelEn: shortLabel,
      subheadingZh: pLang === 'zh' ? curSub : '',
      subheadingEn: pLang === 'en' ? curSub : '',
      zh: pLang === 'zh' ? html : '',
      en: pLang === 'en' ? html : '',
      tags: [],
      status: 'none',
      version: 1,
      locked: false,
      citations: extractCitationKeys(raw, libEntries || []),
      figures: [],
      relatedCards: [],
    });
    curSub = '';
  };

  for (const line of text.split('\n')) {
    const h1 = line.match(/^#\s+(.+)/);
    const h2 = line.match(/^##\s+(.+)/);
    const h3 = line.match(/^###\s+(.+)/);
    if (h1 && !docTitle && !curSec && paraBuf.length === 0) {
      docTitle = h1[1].trim();
    } else if (h1 || h2) {
      flushParagraph();
      ensureSection((h2 || h1)[1]);
    } else if (h3) {
      flushParagraph();
      curSub = h3[1].trim();
    } else if (!line.trim()) {
      flushParagraph();
    } else {
      paraBuf.push(line);
    }
  }
  flushParagraph();

  if (!sections.length) {
    ensureSection(isZh ? '正文' : 'Draft');
  }

  const finalTitleZh = (titleZh || '').trim() || docTitle || (titleEn || '').trim() || paperId;
  const finalTitleEn = (titleEn || '').trim() || docTitle || (titleZh || '').trim() || paperId;
  const paper = {
    id: paperId,
    badge: finalTitleEn.slice(0, 28),
    titleZh: finalTitleZh,
    titleEn: finalTitleEn,
    subtitleZh: '',
    subtitleEn: '',
    version: 'v1',
    updatedAt: new Date().toISOString(),
    sections,
  };
  const review = { annoMode: 'full', sectionNotes: {}, cardNotes: {}, inlineAnnos: [], figureAnnos: [] };
  return { paper, cards, figures: [], review };
}

function parseHtmlToPaper({ paperId, titleOverride, html, libEntries }) {
  const rawHtml = String(html || '');

  // Fast path: structured bilingual HTML containing `const SECTIONS = [...]`
  const secMatch = rawHtml.match(/const SECTIONS = (\[[\s\S]*?\n\s*\]);/);
  if (secMatch) {
    try {
      const figMatch = rawHtml.match(/const REAL_EN =[\s\S]*?(?=\n\s*const SECTIONS =)/);
      const sandbox = {};
      vm.createContext(sandbox);
      vm.runInContext(
        `${figMatch ? figMatch[0] : 'const REAL_EN="";const REAL_ZH="";const PEND_EN="";const PEND_ZH="";'}\nconst SECTIONS = ${secMatch[1]};\nthis.__SECTIONS = SECTIONS;`,
        sandbox
      );
      if (Array.isArray(sandbox.__SECTIONS) && sandbox.__SECTIONS.length) {
        const titleMatch = rawHtml.match(/<title>([\s\S]*?)<\/title>/i);
        const h1Match = rawHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
        const title = (titleOverride || '').trim() || decodeHtmlEntities((h1Match?.[1] || titleMatch?.[1] || paperId).replace(/<[^>]+>/g, '').trim());
        const sections = [];
        const cards = [];
        for (const s of sandbox.__SECTIONS) {
          const sid = slugifyPaperId(s.id || `sec-${sections.length + 1}`);
          sections.push({
            id: sid,
            navZh: String(s.navZh || s.titleZh || sid).slice(0, 14),
            navEn: String(s.navEn || s.titleEn || sid).slice(0, 14),
            titleZh: String(s.titleZh || s.navZh || sid),
            titleEn: String(s.titleEn || s.navEn || sid),
            figureAfter: s.figureAfter || null,
          });
          const zhLines = String(s.zh || '').trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
          const enLines = String(s.en || '').trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
          const count = Math.max(zhLines.length, enLines.length);
          for (let i = 0; i < count; i++) {
            const z = zhLines[i] || '';
            const e = enLines[i] || '';
            const plain = decodeHtmlEntities((z || e).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
            const lbl = plain.slice(0, 22) + (plain.length > 22 ? '...' : '');
            cards.push({
              id: `${sid}-${i + 1}`,
              sectionId: sid,
              kind: 'prose',
              labelZh: lbl || `Card ${i + 1}`,
              labelEn: lbl || `Card ${i + 1}`,
              subheadingZh: '',
              subheadingEn: '',
              zh: z,
              en: e,
              tags: [],
              status: 'none',
              version: 1,
              locked: false,
              citations: extractCitationKeys(`${z}\n${e}`, libEntries || []),
              figures: [],
              relatedCards: [],
            });
          }
        }
        return {
          paper: {
            id: paperId,
            badge: title.slice(0, 28),
            titleZh: title,
            titleEn: title,
            subtitleZh: '',
            subtitleEn: '',
            version: 'v1',
            updatedAt: new Date().toISOString(),
            sections,
          },
          cards,
          figures: [],
          review: { annoMode: 'full', sectionNotes: {}, cardNotes: {}, inlineAnnos: [], figureAnnos: [] },
        };
      }
    } catch {
      // Fall back to generic HTML block parsing
    }
  }

  // Generic HTML parser
  const titleMatch = rawHtml.match(/<title>([\s\S]*?)<\/title>/i);
  const h1Match = rawHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const cleaned = rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const title = (titleOverride || '').trim() || decodeHtmlEntities((h1Match?.[1] || titleMatch?.[1] || paperId).replace(/<[^>]+>/g, '').trim());

  const blockRe = /<(h2|h3|p|ul|ol|table)[^>]*>[\s\S]*?<\/\1>/gi;
  const sections = [];
  const cards = [];
  let curSec = null;
  let curSub = '';
  let m;

  const ensureSec = h => {
    const sid = `sec-${sections.length + 1}`;
    const txt = decodeHtmlEntities(String(h || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()) || `Section ${sections.length + 1}`;
    curSec = { id: sid, navZh: txt.slice(0, 14), navEn: txt.slice(0, 14), titleZh: txt, titleEn: txt, figureAfter: null };
    sections.push(curSec);
    curSub = '';
  };

  while ((m = blockRe.exec(cleaned)) !== null) {
    const tag = m[1].toLowerCase();
    const outer = m[0];
    const plain = decodeHtmlEntities(outer.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    if (!plain) continue;
    if (tag === 'h2') {
      ensureSec(plain);
    } else if (tag === 'h3') {
      curSub = plain;
    } else {
      if (!curSec) ensureSec('Body');
      const idx = cards.filter(c => c.sectionId === curSec.id).length + 1;
      const lang = detectLanguage(plain);
      const lbl = plain.slice(0, 22) + (plain.length > 22 ? '...' : '');
      const wrapped = tag === 'table' ? `<div class="overflow-x-auto">${outer}</div>` : outer;
      cards.push({
        id: `${curSec.id}-${idx}`,
        sectionId: curSec.id,
        kind: tag === 'table' ? 'table' : 'prose',
        labelZh: lbl,
        labelEn: lbl,
        subheadingZh: lang === 'zh' ? curSub : '',
        subheadingEn: lang === 'en' ? curSub : '',
        zh: lang === 'zh' ? wrapped : '',
        en: lang === 'en' ? wrapped : '',
        tags: [],
        status: 'none',
        version: 1,
        locked: false,
        citations: extractCitationKeys(plain, libEntries || []),
        figures: [],
        relatedCards: [],
      });
      curSub = '';
    }
  }

  if (!sections.length) {
    ensureSec('Body');
  }

  return {
    paper: {
      id: paperId,
      badge: title.slice(0, 28),
      titleZh: title,
      titleEn: title,
      subtitleZh: '',
      subtitleEn: '',
      version: 'v1',
      updatedAt: new Date().toISOString(),
      sections,
    },
    cards,
    figures: [],
    review: { annoMode: 'full', sectionNotes: {}, cardNotes: {}, inlineAnnos: [], figureAnnos: [] },
  };
}

function parsePdfToPaper({ paperId, titleOverride, base64, libEntries }) {
  const cleanB64 = String(base64 || '').replace(/^data:application\/pdf;base64,/, '').trim();
  if (!cleanB64) throw new Error('PDF data is empty');
  const tmpFile = path.join(os.tmpdir(), `pluto_import_${process.pid}_${Date.now()}.pdf`);
  fs.writeFileSync(tmpFile, Buffer.from(cleanB64, 'base64'));
  let parsed;
  try {
    const stdout = execFileSync('python3', [PDF_SCRIPT_PATH, tmpFile], {
      encoding: 'utf8',
      maxBuffer: 24 * 1024 * 1024,
    });
    parsed = JSON.parse(stdout);
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {}
  }

  if (!parsed || parsed.error) {
    throw new Error(parsed?.error || 'PDF extraction failed');
  }

  const title = (titleOverride || '').trim() || parsed.title || paperId;
  const sections = [];
  const cards = [];
  const rawSecs = Array.isArray(parsed.sections) && parsed.sections.length
    ? parsed.sections
    : [{ heading: 'Body', paragraphs: [] }];

  for (const s of rawSecs) {
    const sid = `sec-${sections.length + 1}`;
    const heading = String(s.heading || `Section ${sections.length + 1}`).trim();
    sections.push({
      id: sid,
      navZh: heading.slice(0, 14),
      navEn: heading.slice(0, 14),
      titleZh: heading,
      titleEn: heading,
      figureAfter: null,
    });
    const paras = Array.isArray(s.paragraphs) ? s.paragraphs : [];
    for (let i = 0; i < paras.length; i++) {
      const txt = String(paras[i] || '').trim();
      if (!txt) continue;
      const lang = detectLanguage(txt);
      const lbl = txt.slice(0, 24) + (txt.length > 24 ? '...' : '');
      const html = `<p>${escHtml(txt)}</p>`;
      cards.push({
        id: `${sid}-${i + 1}`,
        sectionId: sid,
        kind: 'prose',
        labelZh: lbl,
        labelEn: lbl,
        subheadingZh: '',
        subheadingEn: '',
        zh: lang === 'zh' ? html : '',
        en: lang === 'en' ? html : '',
        tags: [],
        status: 'none',
        version: 1,
        locked: false,
        citations: extractCitationKeys(txt, libEntries || []),
        figures: [],
        relatedCards: [],
      });
    }
  }

  return {
    paper: {
      id: paperId,
      badge: title.slice(0, 28),
      titleZh: title,
      titleEn: title,
      subtitleZh: '',
      subtitleEn: '',
      version: 'v1',
      updatedAt: new Date().toISOString(),
      sections,
    },
    cards,
    figures: [],
    review: { annoMode: 'full', sectionNotes: {}, cardNotes: {}, inlineAnnos: [], figureAnnos: [] },
  };
}

async function refinePaperWithAI(generated) {
  const sampleCards = generated.cards.slice(0, 40).map(c => ({
    id: c.id,
    sectionId: c.sectionId,
    preview: (c.zh || c.en || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160),
  }));
  const systemPrompt = 'You normalize parsed academic paper cards into concise titles and labels. Respond strictly with valid JSON only, no markdown fences.';
  const userPrompt = `Given this parsed paper skeleton, return JSON with keys: {"titleZh": string, "titleEn": string, "labels": [{"id": string, "labelZh": string, "labelEn": string}]}. Keep labels crisp (6 to 18 chars). Do not use middle dots or em dashes.\n\nCurrent title: ${generated.paper.titleEn}\nCards:\n${JSON.stringify(sampleCards)}`;
  const aiRes = await callConfiguredAI({ systemPrompt, userPrompt });
  if (!aiRes.ok) return { refined: false, note: aiRes.unconfigured ? 'AI not configured' : aiRes.error };

  try {
    const cleanJson = aiRes.text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    const obj = JSON.parse(cleanJson);
    if (obj.titleZh) generated.paper.titleZh = String(obj.titleZh).trim();
    if (obj.titleEn) {
      generated.paper.titleEn = String(obj.titleEn).trim();
      generated.paper.badge = generated.paper.titleEn.slice(0, 28);
    }
    if (Array.isArray(obj.labels)) {
      const byId = new Map(generated.cards.map(c => [c.id, c]));
      for (const item of obj.labels) {
        const card = byId.get(item.id);
        if (!card) continue;
        if (item.labelZh) card.labelZh = String(item.labelZh).trim();
        if (item.labelEn) card.labelEn = String(item.labelEn).trim();
      }
    }
    return { refined: true, note: 'AI refined labels' };
  } catch {
    return { refined: false, note: 'AI returned non-JSON output' };
  }
}

async function handleApi(req, res, pathname, searchParams = new URLSearchParams()) {
  const method = req.method || 'GET';

  // GET /api/system/info (active Vault path, AI config path, server version)
  if (method === 'GET' && pathname === '/api/system/info') {
    const pkg = readJson(path.join(ROOT, 'package.json'), { version: '1.0.0' }) || { version: '1.0.0' };
    return sendJson(res, 200, {
      name: 'Pluto Research Studio',
      version: pkg.version || '1.0.0',
      pid: process.pid,
      dataDir: DATA_DIR,
      aiConfigPath: AI_CONFIG_PATH,
      devStateDir: devAgent.devStateDir,
      appRoot: ROOT,
      host: HOST,
      port: PORT,
    });
  }

  // -------------------------------------------------------------------------
  // Dev Agent REST APIs (persistent across restarts, detached worker)
  // -------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/dev/state') {
    return sendJson(res, 200, devAgent.getStatePayload());
  }

  if (method === 'GET' && pathname === '/api/dev/config') {
    return sendJson(res, 200, devAgent.getPublicDevConfig());
  }

  if (method === 'PUT' && pathname === '/api/dev/config') {
    const body = await readBody(req);
    return sendJson(res, 200, devAgent.saveDevConfig(body));
  }

  if (method === 'POST' && pathname === '/api/dev/annotations') {
    const body = await readBody(req);
    return sendJson(res, 201, devAgent.addAnnotation(body));
  }

  if (method === 'DELETE' && pathname === '/api/dev/annotations') {
    return sendJson(res, 200, devAgent.clearAnnotations());
  }

  const devAnnoMatch = pathname.match(/^\/api\/dev\/annotations\/([^/]+)$/);
  if (devAnnoMatch) {
    const annoId = devAnnoMatch[1];
    if (!isValidId(annoId)) return sendError(res, 400, 'Invalid annotation ID');
    if (method === 'PUT') {
      const body = await readBody(req);
      const out = devAgent.updateAnnotation(annoId, body);
      return out ? sendJson(res, 200, out) : sendError(res, 404, 'Annotation not found');
    }
    if (method === 'DELETE') {
      return sendJson(res, 200, devAgent.removeAnnotation(annoId));
    }
  }

  if (method === 'DELETE' && pathname === '/api/dev/history') {
    return sendJson(res, 200, devAgent.clearHistory());
  }

  if (method === 'POST' && pathname === '/api/dev/run') {
    const body = await readBody(req);
    const out = devAgent.startTask(body);
    return sendJson(res, out.ok ? 200 : 400, out);
  }

  const devTaskMatch = pathname.match(/^\/api\/dev\/tasks\/([^/]+)(?:\/(cancel|rollback))?$/);
  if (devTaskMatch) {
    const taskId = devTaskMatch[1];
    const action = devTaskMatch[2] || '';
    if (!isValidId(taskId)) return sendError(res, 400, 'Invalid task ID');
    if (method === 'GET' && !action) {
      const task = devAgent.getTaskMeta(taskId);
      return task ? sendJson(res, 200, task) : sendError(res, 404, 'Dev task not found');
    }
    if (method === 'POST' && action === 'cancel') {
      const out = devAgent.cancelTask(taskId);
      return sendJson(res, out.ok ? 200 : 400, out);
    }
    if (method === 'POST' && action === 'rollback') {
      const out = devAgent.rollbackTask(taskId);
      return sendJson(res, out.ok ? 200 : 400, out);
    }
  }

  if (method === 'POST' && pathname === '/api/dev/restart') {
    sendJson(res, 200, { ok: true, restarting: true, pid: process.pid });
    scheduleGracefulRestart();
    return;
  }

  // GET /api/ai/config
  if (method === 'GET' && pathname === '/api/ai/config') {
    return sendJson(res, 200, aiEngine.getPublicAiConfig());
  }

  // PUT /api/ai/config
  if (method === 'PUT' && pathname === '/api/ai/config') {
    const body = await readBody(req);
    return sendJson(res, 200, aiEngine.saveAiConfig(body));
  }

  // POST /api/ai/test (test active AI mode end-to-end)
  if (method === 'POST' && pathname === '/api/ai/test') {
    const result = await aiEngine.testActiveAiConnection();
    return sendJson(res, 200, result);
  }

  // GET /api/ai/cli/list (fast discovery + auth status + cached probe status)
  if (method === 'GET' && pathname === '/api/ai/cli/list') {
    const clis = await aiEngine.listClis();
    return sendJson(res, 200, { clis, config: aiEngine.getPublicAiConfig() });
  }

  // POST /api/ai/cli/probe (real headless connectivity probe for one or all local CLIs)
  if (method === 'POST' && pathname === '/api/ai/cli/probe') {
    const body = await readBody(req);
    const out = await aiEngine.probeClis({
      target: String(body.target || 'all').trim(),
      autoSelect: Boolean(body.autoSelect),
    });
    return sendJson(res, 200, out);
  }

  // Provider OAuth login flow endpoints
  if (method === 'POST' && pathname === '/api/ai/oauth/cli/start') {
    const body = await readBody(req);
    const out = aiEngine.startCliOAuth(String(body.providerId || body.cliId || '').trim(), {
      useAlt: Boolean(body.useAlt),
    });
    return sendJson(res, out.ok ? 200 : 400, out);
  }

  if (method === 'GET' && pathname === '/api/ai/oauth/cli/status') {
    const out = aiEngine.getCliOAuthStatus(String(searchParams.get('sessionId') || '').trim());
    return sendJson(res, out.ok ? 200 : 404, out);
  }

  if (method === 'POST' && pathname === '/api/ai/oauth/cli/submit') {
    const body = await readBody(req);
    const out = aiEngine.submitCliOAuthCode(String(body.sessionId || '').trim(), body.code);
    return sendJson(res, out.ok ? 200 : 400, out);
  }

  if (method === 'POST' && pathname === '/api/ai/oauth/cli/cancel') {
    const body = await readBody(req);
    return sendJson(res, 200, aiEngine.cancelCliOAuth(String(body.sessionId || '').trim()));
  }

  if (method === 'POST' && pathname === '/api/ai/oauth/cli/logout') {
    const body = await readBody(req);
    const out = await aiEngine.logoutCliOAuth(String(body.cliId || '').trim());
    return sendJson(res, out.ok ? 200 : 400, out);
  }

  // Standard OAuth 2.0 PKCE + OpenRouter PKCE flow endpoints
  if (method === 'POST' && pathname === '/api/ai/oauth/pkce/start') {
    const body = await readBody(req);
    const hostHdr = req.headers.host || `${HOST}:${PORT}`;
    const origin = `http://${hostHdr}`;
    const out = aiEngine.startPkceOAuth(body, origin);
    return sendJson(res, out.ok ? 200 : 400, out);
  }

  if (method === 'GET' && pathname === '/api/ai/oauth/callback') {
    const out = await aiEngine.handlePkceCallback(searchParams);
    const safeMsg = String(out.ok ? `已完成 OAuth 授权 (${out.accountLabel || 'OAuth'})` : out.error || '授权失败')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const payloadJson = JSON.stringify({
      type: 'pluto-oauth-done',
      ok: Boolean(out.ok),
      providerId: out.providerId || '',
      accountLabel: out.accountLabel || '',
      error: out.error || '',
    }).replace(/</g, '\\u003c');
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Pluto OAuth</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;color:#0f172a}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:28px 32px;max-width:420px;text-align:center;box-shadow:0 12px 32px rgba(15,23,42,.08)}
h2{margin:0 0 10px;font-size:18px}p{margin:0 0 16px;font-size:14px;color:#475569;line-height:1.6}
button{border:none;background:#2563eb;color:#fff;padding:8px 18px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer}</style></head>
<body><div class="card"><h2>${out.ok ? 'Pluto OAuth 授权成功' : 'Pluto OAuth 授权失败'}</h2><p>${safeMsg}</p>
<button onclick="window.close()">关闭窗口返回 Pluto</button></div>
<script>try{if(window.opener){window.opener.postMessage(${payloadJson},'*');}}catch(e){}
${out.ok ? 'setTimeout(function(){try{window.close();}catch(e){}},1200);' : ''}</script></body></html>`;
    res.writeHead(out.ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(html);
  }

  if (method === 'POST' && pathname === '/api/ai/oauth/pkce/revoke') {
    const body = await readBody(req);
    return sendJson(res, 200, aiEngine.revokePkceOAuth(String(body.providerId || '').trim()));
  }

  // GET /api/papers
  if (method === 'GET' && pathname === '/api/papers') {
    if (!fs.existsSync(PAPERS_DIR)) return sendJson(res, 200, []);
    const entries = fs.readdirSync(PAPERS_DIR, { withFileTypes: true });
    const papers = [];
    for (const d of entries) {
      if (!d.isDirectory()) continue;
      const pFile = path.join(PAPERS_DIR, d.name, 'paper.json');
      if (fs.existsSync(pFile)) {
        const meta = readJson(pFile);
        const cards = readJson(path.join(PAPERS_DIR, d.name, 'cards.json'), []) || [];
        papers.push({
          ...meta,
          cardCount: cards.length,
        });
      }
    }
    return sendJson(res, 200, papers);
  }

  // POST /api/papers (create a brand-new blank paper workspace)
  if (method === 'POST' && pathname === '/api/papers') {
    const body = await readBody(req);
    const titleZh = String(body.titleZh || body.title || '未命名论文').trim();
    const titleEn = String(body.titleEn || body.title || 'Untitled Manuscript').trim();
    const badge = String(body.badge || titleZh.slice(0, 28) || 'Draft').trim();
    let paperId = slugifyPaperId(body.id || badge || `paper-${Date.now().toString(36)}`);
    if (fs.existsSync(path.join(PAPERS_DIR, paperId))) {
      paperId = `${paperId}-${Date.now().toString(36).slice(-4)}`;
    }
    const paths = getPaperPaths(paperId);
    fs.mkdirSync(paths.dir, { recursive: true });
    const now = new Date().toISOString();
    const paperMeta = {
      id: paperId,
      badge,
      titleZh,
      titleEn,
      subtitleZh: '',
      subtitleEn: '',
      createdAt: now,
      updatedAt: now,
      sections: [
        {
          id: 'abstract',
          navZh: '摘要',
          navEn: 'Abstract',
          titleZh: '摘要',
          titleEn: 'Abstract',
          version: 1,
          figureAfter: null,
        },
        {
          id: 'intro',
          navZh: '1. 引言',
          navEn: '1. Intro',
          titleZh: '1. 引言',
          titleEn: '1. Introduction',
          version: 1,
          figureAfter: null,
        },
      ],
    };
    const starterCards = [
      {
        id: 'abs-1',
        sectionId: 'abstract',
        kind: 'prose',
        labelZh: '研究动机与核心贡献',
        labelEn: 'Motivation and Key Contributions',
        subheadingZh: '',
        subheadingEn: '',
        zh: '<p>在此输入中文摘要，支持所见即所得 Markdown 语法以及输入 @ 或 /cite 插入文献引用。</p>',
        en: '<p>Write your English abstract here. Supports WYSIWYG Markdown and @ or /cite citation lookup.</p>',
        status: 'none',
        tags: [],
        version: 1,
        locked: false,
        citations: [],
        relatedCards: [],
        figures: [],
        updatedAt: now,
      },
    ];
    writeJsonAtomic(paths.paper, paperMeta);
    writeJsonAtomic(paths.cards, starterCards);
    writeJsonAtomic(paths.figures, []);
    writeJsonAtomic(paths.review, {
      annoMode: 'full',
      sectionNotes: {},
      cardNotes: {},
      inlineAnnos: [],
      figureAnnos: [],
      cardChats: {},
      sectionChats: {},
    });
    writeJsonAtomic(paths.materials, []);
    writeJsonAtomic(paths.cardHistory, {});
    writeJsonAtomic(paths.sectionHistory, {});
    return sendJson(res, 201, { paper: paperMeta, cards: starterCards });
  }

  // GET /api/library
  if (method === 'GET' && pathname === '/api/library') {
    return sendJson(res, 200, loadLibrary());
  }

  // PUT /api/library
  if (method === 'PUT' && pathname === '/api/library') {
    const body = await readBody(req);
    // Ensure baseline v1 snapshot exists for any modified reference entry
    const prevLib = loadLibrary();
    const refHistMap = readJson(REF_HISTORY_PATH, {}) || {};
    let histTouched = false;
    const now = new Date().toISOString();
    for (const prevEntry of prevLib.entries || []) {
      if (!Array.isArray(refHistMap[prevEntry.key]) || refHistMap[prevEntry.key].length === 0) {
        const prevMeta = prevLib.meta?.[prevEntry.key] || {};
        refHistMap[prevEntry.key] = [makeRefSnapshot(prevEntry, prevMeta, prevMeta.version || 1, now, { message: '初始版本' })];
        histTouched = true;
      }
    }
    if (histTouched) writeJsonAtomic(REF_HISTORY_PATH, refHistMap);
    const saved = saveLibrary(body);
    return sendJson(res, 200, saved);
  }

  // POST /api/library/import
  if (method === 'POST' && pathname === '/api/library/import') {
    const body = await readBody(req);
    const incomingRaw = String(body.rawBib || '').trim();
    const defaultCategory = String(body.category || '未分类').trim() || '未分类';
    if (!incomingRaw) return sendError(res, 400, 'rawBib is required');
    const parsedIncoming = parseBibTeX(incomingRaw);
    if (!parsedIncoming.length) {
      return sendError(res, 400, 'No valid BibTeX entries found');
    }

    const current = loadLibrary();
    const entryMap = new Map(current.entries.map(e => [e.key, e]));
    const nextMeta = { ...current.meta };
    const added = [];
    const updated = [];

    for (const inc of parsedIncoming) {
      if (entryMap.has(inc.key)) {
        entryMap.set(inc.key, inc);
        updated.push(inc.key);
        if (!nextMeta[inc.key]) {
          nextMeta[inc.key] = { category: defaultCategory, tags: [], verified: false, note: '' };
        }
      } else {
        entryMap.set(inc.key, inc);
        added.push(inc.key);
        nextMeta[inc.key] = { category: defaultCategory, tags: [], verified: false, note: '' };
      }
    }

    const saved = saveLibrary({ entries: Array.from(entryMap.values()), meta: nextMeta });
    return sendJson(res, 200, { added, updated, ...saved });
  }

  // GET /api/git/status
  if (method === 'GET' && pathname === '/api/git/status') {
    return sendJson(res, 200, getGitStatus());
  }

  // POST /api/git/snapshot
  if (method === 'POST' && pathname === '/api/git/snapshot') {
    const status = getGitStatus();
    if (!status.initialized) {
      return sendError(res, 400, 'Git repository is not initialized in this workspace');
    }
    const body = await readBody(req);
    const message = String(body.message || '').trim() || `Pluto snapshot ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
    try {
      const pathsToStage = [];
      for (const rel of ['papers', 'library', '.gitignore']) {
        if (fs.existsSync(path.join(DATA_DIR, rel))) pathsToStage.push(rel);
      }
      if (pathsToStage.length > 0) {
        execFileSync('git', ['add', '--', ...pathsToStage], { cwd: DATA_DIR });
      }
      const stagedCheck = execFileSync('git', ['diff', '--cached', '--name-only'], {
        cwd: DATA_DIR,
        encoding: 'utf8',
      }).trim();
      if (!stagedCheck) {
        return sendJson(res, 200, { committed: false, message: 'No changes in papers/ or library/ to commit', ...getGitStatus() });
      }
      execFileSync('git', ['commit', '-m', message], { cwd: DATA_DIR });
      return sendJson(res, 200, { committed: true, ...getGitStatus() });
    } catch (err) {
      return sendError(res, 500, `Git snapshot failed: ${err.message}`);
    }
  }

  // GET /api/library/export-bib
  if (method === 'GET' && pathname === '/api/library/export-bib') {
    const rawBib = fs.existsSync(BIB_PATH) ? fs.readFileSync(BIB_PATH, 'utf8') : '';
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': 'attachment; filename="references.bib"',
      'Cache-Control': 'no-cache',
    });
    res.end(rawBib);
    return;
  }

  // Reference-level version control: /api/library/:key/history | /commit | /checkout
  const refVerMatch = pathname.match(/^\/api\/library\/([^/]+)\/(history|commit|checkout)$/);
  if (refVerMatch) {
    const refKey = decodeURIComponent(refVerMatch[1]);
    const action = refVerMatch[2];
    const lib = loadLibrary();
    const entry = lib.entries.find(e => e.key === refKey);
    if (!entry) return sendError(res, 404, `Reference '${refKey}' not found`);
    const meta = lib.meta[refKey] || { category: '未分类', tags: [], verified: false, note: '' };
    const histMap = readJson(REF_HISTORY_PATH, {}) || {};
    const list = Array.isArray(histMap[refKey]) ? histMap[refKey] : [];

    if (method === 'GET' && action === 'history') {
      const curVer = meta.version || 1;
      const history = list.length
        ? [...list].sort((a, b) => (b.version || 0) - (a.version || 0))
        : [makeRefSnapshot(entry, meta, curVer, new Date().toISOString(), { message: '初始版本' })];
      return sendJson(res, 200, { currentVersion: curVer, history });
    }

    if (method === 'POST' && action === 'commit') {
      const body = await readBody(req);
      const message = String(body.message || '').trim();
      const now = new Date().toISOString();
      if (list.length === 0) {
        list.push(makeRefSnapshot(entry, meta, meta.version || 1, now, { message: '初始版本' }));
      }
      const maxVer = list.reduce((acc, item) => Math.max(acc, item.version || 1), meta.version || 1);
      const nextVer = maxVer + 1;
      meta.version = nextVer;
      lib.meta[refKey] = meta;
      const saved = saveLibrary({ entries: lib.entries, meta: lib.meta });
      list.push(makeRefSnapshot(entry, meta, nextVer, now, { message }));
      histMap[refKey] = list.slice(-50);
      writeJsonAtomic(REF_HISTORY_PATH, histMap);
      const gitRes = tryGitCommit(['library'], `[Pluto] ref ${refKey} v${nextVer}${message ? `: ${message}` : ''}`);
      const history = [...histMap[refKey]].sort((a, b) => (b.version || 0) - (a.version || 0));
      return sendJson(res, 200, { library: saved, version: nextVer, gitHash: gitRes.gitHash, history });
    }

    if (method === 'POST' && action === 'checkout') {
      const body = await readBody(req);
      const targetVer = Number(body.version);
      const snap = list.find(item => item.version === targetVer);
      if (!snap) return sendError(res, 404, `Version v${targetVer} not found for '${refKey}'`);
      const nextEntries = lib.entries.map(e => (e.key === refKey && snap.entry ? { ...snap.entry, key: refKey } : e));
      const nextMeta = { ...lib.meta, [refKey]: { ...(snap.meta || {}), version: targetVer } };
      const saved = saveLibrary({ entries: nextEntries, meta: nextMeta });
      const history = [...list].sort((a, b) => (b.version || 0) - (a.version || 0));
      return sendJson(res, 200, { library: saved, version: targetVer, history });
    }
  }

  // POST /api/papers/import
  if (method === 'POST' && pathname === '/api/papers/import') {
    const body = await readBody(req, 32 * 1024 * 1024);
    const filename = String(body.filename || '');
    const ext = path.extname(filename).toLowerCase().replace('.', '');
    const format = String(body.format || body.type || ext || 'md').toLowerCase();

    if (format === 'pluto-json' || format === 'json') {
      let bundle = body.bundle;
      if (!bundle && body.content) {
        try { bundle = JSON.parse(body.content); } catch { return sendError(res, 400, 'Invalid JSON backup'); }
      }
      if (!bundle || !bundle.paper || !Array.isArray(bundle.cards)) {
        return sendError(res, 400, 'Invalid backup bundle');
      }
      let targetId = slugifyPaperId(body.paperId || bundle.paper.id || 'imported-paper');
      while (fs.existsSync(path.join(PAPERS_DIR, targetId))) {
        targetId = `${targetId.slice(0, 40)}-${Math.random().toString(36).slice(2, 6)}`;
      }
      const pPaths = getPaperPaths(targetId);
      const paper = { ...bundle.paper, id: targetId, updatedAt: new Date().toISOString() };
      const cards = bundle.cards.map(c => ({
        ...c,
        tags: sanitizeTags(c.tags),
        figures: Array.isArray(c.figures) ? c.figures : [],
        version: c.version || 1,
        locked: Boolean(c.locked),
      }));
      const figures = Array.isArray(bundle.figures) ? bundle.figures : [];
      const review = bundle.review || { annoMode: 'full', sectionNotes: {}, cardNotes: {}, inlineAnnos: [], figureAnnos: [] };
      writeJsonAtomic(pPaths.paper, paper);
      writeJsonAtomic(pPaths.cards, cards);
      writeJsonAtomic(pPaths.figures, figures);
      writeJsonAtomic(pPaths.review, review);
      return sendJson(res, 201, { paper, cardCount: cards.length, aiRefined: false });
    }

    const baseName = filename ? path.basename(filename, path.extname(filename)) : '';
    const titleHint = String(body.titleEn || body.titleZh || baseName || 'draft').trim();
    let targetId = slugifyPaperId(body.paperId || titleHint);
    while (fs.existsSync(path.join(PAPERS_DIR, targetId))) {
      targetId = `${targetId.slice(0, 40)}-${Math.random().toString(36).slice(2, 6)}`;
    }
    const { entries: libEntries } = loadLibrary();

    let generated;
    if (format === 'pdf') {
      generated = parsePdfToPaper({
        paperId: targetId,
        titleOverride: body.titleEn || body.titleZh || baseName,
        base64: body.base64 || body.content,
        libEntries,
      });
    } else if (format === 'html' || format === 'htm') {
      const content = String(body.content || '').trim();
      if (!content) return sendError(res, 400, 'HTML content is empty');
      generated = parseHtmlToPaper({
        paperId: targetId,
        titleOverride: body.titleEn || body.titleZh || baseName,
        html: content,
        libEntries,
      });
    } else {
      const content = String(body.content || '').trim();
      if (!content) return sendError(res, 400, 'Import content is empty');
      generated = parseMarkdownToPaper({
        paperId: targetId,
        titleZh: body.titleZh || baseName,
        titleEn: body.titleEn || baseName,
        content,
        lang: body.lang === 'en' || body.lang === 'zh' ? body.lang : undefined,
        libEntries,
      });
    }

    let aiResult = { refined: false, note: '' };
    if (body.useAI) {
      aiResult = await refinePaperWithAI(generated);
    }

    const pPaths = getPaperPaths(targetId);
    writeJsonAtomic(pPaths.paper, generated.paper);
    writeJsonAtomic(pPaths.cards, generated.cards);
    writeJsonAtomic(pPaths.figures, generated.figures);
    writeJsonAtomic(pPaths.review, generated.review);
    return sendJson(res, 201, {
      paper: generated.paper,
      cardCount: generated.cards.length,
      format,
      aiRefined: aiResult.refined,
      aiNote: aiResult.note,
    });
  }

  // Paper routes: /api/papers/:paperId...
  const paperMatch = pathname.match(/^\/api\/papers\/([^/]+)(?:\/(.*))?$/);
  if (paperMatch) {
    const paperId = paperMatch[1];
    const rest = paperMatch[2] || '';
    if (!isValidId(paperId)) return sendError(res, 400, 'Invalid paper ID');
    const paths = getPaperPaths(paperId);
    if (!fs.existsSync(paths.paper)) return sendError(res, 404, `Paper '${paperId}' not found`);

    // GET /api/papers/:paperId
    if (method === 'GET' && !rest) {
      return sendJson(res, 200, {
        paper: readJson(paths.paper),
        cards: readJson(paths.cards, []),
        figures: readJson(paths.figures, []),
        materials: readJson(paths.materials, []),
        review: readJson(paths.review, {
          annoMode: 'full',
          sectionNotes: {},
          cardNotes: {},
          inlineAnnos: [],
          figureAnnos: [],
          cardChats: {},
          sectionChats: {},
        }),
      });
    }

    // GET /api/papers/:paperId/export?format=tex|md|json&lang=both|zh|en
    if (method === 'GET' && rest === 'export') {
      const format = (searchParams.get('format') || 'md').toLowerCase();
      const lang = (searchParams.get('lang') || 'both').toLowerCase();
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const figures = readJson(paths.figures, []);
      const review = readJson(paths.review, { annoMode: 'full', sectionNotes: {}, cardNotes: {}, inlineAnnos: [] });
      if (format === 'json') {
        const lib = loadLibrary();
        const bundle = JSON.stringify({
          plutoBundleVersion: 1,
          exportedAt: new Date().toISOString(),
          paper,
          cards,
          figures,
          review,
          library: { entries: lib.entries, meta: lib.meta },
        }, null, 2);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${paperId}_pluto_backup.json"`,
          'Cache-Control': 'no-cache',
        });
        res.end(bundle);
        return;
      }
      if (format === 'tex') {
        const tex = buildLatexExport({ paper, cards, figures });
        res.writeHead(200, {
          'Content-Type': 'application/x-tex; charset=utf-8',
          'Content-Disposition': `attachment; filename="${paperId}.tex"`,
          'Cache-Control': 'no-cache',
        });
        res.end(tex);
        return;
      }
      const md = buildMarkdownExport({ paper, cards, figures, lang });
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="${paperId}.md"`,
        'Cache-Control': 'no-cache',
      });
      res.end(md);
      return;
    }

    // GET /api/papers/:paperId/export-html
    if (method === 'GET' && rest === 'export-html') {
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const figures = readJson(paths.figures, []);
      const review = readJson(paths.review, { annoMode: 'full', sectionNotes: {}, cardNotes: {}, inlineAnnos: [] });
      const { entries: libEntries } = loadLibrary();
      const html = buildStandaloneExportHtml({ paper, cards, figures, review, libEntries });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': `attachment; filename="${paperId}_export.html"`,
        'Cache-Control': 'no-cache',
      });
      res.end(html);
      return;
    }

    // PUT /api/papers/:paperId/review
    if (method === 'PUT' && rest === 'review') {
      const body = await readBody(req);
      const review = {
        annoMode: ['clean', 'badges', 'full'].includes(body.annoMode) ? body.annoMode : 'full',
        sectionNotes: body.sectionNotes && typeof body.sectionNotes === 'object' ? body.sectionNotes : {},
        cardNotes: body.cardNotes && typeof body.cardNotes === 'object' ? body.cardNotes : {},
        inlineAnnos: Array.isArray(body.inlineAnnos) ? body.inlineAnnos : [],
        figureAnnos: Array.isArray(body.figureAnnos) ? body.figureAnnos : [],
        cardChats: body.cardChats && typeof body.cardChats === 'object' ? body.cardChats : {},
        sectionChats: body.sectionChats && typeof body.sectionChats === 'object' ? body.sectionChats : {},
      };
      writeJsonAtomic(paths.review, review);
      return sendJson(res, 200, review);
    }

    // PUT /api/papers/:paperId/tags (create / rename / delete tags globally)
    if (method === 'PUT' && rest === 'tags') {
      const body = await readBody(req);
      const action = String(body.action || '').trim();
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const figures = readJson(paths.figures, []);
      const materials = readJson(paths.materials, []);
      if (!paper.tagRegistry || typeof paper.tagRegistry !== 'object') {
        paper.tagRegistry = { custom: [], hiddenPresets: [] };
      }
      if (!Array.isArray(paper.tagRegistry.custom)) paper.tagRegistry.custom = [];
      if (!Array.isArray(paper.tagRegistry.hiddenPresets)) paper.tagRegistry.hiddenPresets = [];

      if (action === 'create') {
        const name = String(body.name || '').trim().slice(0, 40);
        if (!name) return sendError(res, 400, 'Tag name is required');
        paper.tagRegistry.hiddenPresets = paper.tagRegistry.hiddenPresets.filter(t => t !== name);
        if (!paper.tagRegistry.custom.includes(name)) paper.tagRegistry.custom.push(name);
      } else if (action === 'rename') {
        const oldName = String(body.oldName || '').trim();
        const newName = String(body.newName || '').trim().slice(0, 40);
        if (!oldName || !newName) return sendError(res, 400, 'oldName and newName are required');
        if (oldName !== newName) {
          for (const c of cards) {
            if (Array.isArray(c.tags) && c.tags.includes(oldName)) {
              c.tags = sanitizeTags(c.tags.map(t => (t === oldName ? newName : t)));
            }
          }
          for (const f of figures) {
            if (Array.isArray(f.tags) && f.tags.includes(oldName)) {
              f.tags = sanitizeTags(f.tags.map(t => (t === oldName ? newName : t)));
            }
          }
          for (const m of materials) {
            if (Array.isArray(m.tags) && m.tags.includes(oldName)) {
              m.tags = sanitizeTags(m.tags.map(t => (t === oldName ? newName : t)));
            }
          }
          if (!paper.tagRegistry.hiddenPresets.includes(oldName)) {
            paper.tagRegistry.hiddenPresets.push(oldName);
          }
          paper.tagRegistry.hiddenPresets = paper.tagRegistry.hiddenPresets.filter(t => t !== newName);
          paper.tagRegistry.custom = paper.tagRegistry.custom.filter(t => t !== oldName);
          if (!paper.tagRegistry.custom.includes(newName)) paper.tagRegistry.custom.push(newName);
        }
      } else if (action === 'delete') {
        const name = String(body.name || '').trim();
        if (!name) return sendError(res, 400, 'Tag name is required');
        for (const c of cards) {
          if (Array.isArray(c.tags)) c.tags = c.tags.filter(t => t !== name);
        }
        for (const f of figures) {
          if (Array.isArray(f.tags)) f.tags = f.tags.filter(t => t !== name);
        }
        for (const m of materials) {
          if (Array.isArray(m.tags)) m.tags = m.tags.filter(t => t !== name);
        }
        paper.tagRegistry.custom = paper.tagRegistry.custom.filter(t => t !== name);
        if (!paper.tagRegistry.hiddenPresets.includes(name)) {
          paper.tagRegistry.hiddenPresets.push(name);
        }
      } else {
        return sendError(res, 400, 'Unsupported tag action');
      }

      paper.updatedAt = new Date().toISOString();
      writeJsonAtomic(paths.paper, paper);
      writeJsonAtomic(paths.cards, cards);
      writeJsonAtomic(paths.figures, figures);
      if (fs.existsSync(paths.materials) || materials.length) {
        writeJsonAtomic(paths.materials, materials);
      }
      return sendJson(res, 200, { paper, cards, figures, materials });
    }

    // Section routes: PUT /sections/:secId, GET /sections/:secId/history, POST /sections/:secId/commit|checkout
    const secVerMatch = rest.match(/^sections\/([^/]+)\/(history|commit|checkout)$/);
    if (secVerMatch) {
      const secId = secVerMatch[1];
      const action = secVerMatch[2];
      if (!isValidId(secId)) return sendError(res, 400, 'Invalid section ID');
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const sec = (paper.sections || []).find(s => s.id === secId);
      if (!sec) return sendError(res, 404, `Section '${secId}' not found`);

      const histMap = readJson(paths.sectionHistory, {}) || {};
      const list = Array.isArray(histMap[secId]) ? histMap[secId] : [];
      const secCards = cards.filter(c => c.sectionId === secId);

      if (method === 'GET' && action === 'history') {
        const curVer = sec.version || 1;
        const history = list.length
          ? [...list].sort((a, b) => (b.version || 0) - (a.version || 0))
          : [makeSectionSnapshot(sec, secCards, curVer, paper.updatedAt || new Date().toISOString(), { message: '初始版本' })];
        return sendJson(res, 200, { currentVersion: curVer, history });
      }

      if (method === 'POST' && action === 'commit') {
        const body = await readBody(req);
        const message = String(body.message || '').trim();
        const now = new Date().toISOString();
        if (list.length === 0) {
          list.push(makeSectionSnapshot(sec, secCards, sec.version || 1, paper.updatedAt || now, { message: '初始版本' }));
        }
        const maxVer = list.reduce((acc, item) => Math.max(acc, item.version || 1), sec.version || 1);
        const nextVer = maxVer + 1;
        sec.version = nextVer;
        paper.updatedAt = now;
        writeJsonAtomic(paths.paper, paper);
        writeJsonAtomic(paths.cards, cards);
        list.push(makeSectionSnapshot(sec, secCards, nextVer, now, { message }));
        histMap[secId] = list.slice(-50);
        writeJsonAtomic(paths.sectionHistory, histMap);
        const gitRes = tryGitCommit(
          [`papers/${paperId}`],
          `[Pluto] ${paperId} section ${secId} v${nextVer}${message ? `: ${message}` : ''}`
        );
        const history = [...histMap[secId]].sort((a, b) => (b.version || 0) - (a.version || 0));
        return sendJson(res, 200, { section: sec, paper, cards, version: nextVer, gitHash: gitRes.gitHash, history });
      }

      if (method === 'POST' && action === 'checkout') {
        const body = await readBody(req);
        const targetVer = Number(body.version);
        const snap = list.find(item => item.version === targetVer);
        if (!snap) return sendError(res, 404, `Version v${targetVer} not found for section '${secId}'`);
        const now = new Date().toISOString();
        // Auto-backup uncommitted section edits before switching away
        const latest = list[list.length - 1];
        if (latest && JSON.stringify(latest.cards || []) !== JSON.stringify(secCards)) {
          const backupVer = list.reduce((acc, item) => Math.max(acc, item.version || 1), sec.version || 1) + 1;
          list.push(makeSectionSnapshot(sec, secCards, backupVer, now, { message: '切换版本前自动备份' }));
          histMap[secId] = list.slice(-50);
          writeJsonAtomic(paths.sectionHistory, histMap);
        }
        if (snap.section) {
          Object.assign(sec, snap.section, { id: secId, version: targetVer });
        } else {
          sec.version = targetVer;
        }
        // Replace all cards of this section in place while preserving section order in cards.json
        const restoredSecCards = JSON.parse(JSON.stringify(snap.cards || []));
        const firstIdx = cards.findIndex(c => c.sectionId === secId);
        const otherCards = cards.filter(c => c.sectionId !== secId);
        let insertAt = firstIdx;
        if (insertAt === -1) {
          // Find position based on paper.sections ordering
          const secOrder = (paper.sections || []).map(s => s.id);
          const myPos = secOrder.indexOf(secId);
          insertAt = otherCards.length;
          for (let i = 0; i < otherCards.length; i++) {
            const p = secOrder.indexOf(otherCards[i].sectionId);
            if (p > myPos) {
              insertAt = i;
              break;
            }
          }
        } else {
          // Recompute index in otherCards
          let countBefore = 0;
          for (let i = 0; i < firstIdx; i++) {
            if (cards[i].sectionId !== secId) countBefore++;
          }
          insertAt = countBefore;
        }
        otherCards.splice(insertAt, 0, ...restoredSecCards);
        paper.updatedAt = now;
        writeJsonAtomic(paths.cards, otherCards);
        writeJsonAtomic(paths.paper, paper);
        const history = [...list].sort((a, b) => (b.version || 0) - (a.version || 0));
        return sendJson(res, 200, { section: sec, paper, cards: otherCards, version: targetVer, history });
      }
    }

    // PUT /api/papers/:paperId/sections/:secId
    const secEditMatch = rest.match(/^sections\/([^/]+)$/);
    if (secEditMatch && method === 'PUT') {
      const secId = secEditMatch[1];
      if (!isValidId(secId)) return sendError(res, 400, 'Invalid section ID');
      const body = await readBody(req);
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const sec = (paper.sections || []).find(s => s.id === secId);
      if (!sec) return sendError(res, 404, `Section '${secId}' not found`);
      const secHistMap = readJson(paths.sectionHistory, {}) || {};
      if (!Array.isArray(secHistMap[secId]) || secHistMap[secId].length === 0) {
        secHistMap[secId] = [makeSectionSnapshot(sec, cards.filter(c => c.sectionId === secId), sec.version || 1, paper.updatedAt || new Date().toISOString(), { message: '初始版本' })];
        writeJsonAtomic(paths.sectionHistory, secHistMap);
      }
      for (const field of ['titleZh', 'titleEn', 'navZh', 'navEn']) {
        if (typeof body[field] === 'string' && body[field].trim()) {
          sec[field] = body[field].trim();
        }
      }
      if (VALID_CARD_LAYOUTS.includes(body.layout)) {
        sec.layout = body.layout;
      }
      paper.updatedAt = new Date().toISOString();
      writeJsonAtomic(paths.paper, paper);
      return sendJson(res, 200, { section: sec, paper });
    }

    // Materials routes: /api/papers/:paperId/materials...
    const matFileMatch = rest.match(/^materials\/([^/]+)\/file$/);
    if (matFileMatch && method === 'GET') {
      const matId = matFileMatch[1];
      if (!isValidId(matId)) return sendError(res, 400, 'Invalid material ID');
      const materials = readJson(paths.materials, []);
      const mat = materials.find(m => m.id === matId);
      if (!mat || !mat.storedFile) return sendError(res, 404, 'Material file not found');
      const absFile = path.normalize(path.join(paths.materialsDir, mat.storedFile));
      if (!absFile.startsWith(paths.materialsDir + path.sep) || !fs.existsSync(absFile)) {
        return sendError(res, 404, 'File missing on disk');
      }
      const ext = path.extname(absFile).toLowerCase();
      res.writeHead(200, {
        'Content-Type': mat.mimeType || MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(absFile).pipe(res);
      return;
    }

    const matVerMatch = rest.match(/^materials\/([^/]+)\/(history|commit|checkout)$/);
    if (matVerMatch) {
      const matId = matVerMatch[1];
      const action = matVerMatch[2];
      if (!isValidId(matId)) return sendError(res, 400, 'Invalid material ID');
      const materials = readJson(paths.materials, []);
      const mat = materials.find(m => m.id === matId);
      if (!mat) return sendError(res, 404, `Material '${matId}' not found`);
      const histMap = readJson(paths.materialHistory, {}) || {};
      const list = Array.isArray(histMap[matId]) ? histMap[matId] : [];

      if (method === 'GET' && action === 'history') {
        const curVer = mat.version || 1;
        const history = list.length
          ? [...list].sort((a, b) => (b.version || 0) - (a.version || 0))
          : [makeMaterialSnapshot(mat, curVer, mat.updatedAt || new Date().toISOString(), { message: '初始版本' })];
        return sendJson(res, 200, { currentVersion: curVer, history });
      }
      if (method === 'POST' && action === 'commit') {
        const body = await readBody(req);
        const message = String(body.message || '').trim();
        const now = new Date().toISOString();
        if (list.length === 0) {
          list.push(makeMaterialSnapshot(mat, mat.version || 1, mat.updatedAt || now, { message: '初始版本' }));
        }
        const maxVer = list.reduce((acc, item) => Math.max(acc, item.version || 1), mat.version || 1);
        const nextVer = maxVer + 1;
        mat.version = nextVer;
        mat.updatedAt = now;
        writeJsonAtomic(paths.materials, materials);
        list.push(makeMaterialSnapshot(mat, nextVer, now, { message }));
        histMap[matId] = list.slice(-50);
        writeJsonAtomic(paths.materialHistory, histMap);
        const gitRes = tryGitCommit(
          [`papers/${paperId}`],
          `[Pluto] ${paperId} material ${matId} v${nextVer}${message ? `: ${message}` : ''}`
        );
        const history = [...histMap[matId]].sort((a, b) => (b.version || 0) - (a.version || 0));
        return sendJson(res, 200, { material: mat, materials, version: nextVer, gitHash: gitRes.gitHash, history });
      }
      if (method === 'POST' && action === 'checkout') {
        const body = await readBody(req);
        const targetVer = Number(body.version);
        const snap = list.find(item => item.version === targetVer);
        if (!snap) return sendError(res, 404, `Version v${targetVer} not found for material '${matId}'`);
        mat.title = snap.title ?? mat.title;
        mat.type = snap.type ?? mat.type;
        mat.description = snap.description ?? mat.description;
        mat.tags = Array.isArray(snap.tags) ? [...snap.tags] : [];
        if (typeof snap.textContent === 'string') mat.textContent = snap.textContent;
        mat.version = targetVer;
        mat.updatedAt = new Date().toISOString();
        writeJsonAtomic(paths.materials, materials);
        const history = [...list].sort((a, b) => (b.version || 0) - (a.version || 0));
        return sendJson(res, 200, { material: mat, materials, version: targetVer, history });
      }
    }

    if (method === 'GET' && rest === 'materials') {
      return sendJson(res, 200, readJson(paths.materials, []));
    }

    if (method === 'POST' && rest === 'materials') {
      const body = await readBody(req, 32 * 1024 * 1024);
      const materials = readJson(paths.materials, []);
      const now = new Date().toISOString();
      const matId = `mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const filename = String(body.filename || '').trim();
      const ext = path.extname(filename).toLowerCase();
      const mimeType = String(body.mimeType || MIME_TYPES[ext] || '').trim();
      let type = String(body.type || '').trim();
      if (!['image', 'data', 'note', 'other'].includes(type)) {
        if (/^image\//.test(mimeType) || ['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif'].includes(ext)) type = 'image';
        else if (['.csv', '.tsv', '.json', '.jsonl', '.xlsx'].includes(ext)) type = 'data';
        else if (['.md', '.txt'].includes(ext) || (!filename && body.textContent !== undefined)) type = 'note';
        else type = 'other';
      }

      let storedFile = '';
      let sizeBytes = 0;
      let textContent = typeof body.textContent === 'string' ? body.textContent : '';

      if (body.base64) {
        fs.mkdirSync(paths.materialsDir, { recursive: true });
        const cleanB64 = String(body.base64).replace(/^data:[^;]+;base64,/, '');
        const buf = Buffer.from(cleanB64, 'base64');
        sizeBytes = buf.length;
        const safeExt = ext && /^[.a-z0-9]+$/i.test(ext) ? ext : '.bin';
        storedFile = `${matId}${safeExt}`;
        fs.writeFileSync(path.join(paths.materialsDir, storedFile), buf);
        if (!textContent && ['.csv', '.tsv', '.json', '.md', '.txt', '.svg'].includes(safeExt) && buf.length <= 512 * 1024) {
          textContent = buf.toString('utf8');
        }
      } else if (textContent) {
        sizeBytes = Buffer.byteLength(textContent, 'utf8');
      }

      const item = {
        id: matId,
        title: String(body.title || (filename ? path.basename(filename, ext) : '未命名资料')).trim(),
        filename: filename || `${matId}.${type === 'data' ? 'csv' : 'md'}`,
        storedFile,
        mimeType: mimeType || (type === 'note' ? 'text/markdown' : 'application/octet-stream'),
        type,
        sizeBytes,
        description: String(body.description || '').trim(),
        tags: sanitizeTags(body.tags),
        textContent,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };

      materials.unshift(item);
      writeJsonAtomic(paths.materials, materials);
      return sendJson(res, 201, { material: item, materials });
    }

    const matItemMatch = rest.match(/^materials\/([^/]+)$/);
    if (matItemMatch) {
      const matId = matItemMatch[1];
      if (!isValidId(matId)) return sendError(res, 400, 'Invalid material ID');
      const materials = readJson(paths.materials, []);
      const idx = materials.findIndex(m => m.id === matId);
      if (idx === -1) return sendError(res, 404, `Material '${matId}' not found`);

      if (method === 'PUT') {
        const body = await readBody(req);
        const mat = materials[idx];
        const matHistMap = readJson(paths.materialHistory, {}) || {};
        if (!Array.isArray(matHistMap[matId]) || matHistMap[matId].length === 0) {
          matHistMap[matId] = [makeMaterialSnapshot(mat, mat.version || 1, mat.updatedAt || new Date().toISOString(), { message: '初始版本' })];
          writeJsonAtomic(paths.materialHistory, matHistMap);
        }
        if (typeof body.title === 'string' && body.title.trim()) mat.title = body.title.trim();
        if (typeof body.description === 'string') mat.description = body.description;
        if (['image', 'data', 'note', 'other'].includes(body.type)) mat.type = body.type;
        if (body.tags !== undefined) mat.tags = sanitizeTags(body.tags);
        if (typeof body.textContent === 'string') {
          mat.textContent = body.textContent;
          mat.sizeBytes = Buffer.byteLength(body.textContent, 'utf8');
        }
        mat.updatedAt = new Date().toISOString();
        writeJsonAtomic(paths.materials, materials);
        return sendJson(res, 200, { material: mat, materials });
      }

      if (method === 'DELETE') {
        const [removed] = materials.splice(idx, 1);
        if (removed?.storedFile) {
          const absFile = path.join(paths.materialsDir, removed.storedFile);
          try { if (fs.existsSync(absFile)) fs.unlinkSync(absFile); } catch {}
        }
        writeJsonAtomic(paths.materials, materials);
        return sendJson(res, 200, { deleted: matId, materials });
      }
    }

    // Typeset routes: /api/papers/:paperId/typeset...
    const tsFileMatch = rest.match(/^typeset\/output\/([^/]+)$/);
    if (tsFileMatch && method === 'GET') {
      const fname = path.basename(tsFileMatch[1]);
      const absFile = path.normalize(path.join(paths.typesetDir, fname));
      if (!absFile.startsWith(paths.typesetDir + path.sep) || !fs.existsSync(absFile)) {
        return sendError(res, 404, 'Compiled output not found');
      }
      const ext = path.extname(absFile).toLowerCase();
      const dl = searchParams.get('download') === '1';
      const headers = {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      };
      if (dl) headers['Content-Disposition'] = `attachment; filename="${paperId}${ext}"`;
      res.writeHead(200, headers);
      fs.createReadStream(absFile).pipe(res);
      return;
    }

    if (method === 'GET' && rest === 'typeset') {
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const figures = readJson(paths.figures, []);
      const saved = readJson(paths.typesetState, null);
      const defaultSources = {
        md: buildMarkdownExport({ paper, cards, figures, lang: 'zh' }),
        word: buildTypesetHtmlSource({ paper, cards, figures, lang: 'zh' }),
        html: buildTypesetHtmlSource({ paper, cards, figures, lang: 'zh' }),
        latex: buildLatexExport({ paper, cards, figures }),
      };
      const stateObj = saved
        ? {
            ...saved,
            annotations: Array.isArray(saved.annotations) ? saved.annotations : [],
            chatHistory: Array.isArray(saved.chatHistory) ? saved.chatHistory : [],
            sources: { ...defaultSources, ...(saved.sources || {}) },
          }
        : {
            sourceLang: 'md',
            target: 'pdf',
            template: 'single',
            lang: 'zh',
            version: 1,
            annotations: [],
            chatHistory: [],
            sources: defaultSources,
            updatedAt: paper.updatedAt || new Date().toISOString(),
          };
      return sendJson(res, 200, stateObj);
    }

    if (method === 'PUT' && rest === 'typeset') {
      const body = await readBody(req, 16 * 1024 * 1024);
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const figures = readJson(paths.figures, []);
      const prev = readJson(paths.typesetState, {
        sourceLang: 'md',
        target: 'pdf',
        template: 'single',
        lang: 'zh',
        version: 1,
        annotations: [],
        chatHistory: [],
        sources: {
          md: buildMarkdownExport({ paper, cards, figures, lang: 'zh' }),
          word: buildTypesetHtmlSource({ paper, cards, figures, lang: 'zh' }),
          html: buildTypesetHtmlSource({ paper, cards, figures, lang: 'zh' }),
          latex: buildLatexExport({ paper, cards, figures }),
        },
      });
      const tsList = readJson(paths.typesetHistory, []) || [];
      if (tsList.length === 0) {
        tsList.push({
          version: prev.version || 1,
          savedAt: prev.updatedAt || new Date().toISOString(),
          message: '初始版本',
          sources: JSON.parse(JSON.stringify(prev.sources || {})),
        });
        writeJsonAtomic(paths.typesetHistory, tsList);
      }
      if (body.syncFromPaper) {
        const lang = ['zh', 'en'].includes(body.lang) ? body.lang : (prev.lang === 'en' ? 'en' : 'zh');
        prev.lang = lang;
        prev.sources = {
          ...(prev.sources || {}),
          md: buildMarkdownExport({ paper, cards, figures, lang }),
          word: buildTypesetHtmlSource({ paper, cards, figures, lang }),
          html: buildTypesetHtmlSource({ paper, cards, figures, lang }),
          latex: buildLatexExport({ paper, cards, figures }),
        };
      }
      if (['md', 'word', 'html', 'latex'].includes(body.sourceLang)) prev.sourceLang = body.sourceLang;
      if (['md', 'docx', 'pdf'].includes(body.target)) prev.target = body.target;
      if (['single', 'two-col', 'two-page'].includes(body.template)) prev.template = body.template;
      if (['zh', 'en'].includes(body.lang)) prev.lang = body.lang;
      if (Array.isArray(body.annotations)) prev.annotations = body.annotations;
      if (Array.isArray(body.chatHistory)) prev.chatHistory = body.chatHistory;
      if (body.sources && typeof body.sources === 'object') {
        prev.sources = { ...(prev.sources || {}), ...body.sources };
      }
      prev.updatedAt = new Date().toISOString();
      writeJsonAtomic(paths.typesetState, prev);
      return sendJson(res, 200, prev);
    }

    if (method === 'POST' && rest === 'typeset/parse-docx') {
      const body = await readBody(req, 24 * 1024 * 1024);
      const cleanB64 = String(body.base64 || '').replace(/^data:[^;]+;base64,/, '').trim();
      if (!cleanB64) return sendError(res, 400, 'DOCX content is empty');
      const tmp = path.join(os.tmpdir(), `pluto_docx_${process.pid}_${Date.now()}.docx`);
      fs.writeFileSync(tmp, Buffer.from(cleanB64, 'base64'));
      try {
        const stdout = execFileSync('python3', [TYPESET_SCRIPT_PATH, 'parse-docx', tmp], {
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
        });
        return sendJson(res, 200, JSON.parse(stdout));
      } finally {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      }
    }

    if (method === 'POST' && rest === 'typeset/compile') {
      const body = await readBody(req, 16 * 1024 * 1024);
      const sourceLang = ['md', 'word', 'html', 'latex'].includes(body.sourceLang) ? body.sourceLang : 'md';
      const target = ['md', 'docx', 'pdf'].includes(body.target) ? body.target : 'pdf';
      const template = ['single', 'two-col', 'two-page'].includes(body.template) ? body.template : 'single';
      const source = String(body.source || '');
      if (!source.trim()) return sendError(res, 400, 'Source text is empty');

      fs.mkdirSync(paths.typesetDir, { recursive: true });
      const outName = `output.${target}`;
      const outPath = path.join(paths.typesetDir, outName);
      const reqFile = path.join(os.tmpdir(), `pluto_ts_req_${process.pid}_${Date.now()}.json`);
      fs.writeFileSync(
        reqFile,
        JSON.stringify({ sourceLang, target, template, source, outPath, bibPath: BIB_PATH }),
        'utf8'
      );
      try {
        const stdout = execFileSync('python3', [TYPESET_SCRIPT_PATH, 'compile', reqFile], {
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
        });
        const parsed = JSON.parse(stdout);
        return sendJson(res, 200, {
          ...parsed,
          outputUrl: `/api/papers/${encodeURIComponent(paperId)}/typeset/output/${outName}?t=${Date.now()}`,
          downloadUrl: `/api/papers/${encodeURIComponent(paperId)}/typeset/output/${outName}?download=1&t=${Date.now()}`,
        });
      } finally {
        try { if (fs.existsSync(reqFile)) fs.unlinkSync(reqFile); } catch {}
      }
    }

    const tsVerMatch = rest.match(/^typeset\/(history|commit|checkout)$/);
    if (tsVerMatch) {
      const action = tsVerMatch[1];
      const tsState = readJson(paths.typesetState, { sourceLang: 'latex', target: 'pdf', template: 'single', version: 1, sources: {} });
      const list = readJson(paths.typesetHistory, []) || [];
      if (method === 'GET' && action === 'history') {
        const curVer = tsState.version || 1;
        const history = list.length
          ? [...list].sort((a, b) => (b.version || 0) - (a.version || 0))
          : [{ version: curVer, savedAt: tsState.updatedAt || new Date().toISOString(), message: '初始版本', sources: tsState.sources || {} }];
        return sendJson(res, 200, { currentVersion: curVer, history });
      }
      if (method === 'POST' && action === 'commit') {
        const body = await readBody(req);
        const message = String(body.message || '').trim();
        const now = new Date().toISOString();
        if (list.length === 0) {
          list.push({ version: tsState.version || 1, savedAt: tsState.updatedAt || now, message: '初始版本', sources: JSON.parse(JSON.stringify(tsState.sources || {})) });
        }
        const maxVer = list.reduce((acc, item) => Math.max(acc, item.version || 1), tsState.version || 1);
        const nextVer = maxVer + 1;
        tsState.version = nextVer;
        tsState.updatedAt = now;
        writeJsonAtomic(paths.typesetState, tsState);
        list.push({ version: nextVer, savedAt: now, message, sources: JSON.parse(JSON.stringify(tsState.sources || {})) });
        writeJsonAtomic(paths.typesetHistory, list.slice(-50));
        const gitRes = tryGitCommit([`papers/${paperId}`], `[Pluto] ${paperId} typeset v${nextVer}${message ? `: ${message}` : ''}`);
        const history = [...list].sort((a, b) => (b.version || 0) - (a.version || 0));
        return sendJson(res, 200, { typeset: tsState, version: nextVer, gitHash: gitRes.gitHash, history });
      }
      if (method === 'POST' && action === 'checkout') {
        const body = await readBody(req);
        const targetVer = Number(body.version);
        const snap = list.find(item => item.version === targetVer);
        if (!snap) return sendError(res, 404, `Typeset version v${targetVer} not found`);
        tsState.sources = JSON.parse(JSON.stringify(snap.sources || {}));
        tsState.version = targetVer;
        tsState.updatedAt = new Date().toISOString();
        writeJsonAtomic(paths.typesetState, tsState);
        const history = [...list].sort((a, b) => (b.version || 0) - (a.version || 0));
        return sendJson(res, 200, { typeset: tsState, version: targetVer, history });
      }
    }

    // POST /api/papers/:paperId/ai/fix (Parallel Worktree AI Revision Engine)
    if (method === 'POST' && rest === 'ai/fix') {
      const body = await readBody(req, 16 * 1024 * 1024);
      const scope = ['card', 'section', 'typeset'].includes(body.scope) ? body.scope : 'card';
      const targetId = String(body.targetId || '').trim();
      const mode = body.mode === 'single_anno' ? 'single_anno' : 'holistic';
      const instruction = String(body.instruction || '').trim();
      const singleAnno = body.annotation && typeof body.annotation === 'object' ? body.annotation : null;

      const cfg = loadAiConfig();
      const maxBranches = cfg.worktreeEnabled
        ? Math.max(1, Math.min(16, Math.round(Number(cfg.maxWorktrees || 3)) || 3))
        : 1;

      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const figures = readJson(paths.figures, []);
      const review = readJson(paths.review, { inlineAnnos: [], figureAnnos: [] });
      const tsState = readJson(paths.typesetState, null);
      const { entries: libEntries } = loadLibrary();
      const libByKey = new Map(libEntries.map(e => [e.key, e]));

      let originalText = '';
      let targetLang =
        scope !== 'typeset' && body.targetLang === 'both'
          ? 'both'
          : body.targetLang === 'en'
            ? 'en'
            : 'zh';
      let outputFormatHint = 'Markdown';
      const ctxParts = [`论文：${paper.titleZh || paper.titleEn || paper.id}`];

      if (scope === 'card') {
        const card = cards.find(c => c.id === targetId);
        if (!card) return sendError(res, 404, `Card '${targetId}' not found`);
        if (targetLang !== 'both') {
          if (singleAnno?.lang === 'en') targetLang = 'en';
          else if (singleAnno?.lang === 'zh') targetLang = 'zh';
          else if (!card.zh && card.en) targetLang = 'en';
        }

        const zhMd = htmlToMarkdown(card.zh || '');
        const enMd = htmlToMarkdown(card.en || '');
        ctxParts.push(`范围：卡片 ${card.id} (${card.labelZh || card.labelEn})`);
        if (targetLang === 'both') {
          originalText = `${zhMd}\n${enMd}`.trim();
          ctxParts.push('待修订语言：中英文双语同步修订（必须同时输出语义严格对齐的中文 zh 与英文 en 完整正文）');
          ctxParts.push(`\n【当前中文正文】\n${zhMd || '（暂无中文，请根据英文同步补全）'}`);
          ctxParts.push(`\n【当前英文正文 (English)】\n${enMd || '(No English text yet; please generate aligned academic English)'}`);
        } else {
          originalText = targetLang === 'en' ? (enMd || zhMd) : (zhMd || enMd);
          ctxParts.push(`待修订语言：仅修订 ${targetLang === 'en' ? 'English' : '中文'}（单语模式，不要改动另一语种）`);
          ctxParts.push(`\n【当前待修订原文】\n${originalText}`);
          const otherText = targetLang === 'en' ? zhMd : enMd;
          if (otherText) ctxParts.push(`\n【另一语种参考（仅作语义参考）】\n${otherText}`);
        }

        if (mode === 'single_anno' && singleAnno) {
          const langTag = singleAnno.lang ? ` (${String(singleAnno.lang).toUpperCase()})` : '';
          const desc = singleAnno.quote
            ? `划词标注原文${langTag}：「${singleAnno.quote}」\n修改意见：${singleAnno.comment || '（未写具体评语，请自动诊断并优化该处表达、准确性与流畅度）'}`
            : `图片框选区域 [${singleAnno.figureId || 'figure'}]：${singleAnno.comment || '（未写具体评语，请结合正文完善相关描述与解释）'}`;
          ctxParts.push(`\n【本轮专项修复目标（单条批注）】\n${desc}`);
        } else {
          const annos = (review.inlineAnnos || []).filter(a => a.cardId === card.id);
          const figIds = new Set(Array.isArray(card.figures) ? card.figures : []);
          const rawT = `${card.zh || ''}\n${card.en || ''}`;
          for (const f of figures) {
            const re = new RegExp(`(?:图\\s*${f.number}(?![0-9])|Fig\\.?\\s*${f.number}(?![0-9])|Figure\\s*${f.number}(?![0-9]))`, 'i');
            if (re.test(rawT)) figIds.add(f.id);
          }
          const figAnnos = (review.figureAnnos || []).filter(fa => figIds.has(fa.figureId));
          if (annos.length) {
            ctxParts.push(
              `\n【全部划词标注 (${annos.length} 条)】\n` +
                annos
                  .map((a, i) => `${i + 1}. (${(a.lang || 'zh').toUpperCase()}) "${a.quote}" -> ${a.comment || '（无评语，需优化该处）'}`)
                  .join('\n')
            );
          }
          if (figAnnos.length) {
            ctxParts.push(
              `\n【全部图片标注 (${figAnnos.length} 条)】\n` +
                figAnnos.map((fa, i) => `${i + 1}. [${fa.figureId}] ${fa.comment || '（无评语，需核查对应正文说明）'}`).join('\n')
            );
          }
        }
        const cites = (card.citations || []).map(k => {
          const e = libByKey.get(k);
          return e ? `- \\cite{${k}}: ${(e.fields?.title || '').replace(/[{}]/g, '')}` : `- \\cite{${k}}`;
        });
        if (cites.length) ctxParts.push(`\n【关联引用】\n${cites.join('\n')}`);
      } else if (scope === 'section') {
        const sec = (paper.sections || []).find(s => s.id === targetId);
        if (!sec) return sendError(res, 404, `Section '${targetId}' not found`);
        const secCards = cards.filter(c => c.sectionId === targetId && c.kind !== 'figure');
        if (targetLang === 'both') {
          const zhBlock = secCards.map(c => `### [${c.id}] ${c.labelZh}\n${htmlToMarkdown(c.zh || '')}`).join('\n\n');
          const enBlock = secCards.map(c => `### [${c.id}] ${c.labelEn || c.labelZh}\n${htmlToMarkdown(c.en || '')}`).join('\n\n');
          originalText = `${zhBlock}\n\n${enBlock}`;
          ctxParts.push(`范围：章节 ${sec.titleZh} / ${sec.titleEn}（双语同步修订）`);
          ctxParts.push(`\n【本节当前中文原文】\n${zhBlock}`);
          ctxParts.push(`\n【本节当前英文原文 (English)】\n${enBlock}`);
        } else {
          originalText = secCards
            .map(c => `### [${c.id}] ${targetLang === 'en' ? (c.labelEn || c.labelZh) : c.labelZh}\n${htmlToMarkdown(targetLang === 'en' ? (c.en || c.zh) : (c.zh || c.en))}`)
            .join('\n\n');
          ctxParts.push(`范围：章节 ${sec.titleZh} / ${sec.titleEn}（仅修订 ${targetLang === 'en' ? 'English' : '中文'}）`);
          ctxParts.push(`\n【本节当前原文】\n${originalText}`);
        }
        const secAnnos = (review.inlineAnnos || []).filter(a => a.secId === targetId);
        if (secAnnos.length) {
          ctxParts.push(
            `\n【本节全部划词标注 (${secAnnos.length} 条)】\n` +
              secAnnos
                .map((a, i) => `${i + 1}. [${a.cardId || targetId} ${(a.lang || 'zh').toUpperCase()}] "${a.quote}" -> ${a.comment || '（无评语，需优化）'}`)
                .join('\n')
          );
        }
      } else {
        // scope === 'typeset'
        const srcLang = ['md', 'word', 'html', 'latex'].includes(body.sourceLang) ? body.sourceLang : (tsState?.sourceLang || 'md');
        outputFormatHint = srcLang === 'latex' ? 'LaTeX' : srcLang === 'html' ? 'HTML' : srcLang === 'word' ? 'HTML 片段' : 'Markdown';
        originalText = typeof body.sourceContent === 'string' ? body.sourceContent : (tsState?.sources?.[srcLang] || '');
        ctxParts.push(`范围：论文排版 (${srcLang.toUpperCase()})`);
        ctxParts.push(`\n【当前排版源码】\n${originalText}`);
        if (mode === 'single_anno' && singleAnno) {
          const desc = singleAnno.quote
            ? `划线标注文本：「${singleAnno.quote}」\n修改意见：${singleAnno.comment || '（未写评语，请精准优化该处内容与排版）'}`
            : `页面框选区域 (${Math.round((singleAnno.x || 0) * 100)}%,${Math.round((singleAnno.y || 0) * 100)}% ${Math.round((singleAnno.w || 0) * 100)}%x${Math.round((singleAnno.h || 0) * 100)}%)：${singleAnno.comment || '（未写评语，请优化对应区域的排版与内容）'}`;
          ctxParts.push(`\n【本轮专项修复目标（单条批注）】\n${desc}`);
        } else {
          const tsAnnos = Array.isArray(body.annotations) ? body.annotations : (tsState?.annotations || []);
          if (tsAnnos.length) {
            ctxParts.push(
              `\n【全部排版标注 (${tsAnnos.length} 条)】\n` +
                tsAnnos
                  .map((a, i) =>
                    a.kind === 'box'
                      ? `${i + 1}. [框选区域 ${Math.round((a.x || 0) * 100)}%,${Math.round((a.y || 0) * 100)}%] ${a.comment || '（无评语，需优化该区域排版与内容）'}`
                      : `${i + 1}. [划线] "${a.quote || ''}" -> ${a.comment || '（无评语，需优化该处）'}`
                  )
                  .join('\n')
            );
          }
        }
      }

      if (instruction) {
        ctxParts.push(`\n【用户总体修改意见】\n${instruction}`);
      }

      const modeRule =
        mode === 'single_anno'
          ? '当前任务是针对单条批注的专项修复，请输出修订后的完整正文，确保该处问题彻底修复且与上下文自然融合。'
          : '当前任务是综合全部批注与总体意见的整体修订，你必须统筹兼顾所有批注与意见，输出一份完整、连贯、顺畅的修订稿，避免各处修改互相割裂。';

      const isBilingualSync = targetLang === 'both' && scope !== 'typeset';
      const langSyncRule = isBilingualSync
        ? '当前处于中英文双语模式：你必须同步修订中文与英文两个版本，确保两者的学术论点、术语、数据、引用与修改幅度严格一致，各自符合顶会学术表达规范。'
        : '';

      const baseContext = ctxParts.join('\n');
      const fallbackPrompt = `${baseContext}\n\n【要求】\n${modeRule}${langSyncRule ? `\n${langSyncRule}` : ''}\n请直接输出完整修订后的${isBilingualSync ? '中文与英文双语' : ''} ${outputFormatHint} 正文（禁止使用中圆点和破折号）。`;

      if (!aiEngine.getPublicAiConfig().configured) {
        return sendJson(res, 200, {
          ok: false,
          unconfigured: true,
          worktreeEnabled: cfg.worktreeEnabled,
          branchCount: maxBranches,
          usedGitWorktree: false,
          mode,
          targetLang,
          variants: [],
          fallbackPrompt,
        });
      }

      // Fast single-pass academic multi-variant synthesis for cards & compact scopes (avoids 2x serial latency);
      // for very long full-section / manuscript scopes (>2200 chars), use 2-phase planner + parallel branches to avoid output truncation.
      const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const wtBaseDir = path.join(getWorktreeGitRoot() || DATA_DIR, '.pluto-worktrees');
      let anyGitWorktree = false;
      let variants = [];

      const materializeInWorktree = (wtName, content) => {
        if (!cfg.worktreeEnabled) return false;
        const wtDir = path.join(wtBaseDir, wtName);
        const createdWt = tryCreateEphemeralWorktree(wtDir);
        if (!createdWt) return false;
        anyGitWorktree = true;
        try {
          const probeFile = path.join(wtDir, 'papers', paperId, '.pluto_wt_candidate.txt');
          fs.mkdirSync(path.dirname(probeFile), { recursive: true });
          fs.writeFileSync(probeFile, content, 'utf8');
        } finally {
          cleanupEphemeralWorktree(wtDir);
        }
        return true;
      };

      const normalizeVariantItem = (raw, fallbackTitle, fallbackSummary, idx) => {
        const id = `wt-${idx + 1}`;
        const wtName = `${runId}-${id}`;
        const title = String(raw?.title || raw?.strategy || fallbackTitle || `修订方案 ${idx + 1}`)
          .trim()
          .slice(0, 24);
        const summary = String(raw?.summary || fallbackSummary || '').trim();
        let zh = typeof raw?.zh === 'string' ? raw.zh.trim() : '';
        let en = typeof raw?.en === 'string' ? raw.en.trim() : '';
        let content = typeof raw?.content === 'string' ? raw.content.trim() : '';

        if (isBilingualSync) {
          if (!zh && !en && content) {
            const zhMatch = content.match(/【中文】\s*([\s\S]*?)(?=【English】|$)/i);
            const enMatch = content.match(/【English】\s*([\s\S]*)$/i);
            if (zhMatch && enMatch) {
              zh = zhMatch[1].trim();
              en = enMatch[1].trim();
            }
          }
          if (zh && en) {
            content = `【中文】\n${zh}\n\n【English】\n${en}`;
          } else {
            content = content || zh || en;
          }
        }
        if (!content) return null;
        const usedGitWorktree = materializeInWorktree(wtName, content);
        return {
          id,
          branchName: wtName,
          title,
          strategy: title,
          summary,
          content,
          ...(isBilingualSync && (zh || en) ? { zh, en } : {}),
          usedGitWorktree,
          ok: true,
        };
      };

      const singlePassLimit = isBilingualSync ? 3600 : 2200;
      const variantSchemaHint = isBilingualSync
        ? '{"variants": [{"title": "6到12字具体学术修改方向", "summary": "一句话说明改动重点（25字以内）", "zh": "完整的修订后中文 Markdown 正文", "en": "Complete revised academic English Markdown prose"}]}'
        : `{"variants": [{"title": "6到12字具体学术修改方向", "summary": "一句话说明改动重点（25字以内）", "content": "完整的修订后${outputFormatHint}正文"}]}`;
      const singleVariantSchemaHint = isBilingualSync
        ? '{"title": "简短学术方案标题（6到12字）", "summary": "一句话说明改动重点（25字以内）", "zh": "完整的修订后中文 Markdown 正文", "en": "Complete revised academic English Markdown prose"}'
        : `{"title": "简短学术方案标题（6到12字）", "summary": "一句话说明改动重点（25字以内）", "content": "完整的修订后${outputFormatHint}正文"}`;

      if (originalText.length <= singlePassLimit) {
        const countRule =
          maxBranches > 1
            ? `你可以在 1 到 ${maxBranches} 个方案的上限内，自主决定实际需要生成几个真正有学术区分度的修订方案：如果只是明确纠错或单一表述修正，只输出 1 个方案，不要凑数；如果存在多种有价值的学术表达或论证切入角度，可输出 2 到 ${maxBranches} 个各具明确学术侧重的方案（方案标题必须贴合本文具体学术内容，不要使用固定风格模板词）。`
            : '请直接输出 1 个高质量的学术修订方案。';
        const singleSystem = `你是 Pluto 学术论文修订引擎。${modeRule} ${langSyncRule} ${countRule} 严格返回 JSON 对象：${variantSchemaHint}。禁止使用中圆点和破折号，不要输出 JSON 以外的多余文字。`;
        const aiRes = await callConfiguredAI({
          systemPrompt: singleSystem,
          userPrompt: baseContext,
          temperature: 0.35,
          cwd: ROOT,
        });
        if (!aiRes.ok) {
          return sendJson(res, 200, {
            ok: false,
            unconfigured: false,
            error: aiRes.error || 'AI 修订失败',
            worktreeEnabled: cfg.worktreeEnabled,
            branchCount: 0,
            maxBranches,
            usedGitWorktree: false,
            mode,
            targetLang,
            variants: [],
            fallbackPrompt,
          });
        }
        const parsed = parseJsonLoose(aiRes.text);
        let rawList = Array.isArray(parsed?.variants) ? parsed.variants : [];
        if (!rawList.length && parsed && (typeof parsed.content === 'string' || typeof parsed.zh === 'string' || typeof parsed.en === 'string')) {
          rawList = [parsed];
        }
        if (!rawList.length) {
          const fallbackContent = aiRes.text.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim();
          if (fallbackContent) rawList = [{ title: '学术修订', summary: '', content: fallbackContent }];
        }
        variants = rawList
          .slice(0, maxBranches)
          .map((v, idx) => normalizeVariantItem(v, `修订方案 ${idx + 1}`, '', idx))
          .filter(Boolean);
      } else {
        // Long manuscript path: Phase 1 academic planner + Phase 2 parallel execution
        let plans = [{ id: 'wt-1', title: '学术修订', guidance: '' }];
        if (maxBranches > 1) {
          const plannerSystem = `你是学术论文审阅与修改规划专家。请基于给定的论文原文、批注和修改意见，在最多 ${maxBranches} 个方案的上限内，自主决定实际需要生成几个真正有学术区分度的修改方案（1 到 ${maxBranches} 个）：如果只需单一修正则只返回 1 个方案，不要凑数；若存在多种合理学术写法，可返回 2 到 ${maxBranches} 个各具明确学术侧重的方案（方案名贴合本文具体学术内容，不要用固定模板词）。严格返回 JSON 对象：{"plans": [{"title": "方案短标题", "guidance": "25 到 60 字说明具体学术改动思路"}]}。禁止使用中圆点和破折号。`;
          const planRes = await callConfiguredAI({
            systemPrompt: plannerSystem,
            userPrompt: baseContext,
            temperature: 0.35,
            cwd: ROOT,
          });
          if (planRes.ok) {
            const parsed = parseJsonLoose(planRes.text);
            const rawPlans = Array.isArray(parsed?.plans) ? parsed.plans : [];
            const cleanPlans = rawPlans
              .filter(p => p && (p.title || p.guidance))
              .slice(0, maxBranches)
              .map((p, i) => ({
                id: `wt-${i + 1}`,
                title: String(p.title || `修订方向 ${i + 1}`).trim().slice(0, 24),
                guidance: String(p.guidance || '').trim(),
              }));
            if (cleanPlans.length) plans = cleanPlans;
          }
        }

        const results = await Promise.all(
          plans.map(async (plan, idx) => {
            const directionHint = plan.guidance
              ? `本分支学术修改方向「${plan.title}」：${plan.guidance}`
              : '请从严谨的顶级学术论文写作标准出发，直接给出高质量的完整修订稿。';
            const systemPrompt = `你是 Pluto 学术论文修订引擎（方案 ${idx + 1}/${plans.length}）。${directionHint} ${modeRule} ${langSyncRule} 严格返回 JSON 对象：${singleVariantSchemaHint}。禁止使用中圆点和破折号，不要输出 JSON 以外的多余文字。`;
            const aiRes = await callConfiguredAI({
              systemPrompt,
              userPrompt: baseContext,
              temperature: Math.min(0.65, 0.25 + idx * 0.12),
              cwd: ROOT,
            });
            if (!aiRes.ok) {
              return { id: plan.id, strategy: plan.title, title: plan.title, ok: false, error: aiRes.error };
            }
            const obj = parseJsonLoose(aiRes.text);
            const fallbackSummary = plan.guidance ? plan.guidance.slice(0, 34) : '';
            const item = obj
              ? normalizeVariantItem(obj, plan.title, fallbackSummary, idx)
              : normalizeVariantItem(
                  {
                    title: plan.title,
                    summary: fallbackSummary,
                    content: aiRes.text.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim(),
                  },
                  plan.title,
                  fallbackSummary,
                  idx
                );
            return item || { id: plan.id, strategy: plan.title, title: plan.title, ok: false, error: 'Empty revision' };
          })
        );
        variants = results.filter(r => r && r.ok);
      }

      if (!variants.length) {
        return sendJson(res, 200, {
          ok: false,
          unconfigured: false,
          error: 'AI 修订未返回有效方案',
          worktreeEnabled: cfg.worktreeEnabled,
          branchCount: 0,
          maxBranches,
          usedGitWorktree: anyGitWorktree,
          mode,
          targetLang,
          variants: [],
          fallbackPrompt,
        });
      }

      return sendJson(res, 200, {
        ok: true,
        unconfigured: false,
        worktreeEnabled: cfg.worktreeEnabled,
        branchCount: variants.length,
        maxBranches,
        usedGitWorktree: anyGitWorktree,
        mode,
        targetLang,
        variants,
      });
    }

    // POST /api/papers/:paperId/ai/chat (Pluto AI contextual chat with auto-injected annotations)
    if (method === 'POST' && rest === 'ai/chat') {
      const body = await readBody(req);
      const scope = body.scope === 'section' ? 'section' : 'card';
      const targetId = String(body.targetId || '').trim();
      const userMessage = String(body.message || '').trim();
      const history = Array.isArray(body.history) ? body.history.slice(-14) : [];
      if (!targetId || !userMessage) {
        return sendError(res, 400, 'targetId and message are required');
      }

      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const figures = readJson(paths.figures, []);
      const review = readJson(paths.review, { inlineAnnos: [], figureAnnos: [] });
      const { entries: libEntries } = loadLibrary();
      const libByKey = new Map(libEntries.map(e => [e.key, e]));

      const ctxParts = [`论文：${paper.titleZh || paper.titleEn || paper.id}`];

      if (scope === 'card') {
        const card = cards.find(c => c.id === targetId);
        if (!card) return sendError(res, 404, `Card '${targetId}' not found`);
        const sec = (paper.sections || []).find(s => s.id === card.sectionId);
        ctxParts.push(`章节：${sec ? sec.titleZh : card.sectionId}`);
        ctxParts.push(`卡片：${card.id} (${card.labelZh || card.labelEn})`);
        if (card.subheadingZh || card.subheadingEn) {
          ctxParts.push(`子标题：${card.subheadingZh || ''} / ${card.subheadingEn || ''}`);
        }
        if (card.zh) ctxParts.push(`\n【中文正文】\n${htmlToMarkdown(card.zh)}`);
        if (card.en) ctxParts.push(`\n【English】\n${htmlToMarkdown(card.en)}`);

        const annos = (review.inlineAnnos || []).filter(a => a.cardId === card.id);
        if (annos.length) {
          ctxParts.push(
            `\n【已自动注入的划词批注 (${annos.length} 条)】\n` +
              annos.map((a, i) => `${i + 1}. (${a.lang?.toUpperCase() || 'ZH'}) "${a.quote}" -> ${a.comment}`).join('\n')
          );
        }

        const figIds = new Set(Array.isArray(card.figures) ? card.figures : []);
        const rawText = `${card.zh || ''}\n${card.en || ''}`;
        for (const f of figures) {
          const re = new RegExp(`(?:图\\s*${f.number}(?![0-9])|Fig\\.?\\s*${f.number}(?![0-9])|Figure\\s*${f.number}(?![0-9]))`, 'i');
          if (re.test(rawText)) figIds.add(f.id);
        }
        const figAnnos = (review.figureAnnos || []).filter(fa => figIds.has(fa.figureId));
        if (figAnnos.length) {
          ctxParts.push(
            `\n【已自动注入的图片批注 (${figAnnos.length} 条)】\n` +
              figAnnos.map((fa, i) => `${i + 1}. [${fa.figureId}] ${fa.comment}`).join('\n')
          );
        }

        const cites = (card.citations || []).map(k => {
          const e = libByKey.get(k);
          return e ? `- \\cite{${k}}: ${(e.fields?.title || '').replace(/[{}]/g, '')} (${e.fields?.year || ''})` : `- \\cite{${k}}`;
        });
        if (cites.length) ctxParts.push(`\n【关联参考文献】\n${cites.join('\n')}`);

        const rels = (card.relatedCards || [])
          .map(r => {
            const t = cards.find(c => c.id === r.cardId);
            return t ? `- ${t.id} (${r.relationZh || '相关'}): ${t.labelZh}` : null;
          })
          .filter(Boolean);
        if (rels.length) ctxParts.push(`\n【关联卡片】\n${rels.join('\n')}`);
      } else {
        const sec = (paper.sections || []).find(s => s.id === targetId);
        if (!sec) return sendError(res, 404, `Section '${targetId}' not found`);
        const secCards = cards.filter(c => c.sectionId === targetId && c.kind !== 'figure');
        ctxParts.push(`章节：${sec.titleZh} / ${sec.titleEn}`);
        for (const c of secCards) {
          ctxParts.push(`\n--- 卡片 ${c.id}: ${c.labelZh} ---`);
          if (c.zh) ctxParts.push(htmlToMarkdown(c.zh));
          if (c.en) ctxParts.push(htmlToMarkdown(c.en));
        }
        const secAnnos = (review.inlineAnnos || []).filter(a => a.secId === targetId);
        if (secAnnos.length) {
          ctxParts.push(
            `\n【本节划词批注 (${secAnnos.length} 条)】\n` +
              secAnnos.map((a, i) => `${i + 1}. [${a.cardId || targetId}] "${a.quote}" -> ${a.comment}`).join('\n')
          );
        }
        const secFigIds = new Set();
        if (sec.figureAfter) secFigIds.add(`fig-${sec.figureAfter}`);
        for (const c of secCards) {
          for (const fid of c.figures || []) secFigIds.add(fid);
          const rawT = `${c.zh || ''}\n${c.en || ''}`;
          for (const f of figures) {
            const re = new RegExp(`(?:图\\s*${f.number}(?![0-9])|Fig\\.?\\s*${f.number}(?![0-9])|Figure\\s*${f.number}(?![0-9]))`, 'i');
            if (re.test(rawT)) secFigIds.add(f.id);
          }
        }
        const secFigAnnos = (review.figureAnnos || []).filter(fa => secFigIds.has(fa.figureId));
        if (secFigAnnos.length) {
          ctxParts.push(
            `\n【本节图片批注 (${secFigAnnos.length} 条)】\n` +
              secFigAnnos.map((fa, i) => `${i + 1}. [${fa.figureId}] ${fa.comment}`).join('\n')
          );
        }
      }

      const langMode = ['both', 'zh', 'en'].includes(body.langMode) ? body.langMode : 'both';
      const langRule =
        langMode === 'both'
          ? '当前用户处于中英文双语模式：若用户要求润色、改写或修改正文，请同步给出语义对齐的修改后双语版本，并用「【中文】」和「【English】」两段清晰分隔，以便一键同步应用到中英文正文。'
          : `当前用户处于单语模式（仅 ${langMode === 'en' ? 'English' : '中文'}）：若用户要求润色或修改正文，只需直接输出修改后的${langMode === 'en' ? '英文' : '中文'}正文，不要擅自改动另一语种。`;

      const contextBlock = ctxParts.join('\n');
      const systemPrompt =
        `你是 Pluto 学术写作与审稿助手。请基于自动注入的论文正文、划词批注、图片批注与关联文献，给出直接、具体、高水准的修改建议或重写草稿。回复使用清晰 Markdown，不要使用中圆点或破折号。${langRule}`;

      const apiMessages = [
        { role: 'user', content: `以下是当前审阅上下文（已自动注入）：\n\n${contextBlock}` },
        { role: 'assistant', content: '已收到当前正文与全部批注上下文，请告诉我你的修改或审阅需求。' },
        ...history.map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
        { role: 'user', content: userMessage },
      ];

      const aiRes = await callConfiguredAI({ systemPrompt, messages: apiMessages });
      const fallbackPrompt = `${contextBlock}\n\n【我的问题 / 修改要求】\n${userMessage}`;
      if (aiRes.ok) {
        return sendJson(res, 200, { ok: true, reply: aiRes.text, unconfigured: false });
      }
      return sendJson(res, 200, {
        ok: false,
        unconfigured: Boolean(aiRes.unconfigured),
        error: aiRes.error || 'AI 调用失败',
        fallbackPrompt,
      });
    }

    // POST /api/papers/:paperId/cards
    if (method === 'POST' && rest === 'cards') {
      const body = await readBody(req);
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const sectionId = String(body.sectionId || paper.sections?.[0]?.id || '').trim();
      if (!sectionId || !paper.sections.some(s => s.id === sectionId)) {
        return sendError(res, 400, 'Valid sectionId is required');
      }
      const existingIds = new Set(cards.map(c => c.id));
      let newId = isValidId(body.id) ? body.id : `${sectionId.slice(0, 4)}-card-${Date.now().toString(36)}`;
      while (existingIds.has(newId)) {
        newId = `${sectionId.slice(0, 4)}-${Math.random().toString(36).slice(2, 7)}`;
      }
      const newCard = {
        id: newId,
        sectionId,
        kind: ['prose', 'theorem', 'table', 'references'].includes(body.kind) ? body.kind : 'prose',
        labelZh: String(body.labelZh || '新卡片').trim(),
        labelEn: String(body.labelEn || 'New Card').trim(),
        subheadingZh: String(body.subheadingZh || '').trim(),
        subheadingEn: String(body.subheadingEn || '').trim(),
        zh: typeof body.zh === 'string' ? body.zh : '<p>在此输入中文正文...</p>',
        en: typeof body.en === 'string' ? body.en : '<p>Write English prose here...</p>',
        tags: sanitizeTags(body.tags),
        status: VALID_CARD_STATUSES.includes(body.status) ? body.status : 'none',
        version: 1,
        locked: false,
        citations: Array.isArray(body.citations) ? body.citations : [],
        figures: Array.isArray(body.figures) ? body.figures : [],
        relatedCards: Array.isArray(body.relatedCards) ? body.relatedCards : [],
      };

      let insertIdx = -1;
      if (body.afterCardId) {
        const idx = cards.findIndex(c => c.id === body.afterCardId);
        if (idx !== -1) insertIdx = idx + 1;
      }
      if (insertIdx === -1) {
        // Append at end of target section (before any figure card of that section if present)
        let lastIdx = -1;
        for (let i = 0; i < cards.length; i++) {
          if (cards[i].sectionId === sectionId && cards[i].kind !== 'figure') {
            lastIdx = i;
          }
        }
        if (lastIdx !== -1) {
          insertIdx = lastIdx + 1;
        } else {
          // Section had no content cards yet: find first card in section or end
          const firstIdx = cards.findIndex(c => c.sectionId === sectionId);
          insertIdx = firstIdx !== -1 ? firstIdx : cards.length;
        }
      }

      ensureSectionBaseline(paths, paper, cards, sectionId);
      cards.splice(insertIdx, 0, newCard);
      writeJsonAtomic(paths.cards, cards);
      paper.updatedAt = new Date().toISOString();
      writeJsonAtomic(paths.paper, paper);
      return sendJson(res, 201, { card: newCard, cards });
    }

    // POST /api/papers/:paperId/cards/:cardId/translate
    const translateMatch = rest.match(/^cards\/([^/]+)\/translate$/);
    if (translateMatch && method === 'POST') {
      const cardId = translateMatch[1];
      if (!isValidId(cardId)) return sendError(res, 400, 'Invalid card ID');
      const body = await readBody(req);
      const markdown = String(body.markdown || '').trim();
      if (!markdown) return sendError(res, 400, 'Markdown content is required');

      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const target = cards.find(c => c.id === cardId);
      if (!target) return sendError(res, 404, `Card '${cardId}' not found`);

      const sourceLang = body.sourceLang === 'en' || body.sourceLang === 'zh' ? body.sourceLang : detectLanguage(markdown);
      const targetLang = sourceLang === 'zh' ? 'en' : 'zh';
      const sourceHtml = mdToHtml(markdown);
      const prevSnap = makeCardSnapshot(target, target.version || 1, paper.updatedAt || new Date().toISOString());

      target[sourceLang] = sourceHtml;
      if (body.label && String(body.label).trim()) {
        if (sourceLang === 'zh') target.labelZh = String(body.label).trim();
        else target.labelEn = String(body.label).trim();
      }

      const targetName = targetLang === 'zh' ? '中文' : 'English';
      const systemPrompt = `You are a senior academic paper translator. Translate the user's Markdown paragraph faithfully into fluent, publication-grade ${targetName}. Preserve all Markdown formatting (**bold**, *italic*, \`code\`, lists, $$ math $$, tables), citations, and variable names. Output only the translated Markdown with no preamble or fences. Do not use middle dots or em dashes.`;
      const userPrompt = markdown;

      const aiRes = await callConfiguredAI({ systemPrompt, userPrompt });
      let translated = false;
      let needsAiConfig = false;
      let prompt = '';

      if (aiRes.ok) {
        target[targetLang] = mdToHtml(aiRes.text);
        translated = true;
      } else {
        needsAiConfig = Boolean(aiRes.unconfigured);
        prompt = `请将以下学术论文段落翻译为自然、严谨的${targetName}，保留全部 Markdown 格式、公式和引用键，直接输出译文（不要使用中圆点和破折号）：\n\n${markdown}`;
      }

      const now = new Date().toISOString();
      const historyMap = readJson(paths.cardHistory, {}) || {};
      const list = Array.isArray(historyMap[cardId]) ? historyMap[cardId] : [];
      if (list.length === 0) list.push(prevSnap);
      target.version = (target.version || 1) + 1;
      list.push(makeCardSnapshot(target, target.version, now));
      historyMap[cardId] = list.slice(-50);

      writeJsonAtomic(paths.cardHistory, historyMap);
      writeJsonAtomic(paths.cards, cards);
      paper.updatedAt = now;
      writeJsonAtomic(paths.paper, paper);

      return sendJson(res, 200, {
        card: target,
        sourceLang,
        targetLang,
        translated,
        needsAiConfig,
        aiError: aiRes.ok || aiRes.unconfigured ? '' : aiRes.error,
        prompt,
      });
    }

    // PUT /api/papers/:paperId/figures/:figureId
    const figMatch = rest.match(/^figures\/([^/]+)$/);
    if (figMatch && method === 'PUT') {
      const figureId = figMatch[1];
      if (!isValidId(figureId)) return sendError(res, 400, 'Invalid figure ID');
      const body = await readBody(req);
      const figures = readJson(paths.figures, []);
      const target = figures.find(f => f.id === figureId);
      if (!target) return sendError(res, 404, `Figure '${figureId}' not found`);
      if (body.tags !== undefined) {
        target.tags = sanitizeTags(body.tags);
      }
      writeJsonAtomic(paths.figures, figures);
      return sendJson(res, 200, target);
    }

    // GET /api/papers/:paperId/cards/:cardId/history
    const historyMatch = rest.match(/^cards\/([^/]+)\/history$/);
    if (historyMatch && method === 'GET') {
      const cardId = historyMatch[1];
      if (!isValidId(cardId)) return sendError(res, 400, 'Invalid card ID');
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const card = cards.find(c => c.id === cardId);
      if (!card) return sendError(res, 404, `Card '${cardId}' not found`);
      const historyMap = readJson(paths.cardHistory, {}) || {};
      const existing = Array.isArray(historyMap[cardId]) ? historyMap[cardId] : [];
      const history = existing.length
        ? [...existing].sort((a, b) => (b.version || 0) - (a.version || 0))
        : [makeCardSnapshot(card, card.version || 1, paper.updatedAt || new Date().toISOString(), { message: '初始版本' })];
      return sendJson(res, 200, { currentVersion: card.version || 1, history });
    }

    // POST /api/papers/:paperId/cards/:cardId/commit
    const commitCardMatch = rest.match(/^cards\/([^/]+)\/commit$/);
    if (commitCardMatch && method === 'POST') {
      const cardId = commitCardMatch[1];
      if (!isValidId(cardId)) return sendError(res, 400, 'Invalid card ID');
      const body = await readBody(req);
      const message = String(body.message || '').trim();
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const target = cards.find(c => c.id === cardId);
      if (!target) return sendError(res, 404, `Card '${cardId}' not found`);

      const now = new Date().toISOString();
      const historyMap = readJson(paths.cardHistory, {}) || {};
      const list = Array.isArray(historyMap[cardId]) ? historyMap[cardId] : [];
      if (list.length === 0) {
        list.push(makeCardSnapshot(target, target.version || 1, paper.updatedAt || now, { message: '初始版本' }));
      }
      const maxVer = list.reduce((acc, item) => Math.max(acc, item.version || 1), target.version || 1);
      const nextVer = maxVer + 1;
      target.version = nextVer;
      paper.updatedAt = now;
      writeJsonAtomic(paths.cards, cards);
      writeJsonAtomic(paths.paper, paper);
      list.push(makeCardSnapshot(target, nextVer, now, { message }));
      historyMap[cardId] = list.slice(-50);
      writeJsonAtomic(paths.cardHistory, historyMap);

      const gitRes = tryGitCommit(
        [`papers/${paperId}`],
        `[Pluto] ${paperId} card ${cardId} v${nextVer}${message ? `: ${message}` : ''}`
      );

      const history = [...historyMap[cardId]].sort((a, b) => (b.version || 0) - (a.version || 0));
      return sendJson(res, 200, { card: target, version: nextVer, gitHash: gitRes.gitHash, history });
    }

    // POST /api/papers/:paperId/cards/:cardId/checkout (and legacy /revert)
    const revertMatch = rest.match(/^cards\/([^/]+)\/(revert|checkout)$/);
    if (revertMatch && method === 'POST') {
      const cardId = revertMatch[1];
      const mode = revertMatch[2];
      if (!isValidId(cardId)) return sendError(res, 400, 'Invalid card ID');
      const body = await readBody(req);
      const targetVersion = Number(body.version);
      if (!Number.isFinite(targetVersion)) {
        return sendError(res, 400, 'Numeric version is required');
      }
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const target = cards.find(c => c.id === cardId);
      if (!target) return sendError(res, 404, `Card '${cardId}' not found`);
      const historyMap = readJson(paths.cardHistory, {}) || {};
      const list = Array.isArray(historyMap[cardId]) ? historyMap[cardId] : [];
      const snap = list.find(item => item.version === targetVersion);
      if (!snap) return sendError(res, 404, `Version ${targetVersion} not found for card '${cardId}'`);

      const now = new Date().toISOString();
      // Auto-backup uncommitted card changes before switching away
      const latest = list[list.length - 1];
      if (latest && (latest.zh !== target.zh || latest.en !== target.en || latest.labelZh !== target.labelZh)) {
        const backupVer = list.reduce((acc, item) => Math.max(acc, item.version || 1), target.version || 1) + 1;
        list.push(makeCardSnapshot(target, backupVer, now, { message: '切换版本前自动备份' }));
        historyMap[cardId] = list.slice(-50);
        writeJsonAtomic(paths.cardHistory, historyMap);
      }

      for (const field of VERSIONED_CARD_FIELDS) {
        if (snap[field] !== undefined) target[field] = JSON.parse(JSON.stringify(snap[field]));
      }
      if (mode === 'revert') {
        const maxVer = list.reduce((acc, item) => Math.max(acc, item.version || 1), target.version || 1);
        target.version = maxVer + 1;
        list.push(makeCardSnapshot(target, target.version, now, { revertedFrom: targetVersion }));
        historyMap[cardId] = list.slice(-50);
        writeJsonAtomic(paths.cardHistory, historyMap);
      } else {
        target.version = targetVersion;
      }

      writeJsonAtomic(paths.cards, cards);
      paper.updatedAt = now;
      writeJsonAtomic(paths.paper, paper);

      const history = [...(historyMap[cardId] || list)].sort((a, b) => (b.version || 0) - (a.version || 0));
      return sendJson(res, 200, { card: target, version: target.version, history });
    }

    // PUT / DELETE /api/papers/:paperId/cards/:cardId
    const cardMatch = rest.match(/^cards\/([^/]+)$/);
    if (cardMatch) {
      const cardId = cardMatch[1];
      if (!isValidId(cardId)) return sendError(res, 400, 'Invalid card ID');
      const paper = readJson(paths.paper);
      const cards = readJson(paths.cards, []);
      const idx = cards.findIndex(c => c.id === cardId);
      if (idx === -1) return sendError(res, 404, `Card '${cardId}' not found`);

      if (method === 'PUT') {
        const body = await readBody(req);
        const target = cards[idx];
        const allowed = ['labelZh', 'labelEn', 'subheadingZh', 'subheadingEn', 'zh', 'en', 'tags', 'status', 'locked', 'layout', 'citations', 'figures', 'relatedCards'];

        // Ensure baseline v1 snapshots exist for card AND its section before first edit
        ensureSectionBaseline(paths, paper, cards, target.sectionId);
        const historyMap = readJson(paths.cardHistory, {}) || {};
        if (!Array.isArray(historyMap[cardId]) || historyMap[cardId].length === 0) {
          historyMap[cardId] = [makeCardSnapshot(target, target.version || 1, paper.updatedAt || new Date().toISOString(), { message: '初始版本' })];
          writeJsonAtomic(paths.cardHistory, historyMap);
        }

        for (const field of allowed) {
          if (body[field] === undefined) continue;
          if (field === 'tags') {
            target.tags = sanitizeTags(body.tags);
            continue;
          }
          if (field === 'layout') {
            if (VALID_CARD_LAYOUTS.includes(body.layout)) target.layout = body.layout;
            continue;
          }
          if (field === 'figures' && !Array.isArray(body[field])) continue;
          if (field === 'status' && !VALID_CARD_STATUSES.includes(body[field])) {
            continue;
          }
          if (field === 'locked' && typeof body[field] !== 'boolean') continue;
          if (field === 'citations' && !Array.isArray(body[field])) continue;
          if (field === 'relatedCards' && !Array.isArray(body[field])) continue;
          target[field] = body[field];
        }

        const now = new Date().toISOString();
        if (target.version === undefined) target.version = 1;
        if (target.locked === undefined) target.locked = false;

        writeJsonAtomic(paths.cards, cards);
        paper.updatedAt = now;
        writeJsonAtomic(paths.paper, paper);
        return sendJson(res, 200, target);
      }

      if (method === 'DELETE') {
        if (cards[idx].kind === 'figure') {
          return sendError(res, 400, 'Figure cards cannot be deleted directly');
        }
        const removed = cards[idx];
        const secId = removed.sectionId;
        const sec = (paper.sections || []).find(s => s.id === secId);
        const now = new Date().toISOString();
        // Auto-preserve pre-delete section snapshot without duplicating identical v1
        if (sec) {
          const secHistMap = readJson(paths.sectionHistory, {}) || {};
          const secList = Array.isArray(secHistMap[secId]) ? secHistMap[secId] : [];
          const beforeCards = cards.filter(c => c.sectionId === secId);
          if (secList.length === 0) {
            secList.push(makeSectionSnapshot(sec, beforeCards, sec.version || 1, paper.updatedAt || now, { message: '初始版本' }));
          } else {
            const lastSnap = secList[secList.length - 1];
            if (JSON.stringify(lastSnap.cards || []) !== JSON.stringify(beforeCards)) {
              const preVer = secList.reduce((acc, item) => Math.max(acc, item.version || 1), sec.version || 1) + 1;
              secList.push(makeSectionSnapshot(sec, beforeCards, preVer, now, { message: `删除卡片 ${cardId} 前自动备份` }));
            }
          }
          const postVer = secList.reduce((acc, item) => Math.max(acc, item.version || 1), sec.version || 1) + 1;
          sec.version = postVer;
          cards.splice(idx, 1);
          const afterCards = cards.filter(c => c.sectionId === secId);
          secList.push(makeSectionSnapshot(sec, afterCards, postVer, now, { message: `删除卡片 ${cardId}` }));
          secHistMap[secId] = secList.slice(-50);
          writeJsonAtomic(paths.sectionHistory, secHistMap);
        } else {
          cards.splice(idx, 1);
        }
        writeJsonAtomic(paths.cards, cards);
        paper.updatedAt = now;
        writeJsonAtomic(paths.paper, paper);
        return sendJson(res, 200, { deleted: cardId, cards, paper });
      }
    }
  }

  return sendError(res, 404, `Unknown API endpoint: ${method} ${pathname}`);
}

function serveStatic(req, res, pathname) {
  let reqPath = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  const resolved = path.normalize(path.join(APP_DIR, reqPath));
  if (!resolved.startsWith(APP_DIR + path.sep) && resolved !== path.join(APP_DIR, 'index.html')) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    const fallback = path.join(APP_DIR, 'index.html');
    if (fs.existsSync(fallback)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(fs.readFileSync(fallback));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(resolved).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname, urlObj.searchParams);
    } else {
      serveStatic(req, res, pathname);
    }
  } catch (err) {
    console.error('[Pluto server error]', err);
    if (!res.headersSent) {
      sendError(res, 500, err.message || 'Internal server error');
    } else {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Pluto Research Studio running at http://${HOST}:${PORT}`);
  console.log(`Pluto Vault (DATA_DIR): ${DATA_DIR}`);
});
