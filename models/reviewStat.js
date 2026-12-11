// models/reviewStat.js
// The star rating a profile already had BEFORE written reviews existed
// (old order / biker-job ratings kept only as an average). Saved once, the
// first time a review is written for that profile, so recalculating the
// average from Review documents never wipes the old ratings.
import mongoose from "mongoose";

const ReviewStatSchema = new mongoose.Schema({
  targetType:  { type: String, enum: ["supplier", "school"], required: true },
  targetId:    { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
  legacyCount: { type: Number, default: 0 },
  legacySum:   { type: Number, default: 0 },
  // last recalculation (for reporting)
  count:  { type: Number, default: 0 },
  avg:    { type: Number, default: 0 },
  dist:   { type: mongoose.Schema.Types.Mixed, default: {} }   // { "5": 10, "4": 2, ... } written reviews only
}, { timestamps: true, minimize: false });

export default mongoose.models.ReviewStat || mongoose.model("ReviewStat", ReviewStatSchema);
