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
import path from "path";
import fs from "fs";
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
  const label = kind === "question" ? "Question" : kind === "need" ? "Request (not sent yet)" : kind === "media" ? "Photo / file" : "Message";
  import("./adminActivity.js").then(m => m.adminActivity({
    type: "quote", kind: `zq_inbox_${kind}`, phone: p,
    title: `💬 ${label} from ${p}`,
    detail: `"${cut(String(text).replace(/\s+/g, " "), 200)}" · reply: /zq-admin/inbox/${p}`,
    subject: `inbox|${p}|${cut(text, 40)}`,
    link: `/zq-admin/inbox/${p}`,
    skipWhatsApp: true   // the WhatsApp alert comes from services/zqRequestAlerts.js (template fallback, never dropped)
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
    if (!a) return false;
    const p = normPhone(from);

    // 💳 Inbox payment requests (zqp_*), a typed EcoCash number, or "pay"
    // zqi_* = Inbox payments. Old zqp_* taps are only ours if an Inbox payment has that ref -
    // otherwise they belong to services/zqPayments.js (Quote Desk / other pay buttons).
    if (a.startsWith("zqi_") || a.startsWith("zqp_")) { if (await payAction(from, a)) return true; if (a.startsWith("zqp_")) return false; }
    if (/^[+\d][\d\s-]{8,16}$/.test(a) || a === "pay" || a === "cancel") {
      const td0 = await tempDataOf(p);
      if (td0.zqPayNum?.ref && Date.now() - new Date(td0.zqPayNum.at).getTime() < 15 * 60 * 1000) {
        if (a === "cancel") { await setTemp(p, {}, { zqPayNum: 1 }); await sendText(from, "Payment cancelled. Type *menu* for the main menu."); return true; }
        if (a !== "pay") return await payWithNumber(from, td0.zqPayNum.ref, a);
      }
      if (a === "pay") {
        const pr = await col("zq_payreq").find({ phone: p, status: { $in: ["pending", "sent"] }, at: { $gte: new Date(Date.now() - 7 * 86400000) } }).sort({ at: -1 }).limit(1).toArray().catch(() => []);
        if (pr[0]) return await payAction(from, `zqi_pay_${pr[0].ref.toLowerCase()}`);
      }
    }
    if (/\s/.test(a)) return false;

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

// ═════════════════════════════════════════════════════════════════════════════
// PHASE 2 - photos / files in the inbox, files from the web, pay buttons
// ═════════════════════════════════════════════════════════════════════════════
export const INBOX_DIR = process.env.ZQ_INBOX_DIR || path.join(process.cwd(), "private", "inbox");
const MAX_FILE = 16 * 1024 * 1024;
const extOf = (mime = "", name = "") => {
  const m = String(mime).toLowerCase();
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  if (m.includes("png")) return "png";
  if (m.includes("webp")) return "webp";
  if (m.includes("pdf")) return "pdf";
  const e = String(name).split(".").pop();
  return /^[a-z0-9]{2,5}$/i.test(e) && e !== name ? e.toLowerCase() : "bin";
};

/** Save a file in the private inbox folder. Returns { file, mime, name, size, image }. Name has no extension (nginx). */
export function saveInboxFile(phone, buffer, mime = "", name = "") {
  if (!buffer?.length) throw new Error("Empty file");
  if (buffer.length > MAX_FILE) throw new Error("File is larger than 16 MB");
  fs.mkdirSync(INBOX_DIR, { recursive: true });
  const file = `ib_${normPhone(phone)}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(path.join(INBOX_DIR, file), buffer);
  const ext = extOf(mime, name);
  return { file, mime: mime || "application/octet-stream", name: cut(name || `file.${ext}`, 120), size: buffer.length, image: /^image\//.test(mime) };
}
export function inboxFilePath(file) {
  if (!/^ib_\d{6,15}_\d{10,14}_[a-z0-9]{2,6}$/.test(String(file || ""))) return null;
  const p = path.join(INBOX_DIR, file);
  return fs.existsSync(p) ? p : null;
}

/**
 * A photo / document nobody else was waiting for (called from routes/meta_webhook.js).
 * Saved to the inbox + admin alert. Brand-new numbers get no reply here (the
 * webhook shows them the welcome menu). Returns true when saved.
 */
export async function inboxMedia({ from, buffer, mime = "", filename = "", caption = "" } = {}) {
  const p = normPhone(from);
  try {
    const media = saveInboxFile(p, buffer, mime, filename);
    await inboxAdd(p, { dir: "in", kind: "media", text: caption || (media.image ? "📷 Photo" : `📎 ${media.name}`), media });
    alertAdmins(p, "media", caption || media.name);
    const US = await userSession();
    if (!(await US.exists({ phone: p }))) return true;
    const td = await tempDataOf(p);
    const chatOpen = td.zqChat?.until && new Date(td.zqChat.until).getTime() > Date.now();
    if (chatOpen && td.zqChatAckAt && Date.now() - new Date(td.zqChatAckAt).getTime() < CHAT_ACK_MS) return true;
    await setTemp(p, { zqChatAckAt: new Date() });
    if (chatOpen) { await sendText(from, `✅ ${media.image ? "Photo" : "File"} sent to ZimQuote - we'll reply here.`); return true; }
    await sendButtons(from, {
      text: `✅ *Got your ${media.image ? "photo" : "file"}* - it's with our team.\n\nTell us what you need (item, quantity, area) and we'll get you prices. Or wait - we'll reply here.`,
      buttons: [B("sup_request_sellers", "📝 Request a Quote"), B("zqa_home", "⚡ Book a Service"), B("main_menu_back", "🏠 Main Menu")]
    });
    return true;
  } catch (e) {
    console.error("[ZQ INBOX] media:", e.message);
    return false;
  }
}

/** Admin sends a photo / PDF from the web (inside the 24 h window only). */
export async function adminSendFile(phone, { buffer, mime, filename, caption = "", by = "admin" }) {
  const p = normPhone(phone);
  const A = await import("./assuredDesk.js");
  if (!(await A.inWindow(p))) throw new Error("Files can only be sent within 24 h of their last message. Send a text reply first - when they answer, send the file.");
  const media = saveInboxFile(p, buffer, mime, filename);
  const id = await A.metaUpload(buffer, media.mime, media.name);
  if (!id) throw new Error("WhatsApp did not accept the file upload.");
  await A.sendMediaId(p, { image: media.image, id, caption, filename: media.name });
  await inboxAdd(p, { dir: "out", kind: "file", text: caption || (media.image ? "📷 Photo" : `📎 ${media.name}`), by, media });
  await setTemp(p, { zqChat: { until: new Date(Date.now() + 24 * 3600 * 1000), by } }, { zqChatAckAt: 1 });
  return media;
}

// ── 💳 Payment requests (EcoCash / OneMoney via Paynow) ─────────────────────
const money = n => `$${Number(n || 0).toFixed(2)}`;
const localNo = p => { const d = normPhone(p); return d.startsWith("263") ? "0" + d.slice(3) : d; };
const ecoNo = t => { const l = localNo(t).replace(/\s+/g, ""); return /^07[178]\d{7}$/.test(l) ? l : null; };
const netOf = n => (n.startsWith("071") ? "onemoney" : "ecocash");
const netName = n => (n.startsWith("071") ? "OneMoney" : "EcoCash");

export async function createPayRequest(phone, { amount, desc = "", by = "admin", orderRef = "" }) {
  const amt = Math.round(Number(String(amount || "").replace(/[^0-9.]/g, "")) * 100) / 100;
  if (!(amt >= 0.5 && amt <= 5000)) throw new Error("Enter an amount between $0.50 and $5,000.");
  const ref = `ZQP-${Math.random().toString(36).slice(2, 6).toUpperCase()}${Date.now().toString(36).slice(-3).toUpperCase()}`;
  const doc = { ref, phone: normPhone(phone), amount: amt, desc: cut(desc, 200), status: "sent", by, at: new Date(), tries: [], ...(orderRef ? { orderRef } : {}) };
  await col("zq_payreq").insertOne(doc);
  return doc;
}
const payBlock = pr => `💳 *Payment* · ${pr.ref}${pr.desc ? `\n${pr.desc}` : ""}\n*Amount: ${money(pr.amount)}*\n\nTap *Pay with EcoCash* - you'll get a PIN prompt on your phone.`;
const payButtons = pr => [B(`zqi_pay_${pr.ref.toLowerCase()}`, "💳 Pay with EcoCash"), B("zqc_ask", "💬 Reply"), B("main_menu_back", "🏠 Main Menu")];

async function _findPay(ref) {
  return col("zq_payreq").findOne({ ref: String(ref || "").toUpperCase() });
}

async function payAction(from, a) {
  const m = a.match(/^zq[ip]_(pay|same|other|chk)_([a-z0-9-]+)$/);
  if (!m) return false;
  const [, verb, rawRef] = m;
  const pr = await _findPay(rawRef);
  const p = normPhone(from);
  if (!pr && a.startsWith("zqp_")) return false;          // not an Inbox payment → zqPayments.js handles it
  if (!pr || pr.phone !== p) { await sendText(from, "That payment link has expired. Type *menu* for the main menu."); return true; }
  if (pr.status === "paid") { await sendText(from, `✅ Already paid - ${money(pr.amount)} · ${pr.ref}. Thank you!`); return true; }
  if (pr.status === "cancelled") { await sendText(from, "That payment was cancelled by ZimQuote. Reply here if you have a question."); return true; }
  if (verb === "chk") {
    const r = await checkPayRequest(pr.ref);
    if (r === "paid") return true;   // receipt already sent
    await sendButtons(from, {
      text: r === "failed" ? "❌ The payment didn't go through. No money was taken." : "⏳ We haven't received it yet. If you entered your PIN, check again in a minute.",
      buttons: [B(`zqi_chk_${pr.ref.toLowerCase()}`, "🔄 Check Payment"), B(`zqi_pay_${pr.ref.toLowerCase()}`, "🔁 Try Again")]
    });
    return true;
  }
  if (verb === "same") return payWithNumber(from, pr.ref, localNo(from));
  if (verb === "other") {
    await setTemp(p, { zqPayNum: { ref: pr.ref, at: new Date() } });
    await sendText(from, `📱 Type the EcoCash (077 / 078) or OneMoney (071) number to pay *${money(pr.amount)}* from, e.g. *0772123456*.\n_Type *cancel* to stop._`);
    return true;
  }
  // verb === "pay"
  const own = ecoNo(from);
  if (own) {
    await sendButtons(from, {
      text: `💳 *Pay ${money(pr.amount)}*${pr.desc ? ` - ${pr.desc}` : ""}\n\nPay from this number (${own}) or another EcoCash / OneMoney number?`,
      buttons: [B(`zqi_same_${pr.ref.toLowerCase()}`, `📱 Pay ${own}`), B(`zqi_other_${pr.ref.toLowerCase()}`, "☎️ Other Number")]
    });
    return true;
  }
  return payAction(from, `zqi_other_${pr.ref.toLowerCase()}`);
}

async function payWithNumber(from, ref, typed) {
  const p = normPhone(from);
  const number = ecoNo(typed);
  if (!number) { await sendText(from, "❌ That doesn't look like an EcoCash (077 / 078) or OneMoney (071) number. Type it like *0772123456*, or *cancel*."); return true; }
  const pr = await _findPay(ref);
  if (!pr || pr.status === "paid") { await setTemp(p, {}, { zqPayNum: 1 }); return payAction(from, `zqi_pay_${String(ref).toLowerCase()}`); }
  let client = null;
  try { client = (await import("./paynow.js")).default; } catch (e) { console.error("[ZQ PAY] paynow:", e.message); }
  if (!client) { await sendText(from, "❌ EcoCash payments aren't available right now. Please try again shortly."); return true; }
  const tryRef = `${pr.ref}-${(pr.tries || []).length + 1}`;
  const email = process.env.PAYNOW_MERCHANT_EMAIL || process.env.ZQ_PAYNOW_EMAIL || "bmusasa99@gmail.com";
  let resp = null, err = "";
  try {
    const pay = client.createPayment(tryRef, email);
    pay.add(cut(`ZimQuote ${pr.ref}${pr.desc ? " " + pr.desc : ""}`, 60), pr.amount);
    resp = await client.sendMobile(pay, number, netOf(number));
  } catch (e) { err = e?.message || String(e); console.error("[ZQ PAY] sendMobile", err); }
  if (!resp?.success || !resp.pollUrl) {
    await setTemp(p, { zqPayNum: { ref: pr.ref, at: new Date() } });
    await sendText(from, `❌ We couldn't send the ${netName(number)} prompt to ${number}.\n_${cut(resp?.error || err || "No response from the payment service", 160)}_\n\nType another number to try again, or *cancel*.`);
    return true;
  }
  await col("zq_payreq").updateOne({ ref: pr.ref }, { $set: { status: "pending", number, pollUrl: resp.pollUrl, lastTryAt: new Date() }, $push: { tries: { ref: tryRef, number, pollUrl: resp.pollUrl, at: new Date() } } });
  await setTemp(p, {}, { zqPayNum: 1 });
  _pollPay(pr.ref, from);
  await sendButtons(from, {
    text: `📲 *Check your phone (${number})*\n\nEnter your ${netName(number)} PIN to pay *${money(pr.amount)}* to ZimQuote.`,
    buttons: [B(`zqi_chk_${pr.ref.toLowerCase()}`, "🔄 Check Payment"), B(`zqi_pay_${pr.ref.toLowerCase()}`, "🔁 Try Again")]
  });
  return true;
}

/** Poll Paynow once. "paid" | "pending" | "failed" | "none". Paid → receipt to customer + inbox note (idempotent). */
export async function checkPayRequest(ref) {
  const pr = await _findPay(ref);
  if (!pr) return "none";
  if (pr.status === "paid") return "paid";
  if (!pr.pollUrl) return "none";
  try {
    const client = (await import("./paynow.js")).default;
    const st = await client.pollTransaction(pr.pollUrl);
    const s = String(st?.status || "").toLowerCase();
    if (s === "paid" || s === "awaiting delivery" || s === "delivered") { await markPayRequestPaid(pr.ref, "ecocash"); return "paid"; }
    if (["cancelled", "failed", "disputed"].includes(s)) {
      await col("zq_payreq").updateOne({ ref: pr.ref, status: "pending" }, { $set: { status: "failed" } });
      return "failed";
    }
  } catch (e) { console.warn("[ZQ PAY] poll:", e.message); }
  return "pending";
}

export async function markPayRequestPaid(ref, method = "ecocash", by = "") {
  const r = await col("zq_payreq").updateOne({ ref: String(ref).toUpperCase(), status: { $ne: "paid" } }, { $set: { status: "paid", paidAt: new Date(), method, paidBy: by } });
  if (!r || (r.modifiedCount ?? r.nModified ?? 1) < 1) return false;
  const pr = await _findPay(ref);
  await inboxAdd(pr.phone, { dir: "out", kind: "payment", text: `✅ Paid ${money(pr.amount)} · ${pr.ref}${method !== "ecocash" ? ` (${method})` : ""}`, by: by || "system" });
  try {
    const { notifyAny } = await import("./assuredDesk.js");
    await notifyAny(pr.phone, {
      text: `✅ *Payment received - thank you!*\n\n${money(pr.amount)} · ${pr.ref}${pr.desc ? `\n${pr.desc}` : ""}\n\nWe'll keep you updated here.`,
      buttons: [B("zqc_ask", "💬 Reply"), B("main_menu_back", "🏠 Main Menu")],
      ref: pr.ref, line: `Payment received ${money(pr.amount)}. Thank you!`
    });
  } catch (_) {}
  return true;
}

const _polling = new Set();
function _pollPay(ref, from) {
  if (_polling.has(ref)) return;
  _polling.add(ref);
  let n = 0;
  const iv = setInterval(async () => {
    n++;
    let r = "pending";
    try { r = await checkPayRequest(ref); } catch (_) {}
    if (r === "pending" && n < 18) return;
    clearInterval(iv); _polling.delete(ref);
    if (r === "failed") await sendButtons(from, { text: "❌ The payment didn't go through. No money was taken.", buttons: [B(`zqi_pay_${ref.toLowerCase()}`, "🔁 Try Again"), B("zqc_ask", "💬 Reply")] }).catch(() => {});
    else if (r === "pending") await sendButtons(from, { text: "⏳ We haven't seen the payment yet. If you entered your PIN, tap *Check Payment* in a minute.", buttons: [B(`zqi_chk_${ref.toLowerCase()}`, "🔄 Check Payment"), B(`zqi_pay_${ref.toLowerCase()}`, "🔁 Try Again")] }).catch(() => {});
  }, 10000);
  if (iv.unref) iv.unref();
}

/** Text reply + optional pay request in ONE message (used by the inbox reply form). */
export async function adminReplyWithPay(phone, text, { amount, payFor = "", by = "admin", buttons = "chat" } = {}) {
  const hasAmt = String(amount ?? "").trim() !== "";   // filled in → must be a valid amount (createPayRequest checks it)
  if (!hasAmt) return { how: await adminReply(phone, text, { by, buttons }) };
  const p = normPhone(phone);
  const pr = await createPayRequest(p, { amount, desc: payFor, by });
  const body = [String(text || "").trim(), payBlock(pr)].filter(Boolean).join("\n\n");
  const { notifyAny } = await import("./assuredDesk.js");
  const how = await notifyAny(p, {
    text: `💬 *ZimQuote*\n\n${body}`, buttons: payButtons(pr),
    ref: pr.ref, line: cut(`${String(text || "").trim()} Amount ${money(pr.amount)}${pr.desc ? " for " + pr.desc : ""}. Reply PAY to pay with EcoCash.`.replace(/\s+/g, " "), 900)
  });
  await inboxAdd(p, { dir: "out", kind: "reply", text: `${String(text || "").trim()}${text ? "\n" : ""}💳 Pay request ${pr.ref}: ${money(pr.amount)}${pr.desc ? " - " + pr.desc : ""}`, by });
  await setTemp(p, { zqChat: { until: new Date(Date.now() + 24 * 3600 * 1000), by } }, { zqChatAckAt: 1 });
  return { how, pay: pr };
}
