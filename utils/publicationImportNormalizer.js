// utils/publicationImportNormalizer.js
// ─────────────────────────────────────────────────────────────────────────────
// FLEXIBLE PUBLICATION IMPORT NORMALIZER  (v3 - template-agnostic)
//
// Accepts a research / publication in ANY shape (object or pasted JSON/text) and
// derives the fields the Publication model needs - WITHOUT dropping anything and
// WITHOUT ever rejecting a readable document.
//
// v3 adds, for the evolving CRIPFCnt templates:
//   • Price read from MANY locations: metadata.price, suggested_price_usd,
//     pricing.launch / launch_price / individual / standard_price, priceCents…
//     (launch/lowest single-reader tier wins). Any tier table is preserved.
//   • Metadata merged from top-level + metadata + publication{} + public_preview{}.
//   • AI SOURCE CHANNEL captured (assessment_channel / research_contributors):
//     e.g. "Google AI", "ChatGPT", "Google AI (Gemini) & OpenAI ChatGPT".
//   • A PREVIEW is ALWAYS produced. If no preview file is supplied, a clean
//     default preview is built from the full document: cover meta + headline +
//     abstract + keywords + access notice + a "What's inside" contents teaser
//     (from table_of_contents / sections / scoreboard-style section keys).
//
// Non-destructive: the full original is preserved verbatim in `raw`; the preview
// (supplied or generated) in `previewRaw`. No external dependencies.
// ─────────────────────────────────────────────────────────────────────────────

export const DEFAULT_PRICE_CENTS = 999; // $9.99

function clone(o) {
  try { if (typeof structuredClone === "function") return structuredClone(o); } catch {}
  return JSON.parse(JSON.stringify(o));
}
const isPlain = (v) => v && typeof v === "object" && !Array.isArray(v);
const firstStr = (...vals) => { for (const v of vals) if (typeof v === "string" && v.trim()) return v.trim(); return null; };

// Merge every place metadata can hide, in priority order (earlier wins).
function mergedMeta(obj) {
  const m = {};
  const sources = [];
  if (isPlain(obj.public_preview)) sources.push(obj.public_preview);
  if (isPlain(obj.publication))    sources.push(obj.publication);
  for (const [k, v] of Object.entries(obj)) if (isPlain(v) && /meta(data)?$/i.test(k)) sources.push(v);
  if (isPlain(obj.metadata))       sources.push(obj.metadata);
  sources.push(obj); // top-level last so explicit nested blocks win? No - we want
  // top-level title etc. to be available but not override nested; so fold with
  // "first non-empty" semantics instead:
  for (const src of sources) for (const [k, v] of Object.entries(src)) {
    if (m[k] === undefined && v !== undefined && v !== null && v !== "") m[k] = v;
  }
  return m;
}

export function slugify(str) {
  return String(str || "")
    .toLowerCase().replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, 90) || ("publication-" + Date.now().toString(36));
}

// Price in CENTS from any known location; DEFAULT when absent/null/invalid.
// Returns { cents, tiers|null, note }.
function derivePrice(src, meta) {
  // explicit cents
  for (const c of [meta.price_cents, src.price_cents, meta.priceCents, src.priceCents])
    if (Number.isInteger(c) && c > 0) return { cents: c, tiers: null, note: "explicit cents" };

  // a pricing / price tier table
  const pricing = isPlain(src.pricing) ? src.pricing : (isPlain(meta.pricing) ? meta.pricing : null);
  if (pricing) {
    const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
    // prefer a launch / single-reader price, else the smallest positive number
    const launch = num(pricing.launch) ?? num(pricing.launch_price) ?? num(pricing.individual)
                 ?? num(pricing.standard) ?? num(pricing.standard_price);
    let chosen = launch;
    if (chosen == null) {
      const nums = Object.values(pricing).map(num).filter((x) => x != null);
      if (nums.length) chosen = Math.min(...nums);
    }
    if (chosen != null) return { cents: Math.round(chosen * 100), tiers: clone(pricing), note: "pricing table (launch/lowest)" };
  }

  // single dollar fields
  const dollars = [meta.suggested_price_usd, src.suggested_price_usd, meta.price, src.price,
    meta.launch_price, meta.priceUSD, src.priceUSD, meta.amount, src.amount];
  for (const d of dollars) {
    const n = Number(d);
    if (Number.isFinite(n) && n > 0) return { cents: Math.round(n * 100), tiers: null, note: "single price field" };
  }
  return { cents: DEFAULT_PRICE_CENTS, tiers: null, note: "default" };
}

// AI source channel, nicely worded.
function deriveChannel(obj, meta) {
  const ch = firstStr(meta.assessment_channel, obj.assessment_channel,
    isPlain(obj.publication) && obj.publication.assessment_channel);
  if (ch) return ch.trim();
  const contrib = obj.research_contributors || meta.research_contributors;
  if (Array.isArray(contrib) && contrib.length) return contrib.join(" & ");
  return null;
}

// Build a "What's inside" contents teaser from whatever structure exists.
function deriveContents(obj) {
  const src = (Array.isArray(obj.table_of_contents) && obj.table_of_contents)
           || (Array.isArray(obj.sections) && obj.sections) || null;
  if (src) {
    return src.map((s, i) => ({
      number: s.number ?? s.section ?? (i + 1),
      title:  s.title || s.heading || s.name || `Section ${i + 1}`,
      access: s.access || null,
    })).filter((s) => s.title);
  }
  // scoreboard-style docs: list their top-level analytical blocks as contents
  const skip = new Set(["publication", "public_preview", "metadata", "meta", "paywall", "pricing",
    "schema_version", "publication_id", "publication_type", "edition", "status", "title", "subtitle",
    "series", "author", "abstract", "keywords", "access", "currency", "volume", "version"]);
  const blocks = Object.keys(obj).filter((k) => !skip.has(k) && obj[k] && typeof obj[k] === "object");
  if (blocks.length) return blocks.map((k, i) => ({ number: i + 1, title: humanize(k), access: "paid" }));
  return [];
}

function humanize(key) {
  return String(key).replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * normalizePublication(input, { previewInput })
 *   input         : FULL (paid) document - object or JSON/text string
 *   previewInput  : OPTIONAL preview - object or JSON/text string
 * returns { record, raw, previewRaw, priceCents, priceTiers, sourceChannel, warnings[] }
 */
export function normalizePublication(input, { previewInput } = {}) {
  const warnings = [];

  const parse = (val, label) => {
    if (val == null) return null;
    if (typeof val === "object") return val;
    const text = String(val).trim();
    if (!text) return null;
    try { return JSON.parse(text); }
    catch {
      warnings.push(`${label} was not valid JSON - imported as plain text.`);
      const firstLine = (text.split("\n").find((l) => l.trim()) || "Imported Publication").trim();
      return { metadata: { title: firstLine.slice(0, 160) }, body: text };
    }
  };

  const full    = parse(input, "Full document");
  const preview = previewInput != null ? parse(previewInput, "Preview document") : null;
  if (!isPlain(full)) throw new Error("Unsupported import payload (expected an object or JSON/text).");

  const raw  = clone(full);
  const meta = mergedMeta(full);

  const record = {};
  record.title    = firstStr(meta.title, full.title, preview && preview.title, full.name, "Untitled Research Publication");
  record.subtitle = firstStr(meta.subtitle, full.subtitle) || undefined;
  record.series   = firstStr(meta.series, full.series) || "CRIPFCnt - Research & Publications";
  record.author   = firstStr(meta.founder, meta.author, (isPlain(meta.author) ? meta.author.name : null), full.author, "Donald Mataranyika");

  record.slug = slugify(firstStr(meta.suggested_slug, meta.slug, full.slug) || record.title);

  record.assessmentDate = firstStr(meta.assessment_date, meta.publication_date, meta.date,
    meta.source_assessment_date, full.publication_date) || undefined;

  const kw = (Array.isArray(meta.keywords) && meta.keywords) || [];
  record.keywords = kw.map(String).filter(Boolean);

  record.abstract = firstStr(preview && preview.abstract, meta.abstract, full.abstract,
    Array.isArray(full.sections) && full.sections[0] && full.sections[0].text) || undefined;

  record.headline = firstStr(meta.headline, meta.headline_result) || undefined;

  record.accessNotice = firstStr(meta.access_notice, meta.validation_notice, meta.price_status) || undefined;

  // ── AI source channel (fall back to the preview file when the full report
  //    doesn't name one - e.g. full-text file + manifest preview) ──────────────
  record.sourceChannel = deriveChannel(full, meta)
    || (preview && deriveChannel(preview, mergedMeta(preview)))
    || undefined;

  // ── price ────────────────────────────────────────────────────────────────────
  const priced = derivePrice(full, meta);
  record.priceCents = priced.cents;
  record.priceTiers = priced.tiers || undefined;
  record.currency = firstStr(meta.currency, full.currency) || "usd";

  // ── status (never auto-publish) ──────────────────────────────────────────────
  record.status = "draft";
  record.raw = raw;

  // ── preview: supplied, or a generated default ────────────────────────────────
  if (preview) {
    record.previewRaw = clone(preview);
    warnings.push("Preview file supplied - used as-is.");
  } else {
    record.previewRaw = buildDefaultPreview(full, meta, record);
    warnings.push("No preview file - a default preview was generated (cover + abstract + keywords + contents teaser).");
  }

  // ── human-readable summary for the admin ─────────────────────────────────────
  warnings.unshift(`Price: $${(priced.cents / 100).toFixed(2)}${priced.tiers ? " (launch tier; full tiers preserved)" : priced.note === "default" ? " (default - none found)" : ""}.`);
  if (record.sourceChannel) warnings.push(`Source channel: ${record.sourceChannel}.`);
  if (Array.isArray(full.sections)) warnings.push(`${full.sections.length} section(s) preserved.`);

  return {
    record, raw, previewRaw: record.previewRaw,
    priceCents: record.priceCents, priceTiers: record.priceTiers,
    sourceChannel: record.sourceChannel, warnings,
  };
}

// Build a clean, professional default preview object from the full document.
function buildDefaultPreview(full, meta, record) {
  // If the full doc embeds its own public_preview block, prefer that content.
  const pp = isPlain(full.public_preview) ? full.public_preview : {};
  const abstract = firstStr(pp.abstract, record.abstract, meta.abstract);
  const keywords = (Array.isArray(pp.keywords) && pp.keywords)
                || (Array.isArray(meta.keywords) && meta.keywords) || record.keywords || [];
  const headline = firstStr(pp.headline, record.headline, meta.headline_result);
  const notice   = firstStr(pp.validation_notice, record.accessNotice,
    "Full research - including all sections, scorecards and references - requires a one-time purchase.");

  const preview = {
    metadata: {
      title:    record.title,
      subtitle: record.subtitle,
      series:   record.series,
      founder:  record.author,
      assessment_date: record.assessmentDate,
      assessment_channel: record.sourceChannel,
      access: "paid",
    },
    _generated_preview: true,
  };
  if (headline) preview.headline = headline;
  if (abstract) preview.abstract = abstract;
  if (keywords.length) preview.keywords = keywords;
  // highlight research figures if present
  if (isPlain(pp.research_highlights)) preview.research_highlights = pp.research_highlights;
  const contents = deriveContents(full);
  if (contents.length) preview.contents = contents;
  preview.access_notice = notice;
  return preview;
}

export default normalizePublication;
