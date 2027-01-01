// routes/truckAdmin.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote Admin → 🚚 TRUCKS  (truck / van owners - services/truckOwners.js)
// Registered from routes/supplierAdmin.js (same router, login and layout):
//   import { registerTruckAdminRoutes } from "./truckAdmin.js";
//   registerTruckAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat });
//
//   GET  /zq-admin/trucks                  list · filters · search
//   GET  /zq-admin/trucks/new              register a truck (phone call / walk-in)
//   GET  /zq-admin/trucks/:id              owner: photos, ID, approve / reject, payments, jobs
//   GET  /zq-admin/trucks/:id/photo/:i     a photo (private; no .jpg in the URL so nginx passes it on)
//   POST /zq-admin/trucks/:id/review       approve | reject | suspend | reset
//   POST /zq-admin/trucks/:id/paid         paid cash / bank (+1 month / +1 year)
//   POST /zq-admin/trucks/:id/payreq       send the Activate card
//   POST /zq-admin/trucks/:id/message      WhatsApp the owner
//   POST /zq-admin/trucks/:id/edit         fix details
//   POST /zq-admin/trucks/:id/delete
// Customer truck BOOKINGS live on the ✅ Jobs Desk (kind "truck").
// ═════════════════════════════════════════════════════════════════════════════
import fs from "fs";
import path from "path";
import crypto from "crypto";
import multer from "multer";
import TruckOwner from "../models/truckOwner.js";
import AssuredJob from "../models/assuredJob.js";
import { VEHICLES, vehicleBy, vehicleLabel, TRUCK_PLANS } from "../services/truckTypes.js";
import {
  reviewOwner, markCashPaid, requestPayment, messageOwner, adminCreateOwner, truckFilePath, isPaid, truckReady, ownerVehicle, TRUCK_DIR
} from "../services/truckOwners.js";

// ── Photos uploaded by admin (same private folder + file list as WhatsApp photos) ─
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 16 * 1024 * 1024, files: 10 } });
const PHOTO_EXT = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
const withFiles = (fields) => (req, res, next) => upload.fields(fields)(req, res, (err) => {
  if (!err) return next();
  const back = req.params.id ? `/zq-admin/trucks/${req.params.id}` : "/zq-admin/trucks/new";
  res.redirect(`${back}?error=${encodeURIComponent(err.code === "LIMIT_FILE_SIZE" ? "A photo is larger than 16 MB." : err.message)}`);
});
/** Save uploaded photos to the owner → number saved. kind: truck | id | extra */
async function savePhotos(ownerId, list = [], kind = "truck") {
  const o = await TruckOwner.findById(ownerId).lean();
  if (!o) throw new Error("Truck owner not found");
  const files = [];
  for (const f of (list || []).filter(x => x?.buffer?.length)) {
    const ext = PHOTO_EXT[String(f.mimetype || "").toLowerCase()];
    if (!ext) throw new Error(`${f.originalname || "File"}: send a JPG, PNG or WEBP photo (or a PDF of the ID).`);
    const name = `trk-${String(o.phone).replace(/\D+/g, "").slice(-6)}-${kind}-${Date.now().toString(36)}${crypto.randomBytes(2).toString("hex")}.${ext}`;
    await fs.promises.mkdir(TRUCK_DIR, { recursive: true });
    await fs.promises.writeFile(path.join(TRUCK_DIR, name), f.buffer);
    files.push({ kind, name, mime: String(f.mimetype).toLowerCase(), size: f.buffer.length, at: new Date() });
  }
  if (!files.length) return 0;
  const up = await TruckOwner.findOneAndUpdate({ _id: o._id }, { $push: { files: { $each: files } } }, { new: true }).lean();
  const hasT = (up.files || []).some(f => f.kind === "truck"), hasI = (up.files || []).some(f => f.kind === "id");
  if (hasT && hasI && ["draft", "rejected"].includes(up.status)) await TruckOwner.updateOne({ _id: o._id }, { $set: { status: "pending", rejectReason: "" } });
  return files.length;
}
// What the owner can be sent from the web (works outside 24 h too: button template)
const SEND_WHAT = {
  activate: "💳 Activate / pay card",
  photos:   "📸 Ask for truck photo + ID",
  menu:     "🚚 My Truck menu",
  welcome:  "👋 Welcome (with the right button)"
};
async function sendToOwner(id, what) {
  const o = await TruckOwner.findById(id).lean();
  if (!o) throw new Error("Truck owner not found");
  const { notifyAny } = await import("../services/assuredDesk.js");
  const B = (i, t) => ({ id: i, title: t });
  const first = String(o.name || "").split(/\s+/)[0] || "there";
  const hasT = (o.files || []).some(f => f.kind === "truck"), hasI = (o.files || []).some(f => f.kind === "id");
  if (what === "activate") return requestPayment(id);
  if (what === "photos") return notifyAny(o.phone, {
    text: `📸 *ZimQuote Trucks*\n\nPlease send a clear photo of your truck with the number plate *${o.regNumber || ""}* showing, and a photo of your National ID. Tap below to start.`,
    buttons: [B("trk_photos", "📸 Send Photos"), B("trk_menu", "🚚 My Truck")], ref: "ZimQuote Trucks",
    line: `Please send your truck photo (plate ${o.regNumber || "showing"}) and National ID.` });
  if (what === "menu") return notifyAny(o.phone, {
    text: `🚚 *ZimQuote Trucks*\n\nTap below to open your truck listing.`, buttons: [B("trk_menu", "🚚 My Truck")], ref: "ZimQuote Trucks",
    line: `Open your ZimQuote truck listing: ${o.regNumber || ""}` });
  // welcome
  const next = !hasT || !hasI ? "photos" : !isPaid(o) ? "pay" : "";
  const text = `🚚 *Welcome to ZimQuote Trucks, ${first}!*\n\nWe've listed your truck *${o.regNumber || ""}* (${ownerVehicle(o)}, ${o.city || ""}).\n\n` +
    (next === "photos" ? "Next: send a photo of the truck with the plate showing, and your National ID." :
     next === "pay" ? `Next: activate your listing (${money(TRUCK_PLANS.monthly.price)}/month or ${money(TRUCK_PLANS.annual.price)}/year) to start getting jobs.` :
     o.status === "approved" ? "You're ready ✅ - ZimQuote sends you jobs here on WhatsApp." : "⏳ We're checking your details - we'll message you when you're approved.");
  const buttons = next === "photos" ? [B("trk_photos", "📸 Send Photos"), !isPaid(o) && B("trk_pay", "💳 Activate"), B("trk_menu", "🚚 My Truck")]
    : next === "pay" ? [B("trk_pay", "💳 Activate"), B("trk_menu", "🚚 My Truck")] : [B("trk_menu", "🚚 My Truck")];
  return notifyAny(o.phone, { text, buttons: buttons.filter(Boolean), ref: "ZimQuote Trucks",
    line: `Your truck ${o.regNumber || ""} is listed on ZimQuote. ${next === "photos" ? "Send your truck photo and ID." : next === "pay" ? "Activate your listing to get jobs." : ""}`.trim() });
}

const isId = (s) => /^[a-f0-9]{24}$/i.test(String(s || ""));
const local = (p) => { const d = String(p || "").replace(/\D+/g, ""); return d.startsWith("263") ? "0" + d.slice(3) : d; };
const fmt = (d) => d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" }) : "-";
const day = (d) => d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Harare" }) : "-";
const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const STATUS = {
  draft:     ["📝 Signing up", "gray"],
  pending:   ["⏳ To approve", "orange"],
  approved:  ["✅ Approved", "green"],
  rejected:  ["⚠️ Rejected", "red"],
  suspended: ["⛔ Suspended", "red"]
};

export function registerTruckAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat }) {
  const flash = (req) =>
    (req.query.success ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">✅ ${esc(req.query.success)}</div>` : "") +
    (req.query.error ? `<div class="alert red" style="margin-bottom:14px">❌ ${esc(req.query.error)}</div>` : "");
  const go = (res, url, kind, msg) => res.redirect(`${url}${url.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(msg)}`);
  const by = (req) => req.session?.adminUser || req.session?.supplierAdmin?.name || "admin";
  const stBadge = (o) => badge(...(STATUS[o.status] || [o.status, "gray"]));
  const payBadge = (o) => isPaid(o) ? badge(`💳 Paid to ${day(o.paidUntil)}`, "green") : badge("💳 Not paid", "orange");
  const readyBadge = (o) => truckReady(o) ? badge("🟢 Gets jobs", "teal") : "";
  const subNav = (active) => `
<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
  <a class="btn btn-sm ${active === "list" ? "btn-blue" : "btn-gray"}" href="/zq-admin/trucks">🚚 Trucks</a>
  <a class="btn btn-sm ${active === "pending" ? "btn-blue" : "btn-gray"}" href="/zq-admin/trucks?status=pending">⏳ To approve</a>
  <a class="btn btn-sm ${active === "new" ? "btn-green" : "btn-gray"}" href="/zq-admin/trucks/new">➕ Register Truck</a>
  <a class="btn btn-sm btn-gray" href="/zq-admin/partner-desk?kind=truck">🚚 Trucks Job Desk</a>
  <a class="btn btn-sm btn-gray" href="/zq-admin/jobs?kind=truck">📦 Truck bookings (Jobs Desk)</a>
  <a class="btn btn-sm btn-gray" href="/zq-admin/jobs/new?kind=truck">➕ New truck booking</a>
</div>`;

  // ── LIST ────────────────────────────────────────────────────────────────────
  router.get("/trucks", requireSupplierAdmin, async (req, res) => {
    try {
      const { status = "", q = "", vehicle = "" } = req.query;
      const now = new Date();
      const filter = {};
      if (["draft", "pending", "approved", "rejected", "suspended"].includes(status)) filter.status = status;
      if (status === "ready") Object.assign(filter, { status: "approved", paidUntil: { $gt: now } });
      if (status === "paid") filter.paidUntil = { $gt: now };
      if (status === "unpaid") filter.$or = [{ paidUntil: null }, { paidUntil: { $lte: now } }];
      if (vehicleBy(vehicle)) filter.vehicle = vehicle;
      if (String(q).trim()) {
        const rx = new RegExp(String(q).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        const d = String(q).replace(/\D+/g, "");
        const ors = [{ name: rx }, { regNumber: rx }, { city: rx }, { makeModel: rx }, { company: rx }];
        if (d.length >= 6) ors.push({ phone: new RegExp(d.startsWith("0") ? d.slice(1) : d) });
        filter.$and = [...(filter.$and || []), { $or: ors }];
      }
      const [rows, total, pending, approved, ready, paid] = await Promise.all([
        TruckOwner.find(filter).sort({ status: 1, updatedAt: -1 }).limit(300).lean(),
        TruckOwner.countDocuments({}),
        TruckOwner.countDocuments({ status: "pending" }),
        TruckOwner.countDocuments({ status: "approved" }),
        TruckOwner.countDocuments({ status: "approved", paidUntil: { $gt: now } }),
        TruckOwner.countDocuments({ paidUntil: { $gt: now } })
      ]);
      // put the ones to approve first
      rows.sort((a, b) => (b.status === "pending") - (a.status === "pending"));
      const tr = rows.map(o => `<tr>
        <td><a class="btn-link" href="/zq-admin/trucks/${o._id}">${esc(o.name || "-")}</a><br><small class="muted">${esc(local(o.phone))}</small></td>
        <td>${esc(ownerVehicle(o))}<br><small class="muted"><strong>${esc(o.regNumber || "-")}</strong> ${esc(o.makeModel || "")}</small></td>
        <td>${esc(o.city || "-")}</td>
        <td>${stBadge(o)} ${readyBadge(o)}</td>
        <td>${payBadge(o)}</td>
        <td>${(o.files || []).length}</td>
        <td>${o.jobsDone || 0}</td>
        <td><small class="muted">${day(o.createdAt)}</small></td>
      </tr>`).join("");
      res.send(layout("Trucks", `
${subNav(status === "pending" ? "pending" : "list")}${flash(req)}
<div class="stats-grid">
  ${stat(total, "Trucks listed", "blue")}
  ${stat(`<a href="/zq-admin/trucks?status=pending" style="color:inherit">${pending}</a>`, "⏳ To approve", "orange")}
  ${stat(approved, "Approved", "purple")}
  ${stat(`<a href="/zq-admin/trucks?status=ready" style="color:inherit">${ready}</a>`, "Approved + paid (get jobs)", "green")}
  ${stat(paid, "Paid up", "teal")}
</div>
<div class="panel">
  <div class="panel-head"><h3>Trucks <span class="count">${rows.length}</span></h3>
    <form class="filter-form" method="GET">
      <input name="q" value="${esc(q)}" placeholder="Name, phone, plate, town">
      <select name="status">${[["", "All"], ["pending", "⏳ To approve"], ["ready", "🟢 Approved + paid"], ["approved", "Approved"], ["paid", "Paid"], ["unpaid", "Not paid"], ["draft", "Signing up"], ["rejected", "Rejected"], ["suspended", "Suspended"]]
        .map(([v, l]) => `<option value="${v}" ${status === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <select name="vehicle"><option value="">All sizes</option>${VEHICLES.map(v => `<option value="${v.code}" ${vehicle === v.code ? "selected" : ""}>${v.icon} ${esc(v.label)}</option>`).join("")}</select>
      <button>Filter</button> <a class="btn-reset" href="/zq-admin/trucks">Reset</a>
    </form>
  </div>
  <div style="overflow-x:auto"><table>
    <thead><tr><th>Owner</th><th>Truck</th><th>Town</th><th>Check</th><th>Plan</th><th>Photos</th><th>Jobs</th><th>Joined</th></tr></thead>
    <tbody>${tr || `<tr><td colspan="8" class="muted" style="text-align:center;padding:30px">No trucks yet. Owners sign up on WhatsApp (⚡ Book a Service → 🚚 List My Truck, or type <code>list my truck</code>), or <a class="btn-link" href="/zq-admin/trucks/new">register one</a>.</td></tr>`}</tbody>
  </table></div>
</div>
<div class="panel"><p class="muted" style="line-height:1.7;margin:0">
  <strong>How it works:</strong> owners send their details, a photo of the truck with the plate and their National ID on WhatsApp → you approve here →
  they pay ${money(TRUCK_PLANS.monthly.price)}/month or ${money(TRUCK_PLANS.annual.price)}/year by EcoCash (or mark cash) → approved + paid trucks appear in
  <em>Assign a partner</em> on truck bookings in the ✅ Jobs Desk. Customers book under ⚡ Book a Service → 🚚 Truck / Van Hire, you price it, they pay ZimQuote.
</p></div>`));
    } catch (err) {
      res.send(layout("Trucks", `<div class="alert red">Error: ${esc(err.message)}</div>`));
    }
  });

  // ── REGISTER (walk-in / phone call) ────────────────────────────────────────
  router.get("/trucks/new", requireSupplierAdmin, (req, res) => {
    res.send(layout("Trucks", `
${subNav("new")}${flash(req)}
<div class="panel edit-form" style="max-width:720px">
  <h3>🚚 Register a truck</h3>
  <p class="muted" style="margin-bottom:14px">For owners who call or walk in. Add their photos here if you have them - or they send them on WhatsApp later (📸 Send Photos). Photos already in the 💬 Inbox can be filed from the Inbox (📁 File this photo as…).</p>
  <form method="POST" action="/zq-admin/trucks/new" enctype="multipart/form-data">
    <div class="form-grid">
      <div class="fg"><label>Full name (as on ID) *</label><input name="name" required placeholder="Tafara Moyo"></div>
      <div class="fg"><label>WhatsApp number *</label><input name="phone" required placeholder="0772 123 456" value="${esc(String(req.query.phone || "").replace(/[^\d+ ]/g, "").slice(0, 16))}"></div>
      <div class="fg"><label>Town</label><input name="city" value="Harare"></div>
      <div class="fg"><label>Truck size</label><select name="vehicle">${VEHICLES.map(v => `<option value="${v.code}">${v.icon} ${esc(v.label)}</option>`).join("")}</select></div>
      <div class="fg"><label>Number plate *</label><input name="regNumber" required placeholder="AEX 1234" style="text-transform:uppercase"></div>
      <div class="fg"><label>Make / model</label><input name="makeModel" placeholder="Isuzu NPR"></div>
    </div>
    <h4 style="margin:14px 0 6px">📸 Photos <small class="muted" style="font-weight:400">(optional - private, customers never see them)</small></h4>
    <div class="form-grid">
      <div class="fg"><label>🚚 Truck with the number plate (one or more)</label><input type="file" name="truckPhotos" multiple accept="image/jpeg,image/png,image/webp"></div>
      <div class="fg"><label>🪪 National ID</label><input type="file" name="idPhoto" accept="image/jpeg,image/png,image/webp,application/pdf"></div>
      <div class="fg"><label>📷 Other photos (optional)</label><input type="file" name="extraPhotos" multiple accept="image/jpeg,image/png,image/webp"></div>
    </div>
    <h4 style="margin:14px 0 6px">✅ Status &amp; WhatsApp</h4>
    <div class="form-grid">
      <div class="fg"><label>Check</label><select name="approve"><option value="">Not checked yet (I approve later)</option><option value="1">✅ Approve now - I checked the ID, truck and plate</option></select></div>
      <div class="fg"><label>Payment</label><select name="paid"><option value="">Not paid - they pay on WhatsApp (💳 Activate)</option><option value="monthly">Paid cash: 1 month (${money(TRUCK_PLANS.monthly.price)})</option><option value="annual">Paid cash: 1 year (${money(TRUCK_PLANS.annual.price)})</option></select></div>
      <div class="fg"><label>Send them on WhatsApp</label><select name="send"><option value="welcome">👋 Welcome + the right button (Send Photos / 💳 Activate)</option><option value="">Nothing</option></select></div>
    </div>
    <p class="muted" style="font-size:12px;margin:4px 0 10px">Buttons arrive even if they haven't messaged the bot for 24 h (button template).</p>
    <div class="form-actions"><button class="btn btn-green">Register truck</button></div>
  </form>
</div>
<div class="panel" style="max-width:720px">
  <h3>📲 Or let them sign up themselves</h3>
  <p class="muted" style="margin-bottom:8px">Sends the <em>🚚 List My Truck</em> button - they type their details and send photos on WhatsApp, then you approve.</p>
  <form method="POST" action="/zq-admin/trucks/invite" class="filter-form">
    <input name="phone" required placeholder="0772 123 456" value="${esc(String(req.query.phone || "").replace(/[^\d+ ]/g, "").slice(0, 16))}">
    <button>📲 Send sign-up button</button>
  </form>
</div>`));
  });
  router.post("/trucks/new", requireSupplierAdmin, withFiles([{ name: "truckPhotos", maxCount: 6 }, { name: "idPhoto", maxCount: 1 }, { name: "extraPhotos", maxCount: 4 }]), async (req, res) => {
    let o = null;
    try {
      const b = req.body || {};
      o = await adminCreateOwner({ ...b, by: by(req) });
      const notes = ["Truck registered."];
      const fl = req.files || {};
      const n = (await savePhotos(o._id, fl.truckPhotos, "truck")) + (await savePhotos(o._id, fl.idPhoto, "id")) + (await savePhotos(o._id, fl.extraPhotos, "extra"));
      if (n) notes.push(`${n} photo(s) saved.`);
      let told = false;
      if (b.paid === "monthly" || b.paid === "annual") { await markCashPaid(o._id, { plan: b.paid, by: by(req) }); notes.push("Payment recorded."); told = true; }
      if (b.approve === "1") { await reviewOwner(o._id, { action: "approve", by: by(req) }); notes.push("Approved."); told = true; }
      if (b.send === "welcome" && !told) { const via = await sendToOwner(o._id, "welcome"); notes.push(`Welcome sent (${via}).`); }
      else if (told) notes.push("Owner told on WhatsApp.");
      go(res, `/zq-admin/trucks/${o._id}`, "success", notes.join(" "));
    } catch (err) {
      if (o) return go(res, `/zq-admin/trucks/${o._id}`, "error", `Truck registered, but: ${err.message}`);
      go(res, "/zq-admin/trucks/new", "error", err.message);
    }
  });
  // 📲 Send the "List My Truck" sign-up button to a number (no listing made yet)
  router.post("/trucks/invite", requireSupplierAdmin, async (req, res) => {
    try {
      const { routeTo, normPhone } = await import("../services/zqConcierge.js");
      const p = normPhone(req.body?.phone);
      if (!p || p.length < 11) throw new Error("Enter their WhatsApp number, e.g. 0772 123 456");
      const how = await routeTo(p, "truck", { by: by(req) });
      go(res, "/zq-admin/trucks/new", "success", `Sign-up button sent to ${local(p)} (${how}).`);
    } catch (err) { go(res, "/zq-admin/trucks/new", "error", err.message); }
  });

  // ── PHOTO (private) ─────────────────────────────────────────────────────────
  router.get("/trucks/:id/photo/:i", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.id)) return res.status(404).send("Not found");
      const o = await TruckOwner.findById(req.params.id, { files: 1 }).lean();
      const f = (o?.files || [])[Number(req.params.i)];
      const p = f && truckFilePath(f.name);
      if (!p || !fs.existsSync(p)) return res.status(404).type("text").send("Photo not found on the server. Ask the owner to send it again (WhatsApp: my truck → Send Photos).");
      res.set("Cache-Control", "private, no-store");
      res.type(f.mime || "application/octet-stream");
      return res.sendFile(p);
    } catch (e) { res.status(500).send("Error"); }
  });

  // ── OWNER PAGE ──────────────────────────────────────────────────────────────
  router.get("/trucks/:id", requireSupplierAdmin, async (req, res) => {
    if (!isId(req.params.id)) return res.redirect("/zq-admin/trucks");
    try {
      const o = await TruckOwner.findById(req.params.id).lean();
      if (!o) return go(res, "/zq-admin/trucks", "error", "Truck not found");
      const jobs = await AssuredJob.find({ kind: "truck", $or: [{ "partner.supplierId": o._id }, { "partner.phone": o.phone }] })
        .sort({ createdAt: -1 }).limit(40).lean().catch(() => []);
      const id = o._id;
      const kindLabel = { truck: "🚚 Truck with plate", id: "🪪 National ID", extra: "📷 Extra" };
      const pics = (o.files || []).map((f, i) => {
        const url = `/zq-admin/trucks/${id}/photo/${i}`;
        const img = String(f.mime || "").startsWith("image/");
        return `<a href="${url}" target="_blank" style="text-align:center;font-size:12px;text-decoration:none;color:inherit">
          ${img ? `<img src="${url}" alt="" style="width:220px;height:160px;object-fit:cover;border-radius:10px;border:1px solid #e2e8f0;display:block;margin-bottom:4px">`
                : `<div style="width:220px;height:160px;border-radius:10px;background:#f1f5f9;display:flex;align-items:center;justify-content:center;font-size:40px;margin-bottom:4px">📄</div>`}
          ${kindLabel[f.kind] || f.kind} · ${day(f.at)}</a>`;
      }).join("") || `<div class="muted">No photos yet - ask them to type <code>my truck</code> on WhatsApp and tap 📸 Send Photos.</div>`;
      const hasT = (o.files || []).some(f => f.kind === "truck"), hasI = (o.files || []).some(f => f.kind === "id");
      const payRows = [...(o.payments || [])].reverse().map(p => `<tr><td>${fmt(p.at)}</td><td>${esc(p.plan)}</td><td>${money(p.amount)}</td><td>${esc(p.method)}${p.number ? " · " + esc(p.number) : ""}</td><td>${badge(p.status, p.status === "paid" ? "green" : p.status === "failed" ? "red" : "orange")}</td><td><small class="muted">${esc(p.ref)}</small></td></tr>`).join("");
      const jobRows = jobs.map(j => `<tr><td><a class="btn-link" href="/zq-admin/jobs/${j._id}">${esc(j.ref)}</a><br><small class="muted">${fmt(j.createdAt)}</small></td>
        <td>${esc(j.pickup)}${j.dropoff ? " → " + esc(j.dropoff) : ""}<br><small class="muted">${esc(String(j.details || "").slice(0, 80))}</small></td>
        <td>${esc(j.status)}</td><td>${j.price ? money(j.price) : "-"}</td><td>${j.payout != null ? money(j.payout) + " · " + esc(j.payoutStatus || "") : "-"}</td></tr>`).join("");
      const review = (action, label, cls, extra = "", confirm = "") => `<form method="POST" action="/zq-admin/trucks/${id}/review" style="display:inline-block;margin:0 6px 6px 0"${confirm ? ` onsubmit="return confirm('${confirm}')"` : ""}><input type="hidden" name="action" value="${action}">${extra}<button class="btn btn-sm ${cls}">${label}</button></form>`;

      res.send(layout(`Truck: ${o.name || local(o.phone)}`, `
${subNav("")}${flash(req)}
<div class="panel">
  <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap">
    <div>
      <h2 style="margin:0 0 6px;font-size:20px">🚚 ${esc(o.name || "-")} <small class="muted" style="font-weight:400">${esc(o.company || "")}</small></h2>
      <div style="margin-bottom:8px">${stBadge(o)} ${payBadge(o)} ${readyBadge(o)}</div>
      <div class="muted" style="line-height:1.8">📞 ${esc(local(o.phone))} · <a class="btn-link" href="https://wa.me/${esc(o.phone)}" target="_blank">WhatsApp</a> &nbsp;·&nbsp; 📍 ${esc(o.city || "-")}<br>
      ${esc(ownerVehicle(o))} · plate <strong>${esc(o.regNumber || "-")}</strong> ${esc(o.makeModel || "")}<br>
      Joined ${fmt(o.createdAt)} via ${esc(o.source)}${o.reviewedAt ? ` · reviewed ${fmt(o.reviewedAt)} by ${esc(o.reviewedBy || "admin")}` : ""}${o.rejectReason ? `<br>Last rejection: ${esc(o.rejectReason)}` : ""}</div>
    </div>
    <div style="text-align:right"><div style="font-size:28px;font-weight:700">${o.jobsDone || 0}</div><div class="muted">jobs done</div></div>
  </div>
</div>

<div class="panel" style="border:2px solid ${o.status === "pending" ? "#fdba74" : o.status === "approved" ? "#bbf7d0" : "#e2e8f0"}">
  <h3>🪪 Check the truck &amp; ID</h3>
  <p class="muted" style="margin-bottom:10px">Approve when the name on the ID matches <strong>${esc(o.name || "-")}</strong> and the plate <strong>${esc(o.regNumber || "-")}</strong> is visible on the truck photo. Photos are private - customers never see them.
  ${!hasT || !hasI ? `<br>⚠️ Still missing: ${[!hasT && "truck photo", !hasI && "National ID"].filter(Boolean).join(" + ")}` : ""}</p>
  <div style="display:flex;gap:14px;flex-wrap:wrap;margin-bottom:14px">${pics}</div>
  <form method="POST" action="/zq-admin/trucks/${id}/photos" enctype="multipart/form-data" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;background:#f0f9ff;padding:10px;border-radius:10px;margin-bottom:12px">
    <strong style="font-size:13px">📸 Add photos:</strong>
    <select name="kind"><option value="truck">🚚 Truck with plate</option><option value="id">🪪 National ID</option><option value="extra">📷 Extra</option></select>
    <input type="file" name="photos" multiple required accept="image/jpeg,image/png,image/webp,application/pdf">
    <button class="btn btn-sm btn-blue">Upload</button>
  </form>
  ${o.status !== "approved" ? review("approve", "✅ Approve", "btn-green", "", hasT && hasI ? "" : "Some photos are missing. Approve anyway?") : ""}
  ${o.status !== "suspended" ? review("suspend", "⛔ Suspend", "btn-red", "", "Suspend this truck? They stop getting jobs.") : review("reset", "↩️ Unsuspend", "btn-gray")}
  ${o.status === "approved" ? review("reset", "Remove approval", "btn-gray", "", "Remove approval?") : ""}
  <form method="POST" action="/zq-admin/trucks/${id}/review" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;background:#fef2f2;padding:10px;border-radius:10px">
    <input type="hidden" name="action" value="reject">
    <select name="reason" style="flex:1;min-width:240px">
      <option>Truck photo not clear - please retake in good light</option>
      <option>Number plate not visible on the truck photo</option>
      <option>ID photo not clear - please retake</option>
      <option>Name on ID doesn't match the name you registered</option>
      <option>Number plate doesn't match the one you typed</option>
    </select>
    <button class="btn btn-sm btn-red">⚠️ Reject &amp; ask for new photos</button>
  </form>
</div>

<div class="two-col">
  <div class="panel">
    <h3>💳 Plan</h3>
    <p style="margin-bottom:10px">${isPaid(o) ? `Paid until <strong>${day(o.paidUntil)}</strong> (${esc(o.plan || "")})` : "Not paid."} · ${money(TRUCK_PLANS.monthly.price)}/month or ${money(TRUCK_PLANS.annual.price)}/year.</p>
    <form method="POST" action="/zq-admin/trucks/${id}/payreq" style="display:inline-block;margin:0 6px 6px 0"><button class="btn btn-sm btn-blue">📲 Send 💳 Activate button</button></form>
    <form method="POST" action="/zq-admin/trucks/${id}/paid" class="filter-form" style="margin-top:6px" onsubmit="return confirm('Record a cash / bank payment?')">
      <select name="plan"><option value="monthly">Paid cash: +1 month (${money(TRUCK_PLANS.monthly.price)})</option><option value="annual">Paid cash: +1 year (${money(TRUCK_PLANS.annual.price)})</option></select>
      <button>Record payment</button>
    </form>
    ${payRows ? `<div style="overflow-x:auto;margin-top:10px"><table><thead><tr><th>When</th><th>Plan</th><th>Amount</th><th>How</th><th>Status</th><th>Ref</th></tr></thead><tbody>${payRows}</tbody></table></div>` : ""}
  </div>
  <div>
    <div class="panel">
      <h3>💬 Message owner <a class="btn btn-sm btn-blue" style="float:right" href="/zq-admin/inbox/${esc(o.phone)}">💬 Open chat</a></h3>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">${Object.entries(SEND_WHAT).map(([k, l]) => `<form method="POST" action="/zq-admin/trucks/${id}/send" style="display:inline"><input type="hidden" name="what" value="${k}"><button class="btn btn-sm btn-gray">${l}</button></form>`).join("")}</div>
      <form method="POST" action="/zq-admin/trucks/${id}/message">
        <div class="fg full"><textarea name="text" rows="3" required placeholder="Your message - it arrives with a 🚚 My Truck button, even outside 24 h"></textarea></div>
        <button class="btn btn-sm btn-blue">Send WhatsApp</button>
      </form>
    </div>
    <div class="panel edit-form">
      <h3>✏️ Details</h3>
      <form method="POST" action="/zq-admin/trucks/${id}/edit">
        <div class="form-grid">
          <div class="fg"><label>Full name</label><input name="name" value="${esc(o.name || "")}"></div>
          <div class="fg"><label>Company</label><input name="company" value="${esc(o.company || "")}"></div>
          <div class="fg"><label>Town</label><input name="city" value="${esc(o.city || "")}"></div>
          <div class="fg"><label>Size</label><select name="vehicle"><option value="">${esc(o.vehicleText || "- typed size -")}</option>${VEHICLES.map(v => `<option value="${v.code}" ${o.vehicle === v.code ? "selected" : ""}>${v.icon} ${esc(v.label)}</option>`).join("")}</select></div>
          <div class="fg"><label>Number plate</label><input name="regNumber" value="${esc(o.regNumber || "")}"></div>
          <div class="fg"><label>Make / model</label><input name="makeModel" value="${esc(o.makeModel || "")}"></div>
        </div>
        <div class="fg full"><label>Admin note</label><textarea name="adminNote" rows="2">${esc(o.adminNote || "")}</textarea></div>
        <button class="btn btn-sm btn-blue">Save</button>
      </form>
    </div>
  </div>
</div>

<div class="panel">
  <h3>📦 Truck jobs <span class="count">${jobs.length}</span></h3>
  <div style="overflow-x:auto"><table><thead><tr><th>Ref</th><th>Route / load</th><th>Status</th><th>Price</th><th>Their pay</th></tr></thead>
  <tbody>${jobRows || `<tr><td colspan="5" class="muted" style="text-align:center;padding:16px">No jobs yet - assign them from a truck booking on the ✅ Jobs Desk.</td></tr>`}</tbody></table></div>
</div>

<div class="panel" style="border:1px solid #fecaca">
  <h3 style="color:#dc2626">Danger zone</h3>
  <form method="POST" action="/zq-admin/trucks/${id}/delete" onsubmit="return confirm('Delete this truck listing permanently? Job history stays.')"><button class="btn btn-sm btn-red">Delete truck</button></form>
</div>`));
    } catch (err) {
      res.send(layout("Trucks", `<div class="alert red">Error: ${esc(err.message)}</div>`));
    }
  });

  const act = (path, fn) => router.post(`/trucks/:id/${path}`, requireSupplierAdmin, async (req, res) => {
    const back = `/zq-admin/trucks/${req.params.id}`;
    try {
      if (!isId(req.params.id)) throw new Error("Bad id");
      go(res, back, "success", (await fn(req)) || "Done.");
    } catch (err) { go(res, back, "error", err.message); }
  });
  act("review", async (req) => {
    const r = await reviewOwner(req.params.id, { action: req.body.action, reason: req.body.reason, by: by(req) });
    return r === "approved" ? "Approved - owner told on WhatsApp." : r === "rejected" ? "Rejected - owner asked for new photos." : r === "suspended" ? "Suspended - owner told." : "Updated.";
  });
  act("paid", async (req) => {
    const o = await markCashPaid(req.params.id, { plan: req.body.plan === "annual" ? "annual" : "monthly", by: by(req) });
    return `Payment recorded - paid until ${day(o.paidUntil)}. Owner told.`;
  });
  act("payreq", async (req) => { const via = await requestPayment(req.params.id); return `Activate card sent (${via}).`; });
  act("message", async (req) => { const via = await messageOwner(req.params.id, req.body.text); return `Sent (${via}).`; });
  act("send", async (req) => {
    const what = String(req.body?.what || "");
    if (!SEND_WHAT[what]) throw new Error("Pick what to send");
    const via = await sendToOwner(req.params.id, what);
    if (via === "failed") throw new Error("WhatsApp did not accept the message. Try again, or call them.");
    return `${SEND_WHAT[what]} sent (${via}).`;
  });
  router.post("/trucks/:id/photos", requireSupplierAdmin, withFiles([{ name: "photos", maxCount: 10 }]), async (req, res) => {
    const back = `/zq-admin/trucks/${req.params.id}`;
    try {
      if (!isId(req.params.id)) throw new Error("Bad id");
      const kind = ["truck", "id", "extra"].includes(req.body?.kind) ? req.body.kind : "truck";
      const n = await savePhotos(req.params.id, (req.files || {}).photos, kind);
      if (!n) throw new Error("Choose a photo first.");
      go(res, back, "success", `${n} photo(s) added.`);
    } catch (err) { go(res, back, "error", err.message); }
  });
  act("edit", async (req) => {
    const b = req.body || {};
    const set = {
      name: String(b.name || "").trim().slice(0, 60), company: String(b.company || "").trim().slice(0, 80),
      city: String(b.city || "").trim().slice(0, 40), regNumber: String(b.regNumber || "").trim().toUpperCase().slice(0, 16),
      makeModel: String(b.makeModel || "").trim().slice(0, 60), adminNote: String(b.adminNote || "").slice(0, 2000)
    };
    if (vehicleBy(b.vehicle)) Object.assign(set, { vehicle: b.vehicle, vehicleText: "" });
    await TruckOwner.updateOne({ _id: req.params.id }, { $set: set });
    return "Saved.";
  });
  router.post("/trucks/:id/delete", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.id)) throw new Error("Bad id");
      await TruckOwner.deleteOne({ _id: req.params.id });
      go(res, "/zq-admin/trucks", "success", "Truck deleted.");
    } catch (err) { go(res, `/zq-admin/trucks/${req.params.id}`, "error", err.message); }
  });
}

export default registerTruckAdminRoutes;
