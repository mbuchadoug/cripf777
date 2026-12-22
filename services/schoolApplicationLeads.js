// services/schoolApplicationLeads.js
// ═════════════════════════════════════════════════════════════════════════════
// ONLINE APPLICATIONS FOR SCHOOLS - "pending applicant" alerts with a soft unlock
//
// Flow
//   1. Admin fills an application for a parent at /zq-admin/school-applications/new
//      (routes/schoolApplicationsAdmin.js) → createSchoolApplication()
//   2. Every school number (primary + notification contacts + branch contacts +
//      application-form notify phone) is told "📝 New application received":
//        • in the 24h window → interactive card  [📄 View Application] [📋 All Applications]
//        • outside the window → template ZQ_SCHOOL_APP_TEMPLATE (default
//          "school_new_application") with a "View Application" quick-reply button
//        • template not approved yet → the approved "school_new_lead" template, and
//          the button card is delivered automatically the moment they reply
//   3. The school taps View Application → openApplication()
//        • fully activated ($100/year)  → full application + parent number +
//          WhatsApp link + PDF download
//        • trial / not activated / expired → masked preview (names, number, email
//          masked) + [🔓 Open with EcoCash] which runs the existing $100/year
//          EcoCash activation (school_plan_basic_annual in schoolRegistration.js)
//   4. Once the EcoCash payment is confirmed, the school gets "🎉 Your applications
//      are open" with a button to the waiting applications (schoolProfile hook →
//      announceUnlockedApplications()).
//
// Access (schoolAppAccess) - SchoolProfile.applicationsAccess:
//   "auto"     (default) open when the listing is active and not expired
//   "locked"   trial: preview only. Auto-switches back to "auto" as soon as a paid
//              subscription payment (≥ ZQ_SCHOOL_APP_MIN_PAID, default $50) is
//              recorded after the lock (EcoCash or admin manual activation)
//   "unlocked" always open (admin override)
//   One application can also be sent "open" to a locked school (forceOpen).
//
// Never throws into the chatbot - every public entry point catches its errors.
// ═════════════════════════════════════════════════════════════════════════════
import axios from "axios";
import mongoose from "mongoose";
import { sendText, sendButtons, sendList, sendDocument } from "./metaSender.js";

const GRAPH_API_VERSION = "v24.0";
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID || process.env.PHONE_NUMBER_ID;
const ACCESS_TOKEN    = process.env.META_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;

export const APP_TEMPLATE  = String(process.env.ZQ_SCHOOL_APP_TEMPLATE || "school_new_application").trim();
export const UNLOCK_PRICE  = 100;
const MIN_PAID   = Number(process.env.ZQ_SCHOOL_APP_MIN_PAID) || 50;
const WINDOW_MS  = 23 * 3600 * 1000;
const PLAN_BTN   = "school_plan_basic_annual";        // existing $100/year EcoCash flow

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

/** "Tatenda Moyo" → "T****** M***" */
export function maskName(name = "") {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "-";
  return words.map(w => w[0].toUpperCase() + "*".repeat(Math.min(6, Math.max(2, w.length - 1)))).join(" ");
}
/** "263771234567" → "077 *** **67" */
export function maskPhone(raw = "") {
  const d = normZw(raw);
  if (!d) return "-";
  if (d.startsWith("263") && d.length === 12) return `0${d.slice(3, 5)} *** **${d.slice(-2)}`;
  return `${d.slice(0, 3)} *** **${d.slice(-2)}`;
}
/** "rudo.moyo@gmail.com" → "r****@gmail.com" */
export function maskEmail(e = "") {
  const s = String(e || "").trim();
  const at = s.indexOf("@");
  if (at < 1) return s ? "****" : "-";
  return s[0] + "****" + s.slice(at);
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
// Access rules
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
    return !!(await SSP.exists({
      $and: [
        { $or: [{ schoolId: school._id }, { phone: { $in: _variants(school.phone) } }] },
        { status: "paid" },
        { amount: { $gte: MIN_PAID } },
        { $or: [{ paidAt: { $gt: t } }, { paidAt: null, updatedAt: { $gt: t } }] }
      ]
    }));
  } catch (_) { return false; }
}

/**
 * Can this school open applications right now?
 * @returns {Promise<{unlocked:boolean, reason:string, label:string, mode:string}>}
 */
export async function schoolAppAccess(school) {
  const mode = ["locked", "unlocked"].includes(school?.applicationsAccess) ? school.applicationsAccess : "auto";
  const out = (unlocked, reason) => ({ unlocked, reason, label: REASON_LABEL[reason] || reason, mode });
  if (!school) return out(false, "inactive");
  if (mode === "unlocked") return out(true, "override");

  const expired = school.subscriptionEndsAt && new Date(school.subscriptionEndsAt).getTime() < Date.now();

  if (mode === "locked") {
    // A real payment recorded after the lock (EcoCash or admin "paid") opens it
    // again and hands control back to the normal rule.
    if (school.active && !expired && await _paidAfter(school, school.applicationsLockedAt)) {
      try {
        const School = await _School();
        await School.updateOne({ _id: school._id, applicationsAccess: "locked" }, { $set: { applicationsAccess: "auto" } });
      } catch (_) {}
      return out(true, "paid");
    }
    return out(false, school.active ? (expired ? "expired" : "trial") : "inactive");
  }

  if (!school.active) return out(false, "inactive");
  if (expired)        return out(false, "expired");
  return out(true, "active");
}

/** Default for the admin form: should a new application to this school be locked? */
export async function suggestLock(school) {
  if (!school) return true;
  if (school.applicationsAccess === "locked")   return true;
  if (school.applicationsAccess === "unlocked") return false;
  if (!school.active) return true;
  const yearAgo = new Date(Date.now() - 400 * 24 * 3600 * 1000);
  return !(await _paidAfter(school, yearAgo));
}

/** Set a school's access mode (admin). */
export async function setSchoolAppAccess(schoolId, mode) {
  const School = await _School();
  const m = ["auto", "locked", "unlocked"].includes(mode) ? mode : "auto";
  const set = { applicationsAccess: m };
  if (m === "locked") set.applicationsLockedAt = new Date();
  await School.updateOne({ _id: schoolId }, { $set: set });
  if (m !== "locked") scheduleUnlockAnnouncement(schoolId, [3000]);
  return m;
}

async function _canOpen(lead, school) {
  if (lead?.forceOpen) return { unlocked: true, reason: "override", label: "Sent open by admin", mode: "lead" };
  return schoolAppAccess(school);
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
function _makeRef(id) { return "APP-" + String(id).slice(-5).toUpperCase(); }

/**
 * Create an application for a school and alert the school.
 * @param {object} data   student/parent fields + schoolId (+ branchId)
 * @param {object} opts   { lock: true|false|"auto", forceOpen, notify=true, confirmParent=false }
 * @returns {{ lead, notify, access }}
 */
export async function createSchoolApplication(data = {}, opts = {}) {
  const School = await _School();
  const SOA = await _SOA();
  if (!_isId(data.schoolId)) throw new Error("Choose a school.");
  const school = await School.findById(data.schoolId).lean();
  if (!school) throw new Error("School not found.");
  const studentName = String(data.studentName || "").trim();
  if (studentName.length < 2) throw new Error("Student name is required.");
  const parentPhone = normZw(data.parentPhone);
  if (data.parentPhone && parentPhone.length < 11) throw new Error("Parent phone number looks wrong - use 0771234567 or 263771234567.");

  const branch = data.branchId ? (school.branches || []).find(b => String(b.id) === String(data.branchId)) : null;

  // Trial lock: lock the school (if not already) so the preview + unlock shows
  if (opts.lock === true && school.applicationsAccess !== "locked") {
    await School.updateOne({ _id: school._id }, { $set: { applicationsAccess: "locked", applicationsLockedAt: new Date() } });
    school.applicationsAccess = "locked";
    school.applicationsLockedAt = new Date();
  }

  const clip = (v, n = 200) => String(v || "").trim().slice(0, n);
  const lead = new SOA({
    schoolId: school._id,
    schoolName: school.schoolName,
    branchId: branch ? String(branch.id) : "",
    branchName: branch ? branch.name : "",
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
  lead.ref = _makeRef(lead._id);
  const access = await _canOpen(lead, school);
  lead.lockedAtSend = !access.unlocked;
  await lead.save();

  let notify = { sent: [], failed: [] };
  if (opts.notify !== false) notify = await notifySchoolOfApplication(lead._id);

  if (opts.confirmParent && parentPhone) {
    try {
      if (await _inWindow(parentPhone)) {
        await sendText(parentPhone,
          `✅ *Application sent - ${schoolLabel(school, lead)}*\n\n` +
          `👤 ${lead.studentName}${lead.grade ? ` · ${lead.grade}` : ""}\n🔖 Ref: ${lead.ref}\n\n` +
          `The school has been notified and will contact you on this number. Type *menu* for more schools.`);
        notify.parent = "sent";
      } else notify.parent = "outside 24h window - not sent";
    } catch (e) { notify.parent = "failed: " + _errText(e); }
  }
  return { lead: lead.toObject(), notify, access };
}

function _newAppCardText(school, lead) {
  return `📝 *New application received*\n\n` +
    `🏫 ${schoolLabel(school, lead)}\n` +
    `🎓 ${_gradeLine(lead)}\n` +
    `🔖 Ref: ${lead.ref}\n` +
    `📅 ${fmtWhen(lead.createdAt)}\n\n` +
    `A parent has applied to your school through ZimQuote. Tap *View Application* to open it.`;
}
const _cardButtons = id => [
  { id: `sapp_open_${id}`, title: "📄 View Application" },
  { id: "sapp_list",       title: "📋 All Applications" }
];

/**
 * Tell every school number about an application (template-first outside the
 * 24h window). Safe to call again ("Resend" in admin).
 */
export async function notifySchoolOfApplication(leadId) {
  const SOA = await _SOA();
  const School = await _School();
  const lead = await SOA.findById(leadId);
  if (!lead) return { sent: [], failed: [{ phone: "-", error: "application not found" }] };
  const school = await School.findById(lead.schoolId).lean();
  if (!school) return { sent: [], failed: [{ phone: "-", error: "school not found" }] };

  const phones = schoolNotifyPhones(school, lead.branchId);
  const label = schoolLabel(school, lead);
  const ts = fmtWhen(lead.createdAt);
  const log = [], pending = [], sent = [], failed = [];

  for (const phone of phones) {
    let ok = false, channel = "", error = "";
    // 1) Inside the window - interactive card with buttons
    if (await _inWindow(phone)) {
      try { await sendButtons(phone, { text: _newAppCardText(school, lead), buttons: _cardButtons(lead._id) }); ok = true; channel = "card"; }
      catch (e) { error = _errText(e); }
    }
    // 2) Template with a "View Application" button (delivers any time)
    if (!ok && APP_TEMPLATE) {
      try { await _sendTemplate(phone, APP_TEMPLATE, [label, _gradeLine(lead), lead.ref, ts], [`sapp_open_${lead._id}`]); ok = true; channel = "template"; }
      catch (e) { error = `${APP_TEMPLATE}: ${_errText(e)}`; }
    }
    // 3) Approved fallback template - the button card follows on their next message
    if (!ok) {
      try {
        await _sendTemplate(phone, "school_new_lead", [label, "Online applicant", `New online application (Ref ${lead.ref})`, "ZimQuote online application", ts]);
        ok = true; channel = "lead_template"; pending.push(phone);
      } catch (e) { error += ` | school_new_lead: ${_errText(e)}`; }
    }
    // 4) Last resort - plain text (only lands inside the window)
    if (!ok) {
      try {
        await sendText(phone, _newAppCardText(school, lead) + `\n\nReply *applications* to see it.`);
        ok = true; channel = "text"; pending.push(phone);
      } catch (e) { error += ` | text: ${_errText(e)}`; }
    }
    log.push({ phone, channel: ok ? channel : "failed", ok, error: ok ? "" : error.slice(0, 300), at: new Date() });
    (ok ? sent : failed).push(ok ? { phone, channel } : { phone, error });
    console.log(`[SCHOOL APP] ${lead.ref} → ${phone}: ${ok ? channel : "FAILED " + error}`);
  }

  // Email: full details only when the school can open it
  try {
    const access = await _canOpen(lead, school);
    if (access.unlocked && (school.applicationForm?.notifyEmail || school.email)) {
      const { emailApplicationToSchool } = await import("./schoolApplicationForm.js");
      await emailApplicationToSchool({ school, data: _emailData(lead), applicantPhone: lead.parentPhone || "" });
      log.push({ phone: school.applicationForm?.notifyEmail || school.email, channel: "email", ok: true, at: new Date() });
    }
  } catch (e) { console.warn("[SCHOOL APP] email:", e.message); }

  await SOA.updateOne({ _id: lead._id }, {
    $set: { notifiedAt: new Date() },
    $addToSet: { notifiedPhones: { $each: phones }, ...(pending.length ? { pendingCardPhones: { $each: pending } } : {}) },
    $push: { notifyLog: { $each: log, $slice: -60 } }
  });
  return { sent, failed, phones };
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

// ═════════════════════════════════════════════════════════════════════════════
// WhatsApp screens
// ═════════════════════════════════════════════════════════════════════════════
function _lockedText(school, lead, access, isOwner) {
  const why = access.reason === "inactive" ? "isn't fully activated yet"
            : access.reason === "expired"  ? "subscription has ended"
            : "is on a trial";
  const body =
    `🔒 *Application preview* · ${lead.ref}\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `🏫 ${schoolLabel(school, lead)}\n` +
    `🎓 ${_gradeLine(lead)}\n` +
    `👤 Student: ${maskName(lead.studentName)}\n` +
    (lead.parentName ? `👪 Parent: ${maskName(lead.parentName)}\n` : "") +
    (lead.parentPhone ? `📞 Contact: ${maskPhone(lead.parentPhone)}\n` : "") +
    (lead.parentEmail ? `✉️ Email: ${maskEmail(lead.parentEmail)}\n` : "") +
    `📅 Received: ${fmtWhen(lead.createdAt)}\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `Your ZimQuote listing ${why}, so applications open as a preview.\n\n` +
    `Complete your activation to open this application in full - the parent's number, every detail and the PDF to download - plus every application after it.\n\n` +
    (isOwner
      ? `💳 *$${UNLOCK_PRICE} / year* · EcoCash · opens straight away`
      : `💳 *$${UNLOCK_PRICE} / year* · activation is done from the school's main WhatsApp number (${maskPhone(school.phone)}). We've sent them the details.`);
  return _cut(body, 1020);
}

function _fullText(school, lead) {
  const p = lead.parentPhone;
  const opt = (cond, line) => (cond ? line : null);   // null = leave the line out
  const lines = [
    `📄 *Application* · ${lead.ref}`,
    `━━━━━━━━━━━━━━━━━━`,
    `🏫 ${schoolLabel(school, lead)}`,
    `🎓 Grade: ${_gradeLine(lead)}`,
    `👤 Student: *${lead.studentName}*`,
    opt(lead.dob, `🎂 Date of birth: ${lead.dob}`),
    opt(lead.gender, `⚧ Gender: ${lead.gender}`),
    opt(lead.boarding, `🏠 Day / boarding: ${lead.boarding}`),
    opt(lead.currentSchool, `🏫 Current school: ${lead.currentSchool}`),
    "",
    opt(lead.parentName, `👪 Parent / guardian: *${lead.parentName}*${lead.relationship ? ` (${lead.relationship})` : ""}`),
    opt(p, `📞 Phone: *${displayZw(p)}*`),
    opt(lead.parentEmail, `✉️ Email: ${lead.parentEmail}`),
    opt(lead.address, `📍 Address: ${lead.address}`),
    opt(lead.notes, `\n📝 Notes: ${lead.notes}`),
    "",
    `📅 Received: ${fmtWhen(lead.createdAt)}`,
    `━━━━━━━━━━━━━━━━━━`,
    opt(p, `💬 WhatsApp the parent: https://wa.me/${normZw(p)}`)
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
    console.warn("[SCHOOL APP] PDF send:", _errText(e));
    return false;
  }
}

/** Open one application (button tap "sapp_open_<id>"). */
export async function openApplication(from, leadId) {
  const SOA = await _SOA();
  const School = await _School();
  if (!_isId(leadId)) { await sendText(from, "❌ That application link is not valid. Reply *applications* to see your list."); return true; }
  const lead = await SOA.findById(leadId).lean();
  if (!lead || lead.status === "closed") {
    await sendText(from, "This application is no longer available. Reply *applications* to see your list.");
    return true;
  }
  const school = await School.findById(lead.schoolId).lean();
  if (!school || !(await _allowed(from, lead, school))) {
    await sendText(from, "This application belongs to another school.");
    return true;
  }
  // Delivered - no need for the "on next message" card any more
  SOA.updateOne({ _id: lead._id }, { $pull: { pendingCardPhones: normZw(from) } }).catch(() => {});

  const access = await _canOpen(lead, school);
  const isOwner = normZw(school.phone) === normZw(from);

  if (!access.unlocked) {
    const r = await SOA.findOneAndUpdate({ _id: lead._id },
      { $inc: { lockedHits: 1 }, $set: { lastLockedHitAt: new Date() } }, { new: true }).lean();
    _activity({
      type: "view", kind: "school_app_locked", phone: from,
      title: `🔒 ${school.schoolName} tried to open an application`,
      detail: `${lead.ref} · ${lead.grade || "grade not set"} · ${access.label} · tried ${r?.lockedHits || 1}× - ready for the $${UNLOCK_PRICE} activation`,
      subject: `sapp:${lead._id}`, link: `/zq-admin/school-applications/${lead._id}`
    });
    const buttons = isOwner
      ? [{ id: PLAN_BTN, title: "🔓 Open with EcoCash" }, { id: "sapp_list", title: "📋 All Applications" }, { id: "main_menu_back", title: "🏠 Menu" }]
      : [{ id: "sapp_list", title: "📋 All Applications" }, { id: "main_menu_back", title: "🏠 Menu" }];
    await sendButtons(from, { text: _lockedText(school, lead, access, isOwner), buttons });
    if (!isOwner && school.phone) {
      // Give the main number the same one-tap unlock (lands if they're in the window)
      sendButtons(normZw(school.phone), {
        text: _lockedText(school, lead, access, true),
        buttons: [{ id: PLAN_BTN, title: "🔓 Open with EcoCash" }, { id: "sapp_list", title: "📋 All Applications" }]
      }).catch(() => {});
    }
    return true;
  }

  // ── Unlocked: full application + PDF ───────────────────────────────────────
  await sendText(from, _fullText(school, lead));
  await _sendPdf(from, lead, school);
  const first = !lead.firstOpenedAt;
  await SOA.updateOne({ _id: lead._id }, {
    $inc: { openCount: 1 },
    $set: { ...(first ? { firstOpenedAt: new Date() } : {}), ...(lead.status === "new" ? { status: "opened" } : {}) }
  });
  if (first) {
    _activity({
      type: "view", kind: "school_app_opened", phone: from,
      title: `📄 ${school.schoolName} opened an application`,
      detail: `${lead.ref} · ${lead.studentName} · ${lead.grade || ""}`,
      subject: `sapp_open:${lead._id}`, link: `/zq-admin/school-applications/${lead._id}`, skipWhatsApp: true
    });
    if (lead.parentPhone) {
      try {
        const { captureSchoolContact } = await import("./schoolApplicationForm.js");
        await captureSchoolContact({
          schoolId: school._id, phone: lead.parentPhone, source: "apply",
          extraData: { parentName: lead.parentName || null, studentName: lead.studentName, gradeInterest: lead.grade || null,
                       converted: true, appliedAt: lead.createdAt, applicationData: _emailData(lead) }
        });
      } catch (_) {}
    }
  }
  await sendButtons(from, {
    text: `What next for ${lead.studentName.split(" ")[0]}'s application?`,
    buttons: [
      ...(lead.status !== "contacted" ? [{ id: `sapp_done_${lead._id}`, title: "✅ Mark Contacted" }] : []),
      { id: "sapp_list", title: "📋 All Applications" },
      { id: "main_menu_back", title: "🏠 Menu" }
    ]
  });
  return true;
}

/** List of online applications for the schools this number belongs to. */
export async function showApplicationsList(from, { renderLegacy = null, fallbackEmpty = false } = {}) {
  const SOA = await _SOA();
  const schools = await _schoolsForPhone(from);
  if (!schools.length) return false;
  const ids = schools.map(s => s._id);
  const leads = await SOA.find({ schoolId: { $in: ids }, status: { $ne: "closed" } }).sort({ createdAt: -1 }).limit(8).lean();
  if (!leads.length) {
    if (fallbackEmpty) { await sendText(from, "📝 *Online Applications*\n\nNo online applications yet."); return true; }
    return false;
  }
  const me = normZw(from);
  const total = await SOA.countDocuments({ schoolId: { $in: ids }, status: { $ne: "closed" } });
  const fresh = await SOA.countDocuments({ schoolId: { $in: ids }, status: "new" });

  const accessBySchool = {};
  for (const s of schools) accessBySchool[String(s._id)] = await schoolAppAccess(s);
  const anyLocked = leads.some(l => !l.forceOpen && !accessBySchool[String(l.schoolId)]?.unlocked);

  const rows = leads.map(l => {
    const open = l.forceOpen || accessBySchool[String(l.schoolId)]?.unlocked;
    const who = open ? l.studentName : maskName(l.studentName);
    return {
      id: `sapp_open_${l._id}`,
      title: `${open ? "📄" : "🔒"} ${l.ref}${l.grade ? " · " + l.grade : ""}`,
      description: `${who} · ${_shortDate(l.createdAt)}${l.status === "new" ? " · NEW" : l.status === "contacted" ? " · contacted" : ""}`
    };
  });
  if (renderLegacy) rows.push({ id: "sapp_legacy", title: "💬 WhatsApp applicants", description: "Parents who applied on WhatsApp / web form" });
  const ownerSchool = schools.find(s => normZw(s.phone) === me);
  rows.push({ id: ownerSchool ? "school_account" : "main_menu_back", title: ownerSchool ? "⬅ Back to School" : "🏠 Main Menu" });

  const text =
    `📝 *Online Applications* (${total})\n` +
    (fresh ? `🆕 ${fresh} new\n` : "") +
    `\nTap *Open* and choose an application.` +
    (anyLocked ? `\n\n🔒 = preview - opens in full once your listing is fully activated.` : "");
  await sendList(from, { text, buttonLabel: "Open", sections: [{ title: "Applications", rows: rows.slice(0, 10) }] });
  return true;
}

async function _markContacted(from, leadId) {
  const SOA = await _SOA();
  const School = await _School();
  const lead = _isId(leadId) ? await SOA.findById(leadId).lean() : null;
  if (!lead) { await sendText(from, "Application not found."); return true; }
  const school = await School.findById(lead.schoolId).lean();
  if (!school || !(await _allowed(from, lead, school))) { await sendText(from, "This application belongs to another school."); return true; }
  const access = await _canOpen(lead, school);
  if (!access.unlocked) return openApplication(from, leadId);
  await SOA.updateOne({ _id: lead._id }, { $set: { status: "contacted", contactedAt: new Date() } });
  await sendButtons(from, {
    text: `✅ *${lead.ref}* marked as contacted.`,
    buttons: [{ id: "sapp_list", title: "📋 All Applications" }, { id: "main_menu_back", title: "🏠 Menu" }]
  });
  return true;
}

// Card for numbers that got the fallback template (no button) - sent on their next message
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
    await sendButtons(from, { text: _newAppCardText(school, latest), buttons: _cardButtons(latest._id) });
  } else {
    await sendButtons(from, {
      text: `📝 *${leads.length} new applications received*\n\n` +
        leads.map(l => `• ${l.ref} · ${_gradeLine(l)} · ${_shortDate(l.createdAt)}`).join("\n") +
        `\n\nParents have applied to your school through ZimQuote.`,
      buttons: [{ id: `sapp_open_${latest._id}`, title: "📄 Open Latest" }, { id: "sapp_list", title: "📋 All Applications" }]
    });
  }
  return true;
}

/**
 * Chatbot early hook (services/chatbotEngine.js, next to the reviews hook).
 * Handles sapp_* buttons, "applications", the school menu "Applications" row
 * (when the school has online applications) and the pending card.
 * Returns true when the message was fully handled.
 */
export async function handleSchoolAppMessage({ from, action, renderLegacy = null }) {
  try {
    const raw = typeof action === "string" ? action.trim() : "";
    if (!raw) return false;
    const a = raw.toLowerCase();

    if (a.startsWith("sapp_open_")) return await openApplication(from, a.slice("sapp_open_".length));
    if (a.startsWith("sapp_done_")) return await _markContacted(from, a.slice("sapp_done_".length));
    if (a === "sapp_list" || a === "applications" || a === "my applications") {
      if (await showApplicationsList(from, { renderLegacy })) return true;
      if (a === "sapp_list") {
        if (renderLegacy) { await renderLegacy(); return true; }
        await sendText(from, "📝 No applications yet."); return true;
      }
      return false;   // "applications" typed by someone with no school - let the bot handle it
    }
    if (a === "sapp_legacy") {
      if (renderLegacy) { await renderLegacy(); return true; }
      return showApplicationsList(from, { fallbackEmpty: true });
    }
    if (a === "school_applications") {
      return await showApplicationsList(from, { renderLegacy });   // false → existing Applications list
    }

    // A school number that got the no-button template: show the card on their next
    // message. Typed text (not button ids, not numbers like an EcoCash PIN/number)
    // is consumed so they land on the card; anything else carries on as normal.
    const SOA = await _SOA();
    if (await SOA.exists({ pendingCardPhones: normZw(from) })) {
      const delivered = await _deliverPendingCard(from);
      if (delivered && !/^[\d\s+()-]+$/.test(raw) && !raw.includes("_")) return true;
    }
    return false;
  } catch (e) {
    console.error("[SCHOOL APP HOOK]", e.message);
    return false;
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// After payment: "your applications are open"
// ═════════════════════════════════════════════════════════════════════════════
const _scheduled = new Map();
export function scheduleUnlockAnnouncement(schoolId, delays = [20000, 75000]) {
  const key = String(schoolId);
  if (_scheduled.has(key)) return;
  _scheduled.set(key, true);
  let i = 0;
  const run = async () => {
    let done = false;
    try { done = await announceUnlockedApplications(key); } catch (e) { console.warn("[SCHOOL APP] announce:", e.message); }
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

  const marked = await SOA.updateMany({ _id: { $in: waiting.map(l => l._id) }, unlockAnnouncedAt: null },
    { $set: { unlockAnnouncedAt: new Date() } });
  if (!marked.modifiedCount) return true;

  const list = waiting.slice(0, 6).map(l => `• ${l.ref} · ${_gradeLine(l)} · ${_shortDate(l.createdAt)}`).join("\n");
  const text = `🎉 *Your applications are open!*\n\n` +
    `${waiting.length} application${waiting.length === 1 ? " is" : "s are"} waiting for ${school.schoolName}:\n${list}` +
    (waiting.length > 6 ? `\n…and ${waiting.length - 6} more` : "") +
    `\n\nOpen them to see each parent's number and download the PDF.`;
  for (const phone of schoolNotifyPhones(school)) {
    try {
      await sendButtons(phone, { text, buttons: [{ id: `sapp_open_${waiting[0]._id}`, title: "📄 Open Latest" }, { id: "sapp_list", title: "📋 All Applications" }] });
    } catch (_) {}
  }
  _activity({
    type: "view", kind: "school_app_unlocked", phone: school.phone,
    title: `🎉 ${school.schoolName} unlocked applications`,
    detail: `${waiting.length} waiting application(s) now open`,
    subject: `sapp_unlock:${school._id}`, link: `/zq-admin/school-applications?school=${school._id}`
  });
  return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// PDF (pdfkit - already used by routes/supplierAdmin.js receipts)
// ═════════════════════════════════════════════════════════════════════════════
export async function buildApplicationPdf(lead, school) {
  const PDFDocument = (await import("pdfkit")).default;
  const doc = new PDFDocument({ size: "A4", margin: 48, info: { Title: `Application ${lead.ref}`, Author: "ZimQuote" } });
  const chunks = [];
  doc.on("data", c => chunks.push(c));
  const done = new Promise((res, rej) => { doc.on("end", () => res(Buffer.concat(chunks))); doc.on("error", rej); });

  const W = doc.page.width - 96;
  doc.rect(0, 0, doc.page.width, 92).fill("#0f5132");
  doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(20).text("Student Application", 48, 28, { width: W });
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
