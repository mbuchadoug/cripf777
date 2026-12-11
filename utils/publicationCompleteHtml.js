// utils/publicationCompleteHtml.js
// ─────────────────────────────────────────────────────────────────────────────
// Renders ANY publication / research object into clean, COMPLETE, professional
// HTML. Fully structure-agnostic: it never assumes a fixed template, so you can
// change the JSON shape between publications and it will still render well.
//
// Handles, among others:
//   • metadata under metadata / meta / report_metadata (title, subtitle, series…)
//   • a top-level `abstract` string + `keywords` array (shown as chips)
//   • a `sections` array where each item has { number, title, … } and ANY
//     combination of extra fields (text, jung, cripfcnt, comparisons, items,
//     scenarios, coverage, links, findings, …)
//   • arrays of uniform objects  → clean comparison TABLES
//   • arrays of [a, b] pairs      → two-column tables (e.g. volume ↔ title)
//   • arrays of { title, url }    → link lists
//   • multi-line framework text   → preserved line breaks
//   • nested objects              → labelled key/value blocks
//
// Self-contained (scoped styles). Works on the website view AND inside the PDF.
// No external dependencies.
//
// Usage:
//   publicationCompleteHtml(doc)                  → full render
//   publicationCompleteHtml(doc, { mode:"preview" }) → preview render
// ─────────────────────────────────────────────────────────────────────────────

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function humanize(key) {
  return String(key)
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\bUsd\b/gi, "USD").replace(/\bScoi\b/gi, "SCOI")
    .replace(/\bPdf\b/gi, "PDF").replace(/\bCripfcnt\b/gi, "CRIPFCnt")
    .replace(/\s+/g, " ").trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

const isPlain = (v) => v && typeof v === "object" && !Array.isArray(v);
const isPrim  = (v) => v === null || (typeof v !== "object");
const isMoneyKey = (k) => /price|amount|cost|fee|usd|revenue|worth|capital|net.?worth/i.test(k);
const isUrl   = (s) => typeof s === "string" && /^https?:\/\//i.test(s.trim());

function fmtNum(key, v) {
  if (isMoneyKey(key) && Math.abs(v) >= 100) return "$" + v.toLocaleString("en-US");
  return v.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

function fmtScalar(key, v) {
  if (v === null || v === undefined || v === "") return `<span class="pub-empty">—</span>`;
  if (typeof v === "number")  return `<span class="pub-val">${esc(fmtNum(key, v))}</span>`;
  if (typeof v === "boolean") return `<span class="pub-val">${v ? "Yes" : "No"}</span>`;
  const s = String(v);
  if (isUrl(s)) return `<a class="pub-link" href="${esc(s)}" target="_blank" rel="noopener">${esc(s)}</a>`;
  if (/\n/.test(s))       return `<div class="pub-pre">${esc(s)}</div>`;      // keep line breaks
  if (s.length > 160)     return `<p class="pub-text">${esc(s)}</p>`;
  return `<span class="pub-val pub-val-txt">${esc(s)}</span>`;
}

// ── array helpers ────────────────────────────────────────────────────────────
const isPair      = (x) => Array.isArray(x) && x.length === 2 && isPrim(x[0]) && isPrim(x[1]);
const allPairs    = (a) => a.length > 0 && a.every(isPair);
const isLinkObj   = (o) => isPlain(o) && typeof o.url === "string";
const allLinks    = (a) => a.length > 0 && a.every(isLinkObj);
const isFlatObj   = (o) => isPlain(o) && Object.values(o).every(isPrim);
const allFlatObj  = (a) => a.length > 0 && a.every(isFlatObj);
const allPrim     = (a) => a.length > 0 && a.every(isPrim);

function renderPairsTable(arr) {
  const rows = arr.map(([a, b]) =>
    `<tr><td class="pub-td-k">${esc(a)}</td><td class="pub-td-v">${fmtScalar("", b)}</td></tr>`).join("");
  return `<table class="pub-table pub-table-pairs"><tbody>${rows}</tbody></table>`;
}

function renderLinkList(arr) {
  return `<ul class="pub-links">${arr.map((o) => {
    const label = o.title || o.name || o.label || o.url;
    const extra = Object.entries(o).filter(([k]) => !/^(title|name|label|url)$/i.test(k))
      .map(([k, v]) => `<span class="pub-link-meta">${esc(humanize(k))}: ${esc(v)}</span>`).join("");
    return `<li><a class="pub-link" href="${esc(o.url)}" target="_blank" rel="noopener">${esc(label)}</a>${extra ? `<div class="pub-link-sub">${extra}</div>` : ""}</li>`;
  }).join("")}</ul>`;
}

function renderObjTable(arr) {
  const cols = [];
  arr.forEach((o) => Object.keys(o).forEach((k) => { if (!cols.includes(k)) cols.push(k); }));
  const head = `<tr>${cols.map((c) => `<th>${esc(humanize(c))}</th>`).join("")}</tr>`;
  const body = arr.map((o) =>
    `<tr>${cols.map((c) => `<td>${c in o ? fmtScalar(c, o[c]) : `<span class="pub-empty">—</span>`}</td>`).join("")}</tr>`
  ).join("");
  return `<div class="pub-table-wrap"><table class="pub-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}

function renderCards(arr, depth) {
  return `<div class="pub-arr">${arr.map((x, i) =>
    `<div class="pub-arr-item"><span class="pub-arr-idx">${i + 1}</span><div class="pub-arr-body">${renderValue("", x, depth + 1)}</div></div>`
  ).join("")}</div>`;
}

function renderValue(key, val, depth = 0) {
  if (val === null || val === undefined || val === "") return `<span class="pub-empty">—</span>`;

  if (Array.isArray(val)) {
    if (val.length === 0)   return `<span class="pub-empty">—</span>`;
    if (allPairs(val))      return renderPairsTable(val);
    if (allLinks(val))      return renderLinkList(val);
    if (allFlatObj(val) && val.length > 1) return renderObjTable(val);
    if (allPrim(val)) {
      const shortish = val.every((x) => typeof x === "number" || (typeof x === "string" && x.length <= 28));
      if (shortish) return `<div class="pub-chips">${val.map((x) => `<span class="pub-chip">${esc(fmtScalarText(key, x))}</span>`).join("")}</div>`;
      return `<ul class="pub-list">${val.map((x) => `<li>${fmtScalar(key, x)}</li>`).join("")}</ul>`;
    }
    return renderCards(val, depth);
  }

  if (isPlain(val)) {
    if (isLinkObj(val)) return renderLinkList([val]);
    return renderObject(val, depth + 1);
  }

  return fmtScalar(key, val);
}

function fmtScalarText(key, v) {
  if (typeof v === "number")  return fmtNum(key, v);
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}

function renderObject(obj, depth = 0) {
  if (!isPlain(obj)) return fmtScalar("", obj);
  const rows = Object.entries(obj).map(([k, v]) => {
    const block = (v && typeof v === "object");
    return `<div class="pub-row${block ? " pub-row-block" : ""}">
      <div class="pub-key">${esc(humanize(k))}</div>
      <div class="pub-field">${renderValue(k, v, depth)}</div>
    </div>`;
  });
  return `<div class="pub-obj${depth > 0 ? " pub-nested" : ""}">${rows.join("")}</div>`;
}

// Render one section object { number?, title?, …rest } as a numbered section.
function renderSection(sec, index) {
  if (!isPlain(sec)) {
    return `<section class="pub-section"><div class="pub-sec-body">${renderValue("", sec, 0)}</div></section>`;
  }
  const num   = sec.number != null ? String(sec.number) : String(index + 1);
  const title = sec.title || sec.heading || sec.name || `Section ${num}`;
  const rest  = Object.fromEntries(Object.entries(sec).filter(([k]) => !/^(number|title|heading|name)$/i.test(k)));
  const keys  = Object.keys(rest);
  // If the only remaining field is a single text/body string, render it clean.
  let body;
  if (keys.length === 1 && typeof rest[keys[0]] === "string") {
    body = fmtScalar(keys[0], rest[keys[0]]);
  } else {
    body = renderValue("", rest, 0);
  }
  return `<section class="pub-section">
    <div class="pub-sec-head"><span class="pub-sec-num">${esc(String(num).padStart(2, "0"))}</span><h2 class="pub-sec-title">${esc(title)}</h2></div>
    <div class="pub-sec-body">${body}</div>
  </section>`;
}

function gatherMeta(doc) {
  const m = {};
  for (const [k, v] of Object.entries(doc)) if (isPlain(v) && /meta(data)?$/i.test(k)) Object.assign(m, v);
  if (isPlain(doc.metadata)) Object.assign(m, doc.metadata);
  return m;
}

const firstStr = (...vals) => {
  for (const v of vals) if (typeof v === "string" && v.trim()) return v.trim();
  return null;
};

export function publicationCompleteHtml(doc, opts = {}) {
  if (!doc || typeof doc !== "object") return "";
  const mode = opts.mode === "preview" ? "preview" : "full";
  const meta = gatherMeta(doc);

  const title    = firstStr(meta.title, doc.title, "Research Publication");
  const subtitle = firstStr(meta.subtitle, doc.subtitle);
  const series   = firstStr(meta.series, doc.series, "CRIPFCnt — Research & Publications");
  const author   = firstStr(meta.founder, meta.author, doc.author, doc.founder, "Donald Mataranyika");
  const date     = firstStr(meta.assessment_date, meta.date, meta.publication_date, doc.assessment_date, doc.date);

  // Top-level fields already represented on the cover / handled specially.
  const skip = new Set([
    "_id", "__v", "id", "metadata", "meta", "report_metadata", "reportMetadata",
    "title", "subtitle", "series", "author", "founder", "assessment_date", "date",
    "abstract", "keywords", "access_notice", "sections", "revision_history",
    "raw", "previewRaw", "pdfUrl", "previewPdfUrl", "isPaid", "status",
    "slug", "price", "priceCents", "currency", "createdAt", "updatedAt"
  ]);

  // ── Body ───────────────────────────────────────────────────────────────────
  let body = "";
  if (Array.isArray(doc.sections) && doc.sections.length) {
    body = doc.sections.map((s, i) => renderSection(s, i)).join("");
  } else {
    const entries = Object.entries(doc).filter(([k, v]) => !skip.has(k) && v !== undefined && v !== null && v !== "");
    body = entries.map(([k, v], i) => renderSection({ number: i + 1, title: humanize(k), value: v }, i)).join("");
  }

  const abstract = firstStr(doc.abstract, meta.abstract);
  const keywords = Array.isArray(doc.keywords) ? doc.keywords : (Array.isArray(meta.keywords) ? meta.keywords : null);
  const notice   = firstStr(doc.access_notice, meta.access_notice);

  const lead = `
    ${abstract ? `<section class="pub-section pub-abstract">
      <div class="pub-sec-head"><span class="pub-sec-num">00</span><h2 class="pub-sec-title">Abstract</h2></div>
      <div class="pub-sec-body"><p class="pub-text">${esc(abstract)}</p></div>
    </section>` : ""}
    ${keywords && keywords.length ? `<div class="pub-keywords">${keywords.map((k) => `<span class="pub-chip pub-chip-gold">${esc(k)}</span>`).join("")}</div>` : ""}
  `;

  const revision = Array.isArray(doc.revision_history) && doc.revision_history.length
    ? `<section class="pub-section"><div class="pub-sec-head"><span class="pub-sec-num">RH</span><h2 class="pub-sec-title">Revision History</h2></div>
       <div class="pub-sec-body">${renderValue("revision_history", doc.revision_history, 0)}</div></section>`
    : "";

  const noticeBlock = (mode === "preview" && notice)
    ? `<section class="pub-section pub-locked">
         <div class="pub-lock-badge">🔒 Preview</div>
         <p class="pub-lock-text">${esc(notice)}</p>
       </section>`
    : "";

  return `${STYLE}<div class="pub-doc">
    <header class="pub-cover">
      <div class="pub-eyebrow">${esc(series)}</div>
      <h1 class="pub-cover-title">${esc(title)}</h1>
      ${subtitle ? `<div class="pub-cover-sub">${esc(subtitle)}</div>` : ""}
      <div class="pub-cover-rule"></div>
      <div class="pub-cover-meta">
        <span>${esc(author)}</span>${date ? `<span class="pub-dot">·</span><span>${esc(date)}</span>` : ""}
        ${mode === "preview" ? `<span class="pub-dot">·</span><span class="pub-tag">Preview</span>` : ""}
      </div>
    </header>
    ${lead}
    ${mode === "preview" ? noticeBlock : body + revision}
    <footer class="pub-foot">${esc(series)} · ${esc(author)} · This document preserves the full submitted content.</footer>
  </div>`;
}

const STYLE = `<style>
.pub-doc{
  --navy:#0F1C2E;--navy2:#1E3A5F;--gold:#B8943F;--gold2:#C9A961;--cream:#FBFAF7;
  --ln:#E8E6E0;--g400:#9AA2AD;--g500:#6B7280;--g700:#374151;--g900:#14202E;
  --serif:'Crimson Pro',Georgia,'Times New Roman',serif;--sans:'Inter',system-ui,sans-serif;
  font-family:var(--serif);color:var(--g900);background:var(--cream);
  max-width:880px;margin:0 auto;padding:0 clamp(16px,4vw,28px) 72px;
  -webkit-font-smoothing:antialiased;line-height:1.5;
}
.pub-doc *{box-sizing:border-box;min-width:0;}
.pub-doc p,.pub-doc li,.pub-doc .pub-val,.pub-doc .pub-key,.pub-doc td{overflow-wrap:anywhere;word-break:break-word;hyphens:auto;}
.pub-doc th{overflow-wrap:normal;word-break:keep-all;white-space:nowrap;}
.pub-cover{background:linear-gradient(140deg,var(--navy),var(--navy2));color:#fff;border-radius:18px;
  padding:clamp(32px,6vw,54px) clamp(24px,5vw,42px);margin:28px 0 24px;text-align:center;}
.pub-eyebrow{font-family:var(--sans);font-size:.7rem;letter-spacing:.16em;text-transform:uppercase;color:var(--gold2);margin-bottom:16px;font-weight:600;}
.pub-cover-title{font-size:clamp(1.8rem,5vw,2.6rem);line-height:1.1;font-weight:700;margin:0 0 10px;letter-spacing:-.01em;}
.pub-cover-sub{font-family:var(--sans);font-size:clamp(.95rem,2vw,1.12rem);opacity:.9;font-weight:400;font-style:italic;}
.pub-cover-rule{width:60px;height:3px;background:var(--gold);margin:22px auto 16px;border-radius:2px;}
.pub-cover-meta{font-family:var(--sans);font-size:.82rem;opacity:.82;letter-spacing:.02em;display:flex;gap:8px;justify-content:center;flex-wrap:wrap;align-items:center;}
.pub-dot{opacity:.5;}
.pub-tag{background:var(--gold);color:var(--navy);font-weight:700;padding:1px 8px;border-radius:20px;font-size:.72rem;letter-spacing:.04em;text-transform:uppercase;}
.pub-keywords{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 22px;}
.pub-chip{font-family:var(--sans);font-size:.76rem;background:#fff;border:1px solid var(--ln);color:var(--g700);padding:4px 11px;border-radius:20px;font-weight:500;}
.pub-chip-gold{background:#FBF6EA;border-color:#EADFC2;color:#8A6D23;}
.pub-section{background:#fff;border:1px solid var(--ln);border-radius:16px;
  padding:clamp(22px,3.5vw,32px);margin-bottom:18px;box-shadow:0 1px 2px rgba(15,28,46,.04);}
.pub-abstract{background:linear-gradient(180deg,#fff,#FCFBF8);}
.pub-sec-head{display:flex;align-items:baseline;gap:14px;border-bottom:1px solid var(--ln);padding-bottom:14px;margin-bottom:18px;}
.pub-sec-num{font-family:var(--sans);font-weight:800;color:var(--gold);font-size:.9rem;letter-spacing:.04em;flex:0 0 auto;}
.pub-sec-title{font-size:clamp(1.15rem,2.6vw,1.45rem);font-weight:700;margin:0;color:var(--navy);letter-spacing:-.01em;line-height:1.2;}
.pub-sec-body{font-size:1.02rem;}
.pub-obj{display:flex;flex-direction:column;}
.pub-row{display:grid;grid-template-columns:minmax(0,200px) minmax(0,1fr);gap:8px 24px;padding:11px 0;border-bottom:1px solid #F3F2EE;align-items:start;}
.pub-row:first-child{padding-top:0;}.pub-row:last-child{border-bottom:none;padding-bottom:0;}
.pub-row-block{grid-template-columns:1fr;gap:9px;}
.pub-key{font-family:var(--sans);font-size:.8rem;font-weight:600;color:var(--g500);line-height:1.4;padding-top:2px;}
.pub-row-block>.pub-key{color:var(--navy);font-size:.95rem;font-weight:700;}
.pub-field{font-size:1rem;line-height:1.55;}
.pub-val{font-weight:600;color:var(--g900);}
.pub-val-txt{font-weight:500;}
.pub-text{margin:0 0 10px;line-height:1.7;color:var(--g700);}.pub-text:last-child{margin-bottom:0;}
.pub-pre{font-family:var(--sans);font-size:.9rem;line-height:1.55;color:var(--g700);white-space:pre-wrap;background:#FAFAF8;border:1px solid var(--ln);border-radius:10px;padding:14px 16px;}
.pub-empty{color:var(--g400);}
.pub-list{margin:2px 0 0;padding-left:22px;line-height:1.7;}.pub-list li{margin-bottom:4px;}
.pub-chips{display:flex;flex-wrap:wrap;gap:6px;}
.pub-nested{border-left:2px solid var(--ln);padding-left:16px;margin-top:4px;}
.pub-arr{display:flex;flex-direction:column;gap:12px;margin-top:4px;}
.pub-arr-item{display:flex;gap:14px;background:#FAFAF8;border:1px solid var(--ln);border-radius:12px;padding:16px 18px;}
.pub-arr-idx{font-family:var(--sans);font-weight:800;color:var(--gold);font-size:.82rem;flex:0 0 auto;padding-top:2px;}
.pub-arr-body{flex:1 1 auto;min-width:0;}
.pub-arr .pub-row{grid-template-columns:minmax(0,160px) minmax(0,1fr);padding:7px 0;}
.pub-table-wrap{overflow-x:auto;margin-top:4px;}
.pub-table{border-collapse:collapse;width:100%;font-family:var(--sans);font-size:.88rem;}
.pub-table th{background:var(--navy);color:#fff;text-align:left;padding:9px 12px;font-weight:600;font-size:.78rem;letter-spacing:.02em;}
.pub-table td{padding:9px 12px;border-bottom:1px solid var(--ln);vertical-align:top;color:var(--g700);}
.pub-table tbody tr:nth-child(even){background:#FAFAF8;}
.pub-table-pairs td{border-bottom:1px solid #F3F2EE;}
.pub-td-k{font-weight:700;color:var(--navy);white-space:nowrap;width:1%;}
.pub-links{list-style:none;margin:2px 0 0;padding:0;display:flex;flex-direction:column;gap:8px;}
.pub-links li{padding-left:16px;position:relative;}
.pub-links li:before{content:"→";position:absolute;left:0;color:var(--gold);font-family:var(--sans);}
.pub-link{color:var(--navy2);text-decoration:underline;text-decoration-color:var(--gold2);font-family:var(--sans);font-size:.9rem;}
.pub-link-sub{margin-top:2px;}
.pub-link-meta{font-family:var(--sans);font-size:.74rem;color:var(--g500);margin-right:10px;}
.pub-locked{text-align:center;background:linear-gradient(160deg,#fff,#FBF6EA);border-color:#EADFC2;}
.pub-lock-badge{font-family:var(--sans);font-size:.72rem;letter-spacing:.14em;text-transform:uppercase;color:#8A6D23;font-weight:700;margin-bottom:10px;}
.pub-lock-text{font-size:1.05rem;color:var(--g700);margin:0;line-height:1.6;}
.pub-foot{font-family:var(--sans);font-size:.72rem;color:var(--g500);text-align:center;margin-top:26px;padding-top:18px;border-top:1px solid var(--ln);line-height:1.6;}
@media(max-width:620px){.pub-row,.pub-arr .pub-row{grid-template-columns:1fr;gap:3px;}.pub-key{padding-top:0;}}
@media print{.pub-doc{background:#fff;}.pub-section{page-break-inside:avoid;box-shadow:none;}.pub-cover{page-break-after:avoid;}.pub-table th{-webkit-print-color-adjust:exact;print-color-adjust:exact;}}
</style>`;

export default publicationCompleteHtml;
