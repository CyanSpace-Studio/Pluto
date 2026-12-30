#!/usr/bin/env python3
"""
Rule-based PDF manuscript extractor using PyMuPDF (fitz).
Emits JSON: { title, sections: [{ heading, paragraphs: [str, ...] }] }
"""
import json
import re
import sys

try:
    import fitz
except ImportError:
    print(json.dumps({"error": "PyMuPDF (fitz) is not installed"}), file=sys.stdout)
    sys.exit(2)


HEADING_RE = re.compile(
    r"^(?:"
    r"abstract|introduction|related\s+work|background|preliminaries|"
    r"method(?:ology)?|approach|system\s+design|design|architecture|implementation|"
    r"evaluation|experiments?|empirical\s+study|results|ablation(?:\s+study)?|"
    r"discussion|limitations?|conclusion(?:s)?|acknowledgements?|references|"
    r"appendix(?:\s+[a-z0-9]+)?|impact\s+statement|ethics\s+statement|"
    r"摘要|引言|相关工作|背景|方法|系统设计|实验|评估|讨论|结论|致谢|参考文献|附录|"
    r"(?:\d+(?:\.\d+)*\.?\s+[A-Z\u4e00-\u9fff][^\n]{1,75})"
    r")$",
    re.IGNORECASE,
)


def clean_text(text: str) -> str:
    # Rejoin hyphenated line wraps like "multi-\nturn" -> "multiturn" or keep clean
    text = re.sub(r"([a-zA-Z])-\s*\n\s*([a-zA-Z])", r"\1\2", text)
    # Collapse internal newlines to spaces
    text = re.sub(r"\s*\n\s*", " ", text)
    # Normalize spaces
    text = re.sub(r"\s{2,}", " ", text).strip()
    return text


def extract_pdf(pdf_path: str):
    doc = fitz.open(pdf_path)
    all_blocks = []

    for page_idx, page in enumerate(doc):
        data = page.get_text("dict")
        for block in data.get("blocks", []):
            if block.get("type") != 0:
                continue
            lines_text = []
            max_size = 0.0
            is_bold = False
            size_weights = []
            for line in block.get("lines", []):
                line_buf = []
                for span in line.get("spans", []):
                    t = span.get("text", "")
                    if not t.strip():
                        line_buf.append(t)
                        continue
                    sz = float(span.get("size", 0.0))
                    fl = int(span.get("flags", 0))
                    if sz > max_size:
                        max_size = sz
                    if fl & 16 or "Bold" in str(span.get("font", "")):
                        is_bold = True
                    size_weights.append((sz, len(t.strip())))
                    line_buf.append(t)
                joined = "".join(line_buf).strip()
                if joined:
                    lines_text.append(joined)
            raw = "\n".join(lines_text).strip()
            if not raw:
                continue
            total_w = sum(w for _, w in size_weights) or 1
            avg_size = sum(s * w for s, w in size_weights) / total_w
            all_blocks.append({
                "page": page_idx,
                "raw": raw,
                "text": clean_text(raw),
                "avg_size": avg_size,
                "max_size": max_size,
                "is_bold": is_bold,
            })

    if not all_blocks:
        return {"title": "", "sections": []}

    # Estimate body font size using length-weighted mode
    size_hist = {}
    for b in all_blocks:
        key = round(b["avg_size"], 1)
        size_hist[key] = size_hist.get(key, 0) + len(b["text"])
    body_size = max(size_hist.items(), key=lambda kv: kv[1])[0]

    # Detect title as largest non-trivial block on page 0
    page0 = [b for b in all_blocks if b["page"] == 0 and len(b["text"]) >= 4 and len(b["text"]) <= 220]
    title_block = max(page0, key=lambda b: b["max_size"]) if page0 else None
    title = title_block["text"] if title_block and title_block["max_size"] > body_size + 1.5 else ""

    sections = []
    cur_sec = None

    def ensure_sec(heading: str):
        nonlocal cur_sec
        clean_h = heading.strip()[:80]
        if cur_sec is None or cur_sec["heading"].lower() != clean_h.lower():
            cur_sec = {"heading": clean_h, "paragraphs": []}
            sections.append(cur_sec)

    for b in all_blocks:
        txt = b["text"]
        if not txt:
            continue
        if title_block is b:
            continue
        # Skip tiny standalone page numbers
        if re.fullmatch(r"\d{1,3}", txt):
            continue

        is_short = len(txt) <= 82
        looks_like_heading = is_short and (
            (b["is_bold"] and b["avg_size"] >= body_size - 0.5)
            or b["avg_size"] >= body_size + 1.6
            or bool(HEADING_RE.match(txt))
        )

        # Avoid treating plain body sentences ending in period as headings
        if looks_like_heading and not txt.endswith("."):
            ensure_sec(txt)
            continue

        if cur_sec is None:
            ensure_sec("Abstract" if re.search(r"abstract", txt[:40], re.I) else "Body")
        cur_sec["paragraphs"].append(txt)

    # Drop completely empty sections
    sections = [s for s in sections if s["paragraphs"]]
    return {"title": title, "sections": sections}


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Missing PDF path"}))
        sys.exit(1)
    try:
        result = extract_pdf(sys.argv[1])
        print(json.dumps(result, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"error": str(exc)}))
        sys.exit(1)
