// routes/bizMoneyReports.js
// ═════════════════════════════════════════════════════════════════════════════
// 📊 Money reports for a business - by year, term, quarter, month or custom
// dates, any branch, any clerks - summary (money made, expenses, by clerk /
// branch / month) and a detailed running-balance ledger. CSV + print / PDF.
//
// ADMIN (login) - registered from routes/supplierFinancialAdmin.js, before /:phone:
//   GET  /zq-admin/suppliers/:id/finance/reports            page (?view=summary|ledger)
//   GET  /zq-admin/suppliers/:id/finance/reports?format=csv download
//   POST /zq-admin/suppliers/:id/finance/reports/link       new company link (old one stops working)
//
// COMPANY (no login, read only) - server.js:  app.use("/reports", bizReportPortal);
//   GET  /reports/:supplierId/:token                        same page, their business only
//   GET  /reports/:supplierId/:token/jobcards               their job cards (routes/jobCardsAdmin.js)
// The link is signed (ZQ_REPORT_SECRET, else SESSION_SECRET) and can be reset.
// ═════════════════════════════════════════════════════════════════════════════
import express from "express";
import crypto from "crypto";
import mongoose from "mongoose";
import SupplierProfile from "../models/supplierProfile.js";
import { periodFrom, buildBizReport, buildBizLedger, listPeople, fmtDay } from "../services/bizReports.js";
import { financeNav } from "./financeNav.js";

const SECRET = () => process.env.ZQ_REPORT_SECRET || process.env.SESSION_SECRET || process.env.ZQ_INTEL_SHARE_SECRET || "";
const SITE = () => String(process.env.ZQ_ADMIN_URL || process.env.BASE_URL || process.env.PUBLIC_URL || "https://cripfcnt.com").replace(/\/+$/, "");
const settings = () => mongoose.connection.collection("zq_settings");
const escH = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n, cur = "USD") => `${cur === "ZWL" ? "Z$" : cur === "ZAR" ? "R" : "$"}${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const arr = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]).map(String);
const when = (d) => new Date(d).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

// ── Company link ─────────────────────────────────────────────────────────────
async function linkVersion(supplierId) {
  try { return (await settings().findOne({ _id: `bizrep:${supplierId}` }))?.v || 1; } catch (_) { return 1; }
}
export async function companyToken(supplierId) {
  if (!SECRET()) return "";
  const v = await linkVersion(supplierId);
  return crypto.createHmac("sha256", SECRET()).update(`bizrep:${supplierId}:${v}`).digest("hex").slice(0, 32);
}
export async function companyLink(supplierId) {
  const t = await companyToken(supplierId);
  return t ? `${SITE()}/reports/${supplierId}/${t}` : "";
}
async function tokenOk(supplierId, t) {
  const good = await companyToken(supplierId);
  return !!good && typeof t === "string" && t.length === good.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(good));
}

async function loadBiz(supplierId) {
  if (!mongoose.isValidObjectId(String(supplierId || ""))) return {};
  const supplier = await SupplierProfile.findById(supplierId).lean();
  if (!supplier?.businessId) return { supplier };
  const Business = (await import("../models/business.js")).default;
  return { supplier, biz: await Business.findById(supplier.businessId).lean() };
}

// ── Shared page ──────────────────────────────────────────────────────────────
const CSS = `<style>
.fr-wrap{max-width:1180px}.fr-f{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:16px}
.fr-f label{display:block;font-size:12px;color:#64748b;margin-bottom:3px;font-weight:600}.fr-f select,.fr-f input{padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;font:inherit;font-size:14px}
.fr-clerks{display:flex;flex-wrap:wrap;gap:6px 14px;max-height:120px;overflow:auto;font-size:13px;padding:6px 0}.fr-clerks label{display:inline-flex;gap:5px;align-items:center;color:#1e293b;font-weight:400;font-size:13px}
.fr-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:16px}.fr-s{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px}
.fr-s b{display:block;font-size:20px;margin-top:2px}.fr-s span{font-size:12px;color:#64748b}.g{color:#16a34a}.r{color:#dc2626}.o{color:#b45309}
.fr-p{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:16px;overflow-x:auto}.fr-p h3{font-size:15px;margin:0 0 10px}
.fr-t{width:100%;border-collapse:collapse;font-size:13px}.fr-t th{text-align:left;color:#64748b;border-bottom:1px solid #e2e8f0;padding:7px 6px;white-space:nowrap}.fr-t td{border-bottom:1px solid #f1f5f9;padding:7px 6px}
.fr-t td.n,.fr-t th.n{text-align:right;white-space:nowrap}.fr-bar{height:8px;background:#22c55e;border-radius:4px}.fr-bar.x{background:#f87171}
.fr-btn{display:inline-block;border:0;border-radius:8px;padding:8px 14px;font-weight:600;cursor:pointer;background:#0d9488;color:#fff;text-decoration:none;font-size:13px}.fr-btn.gray{background:#e2e8f0;color:#1e293b}.fr-btn.blue{background:#2563eb}
.fr-tabs a{display:inline-block;margin:0 6px 10px 0;padding:7px 14px;border-radius:999px;background:#e2e8f0;color:#1e293b;text-decoration:none;font-size:13px;font-weight:600}.fr-tabs a.on{background:#0d9488;color:#fff}
@media print{.fr-f,.fr-noprint,nav,header,.sidebar,.back-link{display:none!important}.fr-p,.fr-s{break-inside:avoid;border-color:#ccc}}
</style>`;

function qs(q, extra = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...q, ...extra })) arr(v).forEach(x => x !== "" && p.append(k, x));
  return p.toString();
}

function filterForm(q, people, base, p) {
  const now = new Date(), y = Number(q.year) || now.getFullYear();
  const years = []; for (let i = now.getFullYear(); i >= now.getFullYear() - 5; i--) years.push(i);
  const sel = (name, opts, v) => `<select name="${name}">${opts.map(([k, l]) => `<option value="${k}" ${String(v) === String(k) ? "selected" : ""}>${escH(l)}</option>`).join("")}</select>`;
  const picked = new Set(arr(q.clerk));
  return `<form class="fr-f" method="GET" action="${base}">
    <input type="hidden" name="view" value="${escH(q.view || "summary")}">
    <div><label>Period</label>${sel("period", [["year", "📅 Whole year"], ["term", "📘 Term"], ["quarter", "Quarter"], ["month", "Month"], ["custom", "Custom dates"]], p.key)}</div>
    <div><label>Year</label>${sel("year", years.map(v => [v, v]), y)}</div>
    <div><label>Term</label>${sel("term", [[1, "Term 1 (Jan–Apr)"], [2, "Term 2 (May–Aug)"], [3, "Term 3 (Sep–Dec)"]], q.term || 1)}</div>
    <div><label>Quarter</label>${sel("quarter", [[1, "Q1"], [2, "Q2"], [3, "Q3"], [4, "Q4"]], q.quarter || 1)}</div>
    <div><label>Month</label>${sel("month", ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((m, i) => [i + 1, m]), q.month || now.getMonth() + 1)}</div>
    <div><label>From</label><input type="date" name="from" value="${escH(q.from || "")}"></div>
    <div><label>To</label><input type="date" name="to" value="${escH(q.to || "")}"></div>
    <div><label>Branch</label>${sel("branch", [["", "All branches"], ...people.branches.map(b => [b.id, b.name])], q.branch || "")}</div>
    <div style="flex-basis:100%"><label>Clerks / staff <small style="font-weight:400">(none ticked = everyone)</small></label>
      <div class="fr-clerks">${people.staff.map(s => `<label><input type="checkbox" name="clerk" value="${escH(s.phone)}" ${picked.has(s.phone) ? "checked" : ""}> ${escH(s.name)} <small style="color:#94a3b8">${escH(s.role)}</small></label>`).join("") || "<span style='color:#94a3b8'>No staff yet</span>"}</div></div>
    <div><button class="fr-btn">Show report</button> <a class="fr-btn gray" href="${base}">Reset</a></div>
  </form>`;
}

function summaryHtml(rep, cur) {
  const t = rep.totals;
  const stat = (l, v, c = "") => `<div class="fr-s"><span>${l}</span><b class="${c}">${v}</b></div>`;
  const maxIn = Math.max(1, ...rep.byMonth.map(m => Math.max(m.moneyIn, m.moneyOut)));
  const row = (x, first) => `<tr><td>${first}</td><td class="n g">${money(x.moneyIn, cur)}</td><td class="n r">${money(x.expenses, cur)}</td><td class="n"><b class="${x.profit >= 0 ? "g" : "r"}">${money(x.profit, cur)}</b></td><td class="n">${money(x.payouts, cur)}</td><td class="n">${money(x.drawings, cur)}</td><td class="n"><b>${money(x.net, cur)}</b></td><td class="n">${x.count}</td></tr>`;
  const head = (first) => `<thead><tr><th>${first}</th><th class="n">Money in</th><th class="n">Expenses</th><th class="n">Profit</th><th class="n">Payouts</th><th class="n">Drawings</th><th class="n">Net cash</th><th class="n">Records</th></tr></thead>`;
  return `
  <div class="fr-stats">
    ${stat("💰 Money in", money(t.moneyIn, cur), "g")}${stat("💸 Expenses", money(t.expenses, cur), "r")}
    ${stat(t.profit >= 0 ? "✅ Profit (in − expenses)" : "❌ Loss (in − expenses)", money(t.profit, cur), t.profit >= 0 ? "g" : "r")}
    ${stat("🏧 Payouts", money(t.payouts, cur))}${stat("👑 Owner drawings", money(t.drawings, cur))}${stat("🧮 Net cash", money(t.net, cur))}
    ${stat("🧾 Invoiced", money(t.invoiced, cur))}${stat("⏳ Still owed on those invoices", money(t.owed, cur), "o")}
  </div>
  <div class="fr-p"><h3>💰 Where the money came from</h3><table class="fr-t"><tbody>
    <tr><td>🧾 Cash sales (receipts)</td><td class="n">${money(t.sales, cur)}</td></tr>
    <tr><td>💳 Invoice payments</td><td class="n">${money(t.invoicePayments, cur)}</td></tr>
    <tr><td>🏠 Billing / rent payments</td><td class="n">${money(t.billing, cur)}</td></tr>
    <tr><td>💵 Other income</td><td class="n">${money(t.otherIncome, cur)}</td></tr>
    <tr><td><b>Total money in</b></td><td class="n"><b>${money(t.moneyIn, cur)}</b></td></tr></tbody></table></div>
  <div class="fr-p"><h3>👥 By clerk / staff</h3><table class="fr-t">${head("Clerk")}<tbody>${rep.byClerk.map(c => row(c, `${escH(c.name)} <small style="color:#94a3b8">${escH(c.role)}</small>`)).join("") || `<tr><td colspan="8" style="color:#94a3b8">No records</td></tr>`}</tbody></table></div>
  <div class="fr-p"><h3>🏬 By branch</h3><table class="fr-t">${head("Branch")}<tbody>${rep.byBranch.map(b => row(b, escH(b.name))).join("") || `<tr><td colspan="8" style="color:#94a3b8">No records</td></tr>`}</tbody></table></div>
  <div class="fr-p"><h3>📅 Month by month</h3><table class="fr-t"><thead><tr><th>Month</th><th class="n">Money in</th><th class="n">Expenses</th><th class="n">Profit</th><th class="n">Net cash</th><th style="width:30%"></th></tr></thead><tbody>
    ${rep.byMonth.map(m => `<tr><td>${escH(m.label)}</td><td class="n g">${money(m.moneyIn, cur)}</td><td class="n r">${money(m.expenses, cur)}</td><td class="n"><b class="${m.profit >= 0 ? "g" : "r"}">${money(m.profit, cur)}</b></td><td class="n">${money(m.net, cur)}</td>
      <td><div class="fr-bar" style="width:${Math.round(m.moneyIn / maxIn * 100)}%"></div><div class="fr-bar x" style="width:${Math.round(m.moneyOut / maxIn * 100)}%;margin-top:2px"></div></td></tr>`).join("")}</tbody></table>
    <p style="font-size:12px;color:#64748b;margin:8px 0 0">Green bar = money in · red bar = money out.</p></div>
  <div class="fr-p"><h3>💸 Expenses by category</h3><table class="fr-t"><tbody>${rep.categories.map(([c, v]) => `<tr><td>${escH(c)}</td><td class="n">${money(v, cur)}</td><td class="n" style="color:#64748b">${t.expenses ? Math.round(v / t.expenses * 100) : 0}%</td></tr>`).join("") || `<tr><td style="color:#94a3b8">No expenses</td></tr>`}</tbody></table></div>
  <p style="font-size:12px;color:#64748b"><b>Reading it:</b> Profit = money in − expenses. Net cash also takes off payouts and owner drawings. Cash handovers between staff move cash, they don't make or spend money, so they are not counted (${t.handovers} handover${t.handovers === 1 ? "" : "s"} · ${money(t.handedOver, cur)} this period).</p>`;
}

function ledgerHtml(led, cur) {
  return `<div class="fr-stats">
    <div class="fr-s"><span>Opening balance</span><b>${money(led.opening, cur)}</b></div>
    <div class="fr-s"><span>+ Money in</span><b class="g">${money(led.moneyIn, cur)}</b></div>
    <div class="fr-s"><span>− Money out</span><b class="r">${money(led.moneyOut, cur)}</b></div>
    <div class="fr-s"><span>Closing balance</span><b>${money(led.closing, cur)}</b></div></div>
  <div class="fr-p"><h3>📒 Detailed ledger <small style="color:#64748b;font-weight:400">${led.rows.length} records</small></h3><table class="fr-t">
    <thead><tr><th>When</th><th>Type</th><th>Detail</th><th>Clerk</th><th>Branch</th><th class="n">In</th><th class="n">Out</th><th class="n">Balance</th></tr></thead><tbody>
    <tr style="background:#f8fafc"><td colspan="7"><b>Opening balance</b></td><td class="n"><b>${money(led.opening, cur)}</b></td></tr>
    ${led.rows.map(r => `<tr><td style="white-space:nowrap;color:#64748b">${when(r.at)}</td><td>${escH(r.label)}</td><td>${escH(r.detail || "")}</td><td>${escH(r.who)}</td><td>${escH(r.branch)}</td>
      <td class="n g">${r.dir > 0 ? money(r.amount, cur) : ""}</td><td class="n r">${r.dir < 0 ? money(r.amount, cur) : ""}</td><td class="n"><b>${money(r.balance, cur)}</b></td></tr>`).join("")}
    <tr style="background:#f8fafc"><td colspan="7"><b>Closing balance</b></td><td class="n"><b>${money(led.closing, cur)}</b></td></tr></tbody></table></div>`;
}

const csvCell = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function csv(view, data, p) {
  const L = [];
  if (view === "ledger") {
    L.push(["When", "Type", "Detail", "Clerk", "Branch", "In", "Out", "Balance"]);
    L.push(["", "Opening balance", "", "", "", "", "", data.opening]);
    data.rows.forEach(r => L.push([new Date(r.at).toISOString().replace("T", " ").slice(0, 16), r.label, r.detail || "", r.who, r.branch, r.dir > 0 ? r.amount : "", r.dir < 0 ? r.amount : "", r.balance]));
    L.push(["", "Closing balance", "", "", "", data.moneyIn, data.moneyOut, data.closing]);
  } else {
    const t = data.totals;
    L.push(["Report", p.label]); L.push([]);
    [["Money in", t.moneyIn], ["Cash sales", t.sales], ["Invoice payments", t.invoicePayments], ["Billing payments", t.billing], ["Other income", t.otherIncome], ["Expenses", t.expenses], ["Profit", t.profit], ["Payouts", t.payouts], ["Owner drawings", t.drawings], ["Net cash", t.net], ["Invoiced", t.invoiced], ["Still owed", t.owed]].forEach(x => L.push(x));
    const sec = (title, list, nameKey) => { L.push([]); L.push([title, "Money in", "Expenses", "Profit", "Payouts", "Drawings", "Net cash", "Records"]); list.forEach(x => L.push([x[nameKey], x.moneyIn, x.expenses, x.profit, x.payouts, x.drawings, x.net, x.count])); };
    sec("Clerk", data.byClerk, "name"); sec("Branch", data.byBranch, "name"); sec("Month", data.byMonth, "label");
    L.push([]); L.push(["Expense category", "Amount"]); data.categories.forEach(c => L.push(c));
  }
  return "\uFEFF" + L.map(r => r.map(csvCell).join(",")).join("\r\n");
}

/** Build the page body (or CSV) for one business. → { csv?, html? } */
export async function renderReports({ supplier, biz, q, base, admin = false }) {
  const cur = biz.currency || "USD";
  const p = periodFrom(q);
  const view = q.view === "ledger" ? "ledger" : "summary";
  const branchId = q.branch && mongoose.isValidObjectId(String(q.branch)) ? String(q.branch) : null;
  const clerks = arr(q.clerk);
  const people = await listPeople(biz);
  const data = view === "ledger"
    ? await buildBizLedger({ biz, start: p.start, end: p.end, branchId, clerks })
    : await buildBizReport({ biz, start: p.start, end: p.end, branchId, clerks });
  const fname = `${String(biz.name || "business").replace(/[^a-z0-9]+/gi, "-")}-${view}-${p.label.replace(/[^a-z0-9]+/gi, "-")}.csv`;
  if (q.format === "csv") return { csv: csv(view, data, p), filename: fname };
  const who = clerks.length ? people.staff.filter(s => clerks.includes(s.phone)).map(s => s.name).join(", ") : "All staff";
  const br = branchId ? (people.branches.find(b => b.id === branchId)?.name || "Branch") : "All branches";
  const link = admin ? await companyLink(supplier._id) : "";
  const keep = { ...q }; delete keep.view; delete keep.format;
  const html = `${CSS}<div class="fr-wrap">
    <h2 style="margin:6px 0 4px">📊 ${escH(biz.name || supplier.businessName || "Business")} - Money report</h2>
    <p style="color:#64748b;margin:0 0 12px">${escH(p.label)} · ${escH(br)} · ${escH(who)} · ${fmtDay(p.start)} – ${fmtDay(p.end)}</p>
    <div class="fr-tabs fr-noprint">
      <a class="${view === "summary" ? "on" : ""}" href="${base}?${qs(keep, { view: "summary" })}">📊 Summary</a>
      <a class="${view === "ledger" ? "on" : ""}" href="${base}?${qs(keep, { view: "ledger" })}">📒 Detailed ledger</a>
      <a href="${base.replace(/\/reports$/, "")}/jobcards">🛠 Job cards</a>
    </div>
    ${filterForm({ ...q, view }, people, base, p)}
    <div class="fr-noprint" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
      <a class="fr-btn blue" href="${base}?${qs({ ...keep, view }, { format: "csv" })}">⬇ Download CSV (Excel)</a>
      <button class="fr-btn gray" onclick="window.print()">🖨 Print / Save as PDF</button>
    </div>
    ${admin ? `<div class="fr-p fr-noprint" style="border:2px solid #bfdbfe"><h3>🔗 Company report link <small style="font-weight:400;color:#64748b">- send it to the business: they see their own reports &amp; job cards, no login</small></h3>
      ${link ? `<div style="display:flex;gap:8px;flex-wrap:wrap"><input id="frlink" readonly value="${escH(link)}" style="flex:1;min-width:280px;padding:8px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px">
        <button class="fr-btn" type="button" onclick="var e=document.getElementById('frlink');e.select();navigator.clipboard&&navigator.clipboard.writeText(e.value)">📋 Copy</button>
        <a class="fr-btn gray" target="_blank" href="${escH(link)}">Open</a>
        <a class="fr-btn gray" target="_blank" href="https://wa.me/?text=${encodeURIComponent(`Your ${biz.name || "business"} reports on ZimQuote: ${link}`)}">Send on WhatsApp</a>
        <form method="POST" action="${base}/link" style="display:inline" onsubmit="return confirm('Make a new link? The old link stops working.')"><button class="fr-btn gray">🔁 New link</button></form></div>`
      : `<p style="color:#b45309">Set ZQ_REPORT_SECRET (or SESSION_SECRET) in .env to turn on company links.</p>`}</div>` : ""}
    ${view === "ledger" ? ledgerHtml(data, cur) : summaryHtml(data, cur)}
  </div>`;
  return { html };
}

// ── ADMIN routes (inside the finance router: /suppliers/:id/finance/…) ───────
export function registerFinanceReports(router, { requireSupplierAdmin, layout, esc }) {
  const base = (id) => `/zq-admin/suppliers/${id}/finance/reports`;
  router.get("/reports", requireSupplierAdmin, async (req, res) => {
    try {
      const { supplier, biz } = await loadBiz(req.params.id);
      if (!supplier) return res.redirect("/zq-admin/suppliers");
      if (!biz) return res.send(layout("Reports", `<a href="/zq-admin/suppliers/${supplier._id}" class="back-link">← Back</a><div class="alert red" style="margin-top:14px">This listing has no business tools account yet - no records to report.</div>`));
      const out = await renderReports({ supplier, biz, q: req.query, base: base(supplier._id), admin: true });
      if (out.csv) { res.set("Content-Type", "text/csv; charset=utf-8").set("Content-Disposition", `attachment; filename="${out.filename}"`); return res.send(out.csv); }
      const ok = req.query.success ? `<div class="alert green">✅ ${esc(req.query.success)}</div>` : "";
      res.send(layout("Reports", `<div class="fr-noprint">${financeNav(supplier._id, req.query.view === "ledger" ? "ledger2" : "yearly")}</div>${ok}${out.html}`));
    } catch (e) { res.send(layout("Reports", `<div class="alert red">${esc(e.message)}</div>`)); }
  });
  router.post("/reports/link", requireSupplierAdmin, async (req, res) => {
    try {
      const v = (await linkVersion(req.params.id)) + 1;
      await settings().updateOne({ _id: `bizrep:${req.params.id}` }, { $set: { v, at: new Date() } }, { upsert: true });
      res.redirect(`${base(req.params.id)}?success=${encodeURIComponent("New link made - the old one no longer works.")}`);
    } catch (e) { res.redirect(`${base(req.params.id)}?error=${encodeURIComponent(e.message)}`); }
  });
}

// ── COMPANY portal (public, signed link) ─────────────────────────────────────
export const bizReportPortal = express.Router({ mergeParams: true });
const shell = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escH(title)}</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:18px}.top{max-width:1180px;margin:0 auto 14px;font-size:13px;color:#64748b}</style></head>
<body><div class="top">ZimQuote Business · read-only company view</div><div style="max-width:1180px;margin:0 auto">${body}</div></body></html>`;
async function portalGuard(req, res) {
  const { id, token } = req.params;
  if (!(await tokenOk(id, token))) { res.status(404).send(shell("Not found", "<h2>Link not found</h2><p>This report link is wrong or was replaced. Ask ZimQuote for a new link.</p>")); return null; }
  const ctx = await loadBiz(id);
  if (!ctx.biz) { res.status(404).send(shell("Not found", "<h2>No records yet</h2>")); return null; }
  res.set("X-Robots-Tag", "noindex, nofollow").set("Referrer-Policy", "no-referrer").set("Cache-Control", "private, no-store");
  return ctx;
}
bizReportPortal.get("/:id/:token", async (req, res) => {
  try {
    const ctx = await portalGuard(req, res); if (!ctx) return;
    const base = `/reports/${req.params.id}/${req.params.token}`;
    const out = await renderReports({ ...ctx, q: req.query, base: `${base}/reports` });
    if (out.csv) { res.set("Content-Type", "text/csv; charset=utf-8").set("Content-Disposition", `attachment; filename="${out.filename}"`); return res.send(out.csv); }
    res.send(shell(`${ctx.biz.name || "Business"} reports`, out.html));
  } catch (e) { res.status(500).send(shell("Error", `<p>Something went wrong: ${escH(e.message)}</p>`)); }
});
// /reports/:id/:token/reports?... (same page - keeps the tab links simple)
bizReportPortal.get("/:id/:token/reports", (req, res) => res.redirect(`/reports/${req.params.id}/${req.params.token}?${qs(req.query)}`));

export default bizReportPortal;
