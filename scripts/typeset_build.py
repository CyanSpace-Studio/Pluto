#!/usr/bin/env python3
"""
Pluto Typeset Compiler (zero external pip dependencies beyond PyMuPDF/fitz).
Supports:
  - Source languages: md, word (HTML/text or .docx), latex
  - Output targets:   md, docx (genuine OOXML Word document), pdf (xelatex/pdflatex or fitz.Story)
  - DOCX parser:      extracts structured HTML/Markdown from uploaded .docx files
"""
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile


def xml_esc(s):
    return (
        str(s or "")
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def strip_tags(s):
    return html.unescape(re.sub(r"<[^>]+>", "", str(s or ""))).strip()


def latex_to_blocks(tex):
    """Lightweight LaTeX -> structured blocks for MD/DOCX/HTML fallback rendering."""
    text = str(tex or "")
    # Extract body if \begin{document} exists
    m_doc = re.search(r"\\begin\{document\}([\s\S]*?)\\end\{document\}", text)
    title_m = re.search(r"\\title\{([^{}]+)\}", text)
    title = title_m.group(1).strip() if title_m else ""
    body = m_doc.group(1) if m_doc else text
    body = re.sub(r"(?m)(?<!\\)%.*$", "", body)
    body = re.sub(r"\\maketitle|\\bibliographystyle\{[^}]*\}|\\bibliography\{[^}]*\}|\\appendix", "", body)

    blocks = []
    if title:
        blocks.append({"type": "h1", "text": clean_latex_inline(title)})

    # Abstract block
    abs_m = re.search(r"\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}", body)
    if abs_m:
        blocks.append({"type": "h2", "text": "Abstract"})
        for p in re.split(r"\n\s*\n", abs_m.group(1).strip()):
            c = clean_latex_inline(p)
            if c:
                blocks.append({"type": "p", "text": c})
        body = body[: abs_m.start()] + "\n\n" + body[abs_m.end() :]

    # Ensure structural LaTeX commands start/end on their own lines
    body = re.sub(r"(\\(?:section|subsection)\*?\{[^{}]*\})", r"\n\1\n", body)
    body = re.sub(r"(\\(?:begin|end)\{(?:itemize|enumerate)\})", r"\n\1\n", body)

    lines = body.splitlines()
    buf = []

    def flush_buf():
        nonlocal buf
        raw = " ".join(l.strip() for l in buf if l.strip()).strip()
        buf = []
        if not raw:
            return
        c = clean_latex_inline(raw)
        if c:
            blocks.append({"type": "p", "text": c})

    in_list = False
    for line in lines:
        s = line.strip()
        if not s:
            flush_buf()
            continue
        sec_m = re.match(r"^\\section\*?\{(.+)\}$", s)
        if sec_m:
            flush_buf()
            blocks.append({"type": "h2", "text": clean_latex_inline(sec_m.group(1))})
            continue
        sub_m = re.match(r"^\\subsection\*?\{(.+)\}$", s)
        if sub_m:
            flush_buf()
            blocks.append({"type": "h3", "text": clean_latex_inline(sub_m.group(1))})
            continue
        if s.startswith("\\begin{itemize}") or s.startswith("\\begin{enumerate}"):
            flush_buf()
            in_list = True
            continue
        if s.startswith("\\end{itemize}") or s.startswith("\\end{enumerate}"):
            in_list = False
            continue
        if in_list and s.startswith("\\item"):
            item_txt = clean_latex_inline(s[5:].strip())
            if item_txt:
                blocks.append({"type": "li", "text": item_txt})
            continue
        if s.startswith("\\begin{") or s.startswith("\\end{") or s.startswith("\\centering") or s.startswith("\\small"):
            flush_buf()
            continue
        buf.append(s)
    flush_buf()
    return blocks


def clean_latex_inline(s):
    s = str(s or "")
    s = re.sub(r"\\textbf\{([^{}]*)\}", r"**\1**", s)
    s = re.sub(r"\\textit\{([^{}]*)\}", r"*\1*", s)
    s = re.sub(r"\\emph\{([^{}]*)\}", r"*\1*", s)
    s = re.sub(r"\\texttt\{([^{}]*)\}", r"`\1`", s)
    s = re.sub(r"\\cite[a-zA-Z]*\{([^}]+)\}", r"[\1]", s)
    s = re.sub(r"\\([%$&#_{}])", r"\1", s)
    s = re.sub(r"\\[a-zA-Z]+\*?(?:\[[^\]]*\])?", "", s)
    s = s.replace("{", "").replace("}", "")
    return re.sub(r"\s+", " ", s).strip()


def md_to_blocks(md):
    blocks = []
    lines = str(md or "").replace("\r\n", "\n").splitlines()
    buf = []
    i = 0

    def flush():
        nonlocal buf
        raw = " ".join(l.strip() for l in buf if l.strip()).strip()
        buf = []
        if raw:
            blocks.append({"type": "p", "text": raw})

    sep_re = re.compile(r"^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$")

    while i < len(lines):
        s = lines[i].strip()
        if not s:
            flush()
            i += 1
            continue
        if s.startswith("$$"):
            flush()
            rest = s[2:].strip()
            if "$$" in rest:
                blocks.append({"type": "math", "text": rest.split("$$", 1)[0].strip()})
                i += 1
                continue
            math_lines = [rest] if rest else []
            i += 1
            while i < len(lines) and "$$" not in lines[i]:
                math_lines.append(lines[i].strip())
                i += 1
            if i < len(lines):
                end_part = lines[i].split("$$", 1)[0].strip()
                if end_part:
                    math_lines.append(end_part)
                i += 1
            blocks.append({"type": "math", "text": " ".join(math_lines).strip()})
            continue
        if "|" in s and i + 1 < len(lines) and sep_re.match(lines[i + 1]):
            flush()
            def split_row(r):
                t = r.strip().strip("|")
                return [c.strip() for c in t.split("|")]
            rows = [split_row(s)]
            i += 2
            while i < len(lines) and lines[i].strip() and "|" in lines[i]:
                rows.append(split_row(lines[i]))
                i += 1
            blocks.append({"type": "table", "rows": rows, "text": ""})
            continue
        hm = re.match(r"^(#{1,3})\s+(.+)$", s)
        if hm:
            flush()
            lvl = len(hm.group(1))
            blocks.append({"type": f"h{lvl}", "text": hm.group(2).strip()})
            i += 1
            continue
        lm = re.match(r"^[-*+]\s+(.+)$", s)
        if lm:
            flush()
            blocks.append({"type": "li", "text": lm.group(1).strip()})
            i += 1
            continue
        om = re.match(r"^\d+[.)]\s+(.+)$", s)
        if om:
            flush()
            blocks.append({"type": "li", "text": om.group(1).strip()})
            i += 1
            continue
        if s.startswith(">"):
            flush()
            blocks.append({"type": "quote", "text": s.lstrip("> ").strip()})
            i += 1
            continue
        buf.append(s)
        i += 1
    flush()
    return blocks


def html_to_blocks(raw_html):
    blocks = []
    cleaned = re.sub(r"<(script|style)[\s\S]*?</\1>", "", str(raw_html or ""), flags=re.I)
    for m in re.finditer(r"<(h1|h2|h3|p|li|blockquote)[^>]*>([\s\S]*?)</\1>", cleaned, flags=re.I):
        tag = m.group(1).lower()
        txt = strip_tags(m.group(2))
        if not txt:
            continue
        btype = "quote" if tag == "blockquote" else tag
        blocks.append({"type": btype, "text": txt})
    if not blocks:
        plain = strip_tags(cleaned)
        if plain:
            for p in re.split(r"\n\s*\n", plain):
                if p.strip():
                    blocks.append({"type": "p", "text": p.strip()})
    return blocks


def blocks_to_md(blocks):
    out = []
    for b in blocks:
        t = b["type"]
        txt = b.get("text", "")
        if t == "table":
            rows = b.get("rows", [])
            if rows:
                out.append("| " + " | ".join(rows[0]) + " |")
                out.append("| " + " | ".join("---" for _ in rows[0]) + " |")
                for r in rows[1:]:
                    out.append("| " + " | ".join(r) + " |")
                out.append("")
        elif t == "math":
            out.append(f"$$\n{txt}\n$$\n")
        elif t == "h1":
            out.append(f"# {txt}\n")
        elif t == "h2":
            out.append(f"## {txt}\n")
        elif t == "h3":
            out.append(f"### {txt}\n")
        elif t == "li":
            out.append(f"- {txt}")
        elif t == "quote":
            out.append(f"> {txt}\n")
        else:
            out.append(f"{txt}\n")
    return "\n".join(out).strip() + "\n"


def inline_md_to_html(s):
    s = html.escape(str(s or ""))
    s = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", s)
    s = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", s)
    s = re.sub(r"`([^`]+)`", r"<code>\1</code>", s)
    return s


def blocks_to_body_html(blocks):
    body_parts = []
    in_ul = False
    for b in blocks:
        t = b["type"]
        if t == "table":
            if in_ul:
                body_parts.append("</ul>")
                in_ul = False
            rows = b.get("rows", [])
            if rows:
                thead = "<thead><tr>" + "".join(f"<th>{inline_md_to_html(c)}</th>" for c in rows[0]) + "</tr></thead>"
                tbody = "<tbody>" + "".join(
                    "<tr>" + "".join(f"<td>{inline_md_to_html(c)}</td>" for c in r) + "</tr>" for r in rows[1:]
                ) + "</tbody>"
                body_parts.append(f'<div class="overflow-x-auto"><table class="booktabs">{thead}{tbody}</table></div>')
            continue
        if t == "math":
            if in_ul:
                body_parts.append("</ul>")
                in_ul = False
            body_parts.append(f'<div class="math-block">{html.escape(b["text"])}</div>')
            continue
        txt = inline_md_to_html(b["text"])
        if t == "li":
            if not in_ul:
                body_parts.append("<ul>")
                in_ul = True
            body_parts.append(f"<li>{txt}</li>")
            continue
        if in_ul:
            body_parts.append("</ul>")
            in_ul = False
        if t == "h1":
            body_parts.append(f"<h1>{txt}</h1>")
        elif t == "h2":
            body_parts.append(f"<h2>{txt}</h2>")
        elif t == "h3":
            body_parts.append(f"<h3>{txt}</h3>")
        elif t == "quote":
            body_parts.append(f"<blockquote>{txt}</blockquote>")
        else:
            body_parts.append(f"<p>{txt}</p>")
    if in_ul:
        body_parts.append("</ul>")
    return "".join(body_parts)


def blocks_to_html(blocks, title="", template="single"):
    body_html = blocks_to_body_html(blocks)
    css = """
      body { font-family: serif; font-size: 10.5pt; line-height: 1.55; color: #111827; }
      h1 { font-size: 16pt; font-weight: bold; text-align: center; margin: 0 0 14pt 0; }
      h2 { font-size: 12.5pt; font-weight: bold; margin: 14pt 0 6pt 0; border-bottom: 0.5pt solid #cbd5e1; padding-bottom: 2pt; }
      h3 { font-size: 11pt; font-weight: bold; margin: 10pt 0 4pt 0; }
      p { margin: 0 0 7pt 0; text-align: justify; }
      ul { margin: 0 0 8pt 16pt; padding: 0; }
      li { margin-bottom: 3pt; }
      blockquote { margin: 6pt 0 8pt 12pt; padding-left: 8pt; border-left: 2pt solid #2563eb; color: #334155; }
      .math-block { font-family: serif; text-align: center; margin: 8pt 0; padding: 6pt; background: #f8fafc; border: 0.5pt solid #cbd5e1; }
      table { width: 100%; border-collapse: collapse; margin: 8pt 0; font-size: 9pt; }
      th, td { border-bottom: 0.5pt solid #cbd5e1; padding: 4pt 6pt; text-align: left; }
      th { border-top: 1pt solid #111827; border-bottom: 1pt solid #111827; font-weight: bold; }
      code { font-family: monospace; font-size: 9pt; background: #f1f5f9; padding: 1pt 3pt; }
    """
    return f"<!DOCTYPE html><html><head><meta charset='utf-8'><style>{css}</style></head><body>{body_html}</body></html>"


def build_docx(blocks, out_path):
    """Build a standards-compliant OOXML .docx using Python stdlib only."""
    W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"

    def make_runs(text):
        # Parse **bold** and *italic* inline spans
        tokens = re.split(r"(\*\*[^*]+\*\*|\*[^*]+\*)", str(text or ""))
        runs_xml = []
        for tok in tokens:
            if not tok:
                continue
            rpr = ""
            val = tok
            if tok.startswith("**") and tok.endswith("**") and len(tok) > 4:
                rpr = "<w:rPr><w:b/></w:rPr>"
                val = tok[2:-2]
            elif tok.startswith("*") and tok.endswith("*") and len(tok) > 2:
                rpr = "<w:rPr><w:i/></w:rPr>"
                val = tok[1:-1]
            runs_xml.append(f'<w:r>{rpr}<w:t xml:space="preserve">{xml_esc(val)}</w:t></w:r>')
        return "".join(runs_xml) or '<w:r><w:t></w:t></w:r>'

    paras = []
    for b in blocks:
        t = b["type"]
        txt = b.get("text", "")
        if t == "table":
            rows = b.get("rows", [])
            if rows:
                tr_xml = []
                for r_idx, r in enumerate(rows):
                    cells = []
                    for c in r:
                        bold = "<w:rPr><w:b/></w:rPr>" if r_idx == 0 else ""
                        cells.append(f"<w:tc><w:p><w:r>{bold}<w:t xml:space=\"preserve\">{xml_esc(c)}</w:t></w:r></w:p></w:tc>")
                    tr_xml.append(f"<w:tr>{''.join(cells)}</w:tr>")
                paras.append(f"<w:tbl><w:tblPr><w:tblW w:w=\"0\" w:type=\"auto\"/></w:tblPr>{''.join(tr_xml)}</w:tbl>")
            continue
        if t == "math":
            paras.append(f'<w:p><w:pPr><w:jc w:val="center"/></w:pPr>{make_runs(txt)}</w:p>')
            continue
        if t == "h1":
            paras.append(
                f'<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:jc w:val="center"/></w:pPr>{make_runs(txt)}</w:p>'
            )
        elif t == "h2":
            paras.append(f'<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>{make_runs(txt)}</w:p>')
        elif t == "h3":
            paras.append(f'<w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr>{make_runs(txt)}</w:p>')
        elif t == "li":
            paras.append(
                f'<w:p><w:pPr><w:ind w:left="420"/></w:pPr><w:r><w:t xml:space="preserve">- </w:t></w:r>{make_runs(txt)}</w:p>'
            )
        elif t == "quote":
            paras.append(
                f'<w:p><w:pPr><w:ind w:left="480"/></w:pPr>{make_runs(txt)}</w:p>'
            )
        else:
            paras.append(f"<w:p>{make_runs(txt)}</w:p>")

    document_xml = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="{W}">
  <w:body>
    {"".join(paras)}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>'''

    styles_xml = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="{W}">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr><w:spacing w:after="140" w:line="320" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="Songti SC"/><w:sz w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="240" w:after="180"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="220" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="26"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="160" w:after="80"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="23"/></w:rPr>
  </w:style>
</w:styles>'''

    content_types = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>'''

    root_rels = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>'''

    doc_rels = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>'''

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("word/_rels/document.xml.rels", doc_rels)
        zf.writestr("word/styles.xml", styles_xml)
        zf.writestr("word/document.xml", document_xml)


def parse_docx_file(docx_path):
    """Extract clean HTML & Markdown from an uploaded .docx file."""
    blocks = []
    with zipfile.ZipFile(docx_path, "r") as zf:
        xml_bytes = zf.read("word/document.xml")
    root = ET.fromstring(xml_bytes)
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    for p in root.findall(".//w:body/w:p", ns):
        style_el = p.find("./w:pPr/w:pStyle", ns)
        style_val = style_el.attrib.get(f"{{{ns['w']}}}val", "") if style_el is not None else ""
        texts = [t.text for t in p.findall(".//w:t", ns) if t.text]
        line = "".join(texts).strip()
        if not line:
            continue
        if "Heading1" in style_val or style_val == "Title":
            blocks.append({"type": "h1", "text": line})
        elif "Heading2" in style_val:
            blocks.append({"type": "h2", "text": line})
        elif "Heading3" in style_val:
            blocks.append({"type": "h3", "text": line})
        else:
            blocks.append({"type": "p", "text": line})
    return {
        "markdown": blocks_to_md(blocks),
        "html": blocks_to_body_html(blocks),
        "blockCount": len(blocks),
    }


def render_pdf_via_fitz(html_str, out_path, two_col=False):
    import fitz

    story = fitz.Story(html=html_str)
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    writer = fitz.DocumentWriter(out_path)
    mediabox = fitz.paper_rect("a4")
    margin = 54
    gutter = 18

    if two_col:
        col_w = (mediabox.width - 2 * margin - gutter) / 2
        rects = [
            fitz.Rect(margin, margin, margin + col_w, mediabox.height - margin),
            fitz.Rect(margin + col_w + gutter, margin, mediabox.width - margin, mediabox.height - margin),
        ]
    else:
        rects = [fitz.Rect(margin, margin, mediabox.width - margin, mediabox.height - margin)]

    more = True
    pages = 0
    while more and pages < 80:
        pages += 1
        dev = writer.begin_page(mediabox)
        for rect in rects:
            more, _ = story.place(rect)
            story.draw(dev)
            if not more:
                break
        writer.end_page()
    writer.close()
    return pages


def try_compile_latex_pdf(tex_source, out_path, bib_path=""):
    engine = shutil.which("xelatex") or shutil.which("pdflatex")
    if not engine:
        for cand in ["/Library/TeX/texbin/xelatex", "/Library/TeX/texbin/pdflatex"]:
            if os.path.exists(cand):
                engine = cand
                break
    if not engine:
        return False, "No xelatex/pdflatex binary found"

    with tempfile.TemporaryDirectory(prefix="pluto_tex_") as tmpdir:
        tex_file = os.path.join(tmpdir, "main.tex")
        with open(tex_file, "w", encoding="utf-8") as f:
            f.write(tex_source)
        if bib_path and os.path.exists(bib_path):
            shutil.copy2(bib_path, os.path.join(tmpdir, "references.bib"))

        cmd = [engine, "-interaction=nonstopmode", "-halt-on-error", "main.tex"]
        proc = subprocess.run(cmd, cwd=tmpdir, capture_output=True, text=True, timeout=35)
        bibtex_bin = shutil.which("bibtex") or ("/Library/TeX/texbin/bibtex" if os.path.exists("/Library/TeX/texbin/bibtex") else None)
        if bibtex_bin and os.path.exists(os.path.join(tmpdir, "references.bib")) and "\\cite" in tex_source:
            subprocess.run([bibtex_bin, "main"], cwd=tmpdir, capture_output=True, text=True, timeout=20)
            subprocess.run(cmd, cwd=tmpdir, capture_output=True, text=True, timeout=35)
            proc = subprocess.run(cmd, cwd=tmpdir, capture_output=True, text=True, timeout=35)
        pdf_file = os.path.join(tmpdir, "main.pdf")
        log_tail = (proc.stdout + "\n" + proc.stderr)[-1800:].strip()
        if os.path.exists(pdf_file) and os.path.getsize(pdf_file) > 100:
            os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
            shutil.copy2(pdf_file, out_path)
            return True, f"Compiled with {os.path.basename(engine)}\n{log_tail[-500:]}"
        return False, log_tail


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Missing mode argument"}))
        sys.exit(1)

    mode = sys.argv[1]
    if mode == "parse-docx":
        res = parse_docx_file(sys.argv[2])
        print(json.dumps(res, ensure_ascii=False))
        return

    if mode == "compile":
        req_file = sys.argv[2]
        with open(req_file, "r", encoding="utf-8") as f:
            payload = json.load(f)

        source_lang = payload.get("sourceLang", "md")
        target = payload.get("target", "pdf")
        source = payload.get("source", "")
        template = payload.get("template", "single")
        out_path = payload.get("outPath", "")
        bib_path = payload.get("bibPath", "")

        if source_lang == "latex":
            blocks = latex_to_blocks(source)
        elif source_lang in ("word", "html"):
            blocks = html_to_blocks(source) if "<" in source and ">" in source else md_to_blocks(source)
        else:
            blocks = md_to_blocks(source)

        if target == "md":
            md_out = source if source_lang == "md" else blocks_to_md(blocks)
            os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
            with open(out_path, "w", encoding="utf-8") as f:
                f.write(md_out)
            print(json.dumps({"ok": True, "target": "md", "engine": "pluto-md", "previewText": md_out, "log": "Generated Markdown"}))
            return

        if target == "docx":
            build_docx(blocks, out_path)
            print(json.dumps({"ok": True, "target": "docx", "engine": "pluto-ooxml", "blockCount": len(blocks), "log": f"Generated DOCX ({len(blocks)} blocks)"}))
            return

        if target == "pdf":
            log = ""
            if source_lang == "latex":
                ok, tex_log = try_compile_latex_pdf(source, out_path, bib_path)
                if ok:
                    print(json.dumps({"ok": True, "target": "pdf", "engine": "latex", "log": tex_log}))
                    return
                log = f"LaTeX engine fallback to PyMuPDF Story:\n{tex_log[:400]}\n"

            if source_lang == "html" and "<html" in source.lower():
                html_doc = source
            else:
                html_doc = blocks_to_html(blocks, template=template)
            pages = render_pdf_via_fitz(html_doc, out_path, two_col=(template in ("two-col", "two-page")))
            print(json.dumps({"ok": True, "target": "pdf", "engine": "fitz-story", "pages": pages, "log": f"{log}Rendered {pages} page(s) via PyMuPDF Story".strip()}))
            return

    print(json.dumps({"error": f"Unknown mode: {mode}"}))
    sys.exit(1)


if __name__ == "__main__":
    main()
