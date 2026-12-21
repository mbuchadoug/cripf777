// services/reviews.js
// ─── ZimQuote reviews - sellers, service providers, tutors, bikers, schools ──
//
// Buyer side (WhatsApp):
//   ⭐ Reviews  (on every profile / smart link)  →  rating summary + latest reviews
//   tap a star row (one tap)                     →  review saved straight away
//   type a short comment, or tap "No comment"    →  done ✅
//   Direct "rate us" link:  wa.me/<bot>?text=ZQ:REVIEW:<profileId>
//
// Owner side: the seller / tutor / biker / school (and its notification numbers)
// gets each new review on WhatsApp, and can type *reviews* any time to see them.
//
// Admin side: every review goes to the Live Activity feed + the admin numbers
// (services/adminActivity.js, type "review") with a "🚫 Hide review" button.
// Hidden reviews are not shown and not counted; the profile's rating /
// reviewCount are recalculated every time (routes/reviewsAdmin.js does the same).
//
// Wiring: chatbotEngine._handleIncomingMessageCore calls handleReviewMessage()
// FIRST, before search / city / number-reply handling, so a typed comment can
// never be taken as a search, a city or a menu number.
//
// Action ids (all lower-case):
//   rv_open_<t>_<id>        reviews screen         (t = s supplier-side, c school)
//   rv_more_<t>_<id>_<page> more reviews
//   rv_rate_<t>_<id>_<1-5>  star tapped
//   rv_skip_<t>_<id>        no comment
//   rv_undo_<t>_<id>        cancel this rating
//   rv_back_<t>_<id>        back to the profile
//   rv_mine_<t>_<id>        owner: my reviews
//   rv_link_<t>_<id>        owner: my "rate us" link
//   rv_adm_hide_<reviewId> / rv_adm_show_<reviewId>   admin numbers only
//   sc_review_<id>          (existing seller-menu row) → reviews screen
// ─────────────────────────────────────────────────────────────────────────────
import mongoose from "mongoose";
import Review from "../models/review.js";
import ReviewStat from "../models/reviewStat.js";
import SupplierProfile from "../models/supplierProfile.js";
import SchoolProfile from "../models/schoolProfile.js";
import { sendText, sendButtons, sendList } from "./metaSender.js";

const BOT_NUMBER = String(process.env.WHATSAPP_BOT_NUMBER || "263771143904").replace(/\D/g, "");
const PAGE = 5;
const COMMENT_MAX = 500;
const DAILY_LIMIT = 15;                    // reviews one phone may write per 24h
const COMMENT_WAIT_MS = 3 * 60 * 1000;     // owner/admin alert goes out after this if no comment
const STATE_TTL_MS = 30 * 60 * 1000;

const STAR_ROWS = [
  { n: 5, title: "⭐⭐⭐⭐⭐ Excellent", description: "5 stars - loved it" },
  { n: 4, title: "⭐⭐⭐⭐ Good",        description: "4 stars" },
  { n: 3, title: "⭐⭐⭐ Okay",          description: "3 stars" },
  { n: 2, title: "⭐⭐ Poor",            description: "2 stars" },
  { n: 1, title: "⭐ Very poor",         description: "1 star - not happy" }
];
const KIND_LABEL = {
  product: "seller", service: "service provider", hospitality: "place", tutor: "tutor",
  biker: "rider", school: "school"
};
const KIND_ICON = { product: "🏪", service: "🔧", hospitality: "🏨", tutor: "🧑‍🏫", biker: "🏍️", school: "🏫" };

// ── Small helpers ────────────────────────────────────────────────────────────
export function normPhone(raw = "") {
  let p = String(raw || "").replace(/\D+/g, "");
  if (p.startsWith("0") && p.length === 10) p = "263" + p.slice(1);
  if (p.length === 9 && /^7/.test(p)) p = "263" + p;
  return p;
}
function dispPhone(raw = "") {
  const d = normPhone(raw);
  return d.startsWith("263") && d.length === 12 ? `0${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : (d ? `+${d}` : "");
}
function maskPhone(raw = "") { const d = normPhone(raw); return d ? `•••${d.slice(-3)}` : "•••"; }
export function stars(n) { n = Math.max(1, Math.min(5, Math.round(Number(n) || 0))); return "⭐".repeat(n); }
function isId(s) { return /^[a-f0-9]{24}$/i.test(String(s || "")); }
function cut(s, n) { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; }
function fmtDate(d) {
  try { return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Africa/Harare" }); }
  catch (_) { return ""; }
}
function site() { return String(process.env.SITE_URL || "").replace(/\/$/, ""); }
function btn(id, title) { return { id, title: String(title).slice(0, 20) }; }

export function reviewLink(targetId) {
  return `https://wa.me/${BOT_NUMBER}?text=${encodeURIComponent("ZQ:REVIEW:" + String(targetId))}`;
}

// ── Target (the profile being reviewed) ─────────────────────────────────────
async function loadTarget(t, id) {
  if (!isId(id)) return null;
  if (t === "c") {
    const s = await SchoolProfile.findById(id).lean().catch(() => null);
    if (!s) return null;
    return {
      t: "c", type: "school", kind: "school", id: String(s._id), name: s.schoolName || "School",
      phones: [...new Set([s.phone, ...(s.notificationContacts || [])].map(normPhone).filter(Boolean))],
      rating: Number(s.rating) || 0, reviewCount: Number(s.reviewCount) || 0, doc: s
    };
  }
  const p = await SupplierProfile.findById(id).lean().catch(() => null);
  if (!p) return null;
  const kind = p.profileType || "product";
  const name = kind === "biker" ? (p.riderDisplayName || p.businessName || "Rider") : (p.businessName || "Seller");
  return {
    t: "s", type: "supplier", kind, id: String(p._id), name,
    phones: [...new Set([p.phone, ...(p.notificationContacts || [])].map(normPhone).filter(Boolean))],
    rating: Number(p.rating) || 0, reviewCount: Number(p.reviewCount) || 0, doc: p
  };
}
async function findTargetAnyType(id) {
  return (await loadTarget("s", id)) || (await loadTarget("c", id));
}
function tFor(targetType) { return targetType === "school" ? "c" : "s"; }

// ── Session (UserSession.tempData.rv) ───────────────────────────────────────
async function _sessModel() { return (await import("../models/userSession.js")).default; }
async function getRvState(phone) {
  try {
    const S = await _sessModel();
    const s = await S.findOne({ phone: normPhone(phone) }, { "tempData.rv": 1 }).lean();
    const rv = s?.tempData?.rv;
    if (!rv?.state) return null;
    if (Date.now() - new Date(rv.at || 0).getTime() > STATE_TTL_MS) { await clearRvState(phone); return null; }
    return rv;
  } catch (_) { return null; }
}
async function setRvState(phone, rv) {
  const S = await _sessModel();
  await S.updateOne({ phone: normPhone(phone) }, { $set: { "tempData.rv": { ...rv, at: new Date() } } }, { upsert: true });
}
async function clearRvState(phone) {
  try { const S = await _sessModel(); await S.updateOne({ phone: normPhone(phone) }, { $unset: { "tempData.rv": "" } }); } catch (_) {}
}

// ═════════════════════════════════════════════════════════════════════════════
// RATING MATHS
// ═════════════════════════════════════════════════════════════════════════════
async function ensureBaseline(target) {
  try {
    await ReviewStat.updateOne(
      { targetId: new mongoose.Types.ObjectId(target.id) },
      { $setOnInsert: {
          targetType: target.type, targetId: new mongoose.Types.ObjectId(target.id),
          legacyCount: Math.max(0, Math.round(target.reviewCount || 0)),
          legacySum: Math.max(0, (target.rating || 0) * (target.reviewCount || 0))
      } },
      { upsert: true });
  } catch (e) { if (e?.code !== 11000) console.warn("[REVIEWS] baseline:", e.message); }
}

/** Recalculate rating + reviewCount on the profile from visible reviews (+ old baseline). */
export async function recomputeTarget(targetType, targetId) {
  try {
    const oid = new mongoose.Types.ObjectId(String(targetId));
    const stat = await ReviewStat.findOne({ targetId: oid }).lean();
    const agg = await Review.aggregate([
      { $match: { targetId: oid, status: "visible" } },
      { $group: { _id: "$rating", n: { $sum: 1 } } }
    ]);
    let count = 0, sum = 0; const dist = {};
    for (const g of agg) { dist[String(g._id)] = g.n; count += g.n; sum += g._id * g.n; }
    const total = (stat?.legacyCount || 0) + count;
    const avg = total ? ((stat?.legacySum || 0) + sum) / total : 0;
    const rating = Math.round(avg * 100) / 100;
    const Model = targetType === "school" ? SchoolProfile : SupplierProfile;
    await Model.updateOne({ _id: oid }, { $set: { rating, reviewCount: total } });
    await ReviewStat.updateOne({ targetId: oid },
      { $set: { count, avg: rating, dist }, $setOnInsert: { targetType, legacyCount: 0, legacySum: 0 } }, { upsert: true });
    if (targetType === "supplier") {
      try { const { updateSupplierCredibility } = await import("./supplierRatings.js"); await updateSupplierCredibility(oid); } catch (_) {}
    }
    return { rating, reviewCount: total, written: count };
  } catch (e) {
    console.warn("[REVIEWS] recompute:", e.message);
    return null;
  }
}

/**
 * Save (or update) a review. Used by the WhatsApp flow and by order / biker-job ratings.
 * @returns {{review, isNew, prev}|null}
 */
export async function recordReview({ targetType = "supplier", targetId, reviewerPhone, rating, comment, refKey = "profile",
  source = "profile", verified = false }) {
  const target = await loadTarget(tFor(targetType), String(targetId));
  if (!target) return null;
  const phone = normPhone(reviewerPhone);
  const n = Math.max(1, Math.min(5, Math.round(Number(rating) || 0)));
  if (!phone || !n) return null;
  await ensureBaseline(target);
  const filter = { targetId: new mongoose.Types.ObjectId(target.id), reviewerPhone: phone, refKey };
  const prev = await Review.findOne(filter).lean();
  const $set = {
    targetType: target.type, targetKind: target.kind, targetName: target.name,
    rating: n, source, verified: !!verified || !!prev?.verified,
    ownerNotifiedAt: null, adminNotifiedAt: null
  };
  if (comment !== undefined) $set.comment = cut(comment, COMMENT_MAX);
  if (prev) $set.editedAt = new Date();
  const review = await Review.findOneAndUpdate(filter, { $set, $setOnInsert: { status: "visible" } },
    { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
  await recomputeTarget(target.type, target.id);
  return { review, isNew: !prev, prev, target };
}

/** Add/replace the comment on an existing review (e.g. biker "anything to add?" note). */
export async function attachComment({ targetId, reviewerPhone, refKey, comment }) {
  try {
    const filter = { reviewerPhone: normPhone(reviewerPhone), refKey };
    // "order:<id>" / "job:<id>" are unique on their own; the profile id is only needed for "profile"
    if (refKey === "profile" || !refKey) filter.targetId = new mongoose.Types.ObjectId(String(targetId));
    const r = await Review.findOneAndUpdate(filter,
      { $set: { comment: cut(comment, COMMENT_MAX) } }, { new: true }).lean();
    return r;
  } catch (_) { return null; }
}

/** Admin: hide (reverse) or restore a review. */
export async function setReviewStatus(reviewId, status, { by = "admin", reason = "" } = {}) {
  if (!isId(reviewId) || !["visible", "hidden"].includes(status)) return null;
  const $set = status === "hidden"
    ? { status, hiddenBy: by, hiddenAt: new Date(), hideReason: cut(reason, 200) }
    : { status, hiddenBy: "", hiddenAt: null, hideReason: "" };
  const r = await Review.findByIdAndUpdate(reviewId, { $set }, { new: true }).lean();
  if (!r) return null;
  const totals = await recomputeTarget(r.targetType, r.targetId);
  return { review: r, totals };
}
export async function deleteReview(reviewId) {
  if (!isId(reviewId)) return null;
  const r = await Review.findByIdAndDelete(reviewId).lean();
  if (!r) return null;
  const totals = await recomputeTarget(r.targetType, r.targetId);
  return { review: r, totals };
}

// ═════════════════════════════════════════════════════════════════════════════
// NOTIFICATIONS
// ═════════════════════════════════════════════════════════════════════════════
const _timers = new Map();

async function _lastSeen(phone) {
  try {
    const PhoneContact = (await import("../models/phoneContact.js")).default;
    const c = await PhoneContact.findOne({ phone: normPhone(phone) }, { updatedAt: 1 }).lean();
    return c?.updatedAt ? new Date(c.updatedAt).getTime() : 0;
  } catch (_) { return 0; }
}
async function _ownerWindowOpen(phone) { return Date.now() - (await _lastSeen(phone)) < 23 * 3600 * 1000; }

function _sourceLabel(s) {
  return { profile: "profile", smart_link: "smart link", review_link: "review link", order: "after an order", job: "after a delivery" }[s] || "profile";
}

async function notifyOwner(review, target, totals) {
  const sum = totals || { rating: target.rating, reviewCount: target.reviewCount };
  const overall = `${Number(sum.rating || 0).toFixed(1)}/5 from ${sum.reviewCount || 0} rating${sum.reviewCount === 1 ? "" : "s"}`;
  const label = review.editedAt ? "Updated review" : "New review";
  const text =
    `${stars(review.rating)} *${label} for ${target.name}*\n` +
    `${review.rating}/5${review.verified ? " · ✔ verified customer" : ""}\n` +
    (review.comment ? `\n"${cut(review.comment, 600)}"\n` : "\n_(no comment)_\n") +
    `- Customer ${maskPhone(review.reviewerPhone)} · ${_sourceLabel(review.source)}\n\n` +
    `📊 Your rating: *${overall}*` +
    (review.rating <= 2 ? `\n\n💡 Tip: reach out and fix it - a quick, polite follow-up often turns a bad review around.` : "");
  const tplName = process.env.ZQ_REVIEW_TEMPLATE || "";
  for (const to of target.phones) {
    if (to === normPhone(review.reviewerPhone)) continue;
    try {
      if (await _ownerWindowOpen(to)) {
        await sendButtons(to, { text: text.slice(0, 1020), buttons: [
          btn(`rv_mine_${target.t}_${target.id}`, "📖 All my reviews"),
          btn(`rv_link_${target.t}_${target.id}`, "🔗 My review link")
        ] });
      } else if (tplName) {
        const { _sendTemplate } = await import("./buyerRequestNotifications.js");
        await _sendTemplate(to, tplName, [
          cut(target.name, 60), `${stars(review.rating)} ${review.rating}/5`, cut(review.comment || "-", 300), overall
        ]);
      } else {
        await sendText(to, text + "\n\nReply *reviews* to see all your reviews.");
      }
    } catch (e) {
      console.warn(`[REVIEWS] owner notify ${to}: ${e?.response?.data?.error?.message || e.message}`);
      try { await sendText(to, text + "\n\nReply *reviews* to see all your reviews."); } catch (_) {}
    }
  }
}

async function notifyAdmins(review, target) {
  try {
    const { adminActivity } = await import("./adminActivity.js");
    const flags = [];
    if (/https?:\/\/|www\.|\.co\.|\.com/i.test(review.comment || "")) flags.push("⚠️ has a link");
    if (/(\+?263|0)7\d[\s-]?\d{3}[\s-]?\d{3,4}/.test(review.comment || "")) flags.push("⚠️ has a phone number");
    await adminActivity({
      type: "review",
      kind: `review_${target.kind}`,
      phone: review.reviewerPhone,
      title: `${stars(review.rating)} ${review.rating}/5 for ${target.name} (${KIND_LABEL[target.kind] || target.kind})`,
      detail: [review.comment ? `"${String(review.comment).trim()}"` : "no comment", review.editedAt ? "updated" : "", _sourceLabel(review.source), ...flags]
        .filter(Boolean).join(" · "),
      link: `/zq-admin/reviews?id=${review._id}`,
      subject: `${review._id}|${review.rating}|${(review.comment || "").length}`,
      buttons: [btn(`rv_adm_hide_${review._id}`, "🚫 Hide review")]
    });
  } catch (e) { console.warn("[REVIEWS] admin notify:", e.message); }
}

/** Send owner + admin alerts once for the current version of a review. */
export async function notifyReview(reviewId, { owner = true, admin = true } = {}) {
  try {
    const t = _timers.get(String(reviewId)); if (t) { clearTimeout(t); _timers.delete(String(reviewId)); }
    const r = await Review.findById(reviewId).lean();
    if (!r || r.status !== "visible") return;
    const target = await loadTarget(tFor(r.targetType), String(r.targetId));
    if (!target) return;
    const stat = await ReviewStat.findOne({ targetId: r.targetId }).lean();
    const totals = { rating: target.rating, reviewCount: target.reviewCount, written: stat?.count };
    const upd = {};
    if (owner && !r.ownerNotifiedAt) { await notifyOwner(r, target, totals); upd.ownerNotifiedAt = new Date(); }
    if (admin && !r.adminNotifiedAt) { await notifyAdmins(r, target); upd.adminNotifiedAt = new Date(); }
    if (Object.keys(upd).length) await Review.updateOne({ _id: r._id }, { $set: upd });
  } catch (e) { console.warn("[REVIEWS] notify:", e.message); }
}
function scheduleNotify(reviewId, opts) {
  const key = String(reviewId);
  const old = _timers.get(key); if (old) clearTimeout(old);
  const t = setTimeout(() => { _timers.delete(key); notifyReview(key, opts).catch(() => {}); }, COMMENT_WAIT_MS);
  if (t.unref) t.unref();
  _timers.set(key, t);
}

// ═════════════════════════════════════════════════════════════════════════════
// WHATSAPP SCREENS
// ═════════════════════════════════════════════════════════════════════════════
function _reviewLine(r) {
  const who = `${r.verified ? "✔ " : ""}Customer ${maskPhone(r.reviewerPhone)}`;
  // Full comment - never shortened (comments are capped at COMMENT_MAX when written)
  return `${stars(r.rating)}${r.comment ? ` "${String(r.comment).trim()}"` : ""}\n   _${who} · ${fmtDate(r.createdAt)}_`;
}

async function _summary(target) {
  const n = target.reviewCount || 0;
  if (!n) return `No reviews yet - be the first to rate ${KIND_LABEL[target.kind] === "school" ? "this school" : target.name}!`;
  return `⭐ *${Number(target.rating).toFixed(1)} / 5* from ${n} rating${n === 1 ? "" : "s"}`;
}

export async function showReviews(from, t, id, { page = 0, intro = "" } = {}) {
  const target = await loadTarget(t, id);
  if (!target) { await sendText(from, "❌ This profile is no longer available."); return true; }
  const me = normPhone(from);
  const q = { targetId: new mongoose.Types.ObjectId(target.id), status: "visible" };
  const [list, total, mine] = await Promise.all([
    Review.find(q).sort({ createdAt: -1 }).skip(page * PAGE).limit(PAGE).lean(),
    Review.countDocuments(q),
    Review.findOne({ targetId: q.targetId, reviewerPhone: me, refKey: "profile" }).lean()
  ]);

  const isOwner = target.phones.includes(me);
  const head = `${KIND_ICON[target.kind] || "⭐"} *Reviews - ${target.name}*\n${await _summary(target)}`;
  // Every review is shown in FULL. A WhatsApp menu body holds ~1,000 characters,
  // so when the reviews are longer they go out as their own message first
  // (up to 4,096 characters - a page of 5 full reviews always fits).
  let reviewsBlock = "";
  if (list.length) {
    reviewsBlock = list.map(_reviewLine).join("\n\n");
    if (total > (page + 1) * PAGE) reviewsBlock += `\n\n_${total - (page + 1) * PAGE} more - tap *📖 More reviews*_`;
  }
  let body = (intro ? intro + "\n\n" : "") + head + (reviewsBlock ? "\n\n" + reviewsBlock : "");
  const tail = isOwner
    ? "\n\n_This is your own profile - customers rate you here._"
    : mine
      ? `\n\nYou rated this ${stars(mine.rating)} on ${fmtDate(mine.updatedAt || mine.createdAt)}. Tap a star to update it.`
      : `\n\n👇 *Tap Rate to add yours* - one tap, takes 5 seconds.`;
  if ((body + tail).length > 1000) {
    await sendText(from, ((intro ? intro + "\n\n" : "") + head + "\n\n" + reviewsBlock).slice(0, 4090));
    body = `⭐ *${target.name}*${(target.reviewCount || 0) > 0 ? ` · ${Number(target.rating).toFixed(1)}/5` : ""}`;
  }
  if (isOwner) {
    await sendButtons(from, { text: (body + tail).slice(0, 1020), buttons: [
      btn(`rv_link_${t}_${target.id}`, "🔗 My review link"),
      btn(`rv_back_${t}_${target.id}`, "⬅ Back")
    ] });
    return true;
  }
  body += tail;

  const rows = STAR_ROWS.map(s => ({ id: `rv_rate_${t}_${target.id}_${s.n}`, title: s.title, description: s.description }));
  if (total > (page + 1) * PAGE) rows.push({ id: `rv_more_${t}_${target.id}_${page + 1}`, title: "📖 More reviews", description: `Next ${Math.min(PAGE, total - (page + 1) * PAGE)}` });
  rows.push({ id: `rv_back_${t}_${target.id}`, title: "⬅ Back to profile" });
  rows.push({ id: "main_menu_back", title: "🏠 Main Menu" });
  await sendList(from, { text: body.slice(0, 1020), buttonLabel: "⭐ Rate", sections: [{ title: "Your rating", rows }] });
  return true;
}

async function _rate(from, t, id, n, { source = "profile" } = {}) {
  const target = await loadTarget(t, id);
  if (!target) { await sendText(from, "❌ This profile is no longer available."); return true; }
  const me = normPhone(from);
  if (target.phones.includes(me)) {
    await sendButtons(from, { text: "🙂 You can't rate your own profile.\n\nShare your review link with customers instead - they tap it and rate you in seconds.",
      buttons: [btn(`rv_link_${t}_${target.id}`, "🔗 My review link"), btn("main_menu_back", "🏠 Main Menu")] });
    return true;
  }
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const recent = await Review.countDocuments({ reviewerPhone: me, updatedAt: { $gte: since } }).catch(() => 0);
  const existing = await Review.findOne({ targetId: new mongoose.Types.ObjectId(target.id), reviewerPhone: me, refKey: "profile" }).lean();
  if (!existing && recent >= DAILY_LIMIT) {
    await sendText(from, "⚠️ You've written a lot of reviews today. Please try again tomorrow.");
    return true;
  }
  const res = await recordReview({ targetType: target.type, targetId: target.id, reviewerPhone: me, rating: n, source });
  if (!res) { await sendText(from, "❌ Sorry, we couldn't save that. Please try again."); return true; }
  await setRvState(me, {
    state: "comment", t, id: target.id, reviewId: String(res.review._id), isNew: res.isNew, source,
    prev: res.prev ? { rating: res.prev.rating, comment: res.prev.comment || "" } : null
  });
  scheduleNotify(res.review._id);
  await sendButtons(from, {
    text:
      `${stars(n)} *Saved - ${n}/5 for ${target.name}.* Thank you!\n\n` +
      `✍️ Want to add a comment? Just *type it now* - what was good or bad (up to *${COMMENT_MAX} characters*).\n` +
      (res.prev?.comment ? `\n_Your earlier comment: "${String(res.prev.comment).trim()}" - type a new one to replace it._\n` : "") +
      `\nOr tap *No comment* to finish.`,
    buttons: [btn(`rv_skip_${t}_${target.id}`, "✅ No comment"), btn(`rv_undo_${t}_${target.id}`, "↩️ Undo rating")]
  });
  return true;
}

async function _finish(from, rv, { comment } = {}) {
  await clearRvState(from);
  const r = rv.reviewId ? await Review.findById(rv.reviewId).lean() : null;
  if (!r) { await sendText(from, "ℹ️ That rating was removed. Tap ⭐ Reviews on the profile to rate again."); return true; }
  if (comment !== undefined) {
    await Review.updateOne({ _id: r._id }, { $set: { comment: cut(comment, COMMENT_MAX), ownerNotifiedAt: null, adminNotifiedAt: null } });
  } else if (rv.prev?.comment && !r.comment) {
    // updated stars without a new comment → keep the earlier comment
    await Review.updateOne({ _id: r._id }, { $set: { comment: rv.prev.comment } });
  }
  notifyReview(r._id).catch(() => {});
  const target = await loadTarget(rv.t, rv.id);
  const name = target?.name || "them";
  await sendButtons(from, {
    text: `✅ *Your review is live* - thanks for helping other people choose well.\n\n${stars(r.rating)} ${name}` +
      (comment ? `\n"${String(comment).trim()}"` : ""),
    buttons: [btn(`rv_back_${rv.t}_${rv.id}`, "⬅ Back to profile"), btn(`rv_open_${rv.t}_${rv.id}`, "⭐ See reviews"), btn("main_menu_back", "🏠 Main Menu")]
  });
  return true;
}

async function _undo(from, t, id) {
  const rv = await getRvState(from);
  await clearRvState(from);
  const me = normPhone(from);
  const r = await Review.findOne({ targetId: new mongoose.Types.ObjectId(String(id)), reviewerPhone: me, refKey: "profile" }).lean();
  if (r) {
    const tmr = _timers.get(String(r._id)); if (tmr) { clearTimeout(tmr); _timers.delete(String(r._id)); }
    if (rv?.reviewId === String(r._id) && rv.prev) {
      await Review.updateOne({ _id: r._id }, { $set: { rating: rv.prev.rating, comment: rv.prev.comment || "",
        ownerNotifiedAt: r.ownerNotifiedAt || new Date(), adminNotifiedAt: r.adminNotifiedAt || new Date() } });
    } else {
      await Review.deleteOne({ _id: r._id });
    }
    await recomputeTarget(r.targetType, r.targetId);
  }
  await sendButtons(from, { text: "↩️ Done - your rating was undone.", buttons: [
    btn(`rv_back_${t}_${id}`, "⬅ Back to profile"), btn("main_menu_back", "🏠 Main Menu")] });
  return true;
}

async function _back(from, t, id) {
  await clearRvState(from);
  const target = await loadTarget(t, id);
  if (!target) { await sendText(from, "❌ This profile is no longer available."); return true; }
  const action = target.type === "school" ? `sfaq_back_${target.id}`
    : target.kind === "tutor" ? `tutor_open_${target.id}`
    : target.kind === "biker" ? `biker_viewrider_${target.id}`
    : `sc_back_${target.id}`;
  try {
    // Going back is not a new profile visit - no "someone viewed you" alert.
    const { navStore } = await import("./navContext.js");
    const st = navStore.getStore(); if (st) st.replay = true;
    const { handleIncomingMessage } = await import("./chatbotEngine.js");
    await handleIncomingMessage({ from, action });
  } catch (e) {
    console.warn("[REVIEWS] back:", e.message);
    await sendButtons(from, { text: `${target.name}`, buttons: [btn(`rv_open_${t}_${id}`, "⭐ Reviews"), btn("main_menu_back", "🏠 Main Menu")] });
  }
  return true;
}

// ── Owner screens ────────────────────────────────────────────────────────────
export async function showOwnerReviews(from, t, id) {
  const target = await loadTarget(t, id);
  if (!target) { await sendText(from, "❌ Profile not found."); return true; }
  const q = { targetId: new mongoose.Types.ObjectId(target.id), status: "visible" };
  const list = await Review.find(q).sort({ createdAt: -1 }).limit(8).lean();
  let body = `⭐ *My reviews - ${target.name}*\n${await _summary(target)}`;
  // Full reviews, never shortened; long lists go out as their own message first.
  const lines = [];
  for (const r of list) {
    const l = _reviewLine(r);
    if ((body + "\n\n" + lines.concat(l).join("\n\n")).length > 3900) break;
    lines.push(l);
  }
  body += lines.length ? "\n\n" + lines.join("\n\n") : "\n\nNo written reviews yet.";
  const tip = `💡 Happy customers rarely review unless asked. Send them your review link - one tap and they're rating you.`;
  if ((body + "\n\n" + tip).length > 1000) { await sendText(from, body); body = tip; }
  else body += "\n\n" + tip;
  await sendButtons(from, { text: body.slice(0, 1020), buttons: [btn(`rv_link_${t}_${target.id}`, "🔗 My review link"), btn("main_menu_back", "🏠 Main Menu")] });
  return true;
}
async function sendReviewLink(from, t, id) {
  const target = await loadTarget(t, id);
  if (!target) { await sendText(from, "❌ Profile not found."); return true; }
  await sendText(from, `🔗 *Your review link - ${target.name}*\n\nForward the message below to customers after a sale, lesson or delivery 👇`);
  await sendText(from,
    `Hi! 👋 Thank you for choosing *${target.name}*.\n` +
    `Please rate us on ZimQuote - it takes 5 seconds:\n${reviewLink(target.id)}`);
  return true;
}
async function _ownerProfiles(phone) {
  const p = normPhone(phone);
  const [sups, schools] = await Promise.all([
    SupplierProfile.find({ $or: [{ phone: p }, { notificationContacts: p }] }, { _id: 1, businessName: 1, riderDisplayName: 1, profileType: 1 }).limit(5).lean().catch(() => []),
    SchoolProfile.find({ $or: [{ phone: p }, { notificationContacts: p }] }, { _id: 1, schoolName: 1 }).limit(5).lean().catch(() => [])
  ]);
  return [
    ...sups.map(s => ({ t: "s", id: String(s._id), name: s.profileType === "biker" ? (s.riderDisplayName || s.businessName) : s.businessName })),
    ...schools.map(s => ({ t: "c", id: String(s._id), name: s.schoolName }))
  ].filter(x => x.name);
}

// ── Admin from WhatsApp ──────────────────────────────────────────────────────
async function _adminSet(from, reviewId, status) {
  const { isAdminAlertPhone } = await import("./adminActivity.js");
  if (!isAdminAlertPhone(from)) return false;
  const res = await setReviewStatus(reviewId, status, { by: dispPhone(from) });
  if (!res) { await sendText(from, "❌ Review not found."); return true; }
  const r = res.review, tot = res.totals;
  await sendButtons(from, {
    text: `${status === "hidden" ? "🚫 *Review hidden*" : "✅ *Review restored*"}\n${stars(r.rating)} for ${r.targetName}` +
      (r.comment ? `\n"${String(r.comment).trim()}"` : "") +
      (tot ? `\n\n${r.targetName} is now ${Number(tot.rating).toFixed(1)}/5 (${tot.reviewCount}).` : ""),
    buttons: [status === "hidden" ? btn(`rv_adm_show_${r._id}`, "↩️ Restore") : btn(`rv_adm_hide_${r._id}`, "🚫 Hide again")]
  });
  return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// ENTRY POINT - called first for every message (chatbotEngine core)
// ═════════════════════════════════════════════════════════════════════════════
export async function handleReviewMessage({ from, action }) {
  try {
    const raw = typeof action === "string" ? action.trim() : "";
    if (!raw || raw === "__document_uploaded__") return false;
    const a = raw.toLowerCase();
    let m;

    // ── Taps ────────────────────────────────────────────────────────────────
    if ((m = a.match(/^sc_review_([a-f0-9]{24})$/))) { await clearRvState(from); return showReviews(from, "s", m[1]); }
    if (a.startsWith("rv_")) {
      if ((m = a.match(/^rv_open_([sc])_([a-f0-9]{24})$/)))          { await clearRvState(from); return showReviews(from, m[1], m[2]); }
      if ((m = a.match(/^rv_more_([sc])_([a-f0-9]{24})_(\d{1,3})$/))) return showReviews(from, m[1], m[2], { page: Number(m[3]) });
      if ((m = a.match(/^rv_rate_([sc])_([a-f0-9]{24})_([1-5])$/)))  {
        const prior = await getRvState(from);
        // finishing the previous rating first (a different profile) → send its alerts now
        if (prior?.reviewId && prior.id !== m[2]) notifyReview(prior.reviewId).catch(() => {});
        return _rate(from, m[1], m[2], Number(m[3]), { source: (prior?.id === m[2] && prior?.source) || "profile" });
      }
      if ((m = a.match(/^rv_skip_([sc])_([a-f0-9]{24})$/))) {
        const rv = await getRvState(from);
        if (rv?.id === m[2]) return _finish(from, rv);
        return showReviews(from, m[1], m[2], { intro: "✅ Thanks - your rating is saved." });
      }
      if ((m = a.match(/^rv_undo_([sc])_([a-f0-9]{24})$/)))  return _undo(from, m[1], m[2]);
      if ((m = a.match(/^rv_back_([sc])_([a-f0-9]{24})$/)))  return _back(from, m[1], m[2]);
      if ((m = a.match(/^rv_mine_([sc])_([a-f0-9]{24})$/)))  { await clearRvState(from); return showOwnerReviews(from, m[1], m[2]); }
      if ((m = a.match(/^rv_link_([sc])_([a-f0-9]{24})$/)))  return sendReviewLink(from, m[1], m[2]);
      if ((m = a.match(/^rv_adm_(hide|show)_([a-f0-9]{24})$/))) return _adminSet(from, m[2], m[1] === "hide" ? "hidden" : "visible");
      return false;
    }

    // ── Direct review link: ZQ:REVIEW:<profileId> ──────────────────────────
    if ((m = raw.match(/ZQ:REVIEW:([a-f0-9]{24})/i))) {
      await clearRvState(from);
      const target = await findTargetAnyType(m[1].toLowerCase());
      if (!target) { await sendText(from, "❌ This review link is no longer active. Type *menu* to browse ZimQuote."); return true; }
      await setRvState(from, { state: "browse", t: target.t, id: target.id, source: "review_link" });
      return showReviews(from, target.t, target.id, { intro: `👋 Hi! *${target.name}* would love your feedback.` });
    }

    // ── Owner shortcut: "reviews" / "my reviews" ───────────────────────────
    if (/^(my\s+)?reviews?$/.test(a)) {
      const mine = await _ownerProfiles(from);
      if (mine.length === 1) return showOwnerReviews(from, mine[0].t, mine[0].id);
      if (mine.length > 1) {
        await sendList(from, "⭐ Which profile's reviews?", mine.slice(0, 9).map(p => ({ id: `rv_mine_${p.t}_${p.id}`, title: cut(p.name, 24) })));
        return true;
      }
      return false;                         // not an owner → normal handling
    }

    // ── Typed comment while a rating is waiting for one ───────────────────
    const rv = await getRvState(from);
    if (rv?.state !== "comment") return false;
    const _isButtonOrLink = !/\s/.test(raw) && /^[a-z0-9]+(?:[_:][a-z0-9.\-]+)+$/i.test(raw);   // sc_quote_<id>, ZQ:S:slug…
    if (_isButtonOrLink || /^(hi|hie|hello|hey|menu|main menu|start|home|back|help|0|00|#)$/i.test(a)) {
      // leaving: keep the rating, send its alerts, let the normal flow handle the word
      await clearRvState(from);
      notifyReview(rv.reviewId).catch(() => {});
      return false;
    }
    if (/^(cancel|stop|undo)$/i.test(a)) return _undo(from, rv.t, rv.id);
    if (/^(skip|no|none|nothing|no comment|n\/a|na|ok|okay)$/i.test(a)) return _finish(from, rv);
    if (raw.length > COMMENT_MAX) {
      await sendButtons(from, { text: `✂️ Your comment is *${raw.length} characters* - the limit is *${COMMENT_MAX}*.\n\nPlease shorten it and send it again, or tap *No comment* (your stars are already saved).`,
        buttons: [btn(`rv_skip_${rv.t}_${rv.id}`, "✅ No comment"), btn(`rv_undo_${rv.t}_${rv.id}`, "↩️ Undo rating")] });
      return true;
    }
    if (raw.length < 3 || /^\d{1,2}$/.test(raw)) {
      await sendButtons(from, { text: "✍️ Please type a few words about your experience, or tap *No comment*.",
        buttons: [btn(`rv_skip_${rv.t}_${rv.id}`, "✅ No comment"), btn(`rv_undo_${rv.t}_${rv.id}`, "↩️ Undo rating")] });
      return true;
    }
    return _finish(from, rv, { comment: raw });
  } catch (e) {
    console.error("[REVIEWS] handler:", e.message);
    return false;                           // never block the normal bot
  }
}

/** Compact "⭐ Reviews" strip for profiles whose buttons are already full. */
export async function sendReviewsStrip(from, t, id, { name = "", rating = 0, count = 0 } = {}) {
  try {
    const text = count > 0
      ? `⭐ *${Number(rating).toFixed(1)}/5* from ${count} rating${count === 1 ? "" : "s"}${name ? ` for ${name}` : ""}.\nRead what others say, or add yours in one tap.`
      : `⭐ No reviews yet${name ? ` for ${name}` : ""} - be the first to rate${name ? "" : " them"}.`;
    await sendButtons(from, { text, buttons: [btn(`rv_open_${t}_${id}`, "⭐ Reviews & rating")] });
  } catch (e) { console.warn("[REVIEWS] strip:", e.message); }
}
