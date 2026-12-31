// services/partnerJobs.js
// ═════════════════════════════════════════════════════════════════════════════
// PARTNER JOB DESKS - 🚚 Trucks Job Desk · 🏍️ Bikers Job Desk
// ─────────────────────────────────────────────────────────────────────────────
// The admin sends a job (from the Jobs Desk, a Quote Desk request, an Inbox
// chat, a search log, or typed in) to truck owners / riders - ALL of them if
// wanted: approved or not, paid or not. Each one gets the same card:
//
//   inside 24h  → buttons card   (💵 Set Price · ❌ Not Available)
//   outside 24h → zq_job_card template (same text, same 2 buttons)
//
// The customer's number is hidden unless the admin chooses (per job):
//   showPhone "none" (default) | "ready" (approved + paid only) | "all"
//
// 💵 Set Price
//   • approved + paid  → "type your price" → admin gets it (zq_partner_reply_card)
//   • not approved / not paid → 🔒 Activate card (the existing truck / rider
//     plan + EcoCash flow) and the admins are told who tried; a following
//     Activate tap is reported too.
// The admin messages partners from the desk (zq_job_update_card outside 24h:
// 📋 View Job · 💬 Reply), with an optional 💵 Set Price button or a 💳 Pay
// request (the Inbox pay flow), and picks a partner. Partner replies show on the
// desk AND in the 💬 Inbox.
//
// Storage: collection zq_partner_jobs (no model file needed).
// Engine:  chatbotEngine calls handlePartnerJobMessage({ from, action }) early.
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";
import { sendText, sendButtons } from "./metaSender.js";

const col = () => mongoose.connection.collection("zq_partner_jobs");
const OID = (id) => new mongoose.Types.ObjectId(String(id));
export const isId = (s) => /^[a-f0-9]{24}$/i.test(String(s || ""));
const cut = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const oneLine = (s) => String(s ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
const B = (id, title) => ({ id: String(id).slice(0, 200), title: cut(title, 20) });
export function intl(p) {
  let d = String(p || "").replace(/\D+/g, "");
  if (d.startsWith("0") && d.length === 10) d = "263" + d.slice(1);
  if (d.length === 9 && /^7/.test(d)) d = "263" + d;
  return d;
}
export function local(p) { const d = intl(p); return d.startsWith("263") && d.length === 12 ? `0${d.slice(3, 6)} ${d.slice(6, 9)} ${d.slice(9)}` : (d ? "+" + d : ""); }
export function maskNo(p) { const d = intl(p); return d.startsWith("263") && d.length === 12 ? `0${d.slice(3, 5)} XXX XX${d.slice(-2)}` : "XXX XXX"; }
const variants = (p) => { const d = intl(p); return d ? [...new Set([d, "+" + d, d.startsWith("263") ? "0" + d.slice(3) : d])] : []; };
export const money = (n) => `$${Number(n || 0).toFixed(2)}`;
export function fmtWhen(d) {
  return d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" }) : "-";
}
export const KIND = {
  truck: { icon: "🚚", label: "Trucks", one: "truck owner", desk: "Trucks Job Desk" },
  biker: { icon: "🏍️", label: "Bikers", one: "rider", desk: "Bikers Job Desk" }
};
export const SHOW = { none: "Hidden from everyone", ready: "Shown to approved + paid only", all: "Shown to everyone" };
const SITE = () => String(process.env.ZQ_ADMIN_URL || process.env.SITE_URL || process.env.BASE_URL || "https://cripfcnt.com").replace(/\/+$/, "");
const TPL_JOB = () => process.env.ZQ_JOB_CARD_TEMPLATE || "zq_job_card";
const TPL_UPDATE = () => process.env.ZQ_JOB_UPDATE_TEMPLATE || "zq_job_update_card";
const TPL_REPLY = () => process.env.ZQ_PARTNER_REPLY_TEMPLATE || "zq_partner_reply_card";

// ── Helpers from the existing modules (all optional-safe) ────────────────────
async function _AD() { return import("./assuredDesk.js"); }
async function inWindow(p) { try { return await (await _AD()).inWindow(p); } catch (_) { return false; } }
async function adminPhones() { try { return await (await _AD()).adminPhones(); } catch (_) { return ["263771446827", "263789901058"]; } }
async function isAdminPhone(p) { return (await adminPhones()).includes(intl(p)); }
async function notifyAny(to, o) { try { return await (await _AD()).notifyAny(to, o); } catch (_) { return "failed"; } }
async function sendFirst(to, attempts) {
  try { return await (await import("./zqLeadAlerts.js")).sendFirst(to, attempts); }
  catch (e) { return { ok: false, name: "", error: e.message }; }
}
async function _say(to, text) {
  try { await sendText(to, String(text).slice(0, 4000)); return true; } catch (e) { console.warn(`[PARTNER JOBS] text → ${to}: ${e?.response?.data?.error?.message || e.message}`); return false; }
}
async function _ask(to, text, buttons) {
  try { await sendButtons(to, { text: String(text).slice(0, 1020), buttons: buttons.filter(Boolean).slice(0, 3).map(b => B(b.id, b.title)) }); return true; }
  catch (e) { console.warn(`[PARTNER JOBS] buttons → ${to}: ${e?.response?.data?.error?.message || e.message}`); return _say(to, text); }
}
function _activity(title, detail, phone, link = "", kind = "partner_job") {
  import("./adminActivity.js").then(m => m.adminActivity({
    type: "biker", kind, phone: intl(phone) || "263000000000", title, detail,
    subject: `${kind}|${phone}|${title}`, link: link || "/zq-admin/partner-desk"
  })).catch(() => {});
}
// Show a partner message in the 💬 Inbox thread too
async function _inbox(phone, dir, text, by = "") {
  try {
    const p = intl(phone), at = new Date();
    const c = mongoose.connection;
    await c.collection("zq_inbox").insertOne({ phone: p, dir, text: String(text).slice(0, 3000), kind: "partner", at, by });
    await c.collection("zq_inbox_threads").updateOne({ _id: p }, {
      $set: { lastAt: at, lastText: cut(oneLine(text), 120), lastDir: dir, lastKind: "partner", ...(dir === "in" ? { lastInAt: at } : {}) },
      ...(dir === "in" ? { $inc: { unread: 1 } } : {})
    }, { upsert: true });
  } catch (_) {}
}
async function _US() { return (await import("../models/userSession.js")).default; }
async function _getSt(from) {
  try { const s = await (await _US()).findOne({ phone: intl(from) }, { "tempData.pjob": 1 }).lean(); const st = s?.tempData?.pjob; return st && Date.now() - new Date(st.at).getTime() < 3 * 3600 * 1000 ? st : null; }
  catch (_) { return null; }
}
async function _setSt(from, val) {
  try {
    const US = await _US();
    if (val == null) await US.updateOne({ phone: intl(from) }, { $unset: { "tempData.pjob": "" } });
    else await US.updateOne({ phone: intl(from) }, { $set: { "tempData.pjob": { ...val, at: new Date() } } }, { upsert: true });
  } catch (_) {}
}

// ═════════════════════════════════════════════════════════════════════════════
// PARTNERS
// ═════════════════════════════════════════════════════════════════════════════
/** Who is this number as a partner? → { type, id, name, phone, ready, why, city, vehicle } | null */
export async function partnerFor(phone, kindHint = "") {
  const v = variants(phone);
  if (!v.length) return null;
  if (kindHint !== "biker") {
    try {
      const TO = (await import("../models/truckOwner.js")).default;
      const o = await TO.findOne({ phone: { $in: v } }).lean();
      if (o) {
        const paid = !!(o.paidUntil && new Date(o.paidUntil).getTime() > Date.now());
        const ready = o.status === "approved" && paid;
        const why = ready ? "" : o.status === "suspended" ? "suspended" : o.status !== "approved" && !paid ? "not approved, not paid" : o.status !== "approved" ? "not approved yet" : "not paid";
        return { type: "truck", id: String(o._id), name: `${o.name || local(o.phone)}${o.regNumber ? " · " + o.regNumber : ""}`, phone: intl(o.phone),
          ready, why, paid, approved: o.status === "approved", status: o.status, city: o.city || "", vehicle: o.vehicle || o.vehicleText || "",
          photos: (o.files || []).length };
      }
    } catch (_) {}
  }
  if (kindHint !== "truck") {
    try {
      const SP = (await import("../models/supplierProfile.js")).default;
      const r = await SP.findOne({ phone: { $in: v }, profileType: "biker" }).lean();
      if (r) {
        const verified = r?.riderKyc?.status === "approved" || !!r?.bike?.verifiedAt;
        let needVerified = true;
        try { const BD = await import("./bikerDispatch.js"); needVerified = !!BD.BIKER_CONFIG?.REQUIRE_VERIFIED; } catch (_) {}
        const ready = r.active === true && r.suspended !== true && (!needVerified || verified);
        const why = ready ? "" : r.suspended ? "suspended" : !r.active && !verified ? "not paid, ID not approved" : !r.active ? "not paid" : "ID not approved";
        return { type: "biker", id: String(r._id), name: r.riderDisplayName || r.businessName || local(r.phone), phone: intl(r.phone),
          ready, why, paid: r.active === true, approved: verified, status: r.suspended ? "suspended" : verified ? "approved" : (r.riderKyc?.status || "none"),
          city: r.location?.city || r.city || "", vehicle: r.bike?.plate || "" };
      }
    } catch (_) {}
  }
  return null;
}

/** Partners of one kind for the desk picker. scope: all | ready | notready */
export async function listPartners(kind, { scope = "all", city = "", vehicle = "", q = "", limit = 400 } = {}) {
  const rx = q ? new RegExp(String(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
  const cityRx = city ? new RegExp(String(city).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
  const out = [];
  if (kind === "truck") {
    const TO = (await import("../models/truckOwner.js")).default;
    const f = { status: { $ne: "suspended" } };
    if (cityRx) f.city = cityRx;
    if (vehicle) f.vehicle = vehicle;
    if (rx) f.$or = [{ name: rx }, { regNumber: rx }, { phone: rx }, { company: rx }];
    const rows = await TO.find(f).sort({ status: 1, paidUntil: -1 }).limit(limit).lean().catch(() => []);
    for (const o of rows) {
      const paid = !!(o.paidUntil && new Date(o.paidUntil).getTime() > Date.now());
      const ready = o.status === "approved" && paid;
      out.push({ type: "truck", id: String(o._id), phone: intl(o.phone), name: `${o.name || local(o.phone)}${o.regNumber ? " · " + o.regNumber : ""}`,
        ready, paid, approved: o.status === "approved", status: o.status, city: o.city || "", vehicle: o.vehicle || o.vehicleText || "" });
    }
  } else {
    const SP = (await import("../models/supplierProfile.js")).default;
    const f = { profileType: "biker", suspended: { $ne: true } };
    if (cityRx) f.$and = [{ $or: [{ "location.city": cityRx }, { city: cityRx }] }];
    if (rx) f.$or = [{ businessName: rx }, { riderDisplayName: rx }, { phone: rx }];
    const rows = await SP.find(f).sort({ active: -1, updatedAt: -1 }).limit(limit).lean().catch(() => []);
    let needVerified = true;
    try { needVerified = !!(await import("./bikerDispatch.js")).BIKER_CONFIG?.REQUIRE_VERIFIED; } catch (_) {}
    for (const r of rows) {
      const verified = r?.riderKyc?.status === "approved" || !!r?.bike?.verifiedAt;
      const ready = r.active === true && (!needVerified || verified);
      out.push({ type: "biker", id: String(r._id), phone: intl(r.phone), name: r.riderDisplayName || r.businessName || local(r.phone),
        ready, paid: r.active === true, approved: verified, status: verified ? "approved" : (r.riderKyc?.status || "none"), city: r.location?.city || r.city || "", vehicle: r.bike?.plate || "" });
    }
  }
  const list = out.filter(p => p.phone && p.phone.length >= 11);
  return scope === "ready" ? list.filter(p => p.ready) : scope === "notready" ? list.filter(p => !p.ready) : list;
}

// ═════════════════════════════════════════════════════════════════════════════
// JOBS
// ═════════════════════════════════════════════════════════════════════════════
const _ref = (id) => "PJ-" + String(id).slice(-5).toUpperCase();
export async function getJob(id) { return isId(id) ? col().findOne({ _id: OID(id) }) : null; }

/** Prefill a new job from where the admin clicked "Send to … desk". src = aj:<id> | qr:<id> | bj:<id> | inbox:<phone> | sl:<phone> */
export async function prefillFrom(src = "") {
  const [k, v] = String(src || "").split(/:(.+)/);
  const out = { title: "", pickup: "", dropoff: "", details: "", when: "", customerPhone: "", customerName: "", vehicle: "", source: { kind: k || "manual", id: v || "" }, jobId: "" };
  try {
    if (k === "aj" && isId(v)) {
      const j = await (await import("../models/assuredJob.js")).default.findById(v).lean();
      if (j) Object.assign(out, { title: cut(oneLine(j.details || ""), 90), pickup: j.pickup || j.area || "", dropoff: j.dropoff || "", details: j.details || "",
        customerPhone: j.customerPhone || "", customerName: j.customerName || "", vehicle: j.vehicle || "", jobId: String(j._id), ref: j.ref });
    } else if (k === "qr" && isId(v)) {
      const r = await (await import("../models/quoteRequest.js")).default.findById(v).lean();
      if (r) {
        const items = (r.items || []).map(i => `${i.name}${i.qty > 1 ? " x" + i.qty : ""}${i.unit ? " " + i.unit : ""}`).join(", ");
        Object.assign(out, { title: cut(oneLine(items || r.text || ""), 90), details: [r.text, items].filter(Boolean).join("\n"), pickup: [r.area, r.city].filter(Boolean).join(", "),
          customerPhone: r.customerPhone || "", customerName: r.customerName || "", ref: r.ref });
      }
    } else if (k === "bj" && isId(v)) {
      const j = await (await import("../models/bikerJob.js")).default.findById(v).lean();
      if (j) Object.assign(out, { title: cut(oneLine(j.task || "Delivery"), 90), pickup: j.pickup || "", dropoff: j.dropoff || "", when: j.when || "", details: j.task || "",
        customerPhone: j.customerPhone || "", customerName: j.customerName || "", ref: j.reference });
    } else if (k === "inbox" || k === "sl") {
      const p = intl(v);
      let texts = [];
      if (k === "inbox") {
        texts = (await mongoose.connection.collection("zq_inbox").find({ phone: p, dir: "in" }).sort({ at: -1 }).limit(6).toArray().catch(() => []))
          .filter(m => m.text && !m.media && !/^(👆|💬) Tapped/.test(m.text)).map(m => m.text).reverse();
      } else {
        texts = (await mongoose.connection.collection("searchcommandlogs").find({ phone: p }).sort({ createdAt: -1 }).limit(6).toArray().catch(() => []))
          .map(l => l.rawText).filter(Boolean).reverse();
      }
      const all = texts.join("\n").slice(0, 1200);
      let route = { pickup: "", dropoff: "" };
      try { const { parseWhatWhere } = await import("./bikerPlaces.js"); const line = texts.find(t => /\bto\b|→|->/i.test(t)) || ""; const r = parseWhatWhere(line); route = { pickup: r.pickup || "", dropoff: r.dropoff || "" }; } catch (_) {}
      Object.assign(out, { title: cut(oneLine(texts[texts.length - 1] || ""), 90), details: all, ...route, customerPhone: p });
    }
  } catch (e) { console.warn("[PARTNER JOBS] prefill:", e.message); }
  return out;
}

export async function createJob({ kind, title, pickup = "", dropoff = "", details = "", when = "", vehicle = "", customerPhone = "", customerName = "",
  showPhone = "none", source = { kind: "manual", id: "" }, jobId = "", by = "admin" } = {}) {
  if (!KIND[kind]) throw new Error("Choose trucks or bikers");
  const t = oneLine(title) || cut(oneLine(details), 90);
  if (t.length < 3) throw new Error("Type what the job is");
  const doc = {
    kind, title: cut(t, 140), pickup: cut(oneLine(pickup), 120), dropoff: cut(oneLine(dropoff), 120), details: String(details || "").slice(0, 2000),
    when: cut(oneLine(when), 60), vehicle: cut(oneLine(vehicle), 40), customerPhone: intl(customerPhone), customerName: cut(oneLine(customerName), 80),
    showPhone: SHOW[showPhone] ? showPhone : "none", source: { kind: String(source?.kind || "manual"), id: String(source?.id || "") },
    jobId: isId(jobId) ? String(jobId) : "", status: "open", targets: [], messages: [], createdAt: new Date(), createdBy: by, updatedAt: new Date()
  };
  const r = await col().insertOne(doc);
  const ref = _ref(r.insertedId);
  await col().updateOne({ _id: r.insertedId }, { $set: { ref } });
  return { ...doc, _id: r.insertedId, ref };
}

const _route = (j) => [j.pickup, j.dropoff].filter(Boolean).join(" → ");
function _shows(j, p) { return !!j.customerPhone && (j.showPhone === "all" || (j.showPhone === "ready" && p.ready)); }
function _cardText(j, p) {
  return `${KIND[j.kind]?.icon || "🛵"} *New job request on ZimQuote*\n\n` +
    `📋 ${j.title}${j.vehicle ? ` · ${j.vehicle}` : ""}\n` +
    `📍 From: ${j.pickup || "-"}\n🏁 To: ${j.dropoff || "-"}\n🔖 Ref: ${j.ref}\n📅 ${j.when || fmtWhen(j.createdAt)}\n` +
    (_shows(j, p) ? `📞 Customer: ${j.customerName ? j.customerName + " · " : ""}${local(j.customerPhone)}\n` : "") +
    `\nTap *Set Price* to send your price for this job.`;
}

/** Send the job card to these partners (phones). → { sent, failed, results } */
export async function sendJob(id, phones = [], { by = "admin" } = {}) {
  const j = await getJob(id);
  if (!j) throw new Error("Job not found");
  const done = new Set((j.targets || []).map(t => t.phone));
  const results = [];
  for (const ph of [...new Set(phones.map(intl).filter(x => x.length >= 11))]) {
    const p = (await partnerFor(ph, j.kind)) || { type: j.kind, phone: ph, name: local(ph), ready: false, why: "not registered" };
    const btns = [B(`pjob_price_${j._id}`, "💵 Set Price"), B(`pjob_na_${j._id}`, "❌ Not Available")];
    let via = "", error = "";
    if (await inWindow(ph)) { if (await _ask(ph, _cardText(j, p), btns)) via = "buttons card"; }
    if (!via) {
      const titleVar = `${j.title}${j.vehicle ? " · " + j.vehicle : ""}${_shows(j, p) ? ` · 📞 ${local(j.customerPhone)}` : ""}`;
      const r = await sendFirst(ph, [{ name: TPL_JOB(), vars: [cut(titleVar, 300), j.pickup || "-", j.dropoff || "-", j.ref, j.when || fmtWhen(j.createdAt)],
        payloads: [`pjob_price_${j._id}`, `pjob_na_${j._id}`] }]);
      if (r.ok) via = `${r.name} template`; else error = r.error || "";
    }
    if (!via) {
      const v = await notifyAny(ph, { text: _cardText(j, p), ref: j.ref, line: `New job ${j.ref}: ${j.title}. ${_route(j)}. Reply PRICE ${j.ref} with your price.` });
      if (v !== "failed") via = `${v} (no button)`;
    }
    const t = { phone: ph, name: p.name, type: p.type, partnerId: p.id || "", ready: !!p.ready, why: p.why || "", sentVia: via || "failed",
      error: via ? "" : cut(error, 200), sentAt: new Date(), status: via ? "sent" : "failed", price: null, priceText: "", repliedAt: null };
    if (done.has(ph)) await col().updateOne({ _id: j._id, "targets.phone": ph }, { $set: { "targets.$.sentVia": t.sentVia, "targets.$.sentAt": t.sentAt, "targets.$.ready": t.ready } });
    else await col().updateOne({ _id: j._id }, { $push: { targets: t } });
    results.push(t);
  }
  await col().updateOne({ _id: j._id }, { $set: { updatedAt: new Date(), lastSentBy: by } });
  return { sent: results.filter(r => r.status !== "failed").length, failed: results.filter(r => r.status === "failed").length, results };
}

async function _target(j, phone) { return (j.targets || []).find(t => t.phone === intl(phone)) || null; }
async function _setTarget(j, phone, set) {
  const ph = intl(phone);
  const has = (j.targets || []).some(t => t.phone === ph);
  if (has) await col().updateOne({ _id: j._id, "targets.phone": ph }, { $set: Object.fromEntries(Object.entries(set).map(([k, v]) => [`targets.$.${k}`, v])) });
  else await col().updateOne({ _id: j._id }, { $push: { targets: { phone: ph, sentVia: "-", sentAt: new Date(), status: "sent", ...set } } });
}
async function _log(j, m) { await col().updateOne({ _id: j._id }, { $push: { messages: { at: new Date(), ...m } }, $set: { updatedAt: new Date() } }); }

// ── Admin: tell the admins (partner replies / prices) ────────────────────────
async function _tellAdmins(j, p, text) {
  const who = `${p?.name || local(p?.phone)} · ${local(p?.phone)}`;
  const link = `${SITE()}/zq-admin/partner-desk/${j._id}`;
  for (const a of await adminPhones()) {
    try {
      if (await inWindow(a)) {
        await _ask(a, `📨 *Partner reply on ZimQuote*\n\n👤 ${who}\n🔖 Ref: ${j.ref} · ${j.title}\n📝 ${text}\n\n🖥 ${link}`, [B(`pjob_adm_${j._id}`, "📂 Open")]);
        continue;
      }
      const r = await sendFirst(a, [{ name: TPL_REPLY(), vars: [who, `${j.ref} · ${cut(j.title, 60)}`, cut(oneLine(text), 600)], payloads: [`pjob_adm_${j._id}`] }]);
      if (r.ok) continue;
      await notifyAny(a, { text: `📨 Partner reply ${j.ref}: ${who} - ${text}\n${link}`, ref: j.ref, line: `Partner reply ${j.ref}: ${who} - ${text}` });
    } catch (_) {}
  }
  _activity(`📨 ${KIND[j.kind]?.one || "Partner"} reply ${j.ref}: ${p?.name || ""}`, `${j.title} · ${text}`, p?.phone, `/zq-admin/partner-desk/${j._id}`, "partner_reply");
}

// ═════════════════════════════════════════════════════════════════════════════
// WHATSAPP (partner side)
// ═════════════════════════════════════════════════════════════════════════════
async function _activateCard(from, j, p) {
  const what = p.type === "truck" ? "truck" : "rider";
  let text = `🔒 *Activate your ${what} account to price this job*\n\n🔖 ${j.ref} · ${j.title}\n${_route(j) ? "📍 " + _route(j) + "\n" : ""}\n`;
  let btns = [];
  if (p.type === "truck") {
    if (p.status === "suspended") { text += "⛔ Your truck listing is suspended. Please contact ZimQuote."; btns = [B("trk_menu", "🚚 My Truck")]; }
    else if (!p.paid) {
      text += `Your truck listing is ${p.approved ? "approved but not paid" : "not active yet"}. Activate it (monthly fee, EcoCash) to send prices and get jobs like this one.`;
      btns = [B("trk_pay", "💳 Activate"), ...(!p.approved && !(p.photos >= 2) ? [B("trk_photos", "📸 Send Photos")] : []), B("trk_menu", "🚚 My Truck")];
    } else { text += "✅ You're paid - we're still checking your truck photo and ID. You can price jobs as soon as you're approved."; btns = [B("trk_photos", "📸 Send Photos"), B("trk_menu", "🚚 My Truck")]; }
  } else {
    if (p.status === "suspended") { text += "⛔ Your rider account is suspended. Please contact ZimQuote."; btns = [B("biker_menu", "🏍️ Rider Menu")]; }
    else if (!p.paid) { text += "Your rider account is not activated yet. Activate it (monthly fee, EcoCash) to send prices and get jobs like this one."; btns = [B("biker_activate", "💳 Activate"), B("biker_menu", "🏍️ Rider Menu")]; }
    else { text += "✅ You're paid - your ID still needs to be approved. Send your photos and we'll check them."; btns = [B("biker_photo", "📸 Send ID Photo"), B("biker_menu", "🏍️ Rider Menu")]; }
  }
  await _setSt(from, { s: "locked", id: String(j._id) });
  return _ask(from, text, btns);
}

async function _showJob(from, j, p) {
  return _ask(from, _cardText(j, p || { ready: false }), [B(`pjob_price_${j._id}`, "💵 Set Price"), B(`pjob_na_${j._id}`, "❌ Not Available")]);
}

const ACTIVATE_TAPS = /^(trk_pay|trk_plan_[my]|trk_same_[my]|biker_activate|sup_plan_basic_monthly|biker_photo|trk_photos)$/i;
const ESC = /^(0|menu|main menu|hi|hie|hey|hello|cancel|stop|exit|back|home)$/i;

/** Engine hook. Returns true when the message was handled. */
export async function handlePartnerJobMessage({ from, action }) {
  const raw = typeof action === "string" ? action.trim() : "";
  if (!raw || raw.startsWith("__")) return false;
  const a = raw.toLowerCase();
  try {
    let m = a.match(/^pjob_(price|na|view|reply|adm)_([a-f0-9]{24})$/);
    if (m) {
      const j = await getJob(m[2]);
      if (!j) { await _say(from, "This job is no longer available. Type *menu* to continue."); return true; }
      if (m[1] === "adm") {
        if (!(await isAdminPhone(from))) return true;
        const priced = (j.targets || []).filter(t => t.price != null || t.priceText).map(t => `• ${t.name || local(t.phone)}: ${t.priceText || money(t.price)}`).join("\n");
        await _say(from, `📂 *${j.ref}* · ${j.title}\n${_route(j)}\n\n${priced || "No prices yet."}\n\n🖥 ${SITE()}/zq-admin/partner-desk/${j._id}`);
        return true;
      }
      const p = (await partnerFor(from, j.kind)) || { type: j.kind, phone: intl(from), name: local(from), ready: false, paid: false, approved: false, status: "none" };
      if (m[1] === "view") return _showJob(from, j, p).then(() => true);
      if (m[1] === "na") {
        await _setTarget(j, from, { status: "na", repliedAt: new Date() });
        await _log(j, { dir: "in", phone: intl(from), text: "❌ Not available" });
        await _ask(from, `👍 Noted - you're not available for ${j.ref}. We'll send you the next job.`, [B(p.type === "truck" ? "trk_menu" : "biker_menu", p.type === "truck" ? "🚚 My Truck" : "🏍️ Rider Menu")]);
        return true;
      }
      if (m[1] === "reply") {
        await _setSt(from, { s: "reply", id: String(j._id) });
        await _say(from, `💬 Type your message to ZimQuote about *${j.ref}*.\n_Type *cancel* to stop._`);
        return true;
      }
      // 💵 Set Price
      if (!p.ready) {
        await _setTarget(j, from, { status: "locked", lockedAt: new Date(), why: p.why || "not registered" });
        await _log(j, { dir: "in", phone: intl(from), text: `🔒 tapped Set Price - ${p.why || "not registered"}` });
        _activity(`🔒 ${p.type === "truck" ? "Truck" : "Rider"} tried to price ${j.ref} - ${p.why || "not registered"}`,
          `${p.name || local(from)} · ${j.title} · shown the Activate card`, from, `/zq-admin/partner-desk/${j._id}`, "partner_locked");
        if (!p.id) { await _say(from, `🔒 To price ZimQuote jobs, register first: type *list my truck* or *become a rider*.`); return true; }
        await _activateCard(from, j, p);
        return true;
      }
      await _setTarget(j, from, { status: "pricing", tappedAt: new Date() });
      await _setSt(from, { s: "price", id: String(j._id) });
      _activity(`💵 ${p.name} is pricing ${j.ref}`, j.title, from, `/zq-admin/partner-desk/${j._id}`, "partner_pricing");
      await _say(from, `💵 *Your price for ${j.ref}*\n${j.title}${_route(j) ? "\n📍 " + _route(j) : ""}\n\nType your price, e.g. *75* or *$75 - can do 8am tomorrow*.\n_Type *cancel* to stop._`);
      return true;
    }

    // An Activate / photo tap right after a locked job card → tell the admins (the normal flow still runs)
    if (ACTIVATE_TAPS.test(a)) {
      const st = await _getSt(from);
      if (st?.s === "locked" && isId(st.id)) {
        const j = await getJob(st.id);
        const p = await partnerFor(from);
        if (j) {
          await _setTarget(j, from, { status: "activating", activateAt: new Date() });
          _activity(`💳 ${p?.type === "truck" ? "Truck" : "Rider"} tapped ${/photo/.test(a) ? "Send Photos" : "Activate"} after job ${j.ref}`,
            `${p?.name || local(from)} · ${p?.why || ""}`, from, `/zq-admin/partner-desk/${j._id}`, "partner_activate");
        }
      }
      return false;
    }

    // "PRICE PJ-1A2B3 75" (partners who got the one-line fallback without buttons)
    m = raw.match(/^price\s+(pj-[a-z0-9]{5})\b\s*(.*)$/i);
    if (m) {
      const j = await col().findOne({ ref: m[1].toUpperCase() });
      if (!j) { await _say(from, "We couldn't find that job reference."); return true; }
      if (!m[2].trim()) return handlePartnerJobMessage({ from, action: `pjob_price_${j._id}` });
      const p = await partnerFor(from, j.kind);
      if (!p?.ready) return handlePartnerJobMessage({ from, action: `pjob_price_${j._id}` });
      await _setSt(from, { s: "price", id: String(j._id) });
      return handlePartnerJobMessage({ from, action: m[2].trim() });
    }

    // Typed price / reply
    const st = await _getSt(from);
    if (!st || !["price", "reply"].includes(st.s) || !isId(st.id)) return false;
    if (/^[a-z0-9]+(?:_[a-z0-9.\-]+)+$/i.test(raw) && !/\s/.test(raw)) { await _setSt(from, null); return false; }   // another button
    if (ESC.test(raw)) {
      await _setSt(from, null);
      if (/^(cancel|stop|exit)$/i.test(raw)) { await _say(from, "👍 Stopped."); return true; }
      return false;
    }
    const j = await getJob(st.id);
    if (!j) { await _setSt(from, null); return false; }
    const p = (await partnerFor(from, j.kind)) || { phone: intl(from), name: local(from), type: j.kind };
    await _setSt(from, null);
    if (st.s === "price") {
      const num = (raw.replace(/,/g, "").match(/(\d+(?:\.\d+)?)/) || [])[1];
      await _setTarget(j, from, { status: "priced", price: num ? Number(num) : null, priceText: cut(raw, 300), repliedAt: new Date() });
      await _log(j, { dir: "in", phone: intl(from), text: `💵 ${raw}` });
      await _inbox(from, "in", `💵 Price for ${j.ref} (${j.title}): ${raw}`);
      await _ask(from, `✅ *Price sent to ZimQuote* - ${j.ref}\n💵 ${raw}\n\nWe'll let you know if you get the job.`, [B(`pjob_reply_${j._id}`, "💬 Add a Note"), B(p.type === "truck" ? "trk_menu" : "biker_menu", p.type === "truck" ? "🚚 My Truck" : "🏍️ Rider Menu")]);
      await _tellAdmins(j, p, `Price: ${raw}`);
    } else {
      await _log(j, { dir: "in", phone: intl(from), text: raw });
      await _inbox(from, "in", `💬 ${j.ref}: ${raw}`);
      await _say(from, `✅ Sent to ZimQuote - ${j.ref}. We'll reply here.`);
      await _tellAdmins(j, p, raw);
    }
    return true;
  } catch (e) {
    console.error("[PARTNER JOBS]", e.message);
    return false;
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// ADMIN ACTIONS
// ═════════════════════════════════════════════════════════════════════════════
/**
 * Message partners about a job. opts.price → adds 💵 Set Price; opts.amount → 💳 Pay request (Inbox pay flow).
 * → [{ phone, via }]
 */
export async function messagePartners(id, phones = [], text = "", { price = false, amount = "", payFor = "", by = "admin" } = {}) {
  const j = await getJob(id);
  if (!j) throw new Error("Job not found");
  const t = String(text || "").trim();
  if (!t && !String(amount).trim()) throw new Error("Type a message");
  const out = [];
  for (const ph of [...new Set(phones.map(intl).filter(x => x.length >= 11))]) {
    let via = "";
    if (String(amount).trim()) {
      try {
        const C = await import("./zqConcierge.js");
        const r = await C.adminReplyWithPay(ph, t || `Payment for ${j.ref}`, { amount, payFor: payFor || `${j.ref} · ${j.title}`, by, buttons: "chat" });
        via = r?.how === "failed" ? "" : `pay request (${r?.how || "sent"})`;
      } catch (e) { console.warn("[PARTNER JOBS] pay:", e.message); }
    } else {
      const btns = [price ? B(`pjob_price_${j._id}`, "💵 Set Price") : B(`pjob_view_${j._id}`, "📋 View Job"), B(`pjob_reply_${j._id}`, "💬 Reply")];
      if (await inWindow(ph) && await _ask(ph, `🔔 *Update on your ZimQuote job*\n\n🔖 Ref: ${j.ref}\n📝 ${t}`, btns)) via = "buttons card";
      if (!via) {
        const r = await sendFirst(ph, [{ name: TPL_UPDATE(), vars: [j.ref, cut(oneLine(t), 900)], payloads: [price ? `pjob_price_${j._id}` : `pjob_view_${j._id}`, `pjob_reply_${j._id}`] }]);
        if (r.ok) via = `${r.name} template`;
      }
      if (!via) { const v = await notifyAny(ph, { text: `🔔 ${j.ref}: ${t}`, ref: j.ref, line: t }); if (v !== "failed") via = `${v} (no button)`; }
      if (via) await _inbox(ph, "out", `🔔 ${j.ref}: ${t}`, by);
    }
    await _log(j, { dir: "out", phone: ph, text: t + (amount ? ` · 💳 ${money(amount)}` : "") + (price ? " · [💵 Set Price]" : ""), by, via: via || "failed" });
    out.push({ phone: ph, via: via || "failed" });
  }
  return out;
}

/** Pick a partner: they're told (with the customer's details), the Jobs Desk job gets them as ⭐ Picked. */
export async function choosePartner(id, phone, { by = "admin", tell = true } = {}) {
  const j = await getJob(id);
  if (!j) throw new Error("Job not found");
  const t = await _target(j, phone);
  const p = (await partnerFor(phone, j.kind)) || { phone: intl(phone), name: t?.name || local(phone), type: j.kind };
  await col().updateOne({ _id: j._id }, { $set: { status: "assigned", chosen: { phone: intl(phone), name: p.name, price: t?.price ?? null, at: new Date(), by }, updatedAt: new Date() } });
  await _setTarget(j, phone, { status: "chosen" });
  if (j.jobId && isId(j.jobId)) {
    try {
      await (await import("../models/assuredJob.js")).default.updateOne({ _id: OID(j.jobId) }, { $set: {
        pickedPartner: { name: p.name, phone: intl(phone), price: t?.price ?? null, partnerType: p.type === "truck" ? "truck" : "biker", supplierId: p.type === "biker" && isId(p.id) ? OID(p.id) : null, at: new Date() } } });
    } catch (e) { console.warn("[PARTNER JOBS] pick on Jobs Desk:", e.message); }
  }
  let via = "";
  if (tell) {
    const cust = j.customerPhone ? `Customer: ${j.customerName ? j.customerName + " " : ""}${local(j.customerPhone)}` : "We'll send you the customer's details.";
    const text = `🎉 You got job ${j.ref}: ${j.title}. ${_route(j)}. ${cust}`;
    const r = await messagePartners(j._id, [phone], text, { by });
    via = r[0]?.via || "";
  }
  await _log(j, { dir: "note", phone: intl(phone), text: `✅ Chosen: ${p.name}${t?.price != null ? " · " + money(t.price) : ""}`, by });
  return { partner: p, via };
}

export async function updateJob(id, set = {}) {
  const allowed = {};
  for (const k of ["title", "pickup", "dropoff", "details", "when", "vehicle", "customerPhone", "customerName", "showPhone", "status", "adminNote"]) if (set[k] !== undefined) allowed[k] = set[k];
  if (allowed.customerPhone !== undefined) allowed.customerPhone = intl(allowed.customerPhone);
  if (allowed.showPhone !== undefined && !SHOW[allowed.showPhone]) delete allowed.showPhone;
  await col().updateOne({ _id: OID(id) }, { $set: { ...allowed, updatedAt: new Date() } });
}

export async function listJobs({ kind = "", status = "", q = "", limit = 150 } = {}) {
  const f = {};
  if (KIND[kind]) f.kind = kind;
  if (status === "open") f.status = "open";
  else if (status === "assigned") f.status = "assigned";
  else if (status === "closed") f.status = "closed";
  if (q) { const rx = new RegExp(String(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); f.$or = [{ ref: rx }, { title: rx }, { pickup: rx }, { dropoff: rx }, { customerPhone: rx }, { "targets.name": rx }]; }
  return col().find(f).sort({ updatedAt: -1 }).limit(limit).toArray();
}

export default { handlePartnerJobMessage, listPartners, partnerFor, createJob, sendJob, messagePartners, choosePartner, listJobs, getJob, prefillFrom, updateJob, KIND, SHOW };
