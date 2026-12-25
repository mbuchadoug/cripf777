// services/zqVerify.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote VERIFICATION BADGES - sellers, trades, services and tutors.
// ─────────────────────────────────────────────────────────────────────────────
// ADMIN (web /zq-admin/verify, routes/zqVerifyAdmin.js)
//   • tick many sellers + tick what to ask for → one WhatsApp request each
//     (inside 24 h: buttons; outside: one-line template "reply VERIFY")
//   • see what came back, accept / ask again per item, message them,
//     ✅ give the badge (with or without files), ⭐ add a ZimQuote review
// SELLER (WhatsApp)
//   📤 Send now → the bot asks for each item in turn (photo / PDF / typed link)
//   ⏭ Skip any item (all items are optional) · ✅ Finish → admins alerted
//   Typing "verify" / "get verified" starts it any time (asks the default items).
// Files: the photos / PDFs are the ones already saved by the 💬 Inbox
// (services/zqConcierge.js inboxMedia) - nothing is downloaded twice.
// Search is NOT touched: tutors, sellers and services stay searchable exactly
// as before; "verified: true" only adds the ✅ badge they already show.
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";
import { sendText, sendButtons } from "./metaSender.js";

const col = n => mongoose.connection.collection(n);
const cut = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const B = (id, title) => ({ id, title: cut(title, 20) });
const oneLine = s => String(s || "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
const digits = p => String(p || "").replace(/\D+/g, "");
const SITE = () => String(process.env.ZQ_ADMIN_URL || process.env.BASE_URL || process.env.PUBLIC_URL || "https://cripfcnt.com").replace(/\/+$/, "");

export const VERIFY_ITEMS = {
  id:            { label: "🪪 National ID or passport", ask: "a clear photo of the front of your *National ID* or passport (only the ZimQuote team sees it)", type: "file" },
  company:       { label: "🏢 Company registration", ask: "your *certificate of incorporation* or business registration (photo or PDF)", type: "file" },
  address:       { label: "📍 Proof of address / site", ask: "*proof of your address or site* - a utility bill, lease, or a photo of your shop / yard / site with the name showing", type: "file" },
  work:          { label: "🛠️ Photos of your work", ask: "*photos of your work or products* - send up to 6", type: "file", many: true },
  qualification: { label: "🎓 Qualifications", ask: "your *qualifications or trade certificates* (photo or PDF)", type: "file", many: true },
  tax:           { label: "🧾 ZIMRA tax clearance", ask: "your *ZIMRA tax clearance* (ITF263) if you have one", type: "file" },
  links:         { label: "🔗 Facebook / website", ask: "your *Facebook page, website or catalogue link* - type it here", type: "text" },
  reference:     { label: "⭐ Customer reference", ask: "a *customer we can call* - their name and phone number - type it here", type: "text" }
};
export const DEFAULT_ITEMS = { tutor: ["id", "qualification", "reference"], service: ["id", "address", "work"], product: ["id", "company", "address", "work"] };
export const BADGES = {
  verified: "✅ Verified",
  id:       "🪪 ID checked",
  business: "🏢 Verified business"
};

const ACTIVE = new Map();               // phone → expiry (fast path for typed answers)
const STEP_TTL = 6 * 3600 * 1000;
const _phones = (p) => { const d = digits(p); return d.startsWith("263") ? [d, "0" + d.slice(3), "+" + d] : [d]; };

async function _US() { return (await import("../models/userSession.js")).default; }
async function _state(p) {
  try {
    const s = await (await _US()).findOne({ phone: p }, { "tempData.zqVerify": 1 }).lean();
    const v = s?.tempData?.zqVerify;
    if (v && Date.now() - new Date(v.at).getTime() < STEP_TTL) return v;
  } catch (_) {}
  return null;
}
async function _setState(p, v) {
  const US = await _US();
  if (v == null) { ACTIVE.delete(p); await US.updateOne({ phone: p }, { $unset: { "tempData.zqVerify": "" } }).catch(() => {}); return; }
  ACTIVE.set(p, Date.now() + STEP_TTL);
  await US.updateOne({ phone: p }, { $set: { "tempData.zqVerify": { ...v, at: new Date() } } }, { upsert: true }).catch(() => {});
}
async function _concierge() { return import("./zqConcierge.js"); }
async function _inWindow(p) { try { return await (await import("./assuredDesk.js")).inWindow(p); } catch (_) { return false; } }
async function _notifyAny(p, o) { return (await import("./assuredDesk.js")).notifyAny(p, o); }
async function _toAdmins(text, line) { try { await (await import("./assuredDesk.js")).toAdmins(text, null, "Verification", line); } catch (e) { console.warn("[VERIFY] admins:", e.message); } }

async function _seller(idOrPhone) {
  const SP = (await import("../models/supplierProfile.js")).default;
  if (/^[a-f0-9]{24}$/i.test(String(idOrPhone))) return SP.findById(idOrPhone).lean();
  return SP.findOne({ phone: { $in: _phones(idOrPhone) } }).sort({ active: -1, updatedAt: -1 }).lean();
}
export function sellerKind(s) {
  if (!s) return "product";
  if (s.profileType === "tutor") return "tutor";
  if (s.profileType === "service" || s.sector === "service") return "service";
  return "product";
}
function _ref() { return "ZQV-" + Math.random().toString(36).slice(2, 7).toUpperCase(); }
const _pending = r => (r.items || []).filter(i => i.status === "asked" || i.status === "redo");

// ═════════════════════════════════════════════════════════════════════════════
// ADMIN → SELLER: create + send requests
// ═════════════════════════════════════════════════════════════════════════════
/**
 * Create a request and send it on WhatsApp.
 * @returns {Promise<{ ref, via: "buttons"|"template"|"failed" }>}
 */
export async function requestVerification(supplierId, { items = [], message = "", by = "admin", source = "admin" } = {}) {
  const s = await _seller(supplierId);
  if (!s) throw new Error("Seller not found");
  const keys = [...new Set(items.filter(k => VERIFY_ITEMS[k]))];
  if (!keys.length) throw new Error("Tick at least one thing to ask for.");
  const p = digits(s.phone).startsWith("0") ? "263" + digits(s.phone).slice(1) : digits(s.phone);
  // one open request per seller: add the new items to it
  const open = await col("zq_verify").findOne({ supplierId: s._id, status: { $in: ["asked", "in_progress", "submitted"] } });
  let ref;
  if (open) {
    ref = open.ref;
    const have = new Set(open.items.map(i => i.key));
    const add = keys.filter(k => !have.has(k)).map(k => ({ key: k, status: "asked", files: [], text: "" }));
    const redo = keys.filter(k => have.has(k));
    await col("zq_verify").updateOne({ _id: open._id }, { $push: { items: { $each: add } }, $set: { status: "asked", message: message || open.message, updatedAt: new Date() } });
    if (redo.length) await col("zq_verify").updateOne({ _id: open._id }, { $set: Object.fromEntries(open.items.map((it, i) => [it, i]).filter(([it]) => redo.includes(it.key) && it.status !== "accepted").map(([, i]) => [`items.${i}.status`, "redo"])) }).catch(() => {});
  } else {
    ref = _ref();
    await col("zq_verify").insertOne({
      _id: ref, ref, supplierId: s._id, phone: p, name: s.businessName || "", kind: sellerKind(s),
      items: keys.map(k => ({ key: k, status: "asked", files: [], text: "" })), message: oneLine(message).slice(0, 600),
      status: "asked", by, source, createdAt: new Date(), updatedAt: new Date()
    });
  }
  const list = keys.map(k => `• ${VERIFY_ITEMS[k].label}`).join("\n");
  const text =
`🛡️ *Get your ZimQuote ✅ Verified badge*

Hi ${s.businessName || "there"}! Verified businesses${sellerKind(s) === "tutor" ? " and tutors" : ""} show a ✅ badge and are picked first for customer jobs.${message ? `\n\n${oneLine(message)}` : ""}

Please send:
${list}

Everything is *optional* - send what you have. 🔒 Only the ZimQuote team sees your documents.`;
  let via = "failed";
  try {
    if (await _inWindow(p)) {
      await sendButtons(p, { text: cut(text, 1020), buttons: [B(`zqv_go_${ref.toLowerCase()}`, "📤 Send now"), B(`zqv_later_${ref.toLowerCase()}`, "⏰ Later"), B("zqc_ask", "💬 Ask a question")] });
      via = "buttons";
    } else {
      via = await _notifyAny(p, { text, ref: "ZimQuote verification",
        line: `Get your ZimQuote Verified badge: please send ${keys.map(k => VERIFY_ITEMS[k].label.replace(/^\S+\s/, "")).join(", ")}. Reply VERIFY to start.` }) || "template";
    }
  } catch (e) { console.warn("[VERIFY] send →", p, e.message); }
  await col("zq_verify").updateOne({ _id: ref }, { $set: { sentVia: via, sentAt: new Date() } }).catch(() => {});
  try { (await _concierge()).inboxAdd(p, { dir: "out", kind: "note", text: `🛡️ Verification asked (${ref}): ${keys.map(k => VERIFY_ITEMS[k].label).join(", ")}`, by }); } catch (_) {}
  return { ref, via };
}

/** Many sellers at once - runs in the background, results saved on each request. */
export function requestVerificationMany(ids, opts) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))].slice(0, 300);
  const job = { total: list.length, done: 0, sent: 0, failed: 0, errors: [] };
  (async () => {
    for (const id of list) {
      try { const r = await requestVerification(id, opts); job.done++; if (r.via === "failed") job.failed++; else job.sent++; }
      catch (e) { job.done++; job.failed++; job.errors.push(`${id}: ${e.message}`); }
      await new Promise(r => setTimeout(r, 350));
    }
    console.log(`[VERIFY] bulk: ${job.sent} sent, ${job.failed} failed of ${job.total}`);
  })();
  return job;
}

// ═════════════════════════════════════════════════════════════════════════════
// SELLER SIDE (WhatsApp)
// ═════════════════════════════════════════════════════════════════════════════
async function _prompt(p, r, idx, lead = "") {
  const it = r.items[idx];
  const spec = VERIFY_ITEMS[it.key];
  const pend = (r.items || []).filter(i => i.status !== "accepted");        // this round, in order (stable count)
  const n = pend.findIndex(x => x.key === it.key) + 1;
  await _setState(p, { ref: r.ref, key: it.key, n: 0 });
  return sendButtons(p, {
    text: `${lead ? lead + "\n\n" : ""}🛡️ *Verification ${n}/${pend.length}* - ${spec.label}\n\nPlease send ${spec.ask}.${it.status === "redo" && it.note ? `\n\n⚠️ Our team asked again: _${it.note}_` : ""}`,
    buttons: [B("zqv_skip", "⏭ Skip this"), B("zqv_done", "✅ Finish")]
  });
}
async function _next(p, r, afterKey, lead = "") {
  const order = r.items.map(i => i.key);
  const pos = afterKey ? order.indexOf(afterKey) : -1;
  const nxt = r.items.findIndex((i, k) => k > pos && (i.status === "asked" || i.status === "redo") && !(i.files || []).length && !i.text && !i.skipped);
  if (nxt >= 0) return _prompt(p, r, nxt, lead);
  return _finish(p, r, lead);
}
async function _finish(p, r, lead = "") {
  await _setState(p, null);
  const got = r.items.filter(i => (i.files || []).length || i.text);
  if (!got.length) {
    await col("zq_verify").updateOne({ _id: r._id }, { $set: { status: "asked", updatedAt: new Date() } });
    return sendButtons(p, { text: `${lead ? lead + "\n\n" : ""}👌 No problem - nothing was sent yet. Tap below when you're ready.`, buttons: [B(`zqv_go_${r.ref.toLowerCase()}`, "📤 Send now"), B("main_menu_back", "🏠 Main Menu")] });
  }
  await col("zq_verify").updateOne({ _id: r._id }, { $set: { status: "submitted", submittedAt: new Date(), updatedAt: new Date() } });
  await _toAdmins(
`🛡️ *Verification sent* - ${r.name || p}
📞 0${p.slice(3)} · ${r.ref}
${got.map(i => `✔ ${VERIFY_ITEMS[i.key].label}${(i.files || []).length ? ` (${i.files.length} file${i.files.length === 1 ? "" : "s"})` : ""}`).join("\n")}

Review: ${SITE()}/zq-admin/verify/s/${r.supplierId}`, `Verification documents from ${r.name || p} (${r.ref}). Open Verify in the admin.`);
  return sendButtons(p, {
    text: `${lead ? lead + "\n\n" : ""}✅ *Thank you!* We received ${got.length} item${got.length === 1 ? "" : "s"} for your ✅ Verified badge.\n\nOur team checks them, usually within 1-2 working days, and we'll message you here.`,
    buttons: [B("main_menu_back", "🏠 Main Menu")]
  });
}

/** Seller typed "verify" (or tapped 📤 Send now). */
export async function startSellerVerify(from, ref = "") {
  const p = digits(from);
  let r = ref ? await col("zq_verify").findOne({ _id: ref.toUpperCase() }) : null;
  if (!r) r = await col("zq_verify").findOne({ phone: p, status: { $in: ["asked", "in_progress", "submitted"] } }, { sort: { createdAt: -1 } });
  if (!r) {
    const s = await _seller(p);
    if (!s) return false;
    if (s.verified) {
      await sendButtons(p, { text: `✅ *${s.businessName || "Your listing"} is already verified.*\n\nWant to add more (e.g. photos of your work)? Tap below.`, buttons: [B("zqv_more", "📤 Send more"), B("main_menu_back", "🏠 Main Menu")] });
      return true;
    }
    const { ref: nref } = await requestVerification(s._id, { items: DEFAULT_ITEMS[sellerKind(s)], by: "seller", source: "seller" });
    r = await col("zq_verify").findOne({ _id: nref });
    if (!r) return true;
    if (await _inWindow(p)) return true;          // requestVerification already sent the card with 📤 Send now
  }
  if (r.status === "submitted" && !_pending(r).some(i => !(i.files || []).length && !i.text)) {
    await sendButtons(p, { text: `⏳ We already have your verification documents (${r.ref}) - our team is checking them.\n\nWant to send more?`, buttons: [B("zqv_more", "📤 Send more"), B("main_menu_back", "🏠 Main Menu")] });
    return true;
  }
  await col("zq_verify").updateOne({ _id: r._id }, { $set: { status: "in_progress", updatedAt: new Date() } });
  await _next(p, r, null, "👍 Let's do it - one at a time.");
  return true;
}

async function _record(p, st, { file = null, text = "" }) {
  const r = await col("zq_verify").findOne({ _id: st.ref });
  if (!r) { await _setState(p, null); return null; }
  const i = r.items.findIndex(x => x.key === st.key);
  if (i < 0) return r;
  const set = { updatedAt: new Date(), [`items.${i}.status`]: "received", [`items.${i}.at`]: new Date() };
  if (text) set[`items.${i}.text`] = cut(oneLine(text), 500);
  const upd = { $set: set };
  if (file) upd.$push = { [`items.${i}.files`]: file };
  await col("zq_verify").updateOne({ _id: r._id }, upd);
  return col("zq_verify").findOne({ _id: r._id });
}

const _burst = new Map();
/** A photo / file arrived and the seller is in a verification step. Called by zqConcierge.inboxMedia. */
export async function verifyMedia(from, media) {
  const p = digits(from);
  const st = await _state(p);
  if (!st) return false;
  const spec = VERIFY_ITEMS[st.key];
  if (!spec) return false;
  const r = await _record(p, st, { file: { file: media.file, mime: media.mime, name: media.name, size: media.size, at: new Date() } });
  if (!r) return false;
  const it = r.items.find(x => x.key === st.key);
  if (spec.type === "text") {                  // a photo while we asked for a link - keep it, ask again
    await sendText(p, `📎 Saved. For this step please *type* ${spec.ask.replace(/ - type it here$/, "")}, or tap ⏭ Skip.`);
    return true;
  }
  if (spec.many && (it.files || []).length < 6) {
    clearTimeout(_burst.get(p));
    _burst.set(p, setTimeout(() => {
      _burst.delete(p);
      sendButtons(p, { text: `✅ Got ${it.files.length >= 1 ? "your photo(s)" : "it"} for ${spec.label}. Send more, or tap Next.`, buttons: [B("zqv_next", "➡️ Next"), B("zqv_done", "✅ Finish")] }).catch(() => {});
    }, 4000));
    if (_burst.get(p)?.unref) _burst.get(p).unref();
    return true;
  }
  clearTimeout(_burst.get(p)); _burst.delete(p);
  await _next(p, r, st.key, `✅ ${spec.label} received.`);
  return true;
}

const START_RE = /^(verify|verification|get verified|verify me|verified badge|badge)[\s!.]*$/i;
/** Typed text / taps. Called first by zqConcierge.conciergeAction. */
export async function verifyAction(from, action) {
  const raw = String(action || "").trim();
  if (!raw) return false;
  const a = raw.toLowerCase();
  const p = digits(from);
  if (a.startsWith("zqv_go_")) return startSellerVerify(p, a.slice(7));
  if (a.startsWith("zqv_later_")) {
    await _setState(p, null);
    await sendButtons(p, { text: "👌 No problem. Type *verify* any time to send your documents.", buttons: [B("main_menu_back", "🏠 Main Menu")] });
    return true;
  }
  if (a === "zqv_more") {
    const s = await _seller(p);
    if (!s) return false;
    const { ref } = await requestVerification(s._id, { items: ["work", "qualification", "links"], by: "seller", source: "seller" });
    return startSellerVerify(p, ref);
  }
  if (a === "zqv_skip" || a === "zqv_next" || a === "zqv_done") {
    const st = await _state(p);
    if (!st) return startSellerVerify(p);
    const r = await col("zq_verify").findOne({ _id: st.ref });
    if (!r) { await _setState(p, null); return false; }
    if (a === "zqv_done") return (await _finish(p, r)) || true;
    if (a === "zqv_skip") {
      const i = r.items.findIndex(x => x.key === st.key);
      if (i >= 0) await col("zq_verify").updateOne({ _id: r._id }, { $set: { [`items.${i}.skipped`]: true } });
      const r2 = await col("zq_verify").findOne({ _id: r._id });
      return (await _next(p, r2, st.key)) || true;
    }
    return (await _next(p, r, st.key)) || true;
  }
  if (START_RE.test(raw)) { const done = await startSellerVerify(p); return done !== false; }
  // typed answer while in a step (fast path: only numbers we know are mid-step)
  const exp = ACTIVE.get(p);
  if (!exp || exp < Date.now()) return false;
  if (/^[a-z0-9]+(?:_[a-z0-9.\-]+)+$/i.test(raw) || /^(menu|main menu|hi|hello|hie|hey|0|00|#|cancel|stop)$/i.test(raw)) { await _setState(p, null); return false; }
  const st = await _state(p);
  if (!st) { ACTIVE.delete(p); return false; }
  const spec = VERIFY_ITEMS[st.key];
  const r = await _record(p, st, { text: raw });
  if (!r) return false;
  if (spec.type === "text") return (await _next(p, r, st.key, "✅ Saved.")) || true;
  await sendButtons(p, { text: `📝 Saved your note. Now please send ${spec.ask} - or tap ⏭ Skip.`, buttons: [B("zqv_skip", "⏭ Skip this"), B("zqv_done", "✅ Finish")] });
  return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// ADMIN DECISIONS
// ═════════════════════════════════════════════════════════════════════════════
export async function setItem(ref, key, status, { note = "", by = "admin" } = {}) {
  const r = await col("zq_verify").findOne({ _id: ref });
  if (!r) throw new Error("Request not found");
  const i = r.items.findIndex(x => x.key === key);
  if (i < 0) throw new Error("Item not found");
  await col("zq_verify").updateOne({ _id: ref }, { $set: { [`items.${i}.status`]: status, [`items.${i}.note`]: cut(oneLine(note), 300), [`items.${i}.reviewedBy`]: by, [`items.${i}.reviewedAt`]: new Date(), updatedAt: new Date() } });
  if (status === "redo") {
    await col("zq_verify").updateOne({ _id: ref }, { $set: { status: "asked" }, $unset: { [`items.${i}.skipped`]: "" } });
    const spec = VERIFY_ITEMS[key];
    const text = `🛡️ *ZimQuote verification* (${ref})\n\nPlease send ${spec.ask} again.${note ? `\n_${oneLine(note)}_` : ""}`;
    if (await _inWindow(r.phone)) await sendButtons(r.phone, { text, buttons: [B(`zqv_go_${ref.toLowerCase()}`, "📤 Send now"), B("zqc_ask", "💬 Ask a question")] });
    else await _notifyAny(r.phone, { text, ref: "ZimQuote verification", line: `Please send ${spec.label.replace(/^\S+\s/, "")} again for your Verified badge${note ? ": " + oneLine(note) : ""}. Reply VERIFY.` });
  }
}

/**
 * Give / remove the badge. Works with or without documents.
 * badges: ["verified", "id", "business"] (verified is always on when approving)
 */
export async function setBadge(supplierId, { on = true, badges = [], by = "admin", note = "", notify = true, review = null } = {}) {
  const s = await _seller(supplierId);
  if (!s) throw new Error("Seller not found");
  const list = on ? [...new Set(["verified", ...badges.filter(b => BADGES[b])])] : [];
  await col("supplierprofiles").updateOne({ _id: s._id }, { $set: {
    verified: !!on, verifiedAt: on ? new Date() : null, verifiedBy: on ? by : "", verifyBadges: list, verifyNote: cut(oneLine(note), 300)
  } });
  await col("zq_verify").updateMany({ supplierId: s._id, status: { $in: ["asked", "in_progress", "submitted"] } },
    { $set: { status: on ? "approved" : "closed", reviewedAt: new Date(), reviewedBy: by, updatedAt: new Date() } });
  try { const { invalidateRiderCache } = await import("./bikerDispatch.js"); invalidateRiderCache?.(s.phone); } catch (_) {}
  let rv = null;
  if (on && review && Number(review.rating) >= 1) rv = await addZimQuoteReview(s._id, review).catch(e => { console.warn("[VERIFY] review:", e.message); return null; });
  if (notify) {
    const p = digits(s.phone).startsWith("0") ? "263" + digits(s.phone).slice(1) : digits(s.phone);
    const text = on
      ? `🎉 *You're verified on ZimQuote!*\n\n${s.businessName || "Your listing"} now shows ${list.map(b => BADGES[b]).join(" · ")}.\n\nVerified listings are trusted more and picked first for customer jobs. Keep your prices and photos up to date!`
      : `ℹ️ Your ZimQuote ✅ Verified badge has been removed${note ? `: ${oneLine(note)}` : ""}. Type *verify* to send documents again.`;
    await _notifyAny(p, { text, ref: "ZimQuote verification", line: on ? `${s.businessName || "Your listing"} is now Verified on ZimQuote.` : `Your ZimQuote Verified badge was removed. Reply VERIFY to apply again.` }).catch(() => {});
    try { (await _concierge()).inboxAdd(p, { dir: "out", kind: "note", text: on ? `✅ Badge given: ${list.map(b => BADGES[b]).join(", ")}` : "Badge removed", by }); } catch (_) {}
  }
  return { list, review: rv };
}

/** A star review written by the ZimQuote team (shown as "ZimQuote check: …"). */
export async function addZimQuoteReview(supplierId, { rating, comment = "", by = "admin" } = {}) {
  const { recordReview } = await import("./reviews.js");
  const reviewer = digits(process.env.ZQ_REVIEW_PHONE || process.env.ZQ_SUPPORT_PHONE || "263789901058");
  const p = reviewer.startsWith("0") ? "263" + reviewer.slice(1) : reviewer;
  const txt = oneLine(comment);
  return recordReview({
    targetType: "supplier", targetId: supplierId, reviewerPhone: p, rating: Number(rating),
    comment: `ZimQuote check: ${txt || "checked by the ZimQuote team"}`.slice(0, 600), refKey: "zimquote", source: "zimquote", verified: true
  });
}

export default { VERIFY_ITEMS, DEFAULT_ITEMS, BADGES, requestVerification, requestVerificationMany, verifyAction, verifyMedia, startSellerVerify, setItem, setBadge, addZimQuoteReview, sellerKind };

/** Admin: put a photo from the 💬 Inbox into a seller's verification (no message sent). */
export async function attachInboxFile(supplierId, key, file, { by = "admin" } = {}) {
  if (!VERIFY_ITEMS[key]) throw new Error("Choose what the file is.");
  const s = await _seller(supplierId);
  if (!s) throw new Error("Seller not found");
  const p = digits(s.phone).startsWith("0") ? "263" + digits(s.phone).slice(1) : digits(s.phone);
  const m = await col("zq_inbox").findOne({ phone: p, "media.file": file });
  if (!m) throw new Error("That file isn't in this seller's Inbox conversation.");
  let r = await col("zq_verify").findOne({ supplierId: s._id, status: { $in: ["asked", "in_progress", "submitted"] } });
  if (!r) {
    const ref = _ref();
    await col("zq_verify").insertOne({ _id: ref, ref, supplierId: s._id, phone: p, name: s.businessName || "", kind: sellerKind(s), items: [], message: "",
      status: "submitted", by, source: "inbox", createdAt: new Date(), updatedAt: new Date(), submittedAt: new Date() });
    r = await col("zq_verify").findOne({ _id: ref });
  }
  let i = r.items.findIndex(x => x.key === key);
  if (i < 0) { await col("zq_verify").updateOne({ _id: r._id }, { $push: { items: { key, status: "received", files: [], text: "" } } }); i = r.items.length; }
  const f = { file, mime: m.media.mime, name: m.media.name, size: m.media.size, at: new Date(), addedBy: by };
  await col("zq_verify").updateOne({ _id: r._id }, { $push: { [`items.${i}.files`]: f }, $set: { [`items.${i}.status`]: "received", updatedAt: new Date() } });
  return r.ref;
}
