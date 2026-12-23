// models/truckOwner.js
// ─── A truck / van owner listed with ZimQuote (services/truckOwners.js) ─────────
// Own collection - nothing in sellers / bikers / schools reads it.
//   status   draft     signing up on WhatsApp (photos not all in yet)
//            pending   photos + ID in, waiting for admin approval
//            approved  admin checked ID + truck + reg number
//            rejected  admin asked for new photos (rejectReason)
//            suspended admin stopped them
//   paidUntil   $10/month or $100/year via EcoCash (or admin "paid cash")
// A truck gets jobs (admin assigns them on the Jobs Desk) when approved AND paid.
import mongoose from "mongoose";

const FileSchema = new mongoose.Schema({
  kind: { type: String, default: "truck" },     // truck | id | extra
  name: { type: String, default: "" },          // file name in the private trucks folder
  mime: { type: String, default: "" },
  size: { type: Number, default: 0 },
  at:   { type: Date, default: Date.now }
}, { _id: false });

const PaymentSchema = new mongoose.Schema({
  ref:     { type: String, default: "" },        // ZQT-…
  plan:    { type: String, default: "monthly" },
  amount:  { type: Number, default: 0 },
  number:  { type: String, default: "" },
  pollUrl: { type: String, default: "" },
  method:  { type: String, default: "ecocash" }, // ecocash | cash
  status:  { type: String, default: "pending" }, // pending | paid | failed
  by:      { type: String, default: "" },
  at:      { type: Date, default: Date.now },
  paidAt:  { type: Date, default: null }
}, { _id: false });

const TruckOwnerSchema = new mongoose.Schema({
  phone:       { type: String, required: true, unique: true, index: true },   // 2637…
  name:        { type: String, default: "" },        // full name as on the National ID
  company:     { type: String, default: "" },
  city:        { type: String, default: "", index: true },
  areas:       { type: String, default: "" },
  vehicle:     { type: String, default: "", index: true },   // services/truckTypes.js code
  vehicleText: { type: String, default: "" },        // what they typed if not a standard size
  regNumber:   { type: String, default: "", index: true },
  makeModel:   { type: String, default: "" },
  files:       { type: [FileSchema], default: [] },
  status:      { type: String, enum: ["draft", "pending", "approved", "rejected", "suspended"], default: "draft", index: true },
  rejectReason:{ type: String, default: "" },
  reviewedAt:  { type: Date, default: null },
  reviewedBy:  { type: String, default: "" },
  plan:        { type: String, default: "" },
  paidUntil:   { type: Date, default: null, index: true },
  payments:    { type: [PaymentSchema], default: [] },
  jobsDone:    { type: Number, default: 0 },
  adminNote:   { type: String, default: "" },
  source:      { type: String, default: "whatsapp" }, // whatsapp | admin
  lastSeenAt:  { type: Date, default: null }
}, { timestamps: true });

TruckOwnerSchema.index({ status: 1, paidUntil: -1 });

export default mongoose.models.TruckOwner || mongoose.model("TruckOwner", TruckOwnerSchema);
