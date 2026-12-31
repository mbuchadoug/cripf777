// services/schoolNotifications.js
// ─── ZimQuote School Admin - WhatsApp Template Notifications ─────────────────
//
// Uses Meta template messages so notifications reach school admins even when
// they haven't messaged the bot in the last 24 hours.
// Falls back to plain sendText if template sending fails (within 24hr window).
//
// Templates must be pre-approved in Meta Business Manager before use.
// Template names must match exactly what was submitted to Meta.

import axios from "axios";
import { sendText } from "./metaSender.js";
import { isNavReplay } from "./navContext.js";

const GRAPH_API_VERSION = "v24.0";
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID || process.env.PHONE_NUMBER_ID;
const ACCESS_TOKEN    = process.env.META_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;

// ── Guard: warn loudly at startup if env vars are missing ────────────────────
if (!PHONE_NUMBER_ID) {
  console.error("[School Notify] ⚠️  No PHONE_NUMBER_ID found in environment (checked WHATSAPP_PHONE_NUMBER_ID, META_PHONE_NUMBER_ID, PHONE_NUMBER_ID). Template notifications will fail.");
}
if (!ACCESS_TOKEN) {
  console.error("[School Notify] ⚠️  No ACCESS_TOKEN found in environment (checked META_ACCESS_TOKEN, WHATSAPP_ACCESS_TOKEN). Template notifications will fail.");
}

// ── Helper: normalize Zimbabwean phone numbers to international format ────────
// Handles:  0771234567  → 263771234567
//           263771234567 → 263771234567  (already correct, no change)
//           +263771234567 → 263771234567 (strips the +)
function _normalizeZimPhone(raw = "") {
  let phone = String(raw).replace(/\D+/g, ""); // strip everything except digits
  if (phone.startsWith("0") && phone.length === 10) {
    phone = "263" + phone.slice(1);            // 0771234567 → 263771234567
  }
  return phone;
}

// ── Helper: current timestamp in readable format ──────────────────────────────
function _timestamp() {
  return new Date().toLocaleString("en-GB", {
    day:    "numeric",
    month:  "short",
    year:   "numeric",
    hour:   "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Harare"      // the server runs on UTC (alerts showed 15:27 for 17:27)
  });
}

// ── LOCKED schools (services/schoolApplicationLeads.js) ───────────────────────
// A school on TRIAL, or NOT ACTIVATED / EXPIRED (unpaid), is listed and
// searchable, but parent names / numbers are masked and enquiries are held
// behind the $100/year activation - every alert carries a 🔓 Activate button
// (in the 24h window: a buttons card; outside it: the approved zq_view_alert /
// zq_enquiry_alert / school_new_application templates). Paid schools get the
// full number exactly as before.
// The fan-out wrappers below already hold the school, so they leave a short
// hint (alert number + label → school) and the lock check uses that school
// directly instead of guessing it from the number - a number shared by several
// schools (or an admin line) can no longer pick the wrong school.
const _schoolHint = new Map();
function _hintSchool(phone, label, school) {
  if (!school || !school._id) return;
  _schoolHint.set(`${_normalizeZimPhone(phone)}|${label}`, { at: Date.now(), school });
  if (_schoolHint.size > 3000) _schoolHint.clear();
}
async function _leads() { return import("./schoolApplicationLeads.js"); }
// → { school, m, reason }  (reason "" = paid / sees everything; school may be null)
async function _lockInfo(schoolPhone, schoolName) {
  let m = null;
  try { m = await _leads(); } catch (e) { console.warn("[School Notify] leads module:", e.message); return { school: null, m: null, reason: "" }; }
  const why = async s => {
    if (!s) return "";
    if (typeof m.lockReason === "function") return (await m.lockReason(s)) || "";
    return (await m.isContactsLocked(s)) ? "trial" : "";
  };
  try {
    const h = _schoolHint.get(`${_normalizeZimPhone(schoolPhone)}|${schoolName}`);
    if (h && Date.now() - h.at < 60000) {
      let s = h.school;
      // A trimmed (projected) school doc can't say whether it's locked - reload it
      if (!("active" in s) || (!("trialActive" in s) && !("applicationsAccess" in s))) {
        try { s = (await (await import("../models/schoolProfile.js")).default.findById(s._id).lean()) || s; } catch (_) {}
      }
      return { school: s, m, reason: await why(s) };
    }
    const r = await m.lockForNotifyPhone(schoolPhone, schoolName);
    return { school: r?.school || null, m, reason: r?.school ? await why(r.school) : "" };
  } catch (e) {
    console.warn("[School Notify] lock check:", e.message);
    return { school: null, m, reason: "" };
  }
}
async function _trial(schoolPhone, schoolName) {
  const i = await _lockInfo(schoolPhone, schoolName);
  return i.reason && i.school ? i : null;
}
const _TRIAL_NOTE = "Complete your ZimQuote activation to see the full number - reply *menu*.";

// ── Delivery results (for the admin report) ──────────────────────────────────
// Numbers being alerted by a fan-out wrapper right now: the wrapper sends ONE
// admin report for all of them. A single-number call outside a wrapper reports
// for itself.
const _fanout = new Map();
const _copies = new Set();   // "phone|label" of admin copies in the current fan-out
function _inFanout(phone, label) {
  const t = _fanout.get(`${_normalizeZimPhone(phone)}|${label}`);
  return !!t && Date.now() - t < 120000;
}
function _res(to, info, shown, r) {
  return { phone: _normalizeZimPhone(to), ok: !!r?.ok, channel: r?.channel || "", error: r?.error || "",
           reason: info?.reason || "", shown: shown || "", school: info?.school || null };
}
// Template (no button), plain-text fallback. → { ok, channel, error }
async function _deliver(to, templateName, vars, fallbackText) {
  try {
    await _sendTemplate(to, templateName, vars);
    console.log(`[School Notify] ${templateName} sent to ${to}`);
    return { ok: true, channel: `${templateName} template` };
  } catch (err) {
    const why = err?.response?.data?.error?.message || err.message;
    console.warn(`[School Notify] ${templateName} failed for ${to} (${why}), falling back to sendText`);
    try {
      await sendText(to, fallbackText);
      return { ok: true, channel: "plain text (arrives only inside 24h)", error: `${templateName}: ${why}` };
    } catch (e) {
      console.warn(`[School Notify] fallback sendText also failed for ${to}: ${e.message}`);
      return { ok: false, channel: "", error: `${templateName}: ${why} | text: ${e?.response?.data?.error?.message || e.message}` };
    }
  }
}

// One admin alert: real parent number + how every school number got it.
// Falls back to the old one-line view alert if the leads module is older.
async function _report(school, { event, label = "", parent = "", results = [], type = "quote", kind = "", subject = "", extra = "", link = "" } = {}) {
  try {
    if (!school || isNavReplay()) return;
    const rs = (results || []).filter(Boolean);
    const first = rs.find(r => r.reason) || rs[0] || {};
    const m = await _leads().catch(() => null);
    if (type !== "view" && m?.reportDeliveryOn && !m.reportDeliveryOn()) return;
    if (m?.reportSchoolDelivery) {
      await m.reportSchoolDelivery({
        school, event, label, parent, parentShown: first.shown || "",
        reason: rs.length ? (first.reason || "") : null,
        results: rs.map(r => ({ phone: r.phone, ok: r.ok, channel: r.channel, error: r.error })),
        type, kind, subject, extra, link
      });
      return;
    }
    if (type === "view") _adminSchoolViewOld(school, parent, label && label !== school.schoolName ? label : "");
  } catch (e) { console.warn("[School Notify] admin report:", e.message); }
}
async function _selfReport(info, label, opts) {
  if (!info?.school) {
    // Unknown school: find it so the admins still get the report
    try { const i = await _lockInfo(opts.results?.[0]?.phone || "", label); info = i; } catch (_) {}
  }
  if (info?.school) await _report(info.school, { label, ...opts });
}

// ── Low-level: send a pre-approved Meta template message ──────────────────────
async function _sendTemplate(to, templateName, variables = []) {
  const phone = _normalizeZimPhone(to); // ← was: String(to).replace(/\D+/g, "")

  const components = variables.length
    ? [{
        type: "body",
        // Meta rejects template params containing newlines/tabs or 4+ spaces
        // (error 132018) - a parent's multi-line question used to fail here and
        // only reach the school if they happened to be inside the 24h window.
        parameters: variables.map(v => ({
          type: "text",
          text: (String(v ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim() || "-").slice(0, 1000)
        }))
      }]
    : [];

  await axios.post(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${PHONE_NUMBER_ID}/messages`,
    {
      messaging_product: "whatsapp",
      to:                phone,
      type:              "template",
      template: {
        name:       templateName,
        language:   { code: "en" },
        components
      }
    },
    {
      headers: {
        Authorization:  `Bearer ${ACCESS_TOKEN}`,
        "Content-Type": "application/json"
      }
    }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// INTERNAL: Fan out a notification to ALL registered notification contacts.
//
// school.notificationContacts = ["263771000001", "263772000002"]  (set by admin)
// If empty or missing, falls back to school.phone (the single primary number).
// Returns one delivery result per number (for the admin report).
//
// Usage:
//   await _notifyAll(school, (phone) => notifySchoolProfileView(phone, school.schoolName, parentPhone));
// ─────────────────────────────────────────────────────────────────────────────
function _fanBegin(phones, label, school) {
  for (const p of phones) {
    _hintSchool(p, label, school);
    const k = `${_normalizeZimPhone(p)}|${label}`;
    _fanout.set(k, Date.now());
  }
}
function _fanEnd(phones, label) {
  for (const p of phones) _fanout.delete(`${_normalizeZimPhone(p)}|${label}`);
  if (_fanout.size > 3000) _fanout.clear();
}
// Admin numbers that are not the school's own get the SAME alert (copy), so the
// admins see exactly what the school sees - template, buttons and masking.
async function _adminCopies(phones) {
  try { const m = await _leads(); return typeof m.adminCopyPhones === "function" ? await m.adminCopyPhones(phones) : []; }
  catch (_) { return []; }
}
async function _fanRun(phones, label, school, fn) {
  const norm = [...new Set(phones.map(_normalizeZimPhone).filter(Boolean))];
  const copies = await _adminCopies(norm);
  const all = [...phones, ...copies];
  _fanBegin(all, label, school);
  for (const c of copies) _copies.add(`${c}|${label}`);
  try {
    const settled = await Promise.allSettled(all.map(p => fn(p, label)));
    const copySet = new Set(copies);
    // The report covers the SCHOOL's numbers; the copies are the admins' view of it
    return settled.map((s, i) => (s.status === "fulfilled" && !copySet.has(_normalizeZimPhone(all[i])) ? s.value : null)).filter(Boolean);
  } finally {
    _fanEnd(all, label);
    for (const c of copies) _copies.delete(`${c}|${label}`);
  }
}
async function _notifyAll(school, notifyFn) {
  // Always notify the primary phone PLUS any extra notification contacts.
  // notificationContacts are additional numbers - they never replace the primary.
  const extra  = Array.isArray(school.notificationContacts) ? school.notificationContacts : [];
  const phones = [...new Set([school.phone, ...extra])].filter(Boolean);
  return _fanRun(phones, school.schoolName, school, p => notifyFn(p));
}

const _withNote = (r, info, to = "") => {
  if (!(r && info?.reason && r.ok && !/button/i.test(r.channel || ""))) return r;
  // Keep WHY the button template was refused, so the admins see the real cause
  let why = "";
  try { why = to && typeof info.m?.lastViewAlertError === "function" ? info.m.lastViewAlertError(to) : ""; } catch (_) {}
  return { ...r, channel: `${r.channel} - masked, no button (Activate card on their next message)`, error: why || r.error || "" };
};
const _okFromTrue = (r, channel) => (r === true ? { ok: true, channel } : r);

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC: Notify school - a parent viewed their profile
// Template body (submitted to Meta):
//   New school profile view on ZimQuote.
//   School: {{1}}
//   Parent number: {{2}}
//   Time: {{3}}
//   This is an automated activity alert from ZimQuote.
// Locked school (trial / unpaid): masked number + 🔓 Activate (buttons card in
// the 24h window, zq_view_alert "See Visitor" template outside it).
// ─────────────────────────────────────────────────────────────────────────────
export async function notifySchoolProfileView(schoolPhone, schoolName, parentPhone) {
  // A parent pressing "back" re-opens the card - not a new view, no alert.
  if (isNavReplay()) return;
  const ts           = _timestamp();
  const normalizedTo = _normalizeZimPhone(schoolPhone);
  const realParent   = parentPhone;
  const info = await _lockInfo(normalizedTo, schoolName);
  const _t = info.reason && info.school ? info : null;
  let r = null;
  if (_t) {
    parentPhone = _t.m.maskDigits(parentPhone);
    r = _okFromTrue(await _t.m.sendTrialViewAlert({ school: _t.school, phone: normalizedTo, parentShown: parentPhone, label: schoolName, ts }),
                    "Activate buttons");
  }
  if (!r) {
    r = _withNote(await _deliver(normalizedTo, "school_profile_view", [schoolName, parentPhone, ts],
`New school profile view on ZimQuote.

School: ${schoolName}
Parent number: ${parentPhone}
Time: ${ts}
${_t ? "\n🔒 " + _TRIAL_NOTE + "\n" : ""}
This is an automated activity alert from ZimQuote.`), _t, normalizedTo);
  }
  const out = _res(normalizedTo, info, parentPhone, r);
  if (!_inFanout(normalizedTo, schoolName)) {
    await _selfReport(info, schoolName, { event: "School profile viewed", parent: realParent, results: [out],
      type: "view", kind: "school_view", subject: `${info.school?._id || normalizedTo}|` });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC: Notify school - a parent sent a typed enquiry message
// Template body (submitted to Meta):
//   New parent enquiry received on ZimQuote.
//   School: {{1}}
//   Parent number: {{2}}
//   Message: {{3}}
//   Time: {{4}}
//   This is an automated activity alert from ZimQuote.
//
// NOTE: Template was originally approved with 3 variables (no message field).
// If the 4-variable template is not yet re-approved, the catch block falls
// back to sendText which includes the full message regardless.
// Locked school: stored as an enquiry lead → zq_enquiry_alert "View Enquiry"
// (masked preview + 🔓 Activate).
// ─────────────────────────────────────────────────────────────────────────────
export async function notifySchoolEnquiry(schoolPhone, schoolName, parentPhone, message = "") {
  const ts           = _timestamp();
  const normalizedTo = _normalizeZimPhone(schoolPhone);
  const realParent = parentPhone, realMessage = message;
  const done = async out => {
    if (!_inFanout(normalizedTo, schoolName)) {
      await _selfReport(info, schoolName, { event: `💬 Parent enquiry${out.ref ? " " + out.ref : ""}`, parent: realParent,
        results: [out], extra: realMessage ? `Message: ${String(realMessage).slice(0, 120)}` : "" });
    }
    return out;
  };

  // Locked school: the message waits behind the activation (View Enquiry → preview)
  const info = await _lockInfo(normalizedTo, schoolName);
  const _t = info.reason && info.school ? info : null;
  if (_t) {
    const rr = await _t.m.routeLockedEnquiry({ school: _t.school, schoolPhone: normalizedTo, schoolLabelText: schoolName,
        parentRaw: parentPhone, message, enquiryType: "message", adminNote: false });
    if (rr) return done({ ..._res(normalizedTo, info, rr.shown || _t.m.maskFree(parentPhone), _okFromTrue(rr, "View Enquiry")), ref: rr.ref || "" });
    parentPhone = _t.m.maskFree(parentPhone);
    message = "Message waiting - " + _TRIAL_NOTE;
  }

  // Full text used for fallback (plain sendText) - always includes message
  const fallbackBody = message
    ? `New parent enquiry received on ZimQuote.

School: ${schoolName}
Parent number: ${parentPhone}
Message: ${message}
Time: ${ts}

This is an automated activity alert from ZimQuote.`
    : `New parent enquiry received on ZimQuote.

School: ${schoolName}
Parent number: ${parentPhone}
Time: ${ts}

This is an automated activity alert from ZimQuote.`;

  // 4-variable template (re-submitted with Message field); text fallback
  const r = _withNote(await _deliver(normalizedTo, "school_new_enquiry", [
    schoolName,
    parentPhone,
    message || "(no message)",
    ts
  ], fallbackBody), _t, normalizedTo);
  return done(_res(normalizedTo, info, parentPhone, r));
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC: Notify school - a parent requested to apply
// Template body (submitted to Meta):
//   New application interest received on ZimQuote.
//   School: {{1}}
//   Parent number: {{2}}
//   Time: {{3}}
//   This is an automated activity alert from ZimQuote.
// Locked school: masked number + 🔓 Activate (same as a profile view).
// ─────────────────────────────────────────────────────────────────────────────
export async function notifySchoolApplicationInterest(schoolPhone, schoolName, parentPhone) {
  const ts           = _timestamp();
  const normalizedTo = _normalizeZimPhone(schoolPhone);
  const realParent   = parentPhone;
  const info = await _lockInfo(normalizedTo, schoolName);
  const _t = info.reason && info.school ? info : null;
  let r = null;
  if (_t) {
    parentPhone = _t.m.maskDigits(parentPhone);
    r = _okFromTrue(await _t.m.sendTrialViewAlert({ school: _t.school, phone: normalizedTo, parentShown: parentPhone, label: schoolName, ts,
      via: "Tapped Apply - started an application", headline: "A parent started an application" }), "Activate buttons");
    if (!r && !_copies.has(`${normalizedTo}|${schoolName}`)) _t.m.noteActivateNudge(normalizedTo, _t.school._id).catch(() => {});
  }
  if (!r) {
    r = _withNote(await _deliver(normalizedTo, "school_application_interest", [schoolName, parentPhone, ts],
`New application interest received on ZimQuote.

School: ${schoolName}
Parent number: ${parentPhone}
Time: ${ts}

This is an automated activity alert from ZimQuote.`), _t, normalizedTo);
  }
  const out = _res(normalizedTo, info, parentPhone, r);
  if (!_inFanout(normalizedTo, schoolName)) {
    await _selfReport(info, schoolName, { event: "📝 Parent tapped Apply", parent: realParent, results: [out] });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC: Notify school - a named lead was captured via the Smart Card page
// Template body (submit to Meta as "school_new_lead"):
//   New lead captured on ZimQuote Smart Card.
//   School: {{1}}
//   Parent: {{2}}
//   Action: {{3}}
//   Source: {{4}}
//   Time: {{5}}
//   This is an automated activity alert from ZimQuote.
// Locked school: masked name/number + 🔓 Activate.
// ─────────────────────────────────────────────────────────────────────────────
export async function notifySchoolNewLead(schoolPhone, schoolName, parentName, action, source) {
  const ts           = _timestamp();
  const normalizedTo = _normalizeZimPhone(schoolPhone);
  const realParent   = parentName;

  const actionLabels = {
    fees:    "Requested fee schedule",
    visit:   "Requested school visit",
    place:   "Asked about a place",
    pdf:     "Downloaded school profile",
    enquiry: "Sent general enquiry",
    view:    "Viewed profile"
  };
  let actionLabel = actionLabels[action] || action || "Viewed Smart Card";
  const realAction = actionLabel;
  const info = await _lockInfo(normalizedTo, schoolName);
  const _t = info.reason && info.school ? info : null;
  let r = null;
  if (_t) {
    parentName = _t.m.maskFree(parentName); actionLabel = _t.m.maskDigits(actionLabel);
    r = _okFromTrue(await _t.m.sendTrialViewAlert({ school: _t.school, phone: normalizedTo, parentShown: parentName, label: schoolName, ts,
      via: `${actionLabel}${source ? " (" + source + ")" : ""}`.slice(0, 120), headline: "New parent lead on ZimQuote" }), "Activate buttons");
    if (!r && !_copies.has(`${normalizedTo}|${schoolName}`)) _t.m.noteActivateNudge(normalizedTo, _t.school._id).catch(() => {});
  }

  if (!r) {
    r = _withNote(await _deliver(normalizedTo, "school_new_lead", [schoolName, parentName, actionLabel, source, ts],
`🎯 New lead captured on ZimQuote Smart Card.

School: ${schoolName}
Parent: ${parentName}
Action: ${actionLabel}
Source: ${source}
Time: ${ts}

Reply to this message to contact them directly.

This is an automated alert from ZimQuote.`), _t, normalizedTo);
  }
  const out = _res(normalizedTo, info, parentName, r);
  if (!_inFanout(normalizedTo, schoolName)) {
    await _selfReport(info, schoolName, { event: "🎯 Smart Card lead", parent: realParent, results: [out],
      extra: `${realAction}${source ? " · " + source : ""}` });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC: Notify school - a parent booked a school visit via Smart Card
// Template body (submit to Meta as "school_visit_request"):
//   New school visit request on ZimQuote.
//   School: {{1}}
//   Parent: {{2}}
//   Source: {{3}}
//   Time: {{4}}
//   This is an automated activity alert from ZimQuote.
// ─────────────────────────────────────────────────────────────────────────────
export async function notifySchoolVisitRequest(schoolPhone, schoolName, parentName, source) {
  const ts           = _timestamp();
  const normalizedTo = _normalizeZimPhone(schoolPhone);
  const realParent = parentName, realSource = source;
  const done = async out => {
    if (!_inFanout(normalizedTo, schoolName)) {
      await _selfReport(info, schoolName, { event: `📅 Visit request${out.ref ? " " + out.ref : ""}`, parent: realParent,
        results: [out], extra: realSource || "" });
    }
    return out;
  };
  const info = await _lockInfo(normalizedTo, schoolName);
  const _t = info.reason && info.school ? info : null;
  if (_t) {
    const _pref = String(source || "").split("preferred:")[1] || "";
    const rr = await _t.m.routeLockedEnquiry({ school: _t.school, schoolPhone: normalizedTo, schoolLabelText: schoolName,
        parentRaw: parentName, message: _pref.trim() ? `Visit request - preferred: ${_pref.trim()}` : "", enquiryType: "visit", adminNote: false });
    if (rr) return done({ ..._res(normalizedTo, info, rr.shown || _t.m.maskFree(parentName), _okFromTrue(rr, "View Enquiry")), ref: rr.ref || "" });
    parentName = _t.m.maskFree(parentName); source = _t.m.maskDigits(source);
  }
  const r = _withNote(await _deliver(normalizedTo, "school_visit_request", [schoolName, parentName, source, ts],
`📅 New school visit request on ZimQuote.

School: ${schoolName}
Parent: ${parentName}
Source: ${source}
Time: ${ts}

Contact them to confirm a visit date.

This is an automated alert from ZimQuote.`), _t, normalizedTo);
  return done(_res(normalizedTo, info, parentName, r));
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC: Notify school - a parent asked about a specific grade place
// Template body (submit to Meta as "school_place_enquiry"):
//   New place enquiry received on ZimQuote.
//   School: {{1}}
//   Parent: {{2}}
//   Grade: {{3}}
//   Source: {{4}}
//   Time: {{5}}
//   This is an automated activity alert from ZimQuote.
// ─────────────────────────────────────────────────────────────────────────────
export async function notifySchoolPlaceEnquiry(schoolPhone, schoolName, parentName, grade, source) {
  const ts           = _timestamp();
  const normalizedTo = _normalizeZimPhone(schoolPhone);
  let gradeText      = grade || "Not specified";
  const realParent = parentName, realGrade = gradeText;
  const done = async out => {
    if (!_inFanout(normalizedTo, schoolName)) {
      await _selfReport(info, schoolName, { event: `🏫 Place enquiry${out.ref ? " " + out.ref : ""}`, parent: realParent,
        results: [out], extra: `Grade: ${realGrade}${source ? " · " + source : ""}` });
    }
    return out;
  };
  const info = await _lockInfo(normalizedTo, schoolName);
  const _t = info.reason && info.school ? info : null;
  if (_t) {
    const rr = await _t.m.routeLockedEnquiry({ school: _t.school, schoolPhone: normalizedTo, schoolLabelText: schoolName,
        parentRaw: parentName, message: "", enquiryType: "place", grade: String(grade || "").slice(0, 60), adminNote: false });
    if (rr) return done({ ..._res(normalizedTo, info, rr.shown || _t.m.maskFree(parentName), _okFromTrue(rr, "View Enquiry")), ref: rr.ref || "" });
    parentName = _t.m.maskFree(parentName); gradeText = _t.m.maskDigits(gradeText);
  }
  const r = _withNote(await _deliver(normalizedTo, "school_place_enquiry", [schoolName, parentName, gradeText, source, ts],
`📝 New place enquiry received on ZimQuote.

School: ${schoolName}
Parent: ${parentName}
Grade: ${gradeText}
Source: ${source}
Time: ${ts}

Reply to check availability and follow up.

This is an automated alert from ZimQuote.`), _t, normalizedTo);
  return done(_res(normalizedTo, info, parentName, r));
}
// ─────────────────────────────────────────────────────────────────────────────
// FAN-OUT WRAPPERS
// These accept a full school object and notify ALL registered contacts.
// Use these everywhere instead of the single-phone functions above.
// Each one then sends the admins ONE report: the real parent number and what
// every school number received (masked or full, template or buttons, ✅ / ❌).
//
// schoolSearch.js and other callers should use:
//   notifyAllSchoolProfileView(school, parentPhone)
//   notifyAllSchoolEnquiry(school, parentPhone, message)
//   notifyAllSchoolApplicationInterest(school, parentPhone)
//   notifyAllSchoolNewLead(school, parentName, action, source)
//   notifyAllSchoolVisitRequest(school, parentName, source)
//   notifyAllSchoolPlaceEnquiry(school, parentName, grade, source)
// The optional last argument { realParent, event } lets a caller that already
// masked the number (admin web) still show the admins the real one.
// ─────────────────────────────────────────────────────────────────────────────

// Older one-line admin view alert - only used if schoolApplicationLeads.js is an older version
function _adminSchoolViewOld(school, parentPhone, branchLabel = "") {
  if (!school || isNavReplay()) return;
  import("./adminActivity.js").then(m => m.adminActivity({
    type: "view", kind: "school_view", phone: parentPhone,
    title: `School profile viewed: ${branchLabel || school.schoolName}`,
    detail: [school.suburb, school.city].filter(Boolean).join(", ") + (school.active ? "" : " · ⚠️ not active (unpaid)"),
    subject: `${school._id}|${branchLabel}`, link: `/zq-admin/schools/${school._id}`
  })).catch(() => {});
}
const _refOf = rs => (rs.find(r => r && r.ref) || {}).ref || "";

export async function notifyAllSchoolProfileView(school, parentPhone, opts = {}) {
  if (!school || isNavReplay()) return;
  const results = await _notifyAll(school, phone => notifySchoolProfileView(phone, school.schoolName, parentPhone));
  await _report(school, { event: opts.event || "School profile viewed", parent: opts.realParent || parentPhone, results,
    type: "view", kind: "school_view", subject: `${school._id}|`, extra: opts.via ? `Via: ${opts.via}` : "" });
  return results;
}

export async function notifyAllSchoolEnquiry(school, parentPhone, message = "", opts = {}) {
  const results = await _notifyAll(school, phone => notifySchoolEnquiry(phone, school.schoolName, parentPhone, message));
  const ref = _refOf(results);
  await _report(school, { event: (opts.event || "💬 Parent enquiry") + (ref ? " " + ref : ""), parent: opts.realParent || parentPhone,
    results, extra: message ? `Message: ${String(message).slice(0, 120)}` : "" });
  return results;
}

export async function notifyAllSchoolApplicationInterest(school, parentPhone) {
  const results = await _notifyAll(school, phone => notifySchoolApplicationInterest(phone, school.schoolName, parentPhone));
  await _report(school, { event: "📝 Parent tapped Apply", parent: parentPhone, results });
  return results;
}

export async function notifyAllSchoolNewLead(school, parentName, action, source) {
  const results = await _notifyAll(school, phone => notifySchoolNewLead(phone, school.schoolName, parentName, action, source));
  await _report(school, { event: "🎯 Smart Card lead", parent: parentName, results, extra: [action, source].filter(Boolean).join(" · ") });
  return results;
}

export async function notifyAllSchoolVisitRequest(school, parentName, source) {
  const results = await _notifyAll(school, phone => notifySchoolVisitRequest(phone, school.schoolName, parentName, source));
  const ref = _refOf(results);
  await _report(school, { event: "📅 Visit request" + (ref ? " " + ref : ""), parent: parentName, results, extra: source || "" });
  return results;
}

export async function notifyAllSchoolPlaceEnquiry(school, parentName, grade, source) {
  const results = await _notifyAll(school, phone => notifySchoolPlaceEnquiry(phone, school.schoolName, parentName, grade, source));
  const ref = _refOf(results);
  await _report(school, { event: "🏫 Place enquiry" + (ref ? " " + ref : ""), parent: parentName, results,
    extra: `Grade: ${grade || "Not specified"}${source ? " · " + source : ""}` });
  return results;
}
// ─────────────────────────────────────────────────────────────────────────────
// BRANCH-AWARE FAN-OUT (multi-campus schools)
// When a parent is on a specific branch, the alert goes to:
//   • the school's primary phone + notificationContacts (head office), and
//   • that branch's contactPhone + notificationContacts,
// with the branch name in the School field ("Firm Foundation - Borrowdale"),
// so every receiving number knows which campus the parent wants.
// branch = null behaves exactly like the notifyAll* wrappers (numbers are
// normalised before de-duplication, so 077… and 26377… are not sent twice).
// Uses only the already-approved templates - no new Meta approval needed.
// ─────────────────────────────────────────────────────────────────────────────
export function schoolBranchLabel(school, branch) {
  return branch && branch.name ? `${school.schoolName} - ${branch.name}` : school.schoolName;
}

export function schoolBranchPhones(school, branch) {
  const raw = [
    school.phone,
    ...(Array.isArray(school.notificationContacts) ? school.notificationContacts : []),
    ...(branch ? [branch.contactPhone, ...(Array.isArray(branch.notificationContacts) ? branch.notificationContacts : [])] : [])
  ];
  return [...new Set(raw.map(p => _normalizeZimPhone(p)).filter(p => p && p.length >= 9))];
}

async function _notifyBranch(school, branch, fn) {
  const label = schoolBranchLabel(school, branch);
  const phones = schoolBranchPhones(school, branch);
  return { label, results: await _fanRun(phones, label, school, fn) };
}

// "Branch opened" alert. Throttled per parent+branch (30 min) so a parent
// flicking back and forth doesn't flood the school's phones.
const _branchViewSeen = new Map();
export async function notifyBranchProfileView(school, branch, parentPhone) {
  const key = `${school._id}|${branch?.id || "main"}|${parentPhone}`;
  const now = Date.now();
  if (now - (_branchViewSeen.get(key) || 0) < 30 * 60 * 1000) return;
  _branchViewSeen.set(key, now);
  if (_branchViewSeen.size > 5000) {
    for (const [k, t] of _branchViewSeen) if (now - t > 30 * 60 * 1000) _branchViewSeen.delete(k);
  }
  if (isNavReplay()) return;
  const bl = branch ? schoolBranchLabel(school, branch) : "";
  const { label, results } = await _notifyBranch(school, branch, (p, lbl) => notifySchoolProfileView(p, lbl, parentPhone));
  await _report(school, { event: "School profile viewed", label, parent: parentPhone, results,
    type: "view", kind: "school_view", subject: `${school._id}|${bl}` });
}

export async function notifyBranchEnquiry(school, branch, parentPhone, message = "") {
  const { label, results } = await _notifyBranch(school, branch, (p, lbl) => notifySchoolEnquiry(p, lbl, parentPhone, message));
  const ref = _refOf(results);
  await _report(school, { event: "💬 Parent enquiry" + (ref ? " " + ref : ""), label, parent: parentPhone, results,
    extra: message ? `Message: ${String(message).slice(0, 120)}` : "" });
}

export async function notifyBranchApplicationInterest(school, branch, parentPhone) {
  const { label, results } = await _notifyBranch(school, branch, (p, lbl) => notifySchoolApplicationInterest(p, lbl, parentPhone));
  await _report(school, { event: "📝 Parent tapped Apply", label, parent: parentPhone, results });
}

export async function notifyBranchVisitRequest(school, branch, parentName, source, preferred = "") {
  const src = preferred ? `${source} - preferred: ${String(preferred).slice(0, 80)}` : source;
  const { label, results } = await _notifyBranch(school, branch, (p, lbl) => notifySchoolVisitRequest(p, lbl, parentName, src));
  const ref = _refOf(results);
  await _report(school, { event: "📅 Visit request" + (ref ? " " + ref : ""), label, parent: parentName, results, extra: src || "" });
}

export async function notifyBranchPlaceEnquiry(school, branch, parentName, grade, source) {
  const { label, results } = await _notifyBranch(school, branch, (p, lbl) => notifySchoolPlaceEnquiry(p, lbl, parentName, grade, source));
  const ref = _refOf(results);
  await _report(school, { event: "🏫 Place enquiry" + (ref ? " " + ref : ""), label, parent: parentName, results,
    extra: `Grade: ${grade || "Not specified"}${source ? " · " + source : ""}` });
}

// A completed WhatsApp application. Uses the approved school_new_lead template,
// so it reaches the school even outside WhatsApp's 24-hour window (the plain
// "New WhatsApp Application" text only arrives inside that window).
export async function notifyBranchApplicationSubmitted(school, branch, data = {}, parentPhone = "") {
  const who    = [data.parentName, data.parentPhone || parentPhone].filter(Boolean).join(" ");
  const action = `Submitted an application - ${data.studentName || "student"}, ${data.grade || "grade not given"}`;
  const { label, results } = await _notifyBranch(school, branch, (p, lbl) =>
    notifySchoolNewLead(p, lbl, who || String(parentPhone || "Parent"), action.slice(0, 120), "WhatsApp application form"));
  await _report(school, { event: "📝 WhatsApp application", label, parent: who || parentPhone, results, extra: action.slice(0, 120) });
}
