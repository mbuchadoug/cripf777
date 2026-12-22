// models/schoolOnlineApplication.js
// ─── Online applications made for a school (e.g. by ZimQuote admin on behalf
//     of a parent from /zq-admin/school-applications) ─────────────────────────
//
// The school is told "a new application is waiting" on WhatsApp (template-first,
// with a "View Application" button). Whether the school can OPEN it depends on
// its activation (services/schoolApplicationLeads.js → schoolAppAccess):
//   • fully activated ($100/year paid) → full application, parent number, PDF
//   • trial / not activated            → masked preview + one-tap EcoCash unlock
//
import mongoose from "mongoose";

const notifyLogSchema = new mongoose.Schema({
  phone:   { type: String, default: "" },
  channel: { type: String, default: "" },   // card | template | lead_template | text | email | failed
  ok:      { type: Boolean, default: false },
  error:   { type: String, default: "" },
  at:      { type: Date, default: Date.now }
}, { _id: false });

const schoolOnlineApplicationSchema = new mongoose.Schema({
  schoolId:    { type: mongoose.Schema.Types.ObjectId, ref: "SchoolProfile", required: true, index: true },
  schoolName:  { type: String, default: "" },
  branchId:    { type: String, default: "" },     // SchoolProfile.branches[].id
  branchName:  { type: String, default: "" },
  ref:         { type: String, default: "", index: true },

  // ── What it is ─────────────────────────────────────────────────────────────
  //  application - a student application (PDF on open)
  //  enquiry     - a parent message / visit request / place enquiry
  kind:        { type: String, enum: ["application", "enquiry"], default: "application", index: true },
  enquiryType: { type: String, default: "" },        // message | visit | place (enquiries)
  message:     { type: String, default: "", trim: true },
  dedupeKey:   { type: String, default: "", index: true },

  // ── Student ────────────────────────────────────────────────────────────────
  studentName:   { type: String, default: "", trim: true },
  grade:         { type: String, default: "", trim: true },
  intakeYear:    { type: String, default: "", trim: true },
  dob:           { type: String, default: "", trim: true },
  gender:        { type: String, default: "", trim: true },
  currentSchool: { type: String, default: "", trim: true },
  boarding:      { type: String, default: "", trim: true },   // day | boarding | ""

  // ── Parent / guardian ─────────────────────────────────────────────────────
  parentName:    { type: String, default: "", trim: true },
  relationship:  { type: String, default: "", trim: true },
  parentPhone:   { type: String, default: "", trim: true },   // 263… normalised
  parentEmail:   { type: String, default: "", trim: true },
  address:       { type: String, default: "", trim: true },
  notes:         { type: String, default: "", trim: true },

  // ── Origin ─────────────────────────────────────────────────────────────────
  source:     { type: String, default: "admin_web" },          // admin_web | parent_web | whatsapp | admin_activity
  createdBy:  { type: String, default: "admin" },

  // ── Access at the time it was sent (for admin reporting) ──────────────────
  lockedAtSend: { type: Boolean, default: false },
  forceOpen:    { type: Boolean, default: false },   // admin sent this one open even if the school is on trial

  // ── Lifecycle ──────────────────────────────────────────────────────────────
  //  new       - sent, school has not opened it yet
  //  opened    - school opened the full application
  //  contacted - school marked the parent as contacted
  //  closed    - admin closed / withdrawn
  status:       { type: String, enum: ["new", "opened", "contacted", "closed"], default: "new", index: true },

  notifiedAt:       { type: Date, default: null },
  notifiedPhones:   { type: [String], default: [] },   // every number that was told about it
  pendingCardPhones:{ type: [String], default: [], index: true }, // get the button card on their next message
  notifyLog:        { type: [notifyLogSchema], default: [] },

  firstOpenedAt:    { type: Date, default: null },
  openCount:        { type: Number, default: 0 },
  lockedHits:       { type: Number, default: 0 },      // times the school tried to open it while locked
  lastLockedHitAt:  { type: Date, default: null },
  unlockAnnouncedAt:{ type: Date, default: null },     // "your applications are now open" sent
  contactedAt:      { type: Date, default: null }
}, { timestamps: true });

schoolOnlineApplicationSchema.index({ schoolId: 1, createdAt: -1 });

export default mongoose.models.SchoolOnlineApplication
  || mongoose.model("SchoolOnlineApplication", schoolOnlineApplicationSchema);
