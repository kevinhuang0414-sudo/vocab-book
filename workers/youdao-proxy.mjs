/**
 * 查词代理（Cloudflare Worker）
 *
 * 浏览器受跨域限制无法直接请求有道词典，这个 Worker 代为请求并把结果
 * 整理成单词本需要的字段，同时放行 CORS。
 *
 * 部署：Cloudflare 控制台 → Workers & Pages → Create Worker → 粘贴本文件
 * 之后在单词本页脚「GitHub 同步」里把「查词代理」填成
 *   https://<你的子域>.workers.dev/?word=
 *
 * 本地自测：node -e "import('./youdao-proxy.mjs').then(async m => console.log(m.normalizeYoudao('mull', await (await fetch('https://dict.youdao.com/jsonapi?q=mull')).json())))"
 */

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const POS_RE = /^(n|v|vt|vi|adj|adv|prep|conj|pron|num|art|int|aux|abbr|phr)\./i;

function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

/** 从 {tr:[{l:{i}}]} 结构里取文字 */
function trText(trs) {
  const out = [];
  const list = Array.isArray(trs) ? trs : trs ? [trs] : [];
  list.forEach((item) => {
    const tr = item && item.tr;
    const rows = Array.isArray(tr) ? tr : tr ? [tr] : [];
    rows.forEach((row) => {
      const l = row && row.l;
      const i = l && l.i;
      if (Array.isArray(i)) {
        const text = i.filter((x) => typeof x === "string").join("；");
        if (text) out.push(text.trim());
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

export function normalizeYoudao(word, data) {
  const links = {
    google: "https://translate.google.com/?sl=en&tl=zh-CN&text=" + encodeURIComponent(word),
    youdao: "https://www.youdao.com/result?word=" + encodeURIComponent(word) + "&lang=en",
  };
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
    audio: "https://dict.youdao.com/dictvoice?audio=" + encodeURIComponent(word) + "&type=2",
    links,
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

  const phrs = ((data.phrs || {}).phrs) || [];
  const collocations = [];
  phrs.forEach((item) => {
    const phr = (item && item.phr) || {};
    const head = ((first((phr.headword || {}).l) || {}).i) || "";
    const trans = trText(phr.trs);
    const headText = typeof head === "string" ? head.trim() : "";
    if (!headText) return;
    collocations.push(trans.length ? headText + " (" + trans[0] + ")" : headText);
  });
  result.collocations = collocations.slice(0, 8).join("\n");

  const synos = ((data.syno || {}).synos) || [];
  const words = [];
  synos.forEach((item) => {
    const ws = (((item || {}).syno || {}).ws) || [];
    ws.forEach((w) => {
      const text = (w && w.w) || "";
      if (text && words.indexOf(text) < 0) words.push(text);
    });
  });
  result.synonyms = words.slice(0, 12).join(", ");

  const pairs = ((data.blng_sents_part || {})["sentence-pair"]) || [];
  const notes = [];
  pairs.slice(0, 2).forEach((pair) => {
    const en0 = (pair && (pair.sentence || pair["sentence-eng"])) || "";
    const zh = (pair && pair["sentence-translation"]) || "";
    const clean = String(en0).replace(/<\/?b>/g, "").trim();
    if (clean) notes.push(zh ? clean + "\n" + zh : clean);
  });
  result.note = notes.join("\n\n");

  result.found = !!(result.meaning || result.meaning_en || result.collocations || result.synonyms);
  result.source = result.found ? "有道词典" : "";
  return result;
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }
    const url = new URL(request.url);
    const word = (url.searchParams.get("word") || "").trim().slice(0, 60);
    if (!word) {
      return new Response(JSON.stringify({ found: false, error: "missing word" }), {
        status: 400,
        headers: Object.assign({ "Content-Type": "application/json; charset=utf-8" }, CORS),
      });
    }
    const target = "https://dict.youdao.com/jsonapi?q=" + encodeURIComponent(word);
    try {
      const res = await fetch(target, {
        headers: { "User-Agent": UA, Accept: "application/json" },
      });
      if (!res.ok) throw new Error("youdao " + res.status);
      const data = await res.json();
      const body = JSON.stringify(normalizeYoudao(word, data));
      return new Response(body, {
        headers: Object.assign(
          { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=86400" },
          CORS
        ),
      });
    } catch (err) {
      return new Response(JSON.stringify({ found: false, error: String(err.message || err) }), {
        status: 200,
        headers: Object.assign({ "Content-Type": "application/json; charset=utf-8" }, CORS),
      });
    }
  },
};