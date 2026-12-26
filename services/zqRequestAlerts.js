// services/zqRequestAlerts.js
// ─────────────────────────────────────────────────────────────────────────────
// Every new request reaches the admin on WhatsApp - guaranteed (2026-12-24).
//
// Some flows only text the admins, and WhatsApp silently drops a text when the
// admin hasn't messaged the bot in the last 24 h. This watchdog checks every
// 30 s for new requests and sends each one ONCE to the alert numbers:
//   • inside 24 h → normal WhatsApp message with the web link
//   • outside 24 h → the approved template zq_ride_update ({{1}} ref, {{2}} line)
// Each request is claimed with zqAlertedAt (atomic), so restarts or two app
// instances never send it twice. Requests older than 10 min at boot are skipped.
//
// .env
//   ZQ_REQUEST_ALERT_PHONES=263771446827        (comma-separated; default shown)
//   ZQ_REQUEST_ALERTS=off                       (switch it off)
//   SITE_URL=https://cripfcnt.com               (for the links)
// ─────────────────────────────────────────────────────────────────────────────
import mongoose from "mongoose";

export const REQUEST_ALERTS_VERSION = "v2026-12-26";
const col = n => mongoose.connection.collection(n);
const cut = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const intl = p => { let d = String(p || "").replace(/\D+/g, ""); if (d.startsWith("0") && d.length === 10) d = "263" + d.slice(1); return d; };
const local = p => { const d = intl(p); return d.startsWith("263") ? "0" + d.slice(3) : (d ? "+" + d : ""); };
const money = n => `$${Number(n || 0).toFixed(2)}`;
const SITE = () => String(process.env.SITE_URL || "https://cripfcnt.com").replace(/\/$/, "");

export function alertPhones() {
  const list = String(process.env.ZQ_REQUEST_ALERT_PHONES || "263771446827")
    .split(/[,\s]+/).map(intl).filter(p => p.length >= 11);
  return [...new Set(list)];
}

const KIND_LABEL = { delivery: "🏍️ Biker / delivery", truck: "🚚 Truck / van hire", plumbing: "🔧 Plumber", electrical: "⚡ Electrician", family: "🛒 Groceries for family" };

// Each source: which collection, which new documents, how to describe them, where to act.
//   dedupe "inwindow": the flow already texts admins → only send when the admin is outside 24 h
//   dedupe "assured":  Book a Service already alerts its admin list with a template fallback
//                      → skip the phones that are on that list
export const SOURCES = [
  {
    key: "quote", col: "quoterequests", timeField: "createdAt", dedupe: "inwindow",
    match: { source: { $ne: "admin" } },
    title: () => "📝 New quote request",
    detail: d => `${d.ref || ""} · ${local(d.customerPhone)}${d.area || d.city ? " · " + (d.area || d.city) : ""}\n"${cut(d.text || (d.items || []).map(i => i.name).join(", "), 300)}"`,
    link: d => `/zq-admin/quote-desk/${d._id}`
  },
  {
    key: "job", col: "assuredjobs", timeField: "createdAt", dedupe: "assured",
    match: { source: { $ne: "admin" } },
    title: d => `⚡ New booking - ${KIND_LABEL[d.kind] || d.kind || "service"}`,
    detail: d => `${d.ref || ""} · ${local(d.customerPhone)}\n` +
      (d.pickup || d.dropoff ? `📍 ${cut(d.pickup, 80)} → ${cut(d.dropoff, 80)}\n` : d.area ? `📍 ${cut(d.area, 120)}\n` : "") +
      (d.vehicle ? `🚚 ${cut(d.vehicle, 40)}\n` : "") + `"${cut(d.details, 260)}"`,
    link: d => `/zq-admin/jobs/${d._id}`
  },
  {
    key: "biker", col: "bikerjobs", timeField: "createdAt",
    match: { reference: { $exists: true, $nin: [null, ""] }, source: { $ne: "admin" } },
    title: () => "🏍️ New biker request",
    detail: d => `${d.reference} · ${local(d.customerPhone)} · ${d.city || ""}\n📍 ${cut(d.pickup, 80)} → ${cut(d.dropoff, 80)}\n"${cut(d.task, 200)}"`,
    link: d => `/zq-admin/biker-jobs/${d._id}`
  },
  {
    key: "truckowner", col: "truckowners", timeField: "updatedAt", dedupe: "assured", claim: "zqAlertedPendingAt",
    match: { status: "pending" },
    title: () => "🚚 Truck owner waiting for approval",
    detail: d => `${cut(d.name, 60)} · ${local(d.phone)} · ${cut(d.regNumber, 20)} · ${cut(d.city, 30)}`,
    link: d => `/zq-admin/trucks/${d._id}`
  },
  {
    key: "rider", col: "supplierprofiles", timeField: "createdAt",
    match: { profileType: "biker" },
    title: () => "🏍️ New rider registered",
    detail: d => `${cut(d.riderLegalName || d.businessName, 60)} · ${local(d.phone)} · ${cut(d.location?.city, 30)}`,
    link: d => `/zq-admin/bikers/${d._id}`
  },
  {
    key: "grocery", col: "groceryorders", timeField: "updatedAt", claim: "zqAlertedPaidAt",
    match: { "payment.status": "paid" },
    title: () => "🛒 Grocery order PAID",
    detail: d => `${d.reference || ""} · ${money(d.amounts?.total)} · ${cut(d.customer?.name, 40)} ${local(d.customer?.phone)}`,
    link: () => `/zq-admin/grocery/orders`
  },
  {
    key: "payment", col: "zq_payreq", timeField: "paidAt", claim: "zqAlertedPaidAt",
    match: { status: "paid" },
    title: () => "💳 Payment received (Inbox)",
    detail: d => `${d.ref} · ${money(d.amount)} · ${local(d.phone)}${d.desc ? ` · ${cut(d.desc, 80)}` : ""}`,
    link: d => `/zq-admin/inbox/${d.phone}`
  },
  {
    key: "inbox", col: "zq_inbox", timeField: "at", throttlePerPhoneMs: 10 * 60 * 1000,
    match: { dir: "in" },
    title: d => d.kind === "question" ? "💬 New question" : d.kind === "media" ? "📷 Photo / file received" : d.kind === "need" ? "📝 Typed request (not sent yet)" : "💬 New message",
    detail: d => `${local(d.phone)}\n"${cut(d.text || d.media?.name || "", 300)}"`,
    link: d => `/zq-admin/inbox/${d.phone}`
  }
];

let _bootFloor = new Date(Date.now() - 10 * 60 * 1000);
const _lastPhoneAlert = new Map();
let _timer = null, _running = false;

async function _assuredAdmins() {
  try { const m = await import("./assuredDesk.js"); return (await m.adminPhones()).map(intl); } catch (_) { return []; }
}
async function _inWindow(p) {
  try { const m = await import("./assuredDesk.js"); return !!(await m.inWindow(p)); } catch (_) { return false; }
}

/** Send one alert to every alert number (respecting the source's dedupe rule). */
export async function sendRequestAlert(src, d) {
  const { notifyAny } = await import("./assuredDesk.js");
  const title = src.title(d), detail = src.detail(d), url = SITE() + src.link(d);
  const text = `🔔 *${title}*\n${detail}\n\n👉 Open & act: ${url}`;
  const line = cut(`${detail} · ${url}`, 900);
  const assured = src.dedupe === "assured" ? await _assuredAdmins() : [];
  const sent = [];
  for (const p of alertPhones()) {
    try {
      if (src.dedupe === "assured" && assured.includes(p)) continue;          // Book a Service already alerted this phone
      if (src.dedupe === "inwindow" && await _inWindow(p)) continue;           // the flow's own text reached them
      // Outside 24h → zq_admin_alert (Open button), else the one-line template via notifyAny
      if (!(await _inWindow(p))) {
        try {
          const { adminAlertTemplate } = await import("./zqLeadAlerts.js");
          const payload = src.key === "quote" ? `qda_open_${d._id}` : src.key === "job" ? `zqa_av_${d._id}` : "main_menu_back";
          const r = await adminAlertTemplate(p, { type: title, details: `${detail} · ${url}`, ref: d.ref || d.reference || "", payload });
          if (r.ok) { sent.push(`${p}:${r.name}`); continue; }
        } catch (_) {}
      }
      const how = await notifyAny(p, { text, buttons: null, ref: cut(title.replace(/^\S+\s/, ""), 60), line });
      sent.push(`${p}:${how}`);
    } catch (e) { console.warn("[REQUEST ALERT] send", p, e.message); }
  }
  return sent;
}

/** One pass over every source. Exported for tests. */
export async function runRequestAlertsOnce() {
  if (_running) return 0;
  if (mongoose.connection.readyState !== 1 && !globalThis.__ZQ_ALERT_TEST) return 0;
  _running = true;
  let n = 0;
  try {
    for (const src of SOURCES) {
      const claim = src.claim || "zqAlertedAt";
      const filter = { ...src.match, [claim]: { $exists: false }, [src.timeField]: { $gte: _bootFloor } };
      let docs = [];
      try { docs = await col(src.col).find(filter).sort({ [src.timeField]: 1 }).limit(25).toArray(); }
      catch (e) { console.warn("[REQUEST ALERT] read", src.col, e.message); continue; }
      for (const d of docs) {
        const r = await col(src.col).updateOne({ _id: d._id, [claim]: { $exists: false } }, { $set: { [claim]: new Date() } });
        if (!r || (r.modifiedCount ?? r.nModified ?? 1) < 1) continue;        // another instance took it
        if (src.throttlePerPhoneMs) {
          const k = `${src.key}:${d.phone}`;
          const last = _lastPhoneAlert.get(k) || 0;
          if (Date.now() - last < src.throttlePerPhoneMs) continue;           // already pinged about this chat
          _lastPhoneAlert.set(k, Date.now());
        }
        const sent = await sendRequestAlert(src, d).catch(e => (console.warn("[REQUEST ALERT]", e.message), []));
        n++;
        console.log(`[REQUEST ALERT] ${src.key} ${d.ref || d.reference || d._id} → ${sent.join(", ") || "skipped (already alerted by its flow)"}`);
      }
    }
  } finally { _running = false; }
  return n;
}

export function startRequestAlerts() {
  if (_timer) return;
  if (String(process.env.ZQ_REQUEST_ALERTS || "").toLowerCase() === "off") {
    console.log("[REQUEST ALERT] off (ZQ_REQUEST_ALERTS=off)");
    return;
  }
  _bootFloor = new Date(Date.now() - 10 * 60 * 1000);
  _timer = setInterval(() => { runRequestAlertsOnce().catch(e => console.warn("[REQUEST ALERT]", e.message)); }, 30 * 1000);
  if (_timer.unref) _timer.unref();
  console.log(`[REQUEST ALERT] ${REQUEST_ALERTS_VERSION} watching quotes, bookings, bikers, trucks, riders, groceries, inbox → ${alertPhones().join(", ")}`);
}
