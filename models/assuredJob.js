// models/assuredJob.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote Assured - one customer request handled end-to-end by ZimQuote:
//   customer asks → admin sets the price → customer pays (EcoCash / card)
//   → admin assigns a partner (platform or outside) → done → rated.
//
// kinds:   delivery | plumbing | electrical | family (groceries / errands for family)
// status:  new → priced → paid → assigned → done
//          cancelled (customer / admin, before paying) · declined (we can't do it)
//          refunded (paid, then money returned)
// strict:false so new fields never get dropped.
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";

const HistorySchema = new mongoose.Schema({
  at:    { type: Date, default: Date.now },
  by:    { type: String, default: "" },   // customer | admin | partner | system
  event: { type: String, default: "" },
  note:  { type: String, default: "" }
}, { _id: false });

// Photos / documents the customer sent (files are kept privately on the server,
// shown on /zq-admin/jobs/:id and forwarded to admins on WhatsApp)
const MediaSchema = new mongoose.Schema({
  name:     { type: String, default: "" },    // stored file name (private/assured/<name>)
  mime:     { type: String, default: "" },
  size:     { type: Number, default: 0 },
  image:    { type: Boolean, default: false },
  original: { type: String, default: "" },    // customer's file name
  caption:  { type: String, default: "" },
  from:     { type: String, default: "customer" },
  at:       { type: Date, default: Date.now }
}, { _id: false });

// Conversation between ZimQuote and the customer about this job
const MessageSchema = new mongoose.Schema({
  at:    { type: Date, default: Date.now },
  from:  { type: String, default: "customer" },   // customer | admin
  by:    { type: String, default: "" },
  text:  { type: String, default: "" },
  file:  { type: String, default: "" },           // media name, when it carried a file
  image: { type: Boolean, default: false }
}, { _id: false });

const AssuredJobSchema = new mongoose.Schema({
  ref:    { type: String, unique: true },                       // ZQA-7K3F
  kind:   { type: String, enum: ["delivery", "truck", "plumbing", "electrical", "family"], index: true },
  source: { type: String, default: "whatsapp" },                // whatsapp | admin
  createdBy: { type: String, default: "" },

  // Customer
  customerPhone: { type: String, index: true },                 // 2637… / 447… (WhatsApp)
  customerName:  { type: String, default: "" },

  // What they asked for
  pickup:   { type: String, default: "" },    // delivery: from
  dropoff:  { type: String, default: "" },    // delivery: to
  details:  { type: String, default: "" },    // what / problem / shopping list
  area:     { type: String, default: "" },    // repairs: where + when
  vehicle:  { type: String, default: "" },    // truck: size code (services/truckTypes.js) or what they typed
  recipient: {                                // family
    name:  { type: String, default: "" },
    phone: { type: String, default: "" },
    area:  { type: String, default: "" },
    raw:   { type: String, default: "" }
  },

  status: {
    type: String,
    enum: ["new", "priced", "paid", "assigned", "done", "cancelled", "declined", "refunded"],
    default: "new", index: true
  },

  // Price (set by admin)
  price:     { type: Number, default: null },
  currency:  { type: String, default: "USD" },
  priceNote: { type: String, default: "" },
  pricedAt:  { type: Date, default: null },
  pricedBy:  { type: String, default: "" },
  quoteSentVia: { type: String, default: "" },   // buttons | template | text

  // Payment
  payment: {
    method:   { type: String, default: "" },     // ecocash | onemoney | card | cash | manual
    status:   { type: String, default: "none" }, // none | pending | paid | failed
    ref:      { type: String, default: "" },     // Paynow / Stripe reference
    pollUrl:  { type: String, default: "" },
    payNumber:{ type: String, default: "" },
    stripeSession: { type: String, default: "" },
    attempts: { type: Number, default: 0 },
    startedAt:{ type: Date, default: null },
    paidAt:   { type: Date, default: null },
    amount:   { type: Number, default: null }
  },

  // Partner (who actually does the job - never called "outside" to the customer)
  partner: {
    name:       { type: String, default: "" },
    phone:      { type: String, default: "" },
    supplierId: { type: mongoose.Schema.Types.ObjectId, default: null },
    source:     { type: String, default: "" }    // platform | outside
  },
  payout:        { type: Number, default: null },   // what we pay the partner
  payoutStatus:  { type: String, default: "unpaid" }, // unpaid | paid
  payoutPaidAt:  { type: Date, default: null },
  assignedAt:    { type: Date, default: null },
  partnerNotifiedVia: { type: String, default: "" },

  doneAt:   { type: Date, default: null },
  doneBy:   { type: String, default: "" },
  rating:   { type: Number, default: null },        // 1 | 3 | 5
  feedback: { type: String, default: "" },
  problem:  { type: String, default: "" },

  refundRequested: { type: Boolean, default: false },
  refundedAt:      { type: Date, default: null },
  cancelledAt:     { type: Date, default: null },
  cancelledBy:     { type: String, default: "" },
  cancelReason:    { type: String, default: "" },

  // Reminder flags (sweeper)
  remindedUnpriced:  { type: Boolean, default: false },
  remindedUnassigned:{ type: Boolean, default: false },

  media:     { type: [MediaSchema], default: [] },
  messages:  { type: [MessageSchema], default: [] },

  adminNote: { type: String, default: "" },
  history:   { type: [HistorySchema], default: [] }
}, { timestamps: true, strict: false });

AssuredJobSchema.index({ status: 1, createdAt: -1 });
AssuredJobSchema.index({ customerPhone: 1, createdAt: -1 });
AssuredJobSchema.index({ "partner.phone": 1, status: 1 });
AssuredJobSchema.index({ "payment.status": 1, updatedAt: -1 });

export default mongoose.models.AssuredJob || mongoose.model("AssuredJob", AssuredJobSchema);
