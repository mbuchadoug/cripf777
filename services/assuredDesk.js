// services/assuredDesk.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote Assured - "Tell us what you need → we send the price → you pay →
// we get it done."  Biker / delivery, plumber, electrician, grocery shopping.
//
// CUSTOMER (WhatsApp, 2-3 typed answers, then buttons only)
//   ⚡ Book a Service → pick a service → answer 2-3 short questions → request saved
//   → admin sets the price → customer gets "💰 Your price" card
//   → [📱 EcoCash $6.00] (PIN prompt on their phone) or [💳 Card] (Stripe link)
//   → paid → "booking confirmed" → partner assigned → "your rider is booked"
//   → [✅ Received] → ⭐ rating.   Refund on request if we can't do it.
//
// ADMIN (WhatsApp OR web /zq-admin/jobs)
//   New request alert → [💲 Set Price] → tap a price (or type "6" / "45 parts incl.")
//   Paid alert        → [👷 Assign Partner] → pick a partner or type
//                       "Tafara 0772123456 4.5" (name, number, payout)
//   Typed commands:  jobs · price ZQA-7K3F 6 · assign ZQA-7K3F Tafara 0772123456 4.5
//                    done ZQA-7K3F · job ZQA-7K3F
//
// PARTNER  gets the job (customer contact + their pay), taps [✅ Job Done]
//          or replies "done ZQA-7K3F".
//
// PHOTOS / DOCUMENTS + CHAT
//   After a request the customer may send up to 4 photos / documents (optional -
//   doing nothing = skip). Files are saved privately, forwarded to admins on
//   WhatsApp and shown on the web desk. Admin taps [💬 Reply] (or the web form)
//   to ask a question; the customer just replies (text, photos or documents).
//   When the price is sent the customer can tap Pay, or simply reply "ok" / "yes".
//   Photos need routes/meta_webhook.js to call handleAssuredMedia() (see
//   tryAssuredMedia there); without that hook the photo prompt is not shown.
//
// Delivery outside the 24h window uses the approved utility template
// zq_ride_update ({{1}} reference, {{2}} one-line update) - customers reply PAY,
// admins reply "price …". Override with ZQ_ASSURED_TEMPLATE.
//
// State:  UserSession.tempData.zqa    = { k, s, d, id, at }   customer steps (2 h)
//         UserSession.tempData.zqaAdm = { s, id, p, at }      admin steps (30 min)
// Payments: own Paynow calls (services/paynow.js) polled every 10 s for 3 min +
//         a sweeper every 2 min (survives pm2 restarts). Card = Stripe Checkout,
//         confirmed by polling the session (no webhook change needed).
//
// .env (all optional)
//   ZQ_ASSURED_DELIVERY=0          keep the old rider-auction flow for "Request a Biker"
//   ZQ_ASSURED_ADMIN_PHONES=2637…,2637…   who prices / assigns (default: admin alert numbers)
//   ZQ_ASSURED_TEMPLATE=zq_ride_update
//   ZQ_ASSURED_CARD=0              hide card payments
//   ZQ_ASSURED_RETURN_URL=https://zimqoute.co.zw/   page after card payment
//   PAYNOW_MERCHANT_EMAIL / STRIPE_SECRET_KEY / SITE_URL (already used elsewhere)
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import AssuredJob from "../models/assuredJob.js";
import { sendText, sendButtons, sendList } from "./metaSender.js";
import { VEHICLES, UNSURE, vehicleBy, vehicleLabel, vehicleFromText } from "./truckTypes.js";

export const KINDS = {
  delivery:   { icon: "🏍️", label: "Biker / Delivery",     short: "Delivery",         who: "rider" },
  truck:      { icon: "🚚", label: "Truck / Van Hire",     short: "Truck",            who: "truck" },
  plumbing:   { icon: "🔧", label: "Plumber",              short: "Plumbing",         who: "plumber" },
  electrical: { icon: "⚡", label: "Electrician",          short: "Electrical",       who: "electrician" },
  family:     { icon: "🛒", label: "Grocery Shopping",     short: "Groceries",        who: "shopper" }
};
const PRICE_HINTS = {
  delivery:   [3, 4, 5, 6, 8, 10, 15],
  truck:      [40, 60, 80, 120, 200, 350, 500],
  plumbing:   [10, 15, 20, 30, 45, 60],
  electrical: [10, 15, 20, 30, 45, 60],
  family:     [20, 30, 50, 80, 100, 150]
};
export const STATUS = {
  new:       { admin: "🆕 Needs price",   customer: "⏳ Getting your price", color: "yellow" },
  priced:    { admin: "💰 Awaiting payment", customer: "💰 Price ready - pay", color: "blue" },
  paid:      { admin: "✅ Paid - assign",  customer: "✅ Paid - assigning",   color: "orange" },
  assigned:  { admin: "🚀 In progress",    customer: "🚀 In progress",        color: "purple" },
  done:      { admin: "🎉 Done",           customer: "🎉 Done",               color: "green" },
  cancelled: { admin: "Cancelled",         customer: "Cancelled",             color: "gray" },
  declined:  { admin: "Declined",          customer: "Not available",         color: "gray" },
  refunded:  { admin: "💸 Refunded",       customer: "💸 Refunded",           color: "gray" }
};
const OPEN = ["new", "priced", "paid", "assigned"];
const TPL = () => process.env.ZQ_ASSURED_TEMPLATE || "zq_ride_update";
export const deliveryEnabled = () => process.env.ZQ_ASSURED_DELIVERY !== "0";
export const cardEnabled = () => !!process.env.STRIPE_SECRET_KEY && process.env.ZQ_ASSURED_CARD !== "0";
const SITE = () => String(process.env.SITE_URL || "").replace(/\/$/, "");

// ── Photos / documents ───────────────────────────────────────────────────────
// Turned on by routes/meta_webhook.js when it has the tryAssuredMedia hook (so the
// photo prompt is never shown on a server that can't receive the files).
export const MEDIA = { enabled: process.env.ZQ_ASSURED_MEDIA === "1" };
export function enableAssuredMedia() { if (process.env.ZQ_ASSURED_MEDIA !== "0") MEDIA.enabled = true; return MEDIA.enabled; }
const ASK_FILES = 4;                                                   // what we ask for
const MAX_FILES = Math.max(1, Math.min(20, Number(process.env.ZQ_ASSURED_MAX_FILES) || 10));   // hard cap per job
const MAX_BYTES = 16 * 1024 * 1024;
const MIME_EXT = {
  "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp",
  "application/pdf": "pdf", "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "text/plain": "txt"
};
export const FILES_DIR = process.env.ZQ_ASSURED_FILES_DIR ||
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "private", "assured");
/** Absolute path of a stored file, or null for an unsafe name. */
export function filePath(name) {
  return /^[a-z0-9][a-z0-9._-]{3,120}$/i.test(String(name || "")) ? path.join(FILES_DIR, name) : null;
}
const BURST_MS = () => Number(process.env.ZQ_ASSURED_BURST_MS) || 4000;

// ── Small helpers ────────────────────────────────────────────────────────────
const cut = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const B = (id, title) => ({ id: String(id).slice(0, 200), title: cut(title, 20) });
const R = (id, title, description) => ({ id: String(id).slice(0, 200), title: cut(title, 24), ...(description ? { description: cut(description, 72) } : {}) });
const digits = (p) => String(p || "").replace(/\D+/g, "");
const isId = (s) => /^[a-f0-9]{24}$/i.test(String(s || ""));
const oneLine = (s) => String(s || "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
export function intl(p) {
  let d = digits(p);
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0") && d.length === 10) d = "263" + d.slice(1);
  if (d.length === 9 && d.startsWith("7")) d = "263" + d;
  return d;
}
export function local(p) {
  const d = intl(p);
  if (!d) return "";
  return d.startsWith("263") ? "0" + d.slice(3) : "+" + d;
}
export const money = (n) => `$${Number(n || 0).toFixed(2)}`;
export const isZw = (p) => /^263\d{9}$/.test(intl(p));
export function ecoNumber(t) {
  const l = local(t).replace(/\s+/g, "");
  return /^07[178]\d{7}$/.test(l) ? l : null;
}
const netOf = (n) => (n.startsWith("071") ? "onemoney" : "ecocash");
const netName = (n) => (n.startsWith("071") ? "OneMoney" : "EcoCash");
export function fmtWhen(d) {
  if (!d) return "";
  try {
    return new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" });
  } catch (_) { return ""; }
}
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const roundHalf = (n) => Math.max(0.5, Math.round(Number(n) * 2) / 2);
const _menuWord = /^(0|00|#|menu|main menu|hi|hie|hey|hello|helo|howzit|start|home|back)$/i;
const _isButton = (raw) => !/\s/.test(raw) && /^[a-z0-9]+(?:[_:][a-z0-9.\-]+)+$/i.test(raw);

// ── Senders (never throw) ────────────────────────────────────────────────────
async function _say(to, text) {
  try { await sendText(to, String(text).slice(0, 4000)); return true; }
  catch (e) { console.warn(`[ASSURED] text → ${to}: ${e?.response?.data?.error?.message || e.message}`); return false; }
}
async function _ask(to, text, buttons) {
  try {
    await sendButtons(to, { text: String(text).slice(0, 1020), buttons: buttons.filter(Boolean).slice(0, 3).map(b => B(b.id, b.title)) });
    return true;
  } catch (e) {
    console.warn(`[ASSURED] buttons → ${to}: ${e?.response?.data?.error?.message || e.message}`);
    return _say(to, text);
  }
}
async function _pick(to, text, rows) {
  try {
    await sendList(to, String(text).slice(0, 1020), rows.filter(Boolean).slice(0, 10).map(r => R(r.id, r.title, r.description)));
    return true;
  } catch (e) {
    console.warn(`[ASSURED] list → ${to}: ${e?.response?.data?.error?.message || e.message}`);
    return _say(to, text);
  }
}

/** True when the person messaged the bot in the last ~23 h (free-form allowed). */
export async function inWindow(phone) {
  const p = intl(phone);
  try {
    const PC = (await import("../models/phoneContact.js")).default;
    const c = await PC.findOne({ phone: p }, { updatedAt: 1 }).lean();
    if (c?.updatedAt && Date.now() - new Date(c.updatedAt).getTime() < 23 * 3600 * 1000) return true;
  } catch (_) {}
  try {
    const aa = await import("./adminActivity.js");
    if (typeof aa.windowOpen === "function" && await aa.windowOpen(p)) return true;
  } catch (_) {}
  return false;
}

/**
 * Message someone who may be outside the 24h window.
 * In window → buttons / text. Outside → approved template (one line) → text.
 * @returns {Promise<"buttons"|"text"|"template"|"failed">}
 */
async function _notify(to, { text, buttons = null, ref = "", line = "", pay = null }) {
  const p = intl(to);
  if (!p) return "failed";
  if (await inWindow(p)) {
    const ok = buttons?.length ? await _ask(p, text, buttons) : await _say(p, text);
    if (ok) return buttons?.length ? "buttons" : "text";
  }
  // Outside 24h: a button template - zq_pay_card / zq_request_update
  // (services/zqLeadAlerts.js) - for EVERY message, so the person can tap Reply
  // (messages without buttons get 🏠 Open → menu + 💬 Reply). If those fail,
  // the old one-line template below is still tried.
  {
    try {
      const LA = await import("./zqLeadAlerts.js");
      if (typeof LA.sendButtonNotice === "function") {
        const r = await LA.sendButtonNotice(p, { ref: ref || "ZimQuote", line: line || text, buttons: (buttons || []).filter(Boolean), pay });
        if (r.ok) return "template";
      }
    } catch (e) { console.warn(`[ASSURED] button template → ${p}: ${e.message}`); }
  }
  try {
    const { _sendTemplate } = await import("./buyerRequestNotifications.js");
    await _sendTemplate(p, TPL(), [cut(ref || "ZimQuote", 60), cut(oneLine(line || text), 900) || "-"]);
    return "template";
  } catch (e) {
    console.warn(`[ASSURED] template ${TPL()} → ${p}: ${e?.response?.data?.error?.message || e.message}`);
  }
  return (await _say(p, text)) ? "text" : "failed";
}

// ── Forward a file to WhatsApp (upload to Meta once, send by media id) ───────
const _graph = () => `https://graph.facebook.com/v24.0/${process.env.PHONE_NUMBER_ID || process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID}`;
const _token = () => process.env.META_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;
async function _metaUpload(buffer, mime, filename) {
  const { default: axios } = await import("axios");
  const { default: FormData } = await import("form-data");
  const fd = new FormData();
  fd.append("messaging_product", "whatsapp");
  fd.append("type", mime);
  fd.append("file", buffer, { filename, contentType: mime });
  const r = await axios.post(`${_graph()}/media`, fd, { headers: { Authorization: `Bearer ${_token()}`, ...fd.getHeaders() }, maxBodyLength: 60 * 1024 * 1024 });
  return r.data?.id || null;
}
async function _sendMediaId(to, { image, id, caption = "", filename = "file" }) {
  const { default: axios } = await import("axios");
  const body = image
    ? { type: "image", image: { id, caption: cut(caption, 900) } }
    : { type: "document", document: { id, filename: cut(filename, 100), caption: cut(caption, 900) } };
  await axios.post(`${_graph()}/messages`, { messaging_product: "whatsapp", to, ...body },
    { headers: { Authorization: `Bearer ${_token()}`, "Content-Type": "application/json" } });
}

// ── Admin numbers ────────────────────────────────────────────────────────────
let _admCache = null, _admAt = 0;
export async function adminPhones() {
  if (_admCache && Date.now() - _admAt < 60000) return _admCache;
  const set = new Set();
  String(process.env.ZQ_ASSURED_ADMIN_PHONES || "").split(",").map(intl).filter(p => p.length >= 11).forEach(p => set.add(p));
  if (!set.size) {
    try { const aa = await import("./adminActivity.js"); (aa.adminAlertPhones?.() || []).forEach(p => set.add(intl(p))); } catch (_) {}
    try { const zp = await import("./zqPayments.js"); (zp.adminPhones?.() || []).forEach(p => set.add(intl(p))); } catch (_) {}
  }
  if (!set.size) ["263771446827", "263789901058"].forEach(p => set.add(p));
  _admCache = [...set].filter(p => p.length >= 11);
  _admAt = Date.now();
  return _admCache;
}
export async function isAdmin(phone) { return (await adminPhones()).includes(intl(phone)); }
async function _toAdmins(text, buttons, ref, line) {
  for (const p of await adminPhones()) {
    try {
      // Outside 24h → zq_admin_alert with an Open button (opens the job), then the old one-line template
      if (!(await inWindow(p))) {
        try {
          const LA = await import("./zqLeadAlerts.js");
          const lines = String(text || "").split(/\r?\n/).map(l => l.replace(/[*_~]/g, "").trim()).filter(Boolean);
          const main = (buttons || []).find(b => /^zqa_av_/.test(b?.id)) || (buttons || [])[0];
          const r = await LA.sendFirst(p, [{ name: "zq_admin_alert",
            vars: [cut(lines[0] || "ZimQuote booking", 120), cut(oneLine(line || lines.slice(1).join(" · ")), 700) || "-", cut(ref || "-", 60)],
            payloads: [main?.id || "main_menu_back"] }]);
          if (r.ok) continue;
        } catch (_) {}
      }
      await _notify(p, { text, buttons, ref, line });
    } catch (_) {}
  }
}
function _logActivity(title, detail, job) {
  import("./adminActivity.js").then(m => m.adminActivity({
    type: "quote", kind: "assured_job", phone: job.customerPhone, title, detail,
    subject: `${job.ref}|${title}`, link: `/zq-admin/jobs/${job._id}`, skipWhatsApp: true
  })).catch(() => {});
}

// ── Session state ────────────────────────────────────────────────────────────
async function _US() { return (await import("../models/userSession.js")).default; }
async function _getTd(from) {
  try {
    const US = await _US();
    const s = await US.findOne({ phone: digits(from) }, { "tempData.zqa": 1, "tempData.zqaAdm": 1 }).lean();
    return s?.tempData || {};
  } catch (_) { return {}; }
}
async function _set(from, key, val) {
  try {
    const US = await _US();
    const phone = digits(from);
    if (val == null) await US.updateOne({ phone }, { $unset: { [`tempData.${key}`]: "" } });
    else await US.updateOne({ phone }, { $set: { [`tempData.${key}`]: { ...val, at: new Date() } } }, { upsert: true });
  } catch (e) { console.warn("[ASSURED] state:", e.message); }
}
const _fresh = (st, mins) => st && st.at && Date.now() - new Date(st.at).getTime() < mins * 60000;

// ── Jobs ─────────────────────────────────────────────────────────────────────
async function _newRef() {
  for (let i = 0; i < 8; i++) {
    const r = "ZQA-" + crypto.randomBytes(3).readUIntBE(0, 3).toString(36).toUpperCase().padStart(4, "0").slice(-4);
    if (!(await AssuredJob.exists({ ref: r }))) return r;
  }
  return "ZQA-" + Date.now().toString(36).toUpperCase().slice(-6);
}
export function normRef(s) {
  const t = String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^ZQA/, "");
  return t ? "ZQA-" + t : "";
}
async function _job(id) {
  if (!id) return null;
  if (isId(id)) return AssuredJob.findById(id);
  const ref = normRef(id);
  return ref ? AssuredJob.findOne({ ref }) : null;
}
function _hist(by, event, note = "") { return { $push: { history: { $each: [{ at: new Date(), by, event, note: String(note).slice(0, 300) }], $slice: -80 } } }; }

function _recipientLine(j) {
  const r = j.recipient || {};
  return r.raw || [r.name, r.phone ? local(r.phone) : "", r.area].filter(Boolean).join(" · ");
}
/** Multi-line summary of what the customer asked for. */
export function jobLines(j) {
  const k = KINDS[j.kind] || KINDS.delivery;
  if (j.kind === "delivery") return `${k.icon} ${j.pickup || "?"} → ${j.dropoff || "?"}\n📦 ${j.details || "-"}`;
  if (j.kind === "truck")    return `🚚 ${j.vehicle ? vehicleLabel(j.vehicle) : "Truck"}\n📍 ${j.pickup || "?"}${j.dropoff ? " → " + j.dropoff : ""}\n📦 ${j.details || "-"}`;
  if (j.kind === "family")   return `🛒 ${cut(j.details, 500)}\n👤 For: ${_recipientLine(j) || "-"}`;
  return `${k.icon} ${k.label}: ${cut(j.details, 400)}\n📍 ${j.area || "-"}`;
}
/** One-line summary (titles, templates). */
export function jobOneLine(j) {
  if (j.kind === "delivery") return oneLine(`${j.pickup} to ${j.dropoff} - ${j.details}`);
  if (j.kind === "truck")    return oneLine(`${j.vehicle ? (vehicleBy(j.vehicle)?.label || j.vehicle) : "truck"}, ${j.pickup}${j.dropoff ? " to " + j.dropoff : ""} - ${j.details}`);
  if (j.kind === "family")   return oneLine(`groceries for ${(j.recipient?.name || _recipientLine(j) || "customer")} - ${j.details}`);
  return oneLine(`${(KINDS[j.kind] || {}).short || "job"} - ${j.details} - ${j.area}`);
}
/** First real phone number in a text: 0771234567 / 077 123 4567 / +44 7700 900123. */
function _findPhone(t) {
  const re = /\+?\d[\d\s-]*\d/g;
  let m;
  while ((m = re.exec(t))) {
    const parts = m[0].split(/(?=\s)/);
    for (let n = parts.length; n >= 1; n--) {
      const cand = parts.slice(0, n).join("");
      const d = cand.replace(/\D/g, "");
      if (/^0\d{9}$/.test(d) || (/^\d{11,13}$/.test(d) && !d.startsWith("0"))) return { index: m.index, text: cand };
    }
  }
  return null;
}
function _parseRecipient(raw) {
  const txt = oneLine(raw);
  const m = _findPhone(txt);
  if (!m) return { name: cut(txt, 80), phone: "", area: "", raw: cut(txt, 200) };
  const before = txt.slice(0, m.index).replace(/[,;:-]+\s*$/, "").trim();
  const after = txt.slice(m.index + m.text.length).replace(/^[\s,;:-]+/, "").trim();
  return { name: cut(before || "", 80), phone: intl(m.text), area: cut(after, 120), raw: cut(txt, 200) };
}

/**
 * Create a request. Used by the chatbot and /zq-admin/jobs/new.
 * @returns {Promise<Document>}
 */
export async function createJob({ kind, customerPhone, customerName = "", pickup = "", dropoff = "", details = "",
                                  area = "", recipientRaw = "", source = "whatsapp", createdBy = "", alertAdmins = true, vehicle = "" }) {
  if (!KINDS[kind]) throw new Error("Pick a service");
  const phone = intl(customerPhone);
  if (phone.length < 11 || phone.length > 15) throw new Error("Enter the customer's WhatsApp number, e.g. 0771234567");
  if (kind === "delivery" && (!oneLine(pickup) || !oneLine(dropoff))) throw new Error("Pickup and drop-off are needed");
  if (kind === "truck" && !oneLine(pickup)) throw new Error("Where the truck is needed (from where to where) is needed");
  if (!oneLine(details)) throw new Error("Describe what is needed");
  const job = await AssuredJob.create({
    ref: await _newRef(), kind, source, createdBy,
    customerPhone: phone, customerName: cut(oneLine(customerName), 80),
    pickup: cut(oneLine(pickup), 160), dropoff: cut(oneLine(dropoff), 160),
    details: cut(String(details).trim(), 1200), area: cut(oneLine(area), 200),
    recipient: kind === "family" ? _parseRecipient(recipientRaw) : undefined,
    vehicle: kind === "truck" ? cut(oneLine(vehicle), 40) : "",
    status: "new",
    history: [{ at: new Date(), by: source === "admin" ? "admin" : "customer", event: "created", note: createdBy ? `by ${createdBy}` : "" }]
  });
  _logActivity(`${KINDS[kind].icon} New ${KINDS[kind].short.toLowerCase()} request ${job.ref}`, jobOneLine(job), job);
  if (alertAdmins) await _alertAdminsNew(job).catch(e => console.warn("[ASSURED] admin alert:", e.message));
  ensureSweeper();
  return job;
}

async function _lastPrice(j) {
  if (j.kind !== "delivery" || !j.pickup || !j.dropoff) return null;
  const rx = (s) => new RegExp("^" + oneLine(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i");
  try {
    const prev = await AssuredJob.findOne({
      _id: { $ne: j._id }, kind: "delivery", price: { $gt: 0 }, pickup: rx(j.pickup), dropoff: rx(j.dropoff)
    }).sort({ pricedAt: -1 }).lean();
    return prev?.price || null;
  } catch (_) { return null; }
}

async function _alertAdminsNew(j, { reminder = false } = {}) {
  const k = KINDS[j.kind];
  const last = await _lastPrice(j);
  const short = j.ref.replace(/^ZQA-/, "");
  const text =
`${reminder ? "⏰ *Still waiting for a price*" : "🆕 *New request*"} ${j.ref} · ${k.label}

${jobLines(j)}

👤 Customer: ${local(j.customerPhone)}${isZw(j.customerPhone) ? "" : " 🌍 (abroad - card)"}${last ? `\n💡 Last time this route: ${money(last)}` : ""}

Tap *Set Price* (or reply *price ${short} 6*). Need more info or photos? Tap *Ask Customer*.`;
  await _toAdmins(text,
    [B(`zqa_ap_${j._id}`, "💲 Set Price"), B(`zqa_am_${j._id}`, "💬 Ask Customer"), B(`zqa_ax_${j._id}`, "❌ Can't Do")],
    j.ref, `${reminder ? "Still waiting for a price" : "New request"}: ${k.short} - ${jobOneLine(j)}. Customer ${local(j.customerPhone)}. Reply: price ${short} 6`);
}

// ═════════════════════════════════════════════════════════════════════════════
// PRICE
// ═════════════════════════════════════════════════════════════════════════════
export async function applyPrice(id, amount, { note = "", by = "admin" } = {}) {
  const job = await _job(id);
  if (!job) throw new Error("Request not found");
  const amt = round2(amount);
  if (!(amt > 0) || amt > 5000) throw new Error("Enter a price between $0.50 and $5,000");
  if (!["new", "priced"].includes(job.status)) throw new Error(`${job.ref} is already ${STATUS[job.status]?.admin || job.status} - price can't change now`);
  if (job.payment?.status === "pending") throw new Error(`${job.ref} has a payment in progress - wait a minute and try again`);
  await AssuredJob.updateOne({ _id: job._id }, {
    $set: { price: amt, priceNote: cut(oneLine(note), 160), pricedAt: new Date(), pricedBy: by, status: "priced",
            "payment.status": "none", remindedUnpriced: true },
    ..._hist(by, "priced", `${money(amt)}${note ? " · " + oneLine(note) : ""}`)
  });
  const fresh = await AssuredJob.findById(job._id);
  const via = await sendQuote(fresh);
  await AssuredJob.updateOne({ _id: job._id }, { $set: { quoteSentVia: via } });
  await _set(fresh.customerPhone, "zqa", { s: "chat", id: String(fresh._id), ttl: 6 * 60 });
  return { job: fresh, via };
}

function _payButtons(j) {
  const own = ecoNumber(j.customerPhone);
  const card = cardEnabled();
  if (own) return [
    B(`zqa_eco_${j._id}`, `📱 EcoCash ${money(j.price)}`),
    card ? B(`zqa_pay_${j._id}`, "💳 Card / Other No.") : B(`zqa_ecox_${j._id}`, "✏️ Other Number"),
    B(`zqa_no_${j._id}`, "❌ No Thanks")
  ];
  if (card) return [B(`zqa_card_${j._id}`, `💳 Card ${money(j.price)}`), B(`zqa_ecox_${j._id}`, "📱 EcoCash Number"), B(`zqa_no_${j._id}`, "❌ No Thanks")];
  return [B(`zqa_ecox_${j._id}`, "📱 Pay with EcoCash"), B(`zqa_no_${j._id}`, "❌ No Thanks")];
}
function _quoteText(j) {
  const k = KINDS[j.kind];
  const after = j.kind === "delivery" ? "we send your rider straight away"
    : j.kind === "truck" ? "we book your truck straight away"
    : j.kind === "family" ? "we buy and deliver your groceries"
    : `we book your ${k.who} straight away`;
  return `💰 *Your price is ready* · ${j.ref}

${jobLines(j)}

*Total: ${money(j.price)}*${j.priceNote ? `\n_${j.priceNote}_` : ""}

✅ Pay now and ${after}. Full refund if we can't do it.
💬 Questions? Just reply to this message.`;
}
/** Send (or re-send) the price card to the customer. */
export async function sendQuote(j) {
  const pb = _payButtons(j);
  return _notify(j.customerPhone, {
    text: _quoteText(j), buttons: pb, ref: j.ref,
    pay: { ref: j.ref, desc: jobOneLine(j), amount: j.price, payload: pb[0]?.id },
    line: `Your price for ${jobOneLine(j)} is ${money(j.price)}. Reply PAY to pay ${isZw(j.customerPhone) ? "with EcoCash" : "by card or EcoCash"}.`
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// PAYMENT - EcoCash / OneMoney (Paynow) and card (Stripe)
// ═════════════════════════════════════════════════════════════════════════════
async function _paynow() { return (await import("./paynow.js")).default; }

async function _startEco(from, id, number) {
  const job = await _job(id);
  if (!job) return _say(from, "❌ We couldn't find that booking. Type *menu* to continue.");
  if (job.payment?.status === "paid") return _say(from, `✅ *${job.ref}* is already paid. Thank you!`);
  if (job.status !== "priced") return showJob(from, job._id);
  let client = null;
  try { client = await _paynow(); } catch (e) { console.error("[ASSURED] paynow load:", e.message); }
  if (!client) return _ask(from, "❌ EcoCash payments aren't available right now. Please try again in a few minutes.",
    [B(`zqa_v_${job._id}`, "🔄 Try Again"), cardEnabled() && B(`zqa_card_${job._id}`, "💳 Pay by Card")]);
  const attempt = (job.payment?.attempts || 0) + 1;
  const payRef = `${job.ref}-${attempt}`;
  const email = process.env.PAYNOW_MERCHANT_EMAIL || process.env.ZQ_PAYNOW_EMAIL || "bmusasa99@gmail.com";
  let resp = null, thrown = "";
  try {
    const pr = client.createPayment(payRef, email);
    pr.add(`ZimQuote ${KINDS[job.kind].short} ${job.ref}`.slice(0, 60), Number(job.price));
    resp = await client.sendMobile(pr, number, netOf(number));
  } catch (e) { thrown = e?.message || String(e); console.error("[ASSURED] sendMobile", thrown); }
  if (!resp || !resp.success || !resp.pollUrl) {
    const why = resp?.error || thrown || "the payment service didn't respond";
    await AssuredJob.updateOne({ _id: job._id }, { $set: { "payment.attempts": attempt, "payment.payNumber": number } });
    await _set(from, "zqa", { s: "paynum", id: String(job._id) });
    return _ask(from,
`❌ We couldn't send the ${netName(number)} prompt to ${number}.
_${cut(why, 160)}_

Type another EcoCash / OneMoney number to try again.`,
      [B(`zqa_eco_${job._id}`, "🔁 Try Again"), cardEnabled() && B(`zqa_card_${job._id}`, "💳 Pay by Card"), B(`zqa_v_${job._id}`, "⬅ Back")]);
  }
  await AssuredJob.updateOne({ _id: job._id }, {
    $set: { "payment.method": netOf(number), "payment.status": "pending", "payment.ref": payRef, "payment.pollUrl": resp.pollUrl,
            "payment.payNumber": number, "payment.attempts": attempt, "payment.startedAt": new Date(), "payment.stripeSession": "" },
    ..._hist("customer", "payment_started", `${netName(number)} ${number}`)
  });
  await _set(from, "zqa", { s: "paywait", id: String(job._id) });
  _poll(String(job._id), "eco");
  ensureSweeper();
  return _ask(from,
`📲 *Check your phone (${number})*

Enter your ${netName(number)} PIN to pay *${money(job.price)}* to *ZimQuote* for ${job.ref}.
We'll confirm here automatically.`,
    [B(`zqa_chk_${job._id}`, "🔄 Check Payment"), B(`zqa_ecox_${job._id}`, "🔁 Other Number")]);
}

async function _askNumber(from, id) {
  const job = await _job(id);
  if (!job) return _say(from, "❌ We couldn't find that booking.");
  if (job.status !== "priced") return showJob(from, job._id);
  await _set(from, "zqa", { s: "paynum", id: String(job._id) });
  return _say(from,
`📱 Type the *EcoCash* (077 / 078) or *OneMoney* (071) number to pay *${money(job.price)}* from, e.g. *0772123456*.

You'll get a PIN prompt on that phone. _Type *cancel* to stop._`);
}

async function _cardLink(job) {
  if (!cardEnabled()) return null;
  const { default: Stripe } = await import("stripe");
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const base = process.env.ZQ_ASSURED_RETURN_URL || process.env.ZQ_GROCERY_SITE || "https://zimqoute.co.zw/";
  const back = base + (base.includes("?") ? "&" : "?");
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{
      quantity: 1,
      price_data: { currency: "usd", product_data: { name: `ZimQuote ${KINDS[job.kind].short} ${job.ref}` }, unit_amount: Math.round(Number(job.price) * 100) }
    }],
    metadata: { type: "zq_assured", reference: job.ref },
    success_url: `${back}paid=1&ref=${job.ref}`,
    cancel_url: `${back}cancelled=1&ref=${job.ref}`
  });
  await AssuredJob.updateOne({ _id: job._id }, {
    $set: { "payment.method": "card", "payment.status": "pending", "payment.stripeSession": session.id, "payment.ref": session.id,
            "payment.startedAt": new Date(), "payment.pollUrl": "" },
    ..._hist("customer", "payment_started", "card link")
  });
  return session.url;
}
async function _payCard(from, id) {
  const job = await _job(id);
  if (!job) return _say(from, "❌ We couldn't find that booking.");
  if (job.payment?.status === "paid") return _say(from, `✅ *${job.ref}* is already paid. Thank you!`);
  if (job.status !== "priced") return showJob(from, job._id);
  let url = null;
  try { url = await _cardLink(job); } catch (e) { console.error("[ASSURED] card link:", e.message); }
  if (!url) return _ask(from, "❌ Card payment isn't available right now. Please pay with EcoCash.", [B(`zqa_ecox_${job._id}`, "📱 Pay with EcoCash")]);
  await _set(from, "zqa", null);
  _poll(String(job._id), "card");
  ensureSweeper();
  return _ask(from,
`💳 *Pay ${money(job.price)} by card* · ${job.ref}

Tap the secure link below (Visa / Mastercard):
${url}

We'll confirm here as soon as it goes through.`,
    [B(`zqa_chk_${job._id}`, "✅ I've Paid"), B(`zqa_ecox_${job._id}`, "📱 Use EcoCash")]);
}

/** Ask Paynow / Stripe once. Returns "paid" | "pending" | "failed" | "none". */
export async function checkPayment(id) {
  const job = await _job(id);
  if (!job) return "none";
  if (job.payment?.status === "paid") return "paid";
  const p = job.payment || {};
  try {
    if (p.method === "card" && p.stripeSession && process.env.STRIPE_SECRET_KEY) {
      const { default: Stripe } = await import("stripe");
      const s = await new Stripe(process.env.STRIPE_SECRET_KEY).checkout.sessions.retrieve(p.stripeSession);
      if (s?.payment_status === "paid") { await markPaid(job._id, { method: "card", ref: String(s.payment_intent || s.id), by: "stripe" }); return "paid"; }
      if (s?.status === "expired") {
        await AssuredJob.updateOne({ _id: job._id, "payment.status": "pending" }, { $set: { "payment.status": "failed" } });
        return "failed";
      }
      return "pending";
    }
    if (p.pollUrl) {
      const client = await _paynow();
      const st = await client.pollTransaction(p.pollUrl);
      const s = String(st?.status || "").toLowerCase();
      if (s === "paid" || s === "awaiting delivery" || s === "delivered") {
        await markPaid(job._id, { method: p.method || "ecocash", ref: p.ref, by: "paynow" });
        return "paid";
      }
      if (["cancelled", "failed", "disputed"].includes(s)) {
        await AssuredJob.updateOne({ _id: job._id, "payment.status": "pending" }, { $set: { "payment.status": "failed" } });
        return "failed";
      }
      return "pending";
    }
  } catch (e) { console.warn("[ASSURED] check:", e.message); return "pending"; }
  return p.status === "pending" ? "pending" : "none";
}

const _polling = new Set();
function _poll(id, mode) {
  const key = `${id}:${mode}`;
  if (_polling.has(key)) return;
  _polling.add(key);
  const max = mode === "card" ? 45 : 18;              // card: 15 min · EcoCash: 3 min
  const every = mode === "card" ? 20000 : 10000;
  let n = 0;
  const iv = setInterval(async () => {
    n++;
    let r = "pending";
    try { r = await checkPayment(id); } catch (_) {}
    if (r === "pending" && n < max) return;
    clearInterval(iv); _polling.delete(key);
    if (r === "paid" || r === "none") return;
    const job = await AssuredJob.findById(id).lean().catch(() => null);
    if (!job || job.payment?.status === "paid") return;
    if (r === "failed") {
      await _set(job.customerPhone, "zqa", null);
      await _ask(job.customerPhone, `❌ The payment for *${job.ref}* didn't go through. No money was taken.\n\nTry again when you're ready.`,
        [B(`zqa_v_${job._id}`, "🔁 Try Again"), cardEnabled() && B(`zqa_card_${job._id}`, "💳 Pay by Card")]);
    } else if (mode === "eco") {
      await _ask(job.customerPhone, `⏳ We haven't seen the payment for *${job.ref}* yet. If you entered your PIN, tap *Check Payment* in a minute.`,
        [B(`zqa_chk_${job._id}`, "🔄 Check Payment"), B(`zqa_v_${job._id}`, "🔁 Try Again")]);
    }
  }, every);
  if (iv.unref) iv.unref();
}

/** Mark paid (Paynow / Stripe / admin "paid cash"). Idempotent. */
export async function markPaid(id, { method = "ecocash", ref = "", by = "system" } = {}) {
  const job = await _job(id);
  if (!job) return false;
  const upd = await AssuredJob.findOneAndUpdate(
    { _id: job._id, "payment.status": { $ne: "paid" } },
    { $set: { "payment.status": "paid", "payment.paidAt": new Date(), "payment.method": method,
              "payment.amount": job.price, ...(ref ? { "payment.ref": ref } : {}) },
      ..._hist(by === "system" || by === "paynow" || by === "stripe" ? "system" : "admin", "paid", `${money(job.price)} ${method}${ref ? " " + ref : ""}${by && !["system", "paynow", "stripe"].includes(by) ? " · by " + by : ""}`) },
    { new: true }
  );
  if (!upd) return false;
  const wasOpen = ["new", "priced", "cancelled", "declined"].includes(upd.status);
  if (wasOpen) await AssuredJob.updateOne({ _id: upd._id }, { $set: { status: "paid", cancelledAt: null } });
  const j = await AssuredJob.findById(upd._id);
  await _set(j.customerPhone, "zqa", null);
  const k = KINDS[j.kind];
  const next = j.kind === "delivery" ? "We're sending your rider now and will message you their name and number here."
    : j.kind === "truck" ? "We're booking your truck now and will message you the driver's name, number and number plate here."
    : j.kind === "family" ? "We're buying your groceries now and will update you here."
    : `We're booking your ${k.who} now and will message you their name and number here.`;
  await _notify(j.customerPhone, {
    text:
`✅ *Payment received - ${money(j.price)}*
${j.ref} · ${fmtWhen(new Date())}

Your booking is confirmed. ${next}

_Keep this message as your receipt._`,
    buttons: [B("zqa_mine", "📋 My Bookings"), B("main_menu_back", "🏠 Main Menu")],
    ref: j.ref, line: `Payment received ${money(j.price)}. Your booking is confirmed - ${next}`
  });
  const short = j.ref.replace(/^ZQA-/, "");
  await _toAdmins(
`💰 *PAID ${money(j.price)}* · ${j.ref} (${method})

${jobLines(j)}

👤 ${local(j.customerPhone)}
👉 Assign a partner now - or reply *assign ${short} Name 0771234567 4.5*`,
    [B(`zqa_aa_${j._id}`, "👷 Assign Partner"), B(`zqa_av_${j._id}`, "📄 Open Job")],
    j.ref, `PAID ${money(j.price)} - ${jobOneLine(j)}. Assign now: reply assign ${short} Name 0771234567 payout`);
  _logActivity(`💰 Paid ${money(j.price)} · ${j.ref}`, jobOneLine(j), j);
  console.log(`[ASSURED] PAID ${j.ref} ${money(j.price)} ${method}`);
  return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// ASSIGN / DONE / CANCEL / DECLINE / REFUND
// ═════════════════════════════════════════════════════════════════════════════
/** Partners to offer for a job: recent outside partners + active platform providers. */
export async function partnerOptions(kind, { limit = 8, vehicle = "" } = {}) {
  const out = [];
  try {
    const prev = await AssuredJob.aggregate([
      { $match: { kind, "partner.phone": { $nin: ["", null] } } },
      { $sort: { assignedAt: -1 } },
      { $group: { _id: "$partner.phone", name: { $first: "$partner.name" }, supplierId: { $first: "$partner.supplierId" }, jobs: { $sum: 1 } } },
      { $limit: 5 }
    ]);
    prev.forEach(p => out.push({ name: p.name || local(p._id), phone: p._id, supplierId: p.supplierId || null, source: p.supplierId ? "platform" : "outside", jobs: p.jobs }));
  } catch (_) {}
  if (kind === "truck") {               // approved + paid truck owners (services/truckOwners.js)
    try {
      const { truckPartnerOptions } = await import("./truckOwners.js");
      for (const o of await truckPartnerOptions({ vehicle, limit })) if (!out.some(x => x.phone === o.phone)) out.push(o);
    } catch (e) { console.warn("[ASSURED] truck partners:", e.message); }
    return out.slice(0, limit);
  }
  try {
    const SP = (await import("../models/supplierProfile.js")).default;
    const q = kind === "plumbing" ? { categories: "plumbing", active: true }
      : kind === "electrical" ? { categories: "electrical", active: true }
      : { profileType: "biker", active: true };
    const rows = await SP.find(q, { businessName: 1, riderDisplayName: 1, phone: 1, "location.area": 1, "location.city": 1, verified: 1 })
      .sort({ verified: -1, completedTrips: -1, tierRank: -1 }).limit(6).lean();     // ✅ verified partners first
    for (const s of rows) {
      const ph = intl(s.phone);
      if (!ph || out.some(o => o.phone === ph)) continue;
      out.push({ name: `${s.verified ? "✅ " : ""}${s.riderDisplayName || s.businessName || local(ph)}`, phone: ph, supplierId: s._id, source: "platform",
                 area: [s.location?.area, s.location?.city].filter(Boolean).join(", ") });
    }
  } catch (_) {}
  return out.slice(0, limit);
}

export function parsePartner(text) {
  const t = oneLine(text);
  const m = _findPhone(t);
  if (!m) return null;
  const phone = intl(m.text);
  if (phone.length < 11 || phone.length > 13) return null;
  const before = t.slice(0, m.index).replace(/[,;:-]+\s*$/, "").trim();
  let after = t.slice(m.index + m.text.length).trim();
  let payout = null;
  const pm = after.match(/^[,;:\s-]*\$?\s*(\d+(?:\.\d{1,2})?)\b\s*(.*)$/);
  if (pm) { payout = round2(pm[1]); after = pm[2].trim(); }
  const name = cut(before || after || local(phone), 60);
  return { name, phone, payout };
}

export async function assignPartner(id, { name, phone, supplierId = null, source = "outside", payout = null, by = "admin" } = {}) {
  const job = await _job(id);
  if (!job) throw new Error("Request not found");
  if (!["paid", "assigned"].includes(job.status)) {
    throw new Error(job.status === "priced" || job.status === "new" ? `${job.ref} isn't paid yet - mark it paid first (cash) or wait for payment` : `${job.ref} is ${STATUS[job.status]?.admin || job.status}`);
  }
  const ph = intl(phone);
  if (ph.length < 11 || ph.length > 13) throw new Error("Enter the partner's WhatsApp number, e.g. 0771234567");
  const nm = cut(oneLine(name) || local(ph), 60);
  const pay = payout === null || payout === undefined || payout === "" ? null : round2(payout);
  if (pay !== null && (!(pay >= 0) || pay > 5000)) throw new Error("Payout must be between $0 and $5,000");
  const re = job.status === "assigned" && job.partner?.phone && job.partner.phone !== ph;
  await AssuredJob.updateOne({ _id: job._id }, {
    $set: { status: "assigned", assignedAt: new Date(), remindedUnassigned: true,
            partner: { name: nm, phone: ph, supplierId: isId(supplierId) ? new mongoose.Types.ObjectId(String(supplierId)) : null, source: isId(supplierId) ? "platform" : (source || "outside") },
            payout: pay, payoutStatus: "unpaid" },
    ..._hist(by, re ? "reassigned" : "assigned", `${nm} ${local(ph)}${pay !== null ? " · payout " + money(pay) : ""}`)
  });
  const j = await AssuredJob.findById(job._id);
  const k = KINDS[j.kind];

  // Customer
  let ctext, cbtns;
  if (j.kind === "delivery") {
    ctext = `🏍️ *Your rider is booked* · ${j.ref}\n\n👤 ${nm}\n📞 ${local(ph)}\n\n${j.pickup} → ${j.dropoff}\nThey'll call you shortly. Tap *Received* once it's delivered.`;
    cbtns = [B(`zqa_ok_${j._id}`, "✅ Received"), B(`zqa_prob_${j._id}`, "⚠️ Problem")];
  } else if (j.kind === "truck") {
    ctext = `🚚 *Your truck is booked* · ${j.ref}\n\n👤 ${nm}\n📞 ${local(ph)}\n\n📍 ${j.pickup}${j.dropoff ? " → " + j.dropoff : ""}\nThe driver will call you to confirm the time. Tap *Delivered* when the job is done.`;
    cbtns = [B(`zqa_ok_${j._id}`, "✅ Delivered"), B(`zqa_prob_${j._id}`, "⚠️ Problem")];
  } else if (j.kind === "family") {
    ctext = `🛒 *We're buying your groceries* · ${j.ref}\n\nDelivering to: ${_recipientLine(j) || "you"}\n👤 ${nm} (📞 ${local(ph)}) is handling it.\n\nTap *Delivered* once it arrives.`;
    cbtns = [B(`zqa_ok_${j._id}`, "✅ Delivered"), B(`zqa_prob_${j._id}`, "⚠️ Problem")];
  } else {
    ctext = `${k.icon} *Your ${k.who} is booked* · ${j.ref}\n\n👤 ${nm}\n📞 ${local(ph)}\n📍 ${j.area}\n\nThey'll call you to confirm the time. Tap *Job Done* when finished.`;
    cbtns = [B(`zqa_ok_${j._id}`, "✅ Job Done"), B(`zqa_prob_${j._id}`, "⚠️ Problem")];
  }
  await _notify(j.customerPhone, { text: ctext, buttons: cbtns, ref: j.ref,
    line: `Your ${j.kind === "family" ? "order" : k.who} is booked: ${nm}, ${local(ph)}. They will contact you shortly.` });

  // Partner
  const contact = j.kind === "family" && j.recipient?.phone
    ? `👤 Deliver to: ${_recipientLine(j)}\n👉 wa.me/${intl(j.recipient.phone)}\n🧾 Ordered by: ${local(j.customerPhone)}`
    : `👤 Customer: ${j.customerName ? j.customerName + " · " : ""}${local(j.customerPhone)}\n👉 wa.me/${j.customerPhone}`;
  const details = j.kind === "delivery" ? `📍 From: ${j.pickup}\n📍 To: ${j.dropoff}\n📦 ${j.details}`
    : j.kind === "truck" ? `🚚 ${j.vehicle ? vehicleLabel(j.vehicle) : "Truck"}\n📍 From: ${j.pickup}${j.dropoff ? `\n📍 To: ${j.dropoff}` : ""}\n📦 ${cut(j.details, 500)}`
    : j.kind === "family" ? `🛒 ${cut(j.details, 600)}`
    : `${k.icon} ${cut(j.details, 500)}\n📍 ${j.area}`;
  const ptext =
`🧾 *New job ${j.ref}* - ZimQuote

${details}

${contact}${pay !== null ? `\n💵 Your pay: *${money(pay)}*` : ""}

Contact them now. Tap *Job Done* when finished.`;
  const pvia = await _notify(ph, { text: ptext, buttons: [B(`zqa_pd_${j._id}`, "✅ Job Done")], ref: j.ref,
    line: `New job: ${jobOneLine(j)}. Contact ${j.kind === "family" && j.recipient?.phone ? local(j.recipient.phone) : local(j.customerPhone)}.${pay !== null ? " Your pay " + money(pay) + "." : ""} Reply DONE ${j.ref} when finished.` });
  await AssuredJob.updateOne({ _id: j._id }, { $set: { partnerNotifiedVia: pvia } });
  return { job: j, partnerVia: pvia };
}

export async function markDone(id, { by = "admin" } = {}) {
  const job = await _job(id);
  if (!job) throw new Error("Request not found");
  if (job.status === "done") return job;
  if (!["paid", "assigned"].includes(job.status)) throw new Error(`${job.ref} is ${STATUS[job.status]?.admin || job.status} - can't mark it done`);
  await AssuredJob.updateOne({ _id: job._id }, { $set: { status: "done", doneAt: new Date(), doneBy: by }, ..._hist(by, "done") });
  const j = await AssuredJob.findById(job._id);
  if (j.kind === "truck" && j.partner?.supplierId) import("./truckOwners.js").then(m => m.noteJobDone(String(j.partner.supplierId))).catch(() => {});
  await _notify(j.customerPhone, {
    text: `${by === "customer" ? "🙏 Thanks for confirming!" : "🎉 *All done!*"} · ${j.ref}\n\nHow did we do?`,
    buttons: [B(`zqa_rt_${j._id}_5`, "⭐ Great"), B(`zqa_rt_${j._id}_3`, "👍 OK"), B(`zqa_rt_${j._id}_1`, "👎 Not Good")],
    ref: j.ref, line: `Your booking is complete. Thank you for using ZimQuote!`
  });
  if (by !== "admin") {
    await _toAdmins(`✅ *${j.ref} done* (confirmed by ${by})\n${jobOneLine(j)}${j.partner?.name ? `\n👷 ${j.partner.name}${j.payout != null ? " · pay " + money(j.payout) : ""}` : ""}`,
      null, j.ref, `${j.ref} done (confirmed by ${by})`);
  }
  return j;
}

/** Customer / admin cancels BEFORE paying. */
export async function cancelJob(id, { by = "customer", reason = "" } = {}) {
  const job = await _job(id);
  if (!job) throw new Error("Request not found");
  if (!["new", "priced"].includes(job.status)) throw new Error(`${job.ref} is ${STATUS[job.status]?.admin || job.status} - use refund instead`);
  await AssuredJob.updateOne({ _id: job._id }, {
    $set: { status: "cancelled", cancelledAt: new Date(), cancelledBy: by, cancelReason: cut(oneLine(reason), 200) },
    ..._hist(by, "cancelled", reason)
  });
  return AssuredJob.findById(job._id);
}

/** We can't do it. If already paid, a refund is flagged for the admin. */
export async function declineJob(id, { reason = "", by = "admin" } = {}) {
  const job = await _job(id);
  if (!job) throw new Error("Request not found");
  if (!OPEN.includes(job.status)) throw new Error(`${job.ref} is already ${STATUS[job.status]?.admin || job.status}`);
  const paid = job.payment?.status === "paid";
  await AssuredJob.updateOne({ _id: job._id }, {
    $set: { status: "declined", cancelledAt: new Date(), cancelledBy: by, cancelReason: cut(oneLine(reason), 200), ...(paid ? { refundRequested: true } : {}) },
    ..._hist(by, "declined", reason)
  });
  const j = await AssuredJob.findById(job._id);
  await _set(j.customerPhone, "zqa", null);
  const why = oneLine(reason) ? `\n_${cut(oneLine(reason), 200)}_` : "";
  await _notify(j.customerPhone, {
    text: `😔 *Sorry - we can't take ${j.ref} right now.*${why}\n\n${paid ? `Your *${money(j.price)}* will be refunded to the number you paid from. We'll message you when it's done.` : "Nothing was charged. Please try again later."}`,
    buttons: [B(`zqa_new_${j.kind}`, "🔁 Book Again"), B("main_menu_back", "🏠 Main Menu")],
    ref: j.ref, line: `Sorry, we can't take this booking right now.${paid ? " Your " + money(j.price) + " will be refunded." : " Nothing was charged."}`
  });
  return j;
}

export async function markRefunded(id, { by = "admin", note = "" } = {}) {
  const job = await _job(id);
  if (!job) throw new Error("Request not found");
  if (job.payment?.status !== "paid") throw new Error(`${job.ref} was never paid`);
  if (job.status === "refunded") return job;
  await AssuredJob.updateOne({ _id: job._id }, {
    $set: { status: "refunded", refundedAt: new Date(), refundRequested: false }, ..._hist(by, "refunded", note)
  });
  const j = await AssuredJob.findById(job._id);
  await _notify(j.customerPhone, {
    text: `💸 *Refund done* · ${j.ref}\n\n${money(j.price)} has been sent back to you${j.payment?.payNumber ? ` (${j.payment.payNumber})` : ""}. Sorry we couldn't help this time.`,
    buttons: [B("zqa_home", "⚡ Book a Service"), B("main_menu_back", "🏠 Main Menu")],
    ref: j.ref, line: `Refund done: ${money(j.price)} has been sent back to you.`
  });
  return j;
}

export async function setPayout(id, { payout = null, paid = null, by = "admin" } = {}) {
  const job = await _job(id);
  if (!job) throw new Error("Request not found");
  const $set = {};
  if (payout !== null && payout !== undefined && payout !== "") {
    const p = round2(payout);
    if (!(p >= 0) || p > 5000) throw new Error("Payout must be between $0 and $5,000");
    $set.payout = p;
  }
  if (paid === true)  { $set.payoutStatus = "paid"; $set.payoutPaidAt = new Date(); }
  if (paid === false) { $set.payoutStatus = "unpaid"; $set.payoutPaidAt = null; }
  if (!Object.keys($set).length) return job;
  await AssuredJob.updateOne({ _id: job._id }, { $set, ..._hist(by, "payout", `${$set.payout != null ? money($set.payout) : ""} ${$set.payoutStatus || ""}`.trim()) });
  return AssuredJob.findById(job._id);
}

// ═════════════════════════════════════════════════════════════════════════════
// CUSTOMER SCREENS
// ═════════════════════════════════════════════════════════════════════════════
export async function showHome(from) {
  await _set(from, "zqa", null);
  return _pick(from,
`⚡ *Book a Service*

Tell us what you need - we send you the price, you pay with EcoCash or card, and we get it done. ✅ Full refund if we can't.`,
    [
      R("zqa_new_delivery",   "🏍️ Biker / Delivery", "Parcels, food, documents - across town"),
      R("zqa_new_truck",      "🚚 Truck / Van Hire", "Move house, goods, building materials, any town"),
      R("zqa_new_plumbing",   "🔧 Plumber",          "Leaks, burst pipes, geysers, blocked drains"),
      R("zqa_new_electrical", "⚡ Electrician",      "Faults, wiring, plugs, lights, DB boards"),
      R("zqa_family",         "🛒 We Buy Groceries", "Send your shopping list - we buy & deliver it"),
      R("zqa_mine",           "📋 My Bookings",      "Track, pay or rate your bookings"),
      R("trk_join",           "🚚 List My Truck",    "Own a truck or van? Get jobs from ZimQuote"),
      R("main_menu_back",     "🏠 Main Menu")
    ]);
}

async function _familyIntro(from) {
  return _ask(from,
`🛒 *We Buy Your Groceries*

Two easy ways:
🧺 *Hampers* - ready grocery packs at fixed prices
📝 *My Own List* - type what you need, we buy it and deliver it to you or anyone in Harare

Pay with EcoCash, or by card if you're outside Zimbabwe.`,
    [B("grc_home", "🧺 Hampers"), B("zqa_new_family", "📝 My Own List"), B("zqa_home", "⬅ Back")]);
}

const _cancelHint = "\n\n_Type *cancel* to stop._";
async function _startFlow(from, kind) {
  if (kind === "delivery" && !deliveryEnabled()) {
    await _set(from, "zqa", null);
    const { handleIncomingMessage } = await import("./chatbotEngine.js");
    await handleIncomingMessage({ from, action: "biker_request_rider" });
    return true;
  }
  if (kind === "delivery") {
    await _set(from, "zqa", { k: kind, s: "from", d: {} });
    return _say(from,
`🏍️ *Biker / Delivery*

📍 *Where should the rider collect from?*
Type the area or place, e.g. _Avondale shops_

_Tip: type both at once, e.g. *Avondale to Borrowdale*_${_cancelHint}`);
  }
  if (kind === "truck") {
    await _set(from, "zqa", { k: kind, s: "size", d: {} });
    return _pick(from,
`🚚 *Truck / Van Hire*

*What size do you need?*
Tap one, or type it (e.g. _5 ton_). Not sure? Tap *Not sure* - we'll advise.${_cancelHint}`,
      [...VEHICLES, UNSURE].map(v => R(`zqa_tsz_${v.code}`, `${v.icon} ${v.label}`, v.desc)));
  }
  if (kind === "family") {
    await _set(from, "zqa", { k: kind, s: "what", d: {} });
    return _say(from,
`🛒 *We Buy Groceries*

📝 *What should we buy?*
Type your list, e.g. _10kg mealie meal, 2L cooking oil, 2kg sugar, 1 tray eggs_${_cancelHint}`);
  }
  const k = KINDS[kind];
  await _set(from, "zqa", { k: kind, s: "what", d: {} });
  return _say(from,
`${k.icon} *Book a${kind === "electrical" ? "n" : ""} ${k.label}*

🛠️ *What needs fixing?*
e.g. _${kind === "plumbing" ? "burst pipe under the kitchen sink" : "no power in the bedrooms, breaker keeps tripping"}_${_cancelHint}`);
}

async function _flowText(from, st, raw) {
  const t = String(raw || "").trim();
  const d = st.d || {};
  if (t.length < 2) return _say(from, "Please type a short answer, or *cancel* to stop.");
  const k = st.k;

  if (k === "delivery") {
    if (st.s === "from") {
      const m = t.match(/^(?:from\s+)?(.{2,80}?)\s+(?:to|→|->|-to-)\s+(.{2,80})$/i);
      if (m) {
        await _set(from, "zqa", { ...st, s: "what", d: { ...d, from: m[1].trim(), to: m[2].trim() } });
        return _say(from, `📦 *What are we moving, and when?*\ne.g. _small parcel, now_ or _documents, tomorrow 9am_${_cancelHint}`);
      }
      await _set(from, "zqa", { ...st, s: "to", d: { ...d, from: t.slice(0, 160) } });
      return _say(from, `📍 *Where is it going?*\ne.g. _Borrowdale, Sam Levy's_${_cancelHint}`);
    }
    if (st.s === "to") {
      await _set(from, "zqa", { ...st, s: "what", d: { ...d, to: t.slice(0, 160) } });
      return _say(from, `📦 *What are we moving, and when?*\ne.g. _small parcel, now_ or _documents, tomorrow 9am_${_cancelHint}`);
    }
    if (st.s === "what") return _submit(from, st, { pickup: d.from, dropoff: d.to, details: t });
  }
  if (k === "truck") {
    if (st.s === "size") return _truckSize(from, st, vehicleFromText(t) || "", t);
    if (st.s === "from") {
      const m = t.match(/^(?:from\s+)?(.{2,80}?)\s+(?:to|→|->|-to-)\s+(.{2,80})$/i);
      await _set(from, "zqa", { ...st, s: "what", d: { ...d, from: (m ? m[1] : t).trim().slice(0, 160), to: m ? m[2].trim().slice(0, 160) : "" } });
      return _say(from, `📦 *What's the load, and when?*\ne.g. _3-bedroom house furniture, Saturday 8am_ or _river sand 10 cubes, Monday_ or _hire for 2 days, building site_${_cancelHint}`);
    }
    if (st.s === "what") return _submit(from, st, { pickup: d.from, dropoff: d.to, details: t, vehicle: d.vehicle || "" });
  }
  if (k === "family") {
    if (st.s === "what") {
      await _set(from, "zqa", { ...st, s: "who", d: { ...d, what: t.slice(0, 1200) } });
      return _say(from, `👤 *Who should we deliver to?*\nIt can be you or someone else. Type their name, phone number and area, e.g. _Mai Tendai 0772123456 Glen View 3_${_cancelHint}`);
    }
    if (st.s === "who") {
      if (!_findPhone(t)) return _say(from, "Please include their *phone number* so the rider can reach them, e.g. _Mai Tendai 0772123456 Glen View_");
      return _submit(from, st, { details: d.what, recipientRaw: t });
    }
  }
  if (k === "plumbing" || k === "electrical") {
    if (st.s === "what") {
      await _set(from, "zqa", { ...st, s: "where", d: { ...d, what: t.slice(0, 1200) } });
      return _say(from, `📍 *Where is the job, and when?*\ne.g. _Mabelreign, today afternoon_${_cancelHint}`);
    }
    if (st.s === "where") return _submit(from, st, { details: d.what, area: t });
  }
  await _set(from, "zqa", null);
  return showHome(from);
}

async function _submit(from, st, fields) {
  let job;
  try {
    job = await createJob({ kind: st.k, customerPhone: from, ...fields });
  } catch (e) {
    await _set(from, "zqa", null);
    return _ask(from, `❌ ${e.message}. Let's try again.`, [B(`zqa_new_${st.k}`, "🔁 Start Again"), B("main_menu_back", "🏠 Main Menu")]);
  }
  // Stay open for 30 min: photos / documents / extra notes go straight to this job.
  await _set(from, "zqa", { s: "chat", id: String(job._id), ttl: 30 });
  const extra = MEDIA.enabled
    ? `📷 *Have a photo or document?* (optional)
Send up to ${ASK_FILES} now - e.g. ${_photoHint(job.kind)}. It helps us give you the right price.

No photos? No problem - you'll get your price here in a few minutes.`
    : `Anything to add? Just type it here.

You'll get your price here in a few minutes.`;
  return _ask(from,
`✅ *Request received* · ${job.ref}

${jobLines(job)}

${extra}
_You only pay once you're happy with the price._`,
    [B("zqa_mine", "📋 My Bookings"), B(`zqa_cx_${job._id}`, "❌ Cancel Request"), B("main_menu_back", "🏠 Main Menu")]);
}

async function _truckSize(from, st, code, typed = "") {
  const vehicle = vehicleBy(code) ? code : cut(oneLine(typed), 40);
  if (!vehicle) return _say(from, "Please tap a size, or type it, e.g. *5 ton*.");
  await _set(from, "zqa", { ...st, s: "from", d: { ...(st.d || {}), vehicle } });
  return _say(from,
`${vehicleLabel(vehicle)} ✅

📍 *From where to where?*
e.g. _Msasa to Chitungwiza_ or _Harare to Bulawayo_
Hiring by the day? Type the area, e.g. _Ruwa building site_${_cancelHint}`);
}

function _photoHint(kind) {
  return kind === "delivery" ? "the parcel or the address"
    : kind === "truck" ? "the load, the goods or the site"
    : kind === "family" ? "a photo of your list"
    : kind === "electrical" ? "the fault, plug or DB board"
    : "the leak, pipe or geyser";
}

export async function showMine(from) {
  const list = await AssuredJob.find({ customerPhone: intl(from) }).sort({ createdAt: -1 }).limit(9).lean();
  if (!list.length) {
    return _ask(from, "📋 *My Bookings*\n\nYou have no bookings yet.", [B("zqa_home", "⚡ Book a Service"), B("main_menu_back", "🏠 Main Menu")]);
  }
  const rows = list.map(j => R(`zqa_v_${j._id}`, `${KINDS[j.kind]?.icon || "•"} ${j.ref}`,
    `${STATUS[j.status]?.customer || j.status}${j.price ? " · " + money(j.price) : ""} · ${jobOneLine(j)}`));
  rows.push(R("zqa_home", "⚡ New Booking"));
  return _pick(from, "📋 *My Bookings*\nTap one to see it, pay or track it.", rows);
}

export async function showJob(from, id, { noChat = false } = {}) {
  const j = await _job(id);
  if (!j || (intl(j.customerPhone) !== intl(from) && !(await isAdmin(from)))) return showMine(from);
  const head = `${KINDS[j.kind].icon} *${j.ref}* · ${STATUS[j.status]?.customer || j.status}\n\n${jobLines(j)}`;
  switch (j.status) {
    case "new":
      return _ask(from, `${head}\n\n⏳ We're working out your price - you'll get it here shortly.`,
        [B(`zqa_msg_${j._id}`, MEDIA.enabled ? "💬 Add Info / Photos" : "💬 Add Info"), B(`zqa_cx_${j._id}`, "❌ Cancel Request"), B("zqa_mine", "📋 My Bookings")]);
    case "priced":
      if (j.payment?.status === "pending") {
        return _ask(from, `${head}\n\n*Total: ${money(j.price)}*\n⏳ Waiting for your payment to go through.`,
          [B(`zqa_chk_${j._id}`, "🔄 Check Payment"), B(`zqa_ecox_${j._id}`, "🔁 Pay Again"), cardEnabled() && B(`zqa_card_${j._id}`, "💳 Pay by Card")]);
      }
      if (!noChat && intl(j.customerPhone) === intl(from)) await _set(from, "zqa", { s: "chat", id: String(j._id), ttl: 6 * 60 });
      return _ask(from, _quoteText(j), _payButtons(j));
    case "paid":
      return _ask(from, `${head}\n\n✅ Paid ${money(j.price)}. We're assigning your ${KINDS[j.kind].who} now.${j.refundRequested ? "\n💸 Refund requested - our team is on it." : ""}`,
        [B(`zqa_prob_${j._id}`, "⚠️ Need Help"), !j.refundRequested && B(`zqa_cx_${j._id}`, "❌ Cancel"), B("zqa_mine", "📋 My Bookings")]);
    case "assigned":
      return _ask(from, `${head}\n\n👤 ${j.partner?.name || ""}${j.partner?.phone ? "\n📞 " + local(j.partner.phone) : ""}`,
        [B(`zqa_ok_${j._id}`, j.kind === "delivery" ? "✅ Received" : (j.kind === "family" || j.kind === "truck") ? "✅ Delivered" : "✅ Job Done"), B(`zqa_prob_${j._id}`, "⚠️ Problem")]);
    case "done":
      return _ask(from, `${head}\n\n🎉 Completed${j.doneAt ? " " + fmtWhen(j.doneAt) : ""}. Thank you!`,
        [B(`zqa_new_${j.kind}`, "🔁 Book Again"), B("main_menu_back", "🏠 Main Menu")]);
    default:
      return _ask(from, `${head}${j.status === "declined" && j.refundRequested ? "\n\n💸 Your refund is being processed." : ""}`,
        [B(`zqa_new_${j.kind}`, "🔁 Book Again"), B("main_menu_back", "🏠 Main Menu")]);
  }
}

async function _customerCancel(from, id, confirmed = false) {
  const j = await _job(id);
  if (!j || intl(j.customerPhone) !== intl(from)) return showMine(from);
  if (["new", "priced"].includes(j.status)) {
    if (j.payment?.status === "pending") {
      return _ask(from, `⏳ A payment for *${j.ref}* is in progress. If you didn't enter your PIN, wait a minute and try again.`, [B(`zqa_chk_${j._id}`, "🔄 Check Payment")]);
    }
    await cancelJob(j._id, { by: "customer" });
    await _set(from, "zqa", null);
    if (j.status === "priced") _toAdmins(`❌ Customer cancelled *${j.ref}* (${money(j.price)})\n${jobOneLine(j)}`, null, j.ref, `Customer cancelled ${j.ref}`).catch(() => {});
    return _ask(from, `❌ *${j.ref}* cancelled. Nothing was charged.`, [B("zqa_home", "⚡ Book a Service"), B("main_menu_back", "🏠 Main Menu")]);
  }
  if (["paid", "assigned"].includes(j.status)) {
    if (!confirmed) {
      return _ask(from, `Cancel *${j.ref}* and get your *${money(j.price)}* refunded?`,
        [B(`zqa_cxy_${j._id}`, "✅ Yes, Refund Me"), B(`zqa_v_${j._id}`, "⬅ Keep Booking")]);
    }
    await AssuredJob.updateOne({ _id: j._id }, { $set: { refundRequested: true }, ..._hist("customer", "refund_requested") });
    await _toAdmins(`💸 *Refund requested* · ${j.ref} · ${money(j.price)}\n${jobOneLine(j)}\n👤 ${local(j.customerPhone)}${j.payment?.payNumber ? ` (paid from ${j.payment.payNumber})` : ""}${j.partner?.name ? `\n👷 Assigned: ${j.partner.name} ${local(j.partner.phone)} - tell them it's off` : ""}`,
      [B(`zqa_ar_${j._id}`, "💸 Mark Refunded"), B(`zqa_av_${j._id}`, "📄 Open Job")], j.ref, `Refund requested for ${j.ref} (${money(j.price)})`);
    return _ask(from, `👍 We've asked our team to refund *${money(j.price)}* for ${j.ref}. You'll get a message here when it's done.`, [B("main_menu_back", "🏠 Main Menu")]);
  }
  return showJob(from, j._id);
}

async function _problem(from, id, text) {
  const j = await _job(id);
  if (!j) return false;
  await AssuredJob.updateOne({ _id: j._id }, {
    $set: { problem: cut(oneLine(text), 600) },
    $push: { history: { at: new Date(), by: "customer", event: "problem", note: cut(String(text), 300) },
             messages: { at: new Date(), from: "customer", text: cut(String(text), 1500) } }
  });
  await _set(from, "zqa", { s: "chat", id: String(j._id), ttl: 60 });
  await _toAdmins(`⚠️ *Problem reported* · ${j.ref}\n"${cut(oneLine(text), 600)}"\n\n${jobOneLine(j)}\n👤 Customer: ${local(j.customerPhone)} · wa.me/${j.customerPhone}${j.partner?.name ? `\n👷 ${j.partner.name} ${local(j.partner.phone)}` : ""}`,
    [B(`zqa_am_${j._id}`, "💬 Reply"), B(`zqa_av_${j._id}`, "📄 Open Job")], j.ref, `Problem reported on ${j.ref}: ${oneLine(text)}. Call ${local(j.customerPhone)}`);
  return _ask(from, `🙏 Thanks - our team has your message and will call you shortly about *${j.ref}*.`, [B(`zqa_v_${j._id}`, "📄 My Booking"), B("main_menu_back", "🏠 Main Menu")]);
}

// ═════════════════════════════════════════════════════════════════════════════
// CHAT + PHOTOS / DOCUMENTS
// ═════════════════════════════════════════════════════════════════════════════
function _adminChatButtons(j) {
  return ["new", "priced"].includes(j.status)
    ? [B(`zqa_am_${j._id}`, "💬 Reply"), B(`zqa_ap_${j._id}`, j.status === "new" ? "💲 Set Price" : "💲 Change Price"), B(`zqa_av_${j._id}`, "📄 Open Job")]
    : [B(`zqa_am_${j._id}`, "💬 Reply"), B(`zqa_av_${j._id}`, "📄 Open Job")];
}
const ACCEPT_RE = /^(pay|pay now|yes|yeah|yep|ok|okay|ok pay|accept|i accept|accepted|agreed|go ahead|proceed|sure|fine|deal)[.!]*$/i;

/** Customer typed while a job conversation is open. */
async function _chatText(from, st, raw) {
  const j = await _job(st.id);
  if (!j || !OPEN.includes(j.status)) { await _set(from, "zqa", null); return false; }
  if (j.status === "priced" && j.payment?.status !== "pending" && ACCEPT_RE.test(raw)) { await showJob(from, j._id); return true; }
  const text = cut(String(raw).trim(), 1500);
  await AssuredJob.updateOne({ _id: j._id }, { $push: { messages: { at: new Date(), from: "customer", text } } });
  await _set(from, "zqa", { s: "chat", id: String(j._id), ttl: Math.max(60, st.ttl || 60) });
  const short = j.ref.replace(/^ZQA-/, "");
  await _toAdmins(`💬 *${j.ref}* · customer says:\n"${cut(oneLine(text), 700)}"\n\n${jobOneLine(j)}\n👤 ${local(j.customerPhone)}`,
    _adminChatButtons(j), j.ref, `Customer message on ${j.ref}: ${oneLine(text)}. Open the Jobs Desk or reply: job ${short}`);
  await _say(from, `✅ Sent to ZimQuote about *${j.ref}*. We'll reply here.\n_Type *menu* for the main menu._`);
  return true;
}

/** ZimQuote → customer (WhatsApp "💬 Reply" or the web desk). Customer replies come back to the admins. */
export async function sendCustomerMessage(id, text, { by = "admin" } = {}) {
  const j = await _job(id);
  if (!j) throw new Error("Request not found");
  const txt = String(text || "").trim().slice(0, 1500);
  if (!txt) throw new Error("Type a message");
  await AssuredJob.updateOne({ _id: j._id }, {
    $push: { messages: { at: new Date(), from: "admin", by, text: txt },
             history: { $each: [{ at: new Date(), by, event: "message", note: cut(txt, 300) }], $slice: -80 } }
  });
  if (OPEN.includes(j.status)) await _set(j.customerPhone, "zqa", { s: "chat", id: String(j._id), ttl: 24 * 60 });
  return _notify(j.customerPhone, {
    text: `💬 *ZimQuote* · ${j.ref}\n\n${txt}\n\n_Just reply here - type your answer${MEDIA.enabled ? " or send photos / documents" : ""}._`,
    buttons: j.status === "priced" && j.payment?.status !== "paid" ? _payButtons(j) : null,
    ref: j.ref, line: `Message from ZimQuote: ${txt} - just reply here.`
  });
}

/** Is this customer's next photo / document for one of our jobs? Returns the job id or null. */
export async function assuredAwaitingMedia(from) {
  // Truck owner sign-up photos (services/truckOwners.js) come through this same hook
  try { if (await (await import("./truckOwners.js")).truckAwaitingMedia(from)) return "truck"; } catch (_) {}
  const st = (await _getTd(from)).zqa;
  if (st && st.id && ["chat", "problem"].includes(st.s) && _fresh(st, st.ttl || 60)) return st.id;
  return null;
}

const _bursts = new Map();
function _burst(from, job, { full = false } = {}) {
  const key = String(job._id);
  const b = _bursts.get(key) || { n: 0, full: false, timer: null };
  if (!full) b.n++;
  b.full = b.full || full;
  _bursts.set(key, b);
  if (b.timer) clearTimeout(b.timer);
  b.timer = setTimeout(async () => {
    _bursts.delete(key);
    try {
      const j = await AssuredJob.findById(job._id).lean();
      if (!j) return;
      const n = b.n;
      if (n) {
        await _say(from, `📷 Got ${n} ${n === 1 ? "file" : "files"} for *${j.ref}* - thank you!${j.status === "new" ? "\nWe'll use " + (n === 1 ? "it" : "them") + " to price your request - you'll get your price here shortly." : "\nOur team has " + (n === 1 ? "it" : "them") + "."}${b.full ? `\n\n⚠️ That's the most we can take (${MAX_FILES}).` : ""}`);
        const short = j.ref.replace(/^ZQA-/, "");
        await _toAdmins(`📎 *${j.ref}* · customer sent ${n} ${n === 1 ? "file" : "files"} (${(j.media || []).length} in total)\n${jobOneLine(j)}${SITE() ? `\n🌐 ${SITE()}/zq-admin/jobs/${j._id}` : ""}`,
          _adminChatButtons(j), j.ref, `Customer sent ${n} photo/document(s) for ${j.ref}. See the Jobs Desk, or reply: job ${short}`);
      } else if (b.full) {
        await _say(from, `⚠️ You've sent the most files we can take for *${j.ref}* (${MAX_FILES}). Type a message if there's anything else.`);
      }
    } catch (e) { console.warn("[ASSURED] burst:", e.message); }
  }, BURST_MS());
}

async function _forwardFile(job, entry, data) {
  let mid = null;
  for (const a of await adminPhones()) {
    if (!(await inWindow(a))) continue;               // outside 24h: the summary template covers it
    try {
      if (!mid) mid = await _metaUpload(data, entry.mime, entry.original || entry.name);
      if (!mid) return;
      await _sendMediaId(a, { image: entry.image, id: mid, filename: entry.original || entry.name,
        caption: `${entry.image ? "📷" : "📄"} ${job.ref} · ${local(job.customerPhone)}${entry.caption ? " · " + entry.caption : ""}` });
    } catch (e) { console.warn(`[ASSURED] forward file → ${a}: ${e?.response?.data?.error?.message || e.message}`); }
  }
}

/**
 * A photo / document arrived (called by routes/meta_webhook.js).
 * Returns true when it belonged to an open ZimQuote Assured job.
 */
export async function handleAssuredMedia({ from, data, mime = "", filename = "", caption = "" }) {
  try {
    const T = await import("./truckOwners.js");
    if (await T.truckAwaitingMedia(from)) return T.handleTruckMedia({ from, data, mime, filename, caption });
  } catch (e) { console.warn("[ASSURED] truck media:", e.message); }
  const id = await assuredAwaitingMedia(from);
  if (!id) return false;
  const job = await _job(id);
  if (!job || !OPEN.includes(job.status)) { await _set(from, "zqa", null); return false; }
  const m = String(mime || "").split(";")[0].trim().toLowerCase();
  const ext = MIME_EXT[m];
  if (!ext) { await _say(from, "⚠️ Please send a photo (JPG / PNG) or a PDF, Word or Excel document."); return true; }
  if (!data || !data.length) { await _say(from, "❌ We couldn't read that file - please send it again."); return true; }
  if (data.length > MAX_BYTES) { await _say(from, "⚠️ That file is too big (16 MB max). Please send a smaller photo or document."); return true; }
  if ((job.media || []).length >= MAX_FILES) { _burst(from, job, { full: true }); return true; }
  const name = `${job.ref.toLowerCase()}-${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}.${ext}`;
  try {
    await fs.promises.mkdir(FILES_DIR, { recursive: true });
    await fs.promises.writeFile(path.join(FILES_DIR, name), data);
  } catch (e) {
    console.error("[ASSURED] save file:", e.message);
    await _say(from, "❌ We couldn't save that file - please send it again.");
    return true;
  }
  const image = m.startsWith("image/");
  const entry = { name, mime: m, size: data.length, image, original: cut(String(filename || "").replace(/[\r\n]/g, " "), 100),
                  caption: cut(oneLine(caption), 300), from: "customer", at: new Date() };
  const r = await AssuredJob.updateOne({ _id: job._id, [`media.${MAX_FILES - 1}`]: { $exists: false } },
    { $push: { media: entry, messages: { at: new Date(), from: "customer", text: entry.caption, file: name, image } } });
  if (!r?.matchedCount) {                      // several arrived at once and the job is full
    fs.promises.unlink(path.join(FILES_DIR, name)).catch(() => {});
    _burst(from, job, { full: true });
    return true;
  }
  await _set(from, "zqa", { s: "chat", id: String(job._id), ttl: 60 });
  _forwardFile(job, entry, data).catch(e => console.warn("[ASSURED] forward:", e.message));
  _burst(from, job);
  return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// ADMIN SCREENS (WhatsApp)
// ═════════════════════════════════════════════════════════════════════════════
export async function adminJobs(from) {
  const [newC, pricedC, paidC, refundC, list] = await Promise.all([
    AssuredJob.countDocuments({ status: "new" }),
    AssuredJob.countDocuments({ status: "priced" }),
    AssuredJob.countDocuments({ status: "paid" }),
    AssuredJob.countDocuments({ refundRequested: true, status: { $ne: "refunded" } }),
    AssuredJob.find({ $or: [{ status: { $in: ["new", "paid"] } }, { refundRequested: true, status: { $ne: "refunded" } }, { status: "assigned" }] })
      .sort({ createdAt: 1 }).limit(9).lean()
  ]);
  const head = `📋 *Jobs Desk*\n🆕 ${newC} need a price · 💰 ${pricedC} awaiting payment · ✅ ${paidC} paid, to assign${refundC ? ` · 💸 ${refundC} refund` : ""}${SITE() ? `\n🌐 ${SITE()}/zq-admin/jobs` : ""}`;
  if (!list.length) return _say(from, `${head}\n\nNothing needs you right now. 👍`);
  const rows = list.map(j => R(`zqa_av_${j._id}`, `${KINDS[j.kind]?.icon || ""} ${j.ref} ${j.refundRequested && j.status !== "refunded" ? "💸" : (STATUS[j.status]?.admin || "").split(" ")[0]}`,
    `${STATUS[j.status]?.admin || j.status}${j.price ? " " + money(j.price) : ""} · ${jobOneLine(j)}`));
  return _pick(from, head + "\n\nTap a job:", rows);
}

async function _adminView(from, id) {
  const j = await _job(id);
  if (!j) return _say(from, "❌ Job not found.");
  const files = (j.media || []).length;
  const lastMsg = (j.messages || []).filter(x => x.text).slice(-1)[0];
  const text =
`${KINDS[j.kind].icon} *${j.ref}* · ${STATUS[j.status]?.admin || j.status}${j.refundRequested && j.status !== "refunded" ? " · 💸 refund requested" : ""}

${cut(jobLines(j), 500)}

👤 ${local(j.customerPhone)}${j.price ? `\n💰 ${money(j.price)}${j.payment?.status === "paid" ? " · paid (" + (j.payment.method || "") + ")" : j.payment?.status === "pending" ? " · payment in progress" : ""}` : ""}${j.partner?.name ? `\n👷 ${j.partner.name} ${local(j.partner.phone)}${j.payout != null ? " · pay " + money(j.payout) : ""}` : ""}${files ? `\n📎 ${files} photo/document${files === 1 ? "" : "s"}${SITE() ? " - " + SITE() + "/zq-admin/jobs/" + j._id : ""}` : ""}${lastMsg ? `\n💬 Last (${lastMsg.from}): "${cut(oneLine(lastMsg.text), 120)}"` : ""}${j.problem ? `\n⚠️ ${cut(j.problem, 160)}` : ""}`;
  const rows = [];
  const refund = j.refundRequested && j.status !== "refunded" && j.payment?.status === "paid";
  if (refund) rows.push(R(`zqa_ar_${j._id}`, "💸 Mark Refunded", `Confirm ${money(j.price)} was sent back`));
  if (j.status === "new" || j.status === "priced") {
    rows.push(R(`zqa_ap_${j._id}`, j.status === "new" ? "💲 Set Price" : "💲 Change Price", "Customer gets the price + Pay button"));
    rows.push(R(`zqa_am_${j._id}`, "💬 Message Customer", "Ask for details or photos"));
    if (j.status === "priced") rows.push(R(`zqa_aq_${j._id}`, "📨 Resend Price", `Send the ${money(j.price)} Pay card again`));
    rows.push(R(`zqa_amp_${j._id}`, "💵 Paid Cash / Bank", "Mark paid without EcoCash"));
    rows.push(R(`zqa_ax_${j._id}`, "❌ Can't Do It", "Tell the customer we can't take it"));
  } else if (j.status === "paid") {
    rows.push(R(`zqa_aa_${j._id}`, "👷 Assign Partner", "Pick or type who does the job"));
    rows.push(R(`zqa_am_${j._id}`, "💬 Message Customer"));
    rows.push(R(`zqa_af_${j._id}`, "✅ Mark Done", "Finished without assigning"));
    if (!refund) rows.push(R(`zqa_ax_${j._id}`, "❌ Can't Do It", "Customer told, refund flagged"));
  } else if (j.status === "assigned") {
    rows.push(R(`zqa_af_${j._id}`, "✅ Mark Done"));
    rows.push(R(`zqa_aa_${j._id}`, "👷 Reassign"));
    rows.push(R(`zqa_am_${j._id}`, "💬 Message Customer"));
  } else {
    rows.push(R(`zqa_am_${j._id}`, "💬 Message Customer"));
  }
  rows.push(R("zqa_jobs", "📋 All Jobs"));
  return _pick(from, text, rows);
}

async function _adminPricePicker(from, id) {
  const j = await _job(id);
  if (!j) return _say(from, "❌ Job not found.");
  if (!["new", "priced"].includes(j.status)) return _adminView(from, j._id);
  await _set(from, "zqaAdm", { s: "price", id: String(j._id) });
  const last = await _lastPrice(j);
  const hints = [...new Set([last, ...(PRICE_HINTS[j.kind] || [])].filter(v => v > 0))].slice(0, 8);
  const rows = hints.map(v => R(`zqa_apv_${j._id}_${v}`, `${money(v)}${v === last ? " (last time)" : ""}`));
  rows.push(R(`zqa_ax_${j._id}`, "❌ Can't do it"));
  return _pick(from,
`💲 *Price for ${j.ref}*

${jobLines(j)}

Tap a price, or *type one* - e.g. *6* or *45 includes parts*.`, rows);
}

async function _adminSetPrice(from, id, amount, note = "") {
  try {
    const { job, via } = await applyPrice(id, amount, { note, by: `admin ${local(from)}` });
    await _set(from, "zqaAdm", null);
    return _ask(from, `✅ *${money(job.price)}* sent to ${local(job.customerPhone)} for ${job.ref}${via === "template" ? " (template - they reply PAY)" : via === "failed" ? " ⚠️ not delivered - call them" : ""}.\nI'll tell you when it's paid.`,
      [B("zqa_jobs", "📋 All Jobs")]);
  } catch (e) {
    return _ask(from, `❌ ${e.message}`, [isId(id) ? B(`zqa_av_${id}`, "📄 Open Job") : null, B("zqa_jobs", "📋 All Jobs")]);
  }
}

async function _adminAssignPicker(from, id) {
  const j = await _job(id);
  if (!j) return _say(from, "❌ Job not found.");
  if (!["paid", "assigned"].includes(j.status)) return _adminView(from, j._id);
  await _set(from, "zqaAdm", { s: "assign", id: String(j._id) });
  const opts = await partnerOptions(j.kind, { limit: 8, vehicle: j.vehicle || "" });
  const rows = opts.map(o => o.supplierId
    ? R(`zqa_aap_${j._id}_${o.supplierId}`, o.name, `ZimQuote ${KINDS[j.kind].who} · ${local(o.phone)}${o.jobs ? ` · ${o.jobs} jobs` : o.area ? " · " + o.area : ""}`)
    : R(`zqa_aao_${j._id}_${o.phone}`, o.name, `${local(o.phone)} · ${o.jobs || 0} job${o.jobs === 1 ? "" : "s"} done for us`));
  rows.push(R(`zqa_aat_${j._id}`, "✍️ Type name & number", "e.g. Tafara 0772123456 4.5"));
  return _pick(from,
`👷 *Assign ${j.ref}* · paid ${money(j.price)}

${jobLines(j)}

Pick a partner, or *type* name, number and their pay - e.g. *Tafara 0772123456 4.5*`, rows);
}

async function _adminAskPayout(from, id, partner) {
  const j = await _job(id);
  if (!j) return _say(from, "❌ Job not found.");
  await _set(from, "zqaAdm", { s: "payout", id: String(j._id), p: partner });
  const a = roundHalf(j.price * 0.7), b = roundHalf(j.price * 0.8);
  const btns = [B(`zqa_apo_${j._id}_${a}`, `${money(a)} (70%)`)];
  if (b !== a) btns.push(B(`zqa_apo_${j._id}_${b}`, `${money(b)} (80%)`));
  btns.push(B(`zqa_apo_${j._id}_skip`, "Skip"));
  return _ask(from, `💵 *What do we pay ${partner.name}* for ${j.ref}? (customer paid ${money(j.price)})\n\nTap one or type an amount.`, btns);
}

async function _adminCommitAssign(from, id, partner, payout) {
  try {
    const { job, partnerVia } = await assignPartner(id, { ...partner, payout, by: `admin ${local(from)}` });
    await _set(from, "zqaAdm", null);
    const margin = payout !== null && payout !== undefined ? ` · margin ${money(job.price - payout)}` : "";
    return _ask(from,
`✅ *${job.ref}* assigned to ${job.partner.name} (${local(job.partner.phone)})${payout != null ? ` · pay ${money(payout)}` : ""}${margin}
Customer told.${partnerVia === "template" ? "\n📨 Partner got a template (outside 24h) - a quick call helps." : partnerVia === "failed" ? "\n⚠️ Partner message failed - call them." : ""}`,
      [B(`zqa_af_${job._id}`, "✅ Mark Done"), B("zqa_jobs", "📋 All Jobs")]);
  } catch (e) {
    await _set(from, "zqaAdm", null);
    return _ask(from, `❌ ${e.message}`, [B("zqa_jobs", "📋 All Jobs")]);
  }
}

async function _adminAction(from, act, id, extra) {
  switch (act) {
    case "av": return _adminView(from, id);
    case "am": {
      const j = await _job(id);
      if (!j) return _say(from, "❌ Job not found.");
      await _set(from, "zqaAdm", { s: "msg", id: String(j._id) });
      return _say(from, `💬 *Message ${local(j.customerPhone)}* about ${j.ref}\nType it below - e.g. _Please send a photo of the leak_.\n\nTheir reply comes back to you here. _Type *cancel* to stop._`);
    }
    case "aq": {
      const j = await _job(id);
      if (!j || j.status !== "priced") return _adminView(from, id);
      const via = await sendQuote(j);
      await _set(j.customerPhone, "zqa", { s: "chat", id: String(j._id), ttl: 6 * 60 });
      return _ask(from, `📨 ${money(j.price)} Pay card sent again to ${local(j.customerPhone)} (${via}).`, [B("zqa_jobs", "📋 All Jobs")]);
    }
    case "ap": return _adminPricePicker(from, id);
    case "apv": return _adminSetPrice(from, id, extra);
    case "ax": {
      const j = await _job(id);
      if (!j) return _say(from, "❌ Job not found.");
      return _ask(from, `Decline *${j.ref}*? The customer is told we can't take it${j.payment?.status === "paid" ? " and a refund is flagged" : ""}.`,
        [B(`zqa_axy_${j._id}`, "✅ Yes, Decline"), B(`zqa_av_${j._id}`, "⬅ Back")]);
    }
    case "axy":
      try { const j = await declineJob(id, { by: `admin ${local(from)}` }); await _set(from, "zqaAdm", null);
        return _ask(from, `✅ ${j.ref} declined - customer told.${j.refundRequested ? "\n💸 Refund them, then tap Mark Refunded." : ""}`, [j.refundRequested ? B(`zqa_ar_${j._id}`, "💸 Mark Refunded") : null, B("zqa_jobs", "📋 All Jobs")].filter(Boolean)); }
      catch (e) { return _say(from, `❌ ${e.message}`); }
    case "amp": {
      const j = await _job(id);
      if (!j) return _say(from, "❌ Job not found.");
      if (!j.price) return _say(from, `❌ Set a price for ${j.ref} first.`);
      return _ask(from, `Mark *${j.ref}* as paid ${money(j.price)} in cash / bank?`, [B(`zqa_ampy_${j._id}`, "✅ Yes, Paid"), B(`zqa_av_${j._id}`, "⬅ Back")]);
    }
    case "ampy": {
      const j = await _job(id);
      if (!j || !j.price) return _say(from, "❌ Job not found or not priced.");
      const ok = await markPaid(j._id, { method: "cash", by: `admin ${local(from)}` });
      if (!ok) return _say(from, `${j.ref} is already paid.`);
      return true;   // the PAID alert with [Assign] was sent to admins
    }
    case "aa": return _adminAssignPicker(from, id);
    case "aat": {
      const j = await _job(id);
      if (!j) return _say(from, "❌ Job not found.");
      await _set(from, "zqaAdm", { s: "assign", id: String(j._id) });
      return _say(from, `✍️ Type the partner's *name, number and pay* for ${j.ref}, e.g. *Tafara 0772123456 4.5*\n_(pay is optional)_`);
    }
    case "aap": {
      const j = await _job(id);
      if (!j || !isId(extra)) return _say(from, "❌ Not found.");
      const p = await partnerById(extra);
      if (!p) return _say(from, "❌ Partner not found.");
      return _adminAskPayout(from, j._id, p);
    }
    case "aao": {
      const j = await _job(id);
      if (!j) return _say(from, "❌ Job not found.");
      const ph = intl(extra);
      const prev = await AssuredJob.findOne({ "partner.phone": ph }).sort({ assignedAt: -1 }).lean();
      return _adminAskPayout(from, j._id, { name: prev?.partner?.name || local(ph), phone: ph, supplierId: prev?.partner?.supplierId ? String(prev.partner.supplierId) : null, source: prev?.partner?.source || "outside" });
    }
    case "apo": {
      const td = await _getTd(from);
      const st = td.zqaAdm;
      if (!st || st.s !== "payout" || st.id !== String(id) || !st.p) return _adminAssignPicker(from, id);
      return _adminCommitAssign(from, id, st.p, extra === "skip" ? null : Number(extra));
    }
    case "af":
      try { const j = await markDone(id, { by: "admin" }); await _set(from, "zqaAdm", null);
        return _ask(from, `🎉 ${j.ref} marked done - customer asked to rate.${j.payout != null && j.payoutStatus !== "paid" ? `\n💵 Remember to pay ${j.partner?.name || "the partner"} ${money(j.payout)}.` : ""}`, [B("zqa_jobs", "📋 All Jobs")]); }
      catch (e) { return _say(from, `❌ ${e.message}`); }
    case "ar": {
      const j = await _job(id);
      if (!j) return _say(from, "❌ Job not found.");
      return _ask(from, `Confirm you've sent *${money(j.price)}* back to ${j.payment?.payNumber || local(j.customerPhone)} for ${j.ref}?`, [B(`zqa_ary_${j._id}`, "✅ Yes, Refunded"), B(`zqa_av_${j._id}`, "⬅ Back")]);
    }
    case "ary":
      try { const j = await markRefunded(id, { by: `admin ${local(from)}` }); return _ask(from, `✅ ${j.ref} refunded - customer told.`, [B("zqa_jobs", "📋 All Jobs")]); }
      catch (e) { return _say(from, `❌ ${e.message}`); }
  }
  return false;
}

async function _adminTyped(from, raw) {
  const t = String(raw || "").trim();
  if (/^(jobs desk|desk|assured|bookings desk)$/i.test(t) || (/^jobs$/i.test(t) && !(await _isBiker(from)))) { await adminJobs(from); return true; }
  let m = t.match(/^(?:price|p)\s+(?:zqa[-\s]?)?([a-z0-9]{3,8})\s+\$?\s*(\d+(?:\.\d{1,2})?)\s*(.*)$/i);
  if (m) { await _adminSetPrice(from, normRef(m[1]), m[2], m[3]); return true; }
  m = t.match(/^assign\s+(?:zqa[-\s]?)?([a-z0-9]{3,8})\s+(.+)$/i);
  if (m) {
    const p = parsePartner(m[2]);
    if (!p) { await _say(from, "Format: *assign 7K3F Tafara 0772123456 4.5* (name, number, pay)"); return true; }
    await _adminCommitAssign(from, normRef(m[1]), { name: p.name, phone: p.phone, source: "outside" }, p.payout);
    return true;
  }
  m = t.match(/^(?:done|finished|complete)\s+(?:zqa[-\s]?)?([a-z0-9]{3,8})$/i);
  if (m) {
    const j = await _job(normRef(m[1]));
    if (j && intl(j.partner?.phone) === intl(from)) return false;    // let the partner path handle it
    if (j) { await _adminAction(from, "af", j._id); return true; }
  }
  m = t.match(/^(?:job|zqa)\s*[-\s]?([a-z0-9]{3,8})$/i);
  if (m && /^job\s|^zqa/i.test(t)) {
    const j = await _job(normRef(m[1]));
    if (j) { await _adminView(from, j._id); return true; }
  }
  // Open admin steps
  const td = await _getTd(from);
  const st = td.zqaAdm;
  if (!_fresh(st, 30)) { if (st) await _set(from, "zqaAdm", null); return false; }
  if (_menuWord.test(t) || /^cancel$/i.test(t)) { await _set(from, "zqaAdm", null); if (/^cancel$/i.test(t)) { await _say(from, "👍 Stopped."); return true; } return false; }
  if (st.s === "msg") {
    try {
      const via = await sendCustomerMessage(st.id, t, { by: `admin ${local(from)}` });
      await _set(from, "zqaAdm", null);
      const j = await _job(st.id);
      await _ask(from, `✅ Sent to ${local(j.customerPhone)}${via === "template" ? " (template - they haven't chatted in 24h)" : via === "failed" ? " ⚠️ not delivered - call them" : ""}. Their reply will come here.`,
        ["new", "priced"].includes(j.status) ? [B(`zqa_ap_${j._id}`, j.status === "new" ? "💲 Set Price" : "💲 Change Price"), B(`zqa_av_${j._id}`, "📄 Open Job")] : [B(`zqa_av_${j._id}`, "📄 Open Job")]);
    } catch (e) { await _say(from, `❌ ${e.message}`); }
    return true;
  }
  if (st.s === "price") {
    const pm = t.match(/^\$?\s*(\d+(?:\.\d{1,2})?)\s*(.*)$/);
    if (!pm) { await _say(from, "Type the price as a number, e.g. *6* or *45 includes parts* - or *cancel*."); return true; }
    await _adminSetPrice(from, st.id, pm[1], pm[2]);
    return true;
  }
  if (st.s === "assign") {
    const p = parsePartner(t);
    if (!p) { await _say(from, "Type *name, number and pay*, e.g. *Tafara 0772123456 4.5* - or *cancel*."); return true; }
    if (p.payout === null) { await _adminAskPayout(from, st.id, { name: p.name, phone: p.phone, source: "outside" }); return true; }
    await _adminCommitAssign(from, st.id, { name: p.name, phone: p.phone, source: "outside" }, p.payout);
    return true;
  }
  if (st.s === "payout") {
    const pm = t.match(/^\$?\s*(\d+(?:\.\d{1,2})?)$/);
    if (/^skip$/i.test(t)) { await _adminCommitAssign(from, st.id, st.p, null); return true; }
    if (!pm) { await _say(from, "Type the partner's pay as a number, e.g. *4.5* - or *skip*."); return true; }
    await _adminCommitAssign(from, st.id, st.p, Number(pm[1]));
    return true;
  }
  return false;
}

// ═════════════════════════════════════════════════════════════════════════════
// ENGINE HOOK - runs early in chatbotEngine (next to the school-applications hook)
// ═════════════════════════════════════════════════════════════════════════════
const TRUCK_RE = /^(?:zq:trucks?|(?:hi\s+|hello\s+)?(?:zimquote\s+)?trucks?|truck hire|hire\s+a\s+(?:truck|van|lorry|tipper)|(?:i\s+)?need\s+a\s+(?:truck|van|lorry|tipper)|book\s+a\s+(?:truck|van|lorry|tipper)|request\s+a\s+(?:truck|van|lorry)|lorry|tipper|van hire|move house|moving house|removals?|furniture removal)[\s!.]*$/i;
const REQUEST_RE = /^(request\s+(a\s+)?(rider|biker)|need\s+(a\s+)?(rider|biker)|book\s+(a\s+)?(rider|biker)|get\s+(a\s+)?(rider|biker)|find\s+(a\s+)?(rider|biker)|i\s+want\s+(a\s+)?(rider|biker)|send\s+a\s+parcel|delivery|courier|courier\s+rider|boda|rider|biker)$/i;
const REPAIR_RE  = /^(?:book|need|get|find|i\s+need|i\s+want)\s+an?\s+(plumber|electrician)$/i;

async function _isBiker(phone) {
  try {
    const SP = (await import("../models/supplierProfile.js")).default;
    return !!(await SP.exists({ phone: digits(phone), profileType: "biker" }));
  } catch (_) { return false; }
}

// ── Website bookings ─────────────────────────────────────────────────────────
// The tools on zimqoute.co.zw open WhatsApp with one ready message, e.g.
//   Hire a truck: 3-bedroom house furniture     Book a plumber: geyser leaking
//   Size: 4 - 8 ton truck                       Where: Mabelreign, Harare
//   Pickup: Avondale, Harare                    When: Today
//   Drop-off: Ruwa                              Page: Plumbing cost calculator
//   When: Saturday morning
//   Page: Truck hire cost calculator
// "Request a biker: Parcel, CBD to Avondale" (the older delivery widget) too.
// The booking is created straight away (same as typing the steps) and the
// admins are alerted as usual. Anything missing → the normal steps ask for it.
const WEB_BOOK_RE = /^\s*(?:\p{Extended_Pictographic}\uFE0F?\s*)?(hire\s+a\s+(?:truck|van|lorry|tipper)|book\s+a\s+(?:truck|van|lorry|tipper)|book\s+an?\s+(?:plumber|electrician)|(?:request|book|need)\s+a\s+(?:biker|rider|delivery))\s*[:\-–]\s*([\s\S]{3,})$/iu;

function _webLines(body) {
  const kv = {}, text = [];
  for (const l of String(body || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean).slice(0, 30)) {
    const m = l.match(/^([A-Za-z][A-Za-z \-]{1,16})\s*:\s*(.*)$/);
    if (m && m[2].trim()) { kv[m[1].trim().toLowerCase().replace(/[\s-]+/g, " ")] = oneLine(m[2]).slice(0, 200); continue; }
    if (!m) text.push(oneLine(l));
  }
  return { kv, text };
}
const _pick1 = (kv, ...keys) => { for (const k of keys) if (kv[k]) return kv[k]; return ""; };

async function _webBooking(from, raw) {
  const m = raw.match(WEB_BOOK_RE);
  if (!m) return false;
  const what = m[1].toLowerCase();
  const kind = /truck|van|lorry|tipper/.test(what) ? "truck"
    : /plumber/.test(what) ? "plumbing"
    : /electrician/.test(what) ? "electrical" : "delivery";
  if (kind === "delivery" && (!deliveryEnabled() || String(process.env.ZQ_BIKER_MODE || "desk").toLowerCase() === "riders")) return false; // riders marketplace takes it
  const { kv, text } = _webLines(m[2]);
  const when = _pick1(kv, "when", "date", "time");
  const page = _pick1(kv, "page", "website", "source") || (kind === "delivery" ? kv.from || "" : "");
  const tail = [when && `When: ${when}`, page && `🌐 Website: ${page}`].filter(Boolean);
  await _set(from, "zqa", null);
  await _set(from, "zqaAdm", null);

  if (kind === "truck") {
    let pickup = _pick1(kv, "pickup", "pick up", "collect from", "load at");
    let dropoff = _pick1(kv, "drop off", "dropoff", "deliver to", "to");
    const first = text[0] || "";
    if (!pickup) {
      const r = first.match(/^(?:.*?,\s*)?(?:from\s+)?(.{2,80}?)\s+(?:to|→|->)\s+(.{2,80})$/i);
      if (r) { pickup = r[1].trim(); dropoff = dropoff || r[2].trim(); }
    }
    const sizeTxt = _pick1(kv, "size", "truck", "vehicle");
    const vehicle = vehicleFromText(sizeTxt) || (sizeTxt && !/not sure|any/i.test(sizeTxt) ? cut(sizeTxt, 40) : "") || vehicleFromText(text.join(" ")) || "";
    const load = [_pick1(kv, "load", "goods", "what"), ...text].filter(Boolean).join(" · ");
    if (!pickup) {
      // Ask the route, keep what we know
      await _set(from, "zqa", { k: "truck", s: "from", d: { vehicle } });
      return _say(from, `🚚 *Truck / Van Hire*${vehicle ? `\n${vehicleLabel(vehicle)}` : ""}${load ? `\n📦 ${cut(load, 200)}` : ""}

📍 *From where to where?*
e.g. _Avondale to Ruwa_${_cancelHint}`);
    }
    return _submit(from, { k: "truck" }, { pickup: cut(pickup, 160), dropoff: cut(dropoff, 160), vehicle, source: "website",
      details: cut([load || "Truck hire", ...tail].join("\n"), 1200) });
  }

  if (kind === "plumbing" || kind === "electrical") {
    const job = [_pick1(kv, "problem", "job", "what", "need"), ...text].filter(Boolean).join(" · ");
    const area = _pick1(kv, "where", "area", "location", "suburb", "address");
    if (!job) return _startFlow(from, kind);
    if (!area) {
      await _set(from, "zqa", { k: kind, s: "where", d: { what: cut([job, ...tail].join("\n"), 1200) } });
      return _say(from, `${KINDS[kind].icon} *${cut(job, 160)}*

📍 *Where is the job, and when?*
e.g. _Mabelreign, today afternoon_${_cancelHint}`);
    }
    return _submit(from, { k: kind }, { details: cut([job, ...tail].join("\n"), 1200), area: cut([area, when].filter(Boolean).join(", "), 160), source: "website" });
  }

  // delivery
  let pickup = _pick1(kv, "pickup", "pick up", "collect from");
  let dropoff = _pick1(kv, "drop off", "dropoff", "deliver to", "to");
  let task = _pick1(kv, "what", "item", "parcel");
  if (!pickup || !dropoff) {
    try {
      const { parseWhatWhere } = await import("./bikerPlaces.js");
      const r = parseWhatWhere(text.join(", "));
      if (r.pickup && r.dropoff) { pickup = pickup || r.pickup; dropoff = dropoff || r.dropoff; task = task || r.task; }
    } catch (_) {}
  }
  if (!pickup || !dropoff) return _startFlow(from, "delivery");
  const city = _pick1(kv, "city", "town");
  const est = _pick1(kv, "estimate");
  return _submit(from, { k: "delivery" }, { pickup: cut(pickup, 160), dropoff: cut(dropoff, 160), source: "website",
    details: cut([task && !/^delivery$/i.test(task) ? task : "Delivery", city && `Town: ${city}`, est && `Website estimate: ${est}`, ...tail].filter(Boolean).join("\n"), 1200) });
}

export async function handleAssuredMessage({ from, action }) {
  const raw = typeof action === "string" ? action.trim() : "";
  if (!raw || raw === "__document_uploaded__" || raw.startsWith("__")) return false;
  const lower = raw.toLowerCase();
  const btn = _isButton(raw);

  // "🏍️ Request a Biker" (old menu rows, rider-group links, any old button) → pay-first flow
  if (lower === "biker_request_rider" && deliveryEnabled()) { await _set(from, "zqaAdm", null); await _startFlow(from, "delivery"); return true; }

  if (lower.startsWith("zqa_")) {
    try { return (await _route(from, lower)) !== false; }
    catch (e) { console.error("[ASSURED] route", lower, e.message); await _say(from, "⚠️ Something went wrong - please try again."); return true; }
  }

  // Ready-made booking from a zimqoute.co.zw page ("Hire a truck: …", "Book a plumber: …",
  // "Request a biker: …"). Always starts fresh, even in the middle of another step.
  if (!btn && WEB_BOOK_RE.test(raw)) {
    try { if (await _webBooking(from, raw)) return true; }
    catch (e) { console.error("[ASSURED] web booking", e.message); }
  }

  // Any other button / link: leave our flows, let the engine handle it
  if (btn) {
    const td = await _getTd(from);
    if (td.zqa) await _set(from, "zqa", null);
    if (td.zqaAdm) await _set(from, "zqaAdm", null);
    return false;
  }

  // Admin typed commands + open admin steps
  if (await isAdmin(from)) {
    try { if (await _adminTyped(from, raw)) return true; }
    catch (e) { console.error("[ASSURED] admin", e.message); }
  }

  // Customer steps
  const td = await _getTd(from);
  const st = td.zqa;
  if (st) {
    if (!_fresh(st, st.ttl || 120)) { await _set(from, "zqa", null); }
    else {
      if (_menuWord.test(raw)) { await _set(from, "zqa", null); return false; }
      if (st.s === "chat" && /^(cancel|stop|exit|quit)$/i.test(raw)) {
        await _set(from, "zqa", null);
        await showJob(from, st.id, { noChat: true });
        return true;
      }
      if (/^(cancel|stop|exit|quit)$/i.test(raw)) {
        await _set(from, "zqa", null);
        await _ask(from, "👍 Stopped. Nothing was booked.", [B("zqa_home", "⚡ Book a Service"), B("main_menu_back", "🏠 Main Menu")]);
        return true;
      }
      if (st.s === "paynum") {
        const num = ecoNumber(raw);
        if (!num) { await _say(from, "Please type a valid *EcoCash* (077 / 078) or *OneMoney* (071) number, e.g. *0772123456* - or *cancel*."); return true; }
        await _startEco(from, st.id, num);
        return true;
      }
      if (st.s === "paywait") {
        if (/^(paid|done|i paid|check|status|ok|okay)$/i.test(raw)) { await _route(from, `zqa_chk_${st.id}`); return true; }
        await _set(from, "zqa", null);      // anything else: payment keeps polling in the background
      } else if (st.s === "problem") {
        await _problem(from, st.id, raw);
        return true;
      } else if (st.s === "chat") {
        if (await _chatText(from, st, raw)) return true;
      } else if (st.k) {
        await _flowText(from, st, raw);
        return true;
      }
    }
  }

  // Partner: "done ZQA-7K3F"
  const dm = raw.match(/^(?:done|finished|complete|delivered)\s+(?:zqa[-\s]?)?([a-z0-9]{3,8})$/i);
  if (dm) {
    const j = await _job(normRef(dm[1]));
    if (j && intl(j.partner?.phone) === intl(from)) { await _route(from, `zqa_pd_${j._id}`); return true; }
    if (j && intl(j.customerPhone) === intl(from)) { await _route(from, `zqa_ok_${j._id}`); return true; }
  }

  // PAY / pay ZQA-7K3F → their latest priced booking
  const pm = raw.match(/^pay(?:\s+now)?(?:\s+(?:zqa[-\s]?)([a-z0-9]{3,8}))?[.!]?$/i);
  if (pm) {
    const q = pm[1] ? { ref: normRef(pm[1]), customerPhone: intl(from) }
      : { customerPhone: intl(from), status: "priced", pricedAt: { $gte: new Date(Date.now() - 7 * 86400000) } };
    const j = await AssuredJob.findOne(q).sort({ pricedAt: -1 }).lean();
    if (j) { await showJob(from, j._id); return true; }
    return false;     // nothing of ours → zqPayments "PAY" etc.
  }
  if (/^(my bookings|bookings|my booking|track booking)$/i.test(raw)) { await showMine(from); return true; }
  if (/^(book a service|book service|services|get it done)$/i.test(raw)) { await showHome(from); return true; }
  if (TRUCK_RE.test(raw)) { await _startFlow(from, "truck"); return true; }
  const rm = raw.match(REPAIR_RE);
  if (rm) { await _startFlow(from, rm[1].toLowerCase() === "plumber" ? "plumbing" : "electrical"); return true; }
  if (deliveryEnabled() && REQUEST_RE.test(raw)) {
    if (/^(rider|biker)$/i.test(raw) && await _isBiker(from)) return false;   // riders: their own menu
    await _startFlow(from, "delivery");
    return true;
  }
  return false;
}

async function _route(from, a) {
  if (a === "zqa_home")   return showHome(from);
  if (a === "zqa_family") return _familyIntro(from);
  if (a === "zqa_mine")   return showMine(from);
  if (a === "zqa_jobs")   return (await isAdmin(from)) ? adminJobs(from) : showMine(from);
  let m = a.match(/^zqa_new_(delivery|truck|plumbing|electrical|family)$/);
  if (m) { await _set(from, "zqaAdm", null); return _startFlow(from, m[1]); }
  m = a.match(/^zqa_tsz_([a-z0-9]+)$/);
  if (m) {
    const st = (await _getTd(from)).zqa;
    if (!st || st.k !== "truck" || st.s !== "size") return _startFlow(from, "truck");
    return _truckSize(from, st, m[1]);
  }

  // Admin actions
  m = a.match(/^zqa_(av|am|aq|ap|apv|ax|axy|amp|ampy|aa|aat|aap|aao|apo|af|ar|ary)_([a-f0-9]{24})(?:_(.+))?$/);
  if (m) {
    if (!(await isAdmin(from))) return _say(from, "This option is for the ZimQuote team.");
    return _adminAction(from, m[1], m[2], m[3]);
  }

  // Customer / partner actions
  m = a.match(/^zqa_(v|msg|eco|ecox|pay|card|chk|no|cx|cxy|ok|prob|pd|rt)_([a-f0-9]{24})(?:_(\d))?$/);
  if (!m) return _say(from, "That option has expired. Type *menu* to continue.");
  const [, act, id, extra] = m;
  const j = await _job(id);
  if (!j) return _say(from, "❌ We couldn't find that booking. Type *menu* to continue.");
  const mine = intl(j.customerPhone) === intl(from);
  const admin = await isAdmin(from);

  if (act === "pd") {
    if (intl(j.partner?.phone) !== intl(from) && !admin) return _say(from, "This job isn't assigned to you.");
    if (j.status === "done") return _say(from, `✅ ${j.ref} is already closed. Thank you!`);
    try { await markDone(j._id, { by: "partner" }); }
    catch (e) { return _say(from, `❌ ${e.message}`); }
    return _say(from, `✅ Thanks! *${j.ref}* is marked done.${j.payout != null ? ` Your pay: ${money(j.payout)}.` : ""}`);
  }
  if (!mine && !admin) return _say(from, "❌ That booking isn't on this number. Type *menu* to continue.");

  switch (act) {
    case "v":    return showJob(from, j._id);
    case "msg":
      if (!OPEN.includes(j.status)) return showJob(from, j._id);
      await _set(from, "zqa", { s: "chat", id: String(j._id), ttl: 60 });
      return _say(from, `💬 Type your message for *${j.ref}*${MEDIA.enabled ? ` or send photos / documents (up to ${ASK_FILES})` : ""}. We'll reply here.\n_Type *menu* for the main menu._`);
    case "eco": {
      if (j.status !== "priced") return showJob(from, j._id);
      const own = ecoNumber(from);
      if (!own) return _askNumber(from, j._id);
      return _startEco(from, j._id, own);
    }
    case "ecox": return _askNumber(from, j._id);
    case "pay":
      if (j.status !== "priced") return showJob(from, j._id);
      return _ask(from, `💳 *Other ways to pay ${money(j.price)}* · ${j.ref}`,
        [B(`zqa_ecox_${j._id}`, "✏️ Other EcoCash No."), cardEnabled() && B(`zqa_card_${j._id}`, "💳 Pay by Card"), B(`zqa_v_${j._id}`, "⬅ Back")]);
    case "card": return _payCard(from, j._id);
    case "chk": {
      const r = await checkPayment(j._id);
      if (r === "paid") return true;                     // receipt already sent
      if (r === "failed") return _ask(from, `❌ The payment for *${j.ref}* didn't go through. No money was taken.`,
        [B(`zqa_v_${j._id}`, "🔁 Try Again"), cardEnabled() && B(`zqa_card_${j._id}`, "💳 Pay by Card")]);
      if (r === "none") return showJob(from, j._id);
      return _ask(from, `⏳ *${j.ref}* isn't showing as paid yet. If you entered your PIN, give it a minute and check again.`,
        [B(`zqa_chk_${j._id}`, "🔄 Check Again"), B(`zqa_ecox_${j._id}`, "🔁 Pay Again")]);
    }
    case "no":
    case "cx":   return _customerCancel(from, j._id, false);
    case "cxy":  return _customerCancel(from, j._id, true);
    case "ok":
      if (j.status === "done") return showJob(from, j._id);
      if (!["paid", "assigned"].includes(j.status)) return showJob(from, j._id);
      try { await markDone(j._id, { by: "customer" }); } catch (e) { return _say(from, `❌ ${e.message}`); }
      return true;
    case "prob":
      await _set(from, "zqa", { s: "problem", id: String(j._id) });
      return _say(from, `⚠️ *What's wrong with ${j.ref}?*\nType it below and our team will call you.${_cancelHint}`);
    case "rt": {
      const n = Number(extra) || 5;
      await AssuredJob.updateOne({ _id: j._id }, { $set: { rating: n }, ..._hist("customer", "rated", String(n)) });
      if (n <= 1) {
        await _set(from, "zqa", { s: "problem", id: String(j._id) });
        return _say(from, "😔 Sorry about that. *What went wrong?* Type it below - we'll make it right.");
      }
      return _ask(from, n >= 5 ? "🙏 Thank you! We're glad we could help." : "🙏 Thanks for the feedback!",
        [B("zqa_home", "⚡ Book Again"), B("main_menu_back", "🏠 Main Menu")]);
    }
  }
  return false;
}

// ═════════════════════════════════════════════════════════════════════════════
// SWEEPER - pending payments (survives restarts) + gentle admin reminders
// ═════════════════════════════════════════════════════════════════════════════
let _sweeper = null;
export function ensureSweeper() {
  if (_sweeper) return;
  _sweeper = setInterval(() => { sweep().catch(e => console.warn("[ASSURED] sweep", e.message)); }, 2 * 60 * 1000);
  if (_sweeper.unref) _sweeper.unref();
}
export async function sweep() {
  if (mongoose.connection?.readyState !== 1) return;
  const now = Date.now();
  const pend = await AssuredJob.find({ "payment.status": "pending", "payment.startedAt": { $gte: new Date(now - 24 * 3600 * 1000) } }).limit(40).lean();
  for (const j of pend) {
    if (_polling.has(`${j._id}:eco`) || _polling.has(`${j._id}:card`)) continue;
    try {
      const r = await checkPayment(j._id);
      const age = now - new Date(j.payment.startedAt).getTime();
      if (r === "pending" && j.payment.method !== "card" && age > 45 * 60000) {
        await AssuredJob.updateOne({ _id: j._id, "payment.status": "pending" }, { $set: { "payment.status": "failed" } });
      }
    } catch (_) {}
  }
  const unpriced = await AssuredJob.find({ status: "new", remindedUnpriced: { $ne: true }, createdAt: { $lte: new Date(now - 10 * 60000), $gte: new Date(now - 12 * 3600 * 1000) } }).limit(10);
  for (const j of unpriced) {
    await AssuredJob.updateOne({ _id: j._id }, { $set: { remindedUnpriced: true } });
    await _alertAdminsNew(j, { reminder: true }).catch(() => {});
  }
  const unassigned = await AssuredJob.find({ status: "paid", remindedUnassigned: { $ne: true }, refundRequested: { $ne: true }, "payment.paidAt": { $lte: new Date(now - 15 * 60000), $gte: new Date(now - 24 * 3600 * 1000) } }).limit(10);
  for (const j of unassigned) {
    await AssuredJob.updateOne({ _id: j._id }, { $set: { remindedUnassigned: true } });
    await _toAdmins(`⏰ *Paid but not assigned* · ${j.ref} · ${money(j.price)}\n${jobOneLine(j)}\n👤 ${local(j.customerPhone)}`,
      [B(`zqa_aa_${j._id}`, "👷 Assign Partner"), B(`zqa_av_${j._id}`, "📄 Open Job")], j.ref,
      `Paid but not assigned: ${j.ref} ${money(j.price)} - ${jobOneLine(j)}`).catch(() => {});
  }
}
setTimeout(() => { ensureSweeper(); sweep().catch(() => {}); }, 45 * 1000).unref?.();

/** A listed partner by id: seller / rider (SupplierProfile) or truck owner. */
export async function partnerById(id) {
  if (!isId(id)) return null;
  try {
    const SP = (await import("../models/supplierProfile.js")).default;
    const s = await SP.findById(id, { businessName: 1, riderDisplayName: 1, phone: 1 }).lean();
    if (s) return { name: s.riderDisplayName || s.businessName || local(s.phone), phone: intl(s.phone), supplierId: String(s._id), source: "platform" };
  } catch (_) {}
  try {
    const TO = (await import("../models/truckOwner.js")).default;
    const o = await TO.findById(id, { name: 1, phone: 1, regNumber: 1 }).lean();
    if (o) return { name: cut(`${o.name || local(o.phone)}${o.regNumber ? ` (${o.regNumber})` : ""}`, 60), phone: intl(o.phone), supplierId: String(o._id), source: "truck" };
  } catch (_) {}
  return null;
}
// Shared with services/truckOwners.js
export { _notify as notifyAny, _toAdmins as toAdmins, _metaUpload as metaUpload, _sendMediaId as sendMediaId };

export default {
  KINDS, STATUS, handleAssuredMessage, createJob, applyPrice, sendQuote, markPaid, checkPayment,
  assignPartner, markDone, cancelJob, declineJob, markRefunded, setPayout, partnerOptions, parsePartner,
  showHome, showMine, showJob, adminJobs, adminPhones, isAdmin, jobLines, jobOneLine, sweep,
  sendCustomerMessage, handleAssuredMedia, assuredAwaitingMedia, enableAssuredMedia, filePath, MEDIA
};
