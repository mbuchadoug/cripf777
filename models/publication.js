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
  series:   { type: String, default: "CRIPFCnt- Research & Publications" },
  author:   { type: String, default: "Donald Mataranyika" },

  // URL identity- unique, used for /research/:slug
  slug: { type: String, required: true, unique: true, index: true },

  assessmentDate: String,        // free-form display date
  keywords:       [String],
  abstract:       String,        // public teaser text (list + preview + card)
  accessNotice:   String,        // e.g. "Full research requires paid access."
  coverImage:     String,        // optional cover image URL

  // Which AI produced / channelled the assessment- highlighted on the cards,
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

// Convenience: display price in dollars
PublicationSchema.virtual("displayPrice").get(function () {
  return Math.round((this.priceCents || 999)) / 100;
});

export default mongoose.model("Publication", PublicationSchema);
