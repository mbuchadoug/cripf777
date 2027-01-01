// services/truckOwners.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote TRUCKS - truck / van owners who take delivery & hire jobs from us.
// ─────────────────────────────────────────────────────────────────────────────
// CUSTOMERS book a truck through ⚡ Book a Service → 🚚 Truck / Van Hire
// (services/assuredDesk.js, kind "truck"): we send the price, they pay on the
// platform, we assign a truck (optional - any number can be typed).
//
// OWNERS (this file):
//   🚚 List My Truck → name (as on ID) → city → truck size → plate + make
//   → 📸 photo of the truck with the plate → 🪪 photo of the National ID
//   → admin approves on /zq-admin/trucks → pays $10/month or $100/year (EcoCash)
//   → shows up on the Jobs Desk partner list. Jobs: approved AND paid.
//
// ENGINE: chatbotEngine calls handleTruckMessage({ from, action }) right before
// the Book a Service hook. Photos arrive through the Book a Service photo hook
// (assuredDesk.handleAssuredMedia → handleTruckMedia), so meta_webhook.js is
// unchanged. All state lives in UserSession.tempData.trk.
// ═════════════════════════════════════════════════════════════════════════════
import fs from "fs";
import path from "path";
import crypto from "crypto";
import TruckOwner from "../models/truckOwner.js";
import { sendText, sendButtons, sendList } from "./metaSender.js";
import { VEHICLES, vehicleBy, vehicleLabel, vehicleFromText, TRUCK_PLANS } from "./truckTypes.js";
import {
  intl, local, money, ecoNumber, fmtWhen, inWindow, adminPhones, isAdmin, FILES_DIR,
  notifyAny, toAdmins, metaUpload, sendMediaId
} from "./assuredDesk.js";

export { TRUCK_PLANS, VEHICLES };

// ── Files (private - served only to logged-in admins by routes/truckAdmin.js) ─
export const TRUCK_DIR = process.env.ZQ_TRUCK_FILES_DIR || path.join(path.dirname(FILES_DIR), "trucks");
export function truckFilePath(name) {
  return /^[a-z0-9][a-z0-9._-]{3,120}$/i.test(String(name || "")) ? path.join(TRUCK_DIR, name) : null;
}
const FILE_EXT = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_FILES = 12;

// ── Helpers ──────────────────────────────────────────────────────────────────
const cut = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const B = (id, title) => ({ id: String(id).slice(0, 200), title: cut(title, 20) });
const R = (id, title, description) => ({ id: String(id).slice(0, 200), title: cut(title, 24), ...(description ? { description: cut(description, 72) } : {}) });
const digits = (p) => String(p || "").replace(/\D+/g, "");
const isId = (s) => /^[a-f0-9]{24}$/i.test(String(s || ""));
const oneLine = (s) => String(s || "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
const netOf = (n) => (n.startsWith("071") ? "onemoney" : "ecocash");
const netName = (n) => (n.startsWith("071") ? "OneMoney" : "EcoCash");
const SITE = () => String(process.env.ZQ_ADMIN_URL || process.env.BASE_URL || process.env.PUBLIC_URL || "https://cripfcnt.com").replace(/\/+$/, "");
const _isButton = (raw) => !/\s/.test(raw) && /^[a-z0-9]+(?:[_:][a-z0-9.\-]+)+$/i.test(raw);
const _escape = /^(0|00|#|menu|main menu|hi|hie|hey|hello|helo|howzit|start|home|back|cancel|stop|exit|quit)$/i;
const titleCase = (s) => String(s || "").toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

const CITIES = ["Harare", "Bulawayo", "Chitungwiza", "Mutare", "Gweru", "Kwekwe", "Masvingo", "Chinhoyi", "Kadoma"];

async function _say(to, text) {
  try { await sendText(to, String(text).slice(0, 4000)); return true; }
  catch (e) { console.warn(`[TRUCKS] text → ${to}: ${e?.response?.data?.error?.message || e.message}`); return false; }
}
async function _ask(to, text, buttons) {
  try { await sendButtons(to, { text: String(text).slice(0, 1020), buttons: buttons.filter(Boolean).slice(0, 3).map(b => B(b.id, b.title)) }); return true; }
  catch (e) { console.warn(`[TRUCKS] buttons → ${to}: ${e?.response?.data?.error?.message || e.message}`); return _say(to, text); }
}
async function _pick(to, text, rows) {
  try { await sendList(to, String(text).slice(0, 1020), rows.filter(Boolean).slice(0, 10).map(r => R(r.id, r.title, r.description))); return true; }
  catch (e) { console.warn(`[TRUCKS] list → ${to}: ${e?.response?.data?.error?.message || e.message}`); return _say(to, text); }
}
function _activity(title, detail, o) {
  import("./adminActivity.js").then(m => m.adminActivity({
    type: "biker", kind: "truck_owner", phone: o?.phone || "", title, detail,
    subject: `${o?._id || ""}|${title}`, link: o?._id ? `/zq-admin/trucks/${o._id}` : "/zq-admin/trucks", skipWhatsApp: true
  })).catch(() => {});
}

// ── State (UserSession.tempData.trk) ─────────────────────────────────────────
async function _US() { return (await import("../models/userSession.js")).default; }
async function _getState(from) {
  try {
    const s = await (await _US()).findOne({ phone: digits(from) }, { "tempData.trk": 1 }).lean();
    const st = s?.tempData?.trk;
    if (st && st.at && Date.now() - new Date(st.at).getTime() < (st.ttl || 90) * 60000) return st;
  } catch (_) {}
  return null;
}
async function _setState(from, val) {
  try {
    const US = await _US();
    const phone = digits(from);
    if (val == null) await US.updateOne({ phone }, { $unset: { "tempData.trk": "" } });
    else await US.updateOne({ phone }, { $set: { "tempData.trk": { ...val, at: new Date() } } }, { upsert: true });
  } catch (e) { console.warn("[TRUCKS] state:", e.message); }
}

// ── Owner record ─────────────────────────────────────────────────────────────
export async function getOwner(phone) {
  const p = intl(phone);
  return p ? TruckOwner.findOne({ phone: p }).lean() : null;
}
export const isPaid = (o) => !!(o?.paidUntil && new Date(o.paidUntil).getTime() > Date.now());
/** Can get jobs: approved by admin AND paid up. */
export const truckReady = (o) => !!o && o.status === "approved" && isPaid(o);
const hasFile = (o, kind) => (o?.files || []).some(f => f.kind === kind);
export function ownerVehicle(o) { return o?.vehicle ? vehicleLabel(o.vehicle) : (o?.vehicleText || "Truck"); }

export function statusLine(o) {
  if (o.status === "approved") return "🪪 Check: ✅ approved";
  if (o.status === "pending") return "🪪 Check: ⏳ being checked by ZimQuote";
  if (o.status === "rejected") return `🪪 Check: ⚠️ not approved${o.rejectReason ? ` - ${o.rejectReason}` : ""}`;
  if (o.status === "suspended") return "⛔ Suspended - contact ZimQuote";
  return `📸 Photos needed: ${[!hasFile(o, "truck") && "truck with plate", !hasFile(o, "id") && "National ID"].filter(Boolean).join(" + ") || "-"}`;
}
export function payLine(o) {
  return isPaid(o) ? `💳 Paid until *${fmtWhen(o.paidUntil).replace(/,.*$/, "")}*` : "💳 Not paid yet";
}

// ═════════════════════════════════════════════════════════════════════════════
// SIGN-UP
// ═════════════════════════════════════════════════════════════════════════════
export async function startSignup(from) {
  const o = await getOwner(from);
  if (o && (o.status !== "draft" || hasFile(o, "truck"))) return showOwnerMenu(from, o);
  // Leave a half-finished "List on ZimQuote" pick so the next typed answer is ours
  try {
    const US = await _US();
    await US.updateOne({ phone: digits(from) }, { $unset: { supplierRegState: "", supplierRegData: "" } });
    const { getBizForPhone, saveBizSafe } = await import("./bizHelpers.js");
    const biz = await getBizForPhone(from);
    if (biz && String(biz.sessionState || "").startsWith("supplier_reg")) { biz.sessionState = "ready"; await saveBizSafe(biz); }
  } catch (_) {}
  await _setState(from, { s: "name", d: {} });
  return _say(from,
`🚚 *List your truck on ZimQuote*

Get delivery and hire jobs from ZimQuote customers. We find the customer, they pay ZimQuote, and we send the job to you.

🪪 Every truck is checked: a photo of the truck with its number plate, and your National ID.
💳 ${money(TRUCK_PLANS.monthly.price)}/month or ${money(TRUCK_PLANS.annual.price)}/year.

*1/5 - Your full name, as on your National ID?*
_e.g. Tafara Moyo_

_Type *cancel* to stop._`);
}

async function _stepText(from, st, raw) {
  const t = oneLine(raw);
  const d = st.d || {};
  if (st.s === "name") {
    if (t.length < 4 || !/\s/.test(t) || /\d/.test(t)) return _say(from, "Please type your *full name* as on your ID (name and surname), e.g. *Tafara Moyo*.");
    await _setState(from, { s: "city", d: { ...d, name: titleCase(t).slice(0, 60) } });
    return _pick(from, `👍 Thanks ${titleCase(t).split(" ")[0]}!\n\n*2/5 - Which town is your truck based in?*\nTap one, or type it.`,
      [...CITIES.map(c => R(`trk_city_${c.toLowerCase()}`, `📍 ${c}`)), R("trk_city_other", "✍️ Other town", "Type it")]);
  }
  if (st.s === "city") return _setCity(from, st, t);
  if (st.s === "veh") return _setVehicle(from, st, vehicleFromText(t) || "", t);
  if (st.s === "reg") {
    const m = t.match(/^([A-Za-z]{2,4}\s*-?\s*\d{3,5}(?:\s*[A-Za-z]{0,2})?)\b[\s,;-]*(.*)$/);
    const reg = (m ? m[1] : t.split(/[,;]/)[0]).toUpperCase().replace(/\s*-\s*/g, " ").replace(/\s+/g, " ").trim().slice(0, 16);
    if (reg.replace(/\s/g, "").length < 4) return _say(from, "Please type the *number plate*, e.g. *AEX 1234, Isuzu NPR*.");
    const makeModel = cut(oneLine(m ? m[2] : t.split(/[,;]/).slice(1).join(" ")), 60);
    return _saveDraft(from, { ...d, regNumber: reg, makeModel });
  }
  if (st.s === "ptruck" || st.s === "pid") {
    return _ask(from, st.s === "ptruck" ? "📸 Please send a *photo* of the truck with the number plate showing (not text)." : "🪪 Please send a *photo* of your National ID (not text).",
      [B("trk_later", "⏭ Later")]);
  }
  await _setState(from, null);
  return false;
}

async function _setCity(from, st, raw) {
  const c = titleCase(oneLine(raw)).slice(0, 40);
  if (c.length < 3) return _say(from, "Please type your town, e.g. *Harare*.");
  await _setState(from, { s: "veh", d: { ...(st.d || {}), city: c } });
  return _pick(from, `📍 *${c}*\n\n*3/5 - What size is your truck?*\nTap one, or type it (e.g. _5 ton_).`,
    VEHICLES.map(v => R(`trk_veh_${v.code}`, `${v.icon} ${v.label}`, v.desc)));
}
async function _setVehicle(from, st, code, typed = "") {
  const d = { ...(st.d || {}), vehicle: vehicleBy(code) ? code : "", vehicleText: vehicleBy(code) ? "" : cut(oneLine(typed), 60) };
  if (!d.vehicle && !d.vehicleText) return _say(from, "Please tap a size, or type it, e.g. *5 ton*.");
  await _setState(from, { s: "reg", d });
  return _say(from, `${vehicleLabel(d.vehicle || d.vehicleText)} ✅\n\n*4/5 - Number plate and make?*\n_e.g. AEX 1234, Isuzu NPR_`);
}

async function _saveDraft(from, d) {
  const phone = intl(from);
  let o;
  try {
    o = await TruckOwner.findOneAndUpdate({ phone }, {
      $set: { name: d.name || "", city: d.city || "", vehicle: d.vehicle || "", vehicleText: d.vehicleText || "",
              regNumber: d.regNumber || "", makeModel: d.makeModel || "", lastSeenAt: new Date() },
      $setOnInsert: { phone, status: "draft", source: "whatsapp" }
    }, { upsert: true, new: true }).lean();
  } catch (e) {
    console.error("[TRUCKS] save:", e.message);
    await _setState(from, null);
    return _say(from, "❌ We couldn't save your details. Please try again, or type *menu*.");
  }
  _activity(`🚚 Truck sign-up started: ${o.name}`, `${ownerVehicle(o)} · ${o.regNumber} · ${o.city}`, o);
  return askTruckPhoto(from, o, true);
}

export async function askTruckPhoto(from, o, signup = false) {
  await _setState(from, { s: "ptruck", id: String(o._id), signup });
  return _ask(from,
`${signup ? "✅ *Details saved!*\n\n*5/5 - Photos*\n" : "📸 *Truck photos*\n"}Send a clear photo of the *truck with the number plate showing* - *${o.regNumber || "your plate"}*.

🔒 Only the ZimQuote team sees your photos and ID.`,
    [B("trk_later", "⏭ Later")]);
}
async function _askIdPhoto(from, o) {
  await _setState(from, { s: "pid", id: String(o._id), lastTruckAt: Date.now() });
  return _ask(from, `✅ Truck photo received.\n\n🪪 Now a photo of your *National ID* (front).\nThe name must match: *${o.name || "your name"}*`,
    [B("trk_later", "⏭ Later")]);
}

/** Webhook: is this number in a truck step that expects a photo? */
export async function truckAwaitingMedia(from) {
  const st = await _getState(from);
  return !!(st && ["ptruck", "pid", "extra"].includes(st.s));
}

const _extraTimers = new Map();
/** A photo / PDF arrived while truckAwaitingMedia() is true. */
export async function handleTruckMedia({ from, data, mime = "", filename = "" }) {
  const st = await _getState(from);
  if (!st || !["ptruck", "pid", "extra"].includes(st.s)) return false;
  const o = await getOwner(from);
  if (!o) { await _setState(from, null); return false; }
  const m = String(mime || "").split(";")[0].trim().toLowerCase();
  const ext = FILE_EXT[m];
  if (!ext) { await _say(from, "⚠️ Please send a *photo* (JPG / PNG), or a PDF of your ID."); return true; }
  if (!data || !data.length) { await _say(from, "❌ We couldn't read that file - please send it again."); return true; }
  if (data.length > MAX_BYTES) { await _say(from, "⚠️ That file is too big (16 MB max). Please send a smaller photo."); return true; }
  if ((o.files || []).length >= MAX_FILES) { await _say(from, "✅ We have enough photos, thank you."); await _setState(from, null); return true; }

  // Two truck photos sent together: the second must not be taken as the ID.
  let kind = st.s === "ptruck" ? "truck" : st.s === "pid" ? "id" : "extra";
  if (kind === "id" && st.lastTruckAt && Date.now() - Number(st.lastTruckAt) < 8000 && m.startsWith("image/")) kind = "truck";
  const name = `trk-${digits(o.phone).slice(-6)}-${kind}-${Date.now().toString(36)}${crypto.randomBytes(2).toString("hex")}.${ext}`;
  try {
    await fs.promises.mkdir(TRUCK_DIR, { recursive: true });
    await fs.promises.writeFile(path.join(TRUCK_DIR, name), data);
  } catch (e) {
    console.error("[TRUCKS] save file:", e.message);
    await _say(from, "❌ We couldn't save that photo - please send it again.");
    return true;
  }
  await TruckOwner.updateOne({ _id: o._id }, { $push: { files: { kind, name, mime: m, size: data.length, at: new Date() } }, $set: { lastSeenAt: new Date() } });
  _forwardToAdmins(o, { name, mime: m, kind }, data).catch(() => {});

  if (st.s === "ptruck") return _askIdPhoto(from, o);
  if (st.s === "pid" && kind === "truck") { await _setState(from, { ...st, lastTruckAt: Date.now() }); return true; }
  if (st.s === "pid") return _finishPhotos(from, o);
  // extra photos after sign-up: one short reply per burst
  clearTimeout(_extraTimers.get(o.phone));
  _extraTimers.set(o.phone, setTimeout(() => { _extraTimers.delete(o.phone); _say(from, "📷 Added to your truck profile. Thank you!"); }, 4000));
  return true;
}

async function _forwardToAdmins(o, f, data) {
  let mid = null;
  for (const a of await adminPhones()) {
    if (!(await inWindow(a))) continue;
    try {
      if (!mid) mid = await metaUpload(data, f.mime, f.name);
      if (!mid) return;
      await sendMediaId(a, { image: f.mime.startsWith("image/"), id: mid, filename: f.name,
        caption: `🚚 ${o.name || local(o.phone)} · ${f.kind === "id" ? "🪪 National ID" : f.kind === "truck" ? "truck photo" : "extra photo"} · ${o.regNumber || ""}` });
    } catch (e) { console.warn(`[TRUCKS] forward → ${a}: ${e?.response?.data?.error?.message || e.message}`); }
  }
}

async function _finishPhotos(from, o0) {
  const o = await TruckOwner.findOneAndUpdate(
    { _id: o0._id, status: { $in: ["draft", "rejected"] } },
    { $set: { status: "pending", rejectReason: "" } }, { new: true }).lean() || await getOwner(from);
  await _setState(from, { s: "extra", id: String(o._id), ttl: 5 });
  _activity(`🚚 Truck to approve: ${o.name}`, `${ownerVehicle(o)} · ${o.regNumber} · ${o.city}`, o);
  await toAdmins(
`🚚 *Truck to approve* - ${o.name}
📞 ${local(o.phone)} · 📍 ${o.city}
${ownerVehicle(o)} · *${o.regNumber}*${o.makeModel ? " · " + o.makeModel : ""}
📸 ${(o.files || []).length} photo(s) in
${isPaid(o) ? "💳 Paid" : "💳 Not paid yet"}

✅ Approve: ${SITE()}/zq-admin/trucks/${o._id}`, null, "Truck owner",
    `Truck to approve: ${o.name}, ${o.regNumber}, ${o.city}. Open Trucks in the admin.`);
  if (isPaid(o)) {
    return _ask(from, "✅ *Photos received!* Our team checks them - usually the same day. We'll message you here when you're approved.",
      [B("trk_menu", "🚚 My Truck"), B("main_menu_back", "🏠 Main Menu")]);
  }
  return _planCard(from, o, "✅ *Photos received!* Our team checks them - usually the same day.\n\nActivate now so you're ready for jobs the moment you're approved 👇");
}

// ═════════════════════════════════════════════════════════════════════════════
// OWNER MENU
// ═════════════════════════════════════════════════════════════════════════════
export async function showOwnerMenu(from, o = null) {
  o = o || await getOwner(from);
  if (!o) return startSignup(from);
  await _setState(from, null);
  const photosNeeded = !hasFile(o, "truck") || !hasFile(o, "id") || o.status === "rejected";
  const ready = truckReady(o);
  const soon = isPaid(o) && new Date(o.paidUntil).getTime() - Date.now() < 7 * 86400000;
  const btns = [
    photosNeeded && o.status !== "suspended" ? B("trk_photos", "📸 Send Photos") : null,
    !isPaid(o) ? B("trk_pay", "💳 Activate") : soon ? B("trk_pay", "🔁 Renew") : null,
    B("zqa_new_truck", "🚚 Hire a Truck"),
    B("main_menu_back", "🏠 Main Menu")
  ].filter(Boolean).slice(0, 3);
  return _ask(from,
`🚚 *My Truck* - ${o.name || local(o.phone)}

${ownerVehicle(o)} · *${o.regNumber || "-"}*${o.makeModel ? " · " + o.makeModel : ""}
📍 ${o.city || "-"}
${statusLine(o)}
${payLine(o)}${o.jobsDone ? `\n✅ ${o.jobsDone} job(s) done` : ""}

${ready ? "You're ready ✅ - ZimQuote sends you jobs here on WhatsApp." : o.status === "suspended" ? "" : "Jobs start once you're *approved* and *paid*."}`, btns);
}

// ═════════════════════════════════════════════════════════════════════════════
// PAYMENT  ($10/month or $100/year, EcoCash / OneMoney via Paynow)
// ═════════════════════════════════════════════════════════════════════════════
async function _planCard(from, o, lead = "") {
  await _setState(from, null);
  return _ask(from,
`${lead ? lead + "\n\n" : ""}💳 *Activate your truck listing*
${ownerVehicle(o)} · ${o.regNumber || ""}

📅 ${money(TRUCK_PLANS.monthly.price)} a month, or
📆 ${money(TRUCK_PLANS.annual.price)} a year (save ${money(TRUCK_PLANS.monthly.price * 12 - TRUCK_PLANS.annual.price)})

Pay with EcoCash or OneMoney.`,
    [B("trk_plan_m", `📅 ${money(TRUCK_PLANS.monthly.price)} / month`), B("trk_plan_y", `📆 ${money(TRUCK_PLANS.annual.price)} / year`), B("trk_menu", "Not Now")]);
}
async function _askNumber(from, planKey) {
  const plan = TRUCK_PLANS[planKey];
  const own = ecoNumber(from);
  await _setState(from, { s: "paynum", plan: planKey });
  if (own) {
    return _ask(from, `📱 *Pay ${money(plan.price)} / ${plan.per}*\n\nPay from this number (${own}) or type another EcoCash / OneMoney number.`,
      [B(`trk_same_${planKey === "annual" ? "y" : "m"}`, `📱 Pay ${own}`), B("trk_pay", "⬅ Back")]);
  }
  return _say(from, `📱 *Pay ${money(plan.price)} / ${plan.per}*\n\nType the EcoCash (077 / 078) or OneMoney (071) number to pay from, e.g. *0772123456*.\n_Type *cancel* to stop._`);
}
async function _charge(from, planKey, number) {
  const o = await getOwner(from);
  const plan = TRUCK_PLANS[planKey];
  if (!o || !plan) { await _setState(from, null); return _say(from, "That payment has expired. Type *my truck* to start again."); }
  let client = null;
  try { client = (await import("./paynow.js")).default; } catch (e) { console.error("[TRUCKS] paynow:", e.message); }
  if (!client) return _say(from, "❌ EcoCash payments aren't available right now. Please try again shortly.");
  const ref = `ZQT-${String(o._id).slice(-6).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  const email = process.env.PAYNOW_MERCHANT_EMAIL || process.env.ZQ_PAYNOW_EMAIL || "bmusasa99@gmail.com";
  let resp = null, err = "";
  try {
    const pay = client.createPayment(ref, email);
    pay.add(`ZimQuote truck listing ${plan.key}`, plan.price);
    resp = await client.sendMobile(pay, number, netOf(number));
  } catch (e) { err = e?.message || String(e); console.error("[TRUCKS] sendMobile", err); }
  if (!resp?.success || !resp.pollUrl) {
    await _setState(from, { s: "paynum", plan: planKey });
    return _ask(from, `❌ We couldn't send the ${netName(number)} prompt to ${number}.\n_${cut(resp?.error || err || "No response from the payment service", 160)}_\n\nType another number to try again.`,
      [B("trk_pay", "⬅ Back")]);
  }
  await TruckOwner.updateOne({ _id: o._id }, { $push: { payments: { ref, plan: plan.key, amount: plan.price, number, pollUrl: resp.pollUrl, method: "ecocash", status: "pending", at: new Date() } } });
  await _setState(from, { s: "paywait", ref, plan: planKey });
  _poll(ref, from);
  ensureSweeper();
  return _ask(from, `📲 *Check your phone (${number})*\n\nEnter your ${netName(number)} PIN to pay *${money(plan.price)}* to ZimQuote.`,
    [B("trk_chk", "🔄 Check Payment"), B(`trk_plan_${planKey === "annual" ? "y" : "m"}`, "🔁 Try Again")]);
}

/** Poll Paynow once. "paid" | "pending" | "failed" | "none" */
export async function checkTruckPayment(ref) {
  const o = await TruckOwner.findOne({ "payments.ref": ref }).lean();
  const p = (o?.payments || []).find(x => x.ref === ref);
  if (!p) return "none";
  if (p.status === "paid") return "paid";
  if (p.status === "failed") return "failed";
  if (!p.pollUrl) return "none";
  try {
    const client = (await import("./paynow.js")).default;
    const st = await client.pollTransaction(p.pollUrl);
    const s = String(st?.status || "").toLowerCase();
    if (s === "paid" || s === "awaiting delivery" || s === "delivered") { await markTruckPaid(ref); return "paid"; }
    if (["cancelled", "failed", "disputed"].includes(s)) {
      await TruckOwner.updateOne({ _id: o._id, payments: { $elemMatch: { ref, status: "pending" } } }, { $set: { "payments.$.status": "failed" } });
      return "failed";
    }
  } catch (e) { console.warn("[TRUCKS] poll:", e.message); }
  return "pending";
}

const _polling = new Set();
function _poll(ref, from) {
  if (_polling.has(ref)) return;
  _polling.add(ref);
  let n = 0;
  const iv = setInterval(async () => {
    n++;
    let r = "pending";
    try { r = await checkTruckPayment(ref); } catch (_) {}
    if (r === "pending" && n < 18) return;
    clearInterval(iv); _polling.delete(ref);
    if (r === "failed") { await _setState(from, null); await _ask(from, "❌ The payment didn't go through. No money was taken.", [B("trk_pay", "🔁 Try Again")]); }
    else if (r === "pending") await _ask(from, "⏳ We haven't seen the payment yet. If you entered your PIN, tap *Check Payment* in a minute.", [B("trk_chk", "🔄 Check Payment"), B("trk_pay", "🔁 Try Again")]);
  }, 10000);
  if (iv.unref) iv.unref();
}

/** Payment confirmed (EcoCash) → extend paidUntil, tell the owner + admins. Idempotent. */
export async function markTruckPaid(ref) {
  const o = await TruckOwner.findOneAndUpdate(
    { payments: { $elemMatch: { ref, status: { $ne: "paid" } } } },
    { $set: { "payments.$.status": "paid", "payments.$.paidAt": new Date() } }, { new: true }).lean();
  if (!o) return null;
  const p = o.payments.find(x => x.ref === ref);
  return _extend(o, p.plan, { method: "ecocash", amount: p.amount, ref });
}
/** Admin: paid cash / bank. */
export async function markCashPaid(id, { plan = "monthly", by = "admin" } = {}) {
  const o = await TruckOwner.findById(id).lean();
  if (!o) throw new Error("Truck owner not found");
  const P = TRUCK_PLANS[plan] || TRUCK_PLANS.monthly;
  const ref = `ZQT-CASH-${Date.now().toString(36).toUpperCase()}`;
  await TruckOwner.updateOne({ _id: o._id }, { $push: { payments: { ref, plan: P.key, amount: P.price, method: "cash", status: "paid", by, at: new Date(), paidAt: new Date() } } });
  return _extend(await TruckOwner.findById(o._id).lean(), P.key, { method: "cash", amount: P.price, ref, by });
}
async function _extend(o, planKey, { method, amount, ref, by = "" }) {
  const P = TRUCK_PLANS[planKey] || TRUCK_PLANS.monthly;
  const base = isPaid(o) ? new Date(o.paidUntil).getTime() : Date.now();
  const until = new Date(base + P.days * 86400000);
  const up = await TruckOwner.findOneAndUpdate({ _id: o._id }, { $set: { paidUntil: until, plan: P.key } }, { new: true }).lean();
  const ownerText =
`✅ *Payment received* - ${money(amount)}
🚚 Truck listing active until *${fmtWhen(until).replace(/,.*$/, "")}*

${up.status === "approved" ? "You're ready ✅ - ZimQuote sends you jobs here on WhatsApp." : up.status === "pending" ? "⏳ We're still checking your photos and ID - we'll message you when you're approved." : "📸 Next: send your truck photo and National ID so we can approve you."}`;
  await notifyAny(up.phone, { text: ownerText, buttons: [B("trk_menu", "🚚 My Truck")], ref: "ZimQuote Trucks",
    line: `Payment received ${money(amount)}. Truck listing active until ${fmtWhen(until).replace(/,.*$/, "")}.` });
  _activity(`💳 Truck paid ${money(amount)}: ${up.name}`, `${method}${by ? " by " + by : ""} · until ${fmtWhen(until)}`, up);
  await toAdmins(`💳 *Truck listing paid* - ${money(amount)} (${method})\n🚚 ${up.name} · ${local(up.phone)} · ${up.regNumber}\nActive until ${fmtWhen(until)}\n${up.status === "approved" ? "✅ Approved" : "⚠️ Not approved yet"}: ${SITE()}/zq-admin/trucks/${up._id}`,
    null, "ZimQuote Trucks", `Truck listing paid ${money(amount)} by ${up.name} (${up.regNumber}).`).catch(() => {});
  return up;
}

let _sweeper = null;
export function ensureSweeper() {
  if (_sweeper) return;
  _sweeper = setInterval(sweepTruckPayments, 2 * 60 * 1000);
  if (_sweeper.unref) _sweeper.unref();
}
export async function sweepTruckPayments() {
  try {
    const since = new Date(Date.now() - 6 * 3600 * 1000);
    const list = await TruckOwner.find({ payments: { $elemMatch: { status: "pending", at: { $gte: since } } } }, { payments: 1 }).limit(30).lean();
    for (const o of list) for (const p of o.payments) if (p.status === "pending" && new Date(p.at) >= since) await checkTruckPayment(p.ref).catch(() => {});
  } catch (e) { console.warn("[TRUCKS] sweep:", e.message); }
}
setTimeout(() => { ensureSweeper(); sweepTruckPayments().catch(() => {}); }, 60 * 1000).unref?.();

// ═════════════════════════════════════════════════════════════════════════════
// ADMIN ACTIONS (routes/truckAdmin.js)
// ═════════════════════════════════════════════════════════════════════════════
export async function reviewOwner(id, { action, reason = "", by = "admin" } = {}) {
  const o = await TruckOwner.findById(id).lean();
  if (!o) throw new Error("Truck owner not found");
  if (action === "approve") {
    await TruckOwner.updateOne({ _id: o._id }, { $set: { status: "approved", rejectReason: "", reviewedAt: new Date(), reviewedBy: by } });
    const paid = isPaid(o);
    await notifyAny(o.phone, {
      text: `✅ *Your truck is approved!* 🚚 ${o.regNumber}\n\n${paid ? "You're ready - ZimQuote sends you jobs here on WhatsApp." : `Last step: activate your listing (${money(TRUCK_PLANS.monthly.price)}/month or ${money(TRUCK_PLANS.annual.price)}/year) to start getting jobs.`}`,
      buttons: paid ? [B("trk_menu", "🚚 My Truck")] : [B("trk_pay", "💳 Activate"), B("trk_menu", "🚚 My Truck")],
      ref: "ZimQuote Trucks", line: paid ? `Your truck ${o.regNumber} is approved. Jobs will come here.` : `Your truck ${o.regNumber} is approved. Reply MY TRUCK to activate and start getting jobs.` });
    _activity(`✅ Truck approved: ${o.name}`, `${o.regNumber} by ${by}`, o);
    return "approved";
  }
  if (action === "reject") {
    const why = cut(oneLine(reason) || "Photos not clear", 140);
    await TruckOwner.updateOne({ _id: o._id }, { $set: { status: "rejected", rejectReason: why, reviewedAt: new Date(), reviewedBy: by } });
    await notifyAny(o.phone, {
      text: `⚠️ *Your truck listing was not approved yet*\nReason: ${why}\n\nPlease send new photos - it takes 1 minute.`,
      buttons: [B("trk_photos", "📸 Send Photos"), B("trk_menu", "🚚 My Truck")],
      ref: "ZimQuote Trucks", line: `Truck listing not approved: ${why}. Reply MY TRUCK to send new photos.` });
    return "rejected";
  }
  if (action === "suspend") {
    await TruckOwner.updateOne({ _id: o._id }, { $set: { status: "suspended", reviewedAt: new Date(), reviewedBy: by } });
    await notifyAny(o.phone, { text: "⛔ Your ZimQuote truck listing has been suspended. Please contact ZimQuote support.", ref: "ZimQuote Trucks", line: "Your truck listing has been suspended. Contact ZimQuote support." });
    return "suspended";
  }
  if (action === "reset") {
    await TruckOwner.updateOne({ _id: o._id }, { $set: { status: hasFile(o, "truck") && hasFile(o, "id") ? "pending" : "draft", reviewedAt: new Date(), reviewedBy: by } });
    return "reset";
  }
  throw new Error("Unknown action");
}
/** Send the owner the Activate card (in 24h window) or a one-line template. */
export async function requestPayment(id) {
  const o = await TruckOwner.findById(id).lean();
  if (!o) throw new Error("Truck owner not found");
  if (await inWindow(o.phone)) { await _planCard(o.phone, o); return "buttons"; }
  return notifyAny(o.phone, { text: "Activate your truck listing", ref: "ZimQuote Trucks",
    buttons: [B("trk_pay", "💳 Activate"), B("trk_menu", "🚚 My Truck")],
    line: `Activate your truck listing (${money(TRUCK_PLANS.monthly.price)}/month or ${money(TRUCK_PLANS.annual.price)}/year) to get jobs. Reply MY TRUCK to pay.` });
}
export async function messageOwner(id, text) {
  const o = await TruckOwner.findById(id).lean();
  if (!o) throw new Error("Truck owner not found");
  const t = String(text || "").trim();
  if (!t) throw new Error("Type a message");
  return notifyAny(o.phone, { text: `🚚 *ZimQuote Trucks*\n\n${t}`, buttons: [B("trk_menu", "🚚 My Truck")], ref: "ZimQuote Trucks", line: t });
}

/** Approved + paid trucks for the Jobs Desk "Assign" list (same size first). */
export async function truckPartnerOptions({ vehicle = "", limit = 8 } = {}) {
  const rows = await TruckOwner.find({ status: "approved", paidUntil: { $gt: new Date() } })
    .sort({ jobsDone: -1, updatedAt: -1 }).limit(60).lean().catch(() => []);
  rows.sort((a, b) => (b.vehicle === vehicle) - (a.vehicle === vehicle));
  return rows.slice(0, limit).map(o => ({
    name: cut(`${o.name || local(o.phone)} (${o.regNumber || "truck"})`, 60), phone: intl(o.phone), supplierId: o._id, source: "truck",
    area: [vehicleBy(o.vehicle)?.label || o.vehicleText, o.city].filter(Boolean).join(" · ")
  }));
}
export async function noteJobDone(ownerId) {
  if (isId(ownerId)) await TruckOwner.updateOne({ _id: ownerId }, { $inc: { jobsDone: 1 } }).catch(() => {});
}

/** Admin "Register truck" (phone call / walk-in). */
export async function adminCreateOwner({ phone, name, city, vehicle, regNumber, makeModel = "", by = "admin" }) {
  const p = intl(phone);
  if (p.length < 11 || p.length > 13) throw new Error("Enter the owner's WhatsApp number, e.g. 0771234567");
  if (oneLine(name).length < 3) throw new Error("Enter the owner's full name");
  if (oneLine(regNumber).length < 4) throw new Error("Enter the number plate");
  if (await TruckOwner.exists({ phone: p })) throw new Error(`${local(p)} is already listed`);
  const o = await TruckOwner.create({
    phone: p, name: titleCase(oneLine(name)).slice(0, 60), city: titleCase(oneLine(city || "Harare")).slice(0, 40),
    vehicle: vehicleBy(vehicle) ? vehicle : "", vehicleText: vehicleBy(vehicle) ? "" : cut(oneLine(vehicle), 60),
    regNumber: oneLine(regNumber).toUpperCase().slice(0, 16), makeModel: cut(oneLine(makeModel), 60),
    status: "draft", source: "admin", adminNote: `Registered by ${by}`
  });
  return o.toObject();
}

// ═════════════════════════════════════════════════════════════════════════════
// ENGINE ENTRY
// ═════════════════════════════════════════════════════════════════════════════
const JOIN_RE = /^(?:zq:truckowner|list\s+(?:my|a)\s+(?:truck|van|lorry)|register\s+(?:my\s+|a\s+)?(?:truck|van|lorry)|truck\s+(?:owner|driver)s?|i\s+(?:have|own)\s+a\s+(?:truck|van|lorry)|join\s+as\s+(?:a\s+)?truck(?:\s+(?:owner|driver))?|become\s+a\s+truck\s+(?:owner|driver)|list\s+truck)[\s!.]*$/i;
const MENU_RE = /^(my truck|truck menu|my lorry|my van listing)[\s!.]*$/i;
const OWNER_WORD_RE = /^(trucks?|lorry|lorries|truck hire)[\s!.]*$/i;

export async function handleTruckMessage({ from, action }) {
  const raw = typeof action === "string" ? action.trim() : "";
  if (!raw || raw.startsWith("__")) return false;
  const lower = raw.toLowerCase();
  try {
    if (lower.startsWith("trk_")) return (await _route(from, lower)) !== false;
    const st = await _getState(from);
    if (_isButton(raw)) {                       // another button: leave our steps
      if (st) await _setState(from, null);
      return false;
    }
    if (st) {
      if (_escape.test(raw)) {
        await _setState(from, null);
        if (/^(cancel|stop|exit|quit)$/i.test(raw)) { await _ask(from, "👍 Stopped. Type *list my truck* any time to continue.", [B("main_menu_back", "🏠 Main Menu")]); return true; }
        return false;
      }
      if (st.s === "paynum") {
        const num = ecoNumber(raw);
        if (!num) { await _say(from, "Please type a valid *EcoCash* (077 / 078) or *OneMoney* (071) number, e.g. *0772123456* - or *cancel*."); return true; }
        await _charge(from, st.plan, num);
        return true;
      }
      if (st.s === "paywait") {
        if (/^(paid|done|i paid|check|status|ok|okay)$/i.test(raw)) { await _route(from, "trk_chk"); return true; }
        await _setState(from, null);
      } else if (st.s === "extra") {
        await _setState(from, null);
      } else if (["name", "city", "veh", "reg", "ptruck", "pid"].includes(st.s)) {
        if ((await _stepText(from, st, raw)) !== false) return true;
      }
    }
    if (JOIN_RE.test(raw)) { await startSignup(from); return true; }
    if (MENU_RE.test(raw)) { const o = await getOwner(from); await (o ? showOwnerMenu(from, o) : startSignup(from)); return true; }
    if (OWNER_WORD_RE.test(raw)) {
      const o = await getOwner(from);
      if (o) { await showOwnerMenu(from, o); return true; }
    }
  } catch (e) {
    console.error("[TRUCKS]", e.message);
    await _say(from, "⚠️ Something went wrong - please try again, or type *menu*.");
    return true;
  }
  return false;
}

async function _route(from, a) {
  const st = await _getState(from);
  if (a === "trk_join") return startSignup(from);
  if (a === "trk_menu") return showOwnerMenu(from);
  if (a === "trk_later") {
    await _setState(from, null);
    const o = await getOwner(from);
    await _say(from, "👌 No problem. Type *my truck* any time to send your photos.\n\n⚠️ You'll only get jobs once your truck and ID are checked.");
    return o && !isPaid(o) ? _planCard(from, o) : showOwnerMenu(from, o);
  }
  if (a === "trk_photos") {
    const o = await getOwner(from);
    if (!o) return startSignup(from);
    if (o.status === "approved") return _ask(from, "✅ Your truck is already approved. Send more photos any time - just tap below.", [B("trk_more", "📸 Add Photos"), B("trk_menu", "🚚 My Truck")]);
    return askTruckPhoto(from, o);
  }
  if (a === "trk_more") {
    const o = await getOwner(from);
    if (!o) return startSignup(from);
    await _setState(from, { s: "extra", id: String(o._id), ttl: 10 });
    return _say(from, "📸 Send the photos now.");
  }
  let m = a.match(/^trk_city_([a-z -]+)$/);
  if (m) {
    if (!st || st.s !== "city") return startSignup(from);
    if (m[1] === "other") return _say(from, "✍️ Type your town, e.g. *Marondera*.");
    return _setCity(from, st, m[1]);
  }
  m = a.match(/^trk_veh_([a-z0-9]+)$/);
  if (m) {
    if (!st || st.s !== "veh") return startSignup(from);
    return _setVehicle(from, st, m[1]);
  }
  if (a === "trk_pay") {
    const o = await getOwner(from);
    if (!o) return startSignup(from);
    if (o.status === "suspended") return _say(from, "⛔ Your truck listing is suspended. Please contact ZimQuote support.");
    return _planCard(from, o);
  }
  m = a.match(/^trk_plan_([my])$/);
  if (m) return _askNumber(from, m[1] === "y" ? "annual" : "monthly");
  m = a.match(/^trk_same_([my])$/);
  if (m) {
    const own = ecoNumber(from);
    if (!own) return _askNumber(from, m[1] === "y" ? "annual" : "monthly");
    return _charge(from, m[1] === "y" ? "annual" : "monthly", own);
  }
  if (a === "trk_chk") {
    const o = await getOwner(from);
    const ref = st?.ref || [...(o?.payments || [])].reverse().find(p => p.status === "pending")?.ref;
    if (!ref) return o && isPaid(o) ? showOwnerMenu(from, o) : _say(from, "No payment waiting. Tap *Activate* to pay.");
    const r = await checkTruckPayment(ref);
    if (r === "paid") return true;                    // _extend already messaged them
    if (r === "failed") { await _setState(from, null); return _ask(from, "❌ The payment didn't go through. No money was taken.", [B("trk_pay", "🔁 Try Again")]); }
    return _ask(from, "⏳ Not through yet. Enter your PIN on the prompt, then tap *Check Payment* again.", [B("trk_chk", "🔄 Check Payment"), B("trk_pay", "🔁 Try Again")]);
  }
  return false;
}

export default {
  handleTruckMessage, truckAwaitingMedia, handleTruckMedia, startSignup, showOwnerMenu, getOwner, truckReady,
  reviewOwner, markCashPaid, requestPayment, messageOwner, truckPartnerOptions, noteJobDone, adminCreateOwner,
  checkTruckPayment, markTruckPaid, sweepTruckPayments, TRUCK_DIR, truckFilePath
};
