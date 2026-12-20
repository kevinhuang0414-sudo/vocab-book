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
PROGRESS_JSON = os.path.join(DATA, "progress.json")


def read_words():
    if not os.path.exists(WORDS_CSV):
        raise SystemExit("找不到 data/words.csv")
    with open(WORDS_CSV, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    words = []
    for row in rows:
        word = (row.get("word") or "").strip()
        if not word:
            continue
        words.append({
            "word": word,
            "kind": (row.get("kind") or "单词").strip(),
            "phonetic": (row.get("phonetic") or "").strip(),
            "pos": (row.get("pos") or "").strip(),
            "meaning": (row.get("meaning") or "").strip(),
            "meaning_en": (row.get("meaning_en") or "").strip(),
            "collocations": (row.get("collocations") or "").strip(),
            "synonyms": (row.get("synonyms") or "").strip(),
            "antonyms": (row.get("antonyms") or "").strip(),
            "tags": [t.strip() for t in (row.get("tags") or "").replace("，", ",").split(",") if t.strip()],
            "added": (row.get("added") or "").strip(),
            "note": (row.get("note") or "").strip(),
        })
    return words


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
    print("词条 %d 条 · 单文件 %.1f KB" % (len(words), size_kb))
    print("本地预览：cd dist && python3 -m http.server 8100")
    print("托管：把 dist 目录上传到 GitHub Pages / Cloudflare Pages / Netlify")


if __name__ == "__main__":
    main()
