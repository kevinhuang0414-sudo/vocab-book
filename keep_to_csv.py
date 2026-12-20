#!/usr/bin/env python3
"""把 Google Takeout 导出的 Keep 单词笔记解析成 data/words.csv。

笔记模板（Takeout 里真实结构）：
    单词/短语/习语: xxx      （可省略，此时用笔记标题）
    音标: /xxx/
    英文释义: ...
    中文解释: ...
    常用搭配: ...
    近义词: ...

用法：
    python3 keep_to_csv.py                 # 默认扫描 ./takeout
    python3 keep_to_csv.py --review        # 只解析、打印统计，不写文件
    python3 keep_to_csv.py --fresh         # 清空现有词表后写入（首次导入用）
"""
import csv
import datetime
import html
import json
import os
import re
import sys
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data")
WORDS_CSV = os.path.join(DATA, "words.csv")
UNPARSED = os.path.join(ROOT, "imports", "unparsed.txt")

FIELDS = ["word", "kind", "phonetic", "pos", "meaning", "meaning_en",
          "collocations", "synonyms", "antonyms", "tags", "added", "note"]

ARTIFACT_RE = re.compile(
    r"\[[^\]]*🔊[^\]]*\]\([^)]*\)|🔊\s*[（(][^)）]*[)）]|\[?🔊\]?|"
    r"[\[（(]?\s*(?:suspicious link removed|可疑链接已删除)\s*[\]）)]?"
)
SECTION_RE = re.compile(
    r"(?:[•·][ \t]*)?(单词|短语|习语|音标|英文释义|中文解释|释义|词性|常用搭配|近义词|反义词|例句)"
    r"(?:[ \t]*[/／][ \t]*(?:英文释义|音标|中文解释))?[ \t]*[:：][ \t]*"
)
PHON_SPLIT_RE = re.compile(r"^((?:/[^/\n]{1,80}/)|(?:\[[^\]\n]{1,80}\]))\s*[/／]\s*(.+)$", re.S)
SEQ_PREFIX_RE = re.compile(r"^\s*(?:[•·▪][\s]*|[-–—]\s+|\d+[\.\)、]\s*)")
POS_EN_RE = re.compile(r"^[（(]([^)）]{1,20})[)）]\s*")
POS_ABBR_RE = re.compile(r"^(n|v|vt|vi|adj|adv|prep|conj|pron|num|art|interj|phr)\.\s+", re.I)

KIND_DEFAULT = "单词"


class ContentParser(HTMLParser):
    """抽取 Keep HTML 导出里的正文（只取 div.content）。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.depth = 0
        self.in_content = False
        self.parts = []

    def handle_starttag(self, tag, attrs):
        cls = dict(attrs).get("class", "") or ""
        if tag == "div" and "content" in cls.split():
            self.in_content = True
            self.depth = 0
        elif self.in_content:
            self.depth += 1
            if tag == "br":
                self.parts.append("\n")

    def handle_startendtag(self, tag, attrs):
        if self.in_content and tag == "br":
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if self.in_content:
            if tag == "div" and self.depth == 0:
                self.in_content = False
            else:
                self.depth = max(0, self.depth - 1)
                if tag in ("p", "li"):
                    self.parts.append("\n")

    def handle_data(self, data):
        if self.in_content:
            self.parts.append(data)

    def text(self):
        return "".join(self.parts)


def read_html(path):
    with open(path, encoding="utf-8", errors="ignore") as f:
        raw = f.read()
    parser = ContentParser()
    parser.feed(raw)
    return html.unescape(parser.text())


def read_json(path):
    with open(path, encoding="utf-8", errors="ignore") as f:
        return json.load(f)


def split_sections(text):
    """按「字段名:」切段，返回 {字段名: 内容}。"""
    matches = list(SECTION_RE.finditer(text))
    sections = {}
    for i, m in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        name = m.group(1)
        body = text[m.end():end].strip()
        if name not in sections:
            sections[name] = body
        elif body:
            sections[name] = sections[name] + "\n" + body
    return sections


def clean_items(body, split_bullets=False):
    """把一段内容拆成条目：去掉项目符号、序号，保留每行一条。

    单行挤在一起的写法（如「• A • B」）在 split_bullets=True 时再按圆点拆开。
    """
    items = []
    for line in body.splitlines():
        line = line.strip()
        if not line:
            continue
        chunks = re.split(r"\s*[•·]\s+", line) if split_bullets else [line]
        for chunk in chunks:
            chunk = SEQ_PREFIX_RE.sub("", chunk).strip()
            if chunk:
                items.append(chunk)
    return items


def guess_pos(items):
    for item in items:
        m = POS_EN_RE.match(item) or POS_ABBR_RE.match(item)
        if m:
            return m.group(1) + ("." if POS_ABBR_RE.match(item) else "")
    return ""


def clean_note_text(text):
    """去掉 Gemini 导入时残留的朗读图标和链接清理标记。"""
    return ARTIFACT_RE.sub(" ", text)


def note_to_entry(sections, title, created_usec):
    word = ""
    kind = KIND_DEFAULT
    for key in ("单词", "短语", "习语"):
        if sections.get(key):
            word = sections[key].strip().splitlines()[0].strip()
            kind = key
            break
    if not word:
        word = (title or "").strip()
    if not word:
        return None

    phonetic = sections.get("音标", "").strip().splitlines()[0].strip() if sections.get("音标") else ""
    meaning_en_raw = sections.get("英文释义", "")
    phon_split = PHON_SPLIT_RE.match(phonetic) if phonetic else None
    if phon_split:
        phonetic = phon_split.group(1)
        if not meaning_en_raw:
            meaning_en_raw = phon_split.group(2)

    meaning_en_items = clean_items(meaning_en_raw, True)
    meaning_items = clean_items(sections.get("中文解释") or sections.get("释义", ""), True)
    collocations = clean_items(sections.get("常用搭配", ""), True)
    synonyms = clean_items(sections.get("近义词", ""), True)
    antonyms = clean_items(sections.get("反义词", ""), True)
    examples = clean_items(sections.get("例句", ""), True)
    pos = sections.get("词性", "").strip() or guess_pos(meaning_en_items)

    if not (meaning_items or meaning_en_items):
        return None

    entry = {f: "" for f in FIELDS}
    entry.update({
        "word": word,
        "kind": kind,
        "phonetic": phonetic,
        "pos": pos,
        "meaning": "\n".join(meaning_items),
        "meaning_en": "\n".join(meaning_en_items),
        "collocations": "\n".join(collocations),
        "synonyms": "\n".join(synonyms),
        "antonyms": "\n".join(antonyms),
        "note": "\n".join(examples),
        "added": datetime.date.fromtimestamp(created_usec / 1e6).isoformat() if created_usec else "",
    })
    return entry


def load_notes(root):
    """优先读 JSON（含时间戳）；整份导出没有 JSON 时才回退解析 HTML。"""
    json_entries, html_files = [], []
    json_count = 0
    for dirpath, _, filenames in os.walk(root):
        for name in filenames:
            path = os.path.join(dirpath, name)
            low = name.lower()
            if low.endswith(".json") and low not in ("metadata.json", ".ds_store"):
                json_count += 1
                try:
                    data = read_json(path)
                except (json.JSONDecodeError, OSError):
                    continue
                for item in (data if isinstance(data, list) else [data]):
                    if not isinstance(item, dict) or item.get("isTrashed"):
                        continue
                    sections = split_sections(clean_note_text(str(item.get("textContent") or "")))
                    title = clean_note_text(str(item.get("title") or os.path.splitext(name)[0])).strip()
                    entry = note_to_entry(sections, title, item.get("createdTimestampUsec") or 0)
                    if entry:
                        json_entries.append(entry)
                    else:
                        json_entries.append({"__unparsed__": title})
            elif low.endswith(".html"):
                html_files.append((path, os.path.splitext(name)[0]))

    if json_count:
        return json_entries, []

    extra = []
    for path, stem in html_files:
        entry = note_to_entry(split_sections(clean_note_text(read_html(path))), stem, 0)
        if entry:
            extra.append(entry)
    return [], extra


def load_existing():
    if not os.path.exists(WORDS_CSV):
        return [], {}
    with open(WORDS_CSV, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    index = {r["word"].strip().lower(): i for i, r in enumerate(rows) if r.get("word")}
    return rows, index


def merge(rows, index, entries):
    added = 0
    for e in entries:
        key = e["word"].strip().lower()
        if key in index:
            row = rows[index[key]]
            for field in FIELDS:
                if field != "word" and e.get(field) and not row.get(field):
                    row[field] = e[field]
            continue
        row = {f: e.get(f, "") for f in FIELDS}
        rows.append(row)
        index[key] = len(rows) - 1
        added += 1
    return added


def write_csv(rows):
    os.makedirs(DATA, exist_ok=True)
    if os.path.exists(WORDS_CSV):
        backup = WORDS_CSV.replace(".csv", ".backup.csv")
        with open(WORDS_CSV, encoding="utf-8") as src, open(backup, "w", encoding="utf-8") as dst:
            dst.write(src.read())
    with open(WORDS_CSV, "w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=FIELDS, quoting=csv.QUOTE_MINIMAL)
        writer.writeheader()
        writer.writerows(rows)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    review_only = "--review" in sys.argv
    fresh = "--fresh" in sys.argv
    root = os.path.abspath(args[0]) if args else os.path.join(ROOT, "takeout")

    if not os.path.isdir(root):
        print(f"找不到目录：{root}\n请把 Takeout 解压到 takeout/ 下，或传入路径。")
        return 1

    entries, extra = load_notes(root)
    unparsed = [e["__unparsed__"] for e in entries if "__unparsed__" in e]
    entries = [e for e in entries if "word" in e] + extra
    entries.sort(key=lambda e: (e.get("added") or "", e["word"].lower()))

    print(f"解析词条 {len(entries)} 个（补充 HTML {len(extra)} 条），未识别 {len(unparsed)} 条")
    for e in entries[:8]:
        print(f"  {e['word']:<22} {e['phonetic']:<22} {e['meaning'].splitlines()[0][:30]}")
    if len(entries) > 8:
        print(f"  … 其余 {len(entries) - 8} 个")

    if unparsed:
        os.makedirs(os.path.dirname(UNPARSED), exist_ok=True)
        with open(UNPARSED, "w", encoding="utf-8") as f:
            f.write("# 以下笔记未能按模板解析，请检查\n")
            f.write("\n".join(unparsed))
        print(f"未识别笔记已写入 {UNPARSED}")

    if review_only:
        return 0

    rows, index = load_existing()
    if fresh:
        rows, index = [], {}
    added = merge(rows, index, entries)
    write_csv(rows)
    print(f"已写入 {WORDS_CSV}：新增 {added} 个，总计 {len(rows)} 个（旧文件备份为 words.backup.csv）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
