// routes/reviewsAdmin.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote Admin → ⭐ REVIEWS
//
// Registered from routes/supplierAdmin.js (same router, login and layout):
//   import { registerReviewsAdminRoutes } from "./reviewsAdmin.js";
//   registerReviewsAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat });
//
//   GET  /zq-admin/reviews                  all reviews (filters: type, status, stars, search, profile)
//   POST /zq-admin/reviews/:id/hide         reverse a review (not shown, not counted)
//   POST /zq-admin/reviews/:id/restore      show it again
//   POST /zq-admin/reviews/:id/delete       remove for good
//   POST /zq-admin/reviews/recount/:targetId   recalculate one profile's rating
//
// Every change recalculates the profile's rating + reviewCount (services/reviews.js).
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";
import Review from "../models/review.js";
import ReviewStat from "../models/reviewStat.js";
import { setReviewStatus, deleteReview, recomputeTarget, reviewLink, stars } from "../services/reviews.js";

const KIND = {
  product: ["🏪", "Seller"], service: ["🔧", "Service"], hospitality: ["🏨", "Hospitality"],
  tutor: ["🧑‍🏫", "Tutor"], biker: ["🏍️", "Biker"], school: ["🏫", "School"]
};
const fmt = d => d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" }) : "-";
const disp = p => { const d = String(p || "").replace(/\D/g, ""); return d.startsWith("263") && d.length === 12 ? `0${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : d; };
const isId = s => /^[a-f0-9]{24}$/i.test(String(s || ""));

function profileLink(r) {
  return r.targetType === "school" ? `/zq-admin/schools/${r.targetId}` : `/zq-admin/suppliers/${r.targetId}`;
}
function backTo(req) {
  const ref = String(req.get("referer") || "");
  return /\/zq-admin\/reviews/.test(ref) ? ref.replace(/[?&](ok|err)=[^&]*/g, "") : "/zq-admin/reviews";
}
function withMsg(url, key, msg) { return url + (url.includes("?") ? "&" : "?") + key + "=" + encodeURIComponent(msg); }

export function registerReviewsAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat }) {

  router.get("/reviews", requireSupplierAdmin, async (req, res) => {
    try {
      const { type = "", status = "", low = "", q = "", target = "", id = "" } = req.query;
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = 40;
      const f = {};
      if (isId(id)) f._id = new mongoose.Types.ObjectId(id);
      if (isId(target)) f.targetId = new mongoose.Types.ObjectId(target);
      if (KIND[type]) f.targetKind = type;
      if (status === "hidden" || status === "visible") f.status = status;
      if (low === "1") f.rating = { $lte: 2 };
      if (q) {
        const rx = { $regex: String(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
        f.$or = [{ targetName: rx }, { comment: rx }, { reviewerPhone: rx }];
      }
      const day = new Date(); day.setHours(0, 0, 0, 0);
      const [rows, total, cAll, cToday, cHidden, cLow, avgAgg, tStat] = await Promise.all([
        Review.find(f).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
        Review.countDocuments(f),
        Review.countDocuments({}),
        Review.countDocuments({ createdAt: { $gte: day } }),
        Review.countDocuments({ status: "hidden" }),
        Review.countDocuments({ status: "visible", rating: { $lte: 2 } }),
        Review.aggregate([{ $match: { status: "visible" } }, { $group: { _id: null, a: { $avg: "$rating" } } }]),
        isId(target) ? ReviewStat.findOne({ targetId: new mongoose.Types.ObjectId(target) }).lean() : null
      ]);
      const avg = avgAgg[0]?.a ? avgAgg[0].a.toFixed(2) : "-";

      const qs = (over = {}) => {
        const p = { type, status, low, q, target, ...over };
        return "?" + Object.entries(p).filter(([, v]) => v !== "" && v != null).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
      };
      const chip = (label, over, on) => `<a class="btn btn-sm ${on ? "btn-blue" : "btn-gray"}" href="/zq-admin/reviews${qs({ ...over, page: "" })}">${label}</a>`;

      const typeChips = [chip("All", { type: "" }, !type),
        ...Object.entries(KIND).map(([k, [ic, l]]) => chip(`${ic} ${l}s`, { type: k }, type === k))].join(" ");
      const statusChips = [chip("Any status", { status: "" }, !status), chip("✅ Visible", { status: "visible" }, status === "visible"),
        chip("🚫 Hidden", { status: "hidden" }, status === "hidden"), chip("⚠️ 1-2 stars", { low: low === "1" ? "" : "1" }, low === "1")].join(" ");

      const trs = rows.map(r => {
        const [ic, kl] = KIND[r.targetKind] || ["⭐", r.targetKind || ""];
        const hidden = r.status === "hidden";
        return `<tr style="${hidden ? "opacity:.55;background:#fef2f2" : ""}">
          <td><small>${esc(fmt(r.createdAt))}${r.editedAt ? "<br><em>edited</em>" : ""}</small></td>
          <td><a class="btn-link" href="${esc(profileLink(r))}"><strong>${esc(r.targetName || "-")}</strong></a><br>
              <small class="muted">${ic} ${esc(kl)}</small>
              <br><a class="btn-link" style="font-size:11px" href="/zq-admin/reviews?target=${r.targetId}">all reviews →</a></td>
          <td style="white-space:nowrap">${stars(r.rating)}<br><small>${r.rating}/5</small></td>
          <td style="max-width:360px">${r.comment ? esc(r.comment) : '<span class="muted">no comment</span>'}
              ${hidden ? `<br><small style="color:#b91c1c">Hidden by ${esc(r.hiddenBy || "admin")} ${esc(fmt(r.hiddenAt))}${r.hideReason ? " · " + esc(r.hideReason) : ""}</small>` : ""}</td>
          <td><a class="btn-link" href="/zq-admin/search-logs/contact/${esc(r.reviewerPhone)}">${esc(disp(r.reviewerPhone))}</a><br>
              <a class="btn-link" target="_blank" href="https://wa.me/${esc(r.reviewerPhone)}">💬 WhatsApp</a></td>
          <td>${badge(r.source || "profile", r.verified ? "green" : "gray")}${r.verified ? "<br><small>✔ verified</small>" : ""}</td>
          <td style="white-space:nowrap">
            ${hidden
              ? `<form method="POST" action="/zq-admin/reviews/${r._id}/restore" style="display:inline"><button class="btn btn-sm btn-green">↩️ Restore</button></form>`
              : `<form method="POST" action="/zq-admin/reviews/${r._id}/hide" style="display:inline" onsubmit="var x=prompt('Reason (optional, internal):','');if(x===null)return false;this.reason.value=x;return true;">
                   <input type="hidden" name="reason" value=""><button class="btn btn-sm btn-red">🚫 Hide</button></form>`}
            <form method="POST" action="/zq-admin/reviews/${r._id}/delete" style="display:inline" onsubmit="return confirm('Delete this review permanently?')">
              <button class="btn btn-sm btn-gray">🗑</button></form>
          </td></tr>`;
      }).join("");

      const pages = Math.ceil(total / limit);
      const pager = pages > 1 ? `<div style="display:flex;gap:6px;margin-top:12px;align-items:center">
        ${page > 1 ? `<a class="btn btn-sm btn-gray" href="/zq-admin/reviews${qs({ page: page - 1 })}">← Prev</a>` : ""}
        <span class="muted" style="font-size:12px">Page ${page} of ${pages}</span>
        ${page < pages ? `<a class="btn btn-sm btn-gray" href="/zq-admin/reviews${qs({ page: page + 1 })}">Next →</a>` : ""}</div>` : "";

      let targetPanel = "";
      if (isId(target)) {
        const r0 = rows[0] || await Review.findOne({ targetId: new mongoose.Types.ObjectId(target) }).lean();
        const link = reviewLink(target);
        targetPanel = `<div class="panel">
          <h3>${esc(r0?.targetName || "This profile")}</h3>
          <p style="font-size:13px;margin:6px 0">Written reviews counted: <strong>${tStat?.count ?? "-"}</strong> ·
            Older ratings (before written reviews): <strong>${tStat?.legacyCount ?? 0}</strong> ·
            Current average: <strong>${tStat?.avg != null ? Number(tStat.avg).toFixed(2) : "-"}</strong></p>
          <p style="font-size:13px;margin:6px 0">⭐ Review link (send to customers): <code style="word-break:break-all">${esc(link)}</code>
            <button type="button" class="btn btn-sm btn-gray" onclick="navigator.clipboard.writeText(${esc(JSON.stringify(link))});this.textContent='Copied ✓'">📋 Copy</button></p>
          <form method="POST" action="/zq-admin/reviews/recount/${esc(target)}" style="display:inline"><button class="btn btn-sm btn-gray">🔄 Recalculate rating</button></form>
          <a class="btn btn-sm btn-gray" href="/zq-admin/reviews">Show all profiles</a>
        </div>`;
      }

      res.send(layout("Reviews", `
${req.query.ok ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">✅ ${esc(req.query.ok)}</div>` : ""}
${req.query.err ? `<div class="alert red" style="margin-bottom:14px">❌ ${esc(req.query.err)}</div>` : ""}
<div class="stats-grid">
  ${stat(cAll, "Reviews", "blue")}${stat(cToday, "Today", "green")}${stat(avg, "Average stars", "orange")}
  ${stat(cLow, "1-2 star (visible)", "red")}${stat(cHidden, "Hidden by admin", "purple")}
</div>
${targetPanel}
<div class="panel">
  <div class="panel-head"><h3>⭐ Reviews <span class="count">${total}</span></h3>
    <a class="btn btn-sm btn-green" href="/zq-admin/activity?type=review">🔔 Live feed</a></div>
  <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">${typeChips}</div>
  <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">${statusChips}</div>
  <form method="GET" class="filter-form" style="margin-bottom:14px">
    ${["type", "status", "low", "target"].map(k => req.query[k] ? `<input type="hidden" name="${k}" value="${esc(req.query[k])}">` : "").join("")}
    <input name="q" placeholder="Search profile name, comment or phone…" value="${esc(q)}" />
    <button class="btn btn-blue">Search</button>
    <a href="/zq-admin/reviews" class="btn-reset">Clear</a>
  </form>
  <p class="muted" style="font-size:12px;margin:0 0 10px">🚫 <strong>Hide</strong> reverses a review: it disappears from WhatsApp and stops counting in the profile's rating (recalculated straight away). You can restore it any time. From WhatsApp, tap <em>🚫 Hide review</em> on the alert.</p>
  <div style="overflow-x:auto"><table>
    <thead><tr><th>When</th><th>Profile</th><th>Stars</th><th>Comment</th><th>Reviewer</th><th>Source</th><th></th></tr></thead>
    <tbody>${trs || `<tr><td colspan="7" class="muted" style="text-align:center;padding:30px">No reviews match.</td></tr>`}</tbody>
  </table></div>
  ${pager}
</div>`));
    } catch (e) {
      res.send(layout("Reviews", `<div class="alert red">${esc(e.message)}</div>`));
    }
  });

  router.post("/reviews/:id/hide", requireSupplierAdmin, async (req, res) => {
    const back = backTo(req);
    try {
      const by = req.session?.supplierAdmin?.email || req.adminUser?.email || "admin (web)";
      const r = await setReviewStatus(req.params.id, "hidden", { by: String(by), reason: req.body?.reason || "" });
      if (!r) return res.redirect(withMsg(back, "err", "Review not found"));
      res.redirect(withMsg(back, "ok", `Review hidden - ${r.review.targetName} is now ${Number(r.totals?.rating || 0).toFixed(1)}/5 (${r.totals?.reviewCount ?? 0}).`));
    } catch (e) { res.redirect(withMsg(back, "err", e.message)); }
  });

  router.post("/reviews/:id/restore", requireSupplierAdmin, async (req, res) => {
    const back = backTo(req);
    try {
      const r = await setReviewStatus(req.params.id, "visible");
      if (!r) return res.redirect(withMsg(back, "err", "Review not found"));
      res.redirect(withMsg(back, "ok", `Review restored - ${r.review.targetName} is now ${Number(r.totals?.rating || 0).toFixed(1)}/5 (${r.totals?.reviewCount ?? 0}).`));
    } catch (e) { res.redirect(withMsg(back, "err", e.message)); }
  });

  router.post("/reviews/:id/delete", requireSupplierAdmin, async (req, res) => {
    const back = backTo(req);
    try {
      const r = await deleteReview(req.params.id);
      if (!r) return res.redirect(withMsg(back, "err", "Review not found"));
      res.redirect(withMsg(back, "ok", `Review deleted - ${r.review.targetName} recalculated.`));
    } catch (e) { res.redirect(withMsg(back, "err", e.message)); }
  });

  router.post("/reviews/recount/:targetId", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.targetId)) throw new Error("Bad profile id");
      const any = await Review.findOne({ targetId: new mongoose.Types.ObjectId(req.params.targetId) }).lean();
      const st = await ReviewStat.findOne({ targetId: new mongoose.Types.ObjectId(req.params.targetId) }).lean();
      const type = any?.targetType || st?.targetType;
      if (!type) throw new Error("No reviews for this profile yet - nothing to recalculate");
      const t = await recomputeTarget(type, req.params.targetId);
      res.redirect(`/zq-admin/reviews?target=${req.params.targetId}&ok=${encodeURIComponent(`Recalculated: ${Number(t?.rating || 0).toFixed(2)}/5 (${t?.reviewCount ?? 0}).`)}`);
    } catch (e) { res.redirect(`/zq-admin/reviews?target=${req.params.targetId}&err=${encodeURIComponent(e.message)}`); }
  });
}

export default registerReviewsAdminRoutes;
