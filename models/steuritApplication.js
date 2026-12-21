// models/steuritApplication.js
// A St Eurit website application that must be PAID (Paynow/Stripe) before the
// school is notified. Holds the full form payload until payment clears.
import mongoose from "mongoose";

const SteuritApplicationSchema = new mongoose.Schema({
  reference:   { type: String, required: true, unique: true, index: true }, // SAP-...
  status:      { type: String, enum: ["pending", "paid", "failed", "cancelled"], default: "pending", index: true },
  notified:    { type: Boolean, default: false }, // school notified + emails sent (once)
  amount:      { type: Number, default: 0 },

  studentName: String,
  grade:       String,
  parentName:  String,
  parentPhone: String,   // normalised 2637........
  parentEmail: String,

  data:        { type: mongoose.Schema.Types.Mixed, default: {} }, // full extractData()

  method:      String,   // ecocash | card
  pollUrl:     String,   // Paynow poll URL
  stripeSessionId: String,
  schoolId:    mongoose.Schema.Types.ObjectId,
  paidAt:      Date,
  meta:        { type: mongoose.Schema.Types.Mixed, default: {} },
}, { timestamps: true });

export default mongoose.models.SteuritApplication
  || mongoose.model("SteuritApplication", SteuritApplicationSchema);