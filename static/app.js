/* 单词本前端：数据来自本地 app.py，字段对应 Keep 笔记模板
   中文解释 / 英文释义 / 常用搭配 / 近义词 */
const state = {
  words: [],
  progress: {},
  query: "",
  kind: "",
  sort: "added-desc",
  quiz: null,
};

const el = {
  summary: document.getElementById("statSummary"),
  search: document.getElementById("search"),
  kindChips: document.getElementById("kindChips"),
  sort: document.getElementById("sortSelect"),
  list: document.getElementById("listView"),
  empty: document.getElementById("emptyState"),
  filters: document.getElementById("filters"),
  quizBtn: document.getElementById("quizBtn"),
  quizView: document.getElementById("quizView"),
  quizProgress: document.getElementById("quizProgress"),
  quizWord: document.getElementById("quizWord"),
  quizPhonetic: document.getElementById("quizPhonetic"),
  quizAnswer: document.getElementById("quizAnswer"),
  quizMeaning: document.getElementById("quizMeaning"),
  quizMeaningEn: document.getElementById("quizMeaningEn"),
  quizCollocRow: document.getElementById("quizCollocRow"),
  quizColloc: document.getElementById("quizColloc"),
  quizSynRow: document.getElementById("quizSynRow"),
  quizSyn: document.getElementById("quizSyn"),
  quizAntRow: document.getElementById("quizAntRow"),
  quizAnt: document.getElementById("quizAnt"),
  quizSpeak: document.getElementById("quizSpeak"),
  revealBtn: document.getElementById("revealBtn"),
  gradeRow: document.getElementById("gradeRow"),
  quizExit: document.getElementById("quizExit"),
};

/* ---------- 本地优先数据层 ----------
   电脑上运行 app.py 时读写服务端（data/words.csv）；
   手机/静态托管时自动退回内置词表 + 浏览器本地存储。 */
const STORE_KEY = "vocab_book_v1";
const embedded = window.__VOCAB__ && window.__VOCAB__.offline ? window.__VOCAB__ : null;

const local = (() => {
  try {
    const d = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
    return { added: Array.isArray(d.added) ? d.added : [], progress: d.progress || {} };
  } catch (err) {
    return { added: [], progress: {} };
  }
})();

function persistLocal() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(local));
  } catch (err) {
    console.warn("本地存储写入失败", err);
  }
}

function wordKey(w) {
  return String(w || "").trim().toLowerCase();
}

/* 后出现的组覆盖先出现的组；带 _local 标记的词条整条覆盖 */
function mergeWords(...groups) {
  const map = new Map();
  groups.forEach((list) => (list || []).forEach((w) => {
    if (!w || !w.word) return;
    const k = wordKey(w.word);
    const cur = map.get(k);
    if (!cur) {
      map.set(k, Object.assign({ tags: [] }, w));
      return;
    }
    if (w._local) {
      map.set(k, Object.assign({}, cur, w));
      return;
    }
    Object.keys(w).forEach((f) => {
      if (!cur[f] || (Array.isArray(cur[f]) && !cur[f].length)) cur[f] = w[f];
    });
  }));
  return [...map.values()];
}

function mergeProgress(...groups) {
  const out = {};
  groups.forEach((obj) => Object.entries(obj || {}).forEach(([k, v]) => {
    const cur = out[k];
    if (!cur || String(v.reviewed_at || "") >= String(cur.reviewed_at || "")) out[k] = v;
  }));
  return out;
}

function fetchJSON(url, timeout) {
  return new Promise((resolve, reject) => {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = setTimeout(() => {
      if (ctrl) ctrl.abort();
      reject(new Error("timeout"));
    }, timeout || 8000);
    fetch(url, { cache: "no-store", signal: ctrl ? ctrl.signal : undefined })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("http " + res.status))))
      .then((data) => { clearTimeout(timer); resolve(data); })
      .catch((err) => { clearTimeout(timer); reject(err); });
  });
}

const LEVEL_LABELS = ["生词", "学习中", "已掌握"];

function levelOf(word) {
  const rec = state.progress[word];
  return rec && typeof rec.level === "number" ? rec.level : 0;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function speak(text) {
  if (!text || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = "en-US";
  utter.rate = 0.92;
  const voice = window.speechSynthesis.getVoices().find((v) => /en[-_]US/i.test(v.lang));
  if (voice) utter.voice = voice;
  window.speechSynthesis.speak(utter);
}

function lines(text) {
  return (text || "").split("\n").map((s) => s.trim()).filter(Boolean);
}

/* 近义词可能写成「a, b, c」，按不在括号内的逗号拆成独立词条 */
function splitTerms(text) {
  const out = [];
  lines(text).forEach((item) => {
    let buf = "";
    let depth = 0;
    for (const ch of item) {
      if ("（(".includes(ch)) depth += 1;
      if ("）)".includes(ch)) depth = Math.max(0, depth - 1);
      if ("，,、".includes(ch) && depth === 0) {
        if (buf.trim()) out.push(buf.trim());
        buf = "";
        continue;
      }
      buf += ch;
    }
    if (buf.trim()) out.push(buf.trim());
  });
  return out;
}

/* 搭配「phrase (中文)」拆成词组与释义 */
function splitCollocation(text) {
  const m = text.match(/^(.*?)[\s]+[（(](.+)[)）]$/);
  if (m && m[1]) return { phrase: m[1].trim(), gloss: `(${m[2].trim()})` };
  return { phrase: text, gloss: "" };
}

function visibleWords() {
  const q = state.query.trim().toLowerCase();
  const list = state.words.filter((w) => {
    if (state.kind && w.kind !== state.kind) return false;
    if (!q) return true;
    return [w.word, w.meaning, w.meaning_en, w.collocations, w.synonyms, w.antonyms, w.pos, w.note]
      .join(" ").toLowerCase().includes(q);
  });
  const cmp = {
    "added-desc": (a, b) => (b.added || "").localeCompare(a.added || ""),
    "added-asc": (a, b) => (a.added || "").localeCompare(b.added || ""),
    "alpha": (a, b) => a.word.localeCompare(b.word),
    "level-asc": (a, b) => levelOf(a.word) - levelOf(b.word) || a.word.localeCompare(b.word),
  };
  return list.sort(cmp[state.sort] || cmp["added-desc"]);
}

function renderStats() {
  const counts = [0, 0, 0];
  state.words.forEach((w) => { counts[levelOf(w.word)] += 1; });
  el.summary.textContent = `${state.words.length} 词 · 已掌握 ${counts[2]} · 学习中 ${counts[1]} · 生词 ${counts[0]}`;
}

function renderKinds() {
  const kinds = new Map();
  state.words.forEach((w) => kinds.set(w.kind, (kinds.get(w.kind) || 0) + 1));
  const all = `<button class="chip ${state.kind ? "" : "active"}" data-kind="">全部 ${state.words.length}</button>`;
  const rest = [...kinds.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `<button class="chip ${state.kind === k ? "active" : ""}" data-kind="${escapeHtml(k)}">${escapeHtml(k)} ${n}</button>`)
    .join("");
  el.kindChips.innerHTML = all + rest;
  el.filters.hidden = kinds.size <= 1 && !state.query;
}

function sensesHtml(text) {
  return `<ul class="senses">${lines(text).map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`;
}

function collocHtml(text) {
  const items = lines(text).map(splitCollocation);
  return `<ol class="colloc">${items.map((it) =>
    `<li><span><span class="phrase">${escapeHtml(it.phrase)}</span>${it.gloss ? ` <span class="gloss">${escapeHtml(it.gloss)}</span>` : ""}</span></li>`
  ).join("")}</ol>`;
}

function pillsHtml(items, extraClass) {
  return `<div class="pills">${items.map((t) =>
    `<span class="pill ${extraClass || ""}">${escapeHtml(t)}</span>`
  ).join("")}</div>`;
}

function cardHtml(w) {
  const level = levelOf(w.word);
  const tags = w.tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("");
  const grades = LEVEL_LABELS.map((label, i) =>
    `<button data-level="${i}" class="${level === i ? "active" : ""}" type="button">${label}</button>`
  ).join("");
  const syn = splitTerms(w.synonyms);
  const ant = splitTerms(w.antonyms);

  return `
  <article class="card" data-level="${level}" data-word="${escapeHtml(w.word)}">
    <div class="card-head">
      <div>
        <div class="word-line">
          <h2 class="word">${escapeHtml(w.word)}</h2>
          ${w.kind && w.kind !== "单词" ? `<span class="kind">${escapeHtml(w.kind)}</span>` : ""}
        </div>
        <p class="phonetic">${escapeHtml(w.phonetic || "")}</p>
      </div>
      <button class="btn-icon" data-action="speak" title="朗读" type="button">🔊</button>
    </div>
    ${w.meaning ? `<div class="entry cn"><span class="label">中文</span>${sensesHtml(w.meaning)}</div>` : ""}
    ${w.meaning_en ? `<div class="entry en"><span class="label">英文</span>${sensesHtml(w.meaning_en)}</div>` : ""}
    ${w.collocations ? `<div class="entry"><span class="label">搭配</span>${collocHtml(w.collocations)}</div>` : ""}
    ${syn.length ? `<div class="entry"><span class="label">近义</span>${pillsHtml(syn)}</div>` : ""}
    ${ant.length ? `<div class="entry"><span class="label">反义</span>${pillsHtml(ant, "ant")}</div>` : ""}
    ${w.note ? `<div class="entry"><span class="label">例句</span>${sensesHtml(w.note)}</div>` : ""}
    <div class="card-foot">
      <div class="tags">${tags}</div>
      <div class="grade-btns">${grades}</div>
    </div>
  </article>`;
}

function renderList() {
  const list = visibleWords();
  el.list.innerHTML = list.map(cardHtml).join("");
  el.empty.hidden = list.length > 0;
}

function render() {
  renderStats();
  renderKinds();
  renderList();
}

async function saveLevel(word, level, countReview) {
  const record = Object.assign({}, state.progress[word], {
    level,
    reviewed_at: new Date().toISOString(),
    reviews: ((state.progress[word] || {}).reviews || 0) + (countReview ? 1 : 0),
  });
  state.progress[word] = record;
  local.progress[word] = record;
  persistLocal();
  renderStats();
  try {
    await fetch("/api/progress", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ word, level, count_review: !!countReview, reviewed_at: record.reviewed_at }),
    });
  } catch (err) {
    /* 静态托管/离线时只存浏览器本地 */
  }
}

/* ---------- 抽测 ---------- */
function buildQueue() {
  const groups = [[], [], []];
  state.words.forEach((w) => groups[levelOf(w.word)].push(w));
  groups.forEach((g) => g.sort(() => Math.random() - 0.5));
  return groups[0].concat(groups[1], groups[2]);
}

function startQuiz() {
  if (!state.words.length) return;
  state.quiz = { queue: buildQueue(), index: 0, revealed: false, graded: 0 };
  el.list.hidden = true;
  el.empty.hidden = true;
  el.filters.hidden = true;
  el.quizView.hidden = false;
  el.quizBtn.textContent = "抽测中…";
  showQuizCard();
}

function exitQuiz() {
  state.quiz = null;
  el.quizView.hidden = true;
  el.list.hidden = false;
  el.filters.hidden = false;
  el.quizBtn.textContent = "开始抽测";
  render();
}

function currentQuizWord() {
  const q = state.quiz;
  if (!q) return null;
  if (q.index >= q.queue.length) {
    q.queue = buildQueue();
    q.index = 0;
  }
  return q.queue[q.index];
}

function blockHtml(text) {
  return lines(text).map((l) => `<span class="line">${escapeHtml(l)}</span>`).join("");
}

function showQuizCard() {
  const w = currentQuizWord();
  if (!w) return;
  state.quiz.revealed = false;
  el.quizWord.textContent = w.word;
  el.quizPhonetic.textContent = w.phonetic || "";
  el.quizMeaning.innerHTML = blockHtml(w.meaning);
  el.quizMeaningEn.innerHTML = blockHtml(w.meaning_en);
  el.quizColloc.innerHTML = blockHtml(w.collocations);
  el.quizSyn.innerHTML = splitTerms(w.synonyms).map((t) => `<span class="pill">${escapeHtml(t)}</span>`).join("");
  el.quizAnt.innerHTML = splitTerms(w.antonyms).map((t) => `<span class="pill ant">${escapeHtml(t)}</span>`).join("");
  el.quizCollocRow.hidden = !w.collocations;
  el.quizSynRow.hidden = !w.synonyms;
  el.quizAntRow.hidden = !w.antonyms;
  el.quizAnswer.hidden = true;
  el.revealBtn.hidden = false;
  el.gradeRow.hidden = true;
  el.quizProgress.textContent = `第 ${state.quiz.index + 1} 题 · 本轮已评 ${state.quiz.graded}`;
  speak(w.word);
}

function revealAnswer() {
  if (!state.quiz || state.quiz.revealed) return;
  state.quiz.revealed = true;
  el.quizAnswer.hidden = false;
  el.revealBtn.hidden = true;
  el.gradeRow.hidden = false;
}

function gradeQuiz(level) {
  const w = currentQuizWord();
  if (!w) return;
  saveLevel(w.word, level, true);
  state.quiz.graded += 1;
  state.quiz.index += 1;
  showQuizCard();
}

/* ---------- 事件 ---------- */
el.search.addEventListener("input", (e) => {
  state.query = e.target.value;
  renderList();
});

el.kindChips.addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  state.kind = chip.dataset.kind || "";
  renderKinds();
  renderList();
});

el.sort.addEventListener("change", (e) => {
  state.sort = e.target.value;
  renderList();
});

el.list.addEventListener("click", (e) => {
  const card = e.target.closest(".card");
  if (!card) return;
  const word = card.dataset.word;
  const gradeBtn = e.target.closest(".grade-btns button");
  if (gradeBtn) {
    const level = Number(gradeBtn.dataset.level);
    saveLevel(word, level, false);
    card.dataset.level = String(level);
    card.querySelectorAll(".grade-btns button").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.level) === level);
    });
    return;
  }
  if (e.target.closest("[data-action='speak']") || e.target.closest(".word")) {
    speak(word);
  }
});

el.quizBtn.addEventListener("click", () => {
  if (state.quiz) exitQuiz(); else startQuiz();
});
el.quizExit.addEventListener("click", exitQuiz);
el.revealBtn.addEventListener("click", revealAnswer);
el.quizSpeak.addEventListener("click", () => {
  const w = currentQuizWord();
  if (w) speak(w.word);
});
el.gradeRow.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-level]");
  if (btn) gradeQuiz(Number(btn.dataset.level));
});

document.addEventListener("keydown", (e) => {
  const typing = e.target.matches("input, textarea, select");
  if (e.key === "Escape" && !mEl.mask.hidden) {
    closeAddModal();
    return;
  }
  if (e.key === "Escape" && !syncEl.modal.hidden) {
    closeSyncModal();
    return;
  }
  if (e.key === "/" && !typing && mEl.mask.hidden && syncEl.modal.hidden) {
    e.preventDefault();
    el.search.focus();
    return;
  }
  if (e.key === "Escape" && state.quiz) {
    exitQuiz();
    return;
  }
  if (!state.quiz || typing) return;
  if (e.key === " " || e.key === "Enter") {
    e.preventDefault();
    if (!state.quiz.revealed) revealAnswer(); else gradeQuiz(1);
  }
  if (state.quiz.revealed && ["1", "2", "3"].includes(e.key)) {
    gradeQuiz(Number(e.key) - 1);
  }
});

/* ---------- 新增单词 ---------- */
const mEl = {
  mask: document.getElementById("addModal"),
  word: document.getElementById("lookupWord"),
  kind: document.getElementById("lookupKind"),
  lookup: document.getElementById("lookupBtn"),
  status: document.getElementById("lookupStatus"),
  form: document.getElementById("entryForm"),
  save: document.getElementById("saveBtn"),
  links: document.getElementById("sourceLinks"),
  close: document.getElementById("modalClose"),
  toast: document.getElementById("toast"),
  phonetic: document.getElementById("fPhonetic"),
  pos: document.getElementById("fPos"),
  meaning: document.getElementById("fMeaning"),
  meaningEn: document.getElementById("fMeaningEn"),
  collocations: document.getElementById("fCollocations"),
  synonyms: document.getElementById("fSynonyms"),
  note: document.getElementById("fNote"),
};

let toastTimer = null;

function showToast(message) {
  mEl.toast.textContent = message;
  mEl.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { mEl.toast.hidden = true; }, 2400);
}

function fillForm(data) {
  mEl.kind.value = data.kind || "单词";
  mEl.phonetic.value = data.phonetic || "";
  mEl.pos.value = data.pos || "";
  mEl.meaning.value = data.meaning || "";
  mEl.meaningEn.value = data.meaning_en || "";
  mEl.collocations.value = data.collocations || "";
  mEl.synonyms.value = data.synonyms || "";
  mEl.note.value = data.note || "";
  mEl.form.hidden = false;
  mEl.save.disabled = false;
}

function openAddModal() {
  mEl.mask.hidden = false;
  mEl.form.hidden = true;
  mEl.save.disabled = true;
  mEl.links.innerHTML = "";
  mEl.status.textContent = "输入单词后点「查询」，结果可修改再保存。";
  mEl.word.value = "";
  mEl.kind.value = "单词";
  [mEl.phonetic, mEl.pos, mEl.meaning, mEl.meaningEn, mEl.collocations, mEl.synonyms, mEl.note]
    .forEach((input) => { input.value = ""; });
  mEl.word.focus();
}

function closeAddModal() {
  mEl.mask.hidden = true;
}

/* ---------- 客户端查词（静态托管 / 无 app.py 时） ---------- */
function decodeEntities(str) {
  const box = document.createElement("textarea");
  box.innerHTML = str;
  return box.value;
}

async function lookupClient(word) {
  const enc = encodeURIComponent(word);
  const isPhrase = /\s/.test(word.trim());
  const result = {
    word,
    kind: isPhrase ? "短语" : "单词",
    phonetic: "",
    pos: "",
    meaning: "",
    meaning_en: "",
    collocations: "",
    synonyms: "",
    antonyms: "",
    note: "",
    audio: "https://dict.youdao.com/dictvoice?audio=" + enc + "&type=2",
    links: proxyLinks(word),
    source: "",
    found: false,
  };
  const sources = [];
  const jobs = [];
  let dictSyn = "";
  let dictAnt = "";

  jobs.push(fetchJSON("https://api.datamuse.com/words?rel_syn=" + enc + "&max=10", 8000)
    .then((items) => {
      const list = (items || []).map((i) => i.word).filter((w) => wordKey(w) !== wordKey(word));
      if (list.length) result.synonyms = [...new Set(list)].slice(0, 8).join(", ");
    })
    .catch(() => {}));

  jobs.push(fetchJSON("https://api.datamuse.com/words?rel_ant=" + enc + "&max=8", 8000)
    .then((items) => {
      const list = (items || []).map((i) => i.word).filter((w) => wordKey(w) !== wordKey(word));
      if (list.length) result.antonyms = [...new Set(list)].slice(0, 6).join(", ");
    })
    .catch(() => {}));

  jobs.push(fetchJSON("https://api.mymemory.translated.net/get?q=" + enc + "&langpair=en%7Czh-CN", 9000)
    .then((data) => {
      const text = data && data.responseData && data.responseData.translatedText;
      if (!text || /^(MYMEMORY WARNING|PLEASE SELECT)/i.test(text)) return;
      result.meaning = decodeEntities(text).trim();
      if (result.meaning) sources.push("MyMemory 翻译");
    })
    .catch(() => {}));

  jobs.push(fetchJSON("https://freedictionaryapi.com/api/v1/entries/en/" + enc, 10000)
    .then((data) => {
      const entries = (data && data.entries) || [];
      if (!entries.length) return;
      const posSet = [];
      const defs = [];
      const examples = [];
      const syn = [];
      const ant = [];
      const ipa = [];
      const nameOf = (x) => (typeof x === "string" ? x : (x && (x.text || x.word)) || "");

      entries.forEach((entry) => {
        const pos = (entry.partOfSpeech || "").trim();
        if (pos && posSet.indexOf(pos) < 0) posSet.push(pos);
        (entry.pronunciations || []).forEach((p) => {
          if (p && p.type === "ipa" && p.text && ipa.length < 1) ipa.push(p.text);
        });
        (entry.synonyms || []).forEach((s) => {
          const t = nameOf(s);
          if (t && syn.indexOf(t) < 0) syn.push(t);
        });
        (entry.antonyms || []).forEach((s) => {
          const t = nameOf(s);
          if (t && ant.indexOf(t) < 0) ant.push(t);
        });
        (entry.senses || []).forEach((sense) => {
          const def = (sense && sense.definition) || "";
          if (def && def.length <= 160 && defs.length < 6) {
            defs.push((pos ? pos + ". " : "") + def);
          }
          (sense.examples || []).forEach((ex) => {
            const t = typeof ex === "string" ? ex : "";
            if (t && t.length <= 220 && examples.length < 3) examples.push(t.trim());
          });
          (sense.synonyms || []).forEach((s) => {
            const t = nameOf(s);
            if (t && syn.indexOf(t) < 0) syn.push(t);
          });
          (sense.antonyms || []).forEach((s) => {
            const t = nameOf(s);
            if (t && ant.indexOf(t) < 0) ant.push(t);
          });
        });
      });

      if (ipa.length) result.phonetic = ipa[0];
      result.pos = posSet.join(" / ");
      result.meaning_en = defs.join("\n");
      result.note = examples.join("\n\n");
      dictSyn = syn.slice(0, 10).join(", ");
      dictAnt = ant.slice(0, 8).join(", ");
      if (defs.length || ipa.length) sources.push("Free Dictionary");
    })
    .catch(() => {}));

  await Promise.all(jobs);
  if (!result.synonyms) result.synonyms = dictSyn;
  if (!result.antonyms) result.antonyms = dictAnt;
  result.source = [...new Set(sources)].join(" + ") || "未查到";
  result.found = !!(result.meaning || result.meaning_en || result.synonyms);
  return result;
}

/* ---------- 查词代理（Cloudflare Worker），可选 ---------- */
const PROXY_KEY = "vocab_proxy_v1";

function loadProxy() {
  try {
    return localStorage.getItem(PROXY_KEY) || "";
  } catch (err) {
    return "";
  }
}

function saveProxy(value) {
  try {
    if (value) localStorage.setItem(PROXY_KEY, value);
    else localStorage.removeItem(PROXY_KEY);
  } catch (err) {
    /* 忽略 */
  }
}

function proxyLinks(word) {
  const enc = encodeURIComponent(word);
  return {
    google: "https://translate.google.com/?sl=en&tl=zh-CN&text=" + enc,
    youdao: "https://www.youdao.com/result?word=" + enc + "&lang=en",
  };
}

function proxyUrl(base, word) {
  const enc = encodeURIComponent(word);
  const trimmed = String(base || "").trim();
  if (!trimmed) return "";
  if (/[?&]$/.test(trimmed)) return trimmed + "word=" + enc;
  if (trimmed.indexOf("?") >= 0) return trimmed + "&word=" + enc;
  return trimmed + "?word=" + enc;
}

async function doLookup() {
  const word = mEl.word.value.trim();
  if (!word) { mEl.word.focus(); return; }
  mEl.lookup.disabled = true;
  mEl.status.textContent = "查询中…";
  mEl.links.innerHTML = "";
  try {
    let data = null;
    try {
      data = await fetchJSON("/api/lookup?word=" + encodeURIComponent(word), 12000);
    } catch (err) {
      data = null;
    }
    if (!data || !data.found) {
      const proxy = loadProxy();
      if (proxy) {
        try {
          data = await fetchJSON(proxyUrl(proxy, word), 15000);
        } catch (err) {
          /* 代理不可用则继续用内置词典 */
        }
      }
    }
    if (!data || !data.found) data = await lookupClient(word);
    if (!data || !data.found) {
      fillForm({ word, kind: mEl.kind.value });
      mEl.status.textContent = "没有查到结果，可手动填写后保存。";
      return;
    }
    fillForm(data);
    mEl.status.textContent = `来源：${data.source} · 已自动填入，可自行修改`;
    const links = [];
    if (data.audio) links.push('<a href="#" id="audioLink">🔊 试听发音</a>');
    if (data.links && data.links.google) {
      links.push(`<a href="${data.links.google}" target="_blank" rel="noopener">Google 翻译 ↗</a>`);
    }
    if (data.links && data.links.youdao) {
      links.push(`<a href="${data.links.youdao}" target="_blank" rel="noopener">有道词典 ↗</a>`);
    }
    mEl.links.innerHTML = links.join("");
    const audioLink = document.getElementById("audioLink");
    if (audioLink) {
      audioLink.addEventListener("click", (e) => {
        e.preventDefault();
        new Audio(data.audio).play().catch(() => showToast("发音加载失败"));
      });
    }
  } catch (err) {
    mEl.status.textContent = "查询失败，请检查网络后重试，或手动填写。";
  } finally {
    mEl.lookup.disabled = false;
  }
}

async function saveWord() {
  const word = mEl.word.value.trim();
  if (!word) { showToast("请先输入单词"); return; }
  const payload = {
    word,
    kind: mEl.kind.value,
    phonetic: mEl.phonetic.value.trim(),
    pos: mEl.pos.value.trim(),
    meaning: mEl.meaning.value.trim(),
    meaning_en: mEl.meaningEn.value.trim(),
    collocations: mEl.collocations.value.trim(),
    synonyms: mEl.synonyms.value.trim(),
    antonyms: "",
    tags: [],
    added: new Date().toISOString().slice(0, 10),
    note: mEl.note.value.trim(),
  };
  mEl.save.disabled = true;
  const exists = state.words.some((w) => wordKey(w.word) === wordKey(word));
  const idx = local.added.findIndex((w) => wordKey(w.word) === wordKey(word));
  if (idx >= 0) local.added[idx] = Object.assign({}, local.added[idx], payload, { _local: true });
  else local.added.push(Object.assign({}, payload, { _local: true }));
  persistLocal();
  let data = null;
  try {
    const res = await fetch("/api/words", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    data = await res.json();
  } catch (err) {
    /* 静态托管/离线：仅保存在本机浏览器 */
  }
  if (data && data.ok) {
    try {
      const fresh = await fetchJSON("/api/words", 8000);
      state.words = mergeWords(fresh.words || [], local.added);
      state.progress = mergeProgress(fresh.progress || {}, local.progress);
    } catch (err) {
      state.words = mergeWords(state.words, local.added);
    }
  } else {
    state.words = mergeWords(state.words, local.added);
  }
  render();
  closeAddModal();
  const cfg = loadGhConfig();
  if (cfg.repo && cfg.token) {
    try {
      await pushWordsToGitHub([payload]);
      showToast(`${word} 已保存并同步到 GitHub，约 1 分钟后网页更新`);
    } catch (err) {
      showToast(`${word} 已存本机，同步失败：${err.message}`);
    }
  } else {
    showToast(`${word} 已${exists || (data && data.updated) ? "更新" : "添加"}，共 ${state.words.length} 词`);
  }
  mEl.save.disabled = false;
}

/* ---------- GitHub 同步：把手机新增的词写回仓库 ---------- */
const GH_KEY = "vocab_gh_v1";

function loadGhConfig() {
  try {
    const cfg = JSON.parse(localStorage.getItem(GH_KEY) || "{}");
    return { repo: cfg.repo || "", token: cfg.token || "", branch: cfg.branch || "main" };
  } catch (err) {
    return { repo: "", token: "", branch: "main" };
  }
}

function saveGhConfig(cfg) {
  try {
    localStorage.setItem(GH_KEY, JSON.stringify(cfg));
  } catch (err) {
    console.warn("同步设置保存失败", err);
  }
}

function b64encode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}

function b64decode(text) {
  const bin = atob(String(text || "").replace(/\s/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function ghHeaders(cfg, json) {
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: "Bearer " + cfg.token,
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

/* 把词条 upsert 到 data/mobile.json；构建时与 words.csv 合并 */
async function pushWordsToGitHub(list) {
  const cfg = loadGhConfig();
  if (!cfg.repo || !cfg.token) throw new Error("请先填写仓库和访问令牌");
  const branch = cfg.branch || "main";
  const api = "https://api.github.com/repos/" + cfg.repo + "/contents/data/mobile.json";
  let sha = null;
  let doc = { words: [] };

  const got = await fetch(api + "?ref=" + encodeURIComponent(branch), {
    headers: ghHeaders(cfg),
    cache: "no-store",
  });
  if (got.ok) {
    const body = await got.json();
    sha = body.sha;
    try {
      const parsed = JSON.parse(b64decode(body.content));
      if (Array.isArray(parsed.words)) doc = parsed;
    } catch (err) {
      /* 文件为空或格式异常时按新建处理 */
    }
  } else if (got.status !== 404) {
    throw new Error("读取仓库失败（" + got.status + "），请检查仓库名与令牌权限");
  }

  const words = (doc.words || []).slice();
  list.forEach((payload) => {
    const key = wordKey(payload.word);
    const i = words.findIndex((w) => wordKey(w.word) === key);
    const entry = Object.assign({}, payload, { _local: true });
    if (i >= 0) words[i] = entry;
    else words.push(entry);
  });

  const body = {
    message: "手机新增单词：" + list.map((w) => w.word).join("、"),
    content: b64encode(JSON.stringify({ words, updated: new Date().toISOString() }, null, 2)),
    branch,
  };
  if (sha) body.sha = sha;

  const put = await fetch(api, {
    method: "PUT",
    headers: ghHeaders(cfg, true),
    body: JSON.stringify(body),
  });
  if (!put.ok) {
    const detail = await put.json().catch(() => ({}));
    throw new Error("写入失败（" + put.status + "）" + (detail.message ? "：" + detail.message : ""));
  }
  return words.length;
}

const syncEl = {
  modal: document.getElementById("syncModal"),
  repo: document.getElementById("syncRepo"),
  token: document.getElementById("syncToken"),
  branch: document.getElementById("syncBranch"),
  proxy: document.getElementById("syncProxy"),
  status: document.getElementById("syncStatus"),
  close: document.getElementById("syncClose"),
};

function openSyncModal() {
  const cfg = loadGhConfig();
  syncEl.repo.value = cfg.repo;
  syncEl.token.value = cfg.token;
  syncEl.branch.value = cfg.branch;
  syncEl.proxy.value = loadProxy();
  syncEl.status.textContent = cfg.token ? "已配置，可直接同步。" : "尚未配置。";
  syncEl.modal.hidden = false;
}

function closeSyncModal() {
  syncEl.modal.hidden = true;
}

function readSyncInputs() {
  return {
    repo: syncEl.repo.value.trim().replace(/^https?:\/\/github\.com\//, "").replace(/\/+$/, ""),
    token: syncEl.token.value.trim(),
    branch: syncEl.branch.value.trim() || "main",
  };
}

async function runSync() {
  const cfg = readSyncInputs();
  if (!cfg.repo || !cfg.token) {
    syncEl.status.textContent = "请先填写仓库和访问令牌。";
    return;
  }
  saveGhConfig(cfg);
  const list = local.added.filter((w) => w && w.word);
  if (!list.length) {
    syncEl.status.textContent = "这台设备还没有新增过单词。";
    return;
  }
  syncEl.status.textContent = "同步中…";
  try {
    const total = await pushWordsToGitHub(list);
    syncEl.status.textContent = `已同步 ${list.length} 条，仓库共 ${total} 条。约 1 分钟后网页自动更新。`;
    showToast("已同步到 GitHub");
  } catch (err) {
    syncEl.status.textContent = "同步失败：" + err.message;
  }
}
/* 导出 CSV：把本机（含手机新增）的词表导回电脑 */
function exportCsv() {
  const cols = ["word", "kind", "phonetic", "pos", "meaning", "meaning_en",
    "collocations", "synonyms", "antonyms", "tags", "added", "note"];
  const cell = (v) => {
    const s = Array.isArray(v) ? v.join(",") : String(v == null ? "" : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const rows = [cols.join(",")].concat(
    visibleWords().map((w) => cols.map((c) => cell(w[c])).join(","))
  );
  const blob = new Blob(["\ufeff" + rows.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `words-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  showToast(`已导出 ${rows.length - 1} 条`);
}

document.getElementById("addBtn").addEventListener("click", openAddModal);
mEl.close.addEventListener("click", closeAddModal);
mEl.mask.addEventListener("click", (e) => {
  if (e.target.dataset.close) closeAddModal();
});
mEl.lookup.addEventListener("click", doLookup);
mEl.word.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); doLookup(); }
});
mEl.save.addEventListener("click", saveWord);
document.getElementById("exportBtn").addEventListener("click", exportCsv);

document.getElementById("syncBtn").addEventListener("click", openSyncModal);
syncEl.close.addEventListener("click", closeSyncModal);
syncEl.modal.addEventListener("click", (e) => {
  if (e.target.dataset.close) closeSyncModal();
});
document.getElementById("syncSaveBtn").addEventListener("click", () => {
  const cfg = readSyncInputs();
  const proxy = syncEl.proxy.value.trim();
  saveProxy(proxy);
  if (!cfg.repo || !cfg.token) {
    syncEl.status.textContent = proxy
      ? "查词代理已保存；仓库与令牌未填，不影响查词。"
      : "请先填写仓库和访问令牌。";
    showToast(proxy ? "查词代理已保存" : "请先填写仓库和访问令牌");
    return;
  }
  saveGhConfig(cfg);
  const saved = loadGhConfig();
  if (saved.repo === cfg.repo && saved.token === cfg.token) {
    syncEl.status.textContent = "已保存到本机，可点「立即同步」。";
    showToast("设置已保存");
  } else {
    syncEl.status.textContent = "保存失败：浏览器禁止了本地存储，请关闭无痕模式后重试。";
    showToast("保存失败，可能是无痕浏览");
  }
});
document.getElementById("syncNowBtn").addEventListener("click", runSync);
document.getElementById("syncClearBtn").addEventListener("click", () => {
  saveGhConfig({ repo: "", token: "", branch: "main" });
  saveProxy("");
  syncEl.repo.value = "";
  syncEl.token.value = "";
  syncEl.branch.value = "main";
  syncEl.proxy.value = "";
  syncEl.status.textContent = "已清除本机保存的设置。";
});

async function init() {
  let base = [];
  let baseProgress = {};
  if (embedded) {
    base = embedded.words || [];
    baseProgress = embedded.progress || {};
  }
  try {
    const data = await fetchJSON("/api/words", 6000);
    base = mergeWords(base, data.words || []);
    baseProgress = mergeProgress(baseProgress, data.progress || {});
  } catch (err) {
    if (!embedded) {
      el.summary.textContent = "加载失败：请确认 app.py 正在运行";
      return;
    }
  }
  state.words = mergeWords(base, local.added);
  state.progress = mergeProgress(baseProgress, local.progress);
  if (embedded) {
    const note = document.getElementById("footNote");
    if (note) note.textContent = "离线版 · 新增单词与掌握度保存在本机浏览器";
  }
  if ("speechSynthesis" in window) window.speechSynthesis.getVoices();
  render();
}

init();
