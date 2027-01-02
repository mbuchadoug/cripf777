// routes/jobCardsAdmin.js
// ═════════════════════════════════════════════════════════════════════════════
// 🛠 JOB CARDS on the web (services/jobCards.js) - same cards as WhatsApp.
//
// ADMIN - registered from routes/supplierFinancialAdmin.js (before /:phone):
//   GET  /zq-admin/suppliers/:id/finance/jobcards            list · filters · who is accountable
//   GET  /zq-admin/suppliers/:id/finance/jobcards/new        raise one (with photos)
//   GET  /zq-admin/suppliers/:id/finance/jobcards/:jid       card: photos, chat, status, assign
//   POST …/jobcards/new · …/:jid/comment · …/:jid/status · …/:jid/assign · …/:jid/photo · …/:jid/edit
// COMPANY (read only) - on the signed report link (routes/bizMoneyReports.js):
//   GET  /reports/:id/:token/jobcards  and  /reports/:id/:token/jobcards/:jid
// Photos go to public/docs/generated/jobcards (same place WhatsApp request photos go).
// ═════════════════════════════════════════════════════════════════════════════
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import multer from "multer";
import mongoose from "mongoose";
import SupplierProfile from "../models/supplierProfile.js";
import {
  PRIORITY, STATUS, daysOpen, isOverdue, listJobCards, jobStats, getJob, createJobCard,
  setStatus, assign, addComment, addPhoto, staffOf, normPhone, startJobCardSweeper,
  PERMS, defaultPerm, jobPeople, setPerson, removePerson, welcomePerson
} from "../services/jobCards.js";
import { bizReportPortal } from "./bizMoneyReports.js";
import { financeNav } from "./financeNav.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PHOTO_DIR = path.join(ROOT, "public", "docs", "generated", "jobcards");
const SITE = () => String(process.env.SITE_URL || process.env.ZQ_ADMIN_URL || process.env.BASE_URL || "https://cripfcnt.com").replace(/\/+$/, "");
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 6 } });
const EXT = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp" };
const escH = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const when = (d) => d ? new Date(d).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-";
const day = (d) => d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "-";
const isId = (s) => /^[a-f0-9]{24}$/i.test(String(s || ""));
const EVENT = { created: "🆕 Raised", assigned: "👤 Assigned to", in_progress: "🔧 Working on it", fixed: "✅ Marked fixed", closed: "🏁 Confirmed & closed", reopened: "🔁 Not fixed - reopened", comment: "💬", open: "🆕 Open", edited: "✏️ Edited", photo: "📸 Photo" };

async function savePhotos(files = [], tag = "jc") {
  const urls = [];
  for (const f of (files || []).filter(x => x?.buffer?.length)) {
    const ext = EXT[String(f.mimetype || "").toLowerCase()];
    if (!ext) throw new Error(`${f.originalname || "File"}: send a JPG, PNG or WEBP photo.`);
    const name = `${tag}-${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}.${ext}`;
    await fs.promises.mkdir(PHOTO_DIR, { recursive: true });
    await fs.promises.writeFile(path.join(PHOTO_DIR, name), f.buffer);
    urls.push(`${SITE()}/docs/generated/jobcards/${name}`);
  }
  return urls;
}
const withFiles = (field, back) => (req, res, next) => upload.array(field, 6)(req, res, (err) => {
  if (!err) return next();
  res.redirect(`${back(req)}?error=${encodeURIComponent(err.code === "LIMIT_FILE_SIZE" ? "A photo is larger than 12 MB." : err.message)}`);
});

const CSS = `<style>
.jc-f{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px;margin-bottom:14px}.jc-f label{display:block;font-size:12px;color:#64748b;margin-bottom:3px;font-weight:600}
.jc-f select,.jc-f input,.jc-in{padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;font:inherit;font-size:14px}.jc-in{width:100%;box-sizing:border-box}
.jc-st{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:14px}.jc-s{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:12px}.jc-s b{display:block;font-size:22px}.jc-s span{font-size:12px;color:#64748b}
.jc-p{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:14px;overflow-x:auto}.jc-p h3{font-size:15px;margin:0 0 10px}
.jc-t{width:100%;border-collapse:collapse;font-size:13px}.jc-t th{text-align:left;color:#64748b;border-bottom:1px solid #e2e8f0;padding:7px 6px;white-space:nowrap}.jc-t td{border-bottom:1px solid #f1f5f9;padding:7px 6px;vertical-align:top}
.jc-pill{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700;background:#e2e8f0;white-space:nowrap}.jc-late{background:#fee2e2;color:#991b1b}.jc-ok{background:#dcfce7;color:#166534}.jc-wip{background:#e0f2fe;color:#075985}
.jc-btn{display:inline-block;border:0;border-radius:8px;padding:8px 13px;font-weight:600;cursor:pointer;background:#0d9488;color:#fff;text-decoration:none;font-size:13px}.jc-btn.gray{background:#e2e8f0;color:#1e293b}.jc-btn.red{background:#dc2626}.jc-btn.blue{background:#2563eb}
.jc-chat{background:#f8fafc;border-radius:10px;padding:10px;max-height:520px;overflow:auto}.jc-msg{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:8px 10px;margin:6px 0}.jc-ev{font-size:12px;color:#64748b;margin:6px 4px}
.jc-photos{display:flex;gap:10px;flex-wrap:wrap}.jc-photos img{width:160px;height:120px;object-fit:cover;border-radius:10px;border:1px solid #e2e8f0}
</style>`;
const statusPill = (j) => `<span class="jc-pill ${isOverdue(j) ? "jc-late" : j.status === "closed" || j.status === "fixed" ? "jc-ok" : j.status === "in_progress" ? "jc-wip" : ""}">${isOverdue(j) ? "⏰ OVERDUE · " : ""}${escH(STATUS[j.status] || j.status)}</span>`;

async function ctxOf(supplierId) {
  if (!isId(supplierId)) return {};
  const supplier = await SupplierProfile.findById(supplierId).lean();
  if (!supplier?.businessId) return { supplier };
  const Business = (await import("../models/business.js")).default;
  const biz = await Business.findById(supplier.businessId).lean();
  let branches = [];
  try { branches = await (await import("../models/branch.js")).default.find({ businessId: supplier.businessId }).select("name").lean(); } catch (_) {}
  return { supplier, biz, branches, staff: biz ? await staffOf(biz._id) : [] };
}

/** List page body. base = "/zq-admin/suppliers/:id/finance/jobcards" or the company link. */
async function listHtml({ biz, branches, staff, q, base, admin }) {
  const list = await listJobCards(biz._id, { status: q.status || "", branchId: q.branch || "", assignee: q.who || "", overdue: q.overdue === "1" });
  const all = await listJobCards(biz._id, { limit: 1000 });
  const { totals: t, people } = jobStats(all);
  const sel = (name, opts, v) => `<select name="${name}">${opts.map(([k, l]) => `<option value="${escH(k)}" ${String(v || "") === String(k) ? "selected" : ""}>${escH(l)}</option>`).join("")}</select>`;
  return `${CSS}
  <h2 style="margin:6px 0 4px">🛠 Job cards - ${escH(biz.name || "")}</h2>
  <p style="color:#64748b;margin:0 0 12px">Anything that needs fixing: who raised it, who is responsible, how many days it has been open.${admin ? " Staff raise them on WhatsApp by typing <b>job card</b>." : ""}</p>
  <div class="jc-st">
    <div class="jc-s"><span>Open now</span><b>${t.open}</b></div>
    <div class="jc-s"><span>⏰ Overdue</span><b style="color:${t.overdue ? "#dc2626" : "#16a34a"}">${t.overdue}</b></div>
    <div class="jc-s"><span>✅ Fixed, waiting to confirm</span><b>${t.fixed}</b></div>
    <div class="jc-s"><span>🏁 Closed</span><b>${t.closed}</b></div>
    <div class="jc-s"><span>Average days to fix</span><b>${t.avgDays}</b></div>
  </div>
  <div class="jc-p"><h3>👤 Who is accountable</h3><table class="jc-t"><thead><tr><th>Responsible</th><th>Given</th><th>Open</th><th>⏰ Overdue</th><th>Oldest open (days)</th><th>Done</th><th>Avg days to fix</th></tr></thead><tbody>
    ${people.map(p => `<tr><td><a href="${base}?who=${escH(p.phone)}&status=open">${escH(p.name)}</a></td><td>${p.assigned}</td><td>${p.open}</td><td style="${p.overdue ? "color:#dc2626;font-weight:700" : ""}">${p.overdue}</td><td>${p.oldest}</td><td>${p.done}</td><td>${p.avgDays}</td></tr>`).join("") || `<tr><td colspan="7" style="color:#94a3b8">No job cards yet</td></tr>`}</tbody></table></div>
  <form class="jc-f" method="GET" action="${base}">
    <div><label>Status</label>${sel("status", [["", "All"], ["open", "Open (not fixed)"], ["fixed", "Fixed - to confirm"], ["closed", "Closed"]], q.status)}</div>
    <div><label>Branch</label>${sel("branch", [["", "All branches"], ...branches.map(b => [String(b._id), b.name])], q.branch)}</div>
    <div><label>Responsible</label>${sel("who", [["", "Anyone"], ...staff.map(s => [s.phone, s.name])], q.who)}</div>
    <div><label><input type="checkbox" name="overdue" value="1" ${q.overdue === "1" ? "checked" : ""}> Overdue only</label></div>
    <div><button class="jc-btn">Filter</button> <a class="jc-btn gray" href="${base}">Reset</a> ${admin ? `<a class="jc-btn blue" href="${base}/new">➕ Raise a job card</a>` : ""}</div>
  </form>
  <div class="jc-p"><table class="jc-t"><thead><tr><th>Card</th><th>What needs fixing</th><th>Branch</th><th>Priority</th><th>Status</th><th>Responsible</th><th>Raised by</th><th>Days open</th><th>Fix by</th></tr></thead><tbody>
    ${list.map(j => `<tr style="${isOverdue(j) ? "background:#fff7f7" : ""}"><td><a href="${base}/${j._id}"><b>${escH(j.ref)}</b></a><br><small style="color:#94a3b8">${day(j.createdAt)}</small></td>
      <td>${escH(j.title)}${j.photos?.length ? ` 📸${j.photos.length}` : ""}</td><td>${escH(j.branchName || "-")}</td><td>${escH(PRIORITY[j.priority]?.label || j.priority)}</td><td>${statusPill(j)}</td>
      <td>${escH(j.assignedTo?.name || "⚠️ not assigned")}</td><td>${escH(j.raisedBy?.name || "-")}</td><td><b>${daysOpen(j)}</b></td><td>${day(j.dueAt)}</td></tr>`).join("") || `<tr><td colspan="9" style="text-align:center;color:#94a3b8;padding:20px">No job cards here</td></tr>`}
  </tbody></table></div>`;
}

async function cardHtml({ j, staff, base, admin }) {
  const sel = (name, opts, v) => `<select name="${name}" class="jc-in" style="width:auto">${opts.map(([k, l]) => `<option value="${escH(k)}" ${String(v || "") === String(k) ? "selected" : ""}>${escH(l)}</option>`).join("")}</select>`;
  const chat = (j.history || []).map(h => h.event === "comment"
    ? `<div class="jc-msg"><b>${escH(h.name || h.by || "-")}</b> <small style="color:#94a3b8">${when(h.at)}</small><div style="white-space:pre-wrap;margin-top:3px">${escH(h.text)}</div></div>`
    : `<div class="jc-ev">${when(h.at)} · <b>${escH(EVENT[h.event] || h.event)}</b>${h.event === "assigned" ? " " + escH(h.text) : h.text && h.event !== "created" ? ` - ${escH(h.text)}` : ""} <span>by ${escH(h.name || h.by || "-")}</span></div>`).join("");
  const st = (s, l, cls = "gray") => `<form method="POST" action="${base}/${j._id}/status" style="display:inline"><input type="hidden" name="status" value="${s}"><button class="jc-btn ${cls}">${l}</button></form>`;
  return `${CSS}
  <a href="${base}" class="back-link">← All job cards</a>
  <div class="jc-p" style="margin-top:10px">
    <h2 style="margin:0 0 6px">🛠 ${escH(j.ref)} - ${escH(j.title)}</h2>
    <div style="margin-bottom:8px">${statusPill(j)} <span class="jc-pill">${escH(PRIORITY[j.priority]?.label || j.priority)}</span> <span class="jc-pill">📅 ${daysOpen(j)} day(s) open</span></div>
    <div style="line-height:1.8;color:#334155">${j.details ? `<div style="white-space:pre-wrap;margin-bottom:6px">${escH(j.details)}</div>` : ""}
      🏬 ${escH(j.branchName || "Whole business")}${j.location ? ` · 📍 ${escH(j.location)}` : ""}<br>
      👤 Responsible: <b>${escH(j.assignedTo?.name || "not assigned")}</b>${j.assignedTo?.phone ? ` (${escH(j.assignedTo.phone)})` : ""} · 🙋 Raised by ${escH(j.raisedBy?.name || "-")} on ${when(j.createdAt)}<br>
      ⏳ Fix by ${day(j.dueAt)}${j.fixedAt ? ` · ✅ fixed ${when(j.fixedAt)}` : ""}${j.closedAt ? ` · 🏁 closed ${when(j.closedAt)}` : ""}${j.remindersSent ? ` · 🔔 reminded ${j.remindersSent} time(s)` : ""}</div>
    ${j.photos?.length ? `<div class="jc-photos" style="margin-top:10px">${j.photos.map(p => `<a href="${escH(p.url)}" target="_blank"><img src="${escH(p.url)}" alt="photo"></a>`).join("")}</div>` : ""}
  </div>
  ${admin ? `<div class="jc-p"><h3>⚙ Update</h3>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">
      ${["open", "in_progress", "reopened"].includes(j.status) ? st("in_progress", "🔧 Working on it") + st("fixed", "✅ Mark fixed", "") : ""}
      ${j.status === "fixed" ? st("closed", "🏁 Confirm & close", "") + st("reopened", "🔁 Not fixed - reopen", "red") : ""}
      ${j.status === "closed" ? st("reopened", "🔁 Reopen", "red") : ""}
    </div>
    <form method="POST" action="${base}/${j._id}/assign" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px">
      <b style="font-size:13px">👤 Responsible:</b> ${sel("to", staff.map(s => [s.phone, `${s.name} (${s.role})`]), j.assignedTo?.phone)} <button class="jc-btn blue">Assign &amp; tell them</button></form>
    <form method="POST" action="${base}/${j._id}/edit" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px">
      <b style="font-size:13px">Priority</b> ${sel("priority", Object.entries(PRIORITY).map(([k, v]) => [k, v.label]), j.priority)}
      <b style="font-size:13px">Fix by</b> <input type="date" name="dueAt" class="jc-in" style="width:auto" value="${j.dueAt ? new Date(j.dueAt).toISOString().slice(0, 10) : ""}"> <button class="jc-btn gray">Save</button></form>
    <form method="POST" action="${base}/${j._id}/photo" enctype="multipart/form-data" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <b style="font-size:13px">📸 Add photos</b> <input type="file" name="photos" multiple required accept="image/jpeg,image/png,image/webp"> <button class="jc-btn gray">Upload</button></form>
  </div>` : ""}
  <div class="jc-p"><h3>💬 Conversation &amp; history</h3><div class="jc-chat" id="jcchat">${chat}</div>
    ${admin ? `<form method="POST" action="${base}/${j._id}/comment" style="margin-top:10px">
      <textarea name="text" rows="3" required class="jc-in" placeholder="Reply - everyone on this job card gets it on WhatsApp"></textarea>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:6px">
        <span style="font-size:13px">Send as</span> ${sel("as", [["", "ZimQuote admin"], ...staff.map(s => [s.phone, s.name])], "")} <button class="jc-btn">Send</button></div></form>` : ""}
  </div>
  <script>var c=document.getElementById("jcchat");if(c)c.scrollTop=c.scrollHeight;</script>`;
}

export function registerJobCardsAdmin(router, { requireSupplierAdmin, layout, esc }) {
  startJobCardSweeper();   // ⏰ hourly overdue reminders (services/jobCards.js)
  registerTeamAdmin(router, { requireSupplierAdmin, layout, esc });
  const base = (id) => `/zq-admin/suppliers/${id}/finance/jobcards`;
  const flash = (req) => (req.query.success ? `<div class="alert green">✅ ${esc(req.query.success)}</div>` : "") + (req.query.error ? `<div class="alert red">❌ ${esc(req.query.error)}</div>` : "");
  const go = (res, url, kind, msg) => res.redirect(`${url}${url.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(msg)}`);
  const who = (req) => req.session?.adminUser || "ZimQuote admin";
  const nav = (id) => financeNav(id, "jobcards");

  router.get("/jobcards", requireSupplierAdmin, async (req, res) => {
    try {
      const c = await ctxOf(req.params.id);
      if (!c.biz) return res.send(layout("Job cards", `<div class="alert red">This listing has no business tools account yet.</div>`));
      res.send(layout("Job cards", `${nav(req.params.id)}${flash(req)}${await listHtml({ ...c, q: req.query, base: base(req.params.id), admin: true })}`));
    } catch (e) { res.send(layout("Job cards", `<div class="alert red">${esc(e.message)}</div>`)); }
  });
  router.get("/jobcards/new", requireSupplierAdmin, async (req, res) => {
    try {
      const c = await ctxOf(req.params.id);
      if (!c.biz) return res.redirect(base(req.params.id));
      const opt = (list, v = "") => list.map(([k, l]) => `<option value="${escH(k)}" ${k === v ? "selected" : ""}>${escH(l)}</option>`).join("");
      res.send(layout("Raise a job card", `${CSS}${nav(req.params.id)}${flash(req)}
      <div class="jc-p" style="max-width:720px"><h3>➕ Raise a job card - ${escH(c.biz.name || "")}</h3>
      <form method="POST" action="${base(req.params.id)}/new" enctype="multipart/form-data">
        <p><label><b>What needs fixing? *</b></label><input name="title" required maxlength="160" class="jc-in" placeholder="e.g. Office aircon not cooling"></p>
        <p><label><b>Details</b></label><textarea name="details" rows="3" class="jc-in" placeholder="Where exactly, since when, what was tried"></textarea></p>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px">
          <p><label><b>Priority</b></label><select name="priority" class="jc-in">${opt(Object.entries(PRIORITY).map(([k, v]) => [k, `${v.label} - fix in ${v.days} day(s)`]), "normal")}</select></p>
          <p><label><b>Branch</b></label><select name="branchId" class="jc-in"><option value="">Whole business</option>${opt(c.branches.map(b => [String(b._id), b.name]))}</select></p>
          <p><label><b>Responsible (who fixes it)</b></label><select name="assignTo" class="jc-in"><option value="">Not yet - the manager assigns</option>${opt(c.staff.map(s => [s.phone, `${s.name} (${s.role})`]))}</select></p>
          <p><label><b>Raised by</b></label><select name="raisedBy" class="jc-in"><option value="">ZimQuote admin</option>${opt(c.staff.map(s => [s.phone, s.name]))}</select></p>
          <p><label><b>Where (room / machine)</b></label><input name="location" class="jc-in" placeholder="e.g. Front office, Till 2"></p>
        </div>
        <p><label><b>📸 Photos</b></label><input type="file" name="photos" multiple accept="image/jpeg,image/png,image/webp"></p>
        <button class="jc-btn">Raise &amp; tell them on WhatsApp</button>
      </form></div>`));
    } catch (e) { res.send(layout("Job cards", `<div class="alert red">${esc(e.message)}</div>`)); }
  });
  router.post("/jobcards/new", requireSupplierAdmin, withFiles("photos", (req) => `${base(req.params.id)}/new`), async (req, res) => {
    try {
      const c = await ctxOf(req.params.id);
      if (!c.biz) throw new Error("No business account");
      const b = req.body || {};
      const photos = await savePhotos(req.files, "jc");
      const raiser = b.raisedBy ? c.staff.find(s => s.phone === normPhone(b.raisedBy)) : null;
      const j = await createJobCard({ businessId: c.biz._id, branchId: b.branchId || null, title: b.title, details: b.details, priority: b.priority, photos,
        raisedBy: raiser ? { phone: raiser.phone, name: raiser.name } : { phone: "", name: who(req) }, assignTo: b.assignTo || null, location: b.location, source: "web" });
      go(res, `${base(req.params.id)}/${j._id}`, "success", `${j.ref} raised${j.assignedTo ? ` - ${j.assignedTo.name} has been told on WhatsApp` : ""}.`);
    } catch (e) { go(res, `${base(req.params.id)}/new`, "error", e.message); }
  });
  router.get("/jobcards/:jid", requireSupplierAdmin, async (req, res) => {
    try {
      const c = await ctxOf(req.params.id);
      const j = await getJob(req.params.jid);
      if (!c.biz || !j || String(j.businessId) !== String(c.biz._id)) return go(res, base(req.params.id), "error", "Job card not found");
      res.send(layout(`Job card ${j.ref}`, `${nav(req.params.id)}${flash(req)}${await cardHtml({ j, staff: c.staff, base: base(req.params.id), admin: true })}`));
    } catch (e) { res.send(layout("Job cards", `<div class="alert red">${esc(e.message)}</div>`)); }
  });
  const act = (p, fn, mw = null) => router.post(`/jobcards/:jid/${p}`, requireSupplierAdmin, ...(mw ? [mw] : []), async (req, res) => {
    const back = `${base(req.params.id)}/${req.params.jid}`;
    try {
      const c = await ctxOf(req.params.id);
      const j = await getJob(req.params.jid);
      if (!c.biz || !j || String(j.businessId) !== String(c.biz._id)) throw new Error("Job card not found");
      go(res, back, "success", (await fn(req, j, c)) || "Done.");
    } catch (e) { go(res, back, "error", e.message); }
  });
  act("status", async (req, j) => { const up = await setStatus(j._id, String(req.body?.status || ""), { by: "admin", byName: who(req), note: String(req.body?.note || "") }); return `${up.ref}: ${STATUS[up.status]} - everyone told on WhatsApp.`; });
  act("assign", async (req, j) => { const up = await assign(j._id, req.body?.to, { by: "admin", byName: who(req) }); return `${up.assignedTo.name} is now responsible - told on WhatsApp.`; });
  act("comment", async (req, j, c) => {
    const as = req.body?.as ? c.staff.find(s => s.phone === normPhone(req.body.as)) : null;
    await addComment(j._id, { by: as ? as.phone : "admin", byName: as ? as.name : who(req), text: req.body?.text });
    return "Sent - everyone on the job card gets it on WhatsApp.";
  });
  act("edit", async (req, j) => {
    const set = {};
    if (PRIORITY[req.body?.priority]) set.priority = req.body.priority;
    if (req.body?.dueAt) { const d = new Date(req.body.dueAt); if (!isNaN(d)) { d.setHours(17, 0, 0, 0); set.dueAt = d; set.remindersSent = 0; set.lastReminderAt = null; } }
    if (!Object.keys(set).length) return "Nothing changed.";
    await mongoose.connection.collection("zq_jobcards").updateOne({ _id: j._id }, { $set: { ...set, updatedAt: new Date() }, $push: { history: { at: new Date(), by: "admin", name: who(req), event: "edited", text: [set.priority && PRIORITY[set.priority].label, set.dueAt && `fix by ${day(set.dueAt)}`].filter(Boolean).join(" · ") } } });
    return "Saved.";
  });
  act("photo", async (req, j) => { const urls = await savePhotos(req.files, "jc"); if (!urls.length) throw new Error("Choose a photo first."); for (const u of urls) await addPhoto(j._id, u, "admin"); return `${urls.length} photo(s) added.`; },
    withFiles("photos", (req) => `${base(req.params.id)}/${req.params.jid}`));
}

// ── COMPANY view (read only) on the signed report link ───────────────────────
async function portalCtx(req, res) {
  const { companyToken } = await import("./bizMoneyReports.js");
  const good = await companyToken(req.params.id);
  const t = String(req.params.token || "");
  if (!good || t.length !== good.length || !crypto.timingSafeEqual(Buffer.from(t), Buffer.from(good))) { res.status(404).send("Link not found"); return null; }
  const c = await ctxOf(req.params.id);
  if (!c.biz) { res.status(404).send("No records yet"); return null; }
  res.set("X-Robots-Tag", "noindex, nofollow").set("Cache-Control", "private, no-store");
  return c;
}
const shell = (title, body, back) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escH(title)}</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:18px}a{color:#0d9488}</style></head>
<body><div style="max-width:1180px;margin:0 auto"><div style="font-size:13px;color:#64748b;margin-bottom:10px">ZimQuote Business · read-only company view · <a href="${back}">📊 Reports</a></div>${body}</div></body></html>`;
bizReportPortal.get("/:id/:token/jobcards", async (req, res) => {
  try {
    const c = await portalCtx(req, res); if (!c) return;
    const b = `/reports/${req.params.id}/${req.params.token}`;
    res.send(shell(`${c.biz.name} job cards`, await listHtml({ ...c, q: req.query, base: `${b}/jobcards`, admin: false }), b));
  } catch (e) { res.status(500).send(escH(e.message)); }
});
bizReportPortal.get("/:id/:token/jobcards/:jid", async (req, res) => {
  try {
    const c = await portalCtx(req, res); if (!c) return;
    const j = await getJob(req.params.jid);
    const b = `/reports/${req.params.id}/${req.params.token}`;
    if (!j || String(j.businessId) !== String(c.biz._id)) return res.status(404).send("Job card not found");
    res.send(shell(`${j.ref}`, await cardHtml({ j, staff: c.staff, base: `${b}/jobcards`, admin: false }), b));
  } catch (e) { res.status(500).send(escH(e.message)); }
});

export default registerJobCardsAdmin;

// ═════════════════════════════════════════════════════════════════════════════
// 👥 TEAM & PERMISSIONS  -  /zq-admin/suppliers/:id/finance/team
//   Business users (UserRole): role (clerk / manager), branch, active or suspended,
//   and what they may do with job cards. "Job cards only" members: people who
//   are not business users (cleaners, drivers, technicians, teachers) - they
//   only raise / fix job cards and never see sales, money or reports.
// ═════════════════════════════════════════════════════════════════════════════
const EDITABLE_ROLES = ["clerk", "manager"];
function registerTeamAdmin(router, { requireSupplierAdmin, layout, esc }) {
  const base = (id) => `/zq-admin/suppliers/${id}/finance/team`;
  const go = (res, url, kind, msg) => res.redirect(`${url}${url.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(msg)}`);
  const flash = (req) => (req.query.success ? `<div class="alert green">✅ ${esc(req.query.success)}</div>` : "") + (req.query.error ? `<div class="alert red">❌ ${esc(req.query.error)}</div>` : "");
  const UR = async () => (await import("../models/userRole.js")).default;
  const permSel = (v, name = "perm") => `<select name="${name}" class="jc-in" style="width:auto">${Object.entries(PERMS).map(([k, p]) => `<option value="${k}" ${k === v ? "selected" : ""}>${escH(p.label)}</option>`).join("")}</select>`;
  const brSel = (branches, v, name = "branchId") => `<select name="${name}" class="jc-in" style="width:auto"><option value="">Whole business</option>${branches.map(b => `<option value="${b._id}" ${String(b._id) === String(v || "") ? "selected" : ""}>${escH(b.name)}</option>`).join("")}</select>`;

  router.get("/team", requireSupplierAdmin, async (req, res) => {
    try {
      const c = await ctxOf(req.params.id);
      if (!c.biz) return res.send(layout("Team", `<div class="alert red">This listing has no business tools account yet.</div>`));
      const users = await (await UR()).find({ businessId: c.biz._id }).lean();
      const ppl = await jobPeople(c.biz._id);
      const over = Object.fromEntries(ppl.map(x => [x.phone, x]));
      const bName = (id) => c.branches.find(b => String(b._id) === String(id || ""))?.name || "Whole business";
      const rows = users.map(u => {
        const ph = normPhone(u.phone), perm = over[ph]?.perm || defaultPerm(u.role), owner = u.role === "owner";
        return `<tr style="${u.suspended ? "opacity:.55" : ""}"><td><b>${escH(u.name || ph)}</b><br><small style="color:#94a3b8">${escH(ph)}${u.pending ? " · invite not accepted" : ""}</small></td>
          <td colspan="4"><form method="POST" action="${base(req.params.id)}/${ph}" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:0">
            ${owner ? `<span class="jc-pill">👑 Owner</span>` : `<select name="role" class="jc-in" style="width:auto">${EDITABLE_ROLES.map(r => `<option value="${r}" ${u.role === r ? "selected" : ""}>${r === "clerk" ? "🧾 Clerk" : "👔 Manager"}</option>`).join("")}${EDITABLE_ROLES.includes(u.role) ? "" : `<option value="${escH(u.role)}" selected>${escH(u.role)}</option>`}</select>`}
            ${owner ? `<span class="jc-pill">${escH(bName(u.branchId))}</span>` : brSel(c.branches, u.branchId)}
            ${permSel(perm)}
            ${owner ? "" : `<label style="font-size:13px"><input type="checkbox" name="suspended" value="1" ${u.suspended ? "checked" : ""}> Suspended</label>`}
            <button class="jc-btn gray">Save</button></form></td>
          <td><form method="POST" action="${base(req.params.id)}/${ph}/welcome" style="margin:0"><button class="jc-btn gray" title="Tell them on WhatsApp how to use job cards">📲 Tell them</button></form></td></tr>`;
      }).join("");
      const mem = ppl.filter(x => x.kind === "member").map(m => `<tr style="${m.active === false ? "opacity:.55" : ""}"><td><b>${escH(m.name || m.phone)}</b><br><small style="color:#94a3b8">${escH(m.phone)}</small></td>
        <td colspan="4"><form method="POST" action="${base(req.params.id)}/${m.phone}" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:0">
          <input type="hidden" name="member" value="1"><input name="name" value="${escH(m.name || "")}" class="jc-in" style="width:160px">
          ${brSel(c.branches, m.branchId)} ${permSel(m.perm || "raise_fix")}
          <label style="font-size:13px"><input type="checkbox" name="suspended" value="1" ${m.active === false ? "checked" : ""}> Off</label>
          <button class="jc-btn gray">Save</button></form></td>
        <td style="white-space:nowrap"><form method="POST" action="${base(req.params.id)}/${m.phone}/welcome" style="display:inline"><button class="jc-btn gray">📲</button></form>
          <form method="POST" action="${base(req.params.id)}/${m.phone}/remove" style="display:inline" onsubmit="return confirm('Remove ${escH(m.name || m.phone)} from job cards?')"><button class="jc-btn red">✕</button></form></td></tr>`).join("");
      res.send(layout("Team & permissions", `${CSS}
        ${financeNav(req.params.id, "team")}
        ${flash(req)}<h2 style="margin:6px 0 4px">👥 Team &amp; permissions - ${escH(c.biz.name || "")}</h2>
        <p style="color:#64748b;margin:0 0 12px">Business users record sales and money on WhatsApp. <b>Job cards only</b> members just raise and fix job cards: they never see sales, money or reports.</p>
        <div class="jc-p"><h3>🧾 Business users</h3><table class="jc-t"><thead><tr><th>Person</th><th colspan="4">Role · branch · job cards · status</th><th></th></tr></thead><tbody>${rows || `<tr><td colspan="6" style="color:#94a3b8">No users yet - the owner adds users on WhatsApp (Settings → Users).</td></tr>`}</tbody></table>
          <p style="font-size:12px;color:#64748b;margin:8px 0 0">Suspended users can't use the business tools on WhatsApp. The owner can't be changed here.</p></div>
        <div class="jc-p"><h3>🛠 Job cards only</h3><table class="jc-t"><thead><tr><th>Person</th><th colspan="4">Name · branch · job cards · on/off</th><th></th></tr></thead><tbody>${mem || `<tr><td colspan="6" style="color:#94a3b8">None yet</td></tr>`}</tbody></table></div>
        <div class="jc-p" style="max-width:760px;border:2px solid #bfdbfe"><h3>➕ Add a job cards only member</h3>
          <form method="POST" action="${base(req.params.id)}/add" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
            <div><label style="font-size:12px;color:#64748b">Full name *</label><br><input name="name" required class="jc-in" style="width:180px" placeholder="Peter Moyo"></div>
            <div><label style="font-size:12px;color:#64748b">WhatsApp number *</label><br><input name="phone" required class="jc-in" style="width:160px" placeholder="0772 123 456"></div>
            <div><label style="font-size:12px;color:#64748b">Branch</label><br>${brSel(c.branches, "")}</div>
            <div><label style="font-size:12px;color:#64748b">Can</label><br>${permSel("raise_fix")}</div>
            <label style="font-size:13px"><input type="checkbox" name="tell" value="1" checked> Tell them on WhatsApp</label>
            <button class="jc-btn">Add</button></form></div>
        <div class="jc-p"><h3>What each job card permission means</h3><table class="jc-t"><tbody>
          <tr><td>👔 Manage</td><td>Sees every job card, assigns and reassigns, confirms and closes, gets overdue alerts</td></tr>
          <tr><td>🔧 Raise &amp; fix</td><td>Raises job cards, can be made responsible for one, updates it (working on it, fixed)</td></tr>
          <tr><td>🙋 Raise only</td><td>Raises job cards and follows their own; can't be given jobs</td></tr>
          <tr><td>⛔ No job cards</td><td>Job cards switched off for this person</td></tr></tbody></table>
          <p style="font-size:12px;color:#64748b;margin:8px 0 0">Defaults: owner and managers Manage, clerks Raise &amp; fix.</p></div>`));
    } catch (e) { res.send(layout("Team", `<div class="alert red">${esc(e.message)}</div>`)); }
  });

  router.post("/team/add", requireSupplierAdmin, async (req, res) => {
    const back = base(req.params.id);
    try {
      const c = await ctxOf(req.params.id);
      if (!c.biz) throw new Error("No business account");
      const b = req.body || {};
      const name = String(b.name || "").trim().slice(0, 60);
      if (name.length < 2) throw new Error("Enter their name");
      const p = normPhone(b.phone);
      if ((await (await UR()).findOne({ businessId: c.biz._id, phone: p }).lean())) throw new Error("That number is already a business user - set its job card permission in the table above.");
      await setPerson(c.biz._id, p, { kind: "member", name, branchId: b.branchId && isId(b.branchId) ? new mongoose.Types.ObjectId(b.branchId) : null, perm: PERMS[b.perm] ? b.perm : "raise_fix", active: true, addedBy: req.session?.adminUser || "admin" });
      let via = "";
      if (b.tell === "1") via = await welcomePerson(c.biz._id, p);
      go(res, back, "success", `${name} added for job cards.${via ? ` Told on WhatsApp (${via}).` : ""}`);
    } catch (e) { go(res, back, "error", e.message); }
  });
  router.post("/team/:phone", requireSupplierAdmin, async (req, res) => {
    const back = base(req.params.id);
    try {
      const c = await ctxOf(req.params.id);
      if (!c.biz) throw new Error("No business account");
      const b = req.body || {}, p = normPhone(req.params.phone);
      const perm = PERMS[b.perm] ? b.perm : "raise_fix";
      const branchId = b.branchId && isId(b.branchId) ? new mongoose.Types.ObjectId(b.branchId) : null;
      if (b.member === "1") {
        await setPerson(c.biz._id, p, { kind: "member", name: String(b.name || "").trim().slice(0, 60) || p, branchId, perm, active: b.suspended !== "1" });
        return go(res, back, "success", "Saved.");
      }
      const Role = await UR();
      const u = await Role.findOne({ businessId: c.biz._id, phone: p }).lean();
      if (!u) throw new Error("User not found");
      const set = {};
      if (u.role !== "owner") {
        if (EDITABLE_ROLES.includes(b.role)) set.role = b.role;
        set.branchId = branchId;
        set.suspended = b.suspended === "1";
      }
      if (Object.keys(set).length) await Role.updateOne({ _id: u._id }, { $set: set });
      await setPerson(c.biz._id, p, { kind: "staff", name: u.name || p, perm });
      go(res, back, "success", `${u.name || p} saved${set.suspended ? " - suspended" : ""}.`);
    } catch (e) { go(res, back, "error", e.message); }
  });
  router.post("/team/:phone/remove", requireSupplierAdmin, async (req, res) => {
    try { const c = await ctxOf(req.params.id); await removePerson(c.biz._id, req.params.phone); go(res, base(req.params.id), "success", "Removed."); }
    catch (e) { go(res, base(req.params.id), "error", e.message); }
  });
  router.post("/team/:phone/welcome", requireSupplierAdmin, async (req, res) => {
    try { const c = await ctxOf(req.params.id); const via = await welcomePerson(c.biz._id, req.params.phone); go(res, base(req.params.id), via === "failed" ? "error" : "success", via === "failed" ? "Could not send - is job cards switched on for them?" : `Told on WhatsApp (${via}).`); }
    catch (e) { go(res, base(req.params.id), "error", e.message); }
  });
}
