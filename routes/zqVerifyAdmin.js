// routes/zqVerifyAdmin.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote Admin → 🛡️ VERIFY  (verification badges - services/zqVerify.js)
// Registered from routes/zqInboxAdmin.js (same router, login and layout).
//   GET  /zq-admin/verify                 ask many sellers at once · submitted · all
//   POST /zq-admin/verify/send            ids[] + items[] + message → WhatsApp each
//   GET  /zq-admin/verify/s/:id           one seller: documents, decisions, badge, review
//   POST /zq-admin/verify/s/:id/ask       ask this seller (more items)
//   POST /zq-admin/verify/s/:id/badge     give / remove the badge (+ optional ⭐ review)
//   POST /zq-admin/verify/s/:id/review    ⭐ ZimQuote review only
//   POST /zq-admin/verify/s/:id/message   WhatsApp message (shows in the 💬 Inbox)
//   POST /zq-admin/verify/s/:id/attach    file an Inbox photo into the verification
//   POST /zq-admin/verify/item            accept / ask again for one item
// Files are served by the Inbox route /zq-admin/inbox/file/:name (private).
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";
import {
  VERIFY_ITEMS, DEFAULT_ITEMS, BADGES, requestVerification, requestVerificationMany,
  setItem, setBadge, addZimQuoteReview, attachInboxFile, sellerKind
} from "../services/zqVerify.js";

const col = n => mongoose.connection.collection(n);
const isId = s => /^[a-f0-9]{24}$/i.test(String(s || ""));
const arr = v => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]).map(String);
const local = p => { const d = String(p || "").replace(/\D+/g, ""); return d.startsWith("263") ? "0" + d.slice(3) : d; };
const intl = p => { const d = String(p || "").replace(/\D+/g, ""); return d.startsWith("0") ? "263" + d.slice(1) : d; };
const fmt = d => d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" }) : "-";
const RSTATUS = { asked: ["📨 Asked", "orange"], in_progress: ["✍️ Sending", "blue"], submitted: ["📥 To review", "purple"], approved: ["✅ Approved", "green"], closed: ["Closed", "gray"] };
const ISTATUS = { asked: ["waiting", "gray"], redo: ["asked again", "orange"], received: ["📥 received", "purple"], accepted: ["✅ OK", "green"] };
const TYPES = [["", "All types"], ["product", "🏪 Sellers / shops"], ["service", "🔧 Trades & services"], ["tutor", "🧑‍🏫 Tutors"]];

export function registerZqVerifyAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat }) {
  const flash = req =>
    (req.query.success ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">✅ ${esc(req.query.success)}</div>` : "") +
    (req.query.error ? `<div class="alert red" style="margin-bottom:14px">❌ ${esc(req.query.error)}</div>` : "");
  const by = req => req.session?.adminUser || req.session?.supplierAdmin?.name || "admin";
  const go = (res, url, kind, msg) => res.redirect(`${url}${url.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(msg)}`);
  const SP = async () => (await import("../models/supplierProfile.js")).default;
  const itemBoxes = (checked = []) => Object.entries(VERIFY_ITEMS).map(([k, v]) =>
    `<label style="display:inline-flex;gap:6px;align-items:center;margin:0 14px 8px 0;font-size:14px;font-weight:400"><input type="checkbox" name="items" value="${k}" ${checked.includes(k) ? "checked" : ""}> ${esc(v.label)}</label>`).join("");
  const nav = active => `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
    ${[["ask", "🛡️ Ask sellers"], ["submitted", "📥 To review"], ["all", "📋 All requests"], ["verified", "✅ Verified"]].map(([k, l]) =>
      `<a class="btn btn-sm ${active === k ? "btn-blue" : "btn-gray"}" href="/zq-admin/verify?tab=${k}">${l}</a>`).join("")}
    <a class="btn btn-sm btn-gray" href="/zq-admin/inbox">💬 Inbox</a></div>`;

  // ── LIST ────────────────────────────────────────────────────────────────────
  router.get("/verify", requireSupplierAdmin, async (req, res) => {
    try {
      const tab = ["ask", "submitted", "all", "verified"].includes(req.query.tab) ? req.query.tab : "ask";
      const Supplier = await SP();
      const [cSub, cAsked, cVer] = await Promise.all([
        col("zq_verify").countDocuments({ status: "submitted" }),
        col("zq_verify").countDocuments({ status: { $in: ["asked", "in_progress"] } }),
        Supplier.countDocuments({ verified: true, profileType: { $ne: "biker" } })
      ]);
      const stats = `<div class="stats-grid">${stat(`<a href="/zq-admin/verify?tab=submitted" style="color:inherit">${cSub}</a>`, "📥 To review", "purple")}${stat(cAsked, "📨 Waiting for seller", "orange")}${stat(cVer, "✅ Verified listings", "green")}</div>`;

      if (tab === "submitted" || tab === "all") {
        const f = tab === "submitted" ? { status: { $in: ["submitted", "in_progress"] } } : {};
        const rows = await col("zq_verify").find(f).sort({ updatedAt: -1 }).limit(200).toArray();
        const tr = rows.map(r => {
          const got = (r.items || []).filter(i => (i.files || []).length || i.text).length;
          return `<tr><td><a class="btn-link" href="/zq-admin/verify/s/${r.supplierId}"><strong>${esc(r.name || local(r.phone))}</strong></a><br><small class="muted">${esc(local(r.phone))} · ${esc(r.ref)}</small></td>
            <td>${badge(...(RSTATUS[r.status] || [r.status, "gray"]))}</td>
            <td>${got} / ${(r.items || []).length}<br><small class="muted">${(r.items || []).map(i => esc(VERIFY_ITEMS[i.key]?.label.split(" ")[0] || i.key)).join(" ")}</small></td>
            <td><small>${esc(r.source || "admin")} · ${esc(r.sentVia || "-")}</small></td><td><small>${fmt(r.updatedAt)}</small></td></tr>`;
        }).join("");
        return res.send(layout("Verify", `${nav(tab)}${flash(req)}${stats}
<div class="panel"><h3>${tab === "submitted" ? "📥 Sent by sellers - review them" : "📋 All verification requests"} <span class="count">${rows.length}</span></h3>
<div style="overflow-x:auto"><table><thead><tr><th>Seller</th><th>Status</th><th>Items in</th><th>How</th><th>Updated</th></tr></thead>
<tbody>${tr || `<tr><td colspan="5" class="muted" style="text-align:center;padding:24px">Nothing here yet.</td></tr>`}</tbody></table></div></div>`));
      }

      // ask / verified: seller picker
      const { q = "", type = "", cat = "", city = "", paid = "" } = req.query;
      const badgeF = tab === "verified" ? "yes" : (req.query.badge || "no");
      const f = { profileType: { $ne: "biker" } };
      if (type === "tutor") f.profileType = "tutor";
      else if (type === "service") Object.assign(f, { profileType: { $nin: ["biker", "tutor"] }, $or: [{ profileType: "service" }, { sector: "service" }] });
      else if (type === "product") Object.assign(f, { profileType: { $nin: ["biker", "tutor", "service"] }, sector: { $ne: "service" } });
      if (cat) f.categories = cat;
      if (city.trim()) f["location.city"] = new RegExp("^" + city.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      if (badgeF === "yes") f.verified = true; else if (badgeF === "no") f.verified = { $ne: true };
      if (paid === "1") f.active = true;
      if (q.trim()) {
        const rx = new RegExp(q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        const d = q.replace(/\D+/g, "");
        f.$and = [{ $or: [{ businessName: rx }, ...(d.length >= 6 ? [{ phone: new RegExp(d.startsWith("0") ? d.slice(1) : d) }] : [])] }];
      }
      const rows = await Supplier.find(f, { businessName: 1, phone: 1, profileType: 1, sector: 1, categories: 1, location: 1, verified: 1, verifyBadges: 1, active: 1, trialActive: 1, rating: 1, reviewCount: 1 })
        .sort({ active: -1, tierRank: -1, updatedAt: -1 }).limit(300).lean();
      const open = await col("zq_verify").find({ supplierId: { $in: rows.map(r => r._id) } }, { projection: { supplierId: 1, status: 1, updatedAt: 1 } }).sort({ updatedAt: -1 }).toArray();
      const lastReq = {}; for (const o of open) if (!lastReq[o.supplierId]) lastReq[o.supplierId] = o;
      let cats = [];
      try { const c = (await import("../services/supplierPlans.js")).SUPPLIER_CATEGORIES; cats = Array.isArray(c) ? c.filter(x => x && x.id) : []; } catch (_) {}
      const tr = rows.map(s => {
        const lr = lastReq[s._id];
        return `<tr><td><input type="checkbox" name="ids" value="${s._id}" class="pick"></td>
          <td><a class="btn-link" href="/zq-admin/verify/s/${s._id}"><strong>${esc(s.businessName || "-")}</strong></a><br><small class="muted">${esc(local(s.phone))}</small></td>
          <td><small>${{ tutor: "🧑‍🏫 Tutor", service: "🔧 Service", product: "🏪 Seller" }[sellerKind(s)]}<br>${esc((s.categories || []).slice(0, 2).join(", "))}</small></td>
          <td>${esc(s.location?.city || "-")}</td>
          <td>${s.active ? badge("paid", "green") : s.trialActive ? badge("trial", "blue") : badge("not paid", "gray")}</td>
          <td>${s.verified ? badge((s.verifyBadges || ["verified"]).map(b => BADGES[b] || b).join(" "), "green") : "-"}</td>
          <td>${lr ? badge(...(RSTATUS[lr.status] || [lr.status, "gray"])) : ""}</td></tr>`;
      }).join("");
      res.send(layout("Verify", `${nav(tab)}${flash(req)}${stats}
<div class="panel">
  <form method="GET" class="filter-form" style="margin-bottom:12px">
    <input type="hidden" name="tab" value="${tab}">
    <input name="q" value="${esc(q)}" placeholder="Name or phone">
    <select name="type">${TYPES.map(([v, l]) => `<option value="${v}" ${type === v ? "selected" : ""}>${l}</option>`).join("")}</select>
    <select name="cat"><option value="">All categories</option>${cats.map(c => `<option value="${esc(c.id)}" ${cat === c.id ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select>
    <input name="city" value="${esc(city)}" placeholder="Town" style="width:110px">
    ${tab === "ask" ? `<select name="badge">${[["no", "Not verified"], ["yes", "Verified"], ["any", "Any badge"]].map(([v, l]) => `<option value="${v}" ${badgeF === v ? "selected" : ""}>${l}</option>`).join("")}</select>` : ""}
    <select name="paid"><option value="">Paid or not</option><option value="1" ${paid === "1" ? "selected" : ""}>Paid only</option></select>
    <button>Filter</button> <a class="btn-reset" href="/zq-admin/verify?tab=${tab}">Reset</a>
  </form>
  <form method="POST" action="/zq-admin/verify/send" id="vform">
    <div style="overflow-x:auto;max-height:520px;overflow-y:auto"><table>
      <thead><tr><th><input type="checkbox" onclick="document.querySelectorAll('.pick').forEach(c=>c.checked=this.checked);vcount()"></th><th>Seller</th><th>Type</th><th>Town</th><th>Plan</th><th>Badge</th><th>Request</th></tr></thead>
      <tbody>${tr || `<tr><td colspan="7" class="muted" style="text-align:center;padding:24px">No sellers match.</td></tr>`}</tbody></table></div>
    <div style="background:#f8fafc;border-radius:10px;padding:14px;margin-top:14px">
      <h3 style="margin:0 0 8px">🛡️ Ask the ticked sellers for <span id="vn" class="count">0</span></h3>
      <p class="muted" style="margin:0 0 10px">Everything is optional for them. Inside 24 h they get a card with <em>📤 Send now</em>; outside, a one-line template asking them to reply <code>VERIFY</code>. Their photos / files come back here and to the 💬 Inbox.</p>
      <div>${itemBoxes(["id", "address", "work"])}</div>
      <div class="fg full"><textarea name="message" rows="2" maxlength="600" placeholder="Optional note, e.g. Verified sellers get our corporate and construction requests first."></textarea></div>
      <button class="btn btn-green" onclick="if(!document.querySelector('.pick:checked')){alert('Tick at least one seller');return false}if(!document.querySelector('input[name=items]:checked')){alert('Tick what to ask for');return false}return confirm('Send the verification request to '+document.querySelectorAll('.pick:checked').length+' seller(s) on WhatsApp?')">📤 Send request</button>
      <small class="muted"> Tutors: tick 🎓 Qualifications and ⭐ Customer reference. Shops: 🏢 Company registration and 📍 address.</small>
    </div>
  </form>
</div>
<script>function vcount(){document.getElementById('vn').textContent=document.querySelectorAll('.pick:checked').length}document.querySelectorAll('.pick').forEach(c=>c.addEventListener('change',vcount));</script>`));
    } catch (err) { res.send(layout("Verify", `<div class="alert red">Error: ${esc(err.message)}</div>`)); }
  });

  router.post("/verify/send", requireSupplierAdmin, async (req, res) => {
    try {
      const ids = arr(req.body?.ids).filter(isId), items = arr(req.body?.items);
      if (!ids.length) throw new Error("Tick at least one seller.");
      if (!items.length) throw new Error("Tick at least one thing to ask for.");
      const job = requestVerificationMany(ids, { items, message: String(req.body?.message || ""), by: by(req) });
      go(res, "/zq-admin/verify?tab=all", "success", `Sending to ${job.total} seller(s) now (about ${Math.ceil(job.total * 0.4)} s). Their status shows here as 📨 Asked.`);
    } catch (err) { go(res, "/zq-admin/verify", "error", err.message); }
  });

  // ── ONE SELLER ──────────────────────────────────────────────────────────────
  router.get("/verify/s/:id", requireSupplierAdmin, async (req, res) => {
    if (!isId(req.params.id)) return res.redirect("/zq-admin/verify");
    try {
      const Supplier = await SP();
      const s = await Supplier.findById(req.params.id).lean();
      if (!s) return go(res, "/zq-admin/verify", "error", "Seller not found");
      const p = intl(s.phone), id = s._id, kind = sellerKind(s);
      const raw = await col("supplierprofiles").findOne({ _id: s._id }, { projection: { verifyBadges: 1, verifiedAt: 1, verifiedBy: 1, verifyNote: 1 } }) || {};
      const reqs = await col("zq_verify").find({ supplierId: s._id }).sort({ createdAt: -1 }).limit(10).toArray();
      const media = await col("zq_inbox").find({ phone: p, dir: "in", media: { $ne: null } }).sort({ at: -1 }).limit(12).toArray();
      const fileView = f => /^image\//.test(f.mime || "")
        ? `<a href="/zq-admin/inbox/file/${esc(f.file)}" target="_blank"><img src="/zq-admin/inbox/file/${esc(f.file)}" style="width:150px;height:110px;object-fit:cover;border-radius:8px;border:1px solid #e2e8f0"></a>`
        : `<a class="btn btn-sm btn-gray" href="/zq-admin/inbox/file/${esc(f.file)}" target="_blank">📎 ${esc(f.name || "file")}</a>`;
      const reqHtml = reqs.map(r => `<div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><strong>${esc(r.ref)}</strong><span>${badge(...(RSTATUS[r.status] || [r.status, "gray"]))} <small class="muted">${esc(r.source || "")} · asked ${fmt(r.createdAt)}${r.submittedAt ? " · sent " + fmt(r.submittedAt) : ""}</small></span></div>
        ${(r.items || []).map(it => `<div style="border-top:1px solid #f1f5f9;margin-top:10px;padding-top:10px">
          <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><span><strong>${esc(VERIFY_ITEMS[it.key]?.label || it.key)}</strong> ${badge(...(ISTATUS[it.status] || [it.status, "gray"]))}${it.skipped ? " <small class='muted'>skipped</small>" : ""}${it.note ? ` <small class="muted">· ${esc(it.note)}</small>` : ""}</span>
          <span>${it.status !== "accepted" && ((it.files || []).length || it.text) ? `<form method="POST" action="/zq-admin/verify/item" style="display:inline"><input type="hidden" name="ref" value="${esc(r.ref)}"><input type="hidden" name="key" value="${esc(it.key)}"><input type="hidden" name="status" value="accepted"><input type="hidden" name="back" value="${id}"><button class="btn btn-sm btn-green">✅ OK</button></form>` : ""}
          <form method="POST" action="/zq-admin/verify/item" style="display:inline" onsubmit="var x=prompt('What should they fix? (sent to them)','');if(x===null)return false;this.note.value=x;return true;"><input type="hidden" name="ref" value="${esc(r.ref)}"><input type="hidden" name="key" value="${esc(it.key)}"><input type="hidden" name="status" value="redo"><input type="hidden" name="note" value=""><input type="hidden" name="back" value="${id}"><button class="btn btn-sm btn-gray">🔁 Ask again</button></form></span></div>
          ${it.text ? `<p style="margin:6px 0;background:#f8fafc;padding:8px;border-radius:8px">${esc(it.text)}</p>` : ""}
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">${(it.files || []).map(fileView).join("")}</div></div>`).join("")}
      </div>`).join("") || `<p class="muted">No verification requests yet. Use <em>Ask for</em> below, or just give the badge.</p>`;
      const keyOpts = Object.entries(VERIFY_ITEMS).filter(([, v]) => v.type === "file").map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join("");
      const mediaHtml = media.map(m => `<div style="text-align:center">${fileView(m.media)}<form method="POST" action="/zq-admin/verify/s/${id}/attach" style="margin-top:4px"><input type="hidden" name="file" value="${esc(m.media.file)}">
        <select name="key" style="font-size:12px;padding:3px;max-width:150px"><option value="">Add to verification as…</option>${keyOpts}</select> <button class="btn btn-sm btn-blue" style="padding:3px 8px">Add</button></form><small class="muted">${fmt(m.at)}</small></div>`).join("");

      res.send(layout(`Verify: ${s.businessName || local(p)}`, `${nav("")}${flash(req)}
<div class="panel"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap"><div>
  <h2 style="margin:0 0 6px;font-size:20px">${esc(s.businessName || "-")} ${s.verified ? badge((raw.verifyBadges || ["verified"]).map(b => BADGES[b] || b).join(" "), "green") : badge("Not verified", "gray")}</h2>
  <div class="muted" style="line-height:1.8">${{ tutor: "🧑‍🏫 Tutor", service: "🔧 Trade / service", product: "🏪 Seller" }[kind]} · ${esc((s.categories || []).slice(0, 4).join(", "))} · 📍 ${esc([s.location?.area, s.location?.city].filter(Boolean).join(", ") || "-")}<br>
  📞 ${esc(local(p))} · ${s.active ? "paid" : s.trialActive ? "trial" : "not paid"} · ⭐ ${Number(s.rating || 0).toFixed(1)} (${s.reviewCount || 0})${s.verified && raw.verifiedAt ? ` · verified ${fmt(raw.verifiedAt)} by ${esc(raw.verifiedBy || "admin")}` : ""}</div></div>
  <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:flex-start"><a class="btn btn-sm btn-gray" href="/zq-admin/suppliers/${id}">🏪 Seller page</a><a class="btn btn-sm btn-gray" href="/zq-admin/inbox/${esc(p)}">💬 Inbox</a><a class="btn btn-sm btn-gray" href="/zq-admin/reviews?target=${id}">⭐ Reviews</a></div></div>
  ${kind === "tutor" ? `<p class="muted" style="margin:10px 0 0">Tutors stay in parent search as before - the badge only adds ✅ next to their name.</p>` : ""}</div>

<div class="panel" style="border:2px solid ${s.verified ? "#bbf7d0" : "#bfdbfe"}"><h3>✅ Badge</h3>
  <p class="muted" style="margin-bottom:10px">You can give the badge with or without documents (e.g. you know the business or visited the site).</p>
  <form method="POST" action="/zq-admin/verify/s/${id}/badge" class="edit-form">
    <input type="hidden" name="on" value="1">
    <div>${Object.entries(BADGES).map(([k, l]) => `<label style="display:inline-flex;gap:6px;margin:0 14px 8px 0;font-weight:400"><input type="checkbox" name="badges" value="${k}" ${k === "verified" || (raw.verifyBadges || []).includes(k) ? "checked" : ""} ${k === "verified" ? "disabled" : ""}> ${esc(l)}</label>`).join("")}</div>
    <div class="form-grid"><div class="fg"><label>⭐ ZimQuote review (optional)</label><select name="rating"><option value="">No review</option>${[5, 4, 3, 2, 1].map(n => `<option value="${n}">${"⭐".repeat(n)} ${n}</option>`).join("")}</select></div>
    <div class="fg"><label>Review comment (shown as "ZimQuote check: …")</label><input name="comment" maxlength="400" placeholder="e.g. Visited the yard, good stock, fast quotes"></div></div>
    <div class="fg full"><label>Internal note</label><input name="note" maxlength="300" placeholder="e.g. ID + site photos checked"></div>
    <button class="btn btn-green">${s.verified ? "💾 Update badge" : "✅ Give the badge"} &amp; tell them</button>
  </form>
  ${s.verified ? `<form method="POST" action="/zq-admin/verify/s/${id}/badge" style="margin-top:8px" onsubmit="var x=prompt('Reason (sent to them, optional):','');if(x===null)return false;this.note.value=x;return true;"><input type="hidden" name="on" value="0"><input type="hidden" name="note" value=""><button class="btn btn-sm btn-red">Remove badge</button></form>` : ""}
</div>

<div class="panel"><h3>📥 What they sent</h3>${reqHtml}</div>

<div class="two-col">
  <div class="panel"><h3>🛡️ Ask for</h3>
    <form method="POST" action="/zq-admin/verify/s/${id}/ask"><div>${itemBoxes(DEFAULT_ITEMS[kind])}</div>
      <div class="fg full"><textarea name="message" rows="2" maxlength="600" placeholder="Optional note to them"></textarea></div>
      <button class="btn btn-sm btn-blue">📤 Send request</button></form></div>
  <div><div class="panel"><h3>💬 Message them</h3>
    <form method="POST" action="/zq-admin/verify/s/${id}/message"><div class="fg full"><textarea name="text" rows="3" required maxlength="2000" placeholder="e.g. Please send a clearer photo of your shop sign"></textarea></div>
      <button class="btn btn-sm btn-blue">Send WhatsApp</button> <small class="muted">Their reply comes to the 💬 Inbox.</small></form></div>
    <div class="panel"><h3>⭐ Review only</h3><form method="POST" action="/zq-admin/verify/s/${id}/review" class="filter-form">
      <select name="rating">${[5, 4, 3, 2, 1].map(n => `<option value="${n}">${"⭐".repeat(n)}</option>`).join("")}</select><input name="comment" maxlength="400" placeholder="Comment"><button>Add review</button></form></div></div>
</div>
${mediaHtml ? `<div class="panel"><h3>📷 Photos / files in their Inbox</h3><p class="muted" style="margin-bottom:8px">Sent outside the verification steps? Add them to the verification here.</p><div style="display:flex;gap:12px;flex-wrap:wrap">${mediaHtml}</div></div>` : ""}`));
    } catch (err) { res.send(layout("Verify", `<div class="alert red">Error: ${esc(err.message)}</div>`)); }
  });

  const act = (pathPart, fn) => router.post(`/verify/s/:id/${pathPart}`, requireSupplierAdmin, async (req, res) => {
    const back = `/zq-admin/verify/s/${req.params.id}`;
    try { if (!isId(req.params.id)) throw new Error("Bad id"); go(res, back, "success", (await fn(req)) || "Done."); }
    catch (err) { go(res, back, "error", err.message); }
  });
  act("ask", async req => { const r = await requestVerification(req.params.id, { items: arr(req.body?.items), message: String(req.body?.message || ""), by: by(req) }); return `Request ${r.ref} sent (${r.via}).`; });
  act("badge", async req => {
    const on = String(req.body?.on) === "1";
    const r = await setBadge(req.params.id, { on, badges: arr(req.body?.badges), note: String(req.body?.note || ""), by: by(req),
      review: req.body?.rating ? { rating: Number(req.body.rating), comment: String(req.body?.comment || ""), by: by(req) } : null });
    return on ? `Badge given: ${r.list.map(b => BADGES[b]).join(" · ")}${r.review ? " + ⭐ review added" : ""}. They were told on WhatsApp.` : "Badge removed - they were told.";
  });
  act("review", async req => { const r = await addZimQuoteReview(req.params.id, { rating: Number(req.body?.rating), comment: String(req.body?.comment || ""), by: by(req) }); if (!r) throw new Error("Could not save the review"); return "⭐ ZimQuote review added - the rating is recalculated."; });
  act("message", async req => {
    const s = await (await SP()).findById(req.params.id).lean();
    if (!s) throw new Error("Seller not found");
    const { adminReply } = await import("../services/zqConcierge.js");
    const how = await adminReply(intl(s.phone), String(req.body?.text || ""), { by: by(req) });
    return `Sent${how ? " (" + how + ")" : ""} - their reply comes to the 💬 Inbox.`;
  });
  act("attach", async req => { const ref = await attachInboxFile(req.params.id, String(req.body?.key || ""), String(req.body?.file || ""), { by: by(req) }); return `Added to ${ref}.`; });

  router.post("/verify/item", requireSupplierAdmin, async (req, res) => {
    const back = isId(req.body?.back) ? `/zq-admin/verify/s/${req.body.back}` : "/zq-admin/verify?tab=submitted";
    try {
      const st = req.body?.status === "accepted" ? "accepted" : "redo";
      await setItem(String(req.body?.ref || ""), String(req.body?.key || ""), st, { note: String(req.body?.note || ""), by: by(req) });
      go(res, back, "success", st === "accepted" ? "Marked OK." : "Asked again - they were told on WhatsApp.");
    } catch (err) { go(res, back, "error", err.message); }
  });
}

export default registerZqVerifyAdminRoutes;
