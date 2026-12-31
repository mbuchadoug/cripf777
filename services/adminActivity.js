// services/adminActivity.js
// ─── ZimQuote admin activity alerts ─────────────────────────────────────────
//
// One call - adminActivity({...}) - for everything the admin wants to see in
// real time:
//   search  → product / service searches, school & tutor searches (+ no-result searches)
//   quote   → quote requests (Quote Desk)
//   biker   → people looking for bikers, starting or sending a biker request
//   view    → school / supplier / tutor / biker profile views
//   review  → new / updated reviews (with a "🚫 Hide review" button)
//
// Each event is:
//   1. saved in SearchCommandLog (tagged "activity"), so it shows on
//      /zq-admin/search-logs AND the live feed /zq-admin/activity, and
//   2. sent on WhatsApp to the admin numbers (ZQ_ADMIN_ALERT_PHONES, default
//      263771446827 + 263789901058), with de-duplication and an hourly cap.
//
// WhatsApp only delivers plain bot messages to a number that messaged the bot
// in the last 24 hours. When an admin number is outside that window and
// ZQ_ADMIN_ALERT_TEMPLATE is set to an approved template, the template is sent
// instead (see DEPLOY notes for the template text).
//
// Admin WhatsApp commands (from an admin number):
//   alerts        → status      alerts off / alerts on      alerts 2h (pause 2 hours)
//
// Never throws - alerts must never break a customer flow.
// ─────────────────────────────────────────────────────────────────────────────
import SearchCommandLog from "../models/searchCommandLog.js";
import AdminAlertPref from "../models/adminAlertPref.js";
import { sendText, sendButtons } from "./metaSender.js";
import { isNavReplay } from "./navContext.js";

const DEFAULT_PHONES = "263771446827,263789901058";
const WINDOW_MS = 23 * 3600 * 1000;
const HOURLY_CAP = Math.max(5, Number(process.env.ZQ_ADMIN_ALERT_HOURLY_CAP) || 60);

export const ACTIVITY_TYPES = {
  search: { icon: "🔎", label: "Searches" },
  quote:  { icon: "📝", label: "Quote requests" },
  biker:  { icon: "🏍️", label: "Bikers" },
  view:   { icon: "👁", label: "Profile views" },
  review: { icon: "⭐", label: "Reviews" }
};
const FLOW_FOR = { search: "supplier_search", quote: "quote_request", biker: "biker", view: "profile_view", review: "review" };
// Same person + same thing within this window → logged, but one WhatsApp alert only
// (reviews: the subject is "<reviewId>|<stars>|<comment length>", so only exact repeats are dropped)
const DEDUPE_MIN = { search: 3, quote: 0, biker: 5, view: 30, review: 60 };

// ── Phones ───────────────────────────────────────────────────────────────────
export function normPhone(raw = "") {
  let p = String(raw || "").replace(/\D+/g, "");
  if (p.startsWith("0") && p.length === 10) p = "263" + p.slice(1);
  if (p.length === 9 && /^7/.test(p)) p = "263" + p;
  return p;
}
export function displayPhone(raw = "") {
  const d = normPhone(raw);
  if (d.startsWith("263") && d.length === 12) return `0${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8)}`;
  return d ? `+${d}` : "";
}
export function adminAlertPhones() {
  return [...new Set(String(process.env.ZQ_ADMIN_ALERT_PHONES || DEFAULT_PHONES)
    .split(/[,\s;]+/).map(normPhone).filter(p => p.length >= 11))];
}
export function isAdminAlertPhone(phone) { return adminAlertPhones().includes(normPhone(phone)); }

// ── Settings (cached) ────────────────────────────────────────────────────────
let _prefs = null, _prefsAt = 0;
export async function getAlertPrefs(force = false) {
  if (!force && _prefs && Date.now() - _prefsAt < 20000) return _prefs;
  try {
    _prefs = await AdminAlertPref.findOneAndUpdate(
      { key: "global" }, { $setOnInsert: { key: "global" } }, { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
  } catch (e) {
    console.warn("[ADMIN ALERTS] prefs:", e.message);
    _prefs = _prefs || { whatsapp: { search: true, quote: true, biker: true, view: true, review: true }, lastInbound: {} };
  }
  _prefsAt = Date.now();
  return _prefs;
}
export async function saveAlertPrefs(patch = {}) {
  const $set = {};
  for (const t of Object.keys(ACTIVITY_TYPES)) {
    if (patch.whatsapp && typeof patch.whatsapp[t] === "boolean") $set[`whatsapp.${t}`] = patch.whatsapp[t];
  }
  if (typeof patch.includeOwn === "boolean") $set.includeOwn = patch.includeOwn;
  if (patch.pausedUntil !== undefined) $set.pausedUntil = patch.pausedUntil;
  await AdminAlertPref.updateOne({ key: "global" }, { $set }, { upsert: true });
  return getAlertPrefs(true);
}

// ── 24-hour window tracking ──────────────────────────────────────────────────
const _inbound = new Map();     // phone → ms
const _inboundSavedAt = new Map();
export function noteAdminInbound(from) {
  const p = normPhone(from);
  if (!isAdminAlertPhone(p)) return;
  const now = Date.now();
  _inbound.set(p, now);
  if (now - (_inboundSavedAt.get(p) || 0) < 10 * 60000) return;   // persist at most every 10 min
  _inboundSavedAt.set(p, now);
  AdminAlertPref.updateOne({ key: "global" }, { $set: { [`lastInbound.${p}`]: new Date(now) } }, { upsert: true })
    .then(() => { _prefsAt = 0; }).catch(() => {});
}
export async function lastInboundAt(phone) {
  const p = normPhone(phone);
  const mem = _inbound.get(p) || 0;
  const prefs = await getAlertPrefs();
  const db = prefs?.lastInbound?.[p] ? new Date(prefs.lastInbound[p]).getTime() : 0;
  return Math.max(mem, db) || 0;
}
export async function windowOpen(phone) {
  return Date.now() - (await lastInboundAt(phone)) < WINDOW_MS;
}

// ── De-duplication + hourly cap ──────────────────────────────────────────────
const _seen = new Map();
function _dupe(key, minutes) {
  if (!minutes) return false;
  const now = Date.now();
  const last = _seen.get(key) || 0;
  if (now - last < minutes * 60000) return true;
  _seen.set(key, now);
  if (_seen.size > 20000) for (const [k, t] of _seen) if (now - t > 3600000) _seen.delete(k);
  return false;
}
const _sent = new Map();     // admin phone → { hour, n, warned }
function _underCap(adminPhone) {
  const hour = Math.floor(Date.now() / 3600000);
  const s = _sent.get(adminPhone) || { hour, n: 0, warned: false };
  if (s.hour !== hour) { s.hour = hour; s.n = 0; s.warned = false; }
  s.n += 1;
  _sent.set(adminPhone, s);
  if (s.n <= HOURLY_CAP) return { ok: true };
  if (!s.warned) { s.warned = true; return { ok: false, warn: true }; }
  return { ok: false };
}

function _site() { return String(process.env.SITE_URL || "").replace(/\/$/, ""); }
function _abs(link) { if (!link) return ""; return /^https?:/i.test(link) ? link : `${_site()}${link}`; }
function _cut(s, n) { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; }

async function _sendAdmin(to, text, tpl, buttons = null) {
  if (await windowOpen(to)) {
    if (Array.isArray(buttons) && buttons.length) {
      try { await sendButtons(to, { text: text.slice(0, 1020), buttons: buttons.slice(0, 3) }); return "buttons"; }
      catch (e) { console.warn(`[ADMIN ALERTS] buttons → ${to}: ${e?.response?.data?.error?.message || e.message}`); }
    }
    await sendText(to, text);
    return "text";
  }
  // Your approved admin template (ZQ_ADMIN_ALERT_TEMPLATE). ZQ_ADMIN_ACTIVITY_TEMPLATE
  // can name another approved one to try first (zq_admin_card was filed as Marketing).
  const names = [...new Set([process.env.ZQ_ADMIN_ACTIVITY_TEMPLATE, process.env.ZQ_ADMIN_ALERT_TEMPLATE].filter(Boolean))];
  for (const name of names) {
    try {
      const { _sendTemplate } = await import("./buyerRequestNotifications.js");
      await _sendTemplate(to, name, tpl.map(v => String(v ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim() || "-"));
      return "template";
    } catch (e) {
      console.warn(`[ADMIN ALERTS] template ${name} → ${to}: ${e?.response?.data?.error?.message || e.message}`);
    }
  }
  // Outside the window with no template: WhatsApp will not deliver this, but it costs
  // nothing to try (it delivers if the window is in fact open). The web feed has it anyway.
  await sendText(to, text);
  return "text-outside-window";
}

// ═════════════════════════════════════════════════════════════════════════════
// MAIN
// ═════════════════════════════════════════════════════════════════════════════
/**
 * @param {object} a
 * @param {"search"|"quote"|"biker"|"view"} a.type
 * @param {string} a.kind        finer label, e.g. "product_search", "school_view", "biker_request"
 * @param {string} a.phone       the customer / visitor
 * @param {string} a.title       one line: "Searched: cement 50kg"
 * @param {string} [a.detail]    second line: "Harare · 4 sellers"
 * @param {string} [a.link]      admin link (relative /zq-admin/... or absolute)
 * @param {string} [a.subject]   what was viewed/searched, for de-duplication
 * @param {object} [a.parsed]    product/service/city/area for the search log
 * @param {number} [a.resultCount]
 * @param {string} [a.resultMode]
 * @param {object} [a.logDoc]    an existing SearchCommandLog doc to tag instead of creating one
 * @param {boolean} [a.skipWhatsApp]  log only (e.g. Quote Desk already WhatsApps the admins)
 * @param {Array}   [a.buttons]  quick-reply buttons (used when the admin's 24h window is open)
 */
export async function adminActivity(a = {}) {
  try {
    if (isNavReplay()) return null;           // "back" re-showing a screen is not new activity
    const type = ACTIVITY_TYPES[a.type] ? a.type : "search";
    const phone = normPhone(a.phone);
    if (!phone) return null;
    const title = _cut(a.title || ACTIVITY_TYPES[type].label, 160);
    const detail = _cut(a.detail || "", 600);   // full review comments (≤500) fit; templates still use 300
    const activity = { type, kind: a.kind || type, title, detail, link: a.link || "", subject: String(a.subject || "") };

    // 1) Save (search logs + live feed)
    let doc = null;
    try {
      if (a.logDoc?._id) {
        await SearchCommandLog.updateOne({ _id: a.logDoc._id },
          { $addToSet: { adminTags: { $each: ["activity", type, activity.kind] } }, $set: { "meta.activity": activity } });
        doc = a.logDoc;
      } else {
        doc = await SearchCommandLog.create({
          phone,
          rawText: `${ACTIVITY_TYPES[type].icon} ${title}${detail ? ` - ${detail}` : ""}`.slice(0, 1000),
          normalizedText: `${title} ${detail}`.toLowerCase().slice(0, 1000),
          source: a.source || "text",
          flow: a.flow || FLOW_FOR[type],
          parsed: {
            product: a.parsed?.product || "", service: a.parsed?.service || "",
            city: a.parsed?.city || "", area: a.parsed?.area || "",
            category: a.parsed?.category || "", profileType: a.parsed?.profileType || ""
          },
          resultMode: a.resultMode || (type === "view" ? "view" : type === "search" ? "unknown" : "request"),
          resultCount: Number(a.resultCount) || 0,
          botReplySummary: "Admin activity alert",
          adminTags: ["activity", type, activity.kind],
          meta: { activity }
        });
      }
    } catch (e) { console.warn("[ADMIN ALERTS] log:", e.message); }

    // 2) WhatsApp the admins
    if (a.skipWhatsApp) return doc;
    const prefs = await getAlertPrefs();
    if (prefs?.whatsapp?.[type] === false) return doc;
    if (prefs?.pausedUntil && new Date(prefs.pausedUntil).getTime() > Date.now()) return doc;
    const actorIsAdmin = isAdminAlertPhone(phone);
    if (actorIsAdmin && !prefs?.includeOwn) return doc;
    if (_dupe(`${type}|${activity.kind}|${phone}|${activity.subject || title}`, DEDUPE_MIN[type])) return doc;

    const link = _abs(activity.link) || `${_site()}/zq-admin/activity`;
    const text =
      `${ACTIVITY_TYPES[type].icon} *${title}*\n` +
      (detail ? `${detail}\n` : "") +
      `👤 ${displayPhone(phone)} · wa.me/${phone}\n` +
      `🖥 ${link}`;
    const tpl = [_cut(`${ACTIVITY_TYPES[type].icon} ${title}`, 200), _cut(detail || "-", 300), displayPhone(phone), link];

    for (const to of adminAlertPhones()) {
      if (to === phone) continue;
      const cap = _underCap(to);
      if (!cap.ok) {
        if (cap.warn) {
          sendText(to, `⚠️ Lots of activity right now - WhatsApp alerts are paused for the rest of this hour.\nEverything is still in the live feed: ${_site()}/zq-admin/activity`).catch(() => {});
        }
        continue;
      }
      _sendAdmin(to, text, tpl, a.buttons).catch(e => console.warn(`[ADMIN ALERTS] → ${to}: ${e.message}`));
    }
    return doc;
  } catch (err) {
    console.warn("[ADMIN ALERTS] failed:", err.message);
    return null;
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// WhatsApp commands from the admin numbers: "alerts", "alerts off/on", "alerts 2h"
// Returns true when handled.
// ═════════════════════════════════════════════════════════════════════════════
export async function handleAdminAlertCommand(from, text = "") {
  try {
    const p = normPhone(from);
    if (!isAdminAlertPhone(p)) return false;
    const t = String(text || "").trim().toLowerCase();
    const m = t.match(/^alerts?(?:\s+(on|off|status|pause\s+\d+\s*[hm]?|\d+\s*[hm]?))?$/);
    if (!m) return false;
    const arg = (m[1] || "status").replace(/^pause\s+/, "");
    let reply;
    if (arg === "off") {
      await saveAlertPrefs({ pausedUntil: new Date(Date.now() + 365 * 864e5) });
      reply = "🔕 WhatsApp activity alerts are *off*. They're still saved in the live feed.\nReply *alerts on* to turn them back on.";
    } else if (arg === "on") {
      await saveAlertPrefs({ pausedUntil: null });
      reply = "🔔 WhatsApp activity alerts are *on*.";
    } else if (/^\d+/.test(arg)) {
      const n = parseInt(arg, 10);
      const ms = /m$/.test(arg) ? n * 60000 : n * 3600000;
      await saveAlertPrefs({ pausedUntil: new Date(Date.now() + ms) });
      reply = `⏸ Alerts paused for ${/m$/.test(arg) ? n + " min" : n + " h"}. Reply *alerts on* to resume early.`;
    } else {
      const prefs = await getAlertPrefs(true);
      const paused = prefs?.pausedUntil && new Date(prefs.pausedUntil).getTime() > Date.now();
      const on = Object.entries(ACTIVITY_TYPES).map(([k, v]) => `${prefs?.whatsapp?.[k] === false ? "⚪" : "🟢"} ${v.label}`).join("\n");
      reply = `🔔 *Activity alerts* ${paused ? `- paused until ${new Date(prefs.pausedUntil).toLocaleString("en-GB", { timeZone: "Africa/Harare" })}` : "- on"}\n\n${on}\n\n` +
              `Commands: *alerts off* · *alerts on* · *alerts 2h*\nLive feed: ${_site()}/zq-admin/activity`;
    }
    await sendText(from, reply);
    return true;
  } catch (e) {
    console.warn("[ADMIN ALERTS] command:", e.message);
    return false;
  }
}
