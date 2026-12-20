#!/usr/bin/env python3
"""单词本本地服务：零依赖，只用标准库。

API：
    GET  /api/words            读取全部词条与掌握度
    GET  /api/lookup?word=xxx  查询音标/中文/英文/搭配/近义词
    POST /api/words            新增或更新一个词条
    POST /api/progress         保存掌握度
"""
import csv
import datetime
import json
import os
import re
import socket
import sys
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, quote

ROOT = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(ROOT, "static")
DATA = os.path.join(ROOT, "data")
WORDS_CSV = os.path.join(DATA, "words.csv")
PROGRESS_JSON = os.path.join(DATA, "progress.json")
PORT = int(os.environ.get("PORT", "8099"))
# 默认监听所有网卡，手机连同一个 Wi-Fi 即可访问
HOST = os.environ.get("HOST", "0.0.0.0")

FIELDS = ["word", "kind", "phonetic", "pos", "meaning", "meaning_en",
          "collocations", "synonyms", "antonyms", "tags", "added", "note"]

UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"


def read_words():
    if not os.path.exists(WORDS_CSV):
        return []
    with open(WORDS_CSV, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    words = []
    for i, row in enumerate(rows):
        word = (row.get("word") or "").strip()
        if not word:
            continue
        words.append({
            "id": i,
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
    return merge_mobile(words)


def read_mobile():
    """手机端通过 GitHub 写入的 data/mobile.json（本地存在时一并展示）。"""
    path = os.path.join(DATA, "mobile.json")
    if not os.path.exists(path):
        return []
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
    except (OSError, ValueError):
        return []
    return [w for w in doc.get("words", []) if isinstance(w, dict) and (w.get("word") or "").strip()]


def merge_mobile(words):
    index = {w["word"].strip().lower(): w for w in words}
    for item in read_mobile():
        key = item["word"].strip().lower()
        cur = index.get(key)
        if cur is None:
            entry = {f: item.get(f, "") for f in FIELDS}
            entry["tags"] = item.get("tags") or []
            entry["id"] = len(words)
            entry["_local"] = True
            words.append(entry)
            index[key] = entry
            continue
        for f in ("phonetic", "pos", "meaning", "meaning_en", "collocations", "synonyms", "antonyms", "note"):
            if not cur.get(f) and item.get(f):
                cur[f] = item[f]
    return words


def read_raw_rows():
    if not os.path.exists(WORDS_CSV):
        return []
    with open(WORDS_CSV, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def write_rows(rows):
    os.makedirs(DATA, exist_ok=True)
    tmp = WORDS_CSV + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=FIELDS, quoting=csv.QUOTE_MINIMAL, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    os.replace(tmp, WORDS_CSV)


def read_progress():
    if not os.path.exists(PROGRESS_JSON):
        return {}
    try:
        with open(PROGRESS_JSON, encoding="utf-8") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError):
        return {}


def write_progress(progress):
    os.makedirs(DATA, exist_ok=True)
    tmp = PROGRESS_JSON + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(progress, f, ensure_ascii=False, indent=2, sort_keys=True)
    os.replace(tmp, PROGRESS_JSON)


# ---------------- 查词 ----------------
def fetch_json(url, timeout=6):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "ignore"))


def _tr_text(trs):
    """有道 trs 结构 → 字符串列表（tr 既可能是对象也可能是数组）。"""
    out = []
    for item in trs or []:
        if not isinstance(item, dict):
            continue
        tr = item.get("tr")
        entries = tr if isinstance(tr, list) else [tr]
        for entry in entries:
            if isinstance(entry, str):
                out.append(entry.strip())
                continue
            if not isinstance(entry, dict):
                continue
            value = entry.get("l")
            if isinstance(value, str):
                out.append(value.strip())
            elif isinstance(value, dict):
                inner = value.get("i")
                if isinstance(inner, list):
                    out.extend(s.strip() for s in inner if isinstance(s, str))
                elif isinstance(inner, str):
                    out.append(inner.strip())
    return [s for s in out if s]


def lookup_youdao(word):
    data = fetch_json("https://dict.youdao.com/jsonapi?q=" + quote(word))
    simple = (data.get("simple") or {}).get("word") or []
    if isinstance(simple, dict):
        simple = [simple]
    usphone = ukphone = ""
    if simple:
        usphone = (simple[0].get("usphone") or "").strip()
        ukphone = (simple[0].get("ukphone") or "").strip()

    ec_word = ((data.get("ec") or {}).get("word") or [{}])[0]
    if not isinstance(ec_word, dict):
        ec_word = {}
    cn_items = _tr_text(ec_word.get("trs"))
    if not cn_items:
        cn_items = _tr_text(((data.get("fanyi") or {}).get("trs")))

    ee_word = (data.get("ee") or {}).get("word") or {}
    if not isinstance(ee_word, dict):
        ee_word = {}
    en_items, similar = [], []
    for item in ee_word.get("trs", []) or []:
        pos = (item.get("pos") or "").strip()
        for tr in item.get("tr", []) or []:
            value = (tr.get("l") or {}).get("i")
            if not isinstance(value, str):
                continue
            if len(value) > 200 or value.lower().startswith("abstract"):
                continue  # 过滤百科长段落，只保留词典式短释义
            en_items.append(f"{pos} {value}".strip())
            for s in tr.get("similar-words", []) or []:
                if isinstance(s.get("similar"), str):
                    similar.append(s["similar"])
    en_items = en_items[:8]
    kind = "短语" if " " in word.strip() else "单词"
    if kind == "短语":
        # 短语的「英文释义」常来自百科摘要，只保留词典式（带词性）的短释义
        en_items = [x for x in en_items if re.match(r"^[a-zA-Z]{1,6}\.\s", x)]

    collocations = []
    for p in (data.get("phrs") or {}).get("phrs", []) or []:
        if not isinstance(p, dict):
            continue
        phr = p.get("phr") or {}
        if not isinstance(phr, dict):
            continue
        head = ((phr.get("headword") or {}).get("l") or {}).get("i") or ""
        trans = _tr_text(phr.get("trs"))
        if head:
            collocations.append(f"{head} ({trans[0]})" if trans else head)

    synonyms = []
    for s in (data.get("syno") or {}).get("synos", []) or []:
        for w in (s.get("syno") or {}).get("ws", []) or []:
            if isinstance(w.get("w"), str):
                synonyms.append(w["w"])
    synonyms = list(dict.fromkeys(synonyms + similar))

    note = []
    for pair in (data.get("blng_sents_part") or {}).get("sentence-pair", [])[:2]:
        en, zh = pair.get("sentence"), pair.get("sentence-translation")
        if en:
            note.append(f"{en} {zh}".strip())

    pos = ""
    if cn_items:
        m = re.match(r"^([a-zA-Z]{1,5}\.)\s", cn_items[0])
        pos = m.group(1) if m else ""

    if not (cn_items or en_items):
        return None
    return {
        "word": word,
        "kind": kind,
        "phonetic": f"/{usphone or ukphone}/" if (usphone or ukphone) else "",
        "pos": pos,
        "meaning": "\n".join(cn_items),
        "meaning_en": "\n".join(en_items),
        "collocations": "\n".join(collocations),
        "synonyms": ", ".join(synonyms),
        "antonyms": "",
        "added": datetime.date.today().isoformat(),
        "note": "\n".join(note),
        "source": "有道词典" + (" / WordNet" if en_items else ""),
        "audio": "https://dict.youdao.com/dictvoice?audio=%s&type=2" % quote(word),
    }


def lookup_google(word):
    """Google 翻译兜底：仅中文与近义词，网络不可达时自动跳过。"""
    url = ("https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN"
           "&dt=t&dt=bd&q=" + quote(word))
    data = fetch_json(url, timeout=5)
    if not isinstance(data, list) or not data:
        return None
    zh = "".join(seg[0] for seg in data[0] if isinstance(seg, list) and seg and seg[0])
    if not zh:
        return None
    synonyms = []
    if len(data) > 1 and isinstance(data[1], list):
        for group in data[1]:
            if isinstance(group, dict):
                for t in group.get("terms", []) or []:
                    if isinstance(t, str):
                        synonyms.append(t)
    return {
        "word": word,
        "kind": "短语" if " " in word.strip() else "单词",
        "phonetic": "",
        "pos": "",
        "meaning": zh,
        "meaning_en": "",
        "collocations": "",
        "synonyms": ", ".join(dict.fromkeys(synonyms)),
        "antonyms": "",
        "added": datetime.date.today().isoformat(),
        "note": "",
        "source": "Google 翻译",
        "audio": "https://dict.youdao.com/dictvoice?audio=%s&type=2" % quote(word),
    }


def enrich_datamuse(word, result):
    """有道缺近义/反义时，用 Datamuse 补全。"""
    if " " in word.strip():
        return result

    def fetch(rel, limit=10, credit="Datamuse"):
        try:
            items = fetch_json(
                "https://api.datamuse.com/words?%s=%s&max=%d" % (rel, quote(word), limit),
                timeout=4,
            )
        except Exception:
            return []
        words = [i["word"] for i in items if isinstance(i, dict) and i.get("word")]
        if words and credit not in result.get("source", ""):
            result["source"] = result.get("source", "") + " / " + credit
        return words

    if not result.get("synonyms"):
        syn = fetch("rel_syn")
        if syn:
            result["synonyms"] = ", ".join(dict.fromkeys(syn))
    if not result.get("antonyms"):
        ant = fetch("rel_ant")
        if ant:
            result["antonyms"] = ", ".join(dict.fromkeys(ant))
    return result


def _is_known_word(word):
    """Google 兜底前用 Datamuse 校验是否真实存在的英文词，避免把乱码翻译成中文。"""
    if " " in word:
        return True
    try:
        items = fetch_json("https://api.datamuse.com/words?sp=%s&max=5" % quote(word), timeout=4)
        return any(str(i.get("word", "")).lower() == word.lower() for i in items if isinstance(i, dict))
    except Exception:
        return True  # 网络异常不阻断查询


def lookup_word(word):
    word = word.strip()
    result = None
    try:
        result = lookup_youdao(word)
    except Exception as exc:  # 网络失败则尝试 Google
        sys.stderr.write(f"[lookup] youdao failed: {exc}\n")
    if not result and _is_known_word(word):
        try:
            result = lookup_google(word)
        except Exception as exc:
            sys.stderr.write(f"[lookup] google failed: {exc}\n")
    links = {
        "google": "https://translate.google.com/?sl=en&tl=zh-CN&text=" + quote(word),
        "youdao": "https://www.youdao.com/result?word=%s&lang=en" % quote(word),
    }
    if not result:
        return {"found": False, "word": word, "links": links}
    result = enrich_datamuse(word, result)
    result["found"] = True
    result["links"] = links
    return result


# ---------------- HTTP ----------------
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC, **kwargs)

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

    def _send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"{}")

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/words":
            return self._send_json({"words": read_words(), "progress": read_progress()})
        if parsed.path == "/api/lookup":
            params = urllib.parse.parse_qs(parsed.query)
            word = (params.get("word") or [""])[0].strip()
            if not word:
                return self._send_json({"error": "word required"}, 400)
            return self._send_json(lookup_word(word))
        if parsed.path == "/":
            self.path = "/index.html"
        return super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            payload = self._read_body()
        except json.JSONDecodeError:
            return self._send_json({"error": "invalid json"}, 400)

        if path == "/api/progress":
            return self._handle_progress(payload)
        if path == "/api/words":
            return self._handle_add_word(payload)
        return self._send_json({"error": "not found"}, 404)

    def _handle_progress(self, payload):
        word = str(payload.get("word", "")).strip()
        if not word:
            return self._send_json({"error": "word required"}, 400)
        progress = read_progress()
        record = progress.get(word, {})
        if "level" in payload:
            record["level"] = max(0, min(2, int(payload["level"])))
        record["reviewed_at"] = payload.get("reviewed_at") or record.get("reviewed_at", "")
        record["reviews"] = int(record.get("reviews", 0)) + (1 if payload.get("count_review") else 0)
        progress[word] = record
        write_progress(progress)
        return self._send_json({"ok": True, "record": record})

    def _handle_add_word(self, payload):
        word = str(payload.get("word", "")).strip()
        if not word:
            return self._send_json({"error": "word required"}, 400)
        rows = read_raw_rows()
        index = {r["word"].strip().lower(): i for i, r in enumerate(rows) if r.get("word")}
        key = word.lower()
        fields = [f for f in FIELDS if f != "word"]
        if key in index:
            row = rows[index[key]]
            for f in fields:
                value = str(payload.get(f, "") or "").strip()
                if value:
                    row[f] = value
            updated = True
        else:
            row = {f: str(payload.get(f, "") or "").strip() for f in FIELDS}
            row["word"] = word
            row["added"] = row["added"] or datetime.date.today().isoformat()
            rows.append(row)
            updated = False
        write_rows(rows)
        return self._send_json({"ok": True, "updated": updated, "word": word})


def local_ip():
    """取本机在局域网中的 IP（用于手机访问提示）。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


if __name__ == "__main__":
    os.makedirs(DATA, exist_ok=True)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print("单词本已启动：")
    print("  本机   http://127.0.0.1:%d" % PORT)
    if HOST in ("0.0.0.0", ""):
        print("  手机   http://%s:%d   （手机与电脑需连同一个 Wi-Fi）" % (local_ip(), PORT))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")
