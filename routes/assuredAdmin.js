// routes/assuredAdmin.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote Admin → ✅ JOBS DESK  (ZimQuote Assured: price → pay → assign → done)
//
// Registered from routes/supplierAdmin.js (same router, login and layout):
//   import { registerAssuredAdminRoutes } from "./assuredAdmin.js";
//   registerAssuredAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat });
//
//   GET  /zq-admin/jobs                 desk (tabs: needs action · awaiting payment · in progress · done · closed)
//   GET  /zq-admin/jobs/new             create a request for a customer (optionally priced at once)
//   POST /zq-admin/jobs/new
//   GET  /zq-admin/jobs/payouts         what we owe partners → mark paid
//   GET  /zq-admin/jobs/:id             one job + every action
//   POST /zq-admin/jobs/:id/price       set / change price → customer gets the Pay card
//   POST /zq-admin/jobs/:id/resend      send the price card again
//   POST /zq-admin/jobs/:id/check       check Paynow / Stripe now
//   POST /zq-admin/jobs/:id/paid        mark paid (cash / bank)
//   POST /zq-admin/jobs/:id/assign      assign partner (+ payout) → customer + partner told
//   POST /zq-admin/jobs/:id/done        mark done → customer asked to rate
//   POST /zq-admin/jobs/:id/decline     we can't do it (refund flagged if paid)
//   POST /zq-admin/jobs/:id/cancel      cancel before payment
//   POST /zq-admin/jobs/:id/refunded    refund sent → customer told
//   POST /zq-admin/jobs/:id/payout      partner pay amount / paid
//   POST /zq-admin/jobs/:id/note        internal note
//   POST /zq-admin/jobs/:id/message     message the customer (their reply comes back to the admins)
//   GET  /zq-admin/jobs/:id/file/:name  a photo / document the customer sent (private)
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";
import AssuredJob from "../models/assuredJob.js";
import { VEHICLES, UNSURE, vehicleBy } from "../services/truckTypes.js";
import {
  KINDS, STATUS, createJob, applyPrice, sendQuote, markPaid, checkPayment, assignPartner, markDone,
  cancelJob, declineJob, markRefunded, setPayout, partnerOptions, partnerById, jobLines, jobOneLine,
  money, local, intl, fmtWhen, cardEnabled, ensureSweeper, sendCustomerMessage, filePath
} from "../services/assuredDesk.js";

const isId = s => /^[a-f0-9]{24}$/i.test(String(s || ""));
const rxEsc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function withMsg(url, key, msg) { return url + (url.includes("?") ? "&" : "?") + key + "=" + encodeURIComponent(msg); }
const TABS = [
  ["action",   "🔔 Needs you"],
  ["priced",   "💰 Awaiting payment"],
  ["assigned", "🚀 In progress"],
  ["done",     "🎉 Done"],
  ["closed",   "Closed"],
  ["all",      "All"]
];
function tabFilter(tab) {
  switch (tab) {
    case "priced":   return { status: "priced" };
    case "assigned": return { status: "assigned" };
    case "done":     return { status: "done" };
    case "closed":   return { status: { $in: ["cancelled", "declined", "refunded"] } };
    case "all":      return {};
    default:         return { $or: [{ status: { $in: ["new", "paid"] } }, { refundRequested: true, status: { $ne: "refunded" } }] };
  }
}

export function registerAssuredAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat }) {
  ensureSweeper();
  const msgBox = req =>
    (req.query.ok ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">✅ ${esc(req.query.ok)}</div>` : "") +
    (req.query.err ? `<div style="background:#fee2e2;color:#991b1b;padding:12px 14px;border-radius:8px;margin-bottom:14px">⚠️ ${esc(req.query.err)}</div>` : "");
  const box = (inner, extra = "") => `<div style="background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:16px;margin-bottom:14px;${extra}">${inner}</div>`;
  const h = t => `<div style="font-weight:700;font-size:15px;margin-bottom:10px">${t}</div>`;
  const inp = "padding:9px 10px;border:1px solid #d1d5db;border-radius:8px;font-size:14px;width:100%";
  const lbl = t => `<label style="display:block;font-size:12px;color:#6b7280;margin:8px 0 4px">${t}</label>`;
  const statusBadge = j => badge(STATUS[j.status]?.admin || j.status, STATUS[j.status]?.color || "gray") +
    (j.refundRequested && j.status !== "refunded" ? " " + badge("💸 Refund requested", "red") : "");
  const wa = p => `<a href="https://wa.me/${esc(intl(p))}" target="_blank" rel="noopener">${esc(local(p))}</a>`;
  const back = (id, key, msg) => withMsg(`/zq-admin/jobs/${id}`, key, msg);
  const by = req => `admin web${req.session?.adminUser ? " " + req.session.adminUser : ""}`;

  // ── DESK ────────────────────────────────────────────────────────────────────
  router.get("/jobs", requireSupplierAdmin, async (req, res) => {
    try {
      const tab = TABS.some(t => t[0] === req.query.tab) ? req.query.tab : "action";
      const kind = KINDS[req.query.kind] ? req.query.kind : "";
      const q = String(req.query.q || "").trim();
      const f = { ...tabFilter(tab) };
      if (kind) f.kind = kind;
      if (q) {
        const rx = { $regex: rxEsc(q), $options: "i" };
        const qd = q.replace(/\D+/g, "");
        f.$and = [{ $or: [{ ref: rx }, { details: rx }, { pickup: rx }, { dropoff: rx }, { area: rx }, { "partner.name": rx },
          ...(qd.length >= 4 ? [{ customerPhone: { $regex: rxEsc(intl(qd).slice(-9)) } }] : [])] }];
      }
      const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
      const [rows, cNew, cPriced, cPaid, cAssigned, cRefund, money1, owed] = await Promise.all([
        AssuredJob.find(f).sort({ createdAt: tab === "action" ? 1 : -1 }).limit(150).lean(),
        AssuredJob.countDocuments({ status: "new" }),
        AssuredJob.countDocuments({ status: "priced" }),
        AssuredJob.countDocuments({ status: "paid" }),
        AssuredJob.countDocuments({ status: "assigned" }),
        AssuredJob.countDocuments({ refundRequested: true, status: { $ne: "refunded" } }),
        AssuredJob.aggregate([
          { $match: { "payment.status": "paid", "payment.paidAt": { $gte: monthStart }, status: { $ne: "refunded" } } },
          { $group: { _id: null, rev: { $sum: "$price" }, pay: { $sum: { $ifNull: ["$payout", 0] } }, n: { $sum: 1 } } }
        ]),
        AssuredJob.aggregate([
          { $match: { payoutStatus: { $ne: "paid" }, payout: { $gt: 0 }, status: { $in: ["assigned", "done"] } } },
          { $group: { _id: null, owed: { $sum: "$payout" }, n: { $sum: 1 } } }
        ])
      ]);
      const m = money1[0] || { rev: 0, pay: 0, n: 0 };
      const o = owed[0] || { owed: 0, n: 0 };
      const counts = { action: cNew + cPaid + cRefund, priced: cPriced, assigned: cAssigned };
      const tabs = TABS.map(([k, l]) => {
        const qs = new URLSearchParams({ tab: k, ...(kind ? { kind } : {}), ...(q ? { q } : {}) }).toString();
        const on = k === tab;
        return `<a href="/zq-admin/jobs?${qs}" style="padding:8px 12px;border-radius:999px;text-decoration:none;font-size:13px;${on ? "background:#111827;color:#fff" : "background:#f3f4f6;color:#111827"}">${l}${counts[k] ? ` <b>${counts[k]}</b>` : ""}</a>`;
      }).join(" ");
      const table = rows.length ? `
<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:13px;background:#fff">
<thead><tr style="text-align:left;background:#f9fafb">
  <th style="padding:10px">Ref</th><th style="padding:10px">Service</th><th style="padding:10px">Request</th>
  <th style="padding:10px">Customer</th><th style="padding:10px">Price</th><th style="padding:10px">Status</th>
  <th style="padding:10px">Partner</th><th style="padding:10px"></th></tr></thead>
<tbody>${rows.map(j => `<tr style="border-top:1px solid #f1f5f9">
  <td style="padding:10px;white-space:nowrap"><b>${esc(j.ref)}</b><div style="color:#9ca3af;font-size:11px">${esc(fmtWhen(j.createdAt))}</div></td>
  <td style="padding:10px;white-space:nowrap">${esc(KINDS[j.kind]?.icon || "")} ${esc(KINDS[j.kind]?.short || j.kind)}</td>
  <td style="padding:10px;max-width:320px">${esc(jobOneLine(j).slice(0, 140))}${(j.media || []).length ? ` <span title="photos / documents">📎${j.media.length}</span>` : ""}${(j.messages || []).length && j.messages[j.messages.length - 1].from === "customer" && j.messages[j.messages.length - 1].text ? ` <span title="customer replied">💬</span>` : ""}</td>
  <td style="padding:10px;white-space:nowrap">${wa(j.customerPhone)}${/^263/.test(j.customerPhone) ? "" : " 🌍"}</td>
  <td style="padding:10px;white-space:nowrap">${j.price ? money(j.price) : "-"}${j.payout != null ? `<div style="color:#9ca3af;font-size:11px">pay ${money(j.payout)}</div>` : ""}</td>
  <td style="padding:10px">${statusBadge(j)}</td>
  <td style="padding:10px">${esc(j.partner?.name || "")}</td>
  <td style="padding:10px"><a class="btn btn-blue btn-sm" href="/zq-admin/jobs/${j._id}">Open</a></td>
</tr>`).join("")}</tbody></table></div>` : `<div style="padding:30px;text-align:center;color:#6b7280">${tab === "action" ? "Nothing needs you right now 👍" : "No jobs here yet."}</div>`;

      res.send(layout("Jobs Desk", `
${msgBox(req)}
<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px">
  <div><h2 style="margin:0">✅ Jobs Desk</h2><div style="color:#6b7280;font-size:13px">Customer asks → you price → they pay → you assign → done. Works the same on WhatsApp (type <b>jobs</b>).</div></div>
  <div style="display:flex;gap:8px"><a class="btn btn-green" href="/zq-admin/jobs/new">➕ New Request</a><a class="btn btn-gray" href="/zq-admin/jobs/payouts">💵 Partner Payouts</a></div>
</div>
<div class="stat-row" style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px">
  ${stat(cNew, "🆕 Need a price", "yellow")}
  ${stat(cPriced, "💰 Awaiting payment", "blue")}
  ${stat(cPaid, "✅ Paid - assign", "orange")}
  ${stat(cAssigned, "🚀 In progress", "purple")}
  ${stat(money(m.rev), `Paid this month (${m.n})`, "green")}
  ${stat(money(m.rev - m.pay), "Margin this month", "teal")}
  ${stat(money(o.owed), `Owed to partners (${o.n})`, "red")}
</div>
${box(`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">${tabs}</div>
<form method="get" action="/zq-admin/jobs" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
  <input type="hidden" name="tab" value="${esc(tab)}">
  <select name="kind" style="${inp};width:auto"><option value="">All services</option>${Object.entries(KINDS).map(([k, v]) => `<option value="${k}" ${k === kind ? "selected" : ""}>${v.icon} ${esc(v.label)}</option>`).join("")}</select>
  <input name="q" value="${esc(q)}" placeholder="Search ref, phone, place, partner…" style="${inp};max-width:320px">
  <button class="btn btn-blue">Search</button>
</form>${table}`)}
`));
    } catch (e) {
      console.error("[JOBS DESK]", e);
      res.status(500).send(layout("Jobs Desk", `<p>Error: ${esc(e.message)}</p>`));
    }
  });

  // ── NEW ─────────────────────────────────────────────────────────────────────
  router.get("/jobs/new", requireSupplierAdmin, (req, res) => {
    const k = KINDS[req.query.kind] ? req.query.kind : "delivery";
    res.send(layout("New Job", `
${msgBox(req)}
<h2 style="margin:0 0 6px">➕ New Request</h2>
<div style="color:#6b7280;font-size:13px;margin-bottom:14px">For a customer who called or messaged you directly. Add a price to send them the Pay card straight away.</div>
${box(`<form method="post" action="/zq-admin/jobs/new" id="jf">
  ${lbl("Service")}<select name="kind" id="kind" style="${inp}">${Object.entries(KINDS).map(([key, v]) => `<option value="${key}" ${key === k ? "selected" : ""}>${v.icon} ${esc(v.label)}</option>`).join("")}</select>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
    <div>${lbl("Customer WhatsApp number *")}<input name="customerPhone" required placeholder="0771234567 or +44…" style="${inp}"></div>
    <div>${lbl("Customer name")}<input name="customerName" style="${inp}"></div>
  </div>
  <div class="f-delivery" style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
    <div>${lbl("Pickup *")}<input name="pickup" placeholder="Avondale shops" style="${inp}"></div>
    <div>${lbl("Drop-off *")}<input name="dropoff" placeholder="Borrowdale" style="${inp}"></div>
  </div>
  <div class="f-truck">${lbl("Truck size")}<select name="vehicle" style="${inp}">${[...VEHICLES, UNSURE].map(v => `<option value="${v.code}">${v.icon} ${esc(v.label)}</option>`).join("")}</select></div>
  ${lbl('<span id="dlabel">What / when *</span>')}<textarea name="details" required rows="3" style="${inp}"></textarea>
  <div class="f-repair">${lbl("Where & when")}<input name="area" placeholder="Mabelreign, today afternoon" style="${inp}"></div>
  <div class="f-family">${lbl("Who receives it (name, phone, area)")}<input name="recipientRaw" placeholder="Mai Tendai 0772123456 Glen View" style="${inp}"></div>
  <div style="display:grid;grid-template-columns:1fr 2fr;gap:10px">
    <div>${lbl("Price (USD) - optional")}<input name="price" type="number" step="0.01" min="0" style="${inp}"></div>
    <div>${lbl("Price note (shown to customer)")}<input name="priceNote" placeholder="e.g. includes parts" style="${inp}"></div>
  </div>
  <div style="margin-top:14px"><button class="btn btn-green">Create${" "}request</button> <a class="btn btn-gray" href="/zq-admin/jobs">Cancel</a></div>
</form>
<script>
(function(){var s=document.getElementById('kind');function u(){var k=s.value;
document.querySelectorAll('.f-delivery').forEach(function(e){e.style.display=(k==='delivery'||k==='truck')?'grid':'none'});
document.querySelectorAll('.f-truck').forEach(function(e){e.style.display=k==='truck'?'block':'none'});
document.querySelectorAll('.f-repair').forEach(function(e){e.style.display=(k==='plumbing'||k==='electrical')?'block':'none'});
document.querySelectorAll('.f-family').forEach(function(e){e.style.display=k==='family'?'block':'none'});
document.getElementById('dlabel').textContent=k==='truck'?'Load / hire details / when *':k==='delivery'?'What are we moving / when *':k==='family'?'Shopping list / errand *':'What needs fixing *';}
s.addEventListener('change',u);u();})();
</script>`)}
`));
  });

  router.post("/jobs/new", requireSupplierAdmin, async (req, res) => {
    const b = req.body || {};
    try {
      const job = await createJob({
        kind: b.kind, customerPhone: b.customerPhone, customerName: b.customerName,
        pickup: b.pickup, dropoff: b.dropoff, details: b.details, area: b.area, recipientRaw: b.recipientRaw,
        vehicle: b.kind === "truck" ? String(b.vehicle || "") : "",
        source: "admin", createdBy: by(req), alertAdmins: false
      });
      let msg = `${job.ref} created.`;
      if (String(b.price || "").trim() && Number(b.price) > 0) {
        const { via } = await applyPrice(job._id, Number(b.price), { note: b.priceNote, by: by(req) });
        msg += ` Price sent (${via}).`;
      }
      res.redirect(back(job._id, "ok", msg));
    } catch (e) {
      res.redirect(withMsg(`/zq-admin/jobs/new?kind=${encodeURIComponent(b.kind || "")}`, "err", e.message));
    }
  });

  // ── PAYOUTS ─────────────────────────────────────────────────────────────────
  router.get("/jobs/payouts", requireSupplierAdmin, async (req, res) => {
    try {
      const rows = await AssuredJob.find({ payoutStatus: { $ne: "paid" }, payout: { $gt: 0 }, status: { $in: ["assigned", "done"] } })
        .sort({ "partner.phone": 1, assignedAt: 1 }).limit(300).lean();
      const groups = {};
      rows.forEach(j => { const k = j.partner?.phone || "?"; (groups[k] = groups[k] || { name: j.partner?.name || k, jobs: [], total: 0 }).jobs.push(j); groups[k].total += j.payout || 0; });
      const html = Object.entries(groups).map(([ph, g]) => box(`
<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><div><b>${esc(g.name)}</b> · ${wa(ph)}</div><div style="font-size:18px;font-weight:700">${money(g.total)}</div></div>
<table style="width:100%;font-size:13px;border-collapse:collapse">${g.jobs.map(j => `<tr style="border-top:1px solid #f1f5f9">
  <td style="padding:6px"><a href="/zq-admin/jobs/${j._id}">${esc(j.ref)}</a></td><td style="padding:6px">${esc(jobOneLine(j).slice(0, 90))}</td>
  <td style="padding:6px">${statusBadge(j)}</td><td style="padding:6px;white-space:nowrap">${money(j.payout)}</td>
  <td style="padding:6px"><form method="post" action="/zq-admin/jobs/${j._id}/payout" style="margin:0"><input type="hidden" name="paid" value="1"><input type="hidden" name="return" value="payouts"><button class="btn btn-green btn-sm">Mark paid</button></form></td>
</tr>`).join("")}</table>`)).join("");
      res.send(layout("Partner Payouts", `${msgBox(req)}<h2 style="margin:0 0 6px">💵 Partner Payouts</h2>
<div style="color:#6b7280;font-size:13px;margin-bottom:14px">What we still owe partners for jobs they've been given. <a href="/zq-admin/jobs">← Jobs Desk</a></div>
${html || box('<div style="color:#6b7280">Nothing owed. 👍</div>')}`));
    } catch (e) { res.status(500).send(layout("Partner Payouts", `<p>Error: ${esc(e.message)}</p>`)); }
  });

  // ── FILE (photo / document the customer sent) ───────────────────────────────
  router.get("/jobs/:id/file/:name", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.id)) return res.status(404).send("Not found");
      const j = await AssuredJob.findById(req.params.id, { media: 1, ref: 1 }).lean();
      const m = (j?.media || []).find(x => x.name === req.params.name);
      const fp = m && filePath(m.name);
      if (!fp) return res.status(404).send("Not found");
      res.setHeader("Content-Type", m.mime || "application/octet-stream");
      res.setHeader("Content-Disposition", `${m.image || m.mime === "application/pdf" ? "inline" : "attachment"}; filename="${String(m.original || m.name).replace(/[^\w.\- ]+/g, "_")}"`);
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.sendFile(fp, err => { if (err && !res.headersSent) res.status(404).send("File missing"); });
    } catch (e) { res.status(500).send("Error"); }
  });

  // ── ONE JOB ─────────────────────────────────────────────────────────────────
  router.get("/jobs/:id", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.id)) return res.redirect("/zq-admin/jobs");
      const j = await AssuredJob.findById(req.params.id).lean();
      if (!j) return res.redirect(withMsg("/zq-admin/jobs", "err", "Job not found"));
      const k = KINDS[j.kind] || KINDS.delivery;
      const paid = j.payment?.status === "paid";
      const open = ["new", "priced", "paid", "assigned"].includes(j.status);
      const opts = ["paid", "assigned"].includes(j.status) ? await partnerOptions(j.kind, { limit: 12, vehicle: j.vehicle || "" }) : [];
      // Partners asked for prices from the Quote Desk (📤 Ask partners) - trucks, riders, trades…
      let pq = null;
      try { pq = await (await import("../models/quoteRequest.js")).default.findOne({ "origin.kind": "aj", "origin.id": String(j._id) }).sort({ createdAt: -1 }).lean(); } catch (_) {}
      const pick0 = j.pickedPartner?.phone ? j.pickedPartner : null;
      const post = (path, label, cls = "btn-blue", fields = "", confirm = "") =>
        `<form method="post" action="/zq-admin/jobs/${j._id}/${path}" style="display:inline-block;margin:0 6px 6px 0"${confirm ? ` onsubmit="return confirm('${esc(confirm)}')"` : ""}>${fields}<button class="btn ${cls} btn-sm">${label}</button></form>`;

      const info = box(`
<div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><div style="font-size:20px;font-weight:700">${esc(k.icon)} ${esc(j.ref)}</div><div>${statusBadge(j)}</div></div>
<div style="color:#6b7280;font-size:12px;margin:4px 0 12px">${esc(k.label)} · ${esc(fmtWhen(j.createdAt))} · via ${esc(j.source)}${j.createdBy ? " (" + esc(j.createdBy) + ")" : ""}</div>
<pre style="white-space:pre-wrap;font-family:inherit;background:#f9fafb;padding:12px;border-radius:8px;margin:0 0 10px">${esc(jobLines(j))}</pre>
<div>👤 Customer: ${wa(j.customerPhone)} ${j.customerName ? "· " + esc(j.customerName) : ""}${/^263/.test(j.customerPhone) ? "" : " 🌍 abroad"}</div>
${j.kind === "family" && j.recipient?.phone ? `<div>🏠 Recipient: ${esc(j.recipient.name || "")} ${wa(j.recipient.phone)} ${esc(j.recipient.area || "")}</div>` : ""}
<div style="margin-top:8px">💰 Price: <b>${j.price ? money(j.price) : "not set"}</b>${j.priceNote ? ` · <i>${esc(j.priceNote)}</i>` : ""}${j.quoteSentVia ? ` <span style="color:#9ca3af">(sent via ${esc(j.quoteSentVia)})</span>` : ""}</div>
<div>💳 Payment: <b>${esc(j.payment?.status || "none")}</b>${j.payment?.method ? " · " + esc(j.payment.method) : ""}${j.payment?.payNumber ? " · " + esc(j.payment.payNumber) : ""}${j.payment?.paidAt ? " · " + esc(fmtWhen(j.payment.paidAt)) : ""}${j.payment?.ref ? `<div style="color:#9ca3af;font-size:11px">${esc(j.payment.ref)}</div>` : ""}</div>
${j.partner?.phone ? `<div>👷 Partner: <b>${esc(j.partner.name)}</b> ${wa(j.partner.phone)} · ${esc(j.partner.source || "")}${j.partnerNotifiedVia ? ` <span style="color:#9ca3af">(told via ${esc(j.partnerNotifiedVia)})</span>` : ""}</div>
<div>💵 Partner pay: <b>${j.payout != null ? money(j.payout) : "not set"}</b> · ${esc(j.payoutStatus || "unpaid")}${j.price && j.payout != null ? ` · margin <b>${money(j.price - j.payout)}</b>` : ""}</div>` : ""}
${j.rating ? `<div>⭐ Rating: ${j.rating >= 5 ? "Great" : j.rating >= 3 ? "OK" : "Not good"}</div>` : ""}
${j.problem ? `<div style="background:#fef3c7;padding:8px 10px;border-radius:8px;margin-top:8px">⚠️ ${esc(j.problem)}</div>` : ""}
${j.cancelReason ? `<div style="color:#6b7280;margin-top:6px">Reason: ${esc(j.cancelReason)}</div>` : ""}`);

      let actions = "";
      if (open) {
        const ps = pq?.sellers || [];
        const prow = x => {
          const price = typeof x.replyTotal === "number" ? x.replyTotal : null;
          const st = x.status === "chosen" ? "✅ chosen" : x.status === "replied" ? "💬 replied" : x.status === "declined" ? "❌ not available" : "⏳ asked";
          return `<tr><td style="padding:6px"><b>${esc(x.name || "")}</b>${x.partnerType === "truck" ? " 🚚" : ""}<div style="color:#6b7280;font-size:12px">${esc(local(x.phone || ""))}</div></td>
  <td style="padding:6px;font-size:13px">${st}</td>
  <td style="padding:6px">${price !== null ? `<b>${money(price)}</b>` : ""}${x.replyText ? `<div style="font-size:12px;color:#374151;white-space:pre-wrap">${esc(String(x.replyText).slice(0, 200))}</div>` : ""}</td>
  <td style="padding:6px;white-space:nowrap">${price !== null && ["new", "priced"].includes(j.status) ? `<button type="button" class="btn btn-gray btn-sm" title="Fill the customer price: their price + 20% (edit before sending)" onclick="var a=document.querySelector('input[name=amount]');if(a){a.value=(Math.ceil(${price}*1.2*2)/2).toFixed(2);a.focus();}">💲 Use +20%</button>` : ""}
  ${x.status !== "chosen" && x.status !== "declined" && pq ? `<form method="post" action="/zq-admin/quote-desk/${pq._id}/choose" style="display:inline-block" onsubmit="return confirm('Choose ${esc(String(x.name || "").replace(/['"\\]/g, ""))}?${["paid", "assigned"].includes(j.status) ? " They are assigned now and the customer gets their contact." : " Saved as the pick - assign once paid."}')"><input type="hidden" name="sid" value="${esc(String(x.supplierId || ""))}"><input type="hidden" name="back" value="/zq-admin/jobs/${j._id}"><button class="btn btn-green btn-sm">✅ Choose</button></form>` : ""}</td></tr>`;
        };
        actions += box(`${h(`👷 Partner prices${ps.length ? ` · ${ps.filter(x => x.status === "replied" || x.status === "chosen").length}/${ps.length} replied` : ""}`)}
${pick0 ? `<div style="background:#ecfdf5;padding:8px 10px;border-radius:8px;margin-bottom:8px;font-size:13px">⭐ Picked: <b>${esc(pick0.name || "")}</b> ${esc(local(pick0.phone))}${pick0.price != null ? ` · ${money(pick0.price)}` : ""}${["paid", "assigned"].includes(j.status) ? "" : " - assign them once the customer has paid."}</div>` : ""}
${ps.length ? `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse"><tbody>${ps.map(prow).join("")}</tbody></table></div>` : `<div style="font-size:13px;color:#6b7280;margin-bottom:8px">Send this job to trucks, riders, plumbers, electricians… of your choice. They reply with a price or a note - to you only. The customer isn't messaged and their number stays hidden.</div>`}
<form method="post" action="/zq-admin/quick-quote/partners" style="display:inline-block;margin:8px 6px 0 0"><input type="hidden" name="from" value="aj:${j._id}"><input type="hidden" name="customerPhone" value="${esc(j.customerPhone)}">
  <button class="btn btn-blue btn-sm">📤 ${ps.length ? "Ask more partners" : `Ask ${j.kind === "truck" ? "trucks" : j.kind === "delivery" || j.kind === "family" ? "riders" : "trades"} for prices`}</button></form>
${pq ? `<a class="btn btn-gray btn-sm" style="margin-top:8px" href="/zq-admin/quote-desk/${pq._id}">Open on the Quote Desk (message, forward, more)</a>` : ""}
<div style="margin-top:8px"><a class="btn btn-gray btn-sm" href="/zq-admin/partner-desk/new?kind=truck&src=aj:${j._id}">🚚 Send to Trucks Job Desk</a> <a class="btn btn-gray btn-sm" href="/zq-admin/partner-desk/new?kind=biker&src=aj:${j._id}">🏍️ Send to Bikers Job Desk</a>
<div style="font-size:12px;color:#6b7280;margin-top:4px">Every truck owner / rider you tick gets it - approved or not, paid or not - with 💵 Set Price; the one you choose shows here as ⭐ Picked.</div></div>`);
      }
      if (["new", "priced"].includes(j.status)) {
        actions += box(`${h(j.status === "new" ? "💲 Set the price" : "💲 Change the price")}
<form method="post" action="/zq-admin/jobs/${j._id}/price" style="display:grid;grid-template-columns:140px 1fr auto;gap:8px;align-items:end">
  <div>${lbl("Price (USD)")}<input name="amount" type="number" step="0.01" min="0.5" required value="${j.price || ""}" style="${inp}"></div>
  <div>${lbl("Note for customer (optional)")}<input name="note" value="${esc(j.priceNote || "")}" placeholder="e.g. includes parts" style="${inp}"></div>
  <button class="btn btn-green">Send to customer</button>
</form>
<div style="font-size:12px;color:#6b7280;margin-top:6px">They get a 💰 card with ${cardEnabled() ? "EcoCash and card" : "EcoCash"} pay buttons (or a template + "reply PAY" if they haven't chatted in 24h).</div>`);
        if (j.status === "priced") {
          actions += box(`${h("Payment")}${post("resend", "📨 Resend price")}${post("check", "🔄 Check payment now", "btn-gray")}${post("paid", "💵 Mark paid (cash / bank)", "btn-orange", '<input type="hidden" name="method" value="cash">', "Mark as paid in cash / bank?")}`);
        }
      }
      if (["paid", "assigned"].includes(j.status)) {
        actions += box(`${h(j.status === "paid" ? "👷 Assign a partner" : "👷 Reassign")}
<form method="post" action="/zq-admin/jobs/${j._id}/assign">
  ${lbl("Pick a partner")}
  <select name="pick" style="${inp}"><option value="">- type a new partner below -</option>${pick0 ? `<option value="picked" selected>⭐ Picked: ${esc(pick0.name || "")} · ${esc(local(pick0.phone))}${pick0.price != null ? " · " + money(pick0.price) : ""}</option>` : ""}${opts.map(o => `<option value="${o.supplierId ? "sid:" + o.supplierId : "ph:" + o.phone}">${esc(o.name)} · ${esc(local(o.phone))} · ${o.supplierId ? "ZimQuote " + esc(k.who) : "partner"}${o.jobs ? ` · ${o.jobs} jobs` : ""}</option>`).join("")}</select>
  <div style="display:grid;grid-template-columns:1fr 1fr 120px;gap:8px">
    <div>${lbl("…or name")}<input name="name" style="${inp}"></div>
    <div>${lbl("number")}<input name="phone" placeholder="0772123456" style="${inp}"></div>
    <div>${lbl("Their pay (USD)")}<input name="payout" type="number" step="0.01" min="0"${pick0?.price != null ? ` value="${pick0.price}"` : ""} placeholder="${j.price ? (Math.round(j.price * 0.75 * 2) / 2).toFixed(2) : ""}" style="${inp}"></div>
  </div>
  <div style="margin-top:10px"><button class="btn btn-green">Assign &amp; tell customer + partner</button></div>
</form>${j.kind === "truck" ? `<div style="font-size:12px;color:#6b7280;margin-top:8px">🚚 The list shows approved + paid trucks (same size first). Any other driver: type the name and number. <a href="/zq-admin/trucks">All trucks →</a></div>` : ""}`);
        actions += box(`${h("Finish")}${post("done", "🎉 Mark done", "btn-green", "", "Mark this job done? The customer is asked to rate it.")}`);
      }
      if (open) {
        actions += box(`${h("Can't do it?")}
<form method="post" action="/zq-admin/jobs/${j._id}/decline" style="display:flex;gap:8px" onsubmit="return confirm('Decline and tell the customer?')">
  <input name="reason" placeholder="Reason shown to customer (optional)" style="${inp}"><button class="btn btn-red">Decline</button>
</form>${["new", "priced"].includes(j.status) ? `<div style="margin-top:8px">${post("cancel", "Cancel quietly (no message)", "btn-gray", "", "Cancel without messaging the customer?")}</div>` : ""}`);
      }
      if (paid && j.status !== "refunded") {
        actions += box(`${h("💸 Refund")}<div style="font-size:13px;color:#6b7280;margin-bottom:8px">Send ${money(j.price)} back to ${esc(j.payment?.payNumber || local(j.customerPhone))} (${esc(j.payment?.method || "")}), then confirm here - the customer is told.</div>${post("refunded", "💸 Mark refunded", "btn-red", "", "Confirm the refund has been sent?")}`);
      }
      if (j.partner?.phone) {
        actions += box(`${h("💵 Partner pay")}
<form method="post" action="/zq-admin/jobs/${j._id}/payout" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
  <input name="payout" type="number" step="0.01" min="0" value="${j.payout != null ? j.payout : ""}" style="${inp};max-width:140px">
  <label style="font-size:13px"><input type="checkbox" name="paid" value="1" ${j.payoutStatus === "paid" ? "checked" : ""}> paid to partner</label>
  <button class="btn btn-blue btn-sm">Save</button>
</form>`);
      }
      actions += box(`${h("📝 Internal note")}<form method="post" action="/zq-admin/jobs/${j._id}/note"><textarea name="note" rows="2" style="${inp}">${esc(j.adminNote || "")}</textarea><button class="btn btn-gray btn-sm" style="margin-top:6px">Save note</button></form>`);

      const fileUrl = name => `/zq-admin/jobs/${j._id}/file/${encodeURIComponent(name)}`;
      const mediaByName = Object.fromEntries((j.media || []).map(m => [m.name, m]));
      const chatRows = (j.messages || []).map(x => {
        const mine = x.from === "admin";
        const m = x.file ? mediaByName[x.file] : null;
        const file = m ? (m.image
          ? `<a href="${fileUrl(m.name)}" target="_blank"><img src="${fileUrl(m.name)}" alt="photo" style="max-width:220px;max-height:220px;border-radius:8px;display:block;margin-top:4px"></a>`
          : `<a href="${fileUrl(m.name)}" target="_blank">📄 ${esc(m.original || m.name)}</a>`) : "";
        return `<div style="display:flex;justify-content:${mine ? "flex-end" : "flex-start"};margin:6px 0">
  <div style="max-width:85%;background:${mine ? "#dcfce7" : "#f3f4f6"};padding:8px 10px;border-radius:10px">
    <div style="font-size:11px;color:#6b7280">${mine ? "ZimQuote" + (x.by ? " · " + esc(x.by) : "") : "Customer"} · ${esc(fmtWhen(x.at))}</div>
    ${x.text ? `<div style="white-space:pre-wrap">${esc(x.text)}</div>` : ""}${file}
  </div></div>`;
      }).join("");
      const chat = box(`${h(`💬 Messages &amp; files${(j.media || []).length ? ` · 📎 ${j.media.length}` : ""}`)}
<div style="max-height:460px;overflow-y:auto">${chatRows || '<div style="color:#6b7280;font-size:13px">No messages or photos yet.</div>'}</div>
<form method="post" action="/zq-admin/jobs/${j._id}/message" style="margin-top:10px">
  <textarea name="text" rows="2" required placeholder="Ask for details or photos, e.g. Please send a photo of the leak" style="${inp}"></textarea>
  <button class="btn btn-blue btn-sm" style="margin-top:6px">Send to customer on WhatsApp</button>
</form>`);
      const hist = box(`${h("History")}<table style="width:100%;font-size:12px;border-collapse:collapse">${(j.history || []).slice().reverse().map(x => `<tr style="border-top:1px solid #f1f5f9"><td style="padding:5px;white-space:nowrap;color:#6b7280">${esc(fmtWhen(x.at))}</td><td style="padding:5px">${esc(x.by)}</td><td style="padding:5px"><b>${esc(x.event)}</b> ${esc(x.note || "")}</td></tr>`).join("")}</table>`);

      res.send(layout(`Job: ${j.ref}`, `${msgBox(req)}
<div style="margin-bottom:10px"><a href="/zq-admin/jobs">← Jobs Desk</a></div>
<div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px" class="grid2">
  <div>${info}${chat}${hist}</div><div>${actions}</div>
</div>
<style>@media(max-width:900px){.grid2{grid-template-columns:1fr!important}}</style>`));
    } catch (e) {
      console.error("[JOB]", e);
      res.status(500).send(layout("Job", `<p>Error: ${esc(e.message)}</p>`));
    }
  });

  // ── ACTIONS ─────────────────────────────────────────────────────────────────
  const act = (path, fn) => router.post(`/jobs/:id/${path}`, requireSupplierAdmin, async (req, res) => {
    const id = req.params.id;
    if (!isId(id)) return res.redirect("/zq-admin/jobs");
    try {
      const msg = await fn(id, req.body || {}, req);
      if (req.body?.return === "payouts") return res.redirect(withMsg("/zq-admin/jobs/payouts", "ok", msg || "Saved"));
      res.redirect(back(id, "ok", msg || "Saved"));
    } catch (e) {
      if (req.body?.return === "payouts") return res.redirect(withMsg("/zq-admin/jobs/payouts", "err", e.message));
      res.redirect(back(id, "err", e.message));
    }
  });

  act("price", async (id, b, req) => {
    const { job, via } = await applyPrice(id, Number(b.amount), { note: b.note || "", by: by(req) });
    return `${money(job.price)} sent to ${local(job.customerPhone)} (${via}${via === "template" ? " - they reply PAY" : ""})`;
  });
  act("resend", async (id) => {
    const j = await AssuredJob.findById(id);
    if (!j || j.status !== "priced") throw new Error("Only priced jobs can be resent");
    const via = await sendQuote(j);
    await AssuredJob.updateOne({ _id: j._id }, { $set: { quoteSentVia: via } });
    return `Price card sent again (${via})`;
  });
  act("check", async (id) => {
    const r = await checkPayment(id);
    return r === "paid" ? "Paid ✅ - customer and admins told" : `Payment status: ${r}`;
  });
  act("paid", async (id, b, req) => {
    const j = await AssuredJob.findById(id).lean();
    if (!j?.price) throw new Error("Set a price first");
    const ok = await markPaid(id, { method: ["cash", "bank", "ecocash", "card"].includes(b.method) ? b.method : "cash", by: by(req) });
    return ok ? "Marked paid - customer got a receipt. Now assign a partner." : "Already paid";
  });
  act("assign", async (id, b, req) => {
    let partner = null;
    const pick = String(b.pick || "");
    if (String(b.phone || "").trim()) {
      partner = { name: b.name || "", phone: b.phone, source: "outside" };
    } else if (pick.startsWith("sid:") && isId(pick.slice(4))) {
      partner = await partnerById(pick.slice(4));
      if (!partner) throw new Error("Partner not found");
    } else if (pick === "picked") {
      const jj = await AssuredJob.findById(id).lean();
      const pp = jj?.pickedPartner;
      if (!pp?.phone) throw new Error("No picked partner on this job");
      partner = { name: pp.name || "", phone: pp.phone, supplierId: pp.partnerType === "truck" ? null : (pp.supplierId ? String(pp.supplierId) : null), source: pp.partnerType === "truck" ? "truck" : (pp.supplierId ? "platform" : "outside") };
    } else if (pick.startsWith("ph:")) {
      const ph = intl(pick.slice(3));
      const prev = await AssuredJob.findOne({ "partner.phone": ph }).sort({ assignedAt: -1 }).lean();
      partner = { name: prev?.partner?.name || "", phone: ph, supplierId: prev?.partner?.supplierId ? String(prev.partner.supplierId) : null, source: prev?.partner?.source || "outside" };
    }
    if (!partner) throw new Error("Pick a partner or type a name and number");
    const payout = String(b.payout || "").trim() === "" ? null : Number(b.payout);
    const { job, partnerVia } = await assignPartner(id, { ...partner, payout, by: by(req) });
    return `Assigned to ${job.partner.name}. Customer told; partner told via ${partnerVia}${partnerVia === "template" ? " (outside 24h - a call helps)" : ""}`;
  });
  act("done", async (id) => { const j = await markDone(id, { by: "admin" }); return `${j.ref} done - customer asked to rate`; });
  act("decline", async (id, b, req) => { const j = await declineJob(id, { reason: b.reason || "", by: by(req) }); return `${j.ref} declined - customer told${j.refundRequested ? ". Refund them, then Mark refunded." : ""}`; });
  act("cancel", async (id, b, req) => { const j = await cancelJob(id, { by: by(req), reason: "cancelled by admin" }); return `${j.ref} cancelled`; });
  act("refunded", async (id, b, req) => { const j = await markRefunded(id, { by: by(req) }); return `${j.ref} refunded - customer told`; });
  act("payout", async (id, b, req) => {
    const paidFlag = b.return === "payouts" ? true : b.paid === "1";
    await setPayout(id, { payout: b.payout === undefined ? null : b.payout, paid: paidFlag, by: by(req) });
    return "Partner pay saved";
  });
  act("message", async (id, b, req) => {
    const via = await sendCustomerMessage(id, b.text, { by: by(req) });
    return `Message sent (${via}${via === "template" ? " - they haven't chatted in 24h" : ""}). Their reply comes to your WhatsApp and shows here.`;
  });
  act("note", async (id, b) => {
    await AssuredJob.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { adminNote: String(b.note || "").slice(0, 2000) } });
    return "Note saved";
  });
}

export default registerAssuredAdminRoutes;
