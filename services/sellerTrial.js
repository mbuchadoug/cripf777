// services/sellerTrial.js
// ═════════════════════════════════════════════════════════════════════════════
// SELLER TRIALS - silent, admin-set (same idea as school trials)
//
// A trial seller is LISTED: searchable, smart link works, buyers can order /
// ask for quotes. But until they pay:
//   • buyers don't see the seller's phone or address (they see ZimQuote's line)
//   • the seller gets every lead as a MASKED alert - "🔒 Customer enquiry
//     waiting · 077 *** **67" - with [🔓 Activate & View]
//   • the full lead is HELD and replayed the moment they pay
//   • profile views show masked numbers; the real list comes after paying
//   • their menus show "🔓 Activate Plan"
// Turning a trial on or off is silent (no message to the seller).
//
// Activation: $10 / month or $80 / year, EcoCash / OneMoney PIN prompt
// (ZimQuote's Paynow). On payment: listing active (basic), linked business
// upgraded, trial off, held leads replayed, admins told.
//
// Hooks (all optional-safe):
//   chatbotEngine   → handleSellerTrialMessage({ from, action })   (early)
//   sellerChat      → holdForTrial(...) before seller alerts, publicSeller(...)
//   quoteDesk       → holdForTrial(...) in notifySellerOfRequest
//   supplierNotifications → sendTrialViewAlert(...) on profile views
//   metaMenus       → isTrialSeller(...) adds "🔓 Activate Plan"
//   supplierAdmin   → startSellerTrials / endSellerTrials (bulk + per seller)
//
// State: UserSession.tempData.stl = { s: "number"|"wait", plan, sid, ref, at }
// .env (optional): ZQ_SELLER_MONTHLY=10  ZQ_SELLER_ANNUAL=80  ZQ_SUPPORT_PHONE
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";
import crypto from "crypto";
import SupplierProfile from "../models/supplierProfile.js";
import { sendText, sendButtons } from "./metaSender.js";

export const SELLER_PLANS = {
  monthly: { key: "monthly", price: Number(process.env.ZQ_SELLER_MONTHLY) || 10, days: 30,  per: "month" },
  annual:  { key: "annual",  price: Number(process.env.ZQ_SELLER_ANNUAL)  || 80, days: 365, per: "year" }
};
const SUPPORT = () => process.env.ZQ_SUPPORT_PHONE || "0789 901 058";
const KIND_LABEL = {
  quote: "Quote request", order: "Order", enquiry: "Customer enquiry", booking: "Booking",
  request: "Quote request", view: "Profile view"
};

// ── helpers ──────────────────────────────────────────────────────────────────
const cut = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const B = (id, title) => ({ id: String(id), title: cut(title, 20) });
const digits = (p) => String(p || "").replace(/\D+/g, "");
const isId = (s) => /^[a-f0-9]{24}$/i.test(String(s || ""));
const oneLine = (s) => String(s || "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
const money = (n) => `$${Number(n || 0).toFixed(2)}`;
export function intl(p) {
  let d = digits(p);
  if (d.startsWith("0") && d.length === 10) d = "263" + d.slice(1);
  if (d.length === 9 && d.startsWith("7")) d = "263" + d;
  return d;
}
export function local(p) { const d = intl(p); return d.startsWith("263") ? "0" + d.slice(3) : (d ? "+" + d : ""); }
export function maskPhone(p) {
  const l = local(p).replace(/\D+/g, "");
  // XXX, not *** - WhatsApp turns *...* into bold and swallows the asterisks
  if (l.length < 6) return "XXX XXX";
  return `${l.slice(0, 3)} XXX XX${l.slice(-2)}`;
}
function ecoNumber(t) { const l = local(t).replace(/\D+/g, ""); return /^07[178]\d{7}$/.test(l) ? l : null; }
const netOf = (n) => (n.startsWith("071") ? "onemoney" : "ecocash");
const netName = (n) => (n.startsWith("071") ? "OneMoney" : "EcoCash");
const phoneVariants = (p) => { const d = intl(p); return [...new Set([d, "0" + d.slice(3), "+" + d, d.slice(3)].filter(x => x && x.length >= 9))]; };

async function _say(to, text) {
  try { await sendText(to, String(text).slice(0, 4000)); return true; }
  catch (e) { console.warn(`[SELLER TRIAL] text → ${to}: ${e?.response?.data?.error?.message || e.message}`); return false; }
}
async function _ask(to, text, buttons) {
  try { await sendButtons(to, { text: String(text).slice(0, 1020), buttons: buttons.filter(Boolean).slice(0, 3).map(b => B(b.id, b.title)) }); return true; }
  catch (e) { console.warn(`[SELLER TRIAL] buttons → ${to}: ${e?.response?.data?.error?.message || e.message}`); return _say(to, text); }
}
async function inWindow(phone) {
  try {
    const PC = (await import("../models/phoneContact.js")).default;
    const c = await PC.findOne({ phone: intl(phone) }, { updatedAt: 1 }).lean();
    return !!c?.updatedAt && Date.now() - new Date(c.updatedAt).getTime() < 23 * 3600 * 1000;
  } catch (_) { return false; }
}
async function _admins() {
  try { const { adminPhones } = await import("./assuredDesk.js"); return await adminPhones(); }
  catch (_) { return ["263771446827", "263789901058"]; }
}
async function _toAdmins(text) { for (const p of await _admins()) { if (await inWindow(p)) await _say(p, text); } }
function _activity(title, detail, sp, kind = "seller_trial") {
  import("./adminActivity.js").then(m => m.adminActivity({
    type: "quote", kind, phone: sp?.phone || "", title, detail,
    subject: `${sp?._id}|${title}`, link: sp?._id ? `/zq-admin/suppliers/${sp._id}` : ""
  })).catch(() => {});
}
async function _US() { return (await import("../models/userSession.js")).default; }
async function _getState(from) {
  try { const s = await (await _US()).findOne({ phone: digits(from) }, { "tempData.stl": 1 }).lean(); const st = s?.tempData?.stl; return st && Date.now() - new Date(st.at).getTime() < 20 * 60000 ? st : null; }
  catch (_) { return null; }
}
async function _setState(from, val) {
  try {
    const US = await _US();
    if (val == null) await US.updateOne({ phone: digits(from) }, { $unset: { "tempData.stl": "" } });
    else await US.updateOne({ phone: digits(from) }, { $set: { "tempData.stl": { ...val, at: new Date() } } }, { upsert: true });
  } catch (_) {}
}

// ── who is on trial ──────────────────────────────────────────────────────────
export const isTrialSeller = (sp) => !!sp && sp.trialActive === true;
const _cache = new Map();
export function clearTrialCache() { _cache.clear(); }
/** Trial seller owning this phone (main number or a notification number), else null. */
export async function trialSellerForPhone(phone) {
  const p = intl(phone);
  if (!p) return null;
  const hit = _cache.get(p);
  if (hit && Date.now() - hit.at < 30000) return hit.sp;
  let sp = null;
  try {
    const v = phoneVariants(p);
    sp = await SupplierProfile.findOne({ trialActive: true, $or: [{ phone: { $in: v } }, { notificationContacts: { $in: v } }] }).lean();
  } catch (_) {}
  _cache.set(p, { sp, at: Date.now() });
  return sp;
}

/** Buyer-facing copy of a seller: on trial, contact details + address are ZimQuote's. */
export function publicSeller(sp) {
  if (!sp || !isTrialSeller(sp)) return sp;
  return { ...sp, contactDetails: `ZimQuote ${SUPPORT()}`, address: "" };
}

// ── admin: start / end (silent) ──────────────────────────────────────────────
export async function startSellerTrials(ids, { by = "admin" } = {}) {
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String).filter(isId))];
  let n = 0;
  for (const id of list) {
    const sp = await SupplierProfile.findById(id, { active: 1, subscriptionStatus: 1, trialActive: 1, businessName: 1, phone: 1, profileType: 1 }).lean();
    if (!sp || sp.trialActive) continue;
    await SupplierProfile.updateOne({ _id: sp._id }, { $set: {
      trialActive: true, trialStartedAt: new Date(), trialEndedAt: null, trialBy: by,
      trialPrev: { active: !!sp.active, subscriptionStatus: sp.subscriptionStatus || "pending" },
      active: true, subscriptionStatus: "trial"
    } });
    n++;
    _activity(`🧪 Trial started: ${sp.businessName}`, `Silent - seller not told · by ${by}`, sp, "seller_trial_admin");
  }
  clearTrialCache();
  return n;
}
/** mode "revert" (back to how it was) | "unlock" (keep listed, full access, free) | "hide" (unlist) */
export async function endSellerTrials(ids, { mode = "revert", by = "admin" } = {}) {
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String).filter(isId))];
  let n = 0;
  for (const id of list) {
    const sp = await SupplierProfile.findById(id, { trialActive: 1, trialPrev: 1, businessName: 1, phone: 1 }).lean();
    if (!sp || !sp.trialActive) continue;
    const prev = sp.trialPrev || {};
    const $set = { trialActive: false, trialEndedAt: new Date(), trialHeld: [] };
    if (mode === "unlock") { $set.active = true; $set.subscriptionStatus = "active"; }
    else if (mode === "hide") { $set.active = false; $set.subscriptionStatus = prev.subscriptionStatus === "trial" ? "pending" : (prev.subscriptionStatus || "pending"); }
    else { $set.active = !!prev.active; $set.subscriptionStatus = prev.subscriptionStatus && prev.subscriptionStatus !== "trial" ? prev.subscriptionStatus : (prev.active ? "active" : "pending"); }
    await SupplierProfile.updateOne({ _id: sp._id }, { $set });
    n++;
    _activity(`⏹ Trial ended (${mode}): ${sp.businessName}`, `Silent - seller not told · by ${by}`, sp, "seller_trial_admin");
  }
  clearTrialCache();
  return n;
}

// ── hold a lead for a trial seller (masked teaser now, full lead after paying) ─
/**
 * @param sellerOrPhone  SupplierProfile (lean) or a phone number
 * @param opts.kind      quote | order | enquiry | booking | request | view
 * @param opts.text      the full message the seller would normally get (replayed after paying)
 * @param opts.buttons   its buttons (replayed after paying)
 * @returns true when the seller is on trial and the lead was held
 */
export async function holdForTrial(sellerOrPhone, { kind = "enquiry", ref = "", buyerPhone = "", summary = "", text = "", buttons = null } = {}) {
  try {
    // A seller object that doesn't carry the trial flag (old copy / projection) is looked up by phone.
    const sp = typeof sellerOrPhone === "object" && sellerOrPhone
      ? (sellerOrPhone.trialActive === true ? sellerOrPhone
         : sellerOrPhone.trialActive === undefined && sellerOrPhone.phone ? await trialSellerForPhone(sellerOrPhone.phone) : null)
      : await trialSellerForPhone(sellerOrPhone);
    if (!sp || !isTrialSeller(sp)) return false;
    const label = KIND_LABEL[kind] || "Customer enquiry";
    const masked = buyerPhone ? maskPhone(buyerPhone) : "";
    const words = oneLine(summary || text).split(" ").filter(Boolean).length;
    await SupplierProfile.updateOne({ _id: sp._id }, { $push: { trialHeld: { $each: [{
      at: new Date(), kind, ref: cut(ref, 40), buyer: intl(buyerPhone), text: String(text || "").slice(0, 3500),
      buttons: Array.isArray(buttons) ? buttons.filter(Boolean).slice(0, 3).map(b => ({ id: String(b.id), title: cut(b.title, 20) })) : []
    }], $slice: -40 } } });
    const held = (await SupplierProfile.findById(sp._id, { trialHeld: 1 }).lean())?.trialHeld?.filter(h => h.kind !== "view").length || 1;
    const teaser =
`🔒 *${label} waiting*${ref ? ` · ${ref}` : ""}

${masked ? `👤 Customer: ${masked}\n` : ""}📝 ${words ? `${words} words - hidden` : "Details hidden"}${held > 1 ? `\n📬 ${held} customers are waiting for you` : ""}

🔓 Activate your ZimQuote plan to see the customer and reply - from ${money(SELLER_PLANS.monthly.price)}/month with EcoCash.`;
    const phones = [...new Set([sp.phone, ...(sp.notificationContacts || [])].map(intl).filter(Boolean))];
    for (const to of phones) {
      if (await inWindow(to)) { await _ask(to, teaser, [B(`stl_pkg_${sp._id}`, "🔓 Activate & View"), B("main_menu_back", "🏠 Main Menu")]); continue; }
      // Approved zq_enquiry_alert - View Enquiry opens the 🔓 Activate card; the older teaser below if it fails
      try {
        const LA = await import("./zqLeadAlerts.js");
        const r = await LA.sendLockedEnquiryAlert(to, { label: sp.businessName || "your business", from: masked || "A customer",
          about: `${label} - ${words ? `${words} words hidden` : "details hidden"}`, ref: ref || "ZimQuote",
          activate: `stl_pkg_${sp._id}`, open: `stl_pkg_${sp._id}` });
        if (r.ok) continue;
      } catch (_) {}
      try {
        const { default: axios } = await import("axios");
        const pnid = process.env.PHONE_NUMBER_ID || process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID;
        await axios.post(`https://graph.facebook.com/v24.0/${pnid}/messages`, {
          messaging_product: "whatsapp", to, type: "template",
          template: { name: process.env.ZQ_SELLER_TEASER_TEMPLATE || "supplier_new_request_v2", language: { code: "en" }, components: [
            { type: "body", parameters: [`🔒 ${label} - details hidden`, masked ? `Customer ${masked}` : "ZimQuote customer", `Activate to view - from ${money(SELLER_PLANS.monthly.price)}/month`, ref || "ZimQuote"].map(t => ({ type: "text", text: oneLine(t).slice(0, 900) })) },
            { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: `stl_pkg_${sp._id}` }] },
            { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "stl_later" }] }
          ] }
        }, { headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN}`, "Content-Type": "application/json" }, timeout: 15000 });
      } catch (e) {
        console.warn(`[SELLER TRIAL] teaser template → ${to}: ${e?.response?.data?.error?.message || e.message}`);
        await _say(to, teaser + "\n\nReply *activate* to unlock.");
      }
    }
    _activity(`🔒 ${label} for trial seller ${sp.businessName}`, `${masked || "customer"}${ref ? " · " + ref : ""} · held until they activate`, sp, "seller_trial_lead");
    return true;
  } catch (e) {
    console.warn("[SELLER TRIAL] hold:", e.message);
    return false;
  }
}

/**
 * Profile view on a trial seller: masked alert WITH an Activate button on every alert
 * number (card inside 24h, the approved zq_view_alert template outside it). The real
 * number is kept for after paying.
 * → { ok, reached: [phones], missed: [phones] }  (false when not a trial seller)
 *   Callers send the old plain alert only to `missed`.
 */
const VIA = { fb: "Facebook", wa: "WhatsApp Status", tt: "TikTok", qr: "QR Code scan", sms: "SMS / Flyer", ig: "Instagram", yt: "YouTube", direct: "Direct link", whatsapp_link: "WhatsApp link" };
export async function sendTrialViewAlert(sp, visitorPhone, { source = "" } = {}) {
  if (!isTrialSeller(sp)) return false;
  const reached = [], missed = [];
  try {
    if (visitorPhone) {
      await SupplierProfile.updateOne({ _id: sp._id }, { $push: { trialHeld: { $each: [{ at: new Date(), kind: "view", ref: source, buyer: intl(visitorPhone), text: "", buttons: [] }], $slice: -40 } } });
    }
    const via = VIA[source] || (source ? String(source) : "ZimQuote");
    const phones = [...new Set([sp.phone, ...(sp.notificationContacts || [])].map(intl).filter(Boolean))];
    for (const to of phones) {
      let ok = false;
      if (await inWindow(to)) {
        try {
          await _ask(to,
`👀 *Someone viewed ${sp.businessName}*
${visitorPhone ? `📱 ${maskPhone(visitorPhone)}\n` : ""}🔗 Via: ${via}

🔓 Activate to see who's looking at you and reach them first.`,
            [B(`stl_pkg_${sp._id}`, "🔓 Activate & See"), B("main_menu_back", "🏠 Main Menu")]);
          ok = true;
        } catch (_) {}
      }
      if (!ok) {
        try {
          const LA = await import("./zqLeadAlerts.js");
          const r = await LA.sendLockedViewAlert(to, { label: sp.businessName || "your business", visitor: visitorPhone ? maskPhone(visitorPhone) : "A visitor",
            via, activate: `stl_pkg_${sp._id}`, later: "stl_later" });
          ok = !!r.ok;
          if (!ok && r.error) console.warn(`[SELLER TRIAL] view alert → ${to}: ${r.error}`);
        } catch (e) { console.warn(`[SELLER TRIAL] view alert → ${to}: ${e.message}`); }
      }
      (ok ? reached : missed).push(to);
    }
    return { ok: reached.length > 0, reached, missed };
  } catch (e) { console.warn("[SELLER TRIAL] view alert:", e.message); return { ok: false, reached, missed: missed.length ? missed : [intl(sp.phone)].filter(Boolean) }; }
}

// ═════════════════════════════════════════════════════════════════════════════
// ACTIVATION (EcoCash / OneMoney via ZimQuote's Paynow)
// ═════════════════════════════════════════════════════════════════════════════
async function _sellerFor(from, sid) {
  if (isId(sid)) {
    const sp = await SupplierProfile.findById(sid).lean();
    if (sp && phoneVariants(from).some(v => [sp.phone, ...(sp.notificationContacts || [])].map(intl).includes(intl(v)))) return sp;
  }
  const v = phoneVariants(from);
  return SupplierProfile.findOne({ $or: [{ phone: { $in: v } }, { notificationContacts: { $in: v } }], profileType: { $ne: "biker" } }).sort({ trialActive: -1 }).lean();
}

export async function showActivate(from, sid = null) {
  const sp = await _sellerFor(from, sid);
  if (!sp) { await _say(from, "We couldn't find your listing. Type *menu* to continue."); return true; }
  if (!isTrialSeller(sp) && sp.active && sp.subscriptionStatus === "active") {
    await _ask(from, `✅ *${sp.businessName}* is already fully active.`, [B("my_supplier_account", "🏪 My Store")]);
    return true;
  }
  const waiting = (sp.trialHeld || []).filter(h => h.kind !== "view").length;
  const views = (sp.trialHeld || []).filter(h => h.kind === "view").length;
  const m = SELLER_PLANS.monthly, y = SELLER_PLANS.annual;
  const save = Math.max(0, m.price * 12 - y.price);
  await _setState(from, { s: "plan", sid: String(sp._id) });
  _activity(`👆 ${sp.businessName} opened Activate`, `${waiting} waiting · ${views} views held`, sp, "seller_trial_interest");
  await _ask(from,
`🔓 *Activate ${sp.businessName}*
${waiting || views ? `\n📬 Waiting for you: ${waiting ? `*${waiting}* customer${waiting === 1 ? "" : "s"}` : ""}${waiting && views ? " · " : ""}${views ? `*${views}* profile view${views === 1 ? "" : "s"}` : ""}\n` : ""}
✅ See every customer's number and message
✅ Reply to quote requests, orders and enquiries
✅ Buyers see your phone and address

💳 *${money(m.price)} / month* or *${money(y.price)} / year*${save ? ` (save ${money(save)})` : ""}
Pay with EcoCash or OneMoney - it opens straight away.`,
    [B(`stl_plan_m_${sp._id}`, `📅 ${money(m.price)} / month`), B(`stl_plan_y_${sp._id}`, `📆 ${money(y.price)} / year`), B("stl_later", "❌ Not Now")]);
  return true;
}

async function _askNumber(from, sid, planKey) {
  const plan = SELLER_PLANS[planKey];
  const own = ecoNumber(from);
  await _setState(from, { s: "number", sid: String(sid), plan: planKey });
  if (own) {
    return _ask(from, `📱 *Pay ${money(plan.price)} / ${plan.per}*\n\nPay from this number (${own}) or type another EcoCash / OneMoney number.`,
      [B(`stl_same_${sid}`, `📱 Pay ${own}`), B(`stl_pkg_${sid}`, "⬅ Back")]);
  }
  return _say(from, `📱 *Pay ${money(plan.price)} / ${plan.per}*\n\nType the EcoCash (077 / 078) or OneMoney (071) number to pay from, e.g. *0772123456*.\n_Type *cancel* to stop._`);
}

async function _charge(from, sid, planKey, number) {
  const sp = await _sellerFor(from, sid);
  const plan = SELLER_PLANS[planKey];
  if (!sp || !plan) { await _setState(from, null); return _say(from, "That payment has expired. Type *activate* to start again."); }
  let client = null;
  try { client = (await import("./paynow.js")).default; } catch (e) { console.error("[SELLER TRIAL] paynow:", e.message); }
  if (!client) return _say(from, "❌ EcoCash payments aren't available right now. Please try again shortly.");
  const reference = `ZQS-${String(sp._id).slice(-6).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  const email = process.env.PAYNOW_MERCHANT_EMAIL || process.env.ZQ_PAYNOW_EMAIL || "bmusasa99@gmail.com";
  let resp = null, err = "";
  try {
    const pay = client.createPayment(reference, email);
    pay.add(`ZimQuote listing ${plan.key}`, plan.price);
    resp = await client.sendMobile(pay, number, netOf(number));
  } catch (e) { err = e?.message || String(e); console.error("[SELLER TRIAL] sendMobile", err); }
  if (!resp?.success || !resp.pollUrl) {
    await _setState(from, { s: "number", sid: String(sp._id), plan: planKey });
    return _ask(from, `❌ We couldn't send the ${netName(number)} prompt to ${number}.\n_${cut(resp?.error || err || "No response from the payment service", 160)}_\n\nType another number to try again.`,
      [B(`stl_pkg_${sp._id}`, "⬅ Back")]);
  }
  const SSP = (await import("../models/supplierSubscriptionPayment.js")).default;
  await SSP.create({ supplierPhone: intl(sp.phone), supplierId: sp._id, tier: "basic", plan: plan.key, amount: plan.price, currency: "USD",
                     reference, pollUrl: resp.pollUrl, ecocashPhone: number, status: "pending" });
  await _setState(from, { s: "wait", sid: String(sp._id), plan: planKey, ref: reference });
  _poll(reference, from);
  ensureSweeper();
  return _ask(from, `📲 *Check your phone (${number})*\n\nEnter your ${netName(number)} PIN to pay *${money(plan.price)}* to ZimQuote.\nYour listing opens as soon as it goes through.`,
    [B(`stl_chk_${sp._id}`, "🔄 Check Payment"), B(`stl_plan_${planKey === "annual" ? "y" : "m"}_${sp._id}`, "🔁 Try Again")]);
}

/** Poll once. "paid" | "pending" | "failed" | "none" */
export async function checkSellerPayment(reference) {
  const SSP = (await import("../models/supplierSubscriptionPayment.js")).default;
  const p = await SSP.findOne({ reference }).lean();
  if (!p) return "none";
  if (p.status === "paid") return "paid";
  if (!p.pollUrl) return "none";
  try {
    const client = (await import("./paynow.js")).default;
    const st = await client.pollTransaction(p.pollUrl);
    const s = String(st?.status || "").toLowerCase();
    if (s === "paid" || s === "awaiting delivery" || s === "delivered") { await activateSellerPaid(reference); return "paid"; }
    if (["cancelled", "failed", "disputed"].includes(s)) { await SSP.updateOne({ _id: p._id, status: "pending" }, { $set: { status: "failed" } }); return "failed"; }
  } catch (e) { console.warn("[SELLER TRIAL] poll:", e.message); }
  return "pending";
}

const _polling = new Set();
function _poll(reference, from) {
  if (_polling.has(reference)) return;
  _polling.add(reference);
  let n = 0;
  const iv = setInterval(async () => {
    n++;
    let r = "pending";
    try { r = await checkSellerPayment(reference); } catch (_) {}
    if (r === "pending" && n < 18) return;
    clearInterval(iv); _polling.delete(reference);
    if (r === "failed") { await _setState(from, null); await _ask(from, "❌ The payment didn't go through. No money was taken.", [B("stl_pkg", "🔁 Try Again")]); }
    else if (r === "pending") await _ask(from, "⏳ We haven't seen the payment yet. If you entered your PIN, tap *Check Payment* in a minute.", [B("stl_pkg", "🔁 Try Again")]);
  }, 10000);
  if (iv.unref) iv.unref();
}

/** Payment confirmed → activate, replay held leads, tell admins. Idempotent. */
export async function activateSellerPaid(reference) {
  const SSP = (await import("../models/supplierSubscriptionPayment.js")).default;
  const pay = await SSP.findOneAndUpdate({ reference, status: { $ne: "paid" } }, { $set: { status: "paid", paidAt: new Date() } }, { new: true });
  if (!pay) return false;
  const plan = SELLER_PLANS[pay.plan] || SELLER_PLANS.monthly;
  const sp = await SupplierProfile.findById(pay.supplierId).lean();
  if (!sp) return false;
  const now = new Date();
  const base = sp.subscriptionEndsAt && new Date(sp.subscriptionEndsAt) > now ? new Date(sp.subscriptionEndsAt) : now;
  const endsAt = new Date(base.getTime() + plan.days * 86400000);
  const uploaded = (sp.products || []).filter(p => p && p !== "pending_upload");
  await SupplierProfile.updateOne({ _id: sp._id }, { $set: {
    active: true, subscriptionStatus: "active", subscriptionPlan: plan.key, subscriptionStartedAt: now, subscriptionEndsAt: endsAt,
    tier: sp.tier && sp.tier !== "basic" ? sp.tier : "basic", tierRank: sp.tierRank || 1,
    trialActive: false, trialEndedAt: now, trialHeld: [],
    ...((!Array.isArray(sp.listedProducts) || !sp.listedProducts.length) && uploaded.length ? { listedProducts: uploaded.slice(0, 20) } : {})
  } });
  await SSP.updateOne({ _id: pay._id }, { $set: { endsAt } });
  if (sp.businessId) {
    try {
      const Business = (await import("../models/business.js")).default;
      await Business.updateOne({ _id: sp.businessId }, { $set: { package: "bronze", subscriptionStatus: "active", subscriptionStartedAt: now, subscriptionEndsAt: endsAt, isSupplier: true, supplierProfileId: sp._id } });
    } catch (e) { console.warn("[SELLER TRIAL] business upgrade:", e.message); }
  }
  clearTrialCache();
  const to = intl(sp.phone);
  await _setState(pay.ecocashPhone || to, null);
  await _setState(to, null);
  const fmt = endsAt.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  await _ask(to,
`🎉 *You're fully activated!*

${sp.businessName} · ${money(pay.amount)} / ${plan.per}
Active until *${fmt}* · Ref ${reference}

Buyers now see your phone and address, and every enquiry comes straight to you.`,
    [B("my_supplier_account", "🏪 My Store"), B("main_menu_back", "🏠 Main Menu")]);
  // Replay what was waiting
  const held = sp.trialHeld || [];
  const views = held.filter(h => h.kind === "view" && h.buyer);
  if (views.length) {
    const lines = [...new Map(views.map(v => [v.buyer, v])).values()].slice(-15)
      .map(v => `• ${local(v.buyer)} · ${new Date(v.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`);
    await _say(to, `👀 *People who viewed you while you were waiting*\n\n${lines.join("\n")}\n\nTap a number to chat with them.`);
  }
  const leads = held.filter(h => h.kind !== "view").slice(-10);
  if (leads.length) await _say(to, `📬 *${leads.length} customer${leads.length === 1 ? " was" : "s were"} waiting* - here ${leads.length === 1 ? "it is" : "they are"}:`);
  for (const h of leads) {
    const text = h.text || `${KIND_LABEL[h.kind] || "Enquiry"}${h.ref ? " " + h.ref : ""}${h.buyer ? `\n📱 ${local(h.buyer)}` : ""}`;
    if (h.buttons?.length) await _ask(to, text, h.buttons); else await _say(to, text);
  }
  await _toAdmins(`💰 *Seller activated* ${money(pay.amount)} / ${plan.per}\n${sp.businessName} · ${local(sp.phone)}\nRef ${reference}${leads.length ? ` · ${leads.length} waiting leads released` : ""}`);
  _activity(`💰 Seller paid ${money(pay.amount)} / ${plan.per}: ${sp.businessName}`, `Ref ${reference} · until ${fmt}`, sp, "seller_trial_paid");
  console.log(`[SELLER TRIAL] PAID ${reference} ${sp.businessName} ${money(pay.amount)}`);
  return true;
}

let _sweeper = null;
export function ensureSweeper() {
  if (_sweeper) return;
  _sweeper = setInterval(sweepSellerPayments, 2 * 60 * 1000);
  if (_sweeper.unref) _sweeper.unref();
}
export async function sweepSellerPayments() {
  try {
    if (mongoose.connection?.readyState !== 1) return;
    const SSP = (await import("../models/supplierSubscriptionPayment.js")).default;
    const list = await SSP.find({ status: "pending", reference: /^ZQS-/, createdAt: { $gte: new Date(Date.now() - 6 * 3600 * 1000) } }).limit(30).lean();
    for (const p of list) { if (!_polling.has(p.reference)) await checkSellerPayment(p.reference).catch(() => {}); }
  } catch (e) { console.warn("[SELLER TRIAL] sweep:", e.message); }
}
setTimeout(() => { ensureSweeper(); sweepSellerPayments().catch(() => {}); }, 50 * 1000).unref?.();

// ═════════════════════════════════════════════════════════════════════════════
// ENGINE HOOK
// ═════════════════════════════════════════════════════════════════════════════
// Taps a trial seller can't use yet (they would show the customer) → Activate card.
const GATED = [/^view_and_quote$/, /^req_offer_/, /^sc_rfq_price_/, /^sc_quote_confirm_/, /^sc_quote_edit_/, /^qd_sp_/,
               /^sup_view_order_/, /^sup_accept_/, /^sup_contact_buyer_/, /^sup_my_orders$/, /^sup_upgrade_plan$/, /^sup_renew_plan$/,
               /^supplier_upgrade$/, /^sup_plan_/];

export async function handleSellerTrialMessage({ from, action }) {
  const raw = typeof action === "string" ? action.trim() : "";
  if (!raw || raw.startsWith("__")) return false;
  const a = raw.toLowerCase();

  if (a.startsWith("stl_")) {
    try { await _route(from, a); } catch (e) { console.error("[SELLER TRIAL] route", a, e.message); await _say(from, "⚠️ Something went wrong - please try again."); }
    return true;
  }

  // Payment number being typed
  const st = await _getState(from);
  if (st && st.s === "number" && !/[_:]/.test(a)) {
    if (/^(cancel|stop|menu|main menu|hi|hie|hello|0)$/i.test(raw)) { await _setState(from, null); if (/^(cancel|stop)$/i.test(raw)) { await _say(from, "👍 Stopped."); return true; } return false; }
    const num = ecoNumber(raw);
    if (!num) { await _say(from, "Please type a valid EcoCash (077 / 078) or OneMoney (071) number, e.g. *0772123456* - or *cancel*."); return true; }
    await _charge(from, st.sid, st.plan, num);
    return true;
  }
  if (st && st.s === "wait" && /^(paid|done|check|ok|i paid)$/i.test(raw)) {
    const r = await checkSellerPayment(st.ref);
    if (r !== "paid") await _ask(from, r === "failed" ? "❌ That payment didn't go through. No money was taken." : "⏳ Not showing as paid yet - give it a minute.", [B(`stl_chk_${st.sid}`, "🔄 Check Again"), B(`stl_pkg_${st.sid}`, "🔁 Try Again")]);
    return true;
  }

  const gated = GATED.some(rx => rx.test(a));
  const typedActivate = /^(activate|activate plan|activate listing|upgrade|unlock|pay plan)$/i.test(raw);
  if (!gated && !typedActivate) return false;
  const sp = await trialSellerForPhone(from);
  if (!sp) return false;
  return showActivate(from, String(sp._id));
}

async function _route(from, a) {
  if (a === "stl_later") { await _setState(from, null); return _ask(from, "👍 No problem. Tap *Activate* any time from your menu.", [B("main_menu_back", "🏠 Main Menu")]); }
  let m = a.match(/^stl_pkg(?:_([a-f0-9]{24}))?$/);
  if (m) return showActivate(from, m[1] || null);
  m = a.match(/^stl_plan_(m|y)_([a-f0-9]{24})$/);
  if (m) return _askNumber(from, m[2], m[1] === "y" ? "annual" : "monthly");
  m = a.match(/^stl_same_([a-f0-9]{24})$/);
  if (m) {
    const st = await _getState(from);
    const num = ecoNumber(from);
    if (!st?.plan) return showActivate(from, m[1]);
    if (!num) return _askNumber(from, m[1], st.plan);
    return _charge(from, m[1], st.plan, num);
  }
  m = a.match(/^stl_chk_([a-f0-9]{24})$/);
  if (m) {
    const st = await _getState(from);
    if (!st?.ref) return showActivate(from, m[1]);
    const r = await checkSellerPayment(st.ref);
    if (r === "paid") return true;
    return _ask(from, r === "failed" ? "❌ That payment didn't go through. No money was taken." : "⏳ Not showing as paid yet. If you entered your PIN, check again in a minute.",
      [B(`stl_chk_${m[1]}`, "🔄 Check Again"), B(`stl_pkg_${m[1]}`, "🔁 Try Again")]);
  }
  return showActivate(from, null);
}

export default { SELLER_PLANS, isTrialSeller, trialSellerForPhone, publicSeller, startSellerTrials, endSellerTrials,
  holdForTrial, sendTrialViewAlert, showActivate, activateSellerPaid, checkSellerPayment, handleSellerTrialMessage, maskPhone };
