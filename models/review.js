// models/review.js
// ─── Customer reviews for sellers, service providers, tutors, bikers and schools ──
//
// One review per person per profile (writing again updates it). Reviews that
// come from a finished order or biker job are separate (refKey "order:<id>" /
// "job:<id>") and marked verified.
//
// status "hidden" = reversed by a ZimQuote admin: not shown and not counted.
// The profile's rating / reviewCount are recalculated from these documents
// (plus the pre-review baseline kept in ReviewStat) - see services/reviews.js.
import mongoose from "mongoose";

const ReviewSchema = new mongoose.Schema({
  targetType:  { type: String, enum: ["supplier", "school"], required: true },   // which collection
  targetKind:  { type: String, default: "" },        // product / service / hospitality / tutor / biker / school
  targetId:    { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  targetName:  { type: String, default: "" },

  reviewerPhone: { type: String, required: true, index: true },
  reviewerName:  { type: String, default: "" },

  rating:   { type: Number, min: 1, max: 5, required: true },
  comment:  { type: String, default: "", maxlength: 600 },

  refKey:   { type: String, default: "profile" },     // "profile" | "order:<id>" | "job:<id>"
  source:   { type: String, default: "profile" },     // profile | smart_link | review_link | order | job
  verified: { type: Boolean, default: false },        // came from a real order / job

  status:     { type: String, enum: ["visible", "hidden"], default: "visible", index: true },
  hiddenBy:   { type: String, default: "" },
  hiddenAt:   { type: Date, default: null },
  hideReason: { type: String, default: "" },

  ownerNotifiedAt: { type: Date, default: null },
  adminNotifiedAt: { type: Date, default: null },
  editedAt:        { type: Date, default: null }
}, { timestamps: true });

ReviewSchema.index({ targetId: 1, reviewerPhone: 1, refKey: 1 }, { unique: true });
ReviewSchema.index({ targetId: 1, status: 1, createdAt: -1 });
ReviewSchema.index({ createdAt: -1 });

export default mongoose.models.Review || mongoose.model("Review", ReviewSchema);
