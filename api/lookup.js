/**
 * 查词代理（Vercel Serverless Function）
 *
 * 用途：浏览器受跨域限制无法直接请求有道词典，本接口代为请求并整理好字段。
 * 部署：vercel.com 用 GitHub 账号登录 → Add New Project → 选择 vocab-book → Deploy
 * 访问：https://<项目名>.vercel.app/api/lookup?word=mull
 * 填到单词本页脚「GitHub 同步 → 查词代理」即可。
 */

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

const POS_RE = /^(n|v|vt|vi|adj|adv|prep|conj|pron|num|art|int|aux|abbr|phr)\./i;

function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

function trText(trs) {
  const out = [];
  const list = Array.isArray(trs) ? trs : trs ? [trs] : [];
  list.forEach((item) => {
    const tr = item && item.tr;
    const rows = Array.isArray(tr) ? tr : tr ? [tr] : [];
    rows.forEach((row) => {
      const i = row && row.l && row.l.i;
      if (Array.isArray(i)) {
        const text = i.filter((x) => typeof x === "string").join("；");
        if (text.trim()) out.push(text.trim());
      } else if (typeof i === "string" && i.trim()) {
        out.push(i.trim());
      }
    });
  });
  return out;
}

function pickPos(items, fallback) {
  for (const text of items) {
    const m = String(text).match(POS_RE);
    if (m) return m[1].toLowerCase() + ".";
  }
  return fallback || "";
}

function normalizeYoudao(word, data) {
  const enc = encodeURIComponent(word);
  const result = {
    word,
    kind: /\s/.test(word.trim()) ? "短语" : "单词",
    phonetic: "",
    pos: "",
    meaning: "",
    meaning_en: "",
    collocations: "",
    synonyms: "",
    antonyms: "",
    note: "",
    audio: "https://dict.youdao.com/dictvoice?audio=" + enc + "&type=2",
    links: {
      google: "https://translate.google.com/?sl=en&tl=zh-CN&text=" + enc,
      youdao: "https://www.youdao.com/result?word=" + enc + "&lang=en",
    },
    source: "",
    found: false,
  };
  if (!data || typeof data !== "object") return result;

  const simple = first((data.simple || {}).word) || {};
  const phone = simple.usphone || simple.ukphone || "";
  if (phone) result.phonetic = "/" + phone + "/";

  const ecWord = first((data.ec || {}).word) || {};
  const cn = trText(ecWord.trs).filter((x) => x.length <= 120).slice(0, 8);
  if (cn.length) {
    result.meaning = cn.join("\n");
    result.pos = pickPos(cn);
  }

  const eeWord = first((data.ee || {}).word) || {};
  const en = [];
  (Array.isArray(eeWord.trs) ? eeWord.trs : []).forEach((item) => {
    const pos = (item && item.pos) || "";
    if (/^abstract/i.test(pos)) return;
    const text = trText(item && item.tr ? { tr: item.tr } : null).join("; ");
    if (!text || text.length > 200 || /^abstract/i.test(text)) return;
    en.push((pos ? pos + " " : "") + text);
  });
  result.meaning_en = en.slice(0, 8).join("\n");

  const collocations = [];
  (((data.phrs || {}).phrs) || []).forEach((item) => {
    const phr = (item && item.phr) || {};
    const head = first(((phr.headword || {}).l) || {});
    const headText = typeof (head && head.i) === "string" ? head.i.trim() : "";
    if (!headText) return;
    const trans = trText(phr.trs);
    collocations.push(trans.length ? headText + " (" + trans[0] + ")" : headText);
  });
  result.collocations = collocations.slice(0, 8).join("\n");

  const words = [];
  (((data.syno || {}).synos) || []).forEach((item) => {
    ((((item || {}).syno || {}).ws) || []).forEach((w) => {
      const text = (w && w.w) || "";
      if (text && words.indexOf(text) < 0) words.push(text);
    });
  });
  result.synonyms = words.slice(0, 12).join(", ");

  const pairs = ((data.blng_sents_part || {})["sentence-pair"]) || [];
  const notes = [];
  pairs.slice(0, 2).forEach((pair) => {
    const sentence = String((pair && (pair.sentence || pair["sentence-eng"])) || "")
      .replace(/<\/?b>/g, "")
      .trim();
    const zh = (pair && pair["sentence-translation"]) || "";
    if (sentence) notes.push(zh ? sentence + "\n" + zh : sentence);
  });
  result.note = notes.join("\n\n");

  result.found = !!(result.meaning || result.meaning_en || result.collocations || result.synonyms);
  result.source = result.found ? "有道词典" : "";
  return result;
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  const url = new URL(req.url || "/", "https://placeholder.local");
  const fromQuery = req.query && req.query.word;
  const word = String(Array.isArray(fromQuery) ? fromQuery[0] : fromQuery || url.searchParams.get("word") || "")
    .trim()
    .slice(0, 60);
  if (!word) {
    res.status(400).json({ found: false, error: "missing word" });
    return;
  }
  try {
    const upstream = await fetch("https://dict.youdao.com/jsonapi?q=" + encodeURIComponent(word), {
      headers: { "User-Agent": UA, Accept: "application/json" },
    });
    if (!upstream.ok) throw new Error("youdao " + upstream.status);
    const data = await upstream.json();
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.status(200).json(normalizeYoudao(word, data));
  } catch (err) {
    res.status(200).json({ found: false, error: String((err && err.message) || err) });
  }
};