// services/schoolApplicationLeads.js
// ═════════════════════════════════════════════════════════════════════════════
// SCHOOL TRIALS + ONLINE APPLICATIONS & ENQUIRIES (preview + EcoCash unlock)
//
// TRIAL SCHOOLS (admin ticks "Trial" - routes/schoolAdmin.js / schoolApplicationsAdmin.js)
//   • ACTIVE: show in school search and school groups like any listing
//   • Profile views / Who Viewed Me → parent names + numbers MASKED
//   • Enquiries (parent messages, visit requests, place enquiries, admin
//     enquiries) → stored as an "enquiry" lead; the school is told a message is
//     waiting and sees a masked preview when it taps View Enquiry
//   • Applications (admin-made, WhatsApp form, web form) → "application" lead;
//     masked preview on open, no PDF / email until activated
//   • Every preview carries [🔓 Open with EcoCash] → the existing $100/year
//     EcoCash activation (school_plan_basic_annual in schoolRegistration.js)
//   • Payment confirmed → trial ends by itself, the school is told "🎉 your
//     enquiries & applications are open" and everything opens in full
//
// Access (schoolAppAccess):
//   applicationsAccess "unlocked"  → always open (admin override)
//   trialActive / "locked"         → TRIAL (preview) until a paid payment
//                                    ≥ ZQ_SCHOOL_APP_MIN_PAID ($50) is recorded
//                                    after the trial started
//   otherwise ("auto")             → open when active & not expired
//   A single lead can be sent open with forceOpen (admin "free sample").
//
// TRIAL and UNPAID (inactive / expired) schools get the masked enquiry /
// profile-view / application behaviour with 🔓 Activate buttons; paid schools
// keep their full alerts. ZQ_SCHOOL_MASK_INACTIVE=0 → trial schools only.
// Every school alert also sends the admins a delivery report (real number +
// how each school number received it) - see reportSchoolDelivery().
//
// Never throws into the chatbot - every public entry point catches its errors.
// ═════════════════════════════════════════════════════════════════════════════
import axios from "axios";
import { sendText, sendButtons, sendList, sendDocument } from "./metaSender.js";

const GRAPH_API_VERSION = "v24.0";
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID || process.env.PHONE_NUMBER_ID;
const ACCESS_TOKEN    = process.env.META_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;

export const APP_TEMPLATE = String(process.env.ZQ_SCHOOL_APP_TEMPLATE || "school_new_application").trim();
export const ENQ_TEMPLATE = String(process.env.ZQ_SCHOOL_ENQ_TEMPLATE || "school_enquiry_waiting").trim();
export const VIEW_TEMPLATE = String(process.env.ZQ_SCHOOL_VIEW_TEMPLATE || "school_view_activate").trim();
export const UNLOCK_PRICE = 100;
const MIN_PAID   = Number(process.env.ZQ_SCHOOL_APP_MIN_PAID) || 50;
const WINDOW_MS  = 23 * 3600 * 1000;
const PAY_TTL_MS = 20 * 60 * 1000;                    // "enter your EcoCash number" stays open 20 min

// ── Lazy models (no import cycles with models/schoolProfile.js hooks) ─────────
async function _SOA()    { return (await import("../models/schoolOnlineApplication.js")).default; }
async function _School() { return (await import("../models/schoolProfile.js")).default; }
async function _SSP()    { return (await import("../models/schoolSubscriptionPayment.js")).default; }

// ═════════════════════════════════════════════════════════════════════════════
// Small helpers
// ═════════════════════════════════════════════════════════════════════════════
export function normZw(raw = "") {
  let p = String(raw || "").replace(/\D+/g, "");
  if (p.startsWith("0") && p.length === 10) p = "263" + p.slice(1);
  if (p.length === 9 && /^7/.test(p)) p = "263" + p;
  return p;
}
export function displayZw(raw = "") {
  const d = normZw(raw);
  if (d.startsWith("263") && d.length === 12) return `0${d.slice(3, 6)} ${d.slice(6, 9)} ${d.slice(9)}`;
  return d ? `+${d}` : "";
}
function _variants(raw = "") {
  const d = normZw(raw);
  if (!d) return [];
  const out = new Set([d, "+" + d]);
  if (d.startsWith("263")) out.add("0" + d.slice(3));
  return [...out];
}
const _isId = s => /^[a-f0-9]{24}$/i.test(String(s || ""));

/** "Tatenda Moyo" → "T•••••• M•••" (no * - WhatsApp turns *…* into bold) */
export function maskName(name = "") {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "-";
  return words.map(w => w[0].toUpperCase() + "•".repeat(Math.min(6, Math.max(2, w.length - 1)))).join(" ");
}
/** "263771234567" → "077 XXX XX67" */
export function maskPhone(raw = "") {
  const d = normZw(raw);
  if (!d) return "-";
  if (d.startsWith("263") && d.length === 12) return `0${d.slice(3, 5)} XXX XX${d.slice(-2)}`;
  return `${d.slice(0, 3)} XXX XX${d.slice(-2)}`;
}
/** "rudo.moyo@gmail.com" → "r****@gmail.com" */
export function maskEmail(e = "") {
  const s = String(e || "").trim();
  const at = s.indexOf("@");
  if (at < 1) return s ? "****" : "-";
  return s[0] + "****" + s.slice(at);
}
/** Mask only phone numbers inside free text. */
export function maskDigits(s = "") {
  const str = String(s ?? "");
  if (/\*{2,}|XX|•/.test(str)) return str;        // already masked
  return str.replace(/\+?\d[\d\s-]{7,}\d/g, m => maskPhone(m));
}
/** "Rudo Moyo (0771234567)" → "R*** M*** (077 *** **67)" - names and numbers. */
export function maskFree(s = "") {
  const str = String(s ?? "");
  if (!str.trim() || /\*{2,}|XX|•/.test(str)) return str;
  return maskDigits(str).replace(/[A-Za-z][A-Za-z'.-]*/g, w => w[0].toUpperCase() + "•".repeat(Math.min(6, Math.max(2, w.length - 1))));
}
/** First phone number found in a string ("Rudo (0771234567)" → "263771234567"). */
export function phoneIn(s = "") {
  const m = String(s || "").match(/\+?\d[\d\s-]{7,}\d/);
  return m ? normZw(m[0]) : "";
}
export function fmtWhen(d) {
  if (!d) return "-";
  return new Date(d).toLocaleString("en-GB", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare"
  });
}
function _shortDate(d) {
  return d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Africa/Harare" }) : "-";
}
function _cleanParam(v) {
  return (String(v ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim() || "-").slice(0, 300);
}
function _cut(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; }
function _gradeLine(lead) {
  return [lead.grade || "", lead.intakeYear ? `${lead.intakeYear} intake` : ""].filter(Boolean).join(" · ") || "Not stated";
}
const ENQ_LABEL = { message: "Parent message", visit: "School visit request", place: "Place enquiry", admin: "Parent enquiry" };
function _aboutLine(lead) {
  if (lead.kind !== "enquiry") return _gradeLine(lead);
  const base = ENQ_LABEL[lead.enquiryType] || "Parent enquiry";
  return lead.grade ? `${base} · ${lead.grade}` : base;
}
const _isEnq = lead => lead?.kind === "enquiry";
const _noun  = lead => _isEnq(lead) ? "enquiry" : "application";
const _Noun  = lead => _isEnq(lead) ? "Enquiry" : "Application";
const _icon  = lead => _isEnq(lead) ? "💬" : "📄";
const _wordCount = s => String(s || "").trim().split(/\s+/).filter(Boolean).length;

export function schoolLabel(school, lead) {
  const b = lead?.branchName || "";
  return b ? `${school?.schoolName || lead?.schoolName || "School"} - ${b}` : (school?.schoolName || lead?.schoolName || "School");
}

async function _inWindow(phone) {
  try {
    const PhoneContact = (await import("../models/phoneContact.js")).default;
    const c = await PhoneContact.findOne({ phone: normZw(phone) }, { updatedAt: 1 }).lean();
    return !!c?.updatedAt && Date.now() - new Date(c.updatedAt).getTime() < WINDOW_MS;
  } catch (_) { return false; }
}

async function _isAdmin(phone) {
  try { const { isAdminAlertPhone } = await import("./adminActivity.js"); return isAdminAlertPhone(phone); }
  catch (_) { return false; }
}

function _activity(payload) {
  import("./adminActivity.js").then(m => m.adminActivity(payload)).catch(() => {});
}

// Template with optional quick-reply payloads (one per button, in order)
async function _sendTemplate(to, name, vars = [], payloads = []) {
  // With a button: the shared sender, which uses the BUTTON version of the template
  if (payloads.length) {
    const LA = await import("./zqLeadAlerts.js");
    await LA.sendTemplate(to, name, vars.map(_cleanParam), payloads);
    return;
  }
  const components = [];
  if (vars.length) components.push({ type: "body", parameters: vars.map(v => ({ type: "text", text: _cleanParam(v) })) });
  payloads.forEach((p, i) => components.push({
    type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload: p }]
  }));
  await axios.post(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${PHONE_NUMBER_ID}/messages`,
    { messaging_product: "whatsapp", to: normZw(to), type: "template",
      template: { name, language: { code: "en" }, components } },
    { headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, "Content-Type": "application/json" } }
  );
}
function _errText(e) { return String(e?.response?.data?.error?.message || e?.message || e).slice(0, 200); }

// ═════════════════════════════════════════════════════════════════════════════
// Access rules + trial
// ═════════════════════════════════════════════════════════════════════════════
const REASON_LABEL = {
  override: "Unlocked by admin",
  active:   "Fully activated",
  paid:     "Paid - unlocked",
  trial:    "Trial - preview only",
  inactive: "Not activated - preview only",
  expired:  "Subscription expired - preview only"
};

async function _paidAfter(school, since) {
  try {
    const SSP = await _SSP();
    const t = since ? new Date(since) : new Date(0);
    // Match the payment to THIS school. A phone match only counts for old records
    // that have no schoolId: several schools can share one number (an admin line,
    // a group of schools), and a payment for one of them used to end the trial of
    // every other school on that number (their parent numbers then showed in full).
    return !!(await SSP.exists({
      $and: [
        { $or: [{ schoolId: school._id },
                { schoolId: null, phone: { $in: _variants(school.phone) } }] },
        { status: "paid" },
        { amount: { $gte: MIN_PAID } },
        { $or: [{ paidAt: { $gt: t } }, { paidAt: null, updatedAt: { $gt: t } }] }
      ]
    }));
  } catch (_) { return false; }
}

export function isTrialSchool(school) {
  return !!school && school.applicationsAccess !== "unlocked" &&
    (school.trialActive === true || school.applicationsAccess === "locked");
}

/**
 * Can this school open enquiries / applications right now?
 * @returns {Promise<{unlocked:boolean, reason:string, label:string, mode:string, trial:boolean}>}
 */
export async function schoolAppAccess(school) {
  const mode = school?.applicationsAccess === "unlocked" ? "unlocked"
             : isTrialSchool(school) ? "locked" : "auto";
  const out = (unlocked, reason) => ({ unlocked, reason, label: REASON_LABEL[reason] || reason, mode, trial: reason === "trial" });
  if (!school) return out(false, "inactive");
  if (mode === "unlocked") return out(true, "override");

  const expired = school.subscriptionEndsAt && new Date(school.subscriptionEndsAt).getTime() < Date.now();

  if (mode === "locked") {
    // A real payment recorded after the trial started (EcoCash $100/year, or a
    // paid Manual Activation) ends the trial and opens everything.
    const since = school.trialStartedAt || school.applicationsLockedAt;
    if (school.active && await _paidAfter(school, since)) {
      try {
        const School = await _School();
        const r = await School.updateOne({ _id: school._id },
          { $set: { applicationsAccess: "auto", trialActive: false, trialEndedAt: new Date() } });
        if (r?.modifiedCount) {
          clearLockCache();
          _activity({
            type: "view", kind: "school_trial_end", phone: school.phone,
            title: `🧪 Trial ended for ${school.schoolName} - a payment was recorded`,
            detail: "parent numbers, enquiries and applications now open in full",
            subject: `trialpaid:${school._id}`, link: `/zq-admin/schools/${school._id}`, skipWhatsApp: true
          });
        }
      } catch (_) {}
      return out(true, "paid");
    }
    // An admin trial stays a trial (masked) for as long as the admin leaves it on,
    // whatever the old subscription date says.
    if (school.trialActive === true && school.active) return out(false, "trial");
    return out(false, school.active ? (expired ? "expired" : "trial") : "inactive");
  }

  if (!school.active) return out(false, "inactive");
  if (expired)        return out(false, "expired");
  return out(true, "active");
}

// Inactive / expired (unpaid) schools are masked too - same buttons, same $100
// activation. Set ZQ_SCHOOL_MASK_INACTIVE=0 in .env to go back to trial-only.
export function maskInactiveOn() {
  return !/^(0|false|off|no)$/i.test(String(process.env.ZQ_SCHOOL_MASK_INACTIVE ?? "1").trim());
}

/**
 * Why this school's alerts are masked: "trial" | "inactive" | "expired",
 * or "" when it sees everything (paid / active / admin unlocked).
 */
export async function lockReason(school) {
  if (!school || school.applicationsAccess === "unlocked") return "";
  const acc = await schoolAppAccess(school);
  if (acc.unlocked) return "";
  if (acc.reason === "trial") return "trial";
  if (!maskInactiveOn()) return "";
  return acc.reason === "expired" ? "expired" : "inactive";
}

/** True when parent numbers / enquiries must be masked for this school (trial, inactive, expired). */
export async function isContactsLocked(school) {
  try { return !!(await lockReason(school)); } catch (_) { return false; }
}

export const LOCK_LABEL = {
  trial: "TRIAL", inactive: "NOT ACTIVATED (unpaid)", expired: "SUBSCRIPTION EXPIRED"
};

/** Default for the admin form: should a new application to this school be locked? */
export async function suggestLock(school) {
  if (!school) return true;
  if (school.applicationsAccess === "unlocked") return false;
  if (isTrialSchool(school)) return true;
  if (!school.active) return true;
  const yearAgo = new Date(Date.now() - 400 * 24 * 3600 * 1000);
  return !(await _paidAfter(school, yearAgo));
}

/**
 * Put a school on trial. Activates the listing (searchable) for `days`
 * (unless activate === false - then only the lock is applied).
 */
export async function startSchoolTrial(schoolId, { days = 0, activate = true } = {}) {
  // SILENT: nothing is sent to the school. They notice the trial only through
  // masked numbers / previews - each with an Activate button.
  // days = 0 → open-ended: stays on trial until the admin ends it (or they pay).
  const School = await _School();
  const school = await School.findById(schoolId).lean();
  if (!school) throw new Error("School not found.");
  const now = new Date();
  const d = Math.max(0, Math.min(366, Number(days) || 0));
  const set = {
    trialActive: true, trialStartedAt: now, trialEndedAt: null,
    applicationsAccess: "locked", applicationsLockedAt: now,
    trialEndsAt: d ? new Date(now.getTime() + d * 86400000) : null
  };
  if (!isTrialSchool(school)) set.trialPrevActive = !!school.active;
  if (activate) {
    set.active = true;
    if (d) {
      const cur = school.subscriptionEndsAt ? new Date(school.subscriptionEndsAt) : null;
      if (!cur || cur < set.trialEndsAt) set.subscriptionEndsAt = set.trialEndsAt;
    }
    if (!school.tier) set.tier = "basic";
  }
  await School.updateOne({ _id: school._id }, { $set: set });
  _activity({
    type: "view", kind: "school_trial", phone: school.phone,
    title: `🧪 ${school.schoolName} put on trial`,
    detail: `${d ? d + " days" : "until you end it"} · ${activate ? "listed & searchable · " : ""}contacts masked until $${UNLOCK_PRICE} activation (school not notified)`,
    subject: `trial:${school._id}:${now.getTime()}`, link: `/zq-admin/schools/${school._id}`, skipWhatsApp: true
  });
  return { ...school, ...set };
}

// ── Repair: trials that a DIFFERENT school's payment ended ───────────────────
// Before 31 Dec 2026 a payment was matched to a school by phone number too, so
// when several schools shared one number (e.g. an admin line) one payment ended
// the trial of all of them - their parents' numbers then showed in full.
// Signature: trial switched off by the "paid" rule (trialPrevActive still set,
// access "auto"), no payment of its own since the trial started, and a paid
// payment of another school on the same number after that date.
export async function trialsEndedByOtherPayments(limit = 300) {
  const School = await _School();
  const SSP = await _SSP();
  const cands = await School.find({
    trialActive: { $ne: true }, applicationsAccess: "auto",
    trialStartedAt: { $ne: null }, trialPrevActive: { $in: [true, false] }
  }).limit(limit).lean();
  const out = [];
  for (const s of cands) {
    try {
      if (await _paidAfter(s, s.trialStartedAt)) continue;
      const t = new Date(s.trialStartedAt);
      const payment = await SSP.findOne({
        schoolId: { $ne: s._id }, phone: { $in: _variants(s.phone) }, status: "paid", amount: { $gte: MIN_PAID },
        $or: [{ paidAt: { $gt: t } }, { paidAt: null, updatedAt: { $gt: t } }]
      }).lean();
      if (payment) out.push({ school: s, payment });
    } catch (_) {}
  }
  return out;
}

/** Put such a school back on its trial (same end date; listing unchanged). */
export async function restoreTrial(schoolId) {
  const School = await _School();
  const school = await School.findById(schoolId).lean();
  if (!school) throw new Error("School not found.");
  await School.updateOne({ _id: school._id }, { $set: { trialActive: true, applicationsAccess: "locked", trialEndedAt: null } });
  clearLockCache();
  _activity({
    type: "view", kind: "school_trial", phone: school.phone,
    title: `🧪 Trial restored for ${school.schoolName}`,
    detail: "it had been ended by another school's payment on the same number - parent numbers masked again",
    subject: `trialrestore:${school._id}:${Date.now()}`, link: `/zq-admin/schools/${school._id}`, skipWhatsApp: true
  });
  return true;
}

/** Extend a running trial (listing stays live longer). */
export async function extendSchoolTrial(schoolId, days = 14) {
  const School = await _School();
  const school = await School.findById(schoolId).lean();
  if (!school) throw new Error("School not found.");
  const d = Math.max(1, Math.min(366, Number(days) || 14));
  const base = Math.max(Date.now(), new Date(school.trialEndsAt || Date.now()).getTime());
  const ends = new Date(base + d * 86400000);
  const cur = school.subscriptionEndsAt ? new Date(school.subscriptionEndsAt) : null;
  await School.updateOne({ _id: school._id }, { $set: { trialEndsAt: ends, active: true, ...(!cur || cur < ends ? { subscriptionEndsAt: ends } : {}) } });
  return ends;
}

/**
 * End a trial. SILENT by default (no WhatsApp to the school).
 *   mode "revert" → back to how the listing was before the trial (default)
 *   mode "unlock" → keep listed and open everything (a gift, no payment)
 *   mode "hide"   → take the listing out of search
 * (legacy { deactivate: true } = "hide")
 */
export async function endSchoolTrial(schoolId, { mode = "", deactivate = false, silent = true } = {}) {
  const School = await _School();
  const SOA = await _SOA();
  const school = await School.findById(schoolId).lean();
  if (!school) throw new Error("School not found.");
  const m = deactivate ? "hide" : (["revert", "unlock", "hide"].includes(mode) ? mode : "revert");
  const now = new Date();
  const set = { trialActive: false, trialEndedAt: now, trialPrevActive: null,
    applicationsAccess: m === "unlock" ? "unlocked" : "auto" };
  if (m === "hide") set.active = false;
  if (m === "revert") set.active = school.trialPrevActive === true;
  // Silent: leads held during the trial are not announced as "now open"
  if (silent) await SOA.updateMany({ schoolId: school._id, unlockAnnouncedAt: null }, { $set: { unlockAnnouncedAt: now } });
  await School.updateOne({ _id: school._id }, { $set: set });
  clearLockCache();
  if (!silent && m === "unlock") scheduleUnlockAnnouncement(schoolId, [3000, 60000]);
  _activity({
    type: "view", kind: "school_trial_end", phone: school.phone,
    title: `🧪 Trial ended for ${school.schoolName}`,
    detail: m === "unlock" ? "full access given (no payment)" : m === "hide" ? "listing hidden" : `back to ${set.active ? "listed" : "not listed"}`,
    subject: `trialend:${school._id}:${now.getTime()}`, link: `/zq-admin/schools/${school._id}`, skipWhatsApp: true
  });
  return { mode: m, active: set.active ?? school.active };
}

/** Set a school's access mode (admin): auto | locked (trial, listing unchanged) | unlocked. */
export async function setSchoolAppAccess(schoolId, mode) {
  const m = ["auto", "locked", "unlocked"].includes(mode) ? mode : "auto";
  if (m === "locked") { await startSchoolTrial(schoolId, { activate: false }); return m; }
  const School = await _School();
  await School.updateOne({ _id: schoolId }, { $set: { applicationsAccess: m, trialActive: false, trialEndedAt: new Date() } });
  scheduleUnlockAnnouncement(schoolId, [3000]);
  return m;
}

async function _canOpen(lead, school) {
  if (lead?.forceOpen) return { unlocked: true, reason: "override", label: "Sent open by admin", mode: "lead", trial: false };
  return schoolAppAccess(school);
}

// ── For services/schoolNotifications.js: which school owns this alert number? ─
const _lockCache = new Map();
export async function lockForNotifyPhone(schoolPhone, label = "") {
  try {
    const me = normZw(schoolPhone);
    if (!me) return { locked: false, school: null };
    const key = `${me}|${label}`;
    const hit = _lockCache.get(key);
    if (hit && Date.now() - hit.at < 30000) return hit.v;
    const School = await _School();
    const v = _variants(me);
    const cands = await School.find({
      $or: [{ phone: { $in: v } }, { notificationContacts: { $in: v } }, { "applicationForm.notifyPhone": { $in: v } },
            { "branches.contactPhone": { $in: v } }, { "branches.notificationContacts": { $in: v } }]
    }).limit(10).lean();
    const lbl = String(label || "").toLowerCase();
    const school = cands.find(s => lbl && lbl.startsWith(String(s.schoolName || "").toLowerCase()))
                || cands.find(s => normZw(s.phone) === me) || cands[0] || null;
    const res = { locked: school ? await isContactsLocked(school) : false, school };
    _lockCache.set(key, { at: Date.now(), v: res });
    if (_lockCache.size > 2000) _lockCache.clear();
    return res;
  } catch (_) { return { locked: false, school: null }; }
}
export function clearLockCache() { _lockCache.clear(); }

function _branchFromLabel(school, label = "") {
  const name = String(school?.schoolName || "");
  const l = String(label || "");
  let b = "";
  if (name && l.startsWith(name + " - ")) b = l.slice(name.length + 3);
  else if (name && l.startsWith(name + " (") && l.endsWith(")")) b = l.slice(name.length + 2, -1);
  if (!b) return null;
  return (school.branches || []).find(x => x && x.name === b) || null;
}

// ═════════════════════════════════════════════════════════════════════════════
// Phones
// ═════════════════════════════════════════════════════════════════════════════
export function schoolNotifyPhones(school, branchId = "") {
  const branch = branchId ? (school.branches || []).find(b => String(b.id) === String(branchId)) : null;
  const raw = [
    school.phone,
    ...(Array.isArray(school.notificationContacts) ? school.notificationContacts : []),
    school.applicationForm?.notifyPhone,
    ...(branch ? [branch.contactPhone, ...(Array.isArray(branch.notificationContacts) ? branch.notificationContacts : [])] : [])
  ];
  return [...new Set(raw.map(normZw).filter(p => p && p.length >= 11))];
}

async function _allowed(from, lead, school) {
  const me = normZw(from);
  if (normZw(school.phone) === me) return true;
  if (schoolNotifyPhones(school, lead.branchId).includes(me)) return true;
  if ((lead.notifiedPhones || []).map(normZw).includes(me)) return true;
  return _isAdmin(me);
}

async function _schoolsForPhone(from) {
  const School = await _School();
  const SOA = await _SOA();
  const v = _variants(from);
  const me = normZw(from);
  const byProfile = await School.find({
    $or: [
      { phone: { $in: v } },
      { notificationContacts: { $in: v } },
      { "applicationForm.notifyPhone": { $in: v } },
      { "branches.contactPhone": { $in: v } },
      { "branches.notificationContacts": { $in: v } }
    ]
  }).limit(5).lean();
  const ids = new Set(byProfile.map(s => String(s._id)));
  const extra = (await SOA.distinct("schoolId", { notifiedPhones: me })).map(String).filter(id => !ids.has(id));
  const more = extra.length ? await School.find({ _id: { $in: extra.slice(0, 5) } }).lean() : [];
  return [...byProfile, ...more];
}

// ═════════════════════════════════════════════════════════════════════════════
// Create + notify
// ═════════════════════════════════════════════════════════════════════════════
function _makeRef(id, kind) { return (kind === "enquiry" ? "ENQ-" : "APP-") + String(id).slice(-5).toUpperCase(); }

/**
 * Create an application OR enquiry for a school and alert the school.
 * @param {object} data   { schoolId, branchId, kind, enquiryType, message, student/parent fields }
 * @param {object} opts   { lock: true|false, forceOpen, notify=true, confirmParent=false }
 * @returns {{ lead, notify, access }}
 */
export async function createSchoolApplication(data = {}, opts = {}) {
  const School = await _School();
  const SOA = await _SOA();
  if (!_isId(data.schoolId)) throw new Error("Choose a school.");
  let school = await School.findById(data.schoolId).lean();
  if (!school) throw new Error("School not found.");
  const kind = data.kind === "enquiry" ? "enquiry" : "application";
  const studentName = String(data.studentName || "").trim();
  const message = String(data.message || "").trim();
  if (kind === "application" && studentName.length < 2) throw new Error("Student name is required.");
  if (kind === "enquiry" && message.length < 3) throw new Error("Type the parent's enquiry message.");
  const parentPhone = normZw(data.parentPhone);
  if (data.parentPhone && parentPhone.length < 11) throw new Error("Parent phone number looks wrong - use 0771234567 or 263771234567.");

  const branch = data.branchId ? (school.branches || []).find(b => String(b.id) === String(data.branchId)) : null;

  // Trial lock requested: put the school on trial (listing unchanged)
  if (opts.lock === true && !isTrialSchool(school)) {
    school = await startSchoolTrial(school._id, { activate: false });
  }

  const clip = (v, n = 200) => String(v || "").trim().slice(0, n);
  const lead = new SOA({
    schoolId: school._id,
    schoolName: school.schoolName,
    branchId: branch ? String(branch.id) : "",
    branchName: branch ? branch.name : "",
    kind,
    enquiryType: kind === "enquiry" ? (ENQ_LABEL[data.enquiryType] ? data.enquiryType : "message") : "",
    message: clip(message, 1500),
    dedupeKey: clip(data.dedupeKey, 200),
    studentName: clip(studentName, 120),
    grade: clip(data.grade, 60),
    intakeYear: clip(data.intakeYear, 30),
    dob: clip(data.dob, 30),
    gender: clip(data.gender, 20),
    currentSchool: clip(data.currentSchool, 120),
    boarding: clip(data.boarding, 20),
    parentName: clip(data.parentName, 120),
    relationship: clip(data.relationship, 40),
    parentPhone,
    parentEmail: clip(data.parentEmail, 120),
    address: clip(data.address, 200),
    notes: clip(data.notes, 900),
    source: data.source || "admin_web",
    createdBy: data.createdBy || "admin",
    forceOpen: opts.forceOpen === true
  });
  lead.ref = _makeRef(lead._id, kind);
  const access = await _canOpen(lead, school);
  lead.lockedAtSend = !access.unlocked;
  await lead.save();
  // 📖 "Show the message, mask the number" (admin choice): the school reads the
  // enquiry straight away; the parent's number stays masked until the school is
  // activated. Stored raw so no model change is needed (lean() reads return it).
  // Parent enquiries show the MESSAGE to the school by default (the number stays
  // masked until the school activates). ZQ_SCHOOL_ENQ_SHOW_MESSAGE=0 → hidden again.
  const _showMsgDefault = !/^(0|false|off|no)$/i.test(String(process.env.ZQ_SCHOOL_ENQ_SHOW_MESSAGE ?? "1").trim());
  if ((opts.showMessage === true || (opts.showMessage !== false && _showMsgDefault && message.length >= 3)) && kind === "enquiry") {
    await SOA.updateOne({ _id: lead._id }, { $set: { showMessage: true } }, { strict: false });
    try { lead.set("showMessage", true, { strict: false }); } catch (_) {}
  }

  let notify = { sent: [], failed: [] };
  if (opts.notify !== false) notify = await notifySchoolOfApplication(lead._id);

  if (opts.confirmParent && parentPhone) {
    try {
      if (await _inWindow(parentPhone)) {
        await sendText(parentPhone,
          `✅ *${kind === "enquiry" ? "Enquiry" : "Application"} sent - ${schoolLabel(school, lead)}*\n\n` +
          (studentName ? `👤 ${lead.studentName}${lead.grade ? ` · ${lead.grade}` : ""}\n` : "") + `🔖 Ref: ${lead.ref}\n\n` +
          `The school has been notified and will contact you on this number. Type *menu* for more schools.`);
        notify.parent = "sent";
      } else notify.parent = "outside 24h window - not sent";
    } catch (e) { notify.parent = "failed: " + _errText(e); }
  }
  return { lead: lead.toObject(), notify, access };
}

const _msgOpen = lead => _isEnq(lead) && lead?.showMessage === true && !!String(lead.message || "").trim();
// Parent number on an alert: FULL when this school can open the lead, MASKED while locked (trial / inactive).
const _alertNo = lead => lead?.parentPhone ? (lead.lockedAtSend === false ? displayZw(lead.parentPhone) : maskPhone(lead.parentPhone)) : "";
function _newCardText(school, lead) {
  if (_msgOpen(lead)) {
    return `💬 *New parent enquiry*\n\n` +
      `🏫 ${schoolLabel(school, lead)}\n` +
      `📝 ${_aboutLine(lead)}\n` +
      (lead.parentPhone ? `📞 ${_alertNo(lead)}\n` : "") +
      `🔖 Ref: ${lead.ref}\n` +
      `📅 ${fmtWhen(lead.createdAt)}\n\n` +
      `💬 "${_cut(lead.message, 700)}"\n\n` +
      `Tap *View Enquiry* to reply to this parent.`;
  }
  if (_isEnq(lead)) {
    return `💬 *New parent enquiry*\n\n` +
      `🏫 ${schoolLabel(school, lead)}\n` +
      `📝 ${_aboutLine(lead)}\n` +
      `🔖 Ref: ${lead.ref}\n` +
      `📅 ${fmtWhen(lead.createdAt)}\n\n` +
      `A parent has sent your school a message through ZimQuote. Tap *View Enquiry* to read it.`;
  }
  return `📝 *New application received*\n\n` +
    `🏫 ${schoolLabel(school, lead)}\n` +
    `🎓 ${_gradeLine(lead)}\n` +
    `🔖 Ref: ${lead.ref}\n` +
    `📅 ${fmtWhen(lead.createdAt)}\n\n` +
    `A parent has applied to your school through ZimQuote. Tap *View Application* to open it.`;
}
// Same two buttons as the approved card templates: View … + All …
// (a locked school taps View → masked preview with 🔓 Activate & Open).
const _cardButtons = (lead, school = null) => { void school; return [
  { id: `sapp_open_${lead._id}`, title: _isEnq(lead) ? "💬 View Enquiry" : "📄 View Application" },
  { id: _isEnq(lead) ? "sapp_list_enq" : "sapp_list", title: _isEnq(lead) ? "📋 All Enquiries" : "📋 All Applications" }
]; };

// ═════════════════════════════════════════════════════════════════════════════
// ADMIN DELIVERY REPORT - "how did the school receive this?"
// One admin alert per event: the REAL parent number (admins always see it), the
// school's status (trial / unpaid / paid), and for every school number what it
// got (which template or buttons, masked or full, delivered or failed).
// Goes through services/adminActivity.js, so it reaches the admins outside the
// 24h window with the approved admin template, and is in the live feed.
// ZQ_SCHOOL_DELIVERY_REPORT=0 turns the extra enquiry / application reports off
// (profile views keep their one admin alert either way).
// ═════════════════════════════════════════════════════════════════════════════
// Admins get their OWN COPY of exactly what the school got (same template /
// buttons / masking) on every admin number that isn't already one of the
// school's numbers. ZQ_ADMIN_SCHOOL_COPY=0 turns the copies off.
export function adminCopyOn() {
  return !/^(0|false|off|no)$/i.test(String(process.env.ZQ_ADMIN_SCHOOL_COPY ?? "1").trim());
}
export async function adminCopyPhones(schoolPhones = []) {
  if (!adminCopyOn()) return [];
  // The admin number that receives every school alert "as the school" (ZQ_ADMIN_SCHOOL_COPY_PHONES to change)
  const list = String(process.env.ZQ_ADMIN_SCHOOL_COPY_PHONES || "263771446827").split(/[,\s;]+/).filter(Boolean);
  const mine = new Set((schoolPhones || []).map(normZw));
  return [...new Set(list.map(normZw))].filter(p => p && p.length >= 11 && !mine.has(p));
}
export function reportDeliveryOn() {
  return !/^(0|false|off|no)$/i.test(String(process.env.ZQ_SCHOOL_DELIVERY_REPORT ?? "1").trim());
}
const _CH_LABEL = {
  card: "buttons card (in 24h window)",
  template: "template with View button",
  enquiry_template: "school_new_enquiry template (no button - card follows on their next message)",
  lead_template: "school_new_lead template (no button - card follows on their next message)",
  text: "plain text (only lands inside 24h)"
};
function _channelLabel(ch = "") {
  const c = String(ch || "");
  if (_CH_LABEL[c]) return _CH_LABEL[c];
  if (c === "zq_enquiry_alert") return "zq_enquiry_alert template (View Enquiry button)";
  if (c === "zq_view_alert") return "zq_view_alert template (See Visitor button)";
  return c || "-";
}
export { _channelLabel as deliveryChannelLabel };

/**
 * @param {object} r
 * @param {object} r.school
 * @param {string} r.event        "👁 Profile view", "💬 Enquiry ENQ-1A2B3" …
 * @param {string} [r.label]      school / branch label
 * @param {string} [r.parent]     REAL parent number (shown to admins)
 * @param {string} [r.parentName]
 * @param {string} [r.parentShown] what the school saw
 * @param {string|null} [r.reason] lock reason ("trial"/"inactive"/"expired"/"") - null = work it out
 * @param {Array}  r.results      [{ phone, ok, channel, error }]
 */
export async function reportSchoolDelivery({ school, event = "Alert", label = "", parent = "", parentName = "",
    parentShown = "", reason = null, results = [], extra = "", link = "", subject = "", type = "view", kind = "" } = {}) {
  try {
    if (!school) return null;
    const why = reason === null ? await lockReason(school) : String(reason || "");
    const pNo = normZw(phoneIn(parent) || parent);
    const pOk = pNo.length >= 11;
    const parentLine = pOk ? displayZw(pNo) + (parentName ? ` (${parentName})` : "")
                     : (String(parent || parentName || "").trim() || "no number given");
    // Short, like the original admin alert: "Milton Park, Harare" (+ a lock tag).
    // The admins see HOW the school got it from their own copy of the school's
    // message (sendAdminCopies) - not from a long report.
    const SHORT = { trial: "trial", inactive: "not active (unpaid)", expired: "subscription expired" };
    const place = [school.suburb, school.city].filter(Boolean).join(", ");
    const noBtn = (results || []).find(r => r && r.channel !== "email" && (!r.ok || /no button|plain text/i.test(r.channel || "")));
    const detail = [
      place || school.schoolName,
      // (lock state shown only when the school number didn't get its button)
      noBtn ? `⚠️ ${displayZw(noBtn.phone)} got it WITHOUT a button${noBtn.error ? " - Meta: " + String(noBtn.error).replace(/\s+/g, " ").slice(0, 120) : ""}` : "",
      pOk ? (parentName ? `Parent: ${parentName}` : "") : (parentLine && parentLine !== "no number given" ? `Parent: ${parentLine}` : ""),
      extra
    ].filter(Boolean).join(" · ");
    const { adminActivity } = await import("./adminActivity.js");
    return await adminActivity({
      type, kind: kind || (type === "view" ? "school_view" : "school_delivery"),
      phone: pOk ? pNo : normZw(school.phone),
      // adminActivity adds the type icon itself - drop a leading emoji so it isn't doubled
      title: `${String(event).replace(/^[^\p{L}\p{N}(]+/u, "")}: ${label || school.schoolName}`,
      detail, subject: subject || `${school._id}|${event}`,
      link: link || `/zq-admin/schools/${school._id}`
    });
  } catch (e) {
    console.warn("[SCHOOL DELIVERY REPORT]", e.message);
    return null;
  }
}

/** Alert ONE school number about a lead. Returns { ok, channel, error, pending }. */
async function _notifyLeadToPhone(lead, school, phone) {
  const label = schoolLabel(school, lead);
  const ts = fmtWhen(lead.createdAt);
  const enq = _isEnq(lead);
  let ok = false, channel = "", error = "", pending = false;
  // 1) Inside the window - interactive card with buttons
  if (await _inWindow(phone)) {
    try { await sendButtons(phone, { text: _newCardText(school, lead), buttons: _cardButtons(lead, school) }); ok = true; channel = "card"; }
    catch (e) { error = _errText(e); }
  }
  // 1b) Outside the window: the CARD template - same text + same 2 buttons as the card above
  if (!ok) {
    try {
      const LA = await import("./zqLeadAlerts.js");
      const pl = [`sapp_open_${lead._id}`, enq ? "sapp_list_enq" : "sapp_list"];
      const tries = [];
      // Enquiry whose message is shown: the message in full, the parent number masked
      // (full once the school is activated)
      if (enq && (_msgOpen(lead) || (lead.lockedAtSend === false && String(lead.message || "").trim()))) {
        tries.push({ name: process.env.ZQ_SCHOOL_ENQ_MSG_CARD || "school_enq_msg_card",
          vars: [label, _alertNo(lead) || "A parent", lead.ref, ts, _cut(String(lead.message || "").replace(/\s+/g, " "), 600)], payloads: pl });
      }
      tries.push({ name: enq ? (process.env.ZQ_SCHOOL_ENQ_CARD || "school_enq_card") : (process.env.ZQ_SCHOOL_APP_CARD || "school_app_card"),
        vars: [label, enq ? _aboutLine(lead) : _gradeLine(lead), lead.ref, ts], payloads: pl });
      const r = await LA.sendFirst(phone, tries);
      if (r.ok) { ok = true; channel = `${r.name} template (same card + buttons)`; }
      else if (r.error) error = r.error;
    } catch (e) { error = `card template: ${_errText(e)}`; }
  }
  // 2) Locked school: zq_enquiry_alert - View Enquiry opens the masked preview + 🔓 Activate (like View Application)
  if (!ok && enq && lead.lockedAtSend === true) {
    try {
      const LA = await import("./zqLeadAlerts.js");
      const r = await LA.sendLockedEnquiryAlert(phone, { label, from: _alertNo(lead) || "A parent",
        about: _msgOpen(lead) ? `${_aboutLine(lead)} - ${_cut(lead.message, 200)}` : `${_aboutLine(lead)} - hidden`,
        message: _msgOpen(lead) ? _cut(lead.message, 600) : `${_aboutLine(lead)} - hidden, tap View Enquiry to read it`,
        ref: lead.ref, activate: `sapp_pkg_${school._id}`, open: `sapp_open_${lead._id}` });
      if (r.ok) { ok = true; channel = r.name; } else if (r.error) error = r.error;
    } catch (e) { error = `zq_enquiry_alert: ${_errText(e)}`; }
  }
  // 2a) Shared View Enquiry template (services/zqLeadAlerts.js) - same one sellers use
  if (!ok && enq) {
    try {
      const LA = await import("./zqLeadAlerts.js");
      const msgVar = _msgOpen(lead) ? _cut(lead.message, 600)
        : (lead.lockedAtSend === false ? `${_aboutLine(lead)} - tap View Enquiry to read it` : `${_aboutLine(lead)} - hidden, tap View Enquiry to read it`);
      const r = await LA.sendFirst(phone, [{ name: "zq_enquiry_alert", vars: [label, _alertNo(lead) || "A parent", msgVar, lead.ref], payloads: [`sapp_open_${lead._id}`] }]);
      if (r.ok) { ok = true; channel = r.name; } else if (r.error) error = r.error;
    } catch (e) { error = `zq_enquiry_alert: ${_errText(e)}`; }
  }
  // 2b) Template with a View button (delivers any time)
  const tpl = enq ? ENQ_TEMPLATE : APP_TEMPLATE;
  if (!ok && tpl) {
    const about = _msgOpen(lead) ? `${_aboutLine(lead)}: "${_cut(lead.message, 240)}"${lead.parentPhone ? " · " + _alertNo(lead) : ""}` : _aboutLine(lead);
    try { await _sendTemplate(phone, tpl, [label, about, lead.ref, ts], [`sapp_open_${lead._id}`]); ok = true; channel = "template"; }
    catch (e) { error = `${tpl}: ${_errText(e)}`; }
  }
  // 3) Approved fallback templates - the button card follows on their next message
  if (!ok && enq) {
    try {
      await _sendTemplate(phone, "school_new_enquiry", [label, _alertNo(lead) || "A parent",
        _msgOpen(lead) ? `${_cut(lead.message, 600)} (Ref ${lead.ref} - reply here to answer this parent)` : `${_aboutLine(lead)} waiting - reply here to read it (Ref ${lead.ref})`, ts]);
      ok = true; channel = "enquiry_template"; pending = true;
    } catch (e) { error += ` | school_new_enquiry: ${_errText(e)}`; }
  }
  if (!ok) {
    try {
      await _sendTemplate(phone, "school_new_lead", [label, enq ? "A parent" : "Online applicant",
        enq ? `${_aboutLine(lead)} (Ref ${lead.ref})` : `New online application (Ref ${lead.ref})`,
        enq ? "ZimQuote enquiry" : "ZimQuote online application", ts]);
      ok = true; channel = "lead_template"; pending = true;
    } catch (e) { error += ` | school_new_lead: ${_errText(e)}`; }
  }
  // 4) Last resort - plain text (only lands inside the window)
  if (!ok) {
    try {
      await sendText(phone, _newCardText(school, lead) + `\n\nReply *${enq ? "enquiries" : "applications"}* to see it.`);
      ok = true; channel = "text"; pending = true;
    } catch (e) { error += ` | text: ${_errText(e)}`; }
  }
  console.log(`[SCHOOL LEAD] ${lead.ref} → ${phone}: ${ok ? channel : "FAILED " + error}`);
  // A no-button fallback keeps the reason the button templates were refused
  return { ok, channel, error: (ok && !pending) ? "" : error.replace(/^ \| /, "").slice(0, 300), pending };
}

async function _recordNotify(leadId, results) {
  const SOA = await _SOA();
  const phones = results.map(r => r.phone);
  const pending = results.filter(r => r.ok && r.pending).map(r => r.phone);
  await SOA.updateOne({ _id: leadId }, {
    $set: { notifiedAt: new Date() },
    $addToSet: { notifiedPhones: { $each: phones }, ...(pending.length ? { pendingCardPhones: { $each: pending } } : {}) },
    $push: { notifyLog: { $each: results.map(r => ({ phone: r.phone, channel: r.ok ? r.channel : "failed", ok: r.ok, error: r.error || "", at: new Date() })), $slice: -60 } }
  });
}

/**
 * Tell every school number about a lead (template-first outside the 24h
 * window). Safe to call again ("Resend" in admin).
 */
export async function notifySchoolOfApplication(leadId) {
  const SOA = await _SOA();
  const School = await _School();
  const lead = await SOA.findById(leadId).lean();
  if (!lead) return { sent: [], failed: [{ phone: "-", error: "not found" }] };
  const school = await School.findById(lead.schoolId).lean();
  if (!school) return { sent: [], failed: [{ phone: "-", error: "school not found" }] };

  const phones = schoolNotifyPhones(school, lead.branchId);
  const results = [];
  for (const phone of phones) results.push({ phone, ...(await _notifyLeadToPhone(lead, school, phone)) });
  // Admins: the same alert the school got (not recorded as a school number)
  for (const ap of await adminCopyPhones(phones)) {
    _notifyLeadToPhone(lead, school, ap).catch(e => console.warn("[SCHOOL LEAD] admin copy:", e.message));
  }

  // Email: full application details only when the school can open it
  try {
    const access = await _canOpen(lead, school);
    if (!_isEnq(lead) && access.unlocked && (school.applicationForm?.notifyEmail || school.email)) {
      const { emailApplicationToSchool } = await import("./schoolApplicationForm.js");
      await emailApplicationToSchool({ school, data: _emailData(lead), applicantPhone: lead.parentPhone || "", _fromLeads: true });
      results.push({ phone: school.applicationForm?.notifyEmail || school.email, ok: true, channel: "email" });
    }
  } catch (e) { console.warn("[SCHOOL LEAD] email:", e.message); }

  await _recordNotify(lead._id, results.filter(r => r.channel !== "email" || r.ok));
  // Admin: how this school received it (masked or full, which template / buttons, per number)
  if (reportDeliveryOn()) {
    reportSchoolDelivery({
      school, type: "quote",
      event: _isEnq(lead) ? `💬 Enquiry ${lead.ref}` : `📝 Application ${lead.ref}`,
      label: schoolLabel(school, lead),
      parent: lead.parentPhone || "", parentName: lead.parentName || "",
      parentShown: _alertNo(lead) || "A parent",
      reason: lead.lockedAtSend === true ? ((await lockReason(school)) || "trial") : "",
      results: results.map(r => ({ ...r, channel: r.channel === "email" ? "email"
        : r.channel === "template" ? `${_isEnq(lead) ? ENQ_TEMPLATE : APP_TEMPLATE} template (${_isEnq(lead) ? "View Enquiry" : "View Application"} button)`
        : _channelLabel(r.channel) })),
      extra: _isEnq(lead) ? `Message: ${_msgOpen(lead) || lead.lockedAtSend === false ? _cut(lead.message, 120) : "hidden until activated"}` : `${_gradeLine(lead)}`,
      link: `/zq-admin/school-applications/${lead._id}`, subject: `sappdeliv:${lead._id}:${Date.now()}`
    }).catch(() => {});
  }
  return {
    sent: results.filter(r => r.ok && r.channel !== "email").map(r => ({ phone: r.phone, channel: r.channel })),
    failed: results.filter(r => !r.ok).map(r => ({ phone: r.phone, error: r.error })),
    phones
  };
}

function _emailData(lead) {
  return {
    studentName: lead.studentName, grade: lead.grade, dob: lead.dob,
    parentName: lead.parentName, parentPhone: displayZw(lead.parentPhone),
    intakeYear: lead.intakeYear,
    customAnswers: Object.fromEntries([
      ["Gender", lead.gender], ["Current school", lead.currentSchool], ["Day / boarding", lead.boarding],
      ["Relationship", lead.relationship], ["Parent email", lead.parentEmail], ["Address", lead.address],
      ["Notes", lead.notes], ["Reference", lead.ref]
    ].filter(([, v]) => v))
  };
}

// ── Organic traffic to TRIAL schools ─────────────────────────────────────────
// One lead per enquiry even though schoolNotifications calls once per number.
const _onceMap = new Map();
function _once(key, fn) {
  const now = Date.now();
  for (const [k, v] of _onceMap) if (now - v.at > 10 * 60 * 1000) _onceMap.delete(k);
  const hit = _onceMap.get(key);
  if (hit) return hit.p;
  const p = fn().catch(e => { _onceMap.delete(key); throw e; });
  _onceMap.set(key, { at: now, p });
  return p;
}

/**
 * A parent enquiry / visit request / place enquiry for a TRIAL school, coming
 * through services/schoolNotifications.js (called per school number). Creates
 * (once) an enquiry lead and alerts THIS number with the View Enquiry card.
 */
export async function routeLockedEnquiry({ school, schoolPhone, schoolLabelText = "", parentRaw = "", message = "", enquiryType = "message", grade = "", adminNote = true }) {
  try {
    const SOA = await _SOA();
    const parentPhone = phoneIn(parentRaw);
    const parentName = String(parentRaw || "").replace(/\(.*?\)/g, "").replace(/\+?\d[\d\s-]{7,}\d/g, "").trim();
    const branch = _branchFromLabel(school, schoolLabelText);
    const key = `${school._id}|${enquiryType}|${parentPhone || parentName}|${String(message).slice(0, 120)}|${grade}`;
    const lead = await _once(key, async () => {
      const recent = await SOA.findOne({ schoolId: school._id, kind: "enquiry", dedupeKey: key,
        createdAt: { $gt: new Date(Date.now() - 10 * 60 * 1000) } }).lean();
      if (recent) return recent;
      const r = await createSchoolApplication({
        schoolId: school._id, branchId: branch ? branch.id : "", kind: "enquiry", enquiryType,
        message: message || (enquiryType === "visit" ? "Would like to visit the school." : enquiryType === "place" ? `Asking about a place${grade ? " in " + grade : ""}.` : "Parent enquiry"),
        grade, parentName: parentName.slice(0, 80), parentPhone: parentPhone && parentPhone.length >= 11 ? parentPhone : "",
        source: "whatsapp", createdBy: "parent", dedupeKey: key
      }, { notify: false });
      return r.lead;
    });
    const res = await _notifyLeadToPhone(lead, school, normZw(schoolPhone));
    // An admin's copy is not a school number: don't queue cards / nudges for it
    const _schoolNo = schoolNotifyPhones(school, lead.branchId).includes(normZw(schoolPhone));
    if (_schoolNo || !(await _isAdmin(schoolPhone))) await _recordNotify(lead._id, [{ phone: normZw(schoolPhone), ...res }]);
    if (adminNote) _activity({
      type: "quote", kind: "school_trial_enquiry", phone: parentPhone || "",
      title: `💬 Enquiry for trial school ${school.schoolName}`,
      detail: `${lead.ref} · ${_aboutLine(lead)} · held behind the $${UNLOCK_PRICE} activation`,
      subject: `sapp:${lead._id}`, link: `/zq-admin/school-applications/${lead._id}`
    });
    // Truthy either way (the lead is stored); the details feed the admin delivery report
    return { ok: !!res.ok, channel: res.ok ? _channelLabel(res.channel) : "", error: res.error || "",
             ref: lead.ref, leadId: String(lead._id), shown: _alertNo(lead) || "A parent" };
  } catch (e) {
    console.warn("[SCHOOL LEAD] routeLockedEnquiry:", e.message);
    return false;
  }
}

/**
 * A completed WhatsApp / web application for a TRIAL school. Returns true when
 * it was stored as a locked lead and the school alerted (caller then skips its
 * full-detail email + WhatsApp). Paid / inactive schools → false (unchanged).
 */
export async function routeLockedSchoolApplication({ school, data = {}, parentPhone = "", source = "whatsapp" }) {
  try {
    if (!school || !(await isContactsLocked(school))) return false;
    let branchId = "";
    try {
      const UserSession = (await import("../models/userSession.js")).default;
      const s = await UserSession.findOne({ phone: normZw(parentPhone) }, { tempData: 1 }).lean();
      if (String(s?.tempData?.sfaqSchoolId || "") === String(school._id)) branchId = s?.tempData?.sfaqBranchId || "";
    } catch (_) {}
    const pp = normZw(data.parentPhone && !/^(same|this)$/i.test(String(data.parentPhone)) ? data.parentPhone : parentPhone);
    const extra = data.customAnswers && typeof data.customAnswers === "object"
      ? Object.entries(data.customAnswers).map(([q, a]) => `${q}: ${a}`).join("\n") : "";
    await createSchoolApplication({
      schoolId: school._id, branchId, kind: "application",
      studentName: data.studentName || "Student", grade: data.grade, dob: data.dob, intakeYear: data.intakeYear,
      gender: data.gender, currentSchool: data.currentSchool || data.previousSchool,
      parentName: data.parentName, parentPhone: pp.length >= 11 ? pp : "", parentEmail: data.parentEmail,
      address: data.address, notes: [data.notes, extra].filter(Boolean).join("\n"),
      source, createdBy: "parent"
    }, { notify: true });
    return true;
  } catch (e) {
    console.warn("[SCHOOL LEAD] routeLockedSchoolApplication:", e.message);
    return false;
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// WhatsApp screens
// ═════════════════════════════════════════════════════════════════════════════
function _whyLocked(access) {
  return access.reason === "inactive" ? "isn't fully activated yet"
       : access.reason === "expired"  ? "subscription has ended"
       : "is on a trial";
}
const DIV = "────────────";
function _lockedText(school, lead) {
  const enq = _isEnq(lead);
  const body =
    `🔒 *${_Noun(lead)} preview* · ${lead.ref}\n` +
    `${DIV}\n` +
    `🏫 ${schoolLabel(school, lead)}\n` +
    (enq ? `📝 ${_aboutLine(lead)}\n` : `🎓 ${_gradeLine(lead)}\n`) +
    (!enq || lead.studentName ? `👤 Student: ${maskName(lead.studentName)}\n` : "") +
    (lead.parentName ? `👪 ${enq ? "From" : "Parent"}: ${maskName(lead.parentName)}\n` : "") +
    (lead.parentPhone ? `📞 Contact: ${maskPhone(lead.parentPhone)}\n` : "") +
    (lead.parentEmail ? `✉️ Email: ${maskEmail(lead.parentEmail)}\n` : "") +
    (enq && lead.message ? (_msgOpen(lead) ? `💬 Message: ${_cut(lead.message, 500)}\n` : `💬 Message: 🔒 ${_wordCount(lead.message)} words waiting\n`) : "") +
    `📅 Received: ${fmtWhen(lead.createdAt)}\n` +
    `${DIV}\n` +
    (_msgOpen(lead)
      ? `Activate your school plan to see this parent's number and reply - plus every enquiry and application after it.\n\n`
      : enq
      ? `Activate your school plan to read this message and see the parent's number so you can reply - plus every enquiry and application after it.\n\n`
      : `Activate your school plan to open this application in full - the parent's number, every detail and the PDF to download - plus every application after it.\n\n`) +
    `💳 *$${UNLOCK_PRICE} / year* · pay with EcoCash · opens straight away`;
  return _cut(body, 1020);
}

function _fullText(school, lead) {
  const p = lead.parentPhone;
  const enq = _isEnq(lead);
  const opt = (cond, line) => (cond ? line : null);   // null = leave the line out
  const lines = [
    `${_icon(lead)} *${_Noun(lead)}* · ${lead.ref}`,
    DIV,
    `🏫 ${schoolLabel(school, lead)}`,
    enq ? `📝 ${_aboutLine(lead)}` : `🎓 Grade: ${_gradeLine(lead)}`,
    opt(!enq || lead.studentName, `👤 Student: *${lead.studentName || "-"}*`),
    opt(lead.dob, `🎂 Date of birth: ${lead.dob}`),
    opt(lead.gender, `⚧ Gender: ${lead.gender}`),
    opt(lead.boarding, `🏠 Day / boarding: ${lead.boarding}`),
    opt(lead.currentSchool, `🏫 Current school: ${lead.currentSchool}`),
    "",
    opt(lead.parentName, `👪 ${enq ? "From" : "Parent / guardian"}: *${lead.parentName}*${lead.relationship ? ` (${lead.relationship})` : ""}`),
    opt(p, `📞 Phone: *${displayZw(p)}*`),
    opt(lead.parentEmail, `✉️ Email: ${lead.parentEmail}`),
    opt(lead.address, `📍 Address: ${lead.address}`),
    opt(enq && lead.message, `\n💬 *Message:*\n${lead.message}`),
    opt(lead.notes, `\n📝 Notes: ${lead.notes}`),
    "",
    `📅 Received: ${fmtWhen(lead.createdAt)}`,
    DIV,
    opt(p, `💬 ${enq ? "Reply" : "WhatsApp the parent"}: https://wa.me/${normZw(p)}`)
  ].filter(l => l !== null);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 4000);
}

async function _sendPdf(from, lead, school) {
  try {
    const buf = await buildApplicationPdf(lead, school);
    const FormData = (await import("form-data")).default;
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", "application/pdf");
    form.append("file", buf, { filename: `Application-${lead.ref}.pdf`, contentType: "application/pdf" });
    const up = await axios.post(
      `https://graph.facebook.com/${GRAPH_API_VERSION}/${PHONE_NUMBER_ID}/media`, form,
      { headers: { ...form.getHeaders(), Authorization: `Bearer ${ACCESS_TOKEN}` }, maxBodyLength: Infinity }
    );
    const id = up.data?.id;
    if (!id) throw new Error("no media id");
    await sendDocument(from, {
      id, filename: `Application-${lead.ref}.pdf`,
      caption: `📄 ${lead.studentName} - ${lead.grade || "application"} (${lead.ref})`
    });
    return true;
  } catch (e) {
    console.warn("[SCHOOL LEAD] PDF send:", _errText(e));
    return false;
  }
}

const _unlockButtons = (lead, listId = "sapp_list") => [
  { id: `sapp_pay_${lead._id}`, title: "🔓 Activate & Open" },
  { id: listId, title: listId === "sapp_list_enq" ? "📋 All Enquiries" : "📋 All Applications" },
  { id: "main_menu_back", title: "🏠 Menu" }
];

/** Open one lead (button tap "sapp_open_<id>"). */
export async function openApplication(from, leadId) {
  const SOA = await _SOA();
  const School = await _School();
  if (!_isId(leadId)) { await sendText(from, "❌ That link is not valid. Reply *applications* or *enquiries* to see your list."); return true; }
  const lead = await SOA.findById(leadId).lean();
  if (!lead || lead.status === "closed") {
    await sendText(from, "This is no longer available. Reply *applications* or *enquiries* to see your list.");
    return true;
  }
  const school = await School.findById(lead.schoolId).lean();
  if (!school || !(await _allowed(from, lead, school))) {
    await sendText(from, `This ${_noun(lead)} belongs to another school.`);
    return true;
  }
  SOA.updateOne({ _id: lead._id }, { $pull: { pendingCardPhones: normZw(from) } }).catch(() => {});

  const access = await _canOpen(lead, school);
  const listId = _isEnq(lead) ? "sapp_list_enq" : "sapp_list";

  if (!access.unlocked) {
    const r = await SOA.findOneAndUpdate({ _id: lead._id },
      { $inc: { lockedHits: 1 }, $set: { lastLockedHitAt: new Date() } }, { new: true }).lean();
    _activity({
      type: "view", kind: "school_app_locked", phone: from,
      title: `🔒 ${school.schoolName} tried to open ${_isEnq(lead) ? "an enquiry" : "an application"}`,
      detail: `${lead.ref} · ${_aboutLine(lead)} · ${access.label} · tried ${r?.lockedHits || 1}× - ready for the $${UNLOCK_PRICE} activation`,
      subject: `sapp:${lead._id}`, link: `/zq-admin/school-applications/${lead._id}`
    });
    await sendButtons(from, { text: _lockedText(school, lead), buttons: _unlockButtons(lead, listId) });
    return true;
  }

  // ── Unlocked: full lead (+ PDF for applications) ───────────────────────────
  await sendText(from, _fullText(school, lead));
  if (!_isEnq(lead)) await _sendPdf(from, lead, school);
  const first = !lead.firstOpenedAt;
  await SOA.updateOne({ _id: lead._id }, {
    $inc: { openCount: 1 },
    $set: { ...(first ? { firstOpenedAt: new Date() } : {}), ...(lead.status === "new" ? { status: "opened" } : {}) }
  });
  if (first) {
    _activity({
      type: "view", kind: "school_app_opened", phone: from,
      title: `${_icon(lead)} ${school.schoolName} opened ${_isEnq(lead) ? "an enquiry" : "an application"}`,
      detail: `${lead.ref} · ${lead.studentName || lead.parentName || ""} · ${_aboutLine(lead)}`,
      subject: `sapp_open:${lead._id}`, link: `/zq-admin/school-applications/${lead._id}`, skipWhatsApp: true
    });
    if (lead.parentPhone && lead.source === "admin_web") {
      try {
        const { captureSchoolContact } = await import("./schoolApplicationForm.js");
        await captureSchoolContact({
          schoolId: school._id, phone: lead.parentPhone, source: _isEnq(lead) ? "enquiry" : "apply",
          extraData: _isEnq(lead)
            ? { parentName: lead.parentName || null }
            : { parentName: lead.parentName || null, studentName: lead.studentName, gradeInterest: lead.grade || null,
                converted: true, appliedAt: lead.createdAt, applicationData: _emailData(lead) }
        });
      } catch (_) {}
    }
  }
  const first1 = (lead.studentName || lead.parentName || "the parent").split(" ")[0];
  await sendButtons(from, {
    text: _isEnq(lead) ? `Reply to ${first1} on WhatsApp, then mark it replied.` : `What next for ${first1}'s application?`,
    buttons: [
      ...(lead.status !== "contacted" ? [{ id: `sapp_done_${lead._id}`, title: _isEnq(lead) ? "✅ Mark Replied" : "✅ Mark Contacted" }] : []),
      { id: listId, title: _isEnq(lead) ? "📋 All Enquiries" : "📋 All Applications" },
      { id: "main_menu_back", title: "🏠 Menu" }
    ]
  });
  return true;
}

/** List of online applications / enquiries for the schools this number belongs to. */
export async function showApplicationsList(from, { renderLegacy = null, fallbackEmpty = false, kind = "" } = {}) {
  const SOA = await _SOA();
  const schools = await _schoolsForPhone(from);
  if (!schools.length) return false;
  const ids = schools.map(s => s._id);
  const base = { schoolId: { $in: ids }, status: { $ne: "closed" } };
  if (kind === "enquiry") base.kind = "enquiry";
  else if (kind === "application") base.kind = { $ne: "enquiry" };
  const leads = await SOA.find(base).sort({ createdAt: -1 }).limit(8).lean();
  const enqWord = kind === "enquiry";
  const title = enqWord ? "💬 *Enquiries*" : kind === "application" ? "📝 *Online Applications*" : "📝 *Enquiries & Applications*";
  if (!leads.length) {
    if (fallbackEmpty) { await sendText(from, `${title}\n\nNothing here yet.`); return true; }
    return false;
  }
  const me = normZw(from);
  const total = await SOA.countDocuments(base);
  const fresh = await SOA.countDocuments({ ...base, status: "new" });

  const accessBySchool = {};
  for (const s of schools) accessBySchool[String(s._id)] = await schoolAppAccess(s);
  const anyLocked = leads.some(l => !l.forceOpen && !accessBySchool[String(l.schoolId)]?.unlocked);

  const rows = leads.map(l => {
    const open = l.forceOpen || accessBySchool[String(l.schoolId)]?.unlocked;
    const who = l.kind === "enquiry"
      ? (open ? (l.parentName || displayZw(l.parentPhone) || "Parent") : (l.parentName ? maskName(l.parentName) : maskPhone(l.parentPhone)))
      : (open ? l.studentName : maskName(l.studentName));
    const tag = l.kind === "enquiry" ? (l.enquiryType === "visit" ? "Visit" : l.enquiryType === "place" ? "Place" : "Message") : (l.grade || "");
    return {
      id: `sapp_open_${l._id}`,
      title: _cut(`${open ? _icon(l) : "🔒"} ${l.ref}${tag ? " · " + tag : ""}`, 24),
      description: _cut(`${who} · ${_shortDate(l.createdAt)}${l.status === "new" ? " · NEW" : l.status === "contacted" ? " · done" : ""}`, 72)
    };
  });
  if (renderLegacy) rows.push({ id: "sapp_legacy", title: enqWord ? "💬 Earlier enquiries" : "💬 WhatsApp applicants",
    description: enqWord ? "Parents who contacted you before" : "Parents who applied on WhatsApp / web form" });
  const ownerSchool = schools.find(s => normZw(s.phone) === me);
  rows.push({ id: ownerSchool ? "school_account" : "main_menu_back", title: ownerSchool ? "⬅ Back to School" : "🏠 Main Menu" });

  const text =
    `${title} (${total})\n` +
    (fresh ? `🆕 ${fresh} new\n` : "") +
    `\nTap *Open* and choose one.` +
    (anyLocked ? `\n\n🔒 = preview - opens in full once your listing is fully activated.` : "");
  await sendList(from, { text, buttonLabel: "Open", sections: [{ title: enqWord ? "Enquiries" : "Applications", rows: rows.slice(0, 10) }] });
  return true;
}

async function _markContacted(from, leadId) {
  const SOA = await _SOA();
  const School = await _School();
  const lead = _isId(leadId) ? await SOA.findById(leadId).lean() : null;
  if (!lead) { await sendText(from, "Not found."); return true; }
  const school = await School.findById(lead.schoolId).lean();
  if (!school || !(await _allowed(from, lead, school))) { await sendText(from, `This ${_noun(lead)} belongs to another school.`); return true; }
  const access = await _canOpen(lead, school);
  if (!access.unlocked) return openApplication(from, leadId);
  await SOA.updateOne({ _id: lead._id }, { $set: { status: "contacted", contactedAt: new Date() } });
  const listId = _isEnq(lead) ? "sapp_list_enq" : "sapp_list";
  await sendButtons(from, {
    text: `✅ *${lead.ref}* marked as ${_isEnq(lead) ? "replied" : "contacted"}.`,
    buttons: [{ id: listId, title: _isEnq(lead) ? "📋 All Enquiries" : "📋 All Applications" }, { id: "main_menu_back", title: "🏠 Menu" }]
  });
  return true;
}

// Card for numbers that got a no-button template - sent on their next message
async function _deliverPendingCard(from) {
  const SOA = await _SOA();
  const School = await _School();
  const me = normZw(from);
  const leads = await SOA.find({ pendingCardPhones: me, status: { $ne: "closed" } }).sort({ createdAt: -1 }).limit(5).lean();
  if (!leads.length) return false;
  await SOA.updateMany({ pendingCardPhones: me }, { $pull: { pendingCardPhones: me } });
  const latest = leads[0];
  const school = await School.findById(latest.schoolId).lean();
  if (!school) return false;
  if (leads.length === 1) {
    await sendButtons(from, { text: _newCardText(school, latest), buttons: _cardButtons(latest, school) });
  } else {
    await sendButtons(from, {
      text: `📬 *${leads.length} parents are waiting for you*\n\n` +
        leads.map(l => `• ${l.ref} · ${_aboutLine(l)} · ${_shortDate(l.createdAt)}`).join("\n") +
        `\n\nThey contacted your school through ZimQuote.`,
      buttons: [{ id: `sapp_open_${latest._id}`, title: "📄 Open Latest" }, { id: "sapp_list", title: "📋 View All" }]
    });
  }
  return true;
}

/** Locked notice for Who Viewed Me / earlier enquiries lists (trial schools). */
export async function sendTrialContactsCta(from, school, what = "contacts") {
  const words = what === "enquiries" ? "read parents' messages and see their numbers"
              : what === "applications" ? "see each applicant's details and number"
              : "see the full number of every parent who viewed you";
  await sendButtons(from, {
    text: `🔒 Parent names and numbers are hidden until your school plan is activated.\n\n` +
      `Activate your school plan to ${words} - and follow up with them directly.\n\n` +
      `💳 *$${UNLOCK_PRICE} / year* · pay with EcoCash · opens straight away`,
    buttons: [{ id: `sapp_pkg_${school._id}`, title: "🔓 Activate Now" }, { id: "main_menu_back", title: "🏠 Menu" }]
  });
}

async function _startTutorSignup(from) {
  try {
    const SP = (await import("../models/supplierProfile.js")).default;
    const me = await SP.findOne({ phone: { $in: _variants(from) }, profileType: "tutor" }, { _id: 1, active: 1 }).lean();
    if (me) {
      await sendButtons(from, {
        text: `🧑‍🏫 You're already listed as a tutor on ZimQuote${me.active ? "" : " - activate your listing so parents can find you"}.`,
        buttons: [{ id: "my_supplier_account", title: "🏪 My Listing" }, { id: "main_menu_back", title: "🏠 Menu" }]
      });
      return true;
    }
    const { handleIncomingMessage } = await import("./chatbotEngine.js");
    await handleIncomingMessage({ from, action: "reg_type_tutor" });
    return true;
  } catch (e) {
    console.warn("[TUTOR SIGNUP]", e.message);
    await sendButtons(from, { text: "🧑‍🏫 List your lessons on ZimQuote - tap below to start.", buttons: [{ id: "reg_type_tutor", title: "🧑‍🏫 List as Tutor" }] });
    return true;
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// ACTIVATION + ECOCASH (any school number can pay - owner or staff contact)
//   [🔓 Activate & Open]  sapp_pay_<leadId> / sapp_pkg_<schoolId>  → package card
//   [💳 Pay with EcoCash] sapp_payeco_<schoolId>                   → ask number
//   number typed / [📱 Use This Number] sapp_paysame              → Paynow prompt
//   auto-poll 3 min + [✅ I've Approved] sapp_paycheck             → confirm
//   paid → school active 12 months, trial ended, lead opened in full,
//          other school numbers told "🎉 You're fully activated"
// ═════════════════════════════════════════════════════════════════════════════
async function _UserSession() { return (await import("../models/userSession.js")).default; }
const _tmpMemo = new Map();   // one UserSession read per inbound message
async function _getTemp(from, fresh = false) {
  const k = normZw(from);
  const hit = _tmpMemo.get(k);
  if (!fresh && hit && Date.now() - hit.at < 1500) return hit.v;
  let v = {};
  try {
    const US = await _UserSession();
    const s = await US.findOne({ phone: k }, { "tempData.sappPay": 1, "tempData.sappNudge": 1 }).lean();
    v = { pay: s?.tempData?.sappPay || null, nudge: s?.tempData?.sappNudge || null };
  } catch (_) {}
  _tmpMemo.set(k, { at: Date.now(), v });
  if (_tmpMemo.size > 5000) _tmpMemo.clear();
  return v;
}
async function _getPay(from) { return (await _getTemp(from, true)).pay; }
async function _setPay(from, v) {
  _tmpMemo.delete(normZw(from));
  const US = await _UserSession();
  if (v) await US.updateOne({ phone: normZw(from) }, { $set: { "tempData.sappPay": v } }, { upsert: true });
  else   await US.updateOne({ phone: normZw(from) }, { $unset: { "tempData.sappPay": "" } });
}

function _planEnd(from = new Date()) {
  const d = new Date(from);
  return new Date(d.getFullYear() + 1, d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
}

async function _schoolForPayer(from, schoolId) {
  const School = await _School();
  if (!_isId(schoolId)) return null;
  const school = await School.findById(schoolId).lean();
  if (!school) return null;
  if (await _isAdmin(from)) return school;
  const mine = await _schoolsForPhone(from);
  return mine.some(s => String(s._id) === String(school._id)) ? school : null;
}

/** Package card: what they get + the price, before any money moves. */
async function _showPackage(from, school, leadId = "") {
  const acc = await schoolAppAccess(school);
  if (acc.unlocked && acc.reason !== "override") {
    if (leadId) return openApplication(from, leadId);
    await sendText(from, `✅ ${school.schoolName} is already fully activated.`);
    return true;
  }
  const SOA = await _SOA();
  const waiting = await SOA.countDocuments({ schoolId: school._id, status: "new" });
  await _setPay(from, { schoolId: String(school._id), leadId: leadId || "", stage: "package", at: Date.now() });
  await sendButtons(from, {
    text:
      `🎓 *ZimQuote School Plan* · Basic · 1 year
` +
      `${DIV}
` +
      `🏫 ${school.schoolName}
` +
      `💵 *$${UNLOCK_PRICE}* · one payment · valid until ${_planEnd().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
` +
      `${DIV}
` +
      `✅ Open every application & enquiry in full
` +
      `✅ Parents' numbers - call or WhatsApp them back
` +
      `✅ Download applications as PDF
` +
      `✅ See who viewed your profile (full numbers)
` +
      `✅ Stay listed in school search & school groups
` +
      (waiting ? `
📬 *${waiting}* waiting for you right now.
` : "") +
      `
Pay with EcoCash - the payment prompt comes straight to your phone.`,
    buttons: [
      { id: `sapp_payeco_${school._id}`, title: "💳 Pay with EcoCash" },
      ...(leadId ? [{ id: `sapp_open_${leadId}`, title: "⬅ Back" }] : [{ id: "main_menu_back", title: "🏠 Menu" }])
    ]
  });
  return true;
}

async function _askEcoNumber(from, school, keep = {}) {
  await _setPay(from, { ...keep, schoolId: String(school._id), stage: "number", at: Date.now() });
  await sendButtons(from, {
    text:
      `📱 *Enter your EcoCash number*

` +
      `The $${UNLOCK_PRICE} payment prompt for *${school.schoolName}* will be sent to this number.

` +
      `Type it like *0771234567*, or tap *Use This Number* to pay from ${displayZw(from)}.`,
    buttons: [
      { id: "sapp_paysame",   title: "📱 Use This Number" },
      { id: "sapp_paycancel", title: "❌ Cancel" }
    ]
  });
  return true;
}

function _ecoNorm(raw = "") {
  let n = String(raw || "").replace(/\D+/g, "");
  if (n.startsWith("263") && n.length === 12) n = "0" + n.slice(3);
  if (n.length === 9 && n.startsWith("7")) n = "0" + n;
  return /^07\d{8}$/.test(n) ? n : "";
}

function _isPaid(st) {
  if (!st) return false;
  const s = String(st.status || "").toLowerCase();
  if (s === "paid" || s === "awaiting delivery" || s === "delivered") return true;
  if (typeof st.paid === "function") { try { return !!st.paid(); } catch (_) { return false; } }
  return st.paid === true;
}
function _isFailed(st) {
  const s = String(st?.status || "").toLowerCase();
  return ["cancelled", "canceled", "failed", "disputed", "refunded"].includes(s);
}

const _polls = new Map();   // reference → interval
async function _startEcoPayment(from, school, ecocash, keep = {}) {
  const SSP = await _SSP();
  const reference = `SCHA-${String(school._id).slice(-6)}-${Date.now()}`;
  await SSP.create({
    phone: normZw(school.phone) || normZw(from), schoolId: school._id,
    tier: "basic", plan: "annual", amount: UNLOCK_PRICE, originalAmount: UNLOCK_PRICE,
    currency: "USD", reference, status: "pending", paymentMethod: "ecocash"
  });
  let result;
  try {
    const paynow = (await import("./paynow.js")).default;
    const payment = paynow.createPayment(reference, "school@zimquote.co.zw");
    payment.currency = "USD";
    payment.add(`ZimQuote School Plan basic (annual) - ${school.schoolName}`.slice(0, 100), UNLOCK_PRICE);
    result = await paynow.sendMobile(payment, ecocash, "ecocash");
  } catch (e) {
    console.error("[SCHOOL PAY] start:", _errText(e));
    result = null;
  }
  if (!result?.success || !result?.pollUrl) {
    await SSP.updateOne({ reference }, { $set: { status: "failed" } }).catch(() => {});
    await _askEcoNumber(from, school, keep);
    await sendText(from, `❌ The EcoCash prompt could not be sent to *${ecocash}*${result?.error ? ` (${String(result.error).slice(0, 80)})` : ""}.

Check the number and send it again.`);
    return true;
  }
  await SSP.updateOne({ reference }, { $set: { pollUrl: result.pollUrl, ecocashPhone: ecocash } }).catch(() => {});
  await _setPay(from, { ...keep, schoolId: String(school._id), stage: "pending", reference, pollUrl: result.pollUrl, ecocash, at: Date.now() });
  await sendButtons(from, {
    text:
      `💳 *EcoCash prompt sent to ${ecocash}*

` +
      `Amount: *$${UNLOCK_PRICE}*
` +
      `Package: *ZimQuote School Plan · Basic · 1 year*
` +
      `School: ${school.schoolName}

` +
      `👉 Check your phone and enter your EcoCash PIN to approve.
` +
      `Everything opens as soon as the payment is confirmed. ✅`,
    buttons: [
      { id: "sapp_paycheck",  title: "✅ I've Approved" },
      { id: "sapp_paycancel", title: "❌ Cancel" }
    ]
  });
  _pollPayment(from, reference, result.pollUrl);
  _activity({
    type: "quote", kind: "school_pay_start", phone: from,
    title: `💳 ${school.schoolName} started the $${UNLOCK_PRICE} EcoCash activation`,
    detail: `EcoCash ${ecocash} · ref ${reference}`, subject: `schpay:${reference}`,
    link: `/zq-admin/schools/${school._id}`
  });
  return true;
}

function _pollPayment(from, reference, pollUrl) {
  if (_polls.has(reference)) return;
  let attempts = 0;
  const iv = setInterval(async () => {
    attempts++;
    try {
      const paynow = (await import("./paynow.js")).default;
      const st = await paynow.pollTransaction(pollUrl);
      if (_isPaid(st)) { clearInterval(iv); _polls.delete(reference); await _completeSchoolPayment(reference, from); return; }
      if (_isFailed(st)) {
        clearInterval(iv); _polls.delete(reference);
        await _failPayment(from, reference, `The EcoCash payment was ${String(st.status).toLowerCase()}.`);
        return;
      }
    } catch (e) { console.warn("[SCHOOL PAY] poll:", _errText(e)); }
    if (attempts >= 18) {
      clearInterval(iv); _polls.delete(reference);
      const pay = await _getPay(from);
      if (pay?.reference === reference && pay.stage === "pending") {
        await sendButtons(from, {
          text: `⏰ *We haven't received the EcoCash confirmation yet.*

If you approved it, tap *I've Approved* and we'll check again. Otherwise you can send a new prompt.`,
          buttons: [
            { id: "sapp_paycheck", title: "✅ I've Approved" },
            { id: `sapp_payeco_${pay.schoolId}`, title: "🔄 New Prompt" }
          ]
        }).catch(() => {});
      }
    }
  }, 10000);
  iv.unref?.();
  _polls.set(reference, iv);
}

async function _failPayment(from, reference, why) {
  const SSP = await _SSP();
  await SSP.updateOne({ reference, status: "pending" }, { $set: { status: "failed" } }).catch(() => {});
  const pay = await _getPay(from);
  const sid = pay?.schoolId || "";
  await sendButtons(from, {
    text: `❌ ${why}

No money was taken. You can try again any time.`,
    buttons: sid ? [{ id: `sapp_payeco_${sid}`, title: "🔄 Try Again" }, { id: "main_menu_back", title: "🏠 Menu" }]
                 : [{ id: "main_menu_back", title: "🏠 Menu" }]
  }).catch(() => {});
}

/** Mark the payment paid and activate the school. Idempotent. */
async function _completeSchoolPayment(reference, from) {
  const SSP = await _SSP();
  const School = await _School();
  const _iv = _polls.get(reference); if (_iv) { clearInterval(_iv); _polls.delete(reference); }
  const now = new Date();
  const ends = _planEnd(now);
  const pay = await SSP.findOneAndUpdate({ reference, status: "pending" },
    { $set: { status: "paid", paidAt: now, endsAt: ends } }, { new: true }).lean();
  if (!pay) return false;                       // already handled
  const school = await School.findById(pay.schoolId).lean();
  if (!school) return false;
  const set = {
    active: true, subscriptionPlan: "annual", subscriptionEndsAt: ends,
    trialActive: false, trialEndedAt: now,
    ...(school.applicationsAccess === "unlocked" ? {} : { applicationsAccess: "auto" }),
    ...(school.tier === "featured" ? {} : { tier: "basic" })
  };
  await School.updateOne({ _id: school._id }, { $set: set });   // → schoolProfile hook announces to the other numbers
  clearLockCache();

  const state = await _getPay(from);
  await _setPay(from, null);
  await sendText(from,
    `🎉 *Payment confirmed - thank you!*

` +
    `🏫 *${school.schoolName}* is now fully activated.
` +
    `Plan: *ZimQuote School Plan · Basic*
` +
    `Paid: *$${UNLOCK_PRICE}* · Ref ${reference}
` +
    `Active until: *${ends.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}*

` +
    `Parents' numbers, enquiries and applications now open in full.`);
  _activity({
    type: "quote", kind: "school_paid", phone: from,
    title: `💰 ${school.schoolName} paid $${UNLOCK_PRICE} (EcoCash) - fully activated`,
    detail: `Ref ${reference} · active until ${fmtWhen(ends)}`, subject: `schpaid:${reference}`,
    link: `/zq-admin/schools/${school._id}`
  });
  try {
    if (state?.leadId && _isId(state.leadId)) await openApplication(from, state.leadId);
    else if (!(await showApplicationsList(from, { kind: "" }))) await sendButtons(from, {
      text: "What would you like to do next?",
      buttons: [{ id: "school_contacts", title: "👀 Who Viewed Me" }, { id: "main_menu_back", title: "🏠 Menu" }]
    });
  } catch (_) {}
  return true;
}

async function _checkPayment(from) {
  const pay = await _getPay(from);
  if (!pay?.reference || !pay.pollUrl) {
    await sendText(from, "There's no EcoCash payment waiting. Tap *Activate & Open* on an application to start one.");
    return true;
  }
  try {
    const paynow = (await import("./paynow.js")).default;
    const st = await paynow.pollTransaction(pay.pollUrl);
    if (_isPaid(st)) { await _completeSchoolPayment(pay.reference, from); return true; }
    if (_isFailed(st)) { await _failPayment(from, pay.reference, `The EcoCash payment was ${String(st.status).toLowerCase()}.`); await _setPay(from, null); return true; }
  } catch (e) { console.warn("[SCHOOL PAY] check:", _errText(e)); }
  await sendButtons(from, {
    text: `⏳ *Not confirmed yet.*

Please approve the EcoCash prompt on *${pay.ecocash || "your phone"}* (enter your PIN), then tap *I've Approved* again.`,
    buttons: [{ id: "sapp_paycheck", title: "✅ I've Approved" }, { id: `sapp_payeco_${pay.schoolId}`, title: "🔄 New Prompt" }]
  });
  _pollPayment(from, pay.reference, pay.pollUrl);
  return true;
}

/** Payment actions + the typed EcoCash number. Returns true when handled. */
async function _handlePayment(from, raw, a) {
  if (a.startsWith("sapp_pay_")) {
    const SOA = await _SOA();
    const id = a.slice("sapp_pay_".length);
    const lead = _isId(id) ? await SOA.findById(id).lean() : null;
    if (!lead) { await sendText(from, "This is no longer available."); return true; }
    const school = await _schoolForPayer(from, lead.schoolId);
    if (!school) { await sendText(from, "This belongs to another school."); return true; }
    return _showPackage(from, school, String(lead._id));
  }
  if (a.startsWith("sapp_pkg_")) {
    const school = await _schoolForPayer(from, a.slice("sapp_pkg_".length));
    if (!school) { await sendText(from, "We couldn't find your school. Type *menu*."); return true; }
    return _showPackage(from, school, "");
  }
  if (a.startsWith("sapp_payeco_")) {
    const school = await _schoolForPayer(from, a.slice("sapp_payeco_".length));
    if (!school) { await sendText(from, "We couldn't find your school. Type *menu*."); return true; }
    const cur = await _getPay(from);
    return _askEcoNumber(from, school, { leadId: cur?.schoolId === String(school._id) ? (cur.leadId || "") : "" });
  }
  if (a === "sapp_paycheck") return _checkPayment(from);
  if (a === "sapp_paycancel") {
    const cur = await _getPay(from);
    if (cur?.reference) {
      const SSP = await _SSP();
      await SSP.updateOne({ reference: cur.reference, status: "pending" }, { $set: { status: "failed" } }).catch(() => {});
      const iv = _polls.get(cur.reference); if (iv) { clearInterval(iv); _polls.delete(cur.reference); }
    }
    await _setPay(from, null);
    await sendButtons(from, { text: "Payment cancelled. Nothing was charged.", buttons: [{ id: "main_menu_back", title: "🏠 Menu" }] });
    return true;
  }

  const pay = (a === "sapp_paysame" || !a.includes("_")) ? await _getPay(from) : null;
  if (!pay || pay.stage !== "number") {
    if (a === "sapp_paysame") { await sendText(from, "That payment has expired. Tap *Activate & Open* again to start."); return true; }
    return false;
  }
  if (Date.now() - Number(pay.at || 0) > PAY_TTL_MS) { await _setPay(from, null); return false; }

  const school = await _schoolForPayer(from, pay.schoolId);
  if (!school) { await _setPay(from, null); return false; }
  let eco = "";
  if (a === "sapp_paysame" || a === "same") eco = _ecoNorm(from);
  else if (/^[\d\s+()-]+$/.test(raw) && /\d/.test(raw)) eco = _ecoNorm(raw);   // any number attempt
  else if (["cancel", "stop"].includes(a)) return _handlePayment(from, raw, "sapp_paycancel");
  else { await _setPay(from, null); return false; }        // they moved on (menu, hi, back...) - let the bot answer
  if (!eco) {
    await sendText(from, `❌ That doesn't look like an EcoCash number.

Send it like *0771234567*, or tap *Use This Number*.`);
    return true;
  }
  return _startEcoPayment(from, school, eco, { leadId: pay.leadId || "" });
}

// ── Masked alerts that carry an Activate button ──────────────────────────────
/**
 * Profile view for a TRIAL school (from services/schoolNotifications.js).
 * In the 24h window → card with [🔓 Activate & View]; otherwise the button
 * template ZQ_SCHOOL_VIEW_TEMPLATE. Returns false when neither could be sent
 * (caller then sends the normal masked alert and an Activate card follows on
 * the school's next message).
 */
// Why the last button alert to a number fell back (shown to the admins)
const _viewErr = new Map();
export function lastViewAlertError(phone) { return _viewErr.get(normZw(phone)) || ""; }
export async function sendTrialViewAlert({ school, phone, parentShown = "A parent", label = "", ts = "", via = "", headline = "" }) {
  const to = normZw(phone);
  const name = label || school.schoolName;
  const how = via || "ZimQuote school search";
  if (await _inWindow(to)) {
    try {
      await sendButtons(to, {
        text: `👀 *${headline || "A parent viewed your school profile"}*\n\n🏫 ${name}\n📞 ${parentShown}\n⏰ ${ts || fmtWhen(new Date())}\n\n` +
              `Activate your school plan to see their full number and contact them.`,
        buttons: [{ id: `sapp_pkg_${school._id}`, title: "🔓 Activate & View" }, { id: "school_contacts", title: "👀 Who Viewed Me" }]
      });
      return { ok: true, channel: "buttons (in 24h window)" };
    } catch (_) {}
  }
  // Outside the window: a 👀 card template ONLY if one is set in .env
  // (ZQ_SCHOOL_VIEW_CARD) - school_view_card / school_view_alert were filed as
  // Marketing, so by default views go straight to zq_view_alert_btn below.
  if (process.env.ZQ_SCHOOL_VIEW_CARD) {
    try {
      const LA = await import("./zqLeadAlerts.js");
      const r = await LA.sendFirst(to, [{ name: process.env.ZQ_SCHOOL_VIEW_CARD,
        vars: [name, parentShown, ts || fmtWhen(new Date())], payloads: [`sapp_pkg_${school._id}`, "school_contacts"] }]);
      if (r.ok) { _viewErr.delete(to); return { ok: true, channel: `${r.name} template (same card + buttons)` }; }
      if (r.error) _viewErr.set(to, r.error);
    } catch (e) { _viewErr.set(to, _errText(e)); }
  }
  // Next: approved zq_view_alert - See Visitor opens the 🔓 Activate card (like View Application)
  try {
    const LA = await import("./zqLeadAlerts.js");
    const r = await LA.sendLockedViewAlert(to, { label: name, visitor: parentShown, via: how,
      ts: ts || fmtWhen(new Date()), activate: `sapp_pkg_${school._id}`, later: "main_menu_back" });
    if (r.ok) { _viewErr.delete(to); return { ok: true, channel: `${r.name || "zq_view_alert"} template (See Visitor button)` }; }
    if (r.error) { _viewErr.set(to, r.error); console.warn(`[SCHOOL VIEW] button templates: ${r.error}`); }
  } catch (e) { _viewErr.set(to, _errText(e)); console.warn(`[SCHOOL VIEW] button templates: ${_errText(e)}`); }
  if (VIEW_TEMPLATE) {
    try {
      await _sendTemplate(to, VIEW_TEMPLATE, [name, parentShown, ts || fmtWhen(new Date())], [`sapp_pkg_${school._id}`]);
      return { ok: true, channel: `${VIEW_TEMPLATE} template (Activate button)` };
    }
    catch (e) { console.warn(`[SCHOOL VIEW] ${VIEW_TEMPLATE}: ${_errText(e)}`); }
  }
  if (schoolNotifyPhones(school).includes(to) || !(await _isAdmin(to))) noteActivateNudge(to, school._id).catch(() => {});
  return false;
}

/** Remember to show this school number an Activate card on its next message. */
export async function noteActivateNudge(phone, schoolId) {
  try {
    const US = await _UserSession();
    await US.updateOne({ phone: normZw(phone) },
      { $set: { "tempData.sappNudge.schoolId": String(schoolId), "tempData.sappNudge.at": Date.now() } }, { upsert: true });
    _tmpMemo.delete(normZw(phone));
  } catch (_) {}
}

// Activate card on the next message (at most once every 20h, never blocks the message)
async function _deliverNudge(from) {
  const { nudge } = await _getTemp(from);
  if (!nudge?.schoolId || !nudge.at) return false;
  if (nudge.sentAt && (nudge.sentAt >= nudge.at || Date.now() - nudge.sentAt < 20 * 3600 * 1000)) return false;
  const US = await _UserSession();
  await US.updateOne({ phone: normZw(from) }, { $set: { "tempData.sappNudge.sentAt": Date.now() } });
  _tmpMemo.delete(normZw(from));
  const School = await _School();
  const school = _isId(nudge.schoolId) ? await School.findById(nudge.schoolId).lean() : null;
  if (!school || !(await isContactsLocked(school))) return false;
  let views = 0, waiting = 0;
  try {
    const SC = (await import("../models/schoolContact.js")).default;
    views = await SC.countDocuments({ schoolId: school._id, lastSeen: { $gt: new Date(Date.now() - 7 * 864e5) } });
  } catch (_) {}
  try { waiting = await (await _SOA()).countDocuments({ schoolId: school._id, status: "new" }); } catch (_) {}
  await sendButtons(from, {
    text: `🔓 *Parents are looking at ${school.schoolName}*\n\n` +
      (views ? `👀 ${views} profile view${views === 1 ? "" : "s"} this week\n` : "") +
      (waiting ? `📬 ${waiting} enquir${waiting === 1 ? "y / application" : "ies / applications"} waiting\n` : "") +
      `\nTheir names, numbers and messages are hidden until you activate your school plan ($${UNLOCK_PRICE}/year, EcoCash).`,
    buttons: [{ id: `sapp_pkg_${school._id}`, title: "🔓 Activate Now" }, { id: "school_contacts", title: "👀 Who Viewed Me" }]
  });
  return true;
}

/** First locked (trial) school this number belongs to, or null. */
async function _lockedSchoolFor(from, { trialOnly = false } = {}) {
  const mine = await _schoolsForPhone(from);
  for (const s of mine) {
    if (trialOnly ? (await lockReason(s)) === "trial" : await isContactsLocked(s)) return s;
  }
  return null;
}

const TUTOR_SIGNUP_WORDS = new Set(["tutor signup", "tutor sign up", "list as tutor", "list as a tutor", "become a tutor", "register as tutor", "register as a tutor", "i am a tutor", "im a tutor", "i'm a tutor"]);

/**
 * Chatbot early hook (services/chatbotEngine.js, next to the reviews hook).
 * Returns true when the message was fully handled.
 */
export async function handleSchoolAppMessage({ from, action, renderLegacy = null, renderLegacyEnquiries = null }) {
  try {
    const raw = typeof action === "string" ? action.trim() : "";
    if (!raw) return false;
    const a = raw.toLowerCase();

    if (a.startsWith("sapp_open_")) return await openApplication(from, a.slice("sapp_open_".length));
    // Any "activate / renew / plan" tap from a TRIAL school → the same simple
    // package → EcoCash flow (works for the main number and staff numbers)
    if (a === "school_pay_plan" || a.startsWith("school_plan_") || a === "school_activate" || a === "activate") {
      // Trial schools only: unpaid (inactive) schools keep their existing
      // Activate Listing flow from the school menu (the 🔓 buttons on alerts still
      // take them to the $100 EcoCash card).
      const ls = await _lockedSchoolFor(from, { trialOnly: true });
      if (ls) return await _showPackage(from, ls, "");
      if (a === "activate") return false;
      return false;
    }
    if (a.startsWith("sapp_pay") || a.startsWith("sapp_pkg_") || !a.includes("_")) {
      if (await _handlePayment(from, raw, a)) return true;
    }
    if (a.startsWith("sapp_done_")) return await _markContacted(from, a.slice("sapp_done_".length));
    if (TUTOR_SIGNUP_WORDS.has(a.replace(/\s+/g, " "))) return await _startTutorSignup(from);

    if (a === "sapp_list" || a === "applications" || a === "my applications") {
      if (await showApplicationsList(from, { renderLegacy, kind: a === "sapp_list" ? "" : "application" })) return true;
      if (a === "sapp_list") {
        if (renderLegacy) { await renderLegacy(); return true; }
        await sendText(from, "📝 Nothing here yet."); return true;
      }
      return false;
    }
    if (a === "sapp_list_enq" || a === "enquiries" || a === "my enquiries") {
      if (await showApplicationsList(from, { renderLegacy: renderLegacyEnquiries, kind: "enquiry" })) return true;
      if (a === "sapp_list_enq") {
        if (renderLegacyEnquiries) { await renderLegacyEnquiries(); return true; }
        await sendText(from, "💬 No enquiries yet."); return true;
      }
      return false;
    }
    if (a === "sapp_legacy") {
      if (renderLegacy) { await renderLegacy(); return true; }
      return showApplicationsList(from, { fallbackEmpty: true });
    }
    if (a === "school_applications") {
      return await showApplicationsList(from, { renderLegacy, kind: "application" });   // false → existing list
    }
    if (a === "school_enquiries") {
      return await showApplicationsList(from, { renderLegacy: renderLegacyEnquiries, kind: "enquiry" });
    }

    // A school number that got a no-button template: show the card on their next
    // message. Typed text (not button ids, not numbers like an EcoCash number) is
    // consumed so they land on the card; anything else carries on as normal.
    const SOA = await _SOA();
    if (await SOA.exists({ pendingCardPhones: normZw(from) })) {
      const delivered = await _deliverPendingCard(from);
      if (delivered && !/^[\d\s+()-]+$/.test(raw) && !raw.includes("_")) return true;
    }
    // Masked profile-view alert without a button earlier → Activate card now
    // (typed messages only; the message itself still gets its normal reply)
    if (!raw.includes("_") && !/^[\d\s+()-]+$/.test(raw)) await _deliverNudge(from).catch(() => {});
    return false;
  } catch (e) {
    console.error("[SCHOOL LEAD HOOK]", e.message);
    return false;
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// After payment: "your enquiries & applications are open"
// ═════════════════════════════════════════════════════════════════════════════
const _scheduled = new Map();
export function scheduleUnlockAnnouncement(schoolId, delays = [20000, 75000]) {
  const key = String(schoolId);
  clearLockCache();
  if (_scheduled.has(key)) return;
  _scheduled.set(key, true);
  let i = 0;
  const run = async () => {
    let done = false;
    try { done = await announceUnlockedApplications(key); } catch (e) { console.warn("[SCHOOL LEAD] announce:", e.message); }
    i++;
    if (!done && i < delays.length) setTimeout(run, delays[i]).unref?.();
    else _scheduled.delete(key);
  };
  setTimeout(run, delays[0]).unref?.();
}

/** Returns true when there is nothing more to do (announced or nothing waiting). */
export async function announceUnlockedApplications(schoolId) {
  const SOA = await _SOA();
  const School = await _School();
  const school = await School.findById(schoolId).lean();
  if (!school) return true;
  const waiting = await SOA.find({ schoolId: school._id, status: "new", lockedAtSend: true, unlockAnnouncedAt: null })
    .sort({ createdAt: -1 }).limit(10).lean();
  if (!waiting.length) return true;
  const access = await schoolAppAccess(school);
  if (!access.unlocked) return false;      // payment record may not be "paid" yet - try again later
  clearLockCache();

  const marked = await SOA.updateMany({ _id: { $in: waiting.map(l => l._id) }, unlockAnnouncedAt: null },
    { $set: { unlockAnnouncedAt: new Date() } });
  if (!marked.modifiedCount) return true;

  const nEnq = waiting.filter(_isEnq).length, nApp = waiting.length - nEnq;
  const what = [nEnq ? `${nEnq} enquir${nEnq === 1 ? "y" : "ies"}` : "", nApp ? `${nApp} application${nApp === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
  const list = waiting.slice(0, 6).map(l => `• ${l.ref} · ${_aboutLine(l)} · ${_shortDate(l.createdAt)}`).join("\n");
  const text = `🎉 *You're fully activated!*\n\n` +
    `${what} ${waiting.length === 1 ? "is" : "are"} waiting for ${school.schoolName}:\n${list}` +
    (waiting.length > 6 ? `\n…and ${waiting.length - 6} more` : "") +
    `\n\nOpen them to see each parent's number${nApp ? " and download the PDFs" : ""}. Who Viewed Me now shows full numbers too.`;
  for (const phone of schoolNotifyPhones(school)) {
    try {
      await sendButtons(phone, { text, buttons: [{ id: `sapp_open_${waiting[0]._id}`, title: "📄 Open Latest" }, { id: "sapp_list", title: "📋 View All" }] });
    } catch (_) {}
  }
  _activity({
    type: "view", kind: "school_app_unlocked", phone: school.phone,
    title: `🎉 ${school.schoolName} activated - leads unlocked`,
    detail: `${what} now open`,
    subject: `sapp_unlock:${school._id}`, link: `/zq-admin/school-applications?school=${school._id}`
  });
  return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// PDF (pdfkit - already used by routes/supplierAdmin.js receipts)
// ═════════════════════════════════════════════════════════════════════════════
export async function buildApplicationPdf(lead, school) {
  const PDFDocument = (await import("pdfkit")).default;
  const doc = new PDFDocument({ size: "A4", margin: 48, info: { Title: `${_Noun(lead)} ${lead.ref}`, Author: "ZimQuote" } });
  const chunks = [];
  doc.on("data", c => chunks.push(c));
  const done = new Promise((res, rej) => { doc.on("end", () => res(Buffer.concat(chunks))); doc.on("error", rej); });

  const W = doc.page.width - 96;
  doc.rect(0, 0, doc.page.width, 92).fill("#0f5132");
  doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(20).text(_isEnq(lead) ? "Parent Enquiry" : "Student Application", 48, 28, { width: W });
  doc.font("Helvetica").fontSize(11).text(schoolLabel(school, lead), 48, 56, { width: W });
  doc.fillColor("#111111");
  doc.y = 112;

  const meta = `Reference: ${lead.ref}     Received: ${fmtWhen(lead.createdAt)}`;
  doc.font("Helvetica").fontSize(10).fillColor("#555555").text(meta, 48, doc.y, { width: W });
  doc.moveDown(1);

  const section = (title, rows) => {
    rows = rows.filter(([, v]) => v);
    if (!rows.length) return;
    if (doc.y > doc.page.height - 160) doc.addPage();
    doc.font("Helvetica-Bold").fontSize(12).fillColor("#0f5132").text(title.toUpperCase(), 48, doc.y, { width: W });
    doc.moveTo(48, doc.y + 2).lineTo(48 + W, doc.y + 2).strokeColor("#cfe3d8").lineWidth(1).stroke();
    doc.moveDown(0.6);
    for (const [k, v] of rows) {
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(10).fillColor("#333333").text(k, 48, y, { width: 150 });
      doc.font("Helvetica").fontSize(10).fillColor("#111111").text(String(v), 205, y, { width: W - 157 });
      doc.y = Math.max(doc.y, y + 14) + 4;
    }
    doc.moveDown(0.8);
  };

  if (_isEnq(lead)) section("Enquiry", [["Type", _aboutLine(lead)], ["Message", lead.message]]);
  section("Student", [
    ["Full name", lead.studentName], ["Grade / form", lead.grade], ["Intake", lead.intakeYear],
    ["Date of birth", lead.dob], ["Gender", lead.gender], ["Day / boarding", lead.boarding],
    ["Current school", lead.currentSchool]
  ]);
  section("Parent / guardian", [
    ["Name", lead.parentName], ["Relationship", lead.relationship],
    ["Phone / WhatsApp", lead.parentPhone ? displayZw(lead.parentPhone) : ""],
    ["Email", lead.parentEmail], ["Address", lead.address]
  ]);
  section("Notes", [["Notes", lead.notes]]);
  section("School", [["School", schoolLabel(school, lead)], ["Location", [school.suburb, school.city].filter(Boolean).join(", ")]]);

  doc.moveDown(1);
  doc.font("Helvetica").fontSize(9).fillColor("#777777")
    .text("Submitted through ZimQuote - zimquote.co.zw. Please contact the parent to confirm receipt and share next steps.", 48, doc.y, { width: W });
  doc.end();
  return done;
}
