#!/usr/bin/env python3
"""生成可独立托管的静态版单词本：dist/index.html（单文件）。

词表来自 data/words.csv，样式与脚本内联，因此不需要电脑或服务器，
放到任意静态托管（GitHub Pages / Cloudflare Pages / Netlify）即可手机访问。

用法：
    python3 build_static.py
"""
import csv
import json
import os

ROOT = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(ROOT, "static")
DATA = os.path.join(ROOT, "data")
DIST = os.path.join(ROOT, "dist")
WORDS_CSV = os.path.join(DATA, "words.csv")
MOBILE_JSON = os.path.join(DATA, "mobile.json")
PROGRESS_JSON = os.path.join(DATA, "progress.json")

FIELDS = ("word", "kind", "phonetic", "pos", "meaning", "meaning_en",
          "collocations", "synonyms", "antonyms", "note")


def normalize(obj):
    word = (obj.get("word") or "").strip()
    if not word:
        return None
    tags = obj.get("tags") or []
    if isinstance(tags, str):
        tags = tags.replace("，", ",").split(",")
    return {
        "word": word,
        "kind": (obj.get("kind") or "单词").strip(),
        "phonetic": (obj.get("phonetic") or "").strip(),
        "pos": (obj.get("pos") or "").strip(),
        "meaning": (obj.get("meaning") or "").strip(),
        "meaning_en": (obj.get("meaning_en") or "").strip(),
        "collocations": (obj.get("collocations") or "").strip(),
        "synonyms": (obj.get("synonyms") or "").strip(),
        "antonyms": (obj.get("antonyms") or "").strip(),
        "tags": [str(t).strip() for t in tags if str(t).strip()],
        "added": (obj.get("added") or "").strip(),
        "note": (obj.get("note") or "").strip(),
    }


def read_words():
    if not os.path.exists(WORDS_CSV):
        raise SystemExit("找不到 data/words.csv")
    with open(WORDS_CSV, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    words = []
    for row in rows:
        item = normalize(row)
        if item:
            words.append(item)
    return words


def read_mobile():
    """手机端同步写入的 data/mobile.json。"""
    if not os.path.exists(MOBILE_JSON):
        return []
    try:
        with open(MOBILE_JSON, encoding="utf-8") as f:
            doc = json.load(f)
    except (OSError, ValueError):
        return []
    return [normalize(w) for w in doc.get("words", []) if isinstance(w, dict)]


def merge_mobile(base, extra):
    """以 words.csv 为准；手机新增的词追加，缺失字段补齐。"""
    index = {w["word"].strip().lower(): w for w in base}
    added = 0
    for item in extra:
        if not item:
            continue
        key = item["word"].strip().lower()
        cur = index.get(key)
        if cur is None:
            base.append(item)
            index[key] = item
            added += 1
            continue
        for f in ("phonetic", "pos", "meaning", "meaning_en", "collocations",
                  "synonyms", "antonyms", "note"):
            if not cur.get(f) and item.get(f):
                cur[f] = item[f]
    return added


def read_progress():
    if not os.path.exists(PROGRESS_JSON):
        return {}
    try:
        with open(PROGRESS_JSON, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def main():
    words = read_words()
    mobile_added = merge_mobile(words, read_mobile())
    progress = read_progress()
    with open(os.path.join(STATIC, "index.html"), encoding="utf-8") as f:
        html = f.read()
    with open(os.path.join(STATIC, "style.css"), encoding="utf-8") as f:
        css = f.read()
    with open(os.path.join(STATIC, "app.js"), encoding="utf-8") as f:
        js = f.read()

    payload = json.dumps(
        {"offline": True, "words": words, "progress": progress},
        ensure_ascii=False,
        separators=(",", ":"),
    )
    index = html.replace(
        '<link rel="stylesheet" href="style.css">',
        "<style>\n" + css + "\n</style>",
    ).replace(
        '<script src="app.js"></script>',
        "<script>window.__VOCAB__=" + payload + ";</script>\n<script>\n" + js + "\n</script>",
    )
    if "window.__VOCAB__" not in index:
        raise SystemExit("注入失败：请检查 static/index.html 的 script 标签")

    os.makedirs(DIST, exist_ok=True)
    out = os.path.join(DIST, "index.html")
    with open(out, "w", encoding="utf-8") as f:
        f.write(index)

    size_kb = os.path.getsize(out) / 1024
    print("已生成 %s" % out)
    print("词条 %d 条（其中手机同步 %d 条）· 单文件 %.1f KB" % (len(words), mobile_added, size_kb))
    print("本地预览：cd dist && python3 -m http.server 8100")
    print("托管：把 dist 目录上传到 GitHub Pages / Cloudflare Pages / Netlify")


if __name__ == "__main__":
    main()
