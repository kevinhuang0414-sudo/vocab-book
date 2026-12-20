#!/usr/bin/env python3
"""把 data/words.csv 导出成 Anki 卡片包（.apkg），可直接导入手机/电脑 Anki。

用法：
    python3 make_anki.py            # 生成 单词本.apkg
    python3 make_anki.py out.apkg
依赖 genanki，已随项目放在 vendor/ 内，无需额外安装。
"""
import csv
import hashlib
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ROOT, "vendor"))
import genanki  # noqa: E402

WORDS_CSV = os.path.join(ROOT, "data", "words.csv")
DEFAULT_OUT = os.path.join(ROOT, "单词本.apkg")

MODEL_ID = int(hashlib.sha256(b"vocab-book-model-v2").hexdigest()[:12], 16)
DECK_ID = int(hashlib.sha256(b"vocab-book-deck-v1").hexdigest()[:12], 16)

CSS = """
.card {
  font-family: -apple-system, "PingFang SC", "Helvetica Neue", sans-serif;
  font-size: 19px;
  line-height: 1.65;
  text-align: center;
  color: #221f1b;
  background: #faf7f2;
  padding: 18px;
}
.word { font-family: Georgia, serif; font-size: 38px; font-weight: 600; margin: 0 0 4px; }
.phonetic { color: #7a736a; font-size: 15px; margin: 0 0 6px; }
.kind { color: #a49c90; font-size: 12px; border: 1px solid #e6dfd3; border-radius: 4px;
        padding: 1px 5px; margin-left: 6px; vertical-align: 3px; }
hr#answer { border: none; border-top: 1px dashed #e6dfd3; margin: 18px 0; }
.sect { margin: 10px 0; text-align: left; }
.label { color: #a49c90; font-size: 11px; letter-spacing: 0.12em; display: block; margin-bottom: 2px; }
.meaning { font-size: 19px; white-space: pre-line; }
.meaning-en { font-size: 15px; color: #5c564d; white-space: pre-line; }
.colloc { font-size: 14px; color: #4a453d; white-space: pre-line; }
.syn { color: #7a736a; font-size: 14px; }
"""

FRONT = """
<div class="word">{{Word}}{{Kind}}</div>
{{#Phonetic}}<div class="phonetic">{{Phonetic}}</div>{{/Phonetic}}
"""

BACK = """
{{FrontSide}}
<hr id="answer">
{{#Meaning}}<div class="sect"><span class="label">中文</span><div class="meaning">{{Meaning}}</div></div>{{/Meaning}}
{{#MeaningEn}}<div class="sect"><span class="label">英文</span><div class="meaning-en">{{MeaningEn}}</div></div>{{/MeaningEn}}
{{#Collocations}}<div class="sect"><span class="label">常用搭配</span><div class="colloc">{{Collocations}}</div></div>{{/Collocations}}
{{#Synonyms}}<div class="sect"><span class="label">近义词</span><div class="syn">{{Synonyms}}</div></div>{{/Synonyms}}
"""


def make_model():
    return genanki.Model(
        MODEL_ID,
        "单词本卡片",
        fields=[
            {"name": "Word"},
            {"name": "Kind"},
            {"name": "Phonetic"},
            {"name": "Meaning"},
            {"name": "MeaningEn"},
            {"name": "Collocations"},
            {"name": "Synonyms"},
        ],
        templates=[{"name": "单词 → 释义", "qfmt": FRONT, "afmt": BACK}],
        css=CSS,
    )


def read_rows():
    if not os.path.exists(WORDS_CSV):
        raise SystemExit(f"找不到 {WORDS_CSV}，请先运行 keep_to_csv.py")
    with open(WORDS_CSV, encoding="utf-8-sig", newline="") as f:
        return [r for r in csv.DictReader(f) if (r.get("word") or "").strip()]


def guid_for(word):
    return hashlib.sha1(word.strip().lower().encode("utf-8")).hexdigest()[:16]


def main():
    out = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_OUT
    rows = read_rows()
    deck = genanki.Deck(DECK_ID, "单词本")
    model = make_model()

    for row in rows:
        word = row["word"].strip()
        kind = row.get("kind") or ""
        note = genanki.Note(
            model=model,
            fields=[
                word,
                f'<span class="kind">{kind}</span>' if kind and kind != "单词" else "",
                (row.get("phonetic") or "").strip(),
                (row.get("meaning") or "").strip(),
                (row.get("meaning_en") or "").strip(),
                (row.get("collocations") or "").strip(),
                (row.get("synonyms") or "").strip(),
            ],
            tags=[],
            guid=guid_for(word),
        )
        deck.add_note(note)

    genanki.Package(deck).write_to_file(out)
    print(f"已生成 {out}，共 {len(rows)} 张卡片。导入 Anki：文件 → 导入 → 选择该 .apkg")


if __name__ == "__main__":
    main()
