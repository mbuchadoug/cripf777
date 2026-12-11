// utils/publicationImportNormalizer.js
// ─────────────────────────────────────────────────────────────────────────────
// FLEXIBLE PUBLICATION IMPORT NORMALIZER
//
// Accepts a research / publication in ANY shape (object or pasted JSON/text) and
// derives the fields the Publication model needs — WITHOUT dropping anything and
// WITHOUT ever rejecting a readable document.
//
// Mirrors the proven SCOI normalizer design:
//   1. NON-DESTRUCTIVE  — never overwrites a field that is already present.
//   2. FULL FIDELITY    — the complete original is preserved verbatim in `raw`
//                         (and preview in `previewRaw`); the generic renderer
//                         (publicationCompleteHtml) displays those.
//   3. NEVER SKIP       — title, slug and price are ALWAYS produced.
//
// Price rule (per spec): metadata.price (dollars) → cents; if null/absent the
// default DEFAULT_PRICE_CENTS ($9.99) is used.
//
// No external dependencies.
// ─────────────────────────────────────────────────────────────────────────────

export const DEFAULT_PRICE_CENTS = 999; // $9.99

function clone(o) {
  try { if (typeof structuredClone === "function") return structuredClone(o); } catch {}
  return JSON.parse(JSON.stringify(o));
}
const isPlain = (v) => v && typeof v === "object" && !Array.isArray(v);
const firstStr = (...vals) => { for (const v of vals) if (typeof v === "string" && v.trim()) return v.trim(); return null; };

function gatherMeta(obj) {
  const m = {};
  for (const [k, v] of Object.entries(obj)) if (isPlain(v) && /meta(data)?$/i.test(k)) Object.assign(m, v);
  if (isPlain(obj.metadata)) Object.assign(m, obj.metadata);
  return m;
}

export function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90) || ("publication-" + Date.now().toString(36));
}

/** Price in CENTS from any known location; DEFAULT when absent/null/invalid. */
function derivePriceCents(src, meta) {
  const cand = [
    meta.price_cents, src.price_cents,
    meta.priceCents, src.priceCents,
  ];
  for (const c of cand) if (Number.isInteger(c) && c > 0) return c;

  // dollar amounts (e.g. metadata.price = 9.99)
  const dollars = [meta.price, src.price, meta.priceUSD, src.priceUSD, meta.amount, src.amount];
  for (const d of dollars) {
    const n = Number(d);
    if (Number.isFinite(n) && n > 0) return Math.round(n * 100);
  }
  return DEFAULT_PRICE_CENTS;
}

/**
 * normalizePublication(input, { previewInput })
 *   input         : the FULL (paid) document — object, or JSON/plain-text string
 *   previewInput  : OPTIONAL preview document — object or JSON/plain-text string
 *
 * returns { record, raw, previewRaw, priceCents, warnings[] }
 *   record: fields to set on the Publication model
 */
export function normalizePublication(input, { previewInput } = {}) {
  const warnings = [];

  // ── Coerce strings ──────────────────────────────────────────────────────────
  const parse = (val, label) => {
    if (val == null) return null;
    if (typeof val === "object") return val;
    const text = String(val).trim();
    if (!text) return null;
    try { return JSON.parse(text); }
    catch {
      warnings.push(`${label} was not valid JSON — imported as plain text.`);
      const firstLine = (text.split("\n").find((l) => l.trim()) || "Imported Publication").trim();
      return { metadata: { title: firstLine.slice(0, 160) }, body: text };
    }
  };

  const full    = parse(input, "Full document");
  const preview = previewInput != null ? parse(previewInput, "Preview document") : null;

  if (!isPlain(full)) throw new Error("Unsupported import payload (expected an object or JSON/text).");

  const raw        = clone(full);
  const previewRaw = preview ? clone(preview) : null;

  // Prefer the FULL document's metadata; fall back to the preview's.
  const metaFull = gatherMeta(full);
  const metaPrev = preview ? gatherMeta(preview) : {};
  const meta = { ...metaPrev, ...metaFull };

  const record = {};

  // ── title ──────────────────────────────────────────────────────────────────
  record.title = firstStr(meta.title, full.title, preview && preview.title,
    full.name, "Untitled Research Publication");

  record.subtitle = firstStr(meta.subtitle, full.subtitle) || undefined;
  record.series   = firstStr(meta.series, full.series) || "CRIPFCnt — Research & Publications";
  record.author   = firstStr(meta.founder, meta.author, full.author, full.founder) || "Donald Mataranyika";

  // ── slug ─────────────────────────────────────────────────────────────────────
  record.slug = firstStr(meta.suggested_slug, meta.slug, full.slug) || slugify(record.title);
  record.slug = slugify(record.slug);

  // ── date ─────────────────────────────────────────────────────────────────────
  record.assessmentDate = firstStr(meta.assessment_date, meta.date, meta.publication_date,
    full.assessment_date, full.date) || undefined;

  // ── keywords ──────────────────────────────────────────────────────────────────
  const kw = (Array.isArray(full.keywords) && full.keywords) ||
             (preview && Array.isArray(preview.keywords) && preview.keywords) ||
             (Array.isArray(meta.keywords) && meta.keywords) || [];
  record.keywords = kw.map(String).filter(Boolean);

  // ── abstract / summary (list + card display) ──────────────────────────────────
  record.abstract = firstStr(preview && preview.abstract, full.abstract, meta.abstract,
    Array.isArray(full.sections) && full.sections[0] && full.sections[0].text) || undefined;

  record.accessNotice = firstStr(preview && preview.access_notice, full.access_notice, meta.access_notice) || undefined;

  // ── price ──────────────────────────────────────────────────────────────────────
  const priceCents = derivePriceCents(full, meta);
  record.priceCents = priceCents;
  record.currency = firstStr(meta.currency, full.currency) || "usd";
  warnings.push(`Price set to $${(priceCents / 100).toFixed(2)}${meta.price == null ? " (default — none supplied)" : ""}.`);

  // ── status (never auto-publish) ──────────────────────────────────────────────
  record.status = "draft";
  record.raw = raw;
  record.previewRaw = previewRaw;

  if (!preview) warnings.push("No preview document supplied — an auto-preview (cover + abstract + keywords) will be shown publicly.");
  if (Array.isArray(full.sections)) warnings.push(`${full.sections.length} section(s) preserved via raw.`);

  return { record, raw, previewRaw, priceCents, warnings };
}

export default normalizePublication;
