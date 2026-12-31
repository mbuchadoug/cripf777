// models/publication.js
// ─────────────────────────────────────────────────────────────────────────────
// Publication / Research report. Completely separate from the SCOI models and
// collections, so nothing in the SCOI subsystem is affected.
//
// Flexible by design: the full paid document is stored verbatim in `raw`
// (Mixed) and the public teaser in `previewRaw` (Mixed). The generic renderer
// (utils/publicationCompleteHtml.js) displays ANY structure, so the JSON
// template can change between publications without a schema migration.
// ─────────────────────────────────────────────────────────────────────────────
import mongoose from "mongoose";

const PublicationSchema = new mongoose.Schema({
  kind: { type: String, default: "research", immutable: true }, // marks the content type

  // ── Display identity (shown on cards, cover, PDF filename, Stripe product) ──
  title:    { type: String, required: true },
  subtitle: String,
  series:   { type: String, default: "CRIPFCnt - Research & Publications" },
  author:   { type: String, default: "Donald Mataranyika" },

  // URL identity - unique, used for /research/:slug
  slug: { type: String, required: true, unique: true, index: true },

  assessmentDate: String,        // free-form display date
  keywords:       [String],
  abstract:       String,        // public teaser text (list + preview + card)
  accessNotice:   String,        // e.g. "Full research requires paid access."
  coverImage:     String,        // optional cover image URL

  // Which AI produced / channelled the assessment - highlighted on the cards,
  // preview, cover and PDF (e.g. "Google AI", "ChatGPT", "Google AI & ChatGPT").
  sourceChannel:  String,
  headline:       String,        // optional one-line headline result
  priceTiers:     mongoose.Schema.Types.Mixed,  // optional tier table (launch/individual/institution…)

  // ── Commercials ─────────────────────────────────────────────────────────────
  priceCents: { type: Number, default: 999 },   // $9.99
  currency:   { type: String, default: "usd" },

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  // draft   = admin only
  // published = visible on /research + homepage feed
  status: { type: String, enum: ["draft", "published"], default: "draft", index: true },

  // ── Catalog sequence ────────────────────────────────────────────────────────
  // A unique, ordered running number across PUBLISHED publications (No. 01, 02…),
  // assigned in upload order. Back-filled automatically by ensureSeq(); a new
  // publication gets the next number when it is published. Admin can override it.
  seq: { type: Number, index: true, default: null },

  // ── Study Textbook numbering (the AUTHOR'S module number — NOT the catalog seq) ──
  // textbookNo: the "Study Textbook No. X" the author gave the publication, parsed
  //   from `series` on import; several chapters legitimately share one number;
  //   null when the publication has no study-textbook number at all.
  // chapterNo: the chapter/part within that textbook, auto-assigned in upload order
  //   so repeats show as "No. 06 · Ch 1", "· Ch 2". Both are admin-editable.
  // tbResolved: internal flag — true once textbookNo has been parsed from series.
  textbookNo: { type: Number, default: null, index: true },
  chapterNo:  { type: Number, default: null },
  tbResolved: { type: Boolean, default: false },

  // ── Generated artifacts ─────────────────────────────────────────────────────
  pdfUrl:        String,   // full report PDF (served from /docs/publications/…)
  previewPdfUrl: String,   // optional preview PDF

  // ── Full-fidelity payloads (Mixed = ANY shape preserved) ─────────────────────
  raw:        mongoose.Schema.Types.Mixed,   // full paid document
  previewRaw: mongoose.Schema.Types.Mixed,   // public preview document (optional)

  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
}, {
  collection: "publications"
});

PublicationSchema.pre("save", function (next) { this.updatedAt = new Date(); next(); });

// ── ensureSeq() ───────────────────────────────────────────────────────────────
// Assigns a running catalog number to any PUBLISHED publication that doesn't
// have one yet, in upload order (oldest createdAt = lowest number), continuing
// after the current highest number. Idempotent and cheap: when nothing is
// missing it runs a single query and returns 0. Safe to call before any listing.
PublicationSchema.statics.ensureSeq = async function () {
  const missing = await this.find({
    status: "published",
    $or: [{ seq: { $exists: false } }, { seq: null }]
  }).sort({ createdAt: 1, _id: 1 }).select("_id").lean();
  if (!missing.length) return 0;

  const top = await this.findOne({ seq: { $ne: null } }).sort({ seq: -1 }).select("seq").lean();
  let n = (top && Number.isFinite(top.seq)) ? top.seq : 0;
  for (const d of missing) { n += 1; await this.updateOne({ _id: d._id }, { $set: { seq: n } }); }
  return missing.length;
};

// Parse a "Study Textbook No. 06" style number out of a series string.
export function parseTextbookNo(series) {
  const m = String(series || "").match(/No\.?\s*0*(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

// ── ensureTextbookMeta() ──────────────────────────────────────────────────────
// (1) Resolves each publication's textbookNo from its series (once), and
// (2) auto-assigns a chapterNo within each textbook, in upload order, so chapters
// of the same textbook are disambiguated ("No. 06 · Ch 1", "· Ch 2"). Idempotent
// and cheap — it only fills values that are still missing, so admin edits stick.
PublicationSchema.statics.ensureTextbookMeta = async function () {
  // 1. Resolve textbookNo from series for anything not yet resolved.
  const unresolved = await this.find({
    $or: [{ tbResolved: { $exists: false } }, { tbResolved: false }]
  }).select("_id series").lean();
  for (const d of unresolved) {
    await this.updateOne({ _id: d._id }, { $set: { textbookNo: parseTextbookNo(d.series), tbResolved: true } });
  }

  // 2. Assign chapter numbers within each textbook (published, upload order),
  //    continuing after any chapter already set in that textbook.
  const numbered = await this.find({ status: "published", textbookNo: { $ne: null } })
    .sort({ createdAt: 1, _id: 1 }).select("_id textbookNo chapterNo").lean();
  const maxByTb = {};
  for (const d of numbered) if (Number.isFinite(d.chapterNo)) maxByTb[d.textbookNo] = Math.max(maxByTb[d.textbookNo] || 0, d.chapterNo);
  for (const d of numbered) {
    if (!Number.isFinite(d.chapterNo)) {
      const next = (maxByTb[d.textbookNo] || 0) + 1;
      maxByTb[d.textbookNo] = next;
      await this.updateOne({ _id: d._id }, { $set: { chapterNo: next } });
    }
  }
};

// Convenience: display price in dollars
PublicationSchema.virtual("displayPrice").get(function () {
  return Math.round((this.priceCents || 999)) / 100;
});

export default mongoose.model("Publication", PublicationSchema);