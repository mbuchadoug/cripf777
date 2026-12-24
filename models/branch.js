// models/branch.js
// ─────────────────────────────────────────────────────────────────────────────
// A business branch / shop location (every business has at least one:
// "Main Branch", isDefault: true - see services/ensureDefaultBranch.js).
//
// FIX 2026-12-24: this file had been overwritten with a copy of the BikerJob
// model, so every Branch.create() went into the "bikerjobs" collection and
// failed with "E11000 duplicate key ... bikerjobs index: reference_1
// dup key: { reference: null }" - which broke tutor / supplier / business
// registration. Run scripts/fixBranchModel.mjs once to move the branches that
// were saved in "bikerjobs" back into "branches".
//
// strict:false so fields written by older code are never silently dropped.
// ─────────────────────────────────────────────────────────────────────────────
import mongoose from "mongoose";

const BranchSchema = new mongoose.Schema({
  businessId: { type: mongoose.Schema.Types.ObjectId, ref: "Business", required: true, index: true },
  name:       { type: String, default: "Main Branch", trim: true },
  location:   { type: String, default: "" },
  address:    { type: String, default: "" },
  city:       { type: String, default: "" },
  phone:      { type: String, default: "" },
  isDefault:  { type: Boolean, default: false },
  active:     { type: Boolean, default: true }
}, { timestamps: true, strict: false, collection: "branches" });

BranchSchema.index({ businessId: 1, isDefault: 1 });

export default mongoose.models.Branch || mongoose.model("Branch", BranchSchema);
