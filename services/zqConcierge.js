// services/zqConcierge.js
// ─────────────────────────────────────────────────────────────────────────────
// ZimQuote "requests, not search" (Phase 1, 2026-12-24)
//
// Buyers no longer get lists of other sellers. Whatever they type goes into a
// flow we control:
//   • a need ("20 bags cement avondale", "plumber glen view")  → one tap to
//     Request a Quote (Quote Desk), or Book a Service for quick jobs
//   • a question ("so I will find jobs here?")                → ZimQuote Inbox,
//     an admin replies from the web (/zq-admin/inbox)
//   • "I'm a plumber" / "list my truck"                        → listing options
//   • school / tutor words                                    → Schools & Tutors
// Kept as before: school + tutor search, seller smart links (ZQ:S:…), group
// links, Book a Service, Quote Desk, groceries, business tools.
//
// Switch:  ZQ_SELLER_SEARCH=on in .env brings the old seller search back.
// Storage: zq_inbox (messages) and zq_inbox_threads (one row per phone).
// ─────────────────────────────────────────────────────────────────────────────
import mongoose from "mongoose";
import { sendText, sendButtons, sendList } from "./metaSender.js";

export const CONCIERGE_VERSION = "v2026-12-24";

export function searchOff() {
  return String(process.env.ZQ_SELLER_SEARCH || "off").trim().toLowerCase() !== "on";
}
console.log(`[ZQ CONCIERGE] loaded ${CONCIERGE_VERSION} - seller search ${searchOff() ? "OFF (requests only)" : "ON"}`);

const col = n => mongoose.connection.collection(n);
export function normPhone(p = "") {
  let d = String(p || "").replace(/\D+/g, "");
  if (d.startsWith("0") && d.length === 10) d = "263" + d.slice(1);
  return d;
}
const cut = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const B = (id, title) => ({ id, title: cut(title, 20) });

const ASK_TTL_MS  = 30 * 60 * 1000;        // "type your question" stays open 30 min
const NEED_TTL_MS = 2 * 60 * 60 * 1000;    // a typed need waits 2 h for "Get Prices"
const CHAT_ACK_MS = 10 * 60 * 1000;        // while chatting, confirm receipt at most every 10 min

// A message made only of thank-you / acknowledgement words ("okay thanks", "thank you so much").
const ACK_WORDS = new Set(["ok", "okay", "okey", "oky", "k", "kk", "thanks", "thank", "thanx", "thnx", "thx", "ty", "you", "u", "so", "very", "much", "a", "lot",
  "noted", "sure", "alright", "all", "right", "cool", "fine", "great", "nice", "good", "yes", "yeah", "yep", "no", "nope", "sir", "maam", "madam", "boss",
  "ndatenda", "maita", "basa", "ngiyabonga", "zvakanaka", "zvaita", "sharp", "shap", "awesome", "perfect", "welcome", "bye", "later"]);
function isAck(t) {
  const words = String(t || "").toLowerCase().replace(/[👍🙏😊🙂✅]/gu, " ok ").replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 8 && words.every(w => ACK_WORDS.has(w));
}
const EDU_RE = /\b(schools?|academy|college|primary|secondary|high school|pre-?school|creche|nursery|ecd|grade [0-7]|form [1-6]|boarding|universit(y|ies)|tutors?|lessons?|tuition)\b/i;
const QUESTION_RE = /\?|^(who|what|whats|what's|how|can|could|is|are|do|does|did|where|why|when|will|would|should|which|so|is it|tell me|explain)\b/i;
const LISTING_RE = /\b(i am|i'm|im|we are|we're) an? [a-z]+|\b(list|register|advertise) (my|our)\b|\b(find|get|looking for|want|need) (a )?(jobs?|work|clients|customers)\b|\bbecome an? (rider|biker|seller|partner)\b/i;
const NEED_PREFIX_RE = /^(find|search|search for|looking for|i am looking for|i'm looking for|im looking for|i need|i want|we need|need|want|do you have|get me|buy)\s+/i;

async function userSession() { return (await import("../models/userSession.js")).default; }
async function tempDataOf(phone) {
  const US = await userSession();
  const s = await US.findOne({ phone }, { tempData: 1 }).lean().catch(() => null);
  return s?.tempData || {};
}
async function setTemp(phone, $set = {}, $unset = {}) {
  const US = await userSession();
  const upd = {};
  if (Object.keys($set).length) upd.$set = Object.fromEntries(Object.entries($set).map(([k, v]) => [`tempData.${k}`, v]));
  if (Object.keys($unset).length) upd.$unset = Object.fromEntries(Object.keys($unset).map(k => [`tempData.${k}`, ""]));
  if (Object.keys(upd).length) await US.updateOne({ phone }, upd, { upsert: true }).catch(() => {});
}

// ── Inbox ────────────────────────────────────────────────────────────────────
export async function inboxAdd(phone, { dir = "in", kind = "chat", text = "", by = "", media = null } = {}) {
  const p = normPhone(phone);
  if (!p) return null;
  const at = new Date();
  const doc = { phone: p, dir, kind, text: String(text || "").slice(0, 3000), by, media, at };
  try {
    await col("zq_inbox").insertOne(doc);
    const upd = { $set: { lastAt: at, lastText: cut(text, 160), lastDir: dir, lastKind: kind } };
    if (dir === "in") { upd.$inc = { unread: 1 }; upd.$set.lastInAt = at; }
    else { upd.$set.unread = 0; upd.$set.lastOutAt = at; }
    await col("zq_inbox_threads").updateOne({ _id: p }, upd, { upsert: true });
  } catch (e) { console.warn("[ZQ INBOX] save failed:", e.message); }
  return doc;
}

function alertAdmins(phone, kind, text) {
  const p = normPhone(phone);
  const label = kind === "question" ? "Question" : kind === "need" ? "Request (not sent yet)" : "Message";
  import("./adminActivity.js").then(m => m.adminActivity({
    type: "quote", kind: `zq_inbox_${kind}`, phone: p,
    title: `💬 ${label} from ${p}`,
    detail: `"${cut(String(text).replace(/\s+/g, " "), 200)}" · reply: /zq-admin/inbox/${p}`,
    subject: `inbox|${p}|${cut(text, 40)}`,
    link: `/zq-admin/inbox/${p}`,
    skipWhatsApp: kind === "need"
  })).catch(() => {});
}

// ── Screens ──────────────────────────────────────────────────────────────────
export async function sendNeedChooser(from) {
  return sendList(from,
    "🛍️ *What do you need?*\n\nTell us and we'll get it done for you - no searching through lists.",
    [
      { id: "sup_request_sellers", title: "📝 Request a Quote", description: "Any product or service - we get you prices" },
      { id: "zqa_home",            title: "⚡ Book a Service",  description: "Biker · Truck · Plumber · Electrician · Groceries" },
      { id: "grc_home",            title: "🛒 Buy Groceries" },
      { id: "find_school",         title: "🎓 Schools & Tutors", description: "Search schools, colleges and tutors" },
      { id: "zqc_ask",             title: "💬 Ask ZimQuote",    description: "Questions? Chat to our team" },
      { id: "main_menu_back",      title: "🏠 Main Menu" }
    ]);
}

async function _ackQuestion(from) {
  return sendButtons(from, {
    text: "✅ *Got your message.*\n\nA ZimQuote agent will reply here soon.\n\nNeed something now? Request a quote or book a service below.",
    buttons: [B("sup_request_sellers", "📝 Request a Quote"), B("zqa_home", "⚡ Book a Service"), B("main_menu_back", "🏠 Main Menu")]
  });
}

function _bookIdFor(text) {
  const t = String(text || "").toLowerCase();
  if (/\b(truck|lorry|tipper|lowbed|van hire|moving|removals?|relocat)/.test(t)) return { id: "zqa_new_truck", title: "🚚 Book a Truck" };
  if (/\b(biker?|rider|deliver(y|ies)?|courier|parcel|errand)/.test(t))          return { id: "zqa_new_delivery", title: "🏍️ Book a Biker" };
  if (/\b(plumb|geyser|burst pipe|leak|blocked (drain|toilet|sink))/.test(t))    return { id: "zqa_new_plumbing", title: "🔧 Book a Plumber" };
  if (/\b(electric|wiring|no power|db board|sockets?)\b/.test(t) && !/\b(cables?|wire|breakers?|bulbs?)\b/.test(t)) return { id: "zqa_new_electrical", title: "⚡ Book Electrician" };
  return null;
}

// ── Typed text that would have become a seller search ───────────────────────
/**
 * Returns true when the message was handled. Never throws.
 * Call it only from places that used to run a seller search (their flow
 * guards have already passed), so invoices, registrations, quote chats etc.
 * are never touched.
 */
export async function conciergeText({ from, phone, text, biz = null, saveBiz = null, source = "" } = {}) {
  try {
    if (!searchOff()) return false;
    const raw = String(text || "").trim();
    if (!raw) return false;
    const p = normPhone(phone || from);

    // Leave any old search state behind so the next message starts clean.
    if (biz && /^supplier_search/.test(String(biz.sessionState || ""))) {
      biz.sessionState = "ready";
      biz.sessionData = { ...(biz.sessionData || {}), supplierSearch: {} };
      if (saveBiz) { try { await saveBiz(biz); } catch (_) {} }
    }
    await setTemp(p, {}, { supplierSearchProduct: 1, supplierSearchMode: 1, searchResults: 1, searchPage: 1, searchResultMode: 1 });

    const td = await tempDataOf(p);
    const now = Date.now();
    const asking   = td.zqAsk && now - new Date(td.zqAsk).getTime() < ASK_TTL_MS;
    const chatOpen = td.zqChat?.until && new Date(td.zqChat.until).getTime() > now;

    // 1) The customer is answering us / asking a question they opened
    if (asking || chatOpen) {
      const kind = asking ? "question" : "chat";
      await inboxAdd(p, { dir: "in", kind, text: raw });
      alertAdmins(p, kind, raw);
      if (asking) {
        await setTemp(p, { zqChatAckAt: new Date() }, { zqAsk: 1 });
        await _ackQuestion(from);
      } else if (!td.zqChatAckAt || now - new Date(td.zqChatAckAt).getTime() > CHAT_ACK_MS) {
        await setTemp(p, { zqChatAckAt: new Date() });
        await sendText(from, "✅ Sent to ZimQuote - we'll reply here.");
      }
      console.log(`[ZQ CONCIERGE] ${kind} from ${p} (${source}) saved to inbox`);
      return true;
    }

    // 2) "ok", "thanks" …
    if (isAck(raw)) {
      await sendButtons(from, {
        text: "👍 Anything else we can help with?",
        buttons: [B("sup_request_sellers", "📝 Request a Quote"), B("zqa_home", "⚡ Book a Service"), B("main_menu_back", "🏠 Main Menu")]
      });
      return true;
    }

    const clean = raw.replace(NEED_PREFIX_RE, "").trim();

    // 3) Just "find" / "search" / "shop"
    if (!clean || /^(find|search|browse|shop|shopping|sellers?|suppliers?|marketplace)$/i.test(clean)) {
      await sendNeedChooser(from);
      return true;
    }

    // 4) Schools / tutors - they keep their own search
    if (EDU_RE.test(clean)) {
      await sendButtons(from, {
        text: "🎓 For *schools, colleges and tutors*, tap below and type what you're looking for (area, level, fees).",
        buttons: [B("find_school", "🎓 Schools & Tutors"), B("main_menu_back", "🏠 Main Menu")]
      });
      return true;
    }

    // 5) "I'm a plumber" / "I want jobs" / "list my business"
    if (LISTING_RE.test(raw)) {
      await inboxAdd(p, { dir: "in", kind: "question", text: raw });
      alertAdmins(p, "question", raw);
      await sendButtons(from, {
        text: "🙌 *Want to get jobs or customers through ZimQuote?*\n\n🏪 *List My Business* - shops, tradespeople, services\n🚚 *List My Truck* - truck / van owners\n\nOr ask us anything - we'll reply here.",
        buttons: [B("register_supplier", "🏪 List My Business"), B("trk_join", "🚚 List My Truck"), B("zqc_ask", "💬 Ask ZimQuote")]
      });
      return true;
    }

    // 6) A question → inbox
    if (QUESTION_RE.test(raw)) {
      await inboxAdd(p, { dir: "in", kind: "question", text: raw });
      alertAdmins(p, "question", raw);
      await setTemp(p, { zqChatAckAt: new Date() });
      await _ackQuestion(from);
      console.log(`[ZQ CONCIERGE] question from ${p} (${source}) → inbox`);
      return true;
    }

    // 7) A need → one tap to send it as a quote request
    await setTemp(p, { zqNeed: { text: cut(clean, 500), raw: cut(raw, 500), at: new Date() } });
    await inboxAdd(p, { dir: "in", kind: "need", text: raw });
    alertAdmins(p, "need", raw);
    const book = _bookIdFor(clean);
    await sendButtons(from, {
      text: `📝 *${cut(clean, 200)}*\n\nWe'll get you prices from trusted sellers and send your quotation here on WhatsApp. *Free.*\n\nTap *Get Prices* to send this request${book ? `, or *${book.title.replace(/^\S+\s/, "")}* for a quick job` : ""}.`,
      buttons: [
        B("zqc_quote", "✅ Get Prices"),
        book ? B(book.id, book.title) : B("zqc_askneed", "💬 It's a Question"),
        B("main_menu_back", "🏠 Main Menu")
      ]
    });
    console.log(`[ZQ CONCIERGE] need from ${p} (${source}): "${cut(clean, 80)}"`);
    return true;
  } catch (e) {
    console.error("[ZQ CONCIERGE] text:", e.message);
    return false;
  }
}

// ── Button taps ──────────────────────────────────────────────────────────────
const SEARCH_TAPS = /^(find_supplier|sup_search_all|sup_search_next_page|sup_search_cat_.+|sup_search_city_.+|marketplace_find|find_menu)$/;

/**
 * Handles zqc_* taps always, and old search taps + rider-link bookings while
 * search is off. Returns true when handled. Never throws.
 */
export async function conciergeAction({ from, action }) {
  try {
    const a = String(action || "").trim().toLowerCase();
    if (!a || /\s/.test(a)) return false;
    const p = normPhone(from);

    if (a === "zqc_home") { await sendNeedChooser(from); return true; }

    if (a === "zqc_ask") {
      await setTemp(p, { zqAsk: new Date() }, { zqNeed: 1 });
      await sendText(from, "💬 *Ask ZimQuote*\n\nType your question in one message and a ZimQuote agent will reply here.\n\n_Type *menu* to go back._");
      return true;
    }

    if (a === "zqc_askneed") {
      const td = await tempDataOf(p);
      const need = td.zqNeed;
      if (need?.raw && Date.now() - new Date(need.at).getTime() < NEED_TTL_MS) {
        await setTemp(p, { zqChatAckAt: new Date() }, { zqNeed: 1 });
        await inboxAdd(p, { dir: "in", kind: "question", text: need.raw });
        alertAdmins(p, "question", need.raw);
        await _ackQuestion(from);
        return true;
      }
      return conciergeAction({ from, action: "zqc_ask" });
    }

    if (a === "zqc_quote") {
      const td = await tempDataOf(p);
      const need = td.zqNeed;
      const { handleQuoteDesk } = await import("./quoteDesk.js");
      if (!need?.text || Date.now() - new Date(need.at).getTime() > NEED_TTL_MS) {
        return !!(await handleQuoteDesk({ from, action: "sup_request_sellers" }));
      }
      // Same state the Quote Desk sets after "Request a Quote" → the text becomes the request.
      await setTemp(p, { qdState: "qd_req", qdData: {}, qdAt: new Date() }, { zqNeed: 1 });
      const done = await handleQuoteDesk({ from, text: need.raw || need.text, action: "" });
      if (!done) return !!(await handleQuoteDesk({ from, action: "sup_request_sellers" }));
      return true;
    }

    if (!searchOff()) return false;

    // Old search buttons (in old messages / menus) → "What do you need?"
    if (SEARCH_TAPS.test(a)) { await sendNeedChooser(from); return true; }

    // Booking a rider from a rider's own link → Book a Service delivery (admin handles)
    if (a.startsWith("biker_bookrider_") && String(process.env.ZQ_BIKER_MODE || "desk").toLowerCase() !== "riders") {
      const { handleAssuredMessage } = await import("./assuredDesk.js");
      return !!(await handleAssuredMessage({ from, action: "zqa_new_delivery" }));
    }
    return false;
  } catch (e) {
    console.error("[ZQ CONCIERGE] action:", e.message);
    return false;
  }
}

// ── Admin replies (used by routes/zqInboxAdmin.js) ──────────────────────────
export async function adminReply(phone, text, { by = "admin", buttons = "chat" } = {}) {
  const p = normPhone(phone);
  const body = String(text || "").trim();
  if (!p || !body) throw new Error("Type a message first.");
  const btns = buttons === "quote"   ? [B("sup_request_sellers", "📝 Request a Quote"), B("zqc_ask", "💬 Reply"), B("main_menu_back", "🏠 Main Menu")]
             : buttons === "book"    ? [B("zqa_home", "⚡ Book a Service"), B("zqc_ask", "💬 Reply"), B("main_menu_back", "🏠 Main Menu")]
             : buttons === "list"    ? [B("register_supplier", "🏪 List My Business"), B("zqc_ask", "💬 Reply"), B("main_menu_back", "🏠 Main Menu")]
             : buttons === "none"    ? null
             : [B("zqc_ask", "💬 Reply"), B("main_menu_back", "🏠 Main Menu")];
  const { notifyAny } = await import("./assuredDesk.js");
  const msg = `💬 *ZimQuote*\n\n${body}`;
  const res = await notifyAny(p, { text: msg, buttons: btns, ref: "ZimQuote", line: cut(body.replace(/\s+/g, " "), 900) });
  await inboxAdd(p, { dir: "out", kind: "reply", text: body, by });
  // For the next 24 h the customer's typed replies come back to the inbox.
  await setTemp(p, { zqChat: { until: new Date(Date.now() + 24 * 3600 * 1000), by } }, { zqChatAckAt: 1 });
  return res;
}

export async function closeChat(phone) {
  const p = normPhone(phone);
  await setTemp(p, {}, { zqChat: 1, zqAsk: 1, zqChatAckAt: 1 });
  await col("zq_inbox_threads").updateOne({ _id: p }, { $set: { unread: 0, closedAt: new Date() } }).catch(() => {});
}
