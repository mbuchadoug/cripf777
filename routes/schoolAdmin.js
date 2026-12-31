// routes/schoolAdmin.js
// ─── ZimQuote School Admin Panel ─────────────────────────────────────────────
// Mirrors supplierAdmin.js patterns exactly.
// Mount at: app.use("/zq-admin", schoolAdminRouter) in your main app file
// (same router as supplierAdmin - just add the routes below to the existing
//  supplierAdmin router OR import and use separately with the same session auth)

import express from "express";
import multer from "multer";
import mongoose from "mongoose";
import { GridFSBucket } from "mongodb";
import path from "path";
import { requireSupplierAdmin } from "../middleware/supplierAdminAuth.js";
import SchoolProfile from "../models/schoolProfile.js";
import SchoolSubscriptionPayment from "../models/schoolSubscriptionPayment.js";
import { sendDocument, sendText } from "../services/metaSender.js";
import { generatePDF } from "../routes/twilio_biz.js";
import SchoolLead from "../models/schoolLead.js";
import SchoolContact from "../models/schoolContact.js";
import { schoolApplicationsPanel } from "./schoolApplicationsAdmin.js";
import {
  SCHOOL_CITIES,
  SCHOOL_FACILITIES,
  SCHOOL_EXTRAMURALACTIVITIES,
  SCHOOL_CURRICULA,
  SCHOOL_TYPES,
  SCHOOL_GENDERS,
  SCHOOL_BOARDING,
  SCHOOL_PLANS,
  INSTITUTION_CATEGORIES,
  computeSchoolFeeRange
} from "../services/schoolPlans.js";




function getSchoolPlanAmount(tier, plan) {
  const t = String(tier || "basic").toLowerCase();
  const p = String(plan || "monthly").toLowerCase();

  const PRICE_MAP = {
    basic:    { monthly: 15, annual: 150 },
    featured: { monthly: 35, annual: 350 }
  };

  return PRICE_MAP[t]?.[p] ?? PRICE_MAP.basic.monthly;
}

function fmtUsd(n) {
  return Number(n || 0).toFixed(2);
}

function buildSchoolOfferMessage({
  schoolName,
  tier,
  plan,
  targetAmount,
  dueText,
  discountPercent
}) {
  const planLabel =
    String(tier).toLowerCase() === "featured" ? "Featured" : "Basic";

  const isAnnual = String(plan).toLowerCase() === "annual";

const cycleLabel = isAnnual ? "for 1 full year" : "per month";

  const dueLabel = String(dueText || "").trim() || "today";

const hasDiscount = Number(discountPercent || 0) > 0;

const discountExpiryLine = hasDiscount
  ? `\n\n⚠️ This discounted price is only valid if payment is made by ${dueLabel}.`
  : "";

return `Hi ${schoolName},

Your trial listing on ZimQuote is ending.

To stay visible to parents searching on WhatsApp, we can activate your ${planLabel} plan for just $${fmtUsd(targetAmount)} ${cycleLabel} if payment is made by ${dueLabel}.${discountExpiryLine}

Once activated, your school stays visible and can remain on the first page when parents search for schools.

I've also attached the invoice showing the discounted fee.

To arrange payment, contact 0789901058.

Reply here if you want us to activate it for you.`;
}

// ── ZimQuote chatbot link helpers (must be before route declarations) ──────────
const SC_BOT = (process.env.WHATSAPP_BOT_NUMBER || "263771143904").replace(/\D/g, "");

function _waLinkSchool(id) {
  return "https://wa.me/" + SC_BOT + "?text=" + encodeURIComponent("ZQ:SCHOOL:" + id);
}
function _qrUrl(waLink, size) {
  size = size || 300;
  return "https://api.qrserver.com/v1/create-qr-code/?size=" + size + "x" + size
    + "&data=" + encodeURIComponent(waLink) + "&color=085041&bgcolor=FFFFFF&qzone=2";
}

const router = express.Router();



// ── GridFS bucket for school brochures ───────────────────────────────────────
function getBucket() {
  return new GridFSBucket(mongoose.connection.db, { bucketName: "schoolBrochures" });
}

// ── Multer - store in memory first, then pipe to GridFS ──────────────────────
const brochureUpload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 10 * 1024 * 1024 }, // 10MB max
  fileFilter: (req, file, cb) => {
    // Accept PDFs and images (PNG, JPG, WEBP) - images are sent as WhatsApp image messages
    const ALLOWED = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
    if (ALLOWED.includes(file.mimetype)) cb(null, true);
    else cb(new Error("Only PDF, JPG, PNG, or WEBP files are allowed."));
  }
});

// ── Multer for smart link flyers (PNG / JPG / JPEG / WEBP images) ─────────────
const flyerUpload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 5 * 1024 * 1024 }, // 5MB max per flyer
  fileFilter: (req, file, cb) => {
    const ALLOWED = ["image/png", "image/jpeg", "image/webp"];
    if (ALLOWED.includes(file.mimetype)) cb(null, true);
    else cb(new Error("Only PNG, JPG or WEBP image files are allowed for flyers."));
  }
});

// ── GridFS bucket for smart link flyers ───────────────────────────────────────
function getFlyerBucket() {
  return new GridFSBucket(mongoose.connection.db, { bucketName: "schoolFlyers" });
}

// ── GridFS bucket for FAQ attachments (PDF, PNG, JPG, JPEG, WEBP) ────────────
function getFaqBucket() {
  return new GridFSBucket(mongoose.connection.db, { bucketName: "faqAttachments" });
}

const FAQ_ALLOWED_MIMES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp"
];

const faqAttachUpload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 10 * 1024 * 1024 }, // 10MB max
  fileFilter: (req, file, cb) => {
    if (FAQ_ALLOWED_MIMES.includes(file.mimetype)) cb(null, true);
    else cb(new Error("Only PDF, PNG, JPG, JPEG or WEBP files are allowed."));
  }
});

router.use(express.json());
router.use(express.urlencoded({ extended: true })); // ← FIX: parse HTML form POST bodies

// ─── Helpers (same as supplierAdmin.js) ───────────────────────────────────────
function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function badge(text, color) {
  return `<span class="badge badge-${color}">${esc(text)}</span>`;
}
function stat(value, label, color) {
  return `<div class="stat-card ${color ? 'stat-' + color : ''}">
    <div class="stat-val">${value}</div>
    <div class="stat-lbl">${label}</div>
  </div>`;
}
function tierColor(t) {
  return { basic: "blue", featured: "orange" }[t] || "gray";
}

// ── Fee RANGE (estimate) for schools whose exact fees we don't know ──────────
// feeRangeMin / feeRangeMax on SchoolProfile. Parents see "$100-$500/term
// (estimate)" when the school has no exact fees (services/schoolFAQ.js,
// services/schoolSearch.js). Exact fees always win.
function _rangeTxt(s) {
  const a = Number(s?.feeRangeMin) || 0, b = Number(s?.feeRangeMax) || 0;
  if (!a && !b) return "";
  return a && b ? `$${a}-$${b}/term` : a ? `From $${a}/term` : `Up to $${b}/term`;
}
function _parseRange(body = {}) {
  let min = Math.max(0, Math.round(parseFloat(body.feeRangeMin) || 0));
  let max = Math.max(0, Math.round(parseFloat(body.feeRangeMax) || 0));
  if (min && max && min > max) [min, max] = [max, min];
  return { min, max };
}
function _hasExactFees(s) {
  return (s?.schoolFees || []).some(f => f.feeType === "tuition" && Number(f.amount) > 0) ||
         Number(s?.fees?.term1) > 0;
}
// One small form: From $ __ to $ __ [Save range]. compact = for the schools list.
function _feeRangeForm(school, rtn = "", compact = false) {
  const id = esc(String(school._id));
  const inp = (n, v, ph) => `<input name="${n}" type="number" min="0" step="1" value="${v ? esc(v) : ""}" placeholder="${ph}" style="width:${compact ? 64 : 100}px;padding:${compact ? "4px 6px" : "8px 10px"};border:1px solid var(--border);border-radius:6px;font-size:${compact ? 12 : 13}px">`;
  const form = `<form method="POST" action="/zq-admin/schools/${id}/fee-range" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:0">
      <input type="hidden" name="rtn" value="${esc(rtn)}">
      <span style="font-size:${compact ? 11 : 13}px">$</span>${inp("feeRangeMin", school.feeRangeMin, "100")}
      <span style="font-size:${compact ? 11 : 13}px">to $</span>${inp("feeRangeMax", school.feeRangeMax, "500")}
      <button class="btn btn-sm" style="background:#f59e0b;color:#fff;padding:${compact ? "4px 8px" : "6px 12px"}">${compact ? "💾" : "💾 Save range"}</button>
    </form>`;
  if (compact) return form;
  return `<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:12px 14px;margin-bottom:14px">
    <div style="font-size:13px;font-weight:700;margin-bottom:6px">💵 Fee range per term - for when you don't know the exact fees</div>
    ${form}
    <p style="font-size:11px;color:#92400e;margin-top:6px">${_rangeTxt(school) ? `Now: <strong>${esc(_rangeTxt(school))}</strong>${_hasExactFees(school) ? " (not shown - exact fees are set and always show instead)" : " - parents see this as an estimate"}. ` : ""}e.g. 100 to 500, or 500 to 1000. Leave both blank and save to remove it.</p>
  </div>`;
}

// ─── Shared layout (same CSS as supplierAdmin - reuses the sidebar nav) ────────
function layout(title, content) {
const nav = [
    { href: "/zq-admin",                label: "📊 Dashboard",        match: title === "Dashboard" },
    { href: "/zq-admin/suppliers",      label: "🏪 Suppliers",         match: title === "Suppliers" || title.includes("Edit") },
    { href: "/zq-admin/suppliers/new",  label: "➕ Register Supplier", match: title === "Register Supplier" },
    { href: "/zq-admin/schools",        label: "🏫 Schools",           match: title === "Schools" || title.startsWith("Edit:") || title.startsWith("Activate:") },
    { href: "/zq-admin/schools/new",    label: "➕ Register School",   match: title === "Register School" },
    { href: "/zq-admin/orders",         label: "📦 Orders",            match: title === "Orders" },
    { href: "/zq-admin/payments",       label: "💳 Payments",          match: title === "Payments" },
    { href: "/zq-admin/contacts",       label: "👥 Contacts",          match: title === "Contacts" },
    { href: "/zq-admin/presets",        label: "🗂 Presets",           match: title === "Presets" },
  ];

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} - ZimQuote Admin</title>
<style>
:root{
  --bg:#f1f5f9;--sidebar:#0f172a;--sidebar-hover:#1e293b;
  --white:#fff;--border:#e2e8f0;--text:#1e293b;--muted:#64748b;
  --blue:#2563eb;--green:#16a34a;--red:#dc2626;--orange:#ea580c;
  --yellow:#a16207;--purple:#7c3aed;--teal:#0d9488;
}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);font-size:14px}
.sidebar{position:fixed;left:0;top:0;bottom:0;width:210px;background:var(--sidebar);display:flex;flex-direction:column;z-index:100}
.sidebar-brand{padding:20px;font-size:18px;font-weight:700;color:white;border-bottom:1px solid #1e293b;letter-spacing:-.3px}
.sidebar-brand span{color:#60a5fa}
.sidebar-nav{flex:1;padding:8px 0}
.sidebar-nav a{display:flex;align-items:center;gap:8px;padding:11px 20px;color:#94a3b8;text-decoration:none;font-size:13px;transition:all .15s}
.sidebar-nav a:hover,.sidebar-nav a.active{background:var(--sidebar-hover);color:white}
.sidebar-footer{padding:16px 20px;border-top:1px solid #1e293b}
.sidebar-footer form button{background:none;border:none;color:#94a3b8;cursor:pointer;font-size:13px;padding:0}
.sidebar-footer form button:hover{color:white}
.main{margin-left:210px;padding:24px;min-height:100vh}
.page-title{font-size:22px;font-weight:700;margin-bottom:20px;color:var(--text)}
.stats-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin-bottom:20px}
.stat-card{background:var(--white);padding:18px;border-radius:10px;box-shadow:0 1px 3px rgba(0,0,0,.08);border-left:3px solid #e2e8f0}
.stat-green{border-left-color:#22c55e}.stat-orange{border-left-color:#f97316}
.stat-blue{border-left-color:#3b82f6}.stat-yellow{border-left-color:#eab308}
.stat-purple{border-left-color:#a855f7}.stat-teal{border-left-color:#14b8a6}
.stat-val{font-size:26px;font-weight:700;line-height:1}
.stat-lbl{font-size:12px;color:var(--muted);margin-top:5px}
.panel{background:var(--white);border-radius:10px;padding:20px;box-shadow:0 1px 3px rgba(0,0,0,.08);margin-bottom:16px}
.panel h3{font-size:15px;font-weight:700;margin-bottom:14px}
.panel-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px}
.panel-head h3{margin:0}
.two-col{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px}
table{width:100%;border-collapse:collapse;font-size:13px}
th{text-align:left;padding:9px 12px;background:#f8fafc;border-bottom:2px solid var(--border);color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.5px;white-space:nowrap}
td{padding:9px 12px;border-bottom:1px solid #f1f5f9;vertical-align:middle}
tr:last-child td{border-bottom:none}
tr:hover td{background:#fafbfc}
.badge{display:inline-flex;align-items:center;padding:3px 9px;border-radius:20px;font-size:11px;font-weight:700;text-transform:capitalize}
.badge-green{background:#dcfce7;color:#16a34a}.badge-red{background:#fee2e2;color:#dc2626}
.badge-gray{background:#f1f5f9;color:#475569}.badge-blue{background:#dbeafe;color:#1d4ed8}
.badge-yellow{background:#fef9c3;color:#a16207}.badge-orange{background:#ffedd5;color:#c2410c}
.badge-teal{background:#ccfbf1;color:#0f766e}
.count{background:#f1f5f9;color:#64748b;padding:2px 8px;border-radius:20px;font-size:12px;margin-left:6px}
.btn{display:inline-block;padding:9px 18px;border:none;border-radius:7px;font-size:13px;font-weight:600;cursor:pointer;text-decoration:none;transition:opacity .15s}
.btn:hover{opacity:.88}
.btn-blue{background:var(--blue);color:white}.btn-green{background:#22c55e;color:white}
.btn-red{background:#ef4444;color:white}.btn-orange{background:#f97316;color:white}
.btn-gray{background:#e2e8f0;color:#475569}.btn-purple{background:#7c3aed;color:white}
.btn-sm{padding:5px 12px;font-size:12px}
.btn-link{color:var(--blue);text-decoration:none;font-size:13px;font-weight:600}
.btn-link:hover{text-decoration:underline}
.btn-reset{color:var(--muted);text-decoration:none;font-size:13px}
.filter-form{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.filter-form input,.filter-form select{padding:7px 11px;border:1px solid var(--border);border-radius:6px;font-size:13px;outline:none}
.filter-form button{padding:7px 14px;background:var(--blue);color:white;border:none;border-radius:6px;cursor:pointer;font-size:13px}
.edit-form .form-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px}
.fg{display:flex;flex-direction:column;gap:5px}
.fg.full{margin-bottom:12px}
.fg label{font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.4px}
.fg input,.fg select,.fg textarea{padding:9px 11px;border:1px solid var(--border);border-radius:7px;font-size:13px;outline:none}
.fg input:focus,.fg select:focus,.fg textarea:focus{border-color:var(--blue)}
.fg textarea{resize:vertical}
.form-actions{display:flex;gap:10px;margin-top:16px}
.detail-list{display:grid;grid-template-columns:160px 1fr;gap:1px}
.detail-list dt{font-size:12px;font-weight:600;color:var(--muted);padding:8px 0;border-bottom:1px solid #f8fafc;text-transform:uppercase;letter-spacing:.3px}
.detail-list dd{padding:8px 0;border-bottom:1px solid #f8fafc;font-size:13px}
.admin-note{background:#fefce8;padding:6px 10px;border-radius:6px;font-style:italic;color:#854d0e}
.tag-cloud{display:flex;flex-wrap:wrap;gap:6px}
.tag{background:#e0f2fe;color:#0369a1;padding:4px 10px;border-radius:20px;font-size:12px}
.action-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:16px;padding-top:16px;border-top:1px solid var(--border)}
.back-link{display:inline-block;margin-bottom:16px;color:var(--blue);text-decoration:none;font-size:13px}
.back-link:hover{text-decoration:underline}
.alert.red{background:#fee2e2;color:#dc2626;padding:14px;border-radius:8px}
.muted{color:var(--muted)}
.pagination{display:flex;gap:4px;margin-top:14px;flex-wrap:wrap}
.pagination a{padding:5px 11px;border:1px solid var(--border);border-radius:6px;text-decoration:none;color:var(--muted);font-size:13px}
.pagination a.active{background:var(--blue);color:white;border-color:var(--blue)}
.checkbox-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:8px;margin-top:8px}
.checkbox-grid label{display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;padding:6px 10px;border:1px solid var(--border);border-radius:6px}
.checkbox-grid label:hover{background:#f8fafc}
code{background:#f1f5f9;padding:2px 6px;border-radius:4px;font-size:12px;font-family:monospace}
@media(max-width:768px){.sidebar{display:none}.main{margin-left:0}.two-col,.edit-form .form-grid{grid-template-columns:1fr}.stats-grid{grid-template-columns:repeat(2,1fr)}}
</style>
</head>
<body>
<nav class="sidebar">
  <div class="sidebar-brand">⚡ <span>Zim</span>Quote</div>
  <div class="sidebar-nav">
    ${nav.map(n => `<a href="${n.href}" ${n.match ? 'class="active"' : ""}>${n.label}</a>`).join("")}
  </div>
  <div class="sidebar-footer">
    <form method="POST" action="/zq-admin/logout">
      <button>🚪 Logout</button>
    </form>
  </div>
</nav>
<main class="main">
  <div class="page-title">${esc(title)}</div>
  ${content}
</main>
</body>
</html>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SCHOOLS LIST
// GET /zq-admin/schools
// ─────────────────────────────────────────────────────────────────────────────
// ── FAQ management helpers ───────────────────────────────────────────────────
// ── FAQ & Category management helpers ────────────────────────────────────────
function _genFaqId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

const SYSTEM_FAQ_CATEGORIES = [
  { id: "fees",       name: "Fees & Payments", emoji: "💵", order: 10 },
  { id: "admissions", name: "Admissions",       emoji: "📝", order: 20 },
  { id: "boarding",   name: "Boarding",         emoji: "🛏️", order: 30 },
  { id: "transport",  name: "Transport",        emoji: "🚌", order: 40 },
  { id: "academics",  name: "Academics",        emoji: "📊", order: 50 },
  { id: "facilities", name: "Facilities",       emoji: "🏊", order: 60 },
  { id: "uniforms",   name: "Uniforms",         emoji: "👕", order: 70 },
  { id: "calendar",   name: "Term Calendar",    emoji: "📆", order: 80 },
  { id: "contact",    name: "Contact & Admin",  emoji: "📞", order: 90 },
];

function _esc(str) {
  return String(str || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}


router.get("/schools", requireSupplierAdmin, async (req, res) => {
  try {
    const { search = "", status = "", tier = "", city = "", page = 1 } = req.query;
    const limit = 20;
    const skip  = (Number(page) - 1) * limit;

    const query = {};
    if (search) {
      query.$or = [
        { schoolName: { $regex: search, $options: "i" } },
        { phone:      { $regex: search, $options: "i" } },
        { city:       { $regex: search, $options: "i" } },
        { suburb:     { $regex: search, $options: "i" } }
      ];
    }
    if (status === "active")   query.active = true;
    if (status === "inactive") query.active = false;
    if (status === "trial")    query.$and = [...(query.$and || []), { $or: [{ trialActive: true }, { applicationsAccess: "locked" }] }];
    if (tier)  query.tier = tier;
    if (city)  query.city = city;

    const [schools, total, activeCount, inactiveCount] = await Promise.all([
      SchoolProfile.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      SchoolProfile.countDocuments(query),
      SchoolProfile.countDocuments({ active: true }),
      SchoolProfile.countDocuments({ active: false })
    ]);

    const pages = Math.ceil(total / limit);
    const qs    = (p) => `?page=${p}&search=${encodeURIComponent(search)}&status=${status}&tier=${tier}&city=${city}`;

    const cityOptions = SCHOOL_CITIES.map(c =>
      `<option value="${esc(c)}" ${city === c ? "selected" : ""}>${esc(c)}</option>`
    ).join("");

    res.send(layout("Schools", `
      <div class="stats-grid">
        ${stat(total,         "Total Schools",    "")}
        ${stat(activeCount,   "Active Listings",  "green")}
        ${stat(inactiveCount, "Inactive",         "orange")}
      </div>

      <div class="panel">
        <div class="panel-head">
          <h3>Schools <span class="count">${total}</span></h3>
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <a href="/zq-admin/schools/new" class="btn btn-green btn-sm">➕ Register School</a>
            <a href="/zq-admin/institutions/new" class="btn btn-sm" style="background:#0891b2;color:#fff">🎓 Register College</a>
            ${req.query.ok ? `<div style="background:#dcfce7;color:#166534;padding:10px 12px;border-radius:8px;margin-bottom:10px;font-size:13px">✅ ${esc(req.query.ok)}</div>` : ""}
            ${req.query.err ? `<div style="background:#fee2e2;color:#991b1b;padding:10px 12px;border-radius:8px;margin-bottom:10px;font-size:13px">⚠️ ${esc(req.query.err)}</div>` : ""}
            <form method="GET" class="filter-form">
              <input name="search" placeholder="Name, phone, city..." value="${esc(search)}" />
              <select name="status">
                <option value="">All Status</option>
                <option ${status === 'active'   ? 'selected' : ''} value="active">Active</option>
                <option ${status === 'inactive' ? 'selected' : ''} value="inactive">Inactive</option>
                <option ${status === 'trial' ? 'selected' : ''} value="trial">🧪 On trial</option>
              </select>
              <select name="tier">
                <option value="">All Plans</option>
                <option ${tier === "basic"    ? "selected" : ""} value="basic">Basic</option>
                <option ${tier === "featured" ? "selected" : ""} value="featured">Featured</option>
              </select>
              <select name="city">
                <option value="">All Cities</option>
                ${cityOptions}
              </select>
              <button type="submit">Filter</button>
              <a href="/zq-admin/schools" class="btn-reset">Clear</a>
            </form>
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th>School</th><th>Phone</th><th>City / Suburb</th><th>Type</th>
              <th>Fees / range</th><th>Plan</th><th>Status</th><th>Admissions</th><th>Rating</th><th></th>
            </tr>
          </thead>
          <tbody>
            ${schools.length ? schools.map(s => `
            <tr>
              <td><strong>${esc(s.schoolName)}</strong></td>
              <td>${esc(s.phone)}</td>
              <td>${esc(s.suburb || "")}${s.suburb ? ", " : ""}${esc(s.city)}</td>
              <td><span class="tag" style="font-size:11px">${esc(s.type || "combined")}</span></td>
              <td style="min-width:190px">${_hasExactFees(s)
                ? `<span style="font-size:12px">💰 $${esc(String((s.schoolFees || []).find(f => f.feeType === "tuition" && f.amount > 0)?.amount || s.fees?.term1 || ""))}/term</span>`
                : _feeRangeForm(s, "/zq-admin/schools" + qs(Number(page) || 1), true)}</td>
              <td>${badge(s.tier || "none", tierColor(s.tier))}</td>
              <td>${badge(s.active ? 'Active' : 'Inactive', s.active ? 'green' : 'gray')}${(s.trialActive || s.applicationsAccess === "locked") ? " " + badge("🧪 Trial", "orange") : ""}</td>
              <td>${s.admissionsOpen ? "🟢 Open" : "🔴 Closed"}</td>
              <td>⭐ ${(s.rating || 0).toFixed(1)}</td>
     <td>
  <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
    <a href="/zq-admin/schools/${s._id}" class="btn-link">Manage →</a>
    <a href="/zq-admin/schools/${s._id}/offer" class="btn-link">Send Offer</a>
    ${(s.trialActive || s.applicationsAccess === "locked")
      ? `<form method="POST" action="/zq-admin/school-trials/${s._id}/end" style="display:inline;margin:0" onsubmit="return confirm('End the trial for ${esc(String(s.schoolName || "").replace(/'/g, ""))}? Silent - the school is not notified. The listing goes back to how it was before the trial.')"><input type="hidden" name="mode" value="revert"><button class="btn btn-sm" style="background:#fff7ed;color:#c2410c;border:1px solid #fed7aa;padding:4px 10px">⏹ End trial</button></form>`
      : `<form method="POST" action="/zq-admin/school-trials/${s._id}/start" style="display:inline;margin:0" onsubmit="return confirm('Put ${esc(String(s.schoolName || "").replace(/'/g, ""))} on trial? Silent - the school is listed and searchable, sees masked numbers / enquiries / applications with Activate buttons, until you end it or they pay.')"><input type="hidden" name="days" value="0"><button class="btn btn-sm" style="background:#fefce8;color:#a16207;border:1px solid #fde68a;padding:4px 10px">🧪 Trial</button></form>`}
  </div>
</td>
            </tr>`).join("") : `
            <tr><td colspan="10" style="text-align:center;padding:32px;color:var(--muted)">No schools found.</td></tr>`}
          </tbody>
        </table>
        ${pages > 1 ? `
        <div class="pagination">
          ${Number(page) > 1 ? `<a href="${qs(Number(page) - 1)}">← Prev</a>` : ""}
          ${Array.from({ length: Math.min(pages, 10) }, (_, i) => i + 1).map(p =>
            `<a href="${qs(p)}" class="${Number(page) === p ? 'active' : ''}">${p}</a>`
          ).join("")}
          ${Number(page) < pages ? `<a href="${qs(Number(page) + 1)}">Next →</a>` : ""}
        </div>` : ""}
      </div>
    `));
  } catch (err) {
    res.send(layout("Schools", `<div class="alert red">Error: ${err.message}</div>`));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// REGISTER NEW SCHOOL (GET form)
// GET /zq-admin/schools/new
// ─────────────────────────────────────────────────────────────────────────────
router.get("/schools/new", requireSupplierAdmin, (req, res) => {
  const error   = req.query.error   ? `<div class="alert red" style="margin-bottom:16px">❌ ${esc(req.query.error)}</div>` : "";
  const success = req.query.success ? `<div style="background:#dcfce7;color:#16a34a;padding:14px;border-radius:8px;margin-bottom:16px">✅ ${esc(req.query.success)}</div>` : "";

  const cityOptions     = SCHOOL_CITIES.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  const typeOptions     = SCHOOL_TYPES.map(t => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join("");
  const genderOptions   = SCHOOL_GENDERS.map(g => `<option value="${esc(g.id)}">${esc(g.label)}</option>`).join("");
  const boardingOptions = SCHOOL_BOARDING.map(b => `<option value="${esc(b.id)}">${esc(b.label)}</option>`).join("");

  const curriculumChecks = SCHOOL_CURRICULA.map(c => `
    <label>
      <input type="checkbox" name="curriculum" value="${esc(c.id)}" />
      ${esc(c.label)}
    </label>`).join("");

  const facilityChecks = SCHOOL_FACILITIES.map(f => `
    <label>
      <input type="checkbox" name="facilities" value="${esc(f.id)}" />
      ${esc(f.label)}
    </label>`).join("");

  const extramuralChecks = SCHOOL_EXTRAMURALACTIVITIES.map(e => `
    <label>
      <input type="checkbox" name="extramuralActivities" value="${esc(e.id)}" />
      ${esc(e.label)}
    </label>`).join("");

  res.send(layout("Register School", `
    <a href="/zq-admin/schools" class="back-link">← Back to Schools</a>
    ${error}${success}

    <div class="panel" style="max-width:900px">
      <div class="panel-head">
        <h3>🏫 Register New School</h3>
        <span style="font-size:12px;color:var(--muted)">Admin-created listing - bypasses WhatsApp flow</span>
      </div>

      <form method="POST" action="/zq-admin/schools/new" class="edit-form">

        <!-- ── SECTION 1: School Info ──────────────────────────────────── -->
        <div style="margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)">
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">1. School Info</p>
          <div class="form-grid">
            <div class="fg">
              <label>School Name <span style="color:red">*</span></label>
              <input name="schoolName" placeholder="e.g. St John's Academy" required />
            </div>
            <div class="fg">
              <label>WhatsApp Phone <span style="color:red">*</span></label>
              <input name="phone" placeholder="e.g. 2637712345678" required
                     title="Include country code, no + sign. e.g. 2637712345678" />
            </div>
            <div class="fg">
              <label>City <span style="color:red">*</span></label>
              <select name="city" required>
                <option value="">Select city...</option>
                ${cityOptions}
                <option value="Other">Other City</option>
              </select>
            </div>
            <div class="fg">
              <label>Suburb / Area <span style="color:red">*</span></label>
              <input name="suburb" placeholder="e.g. Borrowdale, Hillside" required />
            </div>
            <div class="fg">
              <label>Physical Address</label>
              <input name="address" placeholder="e.g. 15 Churchill Ave, Borrowdale" />
            </div>
            <div class="fg">
              <label>Email</label>
              <input name="email" type="email" placeholder="e.g. admin@stjohns.ac.zw" />
            </div>
            <div class="fg">
              <label>Website</label>
              <input name="website" placeholder="e.g. www.stjohns.ac.zw" />
            </div>
            <div class="fg">
              <label>Principal Name</label>
              <input name="principalName" placeholder="e.g. Mrs J. Moyo" />
            </div>
            <div class="fg">
              <label>Contact Phone (shown to parents)</label>
              <input name="contactPhone" placeholder="e.g. 0242123456 or 0772123456"
                     title="This number appears on the school profile card. Leave blank to hide." />
              <span style="font-size:11px;color:var(--muted)">Office landline, bursar, or admissions number - shown publicly on the WhatsApp profile card.</span>
            </div>
          </div>
        </div>

        <!-- ── SECTION 2: Academic Profile ────────────────────────────── -->
        <div style="margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)">
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">2. Academic Profile</p>
          <div class="form-grid">
            <div class="fg">
              <label>School Type <span style="color:red">*</span></label>
              <select name="type" required>
                ${typeOptions}
              </select>
            </div>
            <div class="fg">
              <label>Gender Policy</label>
              <select name="gender">
                ${genderOptions}
              </select>
            </div>
            <div class="fg">
              <label>Boarding</label>
              <select name="boarding">
                ${boardingOptions}
              </select>
            </div>
            <div class="fg">
              <label>Grades From</label>
              <input name="gradesFrom" placeholder="e.g. ECD A" value="ECD A" />
            </div>
            <div class="fg">
              <label>Grades To</label>
              <input name="gradesTo" placeholder="e.g. Form 6" value="Form 6" />
            </div>
            <div class="fg">
              <label>Student Capacity</label>
              <input type="number" name="capacity" placeholder="e.g. 800" min="0" />
            </div>
          </div>

          <div class="fg full" style="margin-bottom:12px">
            <label>Curriculum (tick all that apply)</label>
            <div class="checkbox-grid">${curriculumChecks}</div>
          </div>
        </div>

        <!-- ── SECTION 3: Fees ─────────────────────────────────────────── -->
        <div style="margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)">
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">3. Fees (USD)</p>
          <div class="form-grid">
            <div class="fg">
              <label>Term 1 Fee ($)</label>
              <input type="number" name="feesTerm1" placeholder="e.g. 800" min="0" step="0.01" />
            </div>
            <div class="fg">
              <label>Term 2 Fee ($)</label>
              <input type="number" name="feesTerm2" placeholder="e.g. 800" min="0" step="0.01" />
            </div>
            <div class="fg">
              <label>Term 3 Fee ($)</label>
              <input type="number" name="feesTerm3" placeholder="e.g. 750" min="0" step="0.01" />
            </div>
          </div>
          <p style="font-size:12px;color:var(--muted)">Leave blank if unknown. Fee range (budget/mid/premium) is computed automatically.</p>
        </div>

        <!-- ── SECTION 4: Facilities ───────────────────────────────────── -->
        <div style="margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)">
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">4. Facilities (tick all that apply)</p>
          <div class="checkbox-grid">${facilityChecks}</div>
        </div>

        <!-- ── SECTION 5: Extramural ───────────────────────────────────── -->
        <div style="margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)">
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">5. Extramural Activities (tick all that apply)</p>
          <div class="checkbox-grid">${extramuralChecks}</div>
        </div>

        <!-- ── SECTION 6: Online Registration ─────────────────────────── -->
        <div style="margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)">
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">6. Online Application</p>
          <div class="fg full">
            <label>Online Application Link (optional)</label>
            <input name="registrationLink" placeholder="e.g. https://forms.gle/abc123 or https://stjohns.ac.zw/apply" />
            <span style="font-size:11px;color:var(--muted)">This link is sent to parents who tap "Apply Online" in WhatsApp search.</span>
          </div>
        </div>

        <!-- ── SECTION 7: Subscription & Activation ───────────────────── -->
        <div style="margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)">
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">7. Subscription & Activation</p>
          <div class="form-grid">
            <div class="fg">
              <label>Plan / Tier</label>
              <select name="tier" required>
                <option value="basic">✅ Basic - $15/month</option>
                <option value="featured">🔥 Featured - $35/month</option>
              </select>
            </div>
            <div class="fg">
              <label>Billing Cycle</label>
              <select name="billingCycle">
                <option value="monthly">Monthly</option>
                <option value="annual">Annual</option>
              </select>
            </div>
            <div class="fg">
              <label>Duration (days)</label>
              <input type="number" name="durationDays" value="30" min="1" max="365" />
            </div>
            <div class="fg">
              <label>Set Active Immediately?</label>
              <select name="setActive">
                <option value="true">✅ Yes - visible to parents now</option>
                <option value="false">⏸ No - save as inactive</option>
              </select>
            </div>
            <div class="fg">
              <label>Admissions Open?</label>
              <select name="admissionsOpen">
                <option value="true">🟢 Yes - currently accepting</option>
                <option value="false">🔴 No - closed</option>
              </select>
            </div>
            <div class="fg">
              <label>Mark as Verified?</label>
              <select name="verified">
                <option value="false">No</option>
                <option value="true">✅ Yes - show verified badge</option>
              </select>
            </div>
          </div>
        </div>

        <!-- ── SECTION 8: Admin Note ───────────────────────────────────── -->
        <div class="fg full" style="margin-bottom:20px">
          <label>Admin Note (internal only)</label>
          <textarea name="adminNote" rows="2"
            placeholder="e.g. Registered at education expo, paid cash, free trial..."></textarea>
        </div>

        <div class="form-actions">
          <button type="submit" class="btn btn-green">✅ Register School</button>
          <a href="/zq-admin/schools" class="btn btn-gray">Cancel</a>
        </div>
      </form>
    </div>
  `));
});

// ─────────────────────────────────────────────────────────────────────────────
// REGISTER NEW SCHOOL (POST handler)
// POST /zq-admin/schools/new
// ─────────────────────────────────────────────────────────────────────────────
router.post("/schools/new", requireSupplierAdmin, async (req, res) => {
  try {
    const {
      schoolName, phone, contactPhone, city, suburb, address, email, website,
      principalName, type, gender, boarding, gradesFrom, gradesTo,
      capacity, curriculum, facilities, extramuralActivities,
      feesTerm1, feesTerm2, feesTerm3,
      registrationLink, tier, billingCycle, durationDays,
      setActive, admissionsOpen, verified, adminNote
    } = req.body;

    if (!schoolName?.trim()) throw new Error("School name is required.");
    if (!phone?.trim())      throw new Error("Phone number is required.");
    if (!city?.trim())       throw new Error("City is required.");
    if (!suburb?.trim())     throw new Error("Suburb / area is required.");

    const cleanPhone = phone.trim().replace(/\s+/g, "");

    const existing = await SchoolProfile.findOne({ phone: cleanPhone });
    if (existing) {
      return res.redirect(
        `/zq-admin/schools/new?error=${encodeURIComponent(
          "A school with phone " + cleanPhone + " already exists."
        )}`
      );
    }

    const now       = new Date();
    const days      = Number(durationDays) || 30;
    const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    const isActive  = setActive === "true";

    // Parse fees
// Parse fees
    const t1 = parseFloat(feesTerm1) || 0;
    const t2 = parseFloat(feesTerm2) || t1;
    const t3 = parseFloat(feesTerm3) || t1;
    // ── Section-based fee parsing ─────────────────────────────────────────────
    const SECTIONS = ["ecd","lowerPrimary","upperPrimary","primary","olevel","alevel"];
    const feeSections = {};
    for (const sec of SECTIONS) {
      const dt1 = parseFloat(req.body["feeDay_"+sec+"_t1"]) || 0;
      const dt2 = parseFloat(req.body["feeDay_"+sec+"_t2"]) || dt1;
      const dt3 = parseFloat(req.body["feeDay_"+sec+"_t3"]) || dt1;
      const bt1 = parseFloat(req.body["feeBrd_"+sec+"_t1"]) || 0;
      const bt2 = parseFloat(req.body["feeBrd_"+sec+"_t2"]) || bt1;
      const bt3 = parseFloat(req.body["feeBrd_"+sec+"_t3"]) || bt1;
      feeSections[sec] = { day: { term1: dt1, term2: dt2, term3: dt3 }, boarding: { term1: bt1, term2: bt2, term3: bt3 } };
    }
    const admissionFeeVal = parseFloat(req.body.admissionFee) || 0;
    const levies = [];
    for (const [key, name, per] of [["levyDevelopment","Development","term"],["levySports","Sports","year"],["levyIT","IT / Computer","year"],["levyLibrary","Library","year"],["levyExam","Exam","year"]]) {
      const amt = parseFloat(req.body[key]) || 0;
      if (amt > 0) levies.push({ name, amount: amt, per, sections: [] });
    }
    const repSec = feeSections.primary?.day?.term1 > 0 ? feeSections.primary.day :
                   feeSections.olevel?.day?.term1  > 0 ? feeSections.olevel.day  :
                   feeSections.upperPrimary?.day?.term1 > 0 ? feeSections.upperPrimary.day :
                   feeSections.lowerPrimary?.day?.term1 > 0 ? feeSections.lowerPrimary.day :
                   feeSections.ecd?.day?.term1     > 0 ? feeSections.ecd.day     :
                   { term1: t1, term2: t2, term3: t3 };
    const brdSec = feeSections.olevel?.boarding?.term1 > 0 ? feeSections.olevel.boarding :
                   feeSections.primary?.boarding?.term1 > 0 ? feeSections.primary.boarding : null;
    const fees = {
      term1: repSec.term1, term2: repSec.term2 || repSec.term1, term3: repSec.term3 || repSec.term1,
      currency: "USD",
      boardingTerm1: brdSec?.term1 || 0, boardingTerm2: brdSec?.term2 || 0, boardingTerm3: brdSec?.term3 || 0,
      ecdTerm1: feeSections.ecd?.day?.term1 || 0, ecdTerm2: feeSections.ecd?.day?.term2 || 0, ecdTerm3: feeSections.ecd?.day?.term3 || 0
    };
    const feeRange = computeSchoolFeeRange(repSec.term1);

    // Normalise checkbox arrays (single value comes as string, multiple as array)
    const curriculumArr         = curriculum         ? (Array.isArray(curriculum)         ? curriculum         : [curriculum])         : [];
    const facilitiesArr         = facilities         ? (Array.isArray(facilities)         ? facilities         : [facilities])         : [];
    const extramuralArr         = extramuralActivities ? (Array.isArray(extramuralActivities) ? extramuralActivities : [extramuralActivities]) : [];

    const school = await SchoolProfile.create({
      schoolName:           schoolName.trim(),
      phone:                cleanPhone,
      contactPhone:         contactPhone?.trim() || "",
      city:                 city.trim(),
      suburb:               suburb.trim(),
      address:              address?.trim() || "",
      email:                email?.trim() || "",
      website:              website?.trim() || "",
      principalName:        principalName?.trim() || "",
      type:                 type || "combined",
      gender:               gender || "mixed",
      boarding:             boarding || "day",
      grades: {
        from: gradesFrom?.trim() || "ECD A",
        to:   gradesTo?.trim()   || "Form 6"
      },
      capacity:             Number(capacity) || 0,
      curriculum:           curriculumArr,
      feeSections,
      levies,
      admissionFee:         admissionFeeVal,
      fees,
      feeRange,
      facilities:           facilitiesArr,
      extramuralActivities: extramuralArr,
      registrationLink:     registrationLink?.trim() || "",
      admissionsOpen:       admissionsOpen === "true",
      verified:             verified === "true",
      active:               isActive,
      tier:                 tier || "basic",
      subscriptionPlan:     billingCycle || "monthly",
      subscriptionEndsAt:   expiresAt,
      adminNote: adminNote?.trim()
        ? `[Admin registered on ${now.toDateString()}] ${adminNote.trim()}`
        : `[Admin registered on ${now.toDateString()}]`
    });

    // Log a $0 subscription payment record
    await SchoolSubscriptionPayment.create({
      phone:     cleanPhone,
      schoolId:  school._id,
      tier:      tier || "basic",
      plan:      billingCycle || "monthly",
      amount:    0,
      currency:  "USD",
      reference: `ADMIN_REG_${school._id}_${Date.now()}`,
      status:    "paid",
      paidAt:    now,
      endsAt:    expiresAt
    });

    res.redirect(
      `/zq-admin/schools/${school._id}?success=${encodeURIComponent("School registered successfully!")}`
    );
  } catch (err) {
    res.redirect(
      `/zq-admin/schools/new?error=${encodeURIComponent(err.message)}`
    );
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// SPECIALISED INSTITUTIONS (culinary, driving, music, vocational, college...)
// Stored as SchoolProfile with institutionType !== "academic" + courses[].
// Light form (no grade-level fee sections). Auto-generates a smart-link slug so
// the share link works immediately. Uses the SAME SCHOOL_PLANS pricing.
// ═════════════════════════════════════════════════════════════════════════════
const SPECIALISED_CATS = INSTITUTION_CATEGORIES.filter(c => c.specialised);

function _slugifyInstitution(name = "") {
  return String(name).toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "college";
}
async function _uniqueSchoolSlug(base) {
  let slug = base, i = 1;
  // eslint-disable-next-line no-await-in-loop
  while (await SchoolProfile.findOne({ zqSlug: slug }).lean()) {
    slug = `${base}-${i++}`;
  }
  return slug;
}

// ── GET /zq-admin/institutions/new ───────────────────────────────────────────
router.get("/institutions/new", requireSupplierAdmin, (req, res) => {
  const error   = req.query.error   ? `<div class="alert red" style="margin-bottom:16px">❌ ${esc(req.query.error)}</div>` : "";
  const success = req.query.success ? `<div style="background:#dcfce7;color:#16a34a;padding:14px;border-radius:8px;margin-bottom:16px">✅ ${esc(req.query.success)}</div>` : "";

  const cityOptions = SCHOOL_CITIES.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  const catOptions  = SPECIALISED_CATS.map(c => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join("");

  // 6 blank course rows (name / fee / per / duration)
  const perOpts = ["course","term","month","week","lesson","hour","once_off"]
    .map(p => `<option value="${p}">${p}</option>`).join("");
  const courseRows = Array.from({ length: 6 }).map((_, i) => `
    <tr>
      <td><input name="course_name_${i}" placeholder="e.g. Professional Cookery Certificate" /></td>
      <td><input name="course_fee_${i}" type="number" step="0.01" placeholder="0" style="width:90px" /></td>
      <td><select name="course_per_${i}" style="width:100px">${perOpts}</select></td>
      <td><input name="course_dur_${i}" placeholder="e.g. 6 months" style="width:120px" /></td>
    </tr>`).join("");

  res.send(layout("Register College / Institution", `
    <a href="/zq-admin/schools" class="back-link">← Back to Schools</a>
    ${error}${success}
    <div class="panel" style="max-width:900px">
      <div class="panel-head">
        <h3>🎓 Register College / Academy / Training Institution</h3>
        <span style="font-size:12px;color:var(--muted)">Culinary, driving, IT, music, vocational, college… - appears under "College / Course" search</span>
      </div>
      <form method="POST" action="/zq-admin/institutions/new" class="edit-form">
        <div style="margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)">
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">1. Institution Info</p>
          <div class="form-grid">
            <div class="fg"><label>Name <span style="color:red">*</span></label>
              <input name="schoolName" placeholder="e.g. Harare Culinary Academy" required /></div>
            <div class="fg"><label>Category <span style="color:red">*</span></label>
              <select name="institutionType" required>${catOptions}</select></div>
            <div class="fg"><label>WhatsApp Phone <span style="color:red">*</span></label>
              <input name="phone" placeholder="e.g. 2637712345678" required /></div>
            <div class="fg"><label>Contact Phone (shown publicly)</label>
              <input name="contactPhone" placeholder="e.g. 0772123456" /></div>
            <div class="fg"><label>City <span style="color:red">*</span></label>
              <select name="city" required><option value="">Select city...</option>${cityOptions}<option value="Other">Other City</option></select></div>
            <div class="fg"><label>Suburb / Area</label>
              <input name="suburb" placeholder="e.g. Avondale" /></div>
            <div class="fg"><label>Physical Address</label>
              <input name="address" placeholder="e.g. 12 Fife Ave" /></div>
            <div class="fg"><label>Email</label><input name="email" type="email" /></div>
            <div class="fg"><label>Website</label><input name="website" /></div>
            <div class="fg"><label>Accreditation</label>
              <input name="accreditation" placeholder="e.g. HEXCO registered" /></div>
            <div class="fg"><label>Intake</label>
              <input name="intakeInfo" placeholder="e.g. Rolling / Jan, May, Sep" /></div>
            <div class="fg"><label>Age Range</label>
              <input name="ageRange" placeholder="e.g. 16+ / All ages" /></div>
          </div>
        </div>

        <div style="margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)">
          <p style="font-weight:700;font-size:13px;margin-bottom:8px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">2. Courses & Fees</p>
          <p style="font-size:12px;color:var(--muted);margin-bottom:10px">Leave a row blank to skip it. The cheapest course sets the budget filter.</p>
          <table style="width:100%;font-size:13px">
            <thead><tr style="text-align:left;color:var(--muted)">
              <th>Course</th><th>Fee $</th><th>Per</th><th>Duration</th></tr></thead>
            <tbody>${courseRows}</tbody>
          </table>
        </div>

        <div style="margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)">
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">3. Smart-Link Pitch (optional)</p>
          <textarea name="smartLinkPitch" rows="4" maxlength="800" style="width:100%;font-size:13px"
            placeholder="Short description sent when a student opens the institution's smart link."></textarea>
        </div>

        <div style="margin-bottom:20px">
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">4. Plan & Status</p>
          <div class="form-grid">
            <div class="fg"><label>Tier / Plan</label>
              <select name="tier"><option value="basic">Basic ($15/mo)</option><option value="featured">Featured ($35/mo)</option></select></div>
            <div class="fg"><label>Billing Cycle</label>
              <select name="billingCycle"><option value="monthly">Monthly</option><option value="annual">Annual</option></select></div>
            <div class="fg"><label>Duration (days)</label>
              <input name="durationDays" type="number" value="30" /></div>
            <div class="fg"><label>Activate now?</label>
              <select name="setActive"><option value="true">✅ Active (live)</option><option value="false">⏸ Inactive</option></select></div>
            <div class="fg"><label>Verified badge?</label>
              <select name="verified"><option value="false">No</option><option value="true">✅ Verified</option></select></div>
          </div>
        </div>

        <button type="submit" class="btn btn-green">🎓 Register Institution</button>
      </form>
    </div>
  `));
});

// ── POST /zq-admin/institutions/new ──────────────────────────────────────────
router.post("/institutions/new", requireSupplierAdmin, async (req, res) => {
  try {
    const {
      schoolName, institutionType, phone, contactPhone, city, suburb, address,
      email, website, accreditation, intakeInfo, ageRange, smartLinkPitch,
      tier, billingCycle, durationDays, setActive, verified
    } = req.body;

    if (!schoolName?.trim())       throw new Error("Institution name is required.");
    if (!phone?.trim())            throw new Error("Phone number is required.");
    if (!city?.trim())             throw new Error("City is required.");
    if (!institutionType?.trim())  throw new Error("Category is required.");

    const cleanPhone = phone.trim().replace(/\s+/g, "");
    const existing = await SchoolProfile.findOne({ phone: cleanPhone });
    if (existing) {
      return res.redirect(`/zq-admin/institutions/new?error=${encodeURIComponent("A listing with phone " + cleanPhone + " already exists.")}`);
    }

    // Collect course rows
    const courses = [];
    for (let i = 0; i < 6; i++) {
      const name = (req.body[`course_name_${i}`] || "").trim();
      if (!name) continue;
      courses.push({
        name,
        fee:      parseFloat(req.body[`course_fee_${i}`]) || 0,
        currency: "USD",
        per:      req.body[`course_per_${i}`] || "course",
        duration: (req.body[`course_dur_${i}`] || "").trim(),
        note:     ""
      });
    }

    const now       = new Date();
    const days      = Number(durationDays) || 30;
    const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    const isActive  = setActive === "true";

    // Unique smart-link slug so the share link works right away.
    const slug = await _uniqueSchoolSlug(_slugifyInstitution(schoolName));

    const school = await SchoolProfile.create({
      schoolName:      schoolName.trim(),
      phone:           cleanPhone,
      contactPhone:    contactPhone?.trim() || "",
      institutionType: institutionType.trim(),
      city:            city.trim(),
      suburb:          suburb?.trim() || "",
      address:         address?.trim() || "",
      email:           email?.trim() || "",
      website:         website?.trim() || "",
      accreditation:   accreditation?.trim() || "",
      intakeInfo:      intakeInfo?.trim() || "",
      ageRange:        ageRange?.trim() || "",
      courses,
      smartLinkPitch:  (smartLinkPitch || "").trim().slice(0, 800),
      zqSlug:          slug,
      // Non-academic: keep academic fields neutral so it never shows in school funnel.
      type:            "combined",
      curriculum:      [],
      admissionsOpen:  true,
      verified:        verified === "true",
      active:          isActive,
      tier:            tier || "basic",
      subscriptionPlan: billingCycle || "monthly",
      subscriptionEndsAt: expiresAt,
      adminNote: `[Admin registered institution (${institutionType}) on ${now.toDateString()}]`
    });

    await SchoolSubscriptionPayment.create({
      phone: cleanPhone, schoolId: school._id, tier: tier || "basic",
      plan: billingCycle || "monthly", amount: 0, currency: "USD",
      reference: `ADMIN_INST_${school._id}_${Date.now()}`,
      status: "paid", paidAt: now, endsAt: expiresAt
    });

    res.redirect(`/zq-admin/schools/${school._id}?success=${encodeURIComponent("Institution registered! Smart link: ZQ:S:" + slug)}`);
  } catch (err) {
    res.redirect(`/zq-admin/institutions/new?error=${encodeURIComponent(err.message)}`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// SCHOOL DETAIL PAGE

// ── PUBLIC FILE ROUTES - must be before /schools/:id ─────────────────────────

// ── GET /zq-admin/schools/brochure/:filename ──────────────────────────────────
// Serves the PDF directly - no login required so WhatsApp/Meta can fetch it
// and parents receive it as a native WhatsApp document
router.get("/schools/brochure/:filename", async (req, res) => {
  try {
    const bucket = getBucket();
    const files  = await bucket.find({ filename: req.params.filename }).toArray();

    if (!files || files.length === 0) {
      return res.status(404).send("File not found.");
    }

    const file = files[0];
    // Serve with correct Content-Type for both PDFs and images
    const contentType = file.metadata?.mimeType || file.contentType || "application/pdf";
    res.setHeader("Content-Type",        contentType);
    res.setHeader("Content-Disposition", `inline; filename="${file.filename}"`);
    res.setHeader("Cache-Control",       "public, max-age=86400"); // cache 24h

    const downloadStream = bucket.openDownloadStreamByName(req.params.filename);
    downloadStream.on("error", () => res.status(404).send("File not found."));
    downloadStream.pipe(res);

  } catch (err) {
    console.error("[Brochure Serve]", err.message);
    res.status(500).send("Error serving file.");
  }
});

// ── GET /zq-admin/schools/faq-attach/:filename ────────────────────────────────
// Serves FAQ attachments (PDF / image) - public so WhatsApp/Meta can fetch them.
router.get("/schools/faq-attach/:filename", async (req, res) => {
  try {
    const bucket = getFaqBucket();
    const files  = await bucket.find({ filename: req.params.filename }).toArray();

    if (!files || files.length === 0) {
      return res.status(404).send("File not found.");
    }

    const file = files[0];
    const mime = file.metadata?.mimeType || "application/octet-stream";
    res.setHeader("Content-Type",        mime);
    res.setHeader("Content-Disposition", `inline; filename="${file.filename}"`);
    res.setHeader("Cache-Control",       "public, max-age=86400");

    const downloadStream = bucket.openDownloadStreamByName(req.params.filename);
    downloadStream.on("error", () => res.status(404).send("File not found."));
    downloadStream.pipe(res);
  } catch (err) {
    console.error("[FAQ Attach Serve]", err.message);
    res.status(500).send("Error serving file.");
  }
});
// ─────────────────────────────────────────────────────────────────────────────
// ── GET /zq-admin/schools/flyer/:filename - serves the image publicly ─────────
router.get("/schools/flyer/:filename", async (req, res) => {
  try {
    const bucket = getFlyerBucket();
    const files  = await bucket.find({ filename: req.params.filename }).toArray();
    if (!files || files.length === 0) return res.status(404).send("File not found.");

    const file = files[0];
    const mime = file.metadata?.mimeType || "image/jpeg";
    res.setHeader("Content-Type",        mime);
    res.setHeader("Content-Disposition", `inline; filename="${file.filename}"`);
    res.setHeader("Cache-Control",       "public, max-age=86400");

    const downloadStream = bucket.openDownloadStreamByName(req.params.filename);
    downloadStream.on("error", () => res.status(404).send("File not found."));
    downloadStream.pipe(res);
  } catch (err) {
    console.error("[Flyer Serve]", err.message);
    res.status(500).send("Error serving file.");
  }
});


// GET /zq-admin/schools/:id
// ─────────────────────────────────────────────────────────────────────────────
router.get("/schools/:id", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const payments = await SchoolSubscriptionPayment.find({
      $or: [{ schoolId: school._id }, { phone: school.phone }]
    }).sort({ createdAt: -1 }).lean();

    const successMsg = (req.query.success || req.query.ok
      ? `<div style="background:#dcfce7;color:#16a34a;padding:14px;border-radius:8px;margin-bottom:16px">✅ ${esc(req.query.success || req.query.ok)}</div>`
      : "") + (req.query.err
      ? `<div style="background:#fee2e2;color:#991b1b;padding:14px;border-radius:8px;margin-bottom:16px">⚠️ ${esc(req.query.err)}</div>`
      : "");

    // Online applications panel (routes/schoolApplicationsAdmin.js) - "" on any error
    const appPanel = await schoolApplicationsPanel(school, esc);

    const facilitiesText = (school.facilities || [])
      .map(id => SCHOOL_FACILITIES.find(f => f.id === id)?.label || id)
      .join(" · ") || "None";

    const extramuralText = (school.extramuralActivities || [])
      .map(id => SCHOOL_EXTRAMURALACTIVITIES.find(e => e.id === id)?.label || id)
      .join(" · ") || "None";

    const curriculumText = (school.curriculum || [])
      .map(id => SCHOOL_CURRICULA.find(c => c.id === id)?.label || id.toUpperCase())
      .join(" + ") || "Not set";

    const renewDate = school.subscriptionEndsAt
      ? new Date(school.subscriptionEndsAt).toDateString()
      : "N/A";

    res.send(layout(esc(school.schoolName), `
      <a href="/zq-admin/schools" class="back-link">← Back to Schools</a>
      ${successMsg}

      <div class="two-col">
        <div class="panel">
          <div class="panel-head">
            <h3>🏫 School Profile</h3>
            <a href="/zq-admin/schools/${school._id}/edit" class="btn btn-blue btn-sm">✏️ Edit</a>
          </div>
          <dl class="detail-list">
            <dt>School Name</dt><dd><strong>${esc(school.schoolName)}</strong>${school.verified ? " ✅ Verified" : ""}</dd>
            <dt>Phone (login)</dt><dd>${esc(school.phone)}</dd>
            <dt>Contact Phone</dt><dd>${esc(school.contactPhone || "-")}</dd>
            <dt>Email</dt><dd>${esc(school.email || "-")}</dd>
            <dt>Website</dt><dd>${esc(school.website || "-")}</dd>
            <dt>Location</dt><dd>${esc(school.suburb || "")}, ${esc(school.city)}</dd>
            <dt>Address</dt><dd>${esc(school.address || "-")}</dd>
            <dt>Principal</dt><dd>${esc(school.principalName || "-")}</dd>
            <dt>Type</dt><dd>${esc(school.type || "-")}</dd>
            <dt>Gender</dt><dd>${esc(school.gender || "-")}</dd>
            <dt>Boarding</dt><dd>${esc(school.boarding || "-")}</dd>
            <dt>Grades</dt><dd>${esc(school.grades?.from || "ECD A")}- ${esc(school.grades?.to || "Form 6")}</dd>
            <dt>Curriculum</dt><dd>${esc(curriculumText)}</dd>
          ${(function() {
              const SEC_LABEL = {ecd:"ECD/Preschool",lowerPrimary:"Lower Primary",upperPrimary:"Upper Primary",primary:"Primary (Gr 1-7)",olevel:"O-Level (F1-4)",alevel:"A-Level (F5-6)"};
              const ORD = ["ecd","lowerPrimary","upperPrimary","primary","olevel","alevel"];
              const fs  = school.feeSections || {};
              let rows  = "";
              let hasAny = false;
              for (const sec of ORD) {
                const d = fs[sec]?.day;
                if (!d || (!d.term1 && !d.term2 && !d.term3)) continue;
                hasAny = true;
                rows += `<dt>${SEC_LABEL[sec]} - day</dt><dd>$${d.term1||0} / $${d.term2||0} / $${d.term3||0} <span style="color:var(--muted);font-size:11px">USD/term</span></dd>`;
                const b = fs[sec]?.boarding;
                if (b?.term1 > 0) rows += `<dt>${SEC_LABEL[sec]} - boarding</dt><dd>$${b.term1} / $${b.term2||b.term1} / $${b.term3||b.term1} <span style="color:var(--muted);font-size:11px">USD/term</span></dd>`;
              }
              // Fallback to legacy flat fees when no feeSections yet
              if (!hasAny) {
                const f = school.fees;
                if (f?.term1 > 0) {
                  rows += `<dt>Day fees</dt><dd>$${f.term1} / $${f.term2||0} / $${f.term3||0} USD/term</dd>`;
                  if (f.boardingTerm1 > 0) rows += `<dt>Boarding fees</dt><dd>$${f.boardingTerm1} / $${f.boardingTerm2||0} / $${f.boardingTerm3||0} USD/term</dd>`;
                  if (f.ecdTerm1 > 0) rows += `<dt>ECD fees</dt><dd>$${f.ecdTerm1} / $${f.ecdTerm2||0} / $${f.ecdTerm3||0} USD/term</dd>`;
                } else {
                  rows += `<dt>Fees</dt><dd style="color:var(--muted)">Not yet entered - use Edit to set fees</dd>`;
                }
              }
              const rangeColor = school.feeRange === "budget" ? "green" : school.feeRange === "premium" ? "orange" : "blue";
              if (_rangeTxt(school)) rows += `<dt>Fee estimate</dt><dd><strong>${esc(_rangeTxt(school))}</strong>${_hasExactFees(school) ? ' <span style="color:var(--muted);font-size:11px">(hidden - exact fees set)</span>' : ""}</dd>`;
              if (school.feeRange) rows += `<dt>Fee range</dt><dd><span class="badge badge-${rangeColor}">${esc(school.feeRange)}</span></dd>`;
              if ((school.levies||[]).length) rows += `<dt>Levies</dt><dd>${school.levies.map(l=>`${l.name}: $${l.amount}/${l.per.replace("_"," ")}`).join(" · ")}</dd>`;
              if (school.admissionFee > 0) rows += `<dt>Admission fee</dt><dd>$${school.admissionFee} once-off</dd>`;
              if (school.cautionMoney > 0) rows += `<dt>Caution money</dt><dd>$${school.cautionMoney} (refundable)</dd>`;
              return rows;
            })()}
            <dt>Plan</dt><dd>${badge(school.tier || "none", tierColor(school.tier))}</dd>
            <dt>Status</dt><dd>${badge(school.active ? 'Active' : 'Inactive', school.active ? 'green' : 'gray')}${(school.trialActive || school.applicationsAccess === "locked") ? " " + badge("🧪 Trial" + (school.trialEndsAt ? " until " + new Date(school.trialEndsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : ""), "orange") : ""}</dd>
            <dt>Admissions</dt><dd>${school.admissionsOpen ? "🟢 Open" : "🔴 Closed"}</dd>
            <dt>Subscription Ends</dt><dd>${renewDate}</dd>
            <dt>Rating</dt><dd>⭐ ${(school.rating || 0).toFixed(1)} (${school.reviewCount || 0} reviews)</dd>
            <dt>Views (month)</dt><dd>${school.monthlyViews || 0}</dd>
            <dt>Inquiries</dt><dd>${school.inquiries || 0}</dd>
            <dt>Registered</dt><dd>${new Date(school.createdAt).toDateString()}</dd>
            ${school.registrationLink ? `<dt>Apply Link</dt><dd><a href="${esc(school.registrationLink)}" target="_blank" class="btn-link">${esc(school.registrationLink)}</a></dd>` : ""}
            ${school.adminNote ? `<dt>Admin Note</dt><dd class="admin-note">${esc(school.adminNote)}</dd>` : ""}
          </dl>

          <div class="action-row">
            <form method="POST" action="/zq-admin/schools/${school._id}/toggle-active" style="display:inline">
              <button class="btn ${school.active ? 'btn-orange' : 'btn-green'}">
                ${school.active ? "⏸ Deactivate" : "✅ Activate"}
              </button>
            </form>
            <form method="POST" action="/zq-admin/schools/${school._id}/toggle-admissions" style="display:inline">
              <button class="btn ${school.admissionsOpen ? 'btn-gray' : 'btn-green'}">
                ${school.admissionsOpen ? "🔴 Close Admissions" : "🟢 Open Admissions"}
              </button>
            </form>
            <form method="POST" action="/zq-admin/schools/${school._id}/toggle-verified" style="display:inline">
              <button class="btn ${school.verified ? 'btn-orange' : 'btn-blue'}">
                ${school.verified ? "❌ Remove Verified" : "✅ Mark Verified"}
              </button>
            </form>
            <a href="/zq-admin/schools/${school._id}/activate" class="btn btn-green">
              🎁 Manual Activation
            </a>
            <a href="/zq-admin/schools/${school._id}/smartcard" class="btn btn-teal">
              🔗 Smart Card
            </a>
            <a href="/zq-admin/schools/${school._id}/apply-qr" class="btn btn-blue">
              📝 Apply QR &amp; Settings
            </a>
            <a href="/zq-admin/school-applications/new?school=${school._id}" class="btn btn-green">
              ➕ Add Application
            </a>
            <a href="/zq-admin/schools/${school._id}/alert-check" class="btn btn-orange">
              🔔 Alert Check
            </a>
          </div>

          <!-- ── Application Form Info ────────────────────────────────────── -->
          ${(()=>{
            const _af = school.applicationForm || {};
            const _webUrl = `https://cripfcnt.com/apply/school/${school._id}`;
            const _rawUrl = _af.rawFormUrl || school.applicationFormUrl || "";
            const _brochureUrl = _af.brochureUrl || (school.brochures?.[0]?.url) || "";
            return `
            <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:14px 18px;margin-top:16px">
              <div style="font-size:13px;font-weight:700;color:#16a34a;margin-bottom:10px">📝 Application Form Links</div>
              <div style="display:grid;grid-template-columns:1fr auto;gap:8px;align-items:center;margin-bottom:8px">
                <div>
                  <div style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.5px;margin-bottom:3px">Web Form URL (share with parents)</div>
                  <code style="font-size:12px;background:white;padding:5px 10px;border-radius:6px;border:1px solid #bbf7d0;display:block;word-break:break-all">${_webUrl}</code>
                </div>
                <a href="${_webUrl}" target="_blank" class="btn btn-sm btn-green" style="white-space:nowrap">🔗 Open</a>
              </div>
              ${_rawUrl ? `<div style="font-size:12px;color:#16a34a;margin-bottom:4px">📋 Printable form: <a href="${esc(_rawUrl)}" target="_blank" style="color:#1d4ed8">${esc(_af.rawFormName||"Application Form")}</a></div>` : `<div style="font-size:12px;color:#94a3b8">📋 No printable form set - <a href="/zq-admin/schools/${school._id}/edit" style="color:#1d4ed8">Set in Edit page</a></div>`}
              ${_brochureUrl ? `<div style="font-size:12px;color:#16a34a">📄 Brochure: <a href="${esc(_brochureUrl)}" target="_blank" style="color:#1d4ed8">${esc(_af.brochureName||school.brochures?.[0]?.label||"Brochure")}</a></div>` : ""}
              ${_af.intakeYear ? `<div style="font-size:12px;color:#64748b;margin-top:4px">📋 Intake: ${esc(_af.intakeYear)}</div>` : ""}
              ${_af.gradeOptions?.length ? `<div style="font-size:12px;color:#64748b">📚 Grades: ${esc(_af.gradeOptions.join(", "))}</div>` : ""}
            </div>`;
          })()}
        </div>

        <!-- ── Brochures panel ── -->
          <div class="panel">
            <div class="panel-head">
              <h3>&#x1F4C4; Brochures &amp; Documents</h3>
              <a href="/zq-admin/schools/${school._id}/brochures" class="btn btn-sm btn-blue">&#x270F; Manage All Files</a>
            </div>

            ${(school.brochures || []).length ? `
            <table style="margin-bottom:14px">
              <thead><tr><th>Label</th><th>URL</th><th>Added</th><th></th></tr></thead>
              <tbody>
                ${(school.brochures || []).map((b, i) => `
                <tr>
                  <td><strong>${esc(b.label)}</strong></td>
                  <td><a href="${esc(b.url)}" target="_blank" class="btn-link" style="font-size:12px">View →</a></td>
                  <td style="color:var(--muted);font-size:12px">${new Date(b.addedAt).toLocaleDateString()}</td>
                  <td>
                    <form method="POST" action="/zq-admin/schools/${school._id}/brochure/${i}/delete" style="display:inline" onsubmit="return confirm('Remove this brochure?')">
                      <button class="btn btn-sm" style="background:#fef2f2;color:#dc2626;border:1px solid #fecaca;padding:4px 10px;font-size:11px">Remove</button>
                    </form>
                  </td>
                </tr>`).join("")}
              </tbody>
            </table>` : `<p class="muted" style="font-size:13px;margin-bottom:14px">No brochures uploaded yet.</p>`}

           <a href="/zq-admin/schools/${school._id}/brochures" class="btn btn-blue btn-sm" style="display:inline-block;margin-bottom:12px">&#x270F; Manage All Files (Add / Rename / Remove)</a>
           <form method="POST" action="/zq-admin/schools/${school._id}/brochure/add" enctype="multipart/form-data" style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
              <div class="fg" style="flex:1;min-width:160px">
                <label style="font-size:11px;color:var(--muted);display:block;margin-bottom:4px">Label</label>
                <input name="label" placeholder="e.g. 2025 Prospectus" style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px" required />
              </div>
              <div class="fg" style="flex:2;min-width:240px">
                <label style="font-size:11px;color:var(--muted);display:block;margin-bottom:4px">PDF or Image (JPG/PNG/WEBP)</label>
                <input name="brochureFile" type="file" accept=".pdf,application/pdf,image/jpeg,image/png,image/webp" style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px;background:var(--surface2);color:var(--text)" required />
              </div>
              <button type="submit" class="btn btn-blue btn-sm" style="white-space:nowrap">&#x2B06; Upload</button>
            </form>
            <p style="font-size:11px;color:var(--muted);margin-top:8px">📁 PDF is stored on the server and sent directly to parents on WhatsApp - no Google Drive or data needed.</p>
            <p style="font-size:11px;color:var(--muted);margin-top:4px">⚠ Max file size: 10MB. Keep PDFs under 5MB for best WhatsApp delivery.</p>
          </div>

        <!-- ── REVIEWS (services/reviews.js) ──────────────── -->
        <div class="panel" style="border-left:4px solid #ca8a04">
          <div class="panel-head" style="margin-bottom:4px"><h3>⭐ Parent Reviews</h3>
            <a href="/zq-admin/reviews?target=${school._id}" class="btn btn-sm" style="background:#ca8a04;color:#fff">Manage reviews →</a></div>
          <p style="font-size:13px;margin:4px 0 8px">Rating: <strong>${(school.reviewCount || 0) > 0 ? Number(school.rating || 0).toFixed(1) + "/5 from " + school.reviewCount + " rating" + (school.reviewCount === 1 ? "" : "s") : "no ratings yet"}</strong></p>
          <p style="font-size:12px;color:#64748b;margin-bottom:6px">Review link - send to parents (opens WhatsApp on the school's reviews, one tap to rate):</p>
          <code style="display:block;word-break:break-all;background:#f8fafc;padding:8px 10px;border-radius:6px;font-size:11px">https://wa.me/${esc(String(process.env.WHATSAPP_BOT_NUMBER || "263771143904").replace(/\D/g, ""))}?text=${encodeURIComponent("ZQ:REVIEW:" + String(school._id))}</code>
        </div>

        ${appPanel}

        <!-- ── SMART LINK CARD ────────────────────────────── -->
        <div class="panel" style="border:2px solid #bbf7d0;background:#f0fdf4">
          <div class="panel-head" style="margin-bottom:4px">
            <h3 style="color:#16a34a">📲 WhatsApp Smart Link - What Parents See First</h3>
          </div>
          <p style="font-size:12px;color:#64748b;margin-bottom:16px;line-height:1.6">
            When a parent scans your QR code or opens your WhatsApp link they <strong>instantly receive</strong>
            everything below - no menus to tap through.
            They get: (1) your school description, (2) the full fee schedule, (3) these flyers as images,
            (4) all brochures/PDFs above as documents, then (5) three buttons: Apply, Book Tour, Ask Question.
          </p>

          <!-- School Description / Pitch -->
          <form method="POST" action="/zq-admin/schools/${school._id}/smartlink-pitch">
            <div style="margin-bottom:12px">
              <label style="font-size:13px;font-weight:700;display:block;margin-bottom:6px;color:#16a34a">
                ✏️ School Description
                <span style="font-weight:400;font-size:11px;color:#64748b"> - type or paste your school pitch here. Shown to every parent who opens your link.</span>
              </label>
              <textarea name="smartLinkPitch" rows="5"
                style="width:100%;padding:10px 12px;border:1px solid #86efac;border-radius:8px;font-size:13px;background:white;color:var(--text);line-height:1.6;resize:vertical"
                placeholder="e.g. We are a co-educational day and boarding school offering quality education from ECD to A-Level. Our 2024 O-Level pass rate was 94%. We have small class sizes, qualified teachers, a modern science lab, swimming pool, and a fully catered boarding house. Applications for 2026 Form 1 and Grade 1 are now open.">${esc(school.smartLinkPitch || school.description || "")}</textarea>
              <p style="font-size:11px;color:#64748b;margin-top:4px">
                💡 Tip: mention your exam results, key facilities, grades, and what makes your school special. Keep it under 600 characters for best readability.
              </p>
            </div>
            <button type="submit" class="btn btn-green">💾 Save Description</button>
          </form>

          <hr style="margin:20px 0;border:none;border-top:1px solid #bbf7d0">

          <!-- Smart Link Flyers (images) -->
          <p style="font-size:13px;font-weight:700;color:#16a34a;margin-bottom:6px">
            🖼️ Promotional Flyers
            <span style="font-weight:400;font-size:11px;color:#64748b"> - PNG/JPG images sent to parents as WhatsApp images when they open your link</span>
          </p>

          ${(school.smartLinkFlyers || []).length ? `
          <table style="width:100%;border-collapse:collapse;margin-bottom:14px;font-size:13px">
            <thead>
              <tr style="background:#dcfce7">
                <th style="padding:8px 10px;text-align:left;border-bottom:1px solid #bbf7d0">Label</th>
                <th style="padding:8px 10px;text-align:left;border-bottom:1px solid #bbf7d0">Preview</th>
                <th style="padding:8px 10px;border-bottom:1px solid #bbf7d0"></th>
              </tr>
            </thead>
            <tbody>
              ${(school.smartLinkFlyers || []).map((f, i) => `
              <tr>
                <td style="padding:8px 10px;border-bottom:1px solid #bbf7d0;font-weight:500">${esc(f.label || 'Flyer')}</td>
                <td style="padding:8px 10px;border-bottom:1px solid #bbf7d0">
                  <a href="${esc(f.url)}" target="_blank">
                    <img src="${esc(f.url)}" alt="${esc(f.label)}"
                         style="height:64px;border-radius:6px;object-fit:cover;border:1px solid #bbf7d0;display:block"
                         onerror="this.style.display='none'" />
                  </a>
                </td>
                <td style="padding:8px 10px;border-bottom:1px solid #bbf7d0">
                  <form method="POST" action="/zq-admin/schools/${school._id}/flyer/${i}/delete"
                        onsubmit="return confirm('Remove this flyer?')">
                    <button type="submit" class="btn btn-sm btn-red">🗑 Remove</button>
                  </form>
                </td>
              </tr>`).join('')}
            </tbody>
          </table>` : `<p style="font-size:13px;color:#64748b;margin-bottom:14px">📭 No flyers uploaded yet. Upload your enrolment flyer or open-day poster below.</p>`}

          <form method="POST" action="/zq-admin/schools/${school._id}/flyer/add"
                enctype="multipart/form-data"
                style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap">
            <div style="flex:1;min-width:180px">
              <label style="font-size:12px;display:block;margin-bottom:4px;font-weight:600;color:#16a34a">Label</label>
              <input name="label" type="text" placeholder="e.g. 2025 Enrolment Flyer"
                     style="width:100%;padding:8px 10px;border:1px solid #86efac;border-radius:6px;font-size:13px;background:white" />
            </div>
            <div style="flex:2;min-width:220px">
              <label style="font-size:12px;display:block;margin-bottom:4px;font-weight:600;color:#16a34a">Image (PNG, JPG or WEBP - max 5MB)</label>
              <input name="flyerFile" type="file" accept="image/png,image/jpeg,image/webp"
                     style="width:100%;padding:8px 10px;border:1px solid #86efac;border-radius:6px;font-size:13px;background:white" required />
            </div>
            <div>
              <button type="submit" class="btn btn-green">⬆️ Upload Flyer</button>
            </div>
          </form>
          <p style="font-size:11px;color:#64748b;margin-top:8px">
            📁 Images are stored on the server and sent to parents as WhatsApp images - no external hosting needed.
          </p>
        </div>

        <div>
          <div class="panel">
            <div class="panel-head">
              <h3>🏊 Facilities (${(school.facilities || []).length})</h3>
              <a href="/zq-admin/schools/${school._id}/edit" class="btn btn-sm btn-blue">✏️ Edit</a>
            </div>
            <p style="font-size:13px;line-height:1.8">${facilitiesText || '<em style="color:var(--muted)">None set - click Edit to add</em>'}</p>
          </div>
          <div class="panel">
            <div class="panel-head">
              <h3>🏃 Extramural (${(school.extramuralActivities || []).length})</h3>
              <a href="/zq-admin/schools/${school._id}/edit" class="btn btn-sm btn-blue">✏️ Edit</a>
            </div>
            <p style="font-size:13px;line-height:1.8">${extramuralText || '<em style="color:var(--muted)">None set - click Edit to add</em>'}</p>
          </div>
        </div>
      </div>

      <div class="panel">
        <h3>💳 Subscription Payments</h3>
        ${payments.length ? `
        <table>
         <thead><tr><th>Plan</th><th>Amount</th><th>Status</th><th>Paid</th><th>Expires</th><th>Receipt</th></tr></thead>
<tbody>
  ${payments.map(p => `
  <tr>
    <td>${esc(p.tier)} / ${esc(p.plan)}</td>
    <td>
      $${Number(p.amount || 0).toFixed(2)}
      ${p.discountPercent ? `<div style="font-size:11px;color:var(--muted)">-${Number(p.discountPercent).toFixed(2)}% discount</div>` : ""}
    </td>
    <td>${badge(p.status, p.status === 'paid' ? 'green' : 'gray')}</td>
    <td>${p.paidAt ? new Date(p.paidAt).toLocaleDateString() : "-"}</td>
    <td>${p.endsAt ? new Date(p.endsAt).toLocaleDateString() : "-"}</td>
    <td>
      ${p.receiptUrl
        ? `<a href="${esc(p.receiptUrl)}" target="_blank" class="btn-link">View Receipt</a>`
        : "-"}
    </td>
  </tr>`).join("")}
</tbody>
        </table>` : "<em class='muted'>No payments yet.</em>"}
      </div>

      <!-- ── FEES PANEL ──────────────────────────────────────────────────── -->
      <div class="panel">
        <div class="panel-head">
          <h3>💵 Fees &amp; School Charges</h3>
          <div style="display:flex;gap:8px">
            <a href="/zq-admin/schools/${school._id}/fees/add" class="btn btn-green btn-sm">➕ Add Fee</a>
            <a href="/zq-admin/schools/${school._id}/fees" class="btn btn-blue btn-sm">⚙️ Manage Fees</a>
          </div>
        </div>
        ${_feeRangeForm(school, "/zq-admin/schools/" + school._id)}
        ${(function() {
          const sf = school.schoolFees || [];
          if (!sf.length) return `<p class="muted" style="font-size:13px">No fees entered yet. <a href="/zq-admin/schools/${school._id}/fees/add" class="btn-link">Add the first fee →</a></p>`;
          return `<div style="overflow-x:auto"><table>
            <thead><tr><th>Label</th><th>Applies to</th><th>Type</th><th>Amount</th><th>Per</th><th>Note</th><th></th></tr></thead>
            <tbody>
              ${sf.map(f => `<tr>
                <td><strong>${esc(f.label)}</strong></td>
                <td><span style="font-size:12px">${esc(f.appliesTo)}</span></td>
                <td><span style="font-size:12px">${esc(f.feeType)}</span></td>
                <td><strong>$${Number(f.amount||0).toFixed(2)}</strong></td>
                <td style="font-size:12px">${esc((f.per||"term").replace("_"," "))}</td>
                <td style="font-size:12px;color:var(--muted)">${esc(f.note||"")}</td>
                <td style="white-space:nowrap">
                  <a href="/zq-admin/schools/${school._id}/fees/${esc(f.id)}/edit" class="btn btn-sm btn-blue">✏️</a>
                  <form method="POST" action="/zq-admin/schools/${school._id}/fees/${esc(f.id)}/delete" style="display:inline" onsubmit="return confirm('Delete this fee?')">
                    <button class="btn btn-sm btn-red">🗑️</button>
                  </form>
                </td>
              </tr>`).join("")}
            </tbody>
          </table></div>`;
        })()}
      </div>

      <!-- ── FAQ PREVIEW PANEL ───────────────────────────────────────────── -->
      <div class="panel">
        <div class="panel-head">
          <h3>❓ Questions &amp; Answers (Enquiry Bot)</h3>
          <div style="display:flex;gap:8px">
            <a href="/zq-admin/schools/${school._id}/faq/q/add-page" class="btn btn-green btn-sm">➕ Add Question</a>
            <a href="/zq-admin/schools/${school._id}/faq" class="btn btn-blue btn-sm">⚙️ Manage Q&amp;A</a>
          </div>
        </div>
        ${(function() {
          const items = school.faqItems || [];
          const cats  = school.faqCategories || [];
          const activeQ  = items.filter(q => q.active !== false).length;
          const hiddenQ  = items.filter(q => q.active === false).length;
          const numCats  = cats.length;

          const SYSTEM_CATS = {fees:"💵 Fees",admissions:"📝 Admissions",boarding:"🛏️ Boarding",transport:"🚌 Transport",academics:"📊 Academics",facilities:"🏊 Facilities",uniforms:"👕 Uniforms",calendar:"📆 Calendar",contact:"📞 Contact"};

          let statsHtml = `<div class="stats-grid" style="margin-bottom:14px">
            <div class="stat-card stat-blue"><div class="stat-val">${numCats}</div><div class="stat-lbl">Custom Categories</div></div>
            <div class="stat-card stat-green"><div class="stat-val">${activeQ}</div><div class="stat-lbl">Active Questions</div></div>
            <div class="stat-card stat-yellow"><div class="stat-val">${hiddenQ}</div><div class="stat-lbl">Hidden Questions</div></div>
          </div>`;

          if (!items.length) {
            return statsHtml + `<p class="muted" style="font-size:13px">No admin questions yet. Auto-generated Q&amp;A is shown to parents based on the school profile. <a href="/zq-admin/schools/${school._id}/faq" class="btn-link">Manage Q&amp;A →</a></p>`;
          }

          const preview = items.slice(0, 10);
          const tableRows = preview.map(q => {
            const catName = SYSTEM_CATS[q.categoryId] || (cats.find(c=>c.id===q.categoryId)?.name || q.categoryId);
            const attCount = (q.attachments||[]).length + (q.pdfUrl ? 1 : 0);
            return `<tr>
              <td style="font-size:12px">${esc(catName)}</td>
              <td>${esc(q.question)}</td>
              <td>${q.active !== false ? badge("Active","green") : badge("Hidden","gray")}</td>
              <td style="text-align:center">${attCount > 0 ? `📎 ${attCount}` : "-"}</td>
              <td style="white-space:nowrap">
                <a href="/zq-admin/schools/${school._id}/faq/q/${esc(q.id)}/edit" class="btn btn-sm btn-blue">✏️</a>
                <form method="POST" action="/zq-admin/schools/${school._id}/faq/q/${esc(q.id)}/delete" style="display:inline" onsubmit="return confirm('Delete this question?')">
                  <button class="btn btn-sm btn-red">🗑️</button>
                </form>
              </td>
            </tr>`;
          }).join("");

          return statsHtml + `<div style="overflow-x:auto"><table>
            <thead><tr><th>Category</th><th>Question</th><th>Status</th><th>Attachments</th><th></th></tr></thead>
            <tbody>${tableRows}</tbody>
          </table></div>
          ${items.length > 10 ? `<p style="margin-top:10px;font-size:13px"><a href="/zq-admin/schools/${school._id}/faq" class="btn-link">View all ${items.length} questions →</a></p>` : ""}`;
        })()}
      </div>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${err.message}</div>`));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// EDIT SCHOOL (GET form)
// GET /zq-admin/schools/:id/edit
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// 🔔 ALERT CHECK - GET /zq-admin/schools/:id/alert-check
// Shows exactly how this school's WhatsApp alerts go out right now: masked or
// full (trial / unpaid / paid and WHY), every number that gets them (admin
// number? inside the 24h window?), template approval, payments that count, and
// a "Send test alert" button that runs the real alert path.
// ─────────────────────────────────────────────────────────────────────────────
router.get("/schools/:id/alert-check", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");
    const L = await import("../services/schoolApplicationLeads.js");
    const fmt = d => d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" }) : "-";
    const acc = await L.schoolAppAccess(school);
    const reason = typeof L.lockReason === "function" ? await L.lockReason(school) : ((await L.isContactsLocked(school)) ? "trial" : "");
    const maskOn = typeof L.maskInactiveOn === "function" ? L.maskInactiveOn() : false;

    // Numbers that receive alerts (head office + every branch)
    const nums = new Map();
    for (const p of L.schoolNotifyPhones(school)) nums.set(p, "School");
    for (const b of (school.branches || [])) {
      for (const p of L.schoolNotifyPhones(school, b.id)) if (!nums.has(p)) nums.set(p, `Branch: ${b.name || b.id}`);
    }
    let PhoneContact = null;
    try { PhoneContact = (await import("../models/phoneContact.js")).default; } catch (_) {}
    let adminCheck = () => false;
    try { const A = await import("../services/adminActivity.js"); adminCheck = p => A.isAdminAlertPhone(p); } catch (_) {}
    const rows = [];
    for (const [p, where] of nums) {
      let last = null;
      try { last = PhoneContact ? (await PhoneContact.findOne({ phone: p }, { updatedAt: 1 }).lean())?.updatedAt : null; } catch (_) {}
      const inWin = !!last && Date.now() - new Date(last).getTime() < 23 * 3600 * 1000;
      const v = [p, "+" + p, p.startsWith("263") ? "0" + p.slice(3) : p];
      const shared = await SchoolProfile.find({ _id: { $ne: school._id }, $or: [{ phone: { $in: v } }, { notificationContacts: { $in: v } }] }, { schoolName: 1 }).limit(6).lean();
      rows.push(`<tr><td><strong>${esc(L.displayZw(p))}</strong>${adminCheck(p) ? ' <span style="background:#ede9fe;color:#5b21b6;padding:1px 6px;border-radius:6px;font-size:11px">ADMIN NUMBER</span>' : ""}</td>
        <td>${esc(where)}</td>
        <td>${inWin ? "🟢 inside 24h - gets the buttons card" : "⚪ outside 24h - gets the template"}<br><span style="color:var(--muted,#64748b);font-size:11.5px">last message ${esc(fmt(last))}</span></td>
        <td>${shared.length ? "⚠️ also on: " + shared.map(s => `<a href="/zq-admin/schools/${s._id}/alert-check">${esc(s.schoolName)}</a>`).join(", ") : "-"}</td></tr>`);
    }

    // Templates used outside the 24h window
    let tpl = "";
    try {
      const LA = await import("../services/zqLeadAlerts.js");
      const st = await LA.templateStatuses();
      const names = ["school_app_card", "school_enq_msg_card", "school_enq_card", "zq_view_alert_btn", "school_profile_view", "school_new_enquiry"];
      const map = st?.map || {};
      tpl = (st?.error ? `<div style="color:#991b1b;font-size:12.5px">Meta status check: ${esc(st.error)}</div>` : "") + names.map(n => {
        const s = map[n];
        const status = s?.status || (st?.map ? "not found" : "unknown");
        const ok = /approved/i.test(status);
        return `<span style="display:inline-block;margin:3px 6px 3px 0;padding:3px 9px;border-radius:12px;font-size:12px;background:${ok ? "#dcfce7" : "#fee2e2"};color:${ok ? "#166534" : "#991b1b"}">${esc(n)}: ${esc(status)}${s?.category ? " · " + esc(String(s.category).toLowerCase()) : ""}</span>`;
      }).join("");
      try {
        const waba = await LA.wabaId();
        const errs = typeof LA.lastTemplateErrors === "function" ? LA.lastTemplateErrors() : {};
        tpl += `<div style="font-size:12px;color:#64748b;margin-top:4px">WhatsApp account: ${esc(waba || "unknown")}</div>` +
          Object.entries(errs).map(([n, x]) => `<div style="font-size:12.5px;color:#991b1b;margin-top:4px">⚠️ Last ${esc(n)} send failed ${esc(x.at)}: ${esc(x.error)}</div>`).join("");
      } catch (_) {}
    } catch (e) { tpl = `<span style="color:#991b1b">Could not read template status: ${esc(e.message)}</span>`; }

    // Payments that count (this school only) + payments that only share the number
    const SSPm = SchoolSubscriptionPayment;
    const v0 = school.phone ? [school.phone, "+" + school.phone, String(school.phone).startsWith("263") ? "0" + String(school.phone).slice(3) : school.phone] : [];
    const pays = await SSPm.find({ $or: [{ schoolId: school._id }, ...(v0.length ? [{ phone: { $in: v0 } }] : [])] }).sort({ createdAt: -1 }).limit(15).lean();
    const payRows = pays.map(p => {
      const mine = String(p.schoolId || "") === String(school._id) || !p.schoolId;
      return `<tr><td>${esc(p.reference || "-")}</td><td>$${Number(p.amount || 0).toFixed(2)}</td><td>${esc(p.status || "-")}</td><td>${esc(fmt(p.paidAt || p.createdAt))}</td>
        <td>${mine ? "this school" : "⚠️ another school on the same number - no longer ends this trial"}</td></tr>`;
    }).join("") || `<tr><td colspan="5" style="color:#64748b">No payments.</td></tr>`;

    const lockBox = reason
      ? `<div style="background:#fef3c7;border:1px solid #fde68a;border-radius:10px;padding:14px 16px"><div style="font-size:16px;font-weight:700">🔒 MASKED - ${esc((L.LOCK_LABEL || {})[reason] || reason)}</div>
         <div style="margin-top:6px;font-size:13.5px">Parent numbers show as <strong>${esc(L.maskPhone("263789901058"))}</strong>; every view, enquiry and application carries a <strong>🔓 Activate &amp; View</strong> button that opens the $${L.UNLOCK_PRICE}/year EcoCash card. Admin alerts always show the full number.</div></div>`
      : `<div style="background:#dcfce7;border:1px solid #bbf7d0;border-radius:10px;padding:14px 16px"><div style="font-size:16px;font-weight:700">✅ FULL NUMBERS - ${esc(acc.label || acc.reason)}</div>
         <div style="margin-top:6px;font-size:13.5px">This school sees parents' full numbers.${!school.active && !maskOn ? " (Masking for unpaid schools is OFF: ZQ_SCHOOL_MASK_INACTIVE=0.)" : ""}</div></div>`;

    // Trial ended by ANOTHER school's payment on the same number (old matching rule)?
    let cutShort = null;
    try {
      if (typeof L.trialsEndedByOtherPayments === "function" && !school.trialActive && school.trialStartedAt) {
        cutShort = (await L.trialsEndedByOtherPayments(1000)).find(x => String(x.school._id) === String(school._id)) || null;
      }
    } catch (_) {}
    const cutBox = cutShort ? `<div style="background:#fee2e2;border:1px solid #fecaca;border-radius:10px;padding:14px 16px;margin-top:12px">
        <strong>⚠️ This school's trial was ended by a payment of another school on the same number</strong> (${esc(cutShort.payment.reference || "")}, $${Number(cutShort.payment.amount || 0).toFixed(2)}). That is why parents' numbers showed in full.
        <form method="POST" action="/zq-admin/schools/${school._id}/alert-restore-trial" style="margin-top:10px"><button class="btn btn-orange">🧪 Restore the trial (mask again)</button></form></div>` : "";
    const f = (k, v) => `<tr><td style="color:#64748b;width:230px">${k}</td><td><strong>${esc(v)}</strong></td></tr>`;
    const content = `
      <div style="max-width:1000px">
        <p><a href="/zq-admin/schools/${school._id}">← ${esc(school.schoolName)}</a></p>
        <h2 style="margin:6px 0 14px">🔔 Alert check - ${esc(school.schoolName)}</h2>
        ${req.query.ok ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px;white-space:pre-wrap">${esc(req.query.ok)}</div>` : ""}
        ${req.query.err ? `<div style="background:#fee2e2;color:#991b1b;padding:12px 14px;border-radius:8px;margin-bottom:14px">⚠️ ${esc(req.query.err)}</div>` : ""}
        ${lockBox}
        ${cutBox}
        <p style="margin:10px 0 0;font-size:13px"><a href="/zq-admin/zq-template-doctor"><strong>🩺 Why no buttons outside 24h? Open the template doctor →</strong></a></p>
        <p style="margin:6px 0 0;font-size:12.5px"><a href="/zq-admin/school-trial-repair">🧪 Check all schools for trials ended by another school's payment →</a></p>
        <h3 style="margin:20px 0 8px">Why</h3>
        <table class="table" style="width:100%">${[
          f("Listing active", school.active ? "yes" : "no"),
          f("Trial ticked", school.trialActive ? "yes" : "no"),
          f("Applications access", school.applicationsAccess || "auto"),
          f("Trial started / ends", `${fmt(school.trialStartedAt)} / ${school.trialEndsAt ? fmt(school.trialEndsAt) : "until you end it"}`),
          f("Subscription ends", fmt(school.subscriptionEndsAt)),
          f("Access decision", `${acc.reason} - ${acc.label}`),
          f("Mask unpaid schools", maskOn ? "on" : "off (ZQ_SCHOOL_MASK_INACTIVE=0)")
        ].join("")}</table>
        <h3 style="margin:20px 0 8px">Numbers that get this school's alerts</h3>
        <table class="table" style="width:100%"><tr><th>Number</th><th>For</th><th>WhatsApp window</th><th>Shared with</th></tr>${rows.join("") || `<tr><td colspan="4">⚠️ No numbers - add a phone or notification contact.</td></tr>`}</table>
        <h3 style="margin:20px 0 8px">Templates (outside the 24h window)</h3>
        <div>${tpl}</div>
        <h3 style="margin:20px 0 8px">Payments on this school / number</h3>
        <table class="table" style="width:100%"><tr><th>Ref</th><th>Amount</th><th>Status</th><th>When</th><th>Belongs to</th></tr>${payRows}</table>
        <h3 style="margin:22px 0 8px">Send a test alert (real alert path)</h3>
        <form method="POST" action="/zq-admin/schools/${school._id}/alert-test" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input name="parent" value="0789901058" placeholder="Parent number" style="padding:8px;border:1px solid #cbd5e1;border-radius:6px;width:170px">
          <select name="kind" style="padding:8px;border:1px solid #cbd5e1;border-radius:6px">
            <option value="view">👁 Profile view</option>
            <option value="enquiry">💬 Enquiry (creates a test enquiry lead)</option>
          </select>
          <button class="btn btn-blue">Send test</button>
        </form>
        <p style="font-size:12.5px;color:#64748b;margin-top:6px">The school's numbers get exactly what a parent would trigger; the admins get the delivery report (full number + what each number received).</p>
      </div>`;
    res.send(layout(`Alert check: ${school.schoolName}`, content));
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}?err=` + encodeURIComponent("Alert check: " + err.message));
  }
});

router.post("/schools/:id/alert-restore-trial", requireSupplierAdmin, async (req, res) => {
  const back = `/zq-admin/schools/${req.params.id}/alert-check`;
  try {
    const L = await import("../services/schoolApplicationLeads.js");
    await L.restoreTrial(req.params.id);
    res.redirect(back + "?ok=" + encodeURIComponent("🧪 Trial restored - parent numbers are masked again, with 🔓 Activate buttons."));
  } catch (err) { res.redirect(back + "?err=" + encodeURIComponent(err.message)); }
});

// 🧪 All schools whose trial a DIFFERENT school's payment ended (shared number)
// ─────────────────────────────────────────────────────────────────────────────
// 🩺 TEMPLATE DOCTOR - GET /zq-admin/zq-template-doctor
// Buttons outside the 24h window need the button templates to be APPROVED on the
// WhatsApp account that OWNS the ZimQuote bot number. This page shows every
// account your Meta token reaches, which one owns the bot number, and where each
// alert template really lives - with one tap to submit a missing one to the
// right account.
// ─────────────────────────────────────────────────────────────────────────────
router.get("/zq-template-doctor", requireSupplierAdmin, async (req, res) => {
  try {
    const LA = await import("../services/zqLeadAlerts.js");
    if (typeof LA.templateDoctor !== "function") throw new Error("services/zqLeadAlerts.js is an older version - deploy the new one.");
    const d = await LA.templateDoctor();
    const owner = d.accounts.find(a => a.owns);
    const KEY = [["school_app_card", "Applications → View Application / All Applications"], ["school_enq_msg_card", "Enquiries (message shown) → View Enquiry / All Enquiries"], ["school_enq_card", "Enquiries → View Enquiry / All Enquiries"], ["zq_view_alert_btn", "Profile views → See Visitor (Activate card)"]];
    const rows = KEY.map(([n, use]) => {
      const mine = owner?.templates?.[n];
      const elsewhere = d.accounts.filter(a => !a.owns && a.templates?.[n]).map(a => `${a.id} (${a.templates[n].status})`);
      let verdict, canSubmit = false;
      if (mine && mine.status === "APPROVED") verdict = `✅ APPROVED on the ZimQuote account · ${esc(String(mine.category || "").toLowerCase())} · ${esc(mine.language)} · buttons: ${esc(mine.buttons.join(", ") || "none")}`;
      else if (mine) verdict = `⏳ ${esc(mine.status)} on the ZimQuote account${mine.reason ? " - " + esc(mine.reason) : ""}`;
      else { verdict = `❌ NOT on the ZimQuote account${elsewhere.length ? ` - it was created on ANOTHER account: ${esc(elsewhere.join(", "))}` : ""}`; canSubmit = true; }
      return `<tr><td><strong>${esc(n)}</strong><br><span style="font-size:12px;color:#64748b">${esc(use)}</span></td><td>${verdict}</td>
        <td>${canSubmit ? `<form method="POST" action="/zq-admin/zq-template-doctor/submit"><input type="hidden" name="name" value="${esc(n)}"><button class="btn btn-orange">📤 Submit to ZimQuote account</button></form>` : ""}</td></tr>`;
    }).join("");
    const accRows = d.accounts.map(a => `<tr><td>${esc(a.id)}${a.owns ? ' <strong style="color:#166534">← owns the bot number</strong>' : ""}</td><td>${esc((a.phones || []).join(", ") || a.error || "-")}</td>
      <td>${esc(Object.keys(a.templates || {}).join(", ") || "-")}</td></tr>`).join("");
    const content = `<div style="max-width:1050px">
      <h2 style="margin:6px 0 10px">🩺 WhatsApp template doctor</h2>
      ${req.query.ok ? `<div style="background:#dcfce7;color:#166534;padding:12px;border-radius:8px;margin-bottom:12px">${esc(req.query.ok)}</div>` : ""}
      ${req.query.err ? `<div style="background:#fee2e2;color:#991b1b;padding:12px;border-radius:8px;margin-bottom:12px">⚠️ ${esc(req.query.err)}</div>` : ""}
      <p style="font-size:13.5px;color:#475569">Outside the 24-hour window WhatsApp only shows buttons through an <strong>approved template on the account that owns the bot number</strong>. A template approved on another account (for example the CRIPFCnt line) cannot be sent from ZimQuote - Meta refuses it and the school gets the old message with no button.</p>
      ${owner ? "" : `<div style="background:#fee2e2;color:#991b1b;padding:12px;border-radius:8px">⚠️ None of the accounts below owns the bot phone id ${esc(d.botPhoneId)}. Put the ZimQuote account id in .env as WHATSAPP_BUSINESS_ACCOUNT_ID and restart.</div>`}
      <h3 style="margin:16px 0 8px">Button templates</h3>
      <table class="table" style="width:100%"><tr><th>Template</th><th>Where it is</th><th></th></tr>${rows}</table>
      <h3 style="margin:18px 0 8px">WhatsApp accounts your token reaches</h3>
      <table class="table" style="width:100%"><tr><th>Account id</th><th>Phone numbers</th><th>Alert templates on it</th></tr>${accRows}</table>
      <p style="font-size:12.5px;color:#64748b;margin-top:8px">Bot phone id: ${esc(d.botPhoneId)} · .env account id: ${esc(d.envWaba || "not set")}</p>
    </div>`;
    res.send(layout("Template doctor", content));
  } catch (err) {
    res.send(layout("Template doctor", `<div style="background:#fee2e2;color:#991b1b;padding:14px;border-radius:8px">⚠️ ${esc(err.message)}</div>`));
  }
});

router.post("/zq-template-doctor/submit", requireSupplierAdmin, async (req, res) => {
  try {
    const LA = await import("../services/zqLeadAlerts.js");
    const name = String(req.body.name || "");
    const st = await LA.submitToOwner(name);
    res.redirect("/zq-admin/zq-template-doctor?ok=" + encodeURIComponent(`📤 ${name} submitted to the ZimQuote account - status: ${st}. Utility templates are usually approved within minutes to a few hours; buttons work outside 24h from then on, no restart needed.`));
  } catch (err) {
    res.redirect("/zq-admin/zq-template-doctor?err=" + encodeURIComponent(err.message));
  }
});

router.get("/school-trial-repair", requireSupplierAdmin, async (req, res) => {
  try {
    const L = await import("../services/schoolApplicationLeads.js");
    const list = typeof L.trialsEndedByOtherPayments === "function" ? await L.trialsEndedByOtherPayments(1000) : [];
    const rows = list.map(x => `<tr><td><a href="/zq-admin/schools/${x.school._id}/alert-check">${esc(x.school.schoolName)}</a></td>
      <td>${esc(L.displayZw(x.school.phone))}</td><td>${esc(x.payment.reference || "-")} · $${Number(x.payment.amount || 0).toFixed(2)}</td>
      <td>${esc(x.school.trialEndedAt ? new Date(x.school.trialEndedAt).toLocaleString("en-GB", { timeZone: "Africa/Harare" }) : "-")}</td></tr>`).join("");
    const content = `<div style="max-width:950px">
      <h2 style="margin:6px 0 10px">🧪 Trials ended by another school's payment</h2>
      ${req.query.ok ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">${esc(req.query.ok)}</div>` : ""}
      <p style="font-size:13.5px;color:#475569">These schools share a phone number with a school that paid. The old rule matched payments by phone, so that payment switched their trial off and parents' numbers showed in full. The new rule only counts a school's OWN payments. Restoring puts them back on trial (same end date, listing unchanged).</p>
      <table class="table" style="width:100%"><tr><th>School</th><th>Number</th><th>Payment that ended it</th><th>Trial ended</th></tr>
      ${rows || `<tr><td colspan="4">✅ None found.</td></tr>`}</table>
      ${list.length ? `<form method="POST" action="/zq-admin/school-trial-repair" style="margin-top:14px"><button class="btn btn-orange">🧪 Restore all ${list.length}</button></form>` : ""}
    </div>`;
    res.send(layout("Trial repair", content));
  } catch (err) {
    res.redirect("/zq-admin/schools?err=" + encodeURIComponent("Trial repair: " + err.message));
  }
});

router.post("/school-trial-repair", requireSupplierAdmin, async (req, res) => {
  try {
    const L = await import("../services/schoolApplicationLeads.js");
    const list = await L.trialsEndedByOtherPayments(1000);
    for (const x of list) await L.restoreTrial(x.school._id);
    res.redirect("/zq-admin/school-trial-repair?ok=" + encodeURIComponent(`🧪 Restored ${list.length} trial${list.length === 1 ? "" : "s"}.`));
  } catch (err) {
    res.redirect("/zq-admin/school-trial-repair?ok=" + encodeURIComponent("⚠️ " + err.message));
  }
});

router.post("/schools/:id/alert-test", requireSupplierAdmin, async (req, res) => {
  const back = `/zq-admin/schools/${req.params.id}/alert-check`;
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");
    const d = String(req.body.parent || "").replace(/\D+/g, "");
    const parentIntl = d.startsWith("0") && d.length === 10 ? "263" + d.slice(1) : d;
    if (parentIntl.length < 11) throw new Error("Type the parent number, e.g. 0771234567.");
    const parentLocal = "0" + parentIntl.slice(3);
    const SN = await import("../services/schoolNotifications.js");
    const results = req.body.kind === "enquiry"
      ? await SN.notifyAllSchoolEnquiry(school, parentIntl, "Test enquiry from ZimQuote admin - please ignore.", { event: "🧪 Test enquiry (admin)" })
      : await SN.notifyAllSchoolProfileView(school, parentLocal, { event: "🧪 Test profile view (admin)" });
    const lines = (Array.isArray(results) ? results : []).map(r =>
      `${r.phone}: ${r.ok ? "✅ " + (r.channel || "sent") : "❌ " + (r.error || "failed")}${r.shown ? " · showed " + r.shown : ""}`);
    res.redirect(back + "?ok=" + encodeURIComponent(`Test sent.\n${lines.join("\n") || "No school numbers were alerted."}`));
  } catch (err) {
    res.redirect(back + "?err=" + encodeURIComponent(err.message));
  }
});

router.get("/schools/:id/edit", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const cityOptions = SCHOOL_CITIES.map(c =>
      `<option value="${esc(c)}" ${school.city === c ? "selected" : ""}>${esc(c)}</option>`
    ).join("");

    const typeOptions = SCHOOL_TYPES.map(t =>
      `<option value="${esc(t.id)}" ${school.type === t.id ? "selected" : ""}>${esc(t.label)}</option>`
    ).join("");

    const genderOptions = SCHOOL_GENDERS.map(g =>
      `<option value="${esc(g.id)}" ${school.gender === g.id ? "selected" : ""}>${esc(g.label)}</option>`
    ).join("");

    const boardingOptions = SCHOOL_BOARDING.map(b =>
      `<option value="${esc(b.id)}" ${school.boarding === b.id ? "selected" : ""}>${esc(b.label)}</option>`
    ).join("");

    const curriculumChecks = SCHOOL_CURRICULA.map(c => `
      <label>
        <input type="checkbox" name="curriculum" value="${esc(c.id)}"
               ${(school.curriculum || []).includes(c.id) ? "checked" : ""} />
        ${esc(c.label)}
      </label>`).join("");

    const facilityChecks = SCHOOL_FACILITIES.map(f => `
      <label>
        <input type="checkbox" name="facilities" value="${esc(f.id)}"
               ${(school.facilities || []).includes(f.id) ? "checked" : ""} />
        ${esc(f.label)}
      </label>`).join("");

    const extramuralChecks = SCHOOL_EXTRAMURALACTIVITIES.map(e => `
      <label>
        <input type="checkbox" name="extramuralActivities" value="${esc(e.id)}"
               ${(school.extramuralActivities || []).includes(e.id) ? "checked" : ""} />
        ${esc(e.label)}
      </label>`).join("");

    const expiryVal = school.subscriptionEndsAt
      ? new Date(school.subscriptionEndsAt).toISOString().split("T")[0]
      : "";

    const errorMsg   = req.query.error   ? `<div class="alert red" style="margin-bottom:16px">❌ ${esc(req.query.error)}</div>` : "";
    const successMsg = req.query.success ? `<div style="background:#dcfce7;color:#16a34a;padding:14px;border-radius:8px;margin-bottom:16px">✅ ${esc(req.query.success)}</div>` : "";

    res.send(layout(`Edit: ${esc(school.schoolName)}`, `
      <a href="/zq-admin/schools/${school._id}" class="back-link">← Back to Profile</a>
      ${errorMsg}${successMsg}

      <!-- ── Shortcut buttons ─────────────────────────────────────────── -->
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:16px">
        <a href="/zq-admin/schools/${school._id}/fees" class="btn btn-blue">💵 Manage Fees</a>
        <a href="/zq-admin/schools/${school._id}/fees/add" class="btn btn-green">➕ Add Fee</a>
        <a href="/zq-admin/schools/${school._id}/faq" class="btn btn-blue">❓ Manage Q&amp;A</a>
        <a href="/zq-admin/schools/${school._id}/faq/q/add-page" class="btn btn-green">➕ Add Question</a>
      </div>

      <div class="panel" style="max-width:900px">
        <h3>✏️ Edit School: ${esc(school.schoolName)}</h3>

        <form method="POST" action="/zq-admin/schools/${school._id}/edit" class="edit-form">

          <!-- ── Basic Info ──────────────────────────────────────────── -->
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;margin-top:8px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">Basic Info</p>
          <div class="form-grid">
            <div class="fg"><label>School Name</label><input name="schoolName" value="${esc(school.schoolName)}" required /></div>
            <div class="fg"><label>Phone (login / WhatsApp)</label><input name="phone" value="${esc(school.phone)}" required /></div>
            <div class="fg"><label>Contact Phone (shown to parents)</label><input name="contactPhone" value="${esc(school.contactPhone || '')}" placeholder="e.g. 0242123456" /></div>

            <!-- ── NOTIFICATION CONTACTS ────────────────────────────────── -->
            <div class="fg" style="grid-column:1/-1">
              <label>📲 Notification Contacts
                <span style="font-weight:400;font-size:11px;color:var(--muted);text-transform:none;letter-spacing:0">
                  - Extra numbers that receive enquiry, profile view &amp; smart link alerts (outside 24hr sessions via WhatsApp template)
                </span>
              </label>
              <div id="notif-contacts-list" style="display:flex;flex-direction:column;gap:8px;margin-bottom:8px">
                ${(school.notificationContacts||[]).map((p,i)=>`
                  <div style="display:flex;gap:8px;align-items:center">
                    <input name="notifContact_${i}" value="${esc(p)}"
                           placeholder="e.g. 2637712345678"
                           style="flex:1;padding:9px 11px;border:1px solid var(--border);border-radius:7px;font-size:13px" />
                    <button type="button" onclick="this.closest('div').remove()"
                            style="padding:6px 12px;border:1px solid #dc2626;border-radius:6px;color:#dc2626;background:none;cursor:pointer;font-size:13px">✕</button>
                  </div>`).join("")}
              </div>
              <button type="button" onclick="addNotifContact()"
                      style="padding:7px 14px;border:1px solid var(--blue);border-radius:6px;color:var(--blue);background:none;cursor:pointer;font-size:13px">
                ➕ Add number
              </button>
              <input type="hidden" name="notifContactCount" id="notifContactCount" value="${(school.notificationContacts||[]).length}" />
              <span style="display:block;font-size:11px;color:var(--muted);margin-top:6px">
                These numbers receive the same WhatsApp template notifications as the primary number.
                Use international format: 2637XXXXXXXX. The primary phone above always receives notifications too.
              </span>
            </div>
            <script>
              function addNotifContact() {
                const list  = document.getElementById("notif-contacts-list");
                const count = document.getElementById("notifContactCount");
                const idx   = list.children.length;
                const div   = document.createElement("div");
                div.style = "display:flex;gap:8px;align-items:center";
                div.innerHTML = \`<input name="notifContact_\${idx}" placeholder="e.g. 2637712345678"
                  style="flex:1;padding:9px 11px;border:1px solid var(--border);border-radius:7px;font-size:13px">
                  <button type="button" onclick="this.closest('div').remove()"
                    style="padding:6px 12px;border:1px solid #dc2626;border-radius:6px;color:#dc2626;background:none;cursor:pointer;font-size:13px">✕</button>\`;
                list.appendChild(div);
                count.value = list.children.length;
              }
              // Keep count in sync before form submit
              document.querySelector("form.edit-form")?.addEventListener("submit", () => {
                const list  = document.getElementById("notif-contacts-list");
                const count = document.getElementById("notifContactCount");
                if (list && count) count.value = list.children.length;
              });
            </script>
            <div class="fg">
              <label>City</label>
              <select name="city" required>
                <option value="">Select city...</option>
                ${cityOptions}
                <option value="${esc(school.city)}" selected>${esc(school.city)}</option>
              </select>
            </div>
            <div class="fg"><label>Suburb / Area</label><input name="suburb" value="${esc(school.suburb || '')}" required /></div>
            <div class="fg"><label>Address</label><input name="address" value="${esc(school.address || '')}" /></div>
            <div class="fg"><label>Email</label><input name="email" type="email" value="${esc(school.email || '')}" /></div>
            <div class="fg"><label>Website</label><input name="website" value="${esc(school.website || '')}" /></div>
            <div class="fg"><label>Principal</label><input name="principalName" value="${esc(school.principalName || '')}" /></div>
          </div>

          <!-- ── Academic ────────────────────────────────────────────── -->
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;margin-top:20px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">Academic Profile</p>
          <div class="form-grid">
            <div class="fg"><label>School Type</label><select name="type">${typeOptions}</select></div>
            <div class="fg"><label>Gender</label><select name="gender">${genderOptions}</select></div>
            <div class="fg"><label>Boarding</label><select name="boarding">${boardingOptions}</select></div>
            <div class="fg"><label>Grades From</label><input name="gradesFrom" value="${esc(school.grades?.from || 'ECD A')}" /></div>
            <div class="fg"><label>Grades To</label><input name="gradesTo" value="${esc(school.grades?.to || 'Form 6')}" /></div>
            <div class="fg"><label>Capacity</label><input type="number" name="capacity" value="${school.capacity || 0}" min="0" /></div>
          </div>
          <div class="fg full" style="margin-bottom:14px">
            <label>Curriculum</label>
            <div class="checkbox-grid">${curriculumChecks}</div>
          </div>

          <!-- ── Fees - Zimbabwe School Structure ──────────────────── -->
          <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:12px 14px;margin:20px 0 6px">
            <div style="font-size:13px;font-weight:700;margin-bottom:6px">💵 Fee range per term - for when you don't know the exact fees</div>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
              <span>From $</span><input name="feeRangeMin" type="number" min="0" step="1" value="${school.feeRangeMin || ""}" placeholder="100" style="width:100px">
              <span>to $</span><input name="feeRangeMax" type="number" min="0" step="1" value="${school.feeRangeMax || ""}" placeholder="500" style="width:100px">
            </div>
            <p style="font-size:11px;color:#92400e;margin-top:6px">No exact fees needed. Parents see e.g. "$100-$500/term (estimate)". If you add exact fees below, those show instead. Leave both blank to remove.</p>
          </div>
          <p style="font-weight:700;font-size:13px;margin-bottom:6px;margin-top:20px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">Fee Schedule <span style="text-transform:none;font-weight:400">(optional - exact amounts)</span></p>
          <p style="font-size:12px;color:var(--muted);margin-bottom:14px">
            Add each fee as it appears on your school's fee schedule. Parents see exactly these entries in the ZimQuote chatbot - so be specific.
            You can add, edit and delete fee lines below.
          </p>

          <!-- Existing fee rows -->
          <div id="fee-rows">
            ${(function() {
              const sf = school.schoolFees || [];
              const APPLIES_OPTS = [
                {v:"nursery",l:"🌱 Nursery"},{v:"ecd_a",l:"🌱 ECD A"},{v:"ecd_b",l:"🌿 ECD B"},
                {v:"grade1_4",l:"📗 Grade 1–4"},{v:"grade5_7",l:"📗 Grade 5–7"},{v:"primary",l:"📗 Primary (Gr 1–7)"},
                {v:"form1_4",l:"📙 Form 1–4 (O-Level)"},{v:"form5_6",l:"📘 Form 5–6 (A-Level)"},
                {v:"boarding",l:"🛏️ Boarding"},{v:"transport",l:"🚌 Transport"},{v:"all",l:"🏫 School-wide"}
              ];
              const TYPE_OPTS = [
                {v:"tuition",l:"Tuition"},{v:"boarding",l:"Boarding"},{v:"transport",l:"Transport"},
                {v:"development",l:"Development levy"},{v:"sports",l:"Sports levy"},
                {v:"it",l:"IT / Computer levy"},{v:"library",l:"Library levy"},
                {v:"exam",l:"Exam fees"},{v:"registration",l:"Registration / Admission"},
                {v:"caution",l:"Caution deposit"},{v:"uniform",l:"Uniform estimate"},{v:"other",l:"Other"}
              ];
              const PER_OPTS = [{v:"term",l:"per term"},{v:"year",l:"per year"},{v:"once_off",l:"once-off"}];

              function selOpts(opts, cur) {
                return opts.map(o => `<option value="${o.v}"${cur===o.v?' selected':''}>${esc(o.l)}</option>`).join('');
              }

              // SECTION GROUPING for display
              const SECTIONS = [
                { title:"🌱 Preschool Fees", levels:["nursery","ecd_a","ecd_b"] },
                { title:"📗 Primary Fees",   levels:["grade1_4","grade5_7","primary"] },
                { title:"📙📘 Secondary Fees", levels:["form1_4","form5_6"] },
                { title:"🛏️ Boarding / Transport", levels:["boarding","transport"] },
                { title:"📋 Levies & Once-off", levels:["all","development","sports","it","library","exam","registration","caution","uniform","other"] }
              ];

              // Group rows by section.
              // Use a rendered-set to guarantee each fee renders exactly once.
              // Matching is done on f.appliesTo only to prevent a single fee from
              // appearing in two sections and producing duplicate sfPer_N fields
              // (which Mongoose would receive as "term,term" → validation error).
              const _rendered = new Set();
              let html = '';
              for (const sec of SECTIONS) {
                const secFeesFinal = sf.filter(f => {
                  const globalIdx = sf.indexOf(f);
                  if (_rendered.has(globalIdx)) return false;  // already placed
                  return sec.levels.includes(f.appliesTo);
                });
                if (!secFeesFinal.length) continue;
                secFeesFinal.forEach(f => _rendered.add(sf.indexOf(f)));

                html += `<div style="margin-bottom:12px"><p style="font-size:12px;font-weight:700;color:var(--muted);margin-bottom:6px">${esc(sec.title)}</p>`;
                secFeesFinal.forEach((f, idx) => {
                  const globalIdx = sf.indexOf(f);
                  html += `
                  <div class="form-grid" style="align-items:center;margin-bottom:6px;background:var(--bg);border-radius:8px;padding:8px">
                    <div class="fg" style="margin:0"><label style="font-size:11px">Label</label>
                      <input name="sfLabel_${globalIdx}" value="${esc(f.label)}" placeholder="e.g. ECD A Tuition" maxlength="60" /></div>
                    <div class="fg" style="margin:0"><label style="font-size:11px">Applies to</label>
                      <select name="sfApplies_${globalIdx}">${selOpts(APPLIES_OPTS,f.appliesTo)}</select></div>
                    <div class="fg" style="margin:0"><label style="font-size:11px">Fee type</label>
                      <select name="sfType_${globalIdx}">${selOpts(TYPE_OPTS,f.feeType)}</select></div>
                    <div class="fg" style="margin:0;width:90px"><label style="font-size:11px">Amount ($)</label>
                      <input type="number" name="sfAmount_${globalIdx}" value="${f.amount||0}" min="0" step="0.01" /></div>
                    <div class="fg" style="margin:0"><label style="font-size:11px">Per</label>
                      <select name="sfPer_${globalIdx}">${selOpts(PER_OPTS,f.per||'term')}</select></div>
                    <div class="fg" style="margin:0"><label style="font-size:11px">Note (optional)</label>
                      <input name="sfNote_${globalIdx}" value="${esc(f.note||'')}" placeholder="e.g. Cambridge extra" maxlength="80" /></div>
                    <div style="padding-top:18px">
                      <input type="hidden" name="sfId_${globalIdx}" value="${esc(f.id||'')}">
                      <input type="hidden" name="sfDelete_${globalIdx}" value="no" id="sfDel_${globalIdx}">
                      <button type="button" class="btn btn-sm btn-red" onclick="document.getElementById('sfDel_${globalIdx}').value='yes';this.parentElement.parentElement.style.opacity='.3'">🗑️</button>
                    </div>
                  </div>`;
                });
                html += '</div>';
              }

              // Ungrouped rows - anything not yet rendered (safety net)
              const ungrouped = sf.filter(f => !_rendered.has(sf.indexOf(f)));
              ungrouped.forEach((f) => {
                const globalIdx = sf.indexOf(f);
                html += `<div class="form-grid" style="align-items:center;margin-bottom:6px;background:var(--bg);border-radius:8px;padding:8px">
                  <div class="fg" style="margin:0"><label style="font-size:11px">Label</label><input name="sfLabel_${globalIdx}" value="${esc(f.label)}" maxlength="60" /></div>
                  <div class="fg" style="margin:0;width:90px"><label style="font-size:11px">Amount ($)</label><input type="number" name="sfAmount_${globalIdx}" value="${f.amount||0}" min="0" step="0.01" /></div>
                  <div style="padding-top:18px"><input type="hidden" name="sfId_${globalIdx}" value="${esc(f.id||'')}"><input type="hidden" name="sfDelete_${globalIdx}" value="no" id="sfDel_${globalIdx}"><button type="button" class="btn btn-sm btn-red" onclick="document.getElementById('sfDel_${globalIdx}').value='yes';this.parentElement.parentElement.style.opacity='.3'">🗑️</button></div>
                </div>`;
              });

              if (!sf.length) html = '<p style="color:var(--muted);font-size:13px;padding:8px 0">No fees added yet. Use the quick-add buttons below to get started.</p>';
              return html + `<input type="hidden" name="sfCount" value="${sf.length}">`;
            })()}
          </div>

          <!-- Quick-add fee buttons for Zimbabwe-specific levels -->
          <div style="margin:14px 0 6px">
            <p style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px">⚡ Quick-add a fee:</p>
            <div style="display:flex;flex-wrap:wrap;gap:6px">
              ${[
                {a:"nursery",t:"tuition",l:"Nursery Fee",p:"term"},
                {a:"ecd_a",  t:"tuition",l:"ECD A Fee",  p:"term"},
                {a:"ecd_b",  t:"tuition",l:"ECD B Fee",  p:"term"},
                {a:"grade1_4",t:"tuition",l:"Grade 1–4 Fee",p:"term"},
                {a:"grade5_7",t:"tuition",l:"Grade 5–7 Fee",p:"term"},
                {a:"primary", t:"tuition",l:"Primary Fee",  p:"term"},
                {a:"form1_4", t:"tuition",l:"O-Level Fee",  p:"term"},
                {a:"form5_6", t:"tuition",l:"A-Level Fee",  p:"term"},
                {a:"boarding",t:"boarding",l:"Boarding Fee", p:"term"},
                {a:"transport",t:"transport",l:"Transport Fee",p:"term"},
                {a:"all",t:"development",l:"Development Levy",p:"term"},
                {a:"all",t:"sports",l:"Sports Levy",p:"year"},
                {a:"all",t:"registration",l:"Registration Fee",p:"once_off"},
                {a:"all",t:"caution",l:"Caution Deposit",p:"once_off"},
              ].map(b =>
                `<button type="button" class="btn btn-sm btn-gray" style="font-size:11px" onclick="addFeeRow('${esc(b.l)}','${esc(b.a)}','${esc(b.t)}','${esc(b.p)}')">+ ${esc(b.l)}</button>`
              ).join('')}
            </div>
          </div>

          <!-- New fee rows appended by JS -->
          <div id="new-fee-rows"></div>
          <input type="hidden" name="sfNewCount" value="0" id="sfNewCount">

          <script>
          function addFeeRow(label, appliesTo, feeType, per) {
            var ctrEl = document.getElementById('sfNewCount');
            var n = parseInt(ctrEl.value) || 0;
            var AOPTS = [{v:'nursery',l:'Nursery'},{v:'ecd_a',l:'ECD A'},{v:'ecd_b',l:'ECD B'},{v:'grade1_4',l:'Grade 1-4'},{v:'grade5_7',l:'Grade 5-7'},{v:'primary',l:'Primary'},{v:'form1_4',l:'Form 1-4 (O-Level)'},{v:'form5_6',l:'Form 5-6 (A-Level)'},{v:'boarding',l:'Boarding'},{v:'transport',l:'Transport'},{v:'all',l:'School-wide'}];
            var TOPTS = [{v:'tuition',l:'Tuition'},{v:'boarding',l:'Boarding'},{v:'transport',l:'Transport'},{v:'development',l:'Development levy'},{v:'sports',l:'Sports levy'},{v:'it',l:'IT levy'},{v:'library',l:'Library levy'},{v:'exam',l:'Exam fees'},{v:'registration',l:'Registration'},{v:'caution',l:'Caution deposit'},{v:'uniform',l:'Uniform'},{v:'other',l:'Other'}];
            var POPTS = [{v:'term',l:'per term'},{v:'year',l:'per year'},{v:'once_off',l:'once-off'}];
            function sel(opts,cur){return opts.map(function(o){return '<option value="'+o.v+'"'+(cur===o.v?' selected':'')+'>'+o.l+'</option>';}).join('');}
            var div = document.createElement('div');
            div.className='form-grid';
            div.style.cssText='align-items:center;margin-bottom:6px;background:#dcfce7;border-radius:8px;padding:8px;border:.5px solid #16a34a';
            div.innerHTML=
              '<div class="fg" style="margin:0"><label style="font-size:11px">Label</label><input name="sfNewLabel_'+n+'" value="'+label+'" placeholder="Fee name" maxlength="60"></div>'+
              '<div class="fg" style="margin:0"><label style="font-size:11px">Applies to</label><select name="sfNewApplies_'+n+'">'+sel(AOPTS,appliesTo)+'</select></div>'+
              '<div class="fg" style="margin:0"><label style="font-size:11px">Fee type</label><select name="sfNewType_'+n+'">'+sel(TOPTS,feeType)+'</select></div>'+
              '<div class="fg" style="margin:0;width:90px"><label style="font-size:11px">Amount ($)</label><input type="number" name="sfNewAmount_'+n+'" value="0" min="0" step="0.01"></div>'+
              '<div class="fg" style="margin:0"><label style="font-size:11px">Per</label><select name="sfNewPer_'+n+'">'+sel(POPTS,per)+'</select></div>'+
              '<div class="fg" style="margin:0"><label style="font-size:11px">Note</label><input name="sfNewNote_'+n+'" placeholder="Optional note" maxlength="80"></div>'+
              '<div style="padding-top:18px"><button type="button" class="btn btn-sm btn-red" onclick="this.parentElement.parentElement.remove();var c=document.getElementById(\'sfNewCount\');c.value=parseInt(c.value)-1">X</button></div>';
            document.getElementById('new-fee-rows').appendChild(div);
            ctrEl.value = n + 1;
            var amt = div.querySelector('[name="sfNewAmount_'+n+'"]');
            if (amt) amt.focus();
          }
          </script>

          <!-- Preschool level toggles -->
          <div style="background:var(--bg);border-radius:10px;padding:14px;margin:16px 0;border:.5px solid var(--border)">
            <p style="font-size:13px;font-weight:600;margin-bottom:10px">🌱 Preschool levels offered <span style="font-weight:400;font-size:11px;color:var(--muted)">(tick each level this school offers)</span></p>
            <div style="display:flex;gap:20px;flex-wrap:wrap">
              <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
                <input type="checkbox" name="preschoolNursery" value="true" ${school.preschoolLevels?.nursery?'checked':''} style="width:16px;height:16px"> 🌱 Nursery (Baby Class, age ~3)
              </label>
              <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
                <input type="checkbox" name="preschoolEcdA" value="true" ${school.preschoolLevels?.ecd_a?'checked':''} style="width:16px;height:16px"> 🌱 ECD A (age ~4)
              </label>
              <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
                <input type="checkbox" name="preschoolEcdB" value="true" ${school.preschoolLevels?.ecd_b?'checked':''} style="width:16px;height:16px"> 🌿 ECD B (age ~5, pre-Grade 1)
              </label>
            </div>
          </div>

          <!-- Payment details -->
          <p style="font-size:13px;font-weight:600;margin:14px 0 8px">💳 Payment details <span style="font-weight:400;font-size:12px;color:var(--muted)">(shown to parents in fee answers)</span></p>
          <div class="form-grid">
            <div class="fg"><label>EcoCash number</label><input type="text" name="ecocashNumber" value="${esc(school.ecocashNumber||'')}" placeholder="e.g. 0777123456" /></div>
            <div class="fg"><label>Bank details</label><input type="text" name="bankDetails" value="${esc(school.bankDetails||'')}" placeholder="e.g. CBZ, Acc: 12345678" /></div>
          </div>
          <div class="fg" style="margin-bottom:12px">
            <label>Fee discounts / bursary info</label>
            <textarea name="feeDiscounts" rows="2" placeholder="e.g. 10% sibling discount, bursaries available">${esc(school.feeDiscounts||'')}</textarea>
          </div>
          <div class="fg" style="margin-bottom:12px">
            <label>Fee schedule PDF URL</label>
            <input type="text" name="feeSchedulePdfUrl" value="${esc(school.feeSchedulePdfUrl||'')}" placeholder="https://... (direct link to fee PDF)" />
          </div>

          <!-- ── Facilities ──────────────────────────────────────────── -->
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;margin-top:20px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">Facilities</p>
          <div class="checkbox-grid">${facilityChecks}</div>

          <!-- ── Extramural ──────────────────────────────────────────── -->
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;margin-top:20px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">Extramural Activities</p>
          <div class="checkbox-grid">${extramuralChecks}</div>

          <!-- ── Application & Settings ─────────────────────────────── -->
          <p style="font-weight:700;font-size:13px;margin-bottom:14px;margin-top:20px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">Settings</p>
          <div class="form-grid">
            <div class="fg">
              <label>Plan</label>
              <select name="tier">
                <option value="basic"    ${school.tier === "basic"    ? "selected" : ""}>Basic - $15/month</option>
                <option value="featured" ${school.tier === "featured" ? "selected" : ""}>Featured - $35/month</option>
              </select>
            </div>
            <div class="fg">
              <label>Subscription Ends</label>
              <input type="date" name="subscriptionEndsAt" value="${expiryVal}" />
            </div>
            <div class="fg">
              <label>Active</label>
              <select name="active">
                <option value="true"  ${school.active ? "selected" : ""}>✅ Yes</option>
                <option value="false" ${!school.active ? "selected" : ""}>⏸ No</option>
              </select>
            </div>
            <div class="fg">
              <label>Admissions Open</label>
              <select name="admissionsOpen">
                <option value="true"  ${school.admissionsOpen ? "selected" : ""}>🟢 Yes</option>
                <option value="false" ${!school.admissionsOpen ? "selected" : ""}>🔴 No</option>
              </select>
            </div>
            <div class="fg">
              <label>Verified</label>
              <select name="verified">
                <option value="false" ${!school.verified ? "selected" : ""}>No</option>
                <option value="true"  ${school.verified  ? "selected" : ""}>✅ Yes</option>
              </select>
            </div>
          </div>
          <div class="fg full" style="margin-bottom:14px;margin-top:10px">
            <label>Online Application Link</label>
            <input name="registrationLink" value="${esc(school.registrationLink || '')}" placeholder="https://forms.gle/..." />
          </div>
          <div class="fg full" style="margin-bottom:20px">
            <label>Admin Note (internal)</label>
            <textarea name="adminNote" rows="2">${esc(school.adminNote || "")}</textarea>
          </div>

          <!-- ── Smart Link Profile Card ──────────────────────────────── -->
          <hr style="margin:24px 0;border:none;border-top:1px solid var(--border)">
          <p style="font-weight:700;font-size:13px;margin-bottom:6px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px">
            📲 WhatsApp Smart Link - What Parents See First
          </p>
          <p style="font-size:12px;color:var(--muted);margin-bottom:14px">
            When a parent opens your school's WhatsApp link they instantly receive: your school description below,
            the full fee schedule, any flyers you upload (as images), and all brochures (as PDFs) - all sent
            automatically before they tap anything. Keep the description clear and welcoming.
          </p>
          <div class="fg" style="margin-bottom:16px">
            <label>School Description / Pitch
              <span style="font-weight:400;font-size:11px;color:var(--muted)"> - shown to parents the moment they open your link</span>
            </label>
            <textarea name="smartLinkPitch" rows="5"
              placeholder="e.g. We are a co-educational day and boarding school offering quality education from ECD to A-Level. Our 2024 O-Level pass rate was 94%. We have small class sizes, qualified and experienced teachers, a modern science lab, swimming pool, and a fully catered boarding house. Applications for 2026 Form 1 and Grade 1 are now open."
              style="font-size:13px">${esc(school.smartLinkPitch || school.description || "")}</textarea>
            <span style="font-size:11px;color:var(--muted)">Tip: mention your results, key facilities, grades offered, and what makes your school special. Max ~600 characters recommended.</span>
          </div>

          <hr style="margin:24px 0;border:none;border-top:1px solid var(--border)">
          <div class="form-grid">
            <div class="fg">
              <label>Intake Year / Label</label>
              <input name="afIntakeYear" value="${esc(school.applicationForm?.intakeYear||'')}"
                     placeholder="e.g. 2027 Form 1 Intake" />
              <span style="font-size:11px;color:var(--muted)">Shown at top of apply form</span>
            </div>
            <div class="fg">
              <label>Notify Email (receives completed applications)</label>
              <input name="afNotifyEmail" type="email"
                     value="${esc(school.applicationForm?.notifyEmail||school.email||'')}"
                     placeholder="admin@school.co.zw" />
              <span style="font-size:11px;color:var(--muted)">Sent from info@zimquote.co.zw</span>
            </div>
            <div class="fg full">
              <label>Grade Options (comma-separated - shown as tap list to parents on WhatsApp)</label>
              <input name="afGradeOptions"
                     value="${esc((school.applicationForm?.gradeOptions||[]).join(', '))}"
                     placeholder="e.g. Form 1, Form 2, Form 3, Form 4, Form 5, Form 6" />
            </div>
            <div class="fg full">
              <label>Application Form PDF URL (printable - sent to parents via WhatsApp)</label>
              <input name="afRawFormUrl"
                     value="${esc(school.applicationForm?.rawFormUrl||school.applicationFormUrl||'')}"
                     placeholder="https://..." />
              ${school.applicationForm?.rawFormUrl||school.applicationFormUrl
                ? `<span style="font-size:11px;color:#16a34a">✅ PDF set - <a href="${esc(school.applicationForm?.rawFormUrl||school.applicationFormUrl)}" target="_blank">Preview</a></span>`
                : `<span style="font-size:11px;color:var(--muted)">Paste a public URL or upload via the Brochures panel below</span>`}
            </div>
          </div>

          <div class="form-actions">
            <button type="submit" class="btn btn-blue">💾 Save Changes</button>
            <a href="/zq-admin/schools/${school._id}" class="btn btn-gray">Cancel</a>
          </div>
        </form>
      </div>

      <!-- ── BRANCHES / CAMPUSES ─ separate panel outside the main edit form ── -->
      <div class="panel" style="max-width:900px;margin-top:24px">
        <h3>🏫 Branches / Campuses</h3>
        <p style="font-size:13px;color:var(--muted);margin-bottom:16px">
          Register this school <strong>once</strong> and add its other campuses here. A branch can be a
          <strong>different level</strong> (Preschool, Primary, Secondary, Combined) and in a
          <strong>different area</strong>. When a parent opens this school's smart link or search result,
          they first pick a branch, then see that branch's level, contact, admissions and fee note.
          Enquiries go to that branch's own notification numbers (plus the school primary).
          Leave empty for a single-location school - nothing changes.
        </p>

        ${(school.branches||[]).length ? `
        <table style="width:100%;border-collapse:collapse;margin-bottom:18px;font-size:13px">
          <thead><tr style="background:var(--bg)">
            <th style="padding:9px 10px;text-align:left;border-bottom:1px solid var(--border)">Branch</th>
            <th style="padding:9px 10px;text-align:left;border-bottom:1px solid var(--border)">Level</th>
            <th style="padding:9px 10px;text-align:left;border-bottom:1px solid var(--border)">Area</th>
            <th style="padding:9px 10px;text-align:left;border-bottom:1px solid var(--border)">Contact / Alerts</th>
            <th style="padding:9px 10px;border-bottom:1px solid var(--border)"></th>
          </tr></thead>
          <tbody>
          ${(school.branches||[]).map(b=>{
            const _tl = (SCHOOL_TYPES.find(t=>t.id===b.schoolType)?.label) || "General";
            return `<tr>
              <td style="padding:9px 10px;border-bottom:1px solid var(--border);font-weight:600">${esc(b.name)}
                ${b.admissionsOpen?'<span style="color:#16a34a;font-size:11px">· 🟢 Open</span>':'<span style="color:#b91c1c;font-size:11px">· 🔴 Closed</span>'}
                ${b.active===false?'<span style="color:#b91c1c;font-size:11px"> (hidden)</span>':''}</td>
              <td style="padding:9px 10px;border-bottom:1px solid var(--border)">${esc(_tl)}</td>
              <td style="padding:9px 10px;border-bottom:1px solid var(--border)">${esc([b.suburb,b.city||school.city].filter(Boolean).join(', ')||'-')}</td>
              <td style="padding:9px 10px;border-bottom:1px solid var(--border)">
                ${b.contactPhone?esc(b.contactPhone):'<span style="color:var(--muted)">-</span>'}
                ${(b.notificationContacts&&b.notificationContacts.length)?`<br><span style="color:var(--muted);font-size:11px">🔔 ${esc(b.notificationContacts.join(', '))}</span>`:''}
                ${b.ecocashNumber?`<br><span style="color:var(--muted);font-size:11px">📲 ${esc(b.ecocashNumber)}</span>`:''}
                ${b.feeNote?`<br><span style="color:var(--muted);font-size:11px">💵 ${esc(b.feeNote)}</span>`:''}
              </td>
              <td style="padding:9px 10px;border-bottom:1px solid var(--border);text-align:right">
                <form method="POST" action="/zq-admin/schools/${esc(String(school._id))}/branches/${esc(String(b.id))}/delete" style="margin:0"
                      onsubmit="return confirm('Remove the ${esc(String(b.name).replace(/'/g,''))} branch?');">
                  <button type="submit" class="btn btn-red" style="padding:5px 10px">🗑</button>
                </form>
              </td>
            </tr>`;
          }).join("")}
          </tbody>
        </table>` : `<p style="font-size:13px;color:var(--muted);margin-bottom:16px">No extra branches yet. The main profile above is the Head Office.</p>`}

        <form method="POST" action="/zq-admin/schools/${esc(String(school._id))}/branches" style="border-top:1px dashed var(--border);padding-top:16px">
          <h4 style="margin:0 0 12px;font-size:14px">➕ Add a branch</h4>
          <div class="form-grid">
            <div class="fg">
              <label>Branch name *</label>
              <input name="name" required placeholder="e.g. Borrowdale Campus" />
            </div>
            <div class="fg">
              <label>Branch level / type</label>
              <select name="schoolType">
                <option value="">General / same as main</option>
                ${SCHOOL_TYPES.map(t=>`<option value="${esc(t.id)}">${esc(t.label)}</option>`).join("")}
              </select>
            </div>
            <div class="fg">
              <label>Suburb / area</label>
              <input name="suburb" placeholder="e.g. Borrowdale" />
            </div>
            <div class="fg">
              <label>City</label>
              <select name="city">
                <option value="">Same as main (${esc(school.city||'')})</option>
                ${SCHOOL_CITIES.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join("")}
              </select>
            </div>
            <div class="fg">
              <label>Contact phone (shown to parents)</label>
              <input name="contactPhone" placeholder="e.g. 0712345678" />
            </div>
            <div class="fg">
              <label>EcoCash number</label>
              <input name="ecocashNumber" placeholder="e.g. 0712345678" />
            </div>
            <div class="fg">
              <label>Branch email</label>
              <input name="email" type="email" placeholder="branch@school.co.zw" />
            </div>
            <div class="fg">
              <label>Admissions</label>
              <select name="admissionsOpen">
                <option value="true">🟢 Open</option>
                <option value="false">🔴 Closed</option>
              </select>
            </div>
            <div class="fg full">
              <label>Physical address</label>
              <input name="address" placeholder="Street address of this branch" />
            </div>
            <div class="fg full">
              <label>Fee note (optional - shown to parents)</label>
              <input name="feeNote" placeholder="e.g. Primary $450/term, ECD $300/term" />
            </div>
            <div class="fg full">
              <label>Branch notification numbers (comma or new-line separated, international format)</label>
              <textarea name="notificationContacts" rows="2" placeholder="2637XXXXXXXX, 2637XXXXXXXX" style="font-family:monospace"></textarea>
              <span style="font-size:11px;color:var(--muted)">These numbers get a WhatsApp alert when a parent enquires to THIS branch.</span>
            </div>
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn-blue">➕ Add branch</button>
          </div>
        </form>
      </div>

      <!-- ── SMART LINK FLYERS ─ separate panel outside the main edit form ──── -->
      <div class="panel" style="max-width:900px;margin-top:24px">
        <h3>🖼️ Smart Link Flyers</h3>
        <p style="font-size:13px;color:var(--muted);margin-bottom:16px">
          Promotional images (PNG/JPG/WEBP) sent automatically to parents as WhatsApp images
          when they open your school link. Upload your enrolment flyer, open-day poster, or
          any promotional image here.
        </p>
        ${(school.smartLinkFlyers || []).length
          ? `<table style="width:100%;border-collapse:collapse;margin-bottom:16px;font-size:13px">
              <thead>
                <tr style="background:var(--bg)">
                  <th style="padding:10px 12px;text-align:left;border-bottom:1px solid var(--border)">Label</th>
                  <th style="padding:10px 12px;text-align:left;border-bottom:1px solid var(--border)">Preview</th>
                  <th style="padding:10px 12px;border-bottom:1px solid var(--border)"></th>
                </tr>
              </thead>
              <tbody>
                ${(school.smartLinkFlyers || []).map((f, i) => `
                  <tr>
                    <td style="padding:10px 12px;border-bottom:1px solid var(--border);font-weight:500">${esc(f.label || 'Flyer')}</td>
                    <td style="padding:10px 12px;border-bottom:1px solid var(--border)">
                      <a href="${esc(f.url)}" target="_blank" title="Open full size">
                        <img src="${esc(f.url)}" alt="${esc(f.label)}"
                             style="height:60px;border-radius:6px;object-fit:cover;border:1px solid var(--border);display:block"
                             onerror="this.style.display='none'" />
                      </a>
                    </td>
                    <td style="padding:10px 12px;border-bottom:1px solid var(--border)">
                      <form method="POST" action="/zq-admin/schools/${school._id}/flyer/${i}/delete"
                            onsubmit="return confirm('Remove this flyer?')">
                        <button type="submit" class="btn btn-sm btn-red">🗑 Remove</button>
                      </form>
                    </td>
                  </tr>`).join('')}
              </tbody>
            </table>`
          : '<p style="color:var(--muted);font-size:13px;margin-bottom:16px">No flyers uploaded yet. Upload your first flyer below.</p>'}

        <form method="POST" action="/zq-admin/schools/${school._id}/flyer/add"
              enctype="multipart/form-data"
              style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap">
          <div style="flex:1;min-width:180px">
            <label style="font-size:12px;display:block;margin-bottom:4px;font-weight:600">Label</label>
            <input name="label" type="text" placeholder="e.g. 2025 Enrolment Flyer"
                   style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px;background:var(--white);color:var(--text)" />
          </div>
          <div style="flex:2;min-width:220px">
            <label style="font-size:12px;display:block;margin-bottom:4px;font-weight:600">Image (PNG, JPG or WEBP - max 5MB)</label>
            <input name="flyerFile" type="file" accept="image/png,image/jpeg,image/webp"
                   style="width:100%;padding:8px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px;background:var(--white);color:var(--text)" required />
          </div>
          <div>
            <button type="submit" class="btn btn-green">⬆️ Upload Flyer</button>
          </div>
        </form>
      </div>

    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${err.message}</div>`));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// EDIT SCHOOL (POST handler)
// POST /zq-admin/schools/:id/edit
// ─────────────────────────────────────────────────────────────────────────────
router.post("/schools/:id/edit", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");

    const {
      schoolName, phone, contactPhone, city, suburb, address, email, website,
      principalName, type, gender, boarding, gradesFrom, gradesTo,
      capacity, curriculum, facilities, extramuralActivities,
      registrationLink, tier, subscriptionEndsAt,
      active, admissionsOpen, verified, adminNote
    } = req.body;

    // ── Parse schoolFees[] from the new per-item fee form ────────────────────
    function _uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2,5); }

    const existingCount = parseInt(req.body.sfCount||"0", 10);
    const newFeeCount   = parseInt(req.body.sfNewCount||"0", 10);
    const schoolFees    = [];

    // Update/delete existing fee rows
    for (let i = 0; i < existingCount; i++) {
      if (req.body["sfDelete_"+i] === "yes") continue; // deleted
      const label = String(req.body["sfLabel_"+i]||"").trim();
      const amount = parseFloat(req.body["sfAmount_"+i]) || 0;
      if (!label && !amount) continue;
      schoolFees.push({
        id:        String(req.body["sfId_"+i]||"").trim() || _uid(),
        label:     label || "Fee",
        appliesTo: String(req.body["sfApplies_"+i]||"all").trim(),
        feeType:   String(req.body["sfType_"+i]||"tuition").trim(),
        amount,
        per:       String(req.body["sfPer_"+i]||"term").trim(),
        note:      String(req.body["sfNote_"+i]||"").trim()
      });
    }

    // Add new fee rows
    for (let i = 0; i < newFeeCount; i++) {
      const label = String(req.body["sfNewLabel_"+i]||"").trim();
      const amount = parseFloat(req.body["sfNewAmount_"+i]) || 0;
      if (!label || !amount) continue;
      schoolFees.push({
        id:        _uid(),
        label,
        appliesTo: String(req.body["sfNewApplies_"+i]||"all").trim(),
        feeType:   String(req.body["sfNewType_"+i]||"tuition").trim(),
        amount,
        per:       String(req.body["sfNewPer_"+i]||"term").trim(),
        note:      String(req.body["sfNewNote_"+i]||"").trim()
      });
    }

    // Parse preschool level toggles
    const preschoolLevels = {
      nursery: req.body.preschoolNursery === "true",
      ecd_a:   req.body.preschoolEcdA   === "true",
      ecd_b:   req.body.preschoolEcdB   === "true",
    };

    // Build legacy fields from schoolFees for backward compat
    const _tuitionAmt = (...levels) => {
      for (const lvl of levels) {
        const f = schoolFees.find(x=>x.appliesTo===lvl&&x.feeType==="tuition"&&x.amount>0);
        if (f) return f.amount;
      }
      return 0;
    };
    const primaryAmt  = _tuitionAmt("grade1_4","grade5_7","primary")||_tuitionAmt("form1_4")||0;
    const ecdAmt      = _tuitionAmt("ecd_b","ecd_a","nursery")||0;
    const boardingAmt = schoolFees.find(f=>f.feeType==="boarding"&&f.amount>0)?.amount||0;
    const repAmt      = primaryAmt||ecdAmt||_tuitionAmt("form5_6")||0;
    const admissionFeeVal = schoolFees.find(f=>f.feeType==="registration"&&f.amount>0)?.amount||parseFloat(req.body.admissionFee)||0;
    const cautionMoneyVal = schoolFees.find(f=>f.feeType==="caution"&&f.amount>0)?.amount||parseFloat(req.body.cautionMoney)||0;

    const curriculumArr = curriculum
      ? (Array.isArray(curriculum) ? curriculum : [curriculum]) : [];
    const facilitiesArr = facilities
      ? (Array.isArray(facilities) ? facilities : [facilities]) : [];
    const extramuralArr = extramuralActivities
      ? (Array.isArray(extramuralActivities) ? extramuralActivities : [extramuralActivities]) : [];

    school.schoolName           = schoolName?.trim() || school.schoolName;
    school.phone                = phone?.trim().replace(/\s+/g, "") || school.phone;
    school.contactPhone         = contactPhone?.trim() || "";
    school.city                 = city?.trim() || school.city;
    school.suburb               = suburb?.trim() || school.suburb;
    school.address              = address?.trim() || "";
    school.email                = email?.trim() || "";
    school.website              = website?.trim() || "";
    school.principalName        = principalName?.trim() || "";
    school.type                 = type || school.type;
    school.gender               = gender || school.gender;
    school.boarding             = boarding || school.boarding;
    school.grades               = { from: gradesFrom?.trim() || "ECD A", to: gradesTo?.trim() || "Form 6" };
    school.capacity             = Number(capacity) || 0;
    school.curriculum           = curriculumArr;
    // Save section-based fees
    // Save canonical schoolFees[] and preschool levels
    school.schoolFees      = schoolFees;
    school.preschoolLevels = preschoolLevels;
    school.admissionFee    = admissionFeeVal;
    school.cautionMoney    = cautionMoneyVal;

    // Sync to legacy fees fields for backward compat
    school.fees = {
      term1: primaryAmt, term2: primaryAmt, term3: primaryAmt, currency: "USD",
      boardingTerm1: boardingAmt, boardingTerm2: boardingAmt, boardingTerm3: boardingAmt,
      ecdTerm1: ecdAmt, ecdTerm2: ecdAmt, ecdTerm3: ecdAmt
    };
    if (repAmt > 0) school.feeRange = computeSchoolFeeRange(repAmt);

    // Fee range estimate (schools without exact fees)
    if (req.body.feeRangeMin !== undefined || req.body.feeRangeMax !== undefined) {
      const _r = _parseRange(req.body);
      school.feeRangeMin = _r.min;
      school.feeRangeMax = _r.max;
      if (!(repAmt > 0) && (_r.min || _r.max)) {
        school.feeRange = computeSchoolFeeRange(_r.min && _r.max ? (_r.min + _r.max) / 2 : (_r.min || _r.max));
      }
    }

    school.markModified("schoolFees");
    school.markModified("preschoolLevels");
    school.markModified("fees");
    school.facilities           = facilitiesArr;
    school.extramuralActivities = extramuralArr;
    school.registrationLink     = registrationLink?.trim() || "";
    school.ecocashNumber        = (req.body.ecocashNumber || "").trim();
    school.bankDetails          = (req.body.bankDetails || "").trim();
    school.feeDiscounts         = (req.body.feeDiscounts || "").trim();
    school.bursaryInfo          = (req.body.bursaryInfo || "").trim();
    school.feeSchedulePdfUrl    = (req.body.feeSchedulePdfUrl || "").trim();
    school.smartLinkPitch       = (req.body.smartLinkPitch || "").trim().slice(0, 800);
    school.description          = school.smartLinkPitch; // keep in sync with supplierAdmin.js field
    school.uniformEstimate      = parseFloat(req.body.uniformEstimate) || 0;
    school.tier                 = tier || school.tier;
    school.active               = active === "true";
    school.admissionsOpen       = admissionsOpen === "true";
    school.verified             = verified === "true";
    school.adminNote            = adminNote?.trim() || school.adminNote;

    if (subscriptionEndsAt) {
      school.subscriptionEndsAt = new Date(subscriptionEndsAt);
    }

    // ── Notification contacts (extra numbers for template alerts) ─────────────
    const _notifCount = parseInt(req.body.notifContactCount || "0", 10);
    const _notifRaw = [];
    for (let i = 0; i < _notifCount; i++) {
      const p = String(req.body["notifContact_" + i] || "").trim().replace(/\D+/g, "");
      // Normalize Zimbabwe numbers: 07XXXXXXXX → 2637XXXXXXXX
      const normalized = p.startsWith("0") && p.length === 10 ? "263" + p.slice(1) : p;
      if (normalized.length >= 10) _notifRaw.push(normalized);
    }
    // Always deduplicate and exclude the primary phone (it always gets notified)
    school.notificationContacts = [...new Set(_notifRaw)].filter(p => p !== school.phone.replace(/\D+/g, ""));

    // ── Application Form Settings (WhatsApp + web form config) ───────────────
    const afIntakeYear  = (req.body.afIntakeYear  || "").trim();
    const afNotifyEmail = (req.body.afNotifyEmail || "").trim();
    const afGradeOptions = (req.body.afGradeOptions || "")
      .split(",").map(s => s.trim()).filter(Boolean);
    const afRawFormUrl  = (req.body.afRawFormUrl  || "").trim();

    // Merge with existing applicationForm (keep fields not set in this form)
    const existingAf = school.applicationForm || {};
    school.applicationForm = {
      ...existingAf,
      intakeYear:   afIntakeYear   || existingAf.intakeYear   || "",
      notifyEmail:  afNotifyEmail  || existingAf.notifyEmail  || "",
      gradeOptions: afGradeOptions.length ? afGradeOptions : (existingAf.gradeOptions || []),
      rawFormUrl:   afRawFormUrl   || existingAf.rawFormUrl   || "",
    };
    school.markModified("applicationForm");
    // Also sync to top-level applicationFormUrl for backward compat
    if (afRawFormUrl) school.applicationFormUrl = afRawFormUrl;

    await school.save();

    res.redirect(
      `/zq-admin/schools/${school._id}?success=${encodeURIComponent("School updated successfully!")}`
    );
  } catch (err) {
    res.redirect(
      `/zq-admin/schools/${req.params.id}/edit?error=${encodeURIComponent(err.message)}`
    );
  }
});


// ─────────────────────────────────────────────────────────────────────────────
// STANDALONE FEES MANAGEMENT
// These routes let admin view/add/edit/delete school fees independently of the
// giant edit-school form. Every button on these pages is a real HTML form submit.
// ─────────────────────────────────────────────────────────────────────────────

// ── Shared fee form fields helper ────────────────────────────────────────────
function _feeFormFields(f = {}, title = "Add Fee") {
  const APPLIES_OPTS = [
    {v:"nursery",  l:"🌱 Nursery"},    {v:"ecd_a",   l:"🌱 ECD A"},
    {v:"ecd_b",    l:"🌿 ECD B"},      {v:"grade1_4", l:"📗 Grade 1–4"},
    {v:"grade5_7", l:"📗 Grade 5–7"},  {v:"primary",  l:"📗 Primary (Gr 1–7)"},
    {v:"form1_4",  l:"📙 Form 1–4 (O-Level)"}, {v:"form5_6", l:"📘 Form 5–6 (A-Level)"},
    {v:"boarding", l:"🛏️ Boarding"},  {v:"transport",l:"🚌 Transport"},
    {v:"all",      l:"🏫 School-wide"}
  ];
  const TYPE_OPTS = [
    {v:"tuition",     l:"Tuition"},          {v:"boarding",   l:"Boarding"},
    {v:"transport",   l:"Transport"},         {v:"development",l:"Development levy"},
    {v:"sports",      l:"Sports levy"},       {v:"it",         l:"IT / Computer levy"},
    {v:"library",     l:"Library levy"},      {v:"exam",       l:"Exam fees"},
    {v:"registration",l:"Registration / Admission"}, {v:"caution", l:"Caution deposit"},
    {v:"uniform",     l:"Uniform estimate"},  {v:"other",      l:"Other"}
  ];
  const PER_OPTS = [
    {v:"term",     l:"Per term"},
    {v:"year",     l:"Per year"},
    {v:"once_off", l:"Once-off"}
  ];
  function sel(opts, cur) {
    return opts.map(o => `<option value="${esc(o.v)}"${cur===o.v?" selected":""}>${esc(o.l)}</option>`).join("");
  }
  return `
    <div class="fg"><label>Fee label <span style="color:red">*</span></label>
      <input name="label" value="${esc(f.label||"")}" placeholder="e.g. ECD A Tuition" maxlength="60" required></div>
    <div class="fg"><label>Applies to</label>
      <select name="appliesTo">${sel(APPLIES_OPTS, f.appliesTo||"all")}</select></div>
    <div class="fg"><label>Fee type</label>
      <select name="feeType">${sel(TYPE_OPTS, f.feeType||"tuition")}</select></div>
    <div class="fg"><label>Amount (USD) <span style="color:red">*</span></label>
      <input type="number" name="amount" value="${f.amount||0}" min="0" step="0.01" required></div>
    <div class="fg"><label>Per</label>
      <select name="per">${sel(PER_OPTS, f.per||"term")}</select></div>
    <div class="fg"><label>Note (optional)</label>
      <input name="note" value="${esc(f.note||"")}" placeholder="e.g. includes Cambridge surcharge" maxlength="80"></div>`;
}

// ── GET /zq-admin/schools/:id/fees ───────────────────────────────────────────
router.get("/schools/:id/fees", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const ok  = req.query.success ? `<div style="background:#dcfce7;color:#16a34a;padding:14px;border-radius:8px;margin-bottom:16px">✅ ${esc(req.query.success)}</div>` : "";
    const err = req.query.error   ? `<div style="background:#fee2e2;color:#dc2626;padding:14px;border-radius:8px;margin-bottom:16px">❌ ${esc(req.query.error)}</div>`   : "";

    const sf = school.schoolFees || [];

    const feesTable = sf.length
      ? `<div style="overflow-x:auto"><table>
          <thead><tr><th>Label</th><th>Applies to</th><th>Type</th><th>Amount</th><th>Per</th><th>Note</th><th>Actions</th></tr></thead>
          <tbody>
            ${sf.map(f => `<tr>
              <td><strong>${esc(f.label)}</strong></td>
              <td>${esc(f.appliesTo)}</td>
              <td>${esc(f.feeType)}</td>
              <td><strong>$${Number(f.amount||0).toFixed(2)}</strong></td>
              <td>${esc((f.per||"term").replace("_"," "))}</td>
              <td style="color:var(--muted);font-size:12px">${esc(f.note||"")}</td>
              <td style="white-space:nowrap">
                <a href="/zq-admin/schools/${school._id}/fees/${esc(f.id)}/edit" class="btn btn-sm btn-blue">✏️ Edit</a>
                <form method="POST" action="/zq-admin/schools/${school._id}/fees/${esc(f.id)}/delete" style="display:inline" onsubmit="return confirm('Delete this fee?')">
                  <button class="btn btn-sm btn-red">🗑️ Delete</button>
                </form>
              </td>
            </tr>`).join("")}
          </tbody>
        </table></div>`
      : `<p style="color:var(--muted);font-size:13px">No fees entered yet.</p>`;

    res.send(layout(`Fees: ${esc(school.schoolName)}`, `
      <a href="/zq-admin/schools/${school._id}" class="back-link">← Back to ${esc(school.schoolName)}</a>
      ${ok}${err}
      <div class="panel">
        <div class="panel-head">
          <h3>💵 Fee Schedule - ${esc(school.schoolName)}</h3>
          <a href="/zq-admin/schools/${school._id}/fees/add" class="btn btn-green">➕ Add Fee</a>
        </div>
        ${_feeRangeForm(school, "/zq-admin/schools/" + school._id + "/fees")}
        <p style="font-size:13px;color:var(--muted);margin-bottom:14px">
          These fees appear exactly to parents in the ZimQuote chatbot. Be specific - include all levels your school charges.
        </p>
        ${feesTable}
      </div>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${esc(err.message)}</div>`));
  }
});

// ── POST /zq-admin/schools/:id/fee-range → save the fee estimate ($100-$500) ──
router.post("/schools/:id/fee-range", requireSupplierAdmin, async (req, res) => {
  const rtn = String(req.body.rtn || "");
  const back = rtn.startsWith("/zq-admin/schools") ? rtn : `/zq-admin/schools/${req.params.id}`;
  const sep = back.includes("?") ? "&" : "?";
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) throw new Error("School not found.");
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) throw new Error("School not found.");
    const { min, max } = _parseRange(req.body);
    const set = { feeRangeMin: min, feeRangeMax: max };
    // No exact fees → the range also sets the budget / mid / premium search filter
    if ((min || max) && !_hasExactFees(school)) {
      set.feeRange = computeSchoolFeeRange(min && max ? (min + max) / 2 : (min || max));
    }
    await SchoolProfile.updateOne({ _id: school._id }, { $set: set });
    const shown = _rangeTxt({ feeRangeMin: min, feeRangeMax: max });
    const msg = shown
      ? `${school.schoolName}: fee range saved - parents see ${shown} (estimate)${_hasExactFees(school) ? ", but exact fees are set and show instead" : ""}.`
      : `${school.schoolName}: fee range removed.`;
    // schools list uses ?ok=, school pages use ?success=
    res.redirect(back + sep + (back.split("?")[0] === "/zq-admin/schools" ? "ok=" : "success=") + encodeURIComponent(msg));
  } catch (err) {
    res.redirect(back + sep + "err=" + encodeURIComponent(err.message) + "&error=" + encodeURIComponent(err.message));
  }
});

// ── GET /zq-admin/schools/:id/fees/add ───────────────────────────────────────
router.get("/schools/:id/fees/add", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const err = req.query.error ? `<div style="background:#fee2e2;color:#dc2626;padding:14px;border-radius:8px;margin-bottom:16px">❌ ${esc(req.query.error)}</div>` : "";

    res.send(layout(`Add Fee: ${esc(school.schoolName)}`, `
      <a href="/zq-admin/schools/${school._id}/fees" class="back-link">← Back to Fees</a>
      ${err}
      <div class="panel" style="max-width:700px">
        <h3>➕ Add Fee - ${esc(school.schoolName)}</h3>
        <form method="POST" action="/zq-admin/schools/${school._id}/fees/add" class="edit-form">
          <div class="form-grid">
            ${_feeFormFields()}
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn-green">💾 Save Fee</button>
            <a href="/zq-admin/schools/${school._id}/fees" class="btn btn-gray">Cancel</a>
          </div>
        </form>
      </div>

      <!-- Quick-add common Zimbabwe fees -->
      <div class="panel" style="max-width:700px">
        <h3>⚡ Quick-fill from common Zimbabwe fees</h3>
        <div style="display:flex;flex-wrap:wrap;gap:6px">
          ${[
            {a:"nursery",  t:"tuition",     l:"Nursery Fee",      p:"term"},
            {a:"ecd_a",    t:"tuition",     l:"ECD A Fee",        p:"term"},
            {a:"ecd_b",    t:"tuition",     l:"ECD B Fee",        p:"term"},
            {a:"grade1_4", t:"tuition",     l:"Grade 1–4 Fee",    p:"term"},
            {a:"grade5_7", t:"tuition",     l:"Grade 5–7 Fee",    p:"term"},
            {a:"primary",  t:"tuition",     l:"Primary Fee",      p:"term"},
            {a:"form1_4",  t:"tuition",     l:"O-Level Fee",      p:"term"},
            {a:"form5_6",  t:"tuition",     l:"A-Level Fee",      p:"term"},
            {a:"boarding", t:"boarding",    l:"Boarding Fee",     p:"term"},
            {a:"transport",t:"transport",   l:"Transport Fee",    p:"term"},
            {a:"all",      t:"development", l:"Development Levy", p:"term"},
            {a:"all",      t:"sports",      l:"Sports Levy",      p:"year"},
            {a:"all",      t:"exam",        l:"Exam Fee",         p:"year"},
            {a:"all",      t:"registration",l:"Registration Fee", p:"once_off"},
            {a:"all",      t:"caution",     l:"Caution Deposit",  p:"once_off"},
          ].map(b => `<button type="button" class="btn btn-sm btn-gray" style="font-size:11px"
              onclick="
                document.querySelector('[name=label]').value='${esc(b.l)}';
                document.querySelector('[name=appliesTo]').value='${esc(b.a)}';
                document.querySelector('[name=feeType]').value='${esc(b.t)}';
                document.querySelector('[name=per]').value='${esc(b.p)}';
                document.querySelector('[name=amount]').focus()
              ">+ ${esc(b.l)}</button>`).join("")}
        </div>
      </div>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${esc(err.message)}</div>`));
  }
});

// ── POST /zq-admin/schools/:id/fees/add ──────────────────────────────────────
router.post("/schools/:id/fees/add", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");

    const label = String(req.body.label || "").trim();
    if (!label) return res.redirect(`/zq-admin/schools/${school._id}/fees/add?error=` + encodeURIComponent("Fee label is required."));

    const amount = parseFloat(req.body.amount) || 0;
    function _uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2,5); }

    const newFee = {
      id:        _uid(),
      label,
      appliesTo: String(req.body.appliesTo || "all").trim(),
      feeType:   String(req.body.feeType || "tuition").trim(),
      amount,
      per:       String(req.body.per || "term").trim(),
      note:      String(req.body.note || "").trim()
    };

    school.schoolFees = [...(school.schoolFees || []), newFee];
    school.markModified("schoolFees");
    await school.save();

    res.redirect(`/zq-admin/schools/${school._id}/fees?success=` + encodeURIComponent(`Fee "${label}" added.`));
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}/fees/add?error=` + encodeURIComponent(err.message));
  }
});

// ── GET /zq-admin/schools/:id/fees/:feeId/edit ───────────────────────────────
router.get("/schools/:id/fees/:feeId/edit", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const f = (school.schoolFees || []).find(x => x.id === req.params.feeId);
    if (!f) return res.redirect(`/zq-admin/schools/${school._id}/fees?error=` + encodeURIComponent("Fee not found."));

    const err = req.query.error ? `<div style="background:#fee2e2;color:#dc2626;padding:14px;border-radius:8px;margin-bottom:16px">❌ ${esc(req.query.error)}</div>` : "";

    res.send(layout(`Edit Fee: ${esc(school.schoolName)}`, `
      <a href="/zq-admin/schools/${school._id}/fees" class="back-link">← Back to Fees</a>
      ${err}
      <div class="panel" style="max-width:700px">
        <h3>✏️ Edit Fee - ${esc(school.schoolName)}</h3>
        <form method="POST" action="/zq-admin/schools/${school._id}/fees/${esc(f.id)}/edit" class="edit-form">
          <div class="form-grid">
            ${_feeFormFields(f)}
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn-green">💾 Save Changes</button>
            <a href="/zq-admin/schools/${school._id}/fees" class="btn btn-gray">Cancel</a>
          </div>
        </form>
      </div>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${esc(err.message)}</div>`));
  }
});

// ── POST /zq-admin/schools/:id/fees/:feeId/edit ──────────────────────────────
router.post("/schools/:id/fees/:feeId/edit", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");

    const f = (school.schoolFees || []).find(x => x.id === req.params.feeId);
    if (!f) return res.redirect(`/zq-admin/schools/${school._id}/fees?error=` + encodeURIComponent("Fee not found."));

    const label = String(req.body.label || "").trim();
    if (!label) return res.redirect(`/zq-admin/schools/${school._id}/fees/${req.params.feeId}/edit?error=` + encodeURIComponent("Fee label is required."));

    f.label     = label;
    f.appliesTo = String(req.body.appliesTo || f.appliesTo).trim();
    f.feeType   = String(req.body.feeType   || f.feeType).trim();
    f.amount    = parseFloat(req.body.amount) || 0;
    f.per       = String(req.body.per || f.per).trim();
    f.note      = String(req.body.note || "").trim();

    school.markModified("schoolFees");
    await school.save();

    res.redirect(`/zq-admin/schools/${school._id}/fees?success=` + encodeURIComponent(`Fee "${label}" updated.`));
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}/fees/${req.params.feeId}/edit?error=` + encodeURIComponent(err.message));
  }
});

// ── POST /zq-admin/schools/:id/fees/:feeId/delete ────────────────────────────
router.post("/schools/:id/fees/:feeId/delete", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");

    const before = (school.schoolFees || []).length;
    school.schoolFees = (school.schoolFees || []).filter(x => x.id !== req.params.feeId);
    school.markModified("schoolFees");
    await school.save();

    const deleted = before > school.schoolFees.length;
    res.redirect(`/zq-admin/schools/${school._id}/fees?success=` + encodeURIComponent(deleted ? "Fee deleted." : "Fee not found."));
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}/fees?error=` + encodeURIComponent(err.message));
  }
});


// ─────────────────────────────────────────────────────────────────────────────
// POST /zq-admin/schools/:id/smartlink-pitch
// Saves the school description / pitch text for the WhatsApp smart link.
router.post("/schools/:id/smartlink-pitch", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");
    const pitch = (req.body.smartLinkPitch || "").trim().slice(0, 800);
    // Save to both fields:
    // - smartLinkPitch: read by schoolFAQ.js smart card (new field)
    // - description:    read by supplierAdmin.js inline edit form (existing field)
    // Keeping them in sync means whichever form the admin uses, the description always shows.
    school.smartLinkPitch = pitch;
    school.description    = pitch;
    school.markModified("smartLinkPitch");
    school.markModified("description");
    await school.save();
    res.redirect(`/zq-admin/schools/${req.params.id}?success=` +
      encodeURIComponent("School description saved. Parents will see it the next time they open your WhatsApp link."));
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}?error=${encodeURIComponent(err.message)}`);
  }
});

// ADD BROCHURE
// POST /zq-admin/schools/:id/brochure/add
// ─────────────────────────────────────────────────────────────────────────────
router.post("/schools/:id/brochure/add",
  requireSupplierAdmin,
  brochureUpload.single("brochureFile"),
  async (req, res) => {
    try {
      const school = await SchoolProfile.findById(req.params.id);
      if (!school) return res.redirect("/zq-admin/schools");

      if (!req.file) throw new Error("Please select a PDF or image file (JPG, PNG, WEBP) to upload.");

      const label    = (req.body.label?.trim()) || "School Brochure";
      const mime     = req.file.mimetype;
      const isImage  = ["image/jpeg","image/png","image/webp"].includes(mime);
      const ext      = isImage ? (mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg") : "pdf";
      const filename = `${school._id}_${Date.now()}.${ext}`;
      const bucket   = getBucket();

      // ── Stream the buffer into GridFS ─────────────────────────────────────
      await new Promise((resolve, reject) => {
        const uploadStream = bucket.openUploadStream(filename, {
          contentType: mime,
          metadata: {
            schoolId:   school._id.toString(),
            schoolName: school.schoolName,
            label,
            isImage
          }
        });
        uploadStream.on("finish", resolve);
        uploadStream.on("error",  reject);
        uploadStream.end(req.file.buffer);
      });

      // ── Build the serving URL ─────────────────────────────────────────────
      // This URL is served by the GET route below - publicly accessible
      const baseUrl  = process.env.APP_BASE_URL || `https://${req.headers.host}`;
      const fileUrl  = `${baseUrl}/zq-admin/schools/brochure/${filename}`;

      school.brochures = school.brochures || [];
      school.brochures.push({ label, url: fileUrl, addedAt: new Date(), isImage, mimeType: mime });
      await school.save();

      const sizeMB = (req.file.size / 1024 / 1024).toFixed(2);
      const typeLabel = isImage ? "Image" : "PDF";
      res.redirect(`/zq-admin/schools/${req.params.id}/brochures?success=` +
        encodeURIComponent(`"${label}" ${typeLabel} uploaded (${sizeMB} MB). Parents will receive it when they open your link.`));

    } catch (err) {
      res.redirect(`/zq-admin/schools/${req.params.id}/brochures?error=${encodeURIComponent(err.message)}`);
    }
  }
);




// DELETE BROCHURE
// POST /zq-admin/schools/:id/brochure/:index/delete
// ─────────────────────────────────────────────────────────────────────────────
router.post("/schools/:id/brochure/:index/delete", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");

    const idx = parseInt(req.params.index);
    if (!isNaN(idx) && school.brochures?.[idx]) {
      const brochure = school.brochures[idx];

      // ── Also delete from GridFS if it's a self-hosted file ────────────────
      try {
        const urlParts = brochure.url.split("/brochure/");
        if (urlParts.length > 1) {
          const filename = urlParts[1];
          const bucket   = getBucket();
          const files    = await bucket.find({ filename }).toArray();
          if (files.length > 0) {
            await bucket.delete(files[0]._id);
          }
        }
      } catch (gfsErr) {
        console.error("[Brochure GFS Delete]", gfsErr.message);
        // Don't block - still remove from DB even if GFS delete fails
      }

      school.brochures.splice(idx, 1);
      await school.save();
    }
    res.redirect(`/zq-admin/schools/${req.params.id}?success=${encodeURIComponent("Brochure removed.")}`);
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}?error=${encodeURIComponent(err.message)}`);
  }
});

// -----------------------------------------------------------------------------
// EDIT BROCHURE LABEL
// POST /zq-admin/schools/:id/brochure/:index/edit
// -----------------------------------------------------------------------------
router.post("/schools/:id/brochure/:index/edit", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");
    const idx = parseInt(req.params.index);
    if (!isNaN(idx) && school.brochures?.[idx]) {
      const newLabel = (req.body.label || "").trim();
      if (newLabel) school.brochures[idx].label = newLabel;
      school.markModified("brochures");
      await school.save();
    }
    res.redirect(`/zq-admin/schools/${req.params.id}/brochures?success=${encodeURIComponent("Label updated.")}`);
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}/brochures?error=${encodeURIComponent(err.message)}`);
  }
});

// -----------------------------------------------------------------------------
// BROCHURES MANAGEMENT PAGE
// GET /zq-admin/schools/:id/brochures
// Full list: add, rename, view/preview, delete. PDFs and images both supported.
// Linked from the school profile panel and apply-qr page.
// -----------------------------------------------------------------------------
router.get("/schools/:id/brochures", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const ok  = req.query.success ? `<div style="background:#dcfce7;color:#16a34a;padding:14px;border-radius:8px;margin-bottom:16px">&#x2705; ${esc(req.query.success)}</div>` : "";
    const err = req.query.error   ? `<div style="background:#fee2e2;color:#dc2626;padding:14px;border-radius:8px;margin-bottom:16px">&#x274c; ${esc(req.query.error)}</div>`   : "";

    const brochures = school.brochures || [];

    const rows = brochures.length ? brochures.map((b, i) => {
      const isImg = b.isImage || /\.(jpg|jpeg|png|webp)$/i.test(b.url);
      const typeTag = isImg
        ? `<span style="background:#eff6ff;color:#1d4ed8;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600">IMAGE</span>`
        : `<span style="background:#fef3c7;color:#92400e;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600">PDF</span>`;
      const preview = isImg
        ? `<a href="${esc(b.url)}" target="_blank"><img src="${esc(b.url)}" style="height:56px;border-radius:6px;border:1px solid var(--border);object-fit:cover;display:block" onerror="this.style.display='none'" /></a>`
        : `<a href="${esc(b.url)}" target="_blank" style="font-size:12px;color:#1d4ed8;white-space:nowrap">&#x1F4C4; View PDF</a>`;
      const added = b.addedAt ? new Date(b.addedAt).toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric"}) : "";
      return `
      <tr style="border-bottom:1px solid var(--border)">
        <td style="padding:12px 10px">${typeTag}</td>
        <td style="padding:12px 10px;font-weight:600">${esc(b.label)}</td>
        <td style="padding:12px 10px">${preview}</td>
        <td style="padding:12px 10px;color:var(--muted);font-size:12px">${added}</td>
        <td style="padding:12px 10px">
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <a href="${esc(b.url)}" target="_blank" class="btn btn-sm btn-blue">View</a>
            <button type="button" class="btn btn-sm"
              onclick="var f=document.getElementById('edit-form-${i}');f.style.display=f.style.display==='none'?'block':'none'">
              &#x270F; Rename
            </button>
            <form method="POST" action="/zq-admin/schools/${school._id}/brochure/${i}/delete"
                  style="display:inline" onsubmit="return confirm('Remove this file?')">
              <button class="btn btn-sm" style="background:#fef2f2;color:#dc2626;border:1px solid #fecaca">&#x1F5D1; Remove</button>
            </form>
          </div>
          <form id="edit-form-${i}" method="POST" action="/zq-admin/schools/${school._id}/brochure/${i}/edit"
                style="display:none;margin-top:8px">
            <div style="display:flex;gap:6px;align-items:center">
              <input name="label" value="${esc(b.label)}"
                     style="flex:1;padding:6px 10px;border:1px solid var(--border);border-radius:6px;font-size:13px" required />
              <button type="submit" class="btn btn-sm btn-green">Save</button>
              <button type="button" class="btn btn-sm"
                onclick="document.getElementById('edit-form-${i}').style.display='none'">Cancel</button>
            </div>
          </form>
        </td>
      </tr>`;
    }).join("") : `<tr><td colspan="5" style="padding:24px;text-align:center;color:var(--muted)">No brochures, documents, or pictures uploaded yet.</td></tr>`;

    res.send(layout(`Brochures &amp; Documents: ${esc(school.schoolName)}`, `
      <a href="/zq-admin/schools/${school._id}" class="back-link">&#x2190; Back to ${esc(school.schoolName)}</a>
      ${ok}${err}

      <div class="panel">
        <div class="panel-head">
          <h3>&#x1F4C4; Brochures, Documents &amp; Pictures (${brochures.length})</h3>
          <a href="/zq-admin/schools/${school._id}/apply-qr" class="btn btn-sm btn-blue">&#x1F4DD; Apply QR Settings</a>
        </div>
        <p style="font-size:13px;color:var(--muted);margin-bottom:20px;line-height:1.6">
          All files uploaded here are sent directly to parents on WhatsApp when they open your school link.
          <strong>PDFs</strong> are sent as downloadable documents parents can open and save.
          <strong>Images</strong> (JPG/PNG/WEBP) are sent as WhatsApp photos displayed inline.
          All files are stored on the ZimQuote server - no Google Drive or external hosting needed.
        </p>

        <div style="overflow-x:auto;margin-bottom:28px">
          <table style="width:100%;border-collapse:collapse;font-size:13px">
            <thead>
              <tr style="background:var(--surface2)">
                <th style="padding:10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.5px">Type</th>
                <th style="padding:10px;text-align:left">Label / Name</th>
                <th style="padding:10px;text-align:left">Preview</th>
                <th style="padding:10px;text-align:left;white-space:nowrap">Added</th>
                <th style="padding:10px;text-align:left">Actions</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>

        <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:20px">
          <h4 style="margin:0 0 16px;color:#16a34a">&#x2B06; Upload New File</h4>
          <form method="POST" action="/zq-admin/schools/${school._id}/brochure/add"
                enctype="multipart/form-data">
            <div style="display:grid;grid-template-columns:1fr 2fr auto;gap:12px;align-items:flex-end">
              <div>
                <label style="font-size:12px;font-weight:700;display:block;margin-bottom:4px;color:#16a34a">Label / Name</label>
                <input name="label" placeholder="e.g. 2027 Prospectus"
                       style="width:100%;padding:9px 11px;border:1px solid #86efac;border-radius:7px;font-size:13px" required />
              </div>
              <div>
                <label style="font-size:12px;font-weight:700;display:block;margin-bottom:4px;color:#16a34a">
                  File - PDF, JPG, PNG or WEBP (max 10MB)
                </label>
                <input name="brochureFile" type="file"
                       accept=".pdf,application/pdf,image/jpeg,image/png,image/webp"
                       style="width:100%;padding:9px 11px;border:1px solid #86efac;border-radius:7px;font-size:13px;background:white;color:var(--text)" required />
              </div>
              <div>
                <button type="submit" class="btn btn-green" style="white-space:nowrap">&#x2B06; Upload</button>
              </div>
            </div>
            <p style="font-size:11px;color:#64748b;margin-top:10px;line-height:1.6">
              &#x1F4C4; PDFs sent as downloadable documents - parents can open and save them.<br>
              &#x1F5BC; Images (JPG/PNG/WEBP) sent as WhatsApp photos - shown inline, no download tap needed.<br>
              &#x26A0; Keep PDFs under 5MB and images under 3MB for reliable WhatsApp delivery.
            </p>
          </form>
        </div>
      </div>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${esc(err.message)}</div>`));
  }
});


// ─────────────────────────────────────────────────────────────────────────────
// TOGGLE ACTIVE
// POST /zq-admin/schools/:id/toggle-active
// ─────────────────────────────────────────────────────────────────────────────
router.post("/schools/:id/toggle-active", requireSupplierAdmin, async (req, res) => {
  const school = await SchoolProfile.findById(req.params.id);
  if (school) {
    school.active = !school.active;
    await school.save();
  }
  res.redirect(`/zq-admin/schools/${req.params.id}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// TOGGLE ADMISSIONS OPEN/CLOSED
// POST /zq-admin/schools/:id/toggle-admissions
// ─────────────────────────────────────────────────────────────────────────────
router.post("/schools/:id/toggle-admissions", requireSupplierAdmin, async (req, res) => {
  const school = await SchoolProfile.findById(req.params.id);
  if (school) {
    school.admissionsOpen = !school.admissionsOpen;
    await school.save();
  }
  res.redirect(`/zq-admin/schools/${req.params.id}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// BRANCHES / CAMPUSES
// POST /zq-admin/schools/:id/branches            → add a branch
// POST /zq-admin/schools/:id/branches/:bid/delete → remove a branch
// A branch can have its own level (schoolType), area, contact, EcoCash, admissions
// and notification numbers. Additive - single-location schools are unaffected.
// ─────────────────────────────────────────────────────────────────────────────
router.post("/schools/:id/branches", requireSupplierAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || "").trim();
    if (!name) {
      return res.redirect(`/zq-admin/schools/${req.params.id}?success=${encodeURIComponent("⚠️ Branch name is required.")}`);
    }
    const notif = String(b.notificationContacts || "")
      .split(/[\n,;\s]+/).map(s => s.replace(/\D+/g, "")).filter(s => s.length >= 9);
    const branch = {
      id:            Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      name:          name.slice(0, 80),
      schoolType:    String(b.schoolType || "").trim(),
      suburb:        String(b.suburb || "").trim(),
      city:          String(b.city || "").trim(),
      address:       String(b.address || "").trim(),
      contactPhone:  String(b.contactPhone || "").trim(),
      ecocashNumber: String(b.ecocashNumber || "").trim(),
      email:         String(b.email || "").trim(),
      admissionsOpen: String(b.admissionsOpen) !== "false",
      notificationContacts: [...new Set(notif)],
      feeNote:       String(b.feeNote || "").trim(),
      active:        true
    };
    await SchoolProfile.findByIdAndUpdate(req.params.id, { $push: { branches: branch } });
    res.redirect(`/zq-admin/schools/${req.params.id}?success=${encodeURIComponent(`Branch "${branch.name}" added.`)}`);
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}?success=${encodeURIComponent("⚠️ " + err.message)}`);
  }
});

router.post("/schools/:id/branches/:bid/delete", requireSupplierAdmin, async (req, res) => {
  try {
    await SchoolProfile.findByIdAndUpdate(req.params.id, { $pull: { branches: { id: req.params.bid } } });
    res.redirect(`/zq-admin/schools/${req.params.id}?success=${encodeURIComponent("Branch removed.")}`);
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}?success=${encodeURIComponent("⚠️ " + err.message)}`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// TOGGLE VERIFIED
// POST /zq-admin/schools/:id/toggle-verified
// ─────────────────────────────────────────────────────────────────────────────
router.post("/schools/:id/toggle-verified", requireSupplierAdmin, async (req, res) => {
  const school = await SchoolProfile.findById(req.params.id);
  if (school) {
    school.verified = !school.verified;
    await school.save();
  }
  res.redirect(`/zq-admin/schools/${req.params.id}`);
});



// ─────────────────────────────────────────────────────────────────────────────
// SEND OFFER (GET form)
// GET /zq-admin/schools/:id/offer
// ─────────────────────────────────────────────────────────────────────────────
router.get("/schools/:id/offer", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const errorMsg = req.query.error
  ? `<div class="alert red" style="margin-bottom:16px">❌ ${esc(req.query.error)}</div>`
  : "";

    res.send(layout(`Send Offer: ${esc(school.schoolName)}`, `
      <a href="/zq-admin/schools" class="back-link">← Back to Schools</a>
 ${errorMsg}

      <div class="panel" style="max-width:700px">
        <h3>💬 Send Discount Offer - ${esc(school.schoolName)}</h3>
        <p style="color:var(--muted);margin-bottom:20px;font-size:13px">
          Send a WhatsApp offer message to this school admin.
        </p>

        <form method="POST" action="/zq-admin/schools/${school._id}/offer" class="edit-form">
          <div class="form-grid">
            <div class="fg">
              <label>Plan / Tier</label>
              <select name="tier" id="offerTier" required>
                <option value="basic">✅ Basic - $15/month</option>
                <option value="featured">🔥 Featured - $35/month</option>
              </select>
            </div>

            <div class="fg">
              <label>Billing Cycle</label>
              <select name="plan" id="offerPlan">
                <option value="monthly">Monthly</option>
                <option value="annual">Annual</option>
              </select>
            </div>

            <div class="fg">
              <label>Target Amount ($)</label>
              <input type="number" name="targetAmount" id="offerTargetAmount" placeholder="e.g. 50" step="0.01" min="0" required />
            </div>

            <div class="fg">
              <label>Discount (%)</label>
              <input type="number" name="discountPercent" id="offerDiscountPercent" value="0" step="0.0001" readonly />
            </div>

            <div class="fg">
              <label>Pay By</label>
              <select name="dueText" required>
                <option value="today">Today</option>
                <option value="tomorrow">Tomorrow</option>
                <option value="Monday">Monday</option>
                <option value="Tuesday">Tuesday</option>
                <option value="Wednesday">Wednesday</option>
                <option value="Thursday">Thursday</option>
                <option value="Friday">Friday</option>
              </select>
            </div>
          </div>

          <div class="form-actions">
            <button type="submit" class="btn btn-green">📨 Send Offer</button>
            <a href="/zq-admin/schools" class="btn btn-gray">Cancel</a>
          </div>
        </form>
      </div>

      <script>
      (function() {
        const tierEl = document.getElementById("offerTier");
        const planEl = document.getElementById("offerPlan");
        const targetEl = document.getElementById("offerTargetAmount");
        const discountEl = document.getElementById("offerDiscountPercent");

        function getBaseAmount() {
          const tier = (tierEl.value || "basic").toLowerCase();
          const plan = (planEl.value || "monthly").toLowerCase();

          if (tier === "featured") {
            return plan === "annual" ? 350 : 35;
          }
          return plan === "annual" ? 150 : 15;
        }

        function recalc() {
          const base = getBaseAmount();
          const target = parseFloat(targetEl.value);

          if (!target || target <= 0 || target >= base) {
            discountEl.value = "0";
            return;
          }

          const pct = ((base - target) / base) * 100;
          discountEl.value = pct.toFixed(4);
        }

        tierEl.addEventListener("change", recalc);
        planEl.addEventListener("change", recalc);
        targetEl.addEventListener("input", recalc);
      })();
      </script>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${esc(err.message)}</div>`));
  }
});



// ─────────────────────────────────────────────────────────────────────────────
// SEND OFFER (POST)
// POST /zq-admin/schools/:id/offer
// ─────────────────────────────────────────────────────────────────────────────
router.post("/schools/:id/offer", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");

    const safeTier = String(req.body.tier || "basic").toLowerCase();
    const safePlan = String(req.body.plan || "monthly").toLowerCase();
    const dueText = String(req.body.dueText || "today").trim();
    const targetAmount = Number(req.body.targetAmount || 0);

    const baseAmount = getSchoolPlanAmount(safeTier, safePlan);
    if (!targetAmount || targetAmount <= 0 || targetAmount >= baseAmount) {
      return res.redirect(
        `/zq-admin/schools/${school._id}/offer?error=${encodeURIComponent("Enter a valid target amount below the normal price.")}`
      );
    }

    const pct = Number((((baseAmount - targetAmount) / baseAmount) * 100).toFixed(4));
    const discountAmount = Number((baseAmount - targetAmount).toFixed(2));

    // 1) Generate invoice PDF and send it first
    try {
      const offerRef = `SCH-OFFER-${Date.now()}`;

      const invoiceItems = [
        {
          item: `ZimQuote School ${safeTier === "featured" ? "Featured" : "Basic"} Plan (${safePlan})`,
          qty: 1,
          unit: baseAmount,
          total: baseAmount
        }
      ];

      if (discountAmount > 0) {
        invoiceItems.push({
          item: `Discount (${pct.toFixed(2)}%)`,
          qty: 1,
          unit: -discountAmount,
          total: -discountAmount
        });
      }

      const { filename } = await generatePDF({
        type: "invoice",
        number: offerRef,
        date: new Date(),
        billingTo: school.schoolName,
        items: invoiceItems,
        bizMeta: {
          name: "ZimQuote",
          logoUrl: "",
          address: "ZimQuote School Platform",
          _id: String(school._id),
          status: "offer"
        }
      });

      const site = (process.env.SITE_URL || "").replace(/\/$/, "");
      const invoiceUrl = `${site}/docs/generated/invoices/${filename}`;

      await sendDocument(school.phone, { link: invoiceUrl, filename });
    } catch (pdfErr) {
      console.error("[School Offer] invoice PDF generation failed:", pdfErr.message);
    }

    // 2) Send WhatsApp offer message after the invoice
    const msg = buildSchoolOfferMessage({
  schoolName: school.schoolName,
  tier: safeTier,
  plan: safePlan,
  targetAmount,
  dueText,
  discountPercent: pct
});

    await sendText(school.phone, msg);

    school.adminNote = (school.adminNote ? school.adminNote + " | " : "") +
      `[Offer sent ${new Date().toDateString()}: ${safeTier}/${safePlan} base $${fmtUsd(baseAmount)} target $${fmtUsd(targetAmount)} discount $${fmtUsd(discountAmount)} by ${dueText} (${pct}%)]`;

    await school.save();

    return res.redirect(
      `/zq-admin/schools/${school._id}?success=${encodeURIComponent(`Offer sent with invoice: $${fmtUsd(targetAmount)} ${safePlan} ${safeTier} by ${dueText}.`)}`
    );
  } catch (err) {
    return res.send(layout("Error", `<div class="alert red">${esc(err.message)}</div>`));
  }
});
// ─────────────────────────────────────────────────────────────────────────────
// MANUAL ACTIVATION (GET form)
// GET /zq-admin/schools/:id/activate
// ─────────────────────────────────────────────────────────────────────────────
router.get("/schools/:id/activate", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    res.send(layout(`Activate: ${esc(school.schoolName)}`, `
      <a href="/zq-admin/schools/${school._id}" class="back-link">← Back to Profile</a>
      <div class="panel" style="max-width:700px">
        <h3>🎁 Manual Activation - ${esc(school.schoolName)}</h3>
        <p style="color:var(--muted);margin-bottom:20px;font-size:13px">
          Activate this school listing without requiring EcoCash payment.
          Use for manual arrangements, free trials, or cash payments.
        </p>

        <form method="POST" action="/zq-admin/schools/${school._id}/activate" class="edit-form">
          <div class="fg full" style="background:#fefce8;border:1px solid #fde68a;border-radius:8px;padding:12px;margin-bottom:14px">
            <label style="font-weight:600;cursor:pointer"><input type="checkbox" name="trial" value="1" ${school.trialActive ? "checked" : ""}
              onchange="var t=this.form.tier; if(t){ t.required=!this.checked; }"> 🧪 Trial</label>
            <p style="font-size:12.5px;color:#713f12;margin:6px 0 0">List the school now (search &amp; school groups) for the number of days below, but parent numbers are masked and enquiries &amp; applications open as a preview until they pay <strong>$100/year</strong> by EcoCash from WhatsApp. No payment record or receipt is created for a trial; plan / tier / amount are ignored.</p>
          </div>
          <div class="form-grid">
            <div class="fg">
              <label>Plan / Tier</label>
              <select name="tier" required>
                <option value="">Select a plan...</option>
                <option value="basic">✅ Basic - $15/month</option>
                <option value="featured">🔥 Featured - $35/month</option>
              </select>
            </div>

            <div class="fg">
              <label>Billing Cycle</label>
              <select name="plan">
                <option value="monthly">Monthly</option>
                <option value="annual">Annual</option>
              </select>
            </div>

            <div class="fg">
              <label>Duration (days)</label>
              <input type="number" name="durationDays" value="30" min="1" max="365" />
            </div>

            <div class="fg">
              <label>Reason / Note</label>
              <input name="reason" placeholder="e.g. Paid cash, free trial, partner deal..." />
            </div>

            <div class="fg">
             <label>Target Amount ($)</label>
<input type="number" id="targetAmount" placeholder="e.g. 50" step="0.01" />

<label>Discount (%)</label>
<input type="number" id="discountPercent" name="discountPercent" value="0" min="0" max="100" step="0.01" readonly />
            </div>

            <div class="fg">
              <label>Payment Method</label>
              <select name="paymentMethod">
                <option value="cash">Cash</option>
                <option value="ecocash">EcoCash</option>
                <option value="bank_transfer">Bank Transfer</option>
                <option value="other">Other</option>
              </select>
            </div>
          </div>

          <div class="fg full" style="margin-bottom:16px">
            <label>Also set listing Active?</label>
            <select name="setActive">
              <option value="true">Yes - make listing visible to parents now</option>
              <option value="false">No - activate subscription only</option>
            </select>
          </div>

          <div class="fg full" style="margin-bottom:16px">
            <label>Mark as Verified?</label>
            <select name="setVerified">
              <option value="false">No</option>
              <option value="true">✅ Yes - add verified badge</option>
            </select>
          </div>

          <div class="fg full" style="margin-bottom:16px">
            <label>Receipt Note (optional)</label>
            <input name="receiptNote" placeholder="e.g. Cash received by admin, discounted partner rate" />
          </div>

          <div class="form-actions">
            <button type="submit" class="btn btn-green">✅ Activate Now</button>
            <a href="/zq-admin/schools/${school._id}" class="btn btn-gray">Cancel</a>
          </div>


          <script>
(function() {
  const targetInput = document.getElementById('targetAmount');
  const discountInput = document.getElementById('discountPercent');

  const tierSelect = document.querySelector('[name="tier"]');
  const planSelect = document.querySelector('[name="plan"]');

  function getBaseAmount() {
    const tier = (tierSelect.value || 'basic').toLowerCase();
    const plan = (planSelect.value || 'monthly').toLowerCase();

    if (tier === 'featured') {
      return plan === 'annual' ? 350 : 35;
    }
    return plan === 'annual' ? 150 : 15;
  }

  function calculateDiscount() {
    const base = getBaseAmount();
    const target = parseFloat(targetInput.value);

    if (!target || target <= 0 || target >= base) {
      discountInput.value = 0;
      return;
    }

    const pct = ((base - target) / base) * 100;
    discountInput.value = pct.toFixed(4); // high precision
  }

  targetInput.addEventListener('input', calculateDiscount);
  tierSelect.addEventListener('change', calculateDiscount);
  planSelect.addEventListener('change', calculateDiscount);
})();
</script>
        </form>
      </div>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${err.message}</div>`));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// MANUAL ACTIVATION (POST handler)
// POST /zq-admin/schools/:id/activate
// ─────────────────────────────────────────────────────────────────────────────
router.post("/schools/:id/activate", requireSupplierAdmin, async (req, res) => {
  try {
    const {
      tier,
      plan,
      durationDays,
      reason,
      setActive,
      setVerified,
      discountPercent,
      paymentMethod,
      receiptNote
    } = req.body;

    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");

    // ── 🧪 Trial: listed + searchable, contacts masked, leads held until $100 EcoCash
    if (req.body.trial === "1") {
      const _tDays = Math.max(1, Math.min(365, Number(durationDays) || 30));
      const { startSchoolTrial } = await import("../services/schoolApplicationLeads.js");
      await startSchoolTrial(school._id, { days: _tDays, activate: true });
      if (setVerified === "true") await SchoolProfile.updateOne({ _id: school._id }, { $set: { verified: true } });
      return res.redirect(`/zq-admin/schools/${school._id}?success=` + encodeURIComponent(
        `🧪 Trial started for ${_tDays} days - ${school.schoolName} is listed and searchable. Parent numbers are masked and enquiries / applications open as a preview until they pay $100/year by EcoCash.`));
    }

    const now       = new Date();
    const days      = Number(durationDays) || 30;
    const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    const isActive  = setActive === "true";

    const safeTier = String(tier || "basic").toLowerCase();
    const safePlan = String(plan || "monthly").toLowerCase();

    const baseAmount = getSchoolPlanAmount(safeTier, safePlan);
    const pct = Math.max(0, Math.min(100, Number(discountPercent) || 0));
  const rawDiscount = baseAmount * (pct / 100);
const rawFinal = baseAmount - rawDiscount;

// ✅ Round FINAL first (this fixes 49.99 issue)
const finalAmount = Number(rawFinal.toFixed(2));

// ✅ Then derive discount from final (keeps math consistent)
const discountAmount = Number((baseAmount - finalAmount).toFixed(2));

    // Update the school profile
    school.tier               = safeTier;
    school.subscriptionPlan   = safePlan;
    school.subscriptionEndsAt = expiresAt;
    school.active             = isActive;
    if (setVerified === "true") school.verified = true;

    const noteBits = [];
    if (reason?.trim()) noteBits.push(reason.trim());
    if (pct > 0) noteBits.push(`discount ${pct}% (-$${discountAmount.toFixed(2)})`);
    if (paymentMethod?.trim()) noteBits.push(`method: ${paymentMethod.trim()}`);
    if (receiptNote?.trim()) noteBits.push(receiptNote.trim());

    if (noteBits.length) {
      school.adminNote = (school.adminNote ? school.adminNote + " | " : "") +
        `[Activated on ${now.toDateString()}: ${noteBits.join(" | ")}]`;
    }

    await school.save();

    const reference = `ADMIN_ACT_${school._id}_${Date.now()}`;

    // Log payment record using FINAL paid amount
    const payment = await SchoolSubscriptionPayment.create({
      phone:     school.phone,
      schoolId:  school._id,
      tier:      safeTier,
      plan:      safePlan,
      amount:    finalAmount,
      currency:  "USD",
      reference,
      status:    "paid",
      paidAt:    now,
      endsAt:    expiresAt,

      // Safe extras if schema already supports them
      originalAmount:  baseAmount,
      discountPercent: pct,
      discountAmount,
      paymentMethod:   paymentMethod || "cash"
    });

    // Generate and send receipt PDF
    try {
      const receiptNumber = `SCH-${reference.slice(-8).toUpperCase()}`;

      const receiptItems = [
        {
          item: `ZimQuote School ${safeTier === "featured" ? "Featured" : "Basic"} Plan (${safePlan})`,
          qty: 1,
          unit: baseAmount,
          total: baseAmount
        }
      ];

      if (discountAmount > 0) {
        receiptItems.push({
          item: `Discount (${pct}%)`,
          qty: 1,
          unit: -discountAmount,
          total: -discountAmount
        });
      }

      const { filename } = await generatePDF({
        type: "receipt",
        number: receiptNumber,
        date: now,
        billingTo: school.schoolName,
        items: receiptItems,
        bizMeta: {
          name: "ZimQuote",
          logoUrl: "",
          address: "ZimQuote School Platform",
          _id: String(school._id),
          status: "paid"
        }
      });

      const site = (process.env.SITE_URL || "").replace(/\/$/, "");
      const receiptUrl = `${site}/docs/generated/receipts/${filename}`;

      await SchoolSubscriptionPayment.findByIdAndUpdate(payment._id, {
        $set: {
          receiptUrl,
          receiptFilename: filename
        }
      });

      await sendDocument(school.phone, { link: receiptUrl, filename });
    } catch (pdfErr) {
      console.error("[School Activation] receipt PDF generation failed:", pdfErr.message);
    }

    // Notify school
    try {
      const planLabel = safeTier === "featured" ? "🔥 Featured" : "✅ Basic";
      const discountLine = pct > 0
        ? `\nDiscount: *${pct}%* (-$${discountAmount.toFixed(2)})`
        : "";

      await sendText(
        school.phone,
`🎉 *Your school listing is now LIVE on ZimQuote!*

🏫 *${school.schoolName}*
Plan: *${planLabel}*
Paid: *$${finalAmount.toFixed(2)}*${discountLine}
Active until: *${expiresAt.toDateString()}*

We've sent your payment receipt above.

Type *menu* to manage your listing. 🎓`
      );
    } catch (notifyErr) {
      console.error("[School Activation] WhatsApp notify failed:", notifyErr.message);
    }

    res.redirect(
      `/zq-admin/schools/${school._id}?success=${encodeURIComponent(
        `School activated on ${safeTier} plan until ${expiresAt.toDateString()}. Paid $${finalAmount.toFixed(2)}${pct > 0 ? ` after ${pct}% discount` : ""}.${isActive ? " Listing is now visible to parents." : ""}`
      )}`
    );
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${err.message}</div>`));
  }
});


// ─────────────────────────────────────────────────────────────────────────────
// ZIMQUOTE CHATBOT LINK PANEL - SCHOOLS
// The "chatbot link" is a pure wa.me deep-link. No domain. No slug. No web page.
// When tapped on any platform it opens WhatsApp and the ZimQuote bot immediately
// shows the school's full FAQ chatbot - fees, enrollment, tour booking, results.
//
// Link format: https://wa.me/<BOT>?text=ZQ:SCHOOL:<mongoId>
// That's it. Generated from the school's MongoDB _id - no setup required.
//
// Routes:
//   GET  /zq-admin/schools/:id/smartcard          → chatbot link panel
//   POST /zq-admin/schools/:id/smartcard/send      → send link to school via WA
//   POST /zq-admin/schools/:id/smartcard/lead/:id/contacted → mark lead contacted
//   GET  /zq-admin/schools/:id/smartcard/leads     → full leads list
//   GET  /zq-admin/schools/:id/smartcard/qr        → print-ready QR poster
// ─────────────────────────────────────────────────────────────────────────────


// ── Chatbot link panel ────────────────────────────────────────────────────────
router.get("/schools/:id/smartcard", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const ok  = req.query.success ? `<div style="background:#dcfce7;color:#16a34a;padding:14px;border-radius:8px;margin-bottom:16px">✅ ${esc(req.query.success)}</div>` : "";
    const err = req.query.error   ? `<div style="background:#fee2e2;color:#dc2626;padding:14px;border-radius:8px;margin-bottom:16px">❌ ${esc(req.query.error)}</div>`    : "";

    const waLink  = _waLinkSchool(String(school._id));
    const qrImg   = _qrUrl(waLink, 260);

    // Lead stats
    const [totalLeads, uncontacted, recentLeads, sourceBreakdown] = await Promise.all([
      SchoolLead.countDocuments({ schoolId: school._id }),
      SchoolLead.countDocuments({ schoolId: school._id, contacted: false, actionType: { $ne: "view" } }),
      SchoolLead.find({ schoolId: school._id, actionType: { $ne: "view" } }).sort({ createdAt: -1 }).limit(10).lean(),
      SchoolLead.aggregate([
        { $match: { schoolId: school._id, actionType: { $ne: "view" } } },
        { $group: { _id: "$source", count: { $sum: 1 } } },
        { $sort: { count: -1 } }
      ])
    ]);

    const AL = { fees:"Requested fees", visit:"Visit request", place:"Place enquiry", pdf:"Downloaded PDF", enquiry:"General enquiry", apply:"Apply interest", view:"Profile view" };
    const SL = { tiktok:"TikTok", facebook:"Facebook", twitter:"Twitter/X", whatsapp_status:"WA Status", qr:"QR Poster", sms:"SMS", direct:"Direct", whatsapp_link:"WA Link", other:"Other" };

    const admLine = school.admissionsOpen ? "🟢 Admissions currently OPEN" : "";

    // Per-platform captions - all using the same wa.me link
    const PLATFORMS = [
     { id:"tiktok",          icon:"📱", label:"TikTok bio",       tip:'Put as your bio link. Say "link in bio 👆" in every video.' },
      { id:"facebook",        icon:"📘", label:"Facebook",          tip:"Paste in post captions and your Page About section." },
      { id:"twitter",         icon:"🐦", label:"Twitter / X",       tip:"Add to your profile bio under Website." },
      { id:"whatsapp_status", icon:"💬", label:"WhatsApp Status",   tip:"Post the message below as a status update." },
      { id:"sms",             icon:"📲", label:"SMS blast",          tip:"Paste in SMS messages to parents. Works on any phone." }
    ];

    const platformRows = PLATFORMS.map(p => {
      const caption = `🏫 ${school.schoolName}\n📍 ${school.suburb||""}${school.suburb?", ":""}${school.city}\n${admLine}\n\nTap to see full profile, fees & enquire on WhatsApp:\n👉 ${waLink}\n\n_Found via ZimQuote_`;
      return `<tr>
        <td><strong>${p.icon} ${p.label}</strong></td>
        <td style="font-size:12px;color:var(--muted)">${p.tip}</td>
        <td style="white-space:nowrap">
          <button class="btn btn-sm btn-gray"
            data-copy="${esc(caption)}"
            onclick="var d=this.dataset.copy;navigator.clipboard.writeText(d).then(()=>{this.textContent='✅ Copied!';var b=this;setTimeout(()=>b.textContent='📋 Copy caption',1800)}).catch(()=>{})">
            📋 Copy caption
          </button>
        </td>
      </tr>`;
    }).join("");

    const leadsRows = recentLeads.map(l => `<tr>
      <td style="white-space:nowrap;font-size:12px">${new Date(l.createdAt).toLocaleDateString("en-GB",{day:"numeric",month:"short"})}</td>
      <td><strong>${esc(l.parentName||"Anonymous")}</strong>${l.parentPhone?`<div style="font-size:11px;color:var(--muted)">${esc(l.parentPhone)}</div>`:""}</td>
      <td style="font-size:12px">${esc(AL[l.actionType]||l.actionType)}${l.gradeInterest?` <em>(${esc(l.gradeInterest)})</em>`:""}</td>
      <td style="font-size:12px">${esc(SL[l.source]||l.source)}</td>
      <td>${l.contacted
        ? `<span class="badge badge-green">Contacted</span>`
        : `<form method="POST" action="/zq-admin/schools/${school._id}/smartcard/lead/${l._id}/contacted" style="display:inline"><button class="btn btn-sm btn-green">✅ Mark contacted</button></form>`}
      </td>
      <td>${l.parentPhone
        ? `<a href="https://wa.me/${l.parentPhone.replace(/\D+/g,'')}?text=${encodeURIComponent('Hi '+(l.parentName||'')+(l.parentName?', ':'')+'I\'m following up from '+school.schoolName+' regarding your ZimQuote enquiry.')}" target="_blank" class="btn btn-sm btn-blue">💬 Reply</a>`
        : "-"}
      </td>
    </tr>`).join("");

    const sourceRows = sourceBreakdown.map(s =>
      `<tr><td>${esc(SL[s._id]||s._id||"Unknown")}</td><td><strong>${s.count}</strong></td></tr>`
    ).join("") || `<tr><td colspan="2" style="color:var(--muted)">No leads yet</td></tr>`;

    const msgToSchool = `Hi ${school.schoolName},

Your ZimQuote chatbot link is ready! 🎉

📲 Your link:
${waLink}

When anyone taps this link - on Facebook, TikTok, WhatsApp, or SMS - WhatsApp opens and your school's full profile appears instantly in the ZimQuote chat.

Parents can:
• See fees, facilities, and results
• Book a school tour
• Ask about enrollment and required documents
• Download your fee schedule
• Send you an enquiry

All without you being online.

Share it everywhere:
📱 TikTok → Put it as your bio link
📘 Facebook → Paste in post captions
💬 WhatsApp Status → Share it weekly
📲 SMS → Send to parents in your contact list
🖨️ Print → We've generated a QR code you can print

ZimQuote Team`;

    res.send(layout(`Chatbot Link: ${esc(school.schoolName)}`, `
      <a href="/zq-admin/schools/${school._id}" class="back-link">← Back to ${esc(school.schoolName)}</a>
      ${ok}${err}

      <!-- ── THE LINK ─────────────────────────────────────────────────────── -->
      <div class="panel" style="margin-bottom:16px">
        <div class="panel-head">
          <h3>📲 ZimQuote Chatbot Link</h3>
          <span class="badge badge-green">Active - no setup needed</span>
        </div>

        <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:18px;margin-bottom:16px">
          <div style="font-size:11px;font-weight:700;color:#15803d;text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px">
            Pure WhatsApp link - works on every platform, no web page, no domain
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
            <code style="font-size:13px;flex:1;word-break:break-all;background:#dcfce7;padding:9px 12px;border-radius:7px;font-family:monospace">${esc(waLink)}</code>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-green btn-sm"
              data-copy="${esc(waLink)}"
            onclick="var d=this.dataset.copy;navigator.clipboard.writeText(d).then(()=>{this.textContent='✅ Copied!';var b=this;setTimeout(()=>b.textContent='📋 Copy Link',1800)}).catch(()=>{})">
              📋 Copy Link
            </button>
            <a href="${esc(waLink)}" target="_blank" class="btn btn-blue btn-sm">
              📱 Test on WhatsApp
            </a>
            <a href="/zq-admin/schools/${school._id}/smartcard/qr" target="_blank" class="btn btn-sm btn-gray">
              🖨️ Print QR Poster
            </a>
          </div>
          <p style="font-size:12px;color:#166534;margin-top:10px">
            When tapped, WhatsApp opens and the ZimQuote bot shows the full school chatbot:
            fees, enrollment enquiry, tour booking, academic results, transport, facilities - all instantly.
          </p>
        </div>

        <!-- Stats -->
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px">
          <div class="stat-card stat-blue"><div class="stat-val">${school.zqLinkViews||0}</div><div class="stat-lbl">Link taps</div></div>
          <div class="stat-card stat-green"><div class="stat-val">${school.zqLinkConversions||0}</div><div class="stat-lbl">Bot opens</div></div>
          <div class="stat-card stat-orange"><div class="stat-val">${totalLeads}</div><div class="stat-lbl">Total leads</div></div>
          <div class="stat-card stat-purple"><div class="stat-val" style="color:#dc2626">${uncontacted}</div><div class="stat-lbl">Not contacted</div></div>
        </div>
      </div>

      <!-- ── QR CODE ─────────────────────────────────────────────────────── -->
      <div class="panel" style="margin-bottom:16px">
        <h3>🖨️ QR Code</h3>
        <div style="display:flex;align-items:flex-start;gap:20px;flex-wrap:wrap">
          <div style="border:1px solid var(--border);border-radius:10px;padding:10px;background:#fff">
            <img src="${esc(qrImg)}" alt="QR Code" width="130" height="130" style="display:block">
          </div>
          <div>
            <p style="font-size:13px;color:var(--muted);margin-bottom:10px;max-width:360px">
              This QR code encodes the WhatsApp link directly - not a website URL.
              Scanning it with WhatsApp's built-in camera opens the bot immediately.
              Print it on school gate banners, posters, notice boards, and flyers.
            </p>
            <a href="/zq-admin/schools/${school._id}/smartcard/qr" target="_blank" class="btn btn-blue">🖨️ Open Print-Ready Poster</a>
          </div>
        </div>
      </div>

      <!-- ── SEND TO SCHOOL ─────────────────────────────────────────────── -->
      <div class="panel" style="margin-bottom:16px">
        <h3>📨 Send link to school admin</h3>
        <p style="font-size:13px;color:var(--muted);margin-bottom:14px">
          Send the chatbot link and instructions directly to <strong>${esc(school.phone)}</strong> via WhatsApp.
        </p>
        <form method="POST" action="/zq-admin/schools/${school._id}/smartcard/send">
          <div class="fg" style="margin-bottom:12px">
            <label>Message (edit before sending)</label>
            <textarea name="message" rows="16" style="font-size:12px;font-family:monospace">${esc(msgToSchool)}</textarea>
          </div>
          <button type="submit" class="btn btn-green">📱 Send via WhatsApp</button>
        </form>
      </div>

      <!-- ── PLATFORM CAPTIONS ──────────────────────────────────────────── -->
      <div class="panel" style="margin-bottom:16px">
        <h3>📋 Ready-to-paste captions</h3>
        <p style="font-size:13px;color:var(--muted);margin-bottom:14px">
          The link is the same everywhere. These are captions to post alongside it on each platform.
        </p>
        <table>
          <thead><tr><th>Platform</th><th>Where to use</th><th></th></tr></thead>
          <tbody>${platformRows}</tbody>
        </table>
      </div>

      <!-- ── RECENT LEADS ───────────────────────────────────────────────── -->
      <div class="panel" style="margin-bottom:16px">
        <div class="panel-head">
          <h3>👥 Recent leads</h3>
          <a href="/zq-admin/schools/${school._id}/smartcard/leads" class="btn btn-sm btn-blue">View all ${totalLeads} →</a>
        </div>
        ${recentLeads.length
          ? `<div style="overflow-x:auto"><table>
              <thead><tr><th>Date</th><th>Parent</th><th>Action</th><th>Source</th><th>Status</th><th></th></tr></thead>
              <tbody>${leadsRows}</tbody>
            </table></div>`
          : `<p style="color:var(--muted);font-size:13px">No leads yet. Share the chatbot link to start receiving leads.</p>`}
      </div>

      <!-- ── LEADS BY SOURCE ────────────────────────────────────────────── -->
      <div class="panel">
        <h3>📊 Leads by source</h3>
        <table style="max-width:320px">
          <thead><tr><th>Source</th><th>Leads</th></tr></thead>
          <tbody>${sourceRows}</tbody>
        </table>
      </div>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${err.message}</div>`));
  }
});

// ── Send chatbot link to school ───────────────────────────────────────────────
router.post("/schools/:id/smartcard/send", requireSupplierAdmin, async (req, res) => {
  try {
    const school  = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");
    const message = String(req.body.message || "").trim();
    if (!message) return res.redirect(`/zq-admin/schools/${school._id}/smartcard?error=${encodeURIComponent("Message is empty.")}`);
    await sendText(school.phone, message);
    res.redirect(`/zq-admin/schools/${school._id}/smartcard?success=${encodeURIComponent("Link sent to " + school.phone + " via WhatsApp.")}`);
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}/smartcard?error=${encodeURIComponent("Send failed: " + err.message)}`);
  }
});

// ── Mark lead as contacted ────────────────────────────────────────────────────
router.post("/schools/:id/smartcard/lead/:leadId/contacted", requireSupplierAdmin, async (req, res) => {
  try {
    await SchoolLead.findByIdAndUpdate(req.params.leadId, { $set: { contacted: true, contactedAt: new Date() } });
    res.redirect(`/zq-admin/schools/${req.params.id}/smartcard?success=${encodeURIComponent("Lead marked as contacted.")}`);
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}/smartcard?error=${encodeURIComponent(err.message)}`);
  }
});

// ── All leads list ────────────────────────────────────────────────────────────
router.get("/schools/:id/smartcard/leads", requireSupplierAdmin, async (req, res) => {
  try {
    const school  = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");
    const page    = parseInt(req.query.page || "0", 10);
    const perPage = 25;
    const total   = await SchoolLead.countDocuments({ schoolId: school._id, actionType: { $ne: "view" } });
    const leads   = await SchoolLead.find({ schoolId: school._id, actionType: { $ne: "view" } })
      .sort({ createdAt: -1 }).skip(page * perPage).limit(perPage).lean();

    const AL = { fees:"Requested fees", visit:"Visit request", place:"Place enquiry", pdf:"Downloaded PDF", enquiry:"General enquiry", apply:"Apply interest" };
    const SL = { tiktok:"TikTok", facebook:"Facebook", twitter:"Twitter/X", whatsapp_status:"WA Status", qr:"QR", sms:"SMS", direct:"Direct", whatsapp_link:"WA Link", other:"Other" };

    const rows = leads.map(l => `<tr>
      <td style="white-space:nowrap;font-size:12px">${new Date(l.createdAt).toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric"})}</td>
      <td><strong>${esc(l.parentName||"Anonymous")}</strong>${l.parentPhone?`<div style="font-size:11px;color:var(--muted)">${esc(l.parentPhone)}</div>`:""}</td>
      <td style="font-size:12px">${esc(AL[l.actionType]||l.actionType)}${l.gradeInterest?` <em>(${esc(l.gradeInterest)})</em>`:""}</td>
      <td style="font-size:12px">${esc(SL[l.source]||l.source)}</td>
      <td>${l.contacted
        ? `<span class="badge badge-green">Contacted</span>`
        : `<form method="POST" action="/zq-admin/schools/${school._id}/smartcard/lead/${l._id}/contacted" style="display:inline"><button class="btn btn-sm btn-green">✅ Mark contacted</button></form>`}
      </td>
      <td>${l.parentPhone
        ? `<a href="https://wa.me/${l.parentPhone.replace(/\D+/g,'')}?text=${encodeURIComponent('Hi '+(l.parentName||'')+(l.parentName?', ':'')+'I\'m following up from '+school.schoolName+' regarding your ZimQuote enquiry.')}" target="_blank" class="btn btn-sm btn-blue">💬 Reply</a>`
        : "-"}
      </td>
    </tr>`).join("");

    const totalPages = Math.ceil(total / perPage);
    const pager = totalPages > 1 ? `<div style="display:flex;gap:8px;margin-top:16px">
      ${page>0?`<a href="?page=${page-1}" class="btn btn-sm btn-gray">← Prev</a>`:""}
      <span style="padding:6px 12px;font-size:13px;color:var(--muted)">Page ${page+1} of ${totalPages}</span>
      ${page<totalPages-1?`<a href="?page=${page+1}" class="btn btn-sm btn-gray">Next →</a>`:""}
    </div>` : "";

    res.send(layout(`Leads: ${esc(school.schoolName)}`, `
      <a href="/zq-admin/schools/${school._id}/smartcard" class="back-link">← Back to Chatbot Link</a>
      <div class="panel">
        <div class="panel-head">
          <h3>👥 All leads - ${esc(school.schoolName)}</h3>
          <span style="font-size:13px;color:var(--muted)">${total} total</span>
        </div>
        ${leads.length
          ? `<div style="overflow-x:auto"><table>
              <thead><tr><th>Date</th><th>Parent</th><th>Action</th><th>Source</th><th>Status</th><th></th></tr></thead>
              <tbody>${rows}</tbody>
            </table></div>${pager}`
          : "<em style='color:var(--muted)'>No leads yet.</em>"}
      </div>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${err.message}</div>`));
  }
});

// ── QR print-ready poster ─────────────────────────────────────────────────────
router.get("/schools/:id/smartcard/qr", requireSupplierAdmin, async (req, res) => {
  try {
    const school  = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect(`/zq-admin/schools/${req.params.id}/smartcard`);

    const waLink  = _waLinkSchool(String(school._id));
    const qrImg   = _qrUrl(waLink, 400);
    const loc     = [school.suburb, school.city].filter(Boolean).join(", ");
    const feeStr  = school.fees?.term1
      ? `$${school.fees.term1}/term`
      : { budget:"Under $300/term", mid:"$300–$800/term", premium:"$800+/term" }[school.feeRange] || "";

    res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<title>QR Poster- ${esc(school.schoolName)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,"Segoe UI",sans-serif;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;padding:20px}
.poster{width:420px;border:3px solid #085041;border-radius:20px;padding:28px;text-align:center}
.brand{font-size:11px;font-weight:700;color:#0F6E56;letter-spacing:.1em;text-transform:uppercase;margin-bottom:16px}
h1{font-size:22px;font-weight:800;color:#0a1a0a;margin-bottom:6px;line-height:1.2}
.sub{font-size:13px;color:#5a7a5a;margin-bottom:4px}
.adm{display:inline-block;margin:10px 0 14px;background:#E1F5EE;color:#0F6E56;font-size:12px;font-weight:700;padding:5px 14px;border-radius:20px}
.adm.closed{background:#fee2e2;color:#dc2626}
.qrw{margin:0 auto 16px;padding:14px;border:1px solid #E1F5EE;border-radius:14px;display:inline-block;background:#f9fff9}
.qrw img{display:block;width:200px;height:200px}
.cta{font-size:14px;font-weight:700;color:#085041;margin-bottom:6px}
.how{font-size:12px;color:#666;background:#f0faf5;border-radius:8px;padding:8px 12px;margin-bottom:14px;line-height:1.6}
.dets{font-size:12px;color:#5a7a5a;display:flex;justify-content:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.foot{font-size:10px;color:#aaa}
.noprint{margin-top:16px;display:flex;gap:10px;justify-content:center}
@media print{.noprint{display:none!important}body{padding:0}}
</style></head><body>
<div class="poster">
  <div class="brand">ZimQuote · Verified School</div>
  <h1>${esc(school.schoolName)}</h1>
  <p class="sub">📍 ${esc(loc)}</p>
  ${feeStr?`<p class="sub">${esc(feeStr)}</p>`:""}
  <span class="adm ${school.admissionsOpen===false?'closed':''}">${school.admissionsOpen===false?'🔴 Admissions Closed':'🟢 Admissions Open'}</span>
  <div class="qrw"><img src="${esc(qrImg)}" alt="Scan to open on WhatsApp"></div>
  <p class="cta">📲 Scan to see fees, enroll & enquire</p>
  <div class="how">Open WhatsApp → tap Camera → scan this code<br>Your school profile opens in the chat <strong>instantly</strong>.<br>No app download. No website. Any phone.</div>
  <div class="dets">
    ${(school.curriculum||[]).length?`<span>📚 ${school.curriculum.map(c=>c.toUpperCase()).join(" + ")}</span>`:""}
    ${school.gender?`<span>${{mixed:"👫 Co-ed",boys:"👦 Boys",girls:"👧 Girls"}[school.gender]||""}</span>`:""}
    ${school.boarding?`<span>${{day:"🏠 Day",boarding:"🏫 Boarding",both:"🏠🏫 Day & Boarding"}[school.boarding]||""}</span>`:""}
  </div>
  <div class="foot">Powered by ZimQuote · zimquote.co.zw</div>
</div>
<div class="noprint">
  <button onclick="window.print()" style="padding:10px 20px;background:#085041;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer">🖨️ Print Poster</button>
  <a href="/zq-admin/schools/${school._id}/smartcard" style="padding:10px 20px;background:#e2e8f0;color:#475569;border-radius:8px;font-size:14px;font-weight:600;text-decoration:none">← Back</a>
</div>
</body></html>`);
  } catch (err) {
    res.status(500).send(`<p>Error: ${err.message}</p>`);
  }
});


// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// ENQUIRY & FAQ MANAGER
// Admins manage categories, questions, answers, ordering, visibility.
// Both system-generated defaults and admin-created items are shown together
// to parents as one unified list - no labels, no separation.
//
// SchoolProfile schema additions:
//   faqCategories: [{ id, name, emoji, order, active }]
//   faqItems:      [{ id, categoryId, question, answer, pdfUrl, pdfLabel,
//                     active, order, isDefault, overridesDefaultId }]
//
// Routes:
//   GET  /schools/:id/faq                          → manager landing
//   GET  /schools/:id/faq/cat/:catId               → questions in a category
//   POST /schools/:id/faq/cat/add                  → create custom category
//   POST /schools/:id/faq/cat/:catId/edit          → rename/reorder category
//   POST /schools/:id/faq/cat/:catId/toggle        → show/hide category
//   POST /schools/:id/faq/cat/:catId/delete        → delete category (+questions)
//   POST /schools/:id/faq/cat/:catId/move          → reorder category
//   POST /schools/:id/faq/q/add                    → add question
//   POST /schools/:id/faq/q/:qId/edit              → edit question or answer
//   POST /schools/:id/faq/q/:qId/toggle            → activate/deactivate
//   POST /schools/:id/faq/q/:qId/delete            → delete question
//   POST /schools/:id/faq/q/:qId/move              → reorder question
//   POST /schools/:id/faq/q/:qId/moveto            → move to different category
// ─────────────────────────────────────────────────────────────────────────────

// ── FAQ Manager landing - shows all categories ─────────────────────────────
router.get("/schools/:id/faq", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const ok  = req.query.success ? '<div style="background:#dcfce7;color:#16a34a;padding:12px 16px;border-radius:8px;margin-bottom:16px">✅ ' + _esc(req.query.success) + "</div>" : "";
    const err = req.query.error   ? '<div style="background:#fee2e2;color:#dc2626;padding:12px 16px;border-radius:8px;margin-bottom:16px">❌ ' + _esc(req.query.error) + "</div>" : "";

    const adminCats  = (school.faqCategories || []).sort((a, b) => (a.order||0) - (b.order||0));
    const adminItems = school.faqItems || [];
    const systemIds  = new Set(SYSTEM_FAQ_CATEGORIES.map(s => s.id));

    // Merge system + admin categories
    const allCats = SYSTEM_FAQ_CATEGORIES.map(sc => {
      const over = adminCats.find(a => a.id === sc.id);
      const count = adminItems.filter(q => q.categoryId === sc.id).length;
      return {
        id:       sc.id,
        name:     over?.name  || sc.name,
        emoji:    over?.emoji || sc.emoji,
        order:    over?.order ?? sc.order,
        active:   over ? over.active !== false : true,
        isSystem: true,
        count
      };
    });
    // Admin-only custom categories
    adminCats.filter(c => !systemIds.has(c.id)).forEach(c => {
      allCats.push({
        id:       c.id,
        name:     c.name,
        emoji:    c.emoji || "❓",
        order:    c.order || 999,
        active:   c.active !== false,
        isSystem: false,
        count:    adminItems.filter(q => q.categoryId === c.id).length
      });
    });
    allCats.sort((a, b) => (a.order||0) - (b.order||0));

    const totalQ = adminItems.length;
    const activeQ = adminItems.filter(q => q.active !== false).length;

    const catRows = allCats.map(cat => {
      const badge = cat.active
        ? '<span style="background:#dcfce7;color:#16a34a;font-size:11px;padding:2px 8px;border-radius:10px">Visible</span>'
        : '<span style="background:#f1f5f9;color:#64748b;font-size:11px;padding:2px 8px;border-radius:10px">Hidden</span>';
      const systemBadge = cat.isSystem
        ? '<span style="background:#eff6ff;color:#3b82f6;font-size:11px;padding:2px 8px;border-radius:10px">System</span>'
        : '<span style="background:#fef9c3;color:#854d0e;font-size:11px;padding:2px 8px;border-radius:10px">Custom</span>';
      return "<tr>"
        + '<td style="font-size:18px;text-align:center">' + _esc(cat.emoji) + "</td>"
        + "<td><strong>" + _esc(cat.name) + "</strong><div style='font-size:11px;color:var(--muted)'>" + cat.id + "</div></td>"
        + "<td>" + badge + " " + systemBadge + "</td>"
        + '<td style="font-size:13px">' + cat.count + " admin Q&A</td>"
        + "<td style='white-space:nowrap'>"
        + '<a href="/zq-admin/schools/' + school._id + '/faq/cat/' + cat.id + '" class="btn btn-sm btn-blue">✏️ Manage Q&A</a> '
        + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/cat/' + cat.id + '/toggle" style="display:inline">'
        + '<button class="btn btn-sm btn-gray">' + (cat.active ? "Hide" : "Show") + "</button></form> "
        + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/cat/' + cat.id + '/move" style="display:inline">'
        + '<input type="hidden" name="dir" value="up"><button class="btn btn-sm btn-gray" title="Move up">↑</button></form> '
        + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/cat/' + cat.id + '/move" style="display:inline">'
        + '<input type="hidden" name="dir" value="down"><button class="btn btn-sm btn-gray" title="Move down">↓</button></form>'
        + (!cat.isSystem ? ' <form method="POST" action="/zq-admin/schools/' + school._id + '/faq/cat/' + cat.id + '/delete" style="display:inline" onsubmit="return confirm(\'Delete this category?\')"><button class="btn btn-sm btn-red">🗑️</button></form>' : "")
        + "</td>"
        + "</tr>";
    }).join("");

    res.send(layout("FAQ Manager: " + _esc(school.schoolName),
      '<a href="/zq-admin/schools/' + school._id + '" class="back-link">← Back to ' + _esc(school.schoolName) + "</a>\n"
      + ok + err

      + '<div class="panel" style="margin-bottom:16px">'
      + '<div class="panel-head"><h3>❓ Enquiry & FAQ Manager</h3>'
      + '<span style="font-size:13px;color:var(--muted)">' + totalQ + ' admin Q&A · ' + activeQ + ' active</span></div>'

      + '<p style="font-size:13px;color:var(--muted);margin-bottom:14px">'
      + 'Smart questions are generated automatically from the school profile and shown to parents alongside admin-created Q&A - all in the same categories, no labels. '
      + 'Use this panel to add custom questions, rename categories, control ordering, and manage visibility.'
      + "</p>"

      + '<div style="overflow-x:auto"><table>'
      + "<thead><tr><th></th><th>Category</th><th>Status</th><th>Admin Q&A</th><th>Actions</th></tr></thead>"
      + "<tbody>" + catRows + "</tbody>"
      + "</table></div></div>"

      + '<div class="panel">'
      + "<h3>➕ Add a custom category</h3>"
      + '<p style="font-size:13px;color:var(--muted);margin-bottom:12px">Create a new category that does not exist in the system list above (e.g. "Scholarships", "Extra Classes", "School Trips").</p>'
      + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/cat/add">'
      + '<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">'
      + '<div class="fg" style="flex:1;min-width:160px;margin:0"><label>Category name <span style="color:red">*</span></label><input name="name" placeholder="e.g. Scholarships" maxlength="30" required></div>'
      + '<div class="fg" style="width:80px;margin:0"><label>Emoji</label><input name="emoji" placeholder="🎓" maxlength="4"></div>'
      + '<div class="fg" style="width:80px;margin:0"><label>Order</label><input type="number" name="order" value="100" min="0" max="999" style="width:70px"></div>'
      + '<button type="submit" class="btn btn-green" style="margin-bottom:1px">➕ Add category</button>'
      + "</div></form></div>"
    ));
  } catch (err) {
    res.send(layout("Error", '<div class="alert red">' + err.message + "</div>"));
  }
});

// ── Category Q&A detail page ───────────────────────────────────────────────
router.get("/schools/:id/faq/cat/:catId", requireSupplierAdmin, async (req, res) => {
  try {
    const school  = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");
    const catId   = req.params.catId;

    const ok  = req.query.success ? '<div style="background:#dcfce7;color:#16a34a;padding:12px 16px;border-radius:8px;margin-bottom:16px">✅ ' + _esc(req.query.success) + "</div>" : "";
    const err = req.query.error   ? '<div style="background:#fee2e2;color:#dc2626;padding:12px 16px;border-radius:8px;margin-bottom:16px">❌ ' + _esc(req.query.error) + "</div>" : "";

    const sysCat    = SYSTEM_FAQ_CATEGORIES.find(s => s.id === catId);
    const adminCat  = (school.faqCategories || []).find(c => c.id === catId);
    const catName   = adminCat?.name  || sysCat?.name  || catId;
    const catEmoji  = adminCat?.emoji || sysCat?.emoji || "❓";
    const isSystem  = !!sysCat;

    const adminItems = (school.faqItems || [])
      .filter(q => q.categoryId === catId)
      .sort((a, b) => (a.order||0) - (b.order||0));

    // Smart default preview (generated from profile)
    const { default: schoolFAQMod } = await import("../services/schoolFAQ.js").catch(() => ({}));
    let defaultPreview = [];
    if (schoolFAQMod?._generateDefaults) {
      defaultPreview = schoolFAQMod._generateDefaults(school).filter(d => d.categoryId === catId);
    }

    const defRows = defaultPreview.length
      ? defaultPreview.map(d =>
          "<tr style='opacity:.7'>"
          + '<td style="font-size:11px;background:#eff6ff;color:#3b82f6;padding:3px 8px;border-radius:4px;white-space:nowrap">Auto</td>'
          + "<td><em>" + _esc(d.question) + "</em></td>"
          + '<td style="font-size:12px;color:var(--muted)">' + _esc((d.answer||"").slice(0, 80)) + "…</td>"
          + "<td>✅ Active</td><td>-</td>"
          + "</tr>"
        ).join("")
      : "";

    const adminRows = adminItems.map((q, idx) => {
      const active = q.active !== false;
      const attCount = (q.attachments||[]).length + (q.pdfUrl ? 1 : 0);
      const attBadge = attCount > 0 ? ' <span style="background:#e0f2fe;color:#0369a1;font-size:10px;padding:1px 6px;border-radius:8px">📎 ' + attCount + "</span>" : "";
      return "<tr>"
        + '<td style="font-size:11px;background:#fef9c3;color:#854d0e;padding:3px 8px;border-radius:4px;white-space:nowrap">' + (q.isDefault && !q.editedDefault ? "Default" : q.isDefault ? "Edited" : "Admin") + "</td>"
        + "<td><strong>" + _esc(q.question) + "</strong>" + attBadge
        + (q.question.length > 24 ? '<div style="font-size:10px;color:#dc2626">⚠️ Button shows: ' + _esc(q.question.slice(0,24)) + "</div>" : "")
        + "</td>"
        + '<td style="font-size:12px;color:var(--muted)">' + _esc((q.answer||"").slice(0, 80)) + (q.answer?.length > 80 ? "…" : "") + "</td>"
        + "<td>" + (active ? "✅ Active" : "⏸️ Hidden") + "</td>"
        + "<td style='white-space:nowrap'>"
        + '<a href="/zq-admin/schools/' + school._id + '/faq/q/' + q.id + '/edit" class="btn btn-sm btn-blue">✏️ Edit</a> '
        + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/q/' + q.id + '/toggle" style="display:inline"><button class="btn btn-sm btn-gray">' + (active ? "Hide" : "Show") + "</button></form> "
        + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/q/' + q.id + '/move" style="display:inline"><input type="hidden" name="dir" value="up"><button class="btn btn-sm btn-gray" title="Up">↑</button></form> '
        + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/q/' + q.id + '/move" style="display:inline"><input type="hidden" name="dir" value="down"><button class="btn btn-sm btn-gray" title="Down">↓</button></form> '
        + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/q/' + q.id + '/delete" style="display:inline" onsubmit="return confirm(\'Delete this question?\')"><button class="btn btn-sm btn-red">🗑️</button></form>'
        + "</td></tr>";
    }).join("");

    // Other categories for "Move to" dropdown
    const otherCats = SYSTEM_FAQ_CATEGORIES
      .filter(s => s.id !== catId)
      .map(s => '<option value="' + s.id + '">' + s.emoji + " " + s.name + "</option>")
      .join("");

    // Example questions for this category
    const EXAMPLES = {
      fees:       ["What happens if fees are paid late?", "Can fees be paid in installments?", "Is there a registration fee?", "Are fees the same for all grades?"],
      admissions: ["What is the waiting list process?", "Do you have an entry assessment?", "What is the maximum class size?", "Do you accept mid-year transfers?"],
      boarding:   ["What time is lights out?", "Can pupils bring personal items?", "How often can parents visit?", "Is laundry included?"],
      transport:  ["Is transport compulsory?", "What if my area is not on the route?", "What time does the bus leave school?", "Is there a morning and afternoon bus?"],
      academics:  ["What remedial support is available?", "Is there a gifted learner programme?", "How often are parent-teacher meetings?", "What is the homework policy?"],
      facilities: ["Is the swimming pool heated?", "Is there Wi-Fi for pupils?", "What security measures are in place?", "Is there CCTV on campus?"],
      uniforms:   ["Can I buy second-hand uniform?", "Are there PE kit requirements?", "Is there a supplier price list?", "What shoes are required?"],
      calendar:   ["When does the school year start?", "How long is each term?", "When are parent-teacher evenings?", "When is prize giving?"],
      contact:    ["Who is the head of admissions?", "What are weekend office hours?", "Is there a parent WhatsApp group?", "How do I update my contact details?"]
    };
    const examples = EXAMPLES[catId] || ["How does this work?", "Tell me more", "What are the requirements?", "How do I start?"];
    const exBtns = examples.map(q =>
      '<button type="button" style="background:var(--bg);border:.5px solid var(--border);border-radius:6px;padding:5px 10px;font-size:12px;cursor:pointer;margin:3px" '
      + 'onclick="document.getElementById(\'new_q\').value=' + JSON.stringify(q) + ';document.getElementById(\'new_q\').focus()">'
      + _esc(q) + "</button>"
    ).join("");

    res.send(layout(_esc(catEmoji + " " + catName) + " - FAQ", 
      '<a href="/zq-admin/schools/' + school._id + '/faq" class="back-link">← Back to FAQ Manager</a>\n'
      + ok + err

      + '<div class="panel" style="margin-bottom:16px">'
      + '<div class="panel-head"><h3>' + _esc(catEmoji + " " + catName) + "</h3>"
      + '<span style="font-size:13px;color:var(--muted)">' + adminItems.length + " admin questions · " + defaultPreview.length + " auto-generated</span></div>"
      + '<p style="font-size:13px;color:var(--muted);margin-bottom:14px">Auto-generated questions come from the school profile and cannot be edited here. Admin questions appear alongside them. Parents see both together - no labels.</p>'
      + '<div style="overflow-x:auto"><table>'
      + "<thead><tr><th>Source</th><th>Question (button title, max 24 chars)</th><th>Answer preview</th><th>Status</th><th>Actions</th></tr></thead>"
      + "<tbody>" + defRows + adminRows + "</tbody>"
      + "</table></div></div>"

      + '<div class="panel" style="margin-bottom:16px">'
      + "<h3>➕ Add a question to this category</h3>"
      + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/q/add" enctype="multipart/form-data">'
      + '<input type="hidden" name="categoryId" value="' + _esc(catId) + '">'

      + '<div style="margin-bottom:10px"><div style="font-size:12px;font-weight:500;color:var(--muted);margin-bottom:6px">Quick-fill examples:</div>' + exBtns + "</div>"

      + '<div class="fg" style="margin-bottom:6px">'
      + '<label>Question (shown as list button to parents) <span style="color:red">*</span></label>'
      + '<input id="new_q" name="question" maxlength="100" required placeholder="e.g. Can I visit the school?" oninput="document.getElementById(\'q_preview\').textContent=this.value.slice(0,24);document.getElementById(\'q_len\').textContent=this.value.length">'
      + '<div style="font-size:11px;margin-top:3px;color:var(--muted)">Button shows first 24 chars: <strong id="q_preview"></strong> (<span id="q_len">0</span>/100 typed)</div>'
      + "</div>"

      + '<div class="fg" style="margin-bottom:12px">'
      + '<label>Answer (full text shown to parent) <span style="color:red">*</span></label>'
      + '<textarea name="answer" rows="5" required maxlength="2000" placeholder="Type the complete answer. Be specific - include times, numbers, contact details where relevant."></textarea>'
      + "</div>"

      + '<div class="fg" style="margin-bottom:12px">'
      + '<label>📎 Attach files (PDF / PNG / JPG / WEBP) - sent to parent on WhatsApp</label>'
      + '<input type="file" name="attachments" multiple accept=".pdf,.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp,application/pdf">'
      + '<div style="font-size:11px;color:var(--muted);margin-top:3px">Select one or multiple files. Max 10MB each. Sent to parent after text answer.</div>'
      + "</div>"

      + '<div class="fg" style="margin-bottom:14px"><label>Order (0 = first)</label>'
      + '<input type="number" name="order" value="' + adminItems.length + '" min="0" max="999" style="width:90px"></div>'

      + '<button type="submit" class="btn btn-green">➕ Add question</button>'
      + "</form></div>"

      + (adminItems.length > 0
        ? '<div class="panel">'
          + "<h3>📦 Move all questions in this category</h3>"
          + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/cat/' + catId + '/delete">'
          + '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">'
          + '<select name="moveTo" style="flex:1"><option value="">Delete all questions in this category</option>' + otherCats + "</select>"
          + '<button class="btn btn-red" onclick="return confirm(\'Are you sure? This cannot be undone.\')">🗑️ Delete category</button>'
          + "</div></form></div>"
        : "")
    ));
  } catch (err) {
    res.send(layout("Error", '<div class="alert red">' + err.message + "</div>"));
  }
});

// ── Edit question/answer (GET form) ────────────────────────────────────────────
router.get("/schools/:id/faq/q/:qId/edit", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");
    const q = (school.faqItems || []).find(x => x.id === req.params.qId);
    if (!q) return res.redirect("/zq-admin/schools/" + school._id + "/faq");

    const ok  = req.query.success ? '<div style="background:#dcfce7;color:#16a34a;padding:12px 16px;border-radius:8px;margin-bottom:16px">✅ ' + _esc(req.query.success) + "</div>" : "";

    const catOptions = SYSTEM_FAQ_CATEGORIES.map(c =>
      '<option value="' + c.id + '"' + (q.categoryId === c.id ? " selected" : "") + ">" + c.emoji + " " + c.name + "</option>"
    ).concat((school.faqCategories||[]).filter(c=>!SYSTEM_FAQ_CATEGORIES.find(s=>s.id===c.id)).map(c=>
      '<option value="' + _esc(c.id) + '"' + (q.categoryId === c.id ? " selected" : "") + ">" + _esc((c.emoji||"❓") + " " + c.name) + "</option>"
    )).join("");

    // Existing attachments section
    const existingAtts = (q.attachments || []);
    const legacyPdf    = q.pdfUrl ? [{ id:"__legacy__", label: q.pdfLabel||"PDF", url: q.pdfUrl, type:"pdf", originalName: q.pdfLabel||"document.pdf" }] : [];
    const allAtts      = [...existingAtts, ...legacyPdf];

    let attHtml = "";
    if (allAtts.length) {
      attHtml = '<div style="margin-bottom:12px"><p style="font-size:12px;font-weight:600;color:var(--muted);margin-bottom:8px">📎 Existing attachments (sent to parents on WhatsApp):</p>'
        + '<div style="display:flex;flex-direction:column;gap:8px">'
        + allAtts.map(a => {
            const icon = a.type === "image" ? "🖼️" : "📄";
            const isLegacy = a.id === "__legacy__";
            return '<div style="display:flex;align-items:center;gap:10px;background:var(--bg);padding:8px 12px;border-radius:8px;border:.5px solid var(--border)">'
              + '<span>' + icon + '</span>'
              + '<div style="flex:1">'
              + (isLegacy
                  ? '<input type="text" name="pdfLabel" value="' + _esc(a.label) + '" style="width:100%;font-size:12px;border:1px solid var(--border);border-radius:4px;padding:4px 6px" placeholder="Label">'
                  : '<input type="text" name="attLabel[' + _esc(a.id) + ']" value="' + _esc(a.label) + '" style="width:100%;font-size:12px;border:1px solid var(--border);border-radius:4px;padding:4px 6px" placeholder="Label">')
              + '<div style="font-size:11px;color:var(--muted);margin-top:2px">' + _esc(a.originalName||a.url||"") + '</div>'
              + '</div>'
              + (isLegacy
                  ? '<input type="text" name="pdfUrl" value="' + _esc(a.url||"") + '" style="width:220px;font-size:11px;border:1px solid var(--border);border-radius:4px;padding:4px 6px" placeholder="URL">'
                  : '<label style="font-size:11px;color:#dc2626;cursor:pointer;white-space:nowrap"><input type="checkbox" name="removeAttachment" value="' + _esc(a.id) + '"> 🗑️ Remove</label>')
              + '</div>';
          }).join("")
        + "</div></div>";
    }

    const sourceBadge = q.isDefault
      ? (q.editedDefault
          ? '<span style="background:#fef9c3;color:#854d0e;font-size:11px;padding:2px 8px;border-radius:10px;margin-left:8px">Edited</span>'
          : '<span style="background:#eff6ff;color:#3b82f6;font-size:11px;padding:2px 8px;border-radius:10px;margin-left:8px">Default</span>')
      : '<span style="background:#fef9c3;color:#854d0e;font-size:11px;padding:2px 8px;border-radius:10px;margin-left:8px">Admin</span>';

    res.send(layout("Edit Q&A - " + _esc(school.schoolName),
      '<a href="/zq-admin/schools/' + school._id + '/faq/cat/' + q.categoryId + '" class="back-link">← Back</a>\n'
      + ok
      + '<div class="panel">'
      + "<h3>✏️ Edit question and answer " + sourceBadge + "</h3>"
      + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/q/' + q.id + '/edit" enctype="multipart/form-data">'
      + '<div class="fg" style="margin-bottom:12px"><label>Category</label><select name="categoryId">' + catOptions + "</select></div>"
      + '<div class="fg" style="margin-bottom:12px"><label>Question <span style="color:red">*</span></label>'
      + '<input name="question" value="' + _esc(q.question) + '" maxlength="100" required></div>'
      + '<div class="fg" style="margin-bottom:12px"><label>Answer <span style="color:red">*</span></label>'
      + '<textarea name="answer" rows="6" required maxlength="2000">' + _esc(q.answer) + "</textarea></div>"
      + attHtml
      + '<div class="fg" style="margin-bottom:12px"><label>📎 Add more files (PDF / PNG / JPG / WEBP)</label>'
      + '<input type="file" name="attachments" multiple accept=".pdf,.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp,application/pdf">'
      + '<div style="font-size:11px;color:var(--muted);margin-top:3px">New files are added alongside existing ones. Sent to parents after text answer.</div></div>'
      + (existingAtts.length || q.pdfUrl ? "" :
          '<div class="fg" style="margin-bottom:12px"><label>PDF URL (optional - or use file upload above)</label>'
          + '<input type="text" name="pdfUrl" value="' + _esc(q.pdfUrl || "") + '" placeholder="https://..."></div>')
      + '<div class="fg" style="margin-bottom:14px"><label>Order</label>'
      + '<input type="number" name="order" value="' + (q.order || 0) + '" min="0" max="999" style="width:90px"></div>'
      + '<button type="submit" class="btn btn-green">💾 Save changes</button>'
      + "</form></div>"
    ));
  } catch (err) {
    res.send(layout("Error", '<div class="alert red">' + _esc(err.message) + "</div>"));
  }
});

// ── Add category ───────────────────────────────────────────────────────────
router.post("/schools/:id/faq/cat/add", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");
    const name  = String(req.body.name  || "").trim();
    const emoji = String(req.body.emoji || "❓").trim().slice(0, 4) || "❓";
    const order = parseInt(req.body.order || "100", 10);
    if (!name) return res.redirect("/zq-admin/schools/" + school._id + "/faq?error=" + encodeURIComponent("Category name is required."));
    const cats = school.faqCategories || [];
    const id   = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 30);
    if (cats.find(c => c.id === id)) return res.redirect("/zq-admin/schools/" + school._id + "/faq?error=" + encodeURIComponent("A category with that name already exists."));
    cats.push({ id, name, emoji, order, active: true });
    school.faqCategories = cats;
    await school.save();
    res.redirect("/zq-admin/schools/" + school._id + "/faq/cat/" + id + "?success=" + encodeURIComponent("Category created. Add questions to it below."));
  } catch (err) {
    res.redirect("/zq-admin/schools/" + req.params.id + "/faq?error=" + encodeURIComponent(err.message));
  }
});

// ── Toggle category visibility ─────────────────────────────────────────────
router.post("/schools/:id/faq/cat/:catId/toggle", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");
    const catId = req.params.catId;
    const cats  = school.faqCategories || [];
    const existing = cats.find(c => c.id === catId);
    if (existing) {
      existing.active = !existing.active;
    } else {
      // Override a system category visibility
      const sysCat = SYSTEM_FAQ_CATEGORIES.find(s => s.id === catId);
      if (sysCat) cats.push({ id: catId, name: sysCat.name, emoji: sysCat.emoji, order: sysCat.order, active: false });
    }
    school.faqCategories = cats;
    await school.save();
    res.redirect("/zq-admin/schools/" + school._id + "/faq?success=" + encodeURIComponent("Category visibility updated."));
  } catch (err) {
    res.redirect("/zq-admin/schools/" + req.params.id + "/faq?error=" + encodeURIComponent(err.message));
  }
});

// ── Move category up/down ──────────────────────────────────────────────────
router.post("/schools/:id/faq/cat/:catId/move", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");
    const catId = req.params.catId;
    const dir   = req.body.dir === "up" ? -1 : 1;
    // Build merged list, find position, swap orders
    const cats = school.faqCategories || [];
    const existing = cats.find(c => c.id === catId);
    const sysCat   = SYSTEM_FAQ_CATEGORIES.find(s => s.id === catId);
    if (!existing && sysCat) cats.push({ id: catId, name: sysCat.name, emoji: sysCat.emoji, order: sysCat.order, active: true });
    cats.sort((a, b) => (a.order||0) - (b.order||0));
    const idx  = cats.findIndex(c => c.id === catId);
    const swap = idx + dir;
    if (idx >= 0 && swap >= 0 && swap < cats.length) {
      const tmp = cats[idx].order; cats[idx].order = cats[swap].order; cats[swap].order = tmp;
    }
    school.faqCategories = cats;
    await school.save();
    res.redirect("/zq-admin/schools/" + school._id + "/faq?success=" + encodeURIComponent("Category reordered."));
  } catch (err) {
    res.redirect("/zq-admin/schools/" + req.params.id + "/faq?error=" + encodeURIComponent(err.message));
  }
});

// ── Delete category (with move or delete questions) ────────────────────────
router.post("/schools/:id/faq/cat/:catId/delete", requireSupplierAdmin, async (req, res) => {
  try {
    const school  = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");
    const catId   = req.params.catId;
    const moveTo  = String(req.body.moveTo || "").trim();
    const items   = school.faqItems || [];
    if (moveTo) {
      // Move questions to another category
      items.forEach(q => { if (q.categoryId === catId) q.categoryId = moveTo; });
    } else {
      // Delete all questions in this category
      school.faqItems = items.filter(q => q.categoryId !== catId);
    }
    school.faqCategories = (school.faqCategories || []).filter(c => c.id !== catId);
    await school.save();
    const msg = moveTo ? "Category deleted and questions moved." : "Category and all its questions deleted.";
    res.redirect("/zq-admin/schools/" + school._id + "/faq?success=" + encodeURIComponent(msg));
  } catch (err) {
    res.redirect("/zq-admin/schools/" + req.params.id + "/faq?error=" + encodeURIComponent(err.message));
  }
});

// ── FAQ attachment upload helper ──────────────────────────────────────────────
async function _uploadFaqAttachment(file, school, baseUrl) {
  const bucket = getFaqBucket();
  const ext    = path.extname(file.originalname || "").toLowerCase() || ".bin";
  const filename = `faq_${school._id}_${Date.now()}${ext}`;

  await new Promise((resolve, reject) => {
    const uploadStream = bucket.openUploadStream(filename, {
      contentType: file.mimetype,
      metadata: {
        schoolId:     school._id.toString(),
        originalName: file.originalname,
        mimeType:     file.mimetype
      }
    });
    uploadStream.on("finish", resolve);
    uploadStream.on("error",  reject);
    uploadStream.end(file.buffer);
  });

  const url = `${baseUrl}/zq-admin/schools/faq-attach/${filename}`;
  const isImage = file.mimetype.startsWith("image/");

  return {
    id:           _genFaqId(),
    label:        file.originalname || filename,
    url,
    filename,
    originalName: file.originalname || "",
    mimeType:     file.mimetype,
    type:         isImage ? "image" : "pdf",
    uploadedAt:   new Date()
  };
}

// ── Standalone GET /schools/:id/faq/q/add-page ────────────────────────────────
// A dedicated "Add Question" page accessible from profile & edit shortcuts.
router.get("/schools/:id/faq/q/add-page", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const defaultCat = req.query.cat || "contact";
    const err = req.query.error ? '<div style="background:#fee2e2;color:#dc2626;padding:12px 16px;border-radius:8px;margin-bottom:16px">❌ ' + _esc(req.query.error) + "</div>" : "";

    const catOptions = SYSTEM_FAQ_CATEGORIES.map(c =>
      '<option value="' + c.id + '"' + (defaultCat === c.id ? " selected" : "") + ">" + c.emoji + " " + c.name + "</option>"
    ).concat((school.faqCategories||[]).filter(c=>!SYSTEM_FAQ_CATEGORIES.find(s=>s.id===c.id)).map(c=>
      '<option value="' + _esc(c.id) + '"' + (defaultCat === c.id ? " selected" : "") + ">" + _esc((c.emoji||"❓") + " " + c.name) + "</option>"
    )).join("");

    res.send(layout("Add Question - " + _esc(school.schoolName),
      '<a href="/zq-admin/schools/' + school._id + '/faq" class="back-link">← Back to FAQ Manager</a>\n'
      + err
      + '<div class="panel" style="max-width:700px">'
      + '<h3>➕ Add a question - ' + _esc(school.schoolName) + "</h3>"
      + '<form method="POST" action="/zq-admin/schools/' + school._id + '/faq/q/add" enctype="multipart/form-data">'
      + '<div class="fg" style="margin-bottom:12px"><label>Category <span style="color:red">*</span></label><select name="categoryId">' + catOptions + "</select></div>"
      + '<div class="fg" style="margin-bottom:12px"><label>Question (shown to parents) <span style="color:red">*</span></label>'
      + '<input name="question" maxlength="100" required placeholder="e.g. How do I apply for boarding?"></div>'
      + '<div class="fg" style="margin-bottom:12px"><label>Answer (full text) <span style="color:red">*</span></label>'
      + '<textarea name="answer" rows="5" required maxlength="2000" placeholder="Type the complete answer. Include contact details, amounts, times."></textarea></div>'
      + '<div class="fg" style="margin-bottom:12px"><label>📎 Attach files (PDF / PNG / JPG / WEBP) - sent to parent on WhatsApp</label>'
      + '<input type="file" name="attachments" multiple accept=".pdf,.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp,application/pdf">'
      + '<div style="font-size:11px;color:var(--muted);margin-top:3px">You can select multiple files. Max 10MB each. Sent to parent after the text answer.</div></div>'
      + '<div class="fg" style="margin-bottom:14px"><label>Order (0 = first)</label>'
      + '<input type="number" name="order" value="0" min="0" max="999" style="width:90px"></div>'
      + '<button type="submit" class="btn btn-green">➕ Add question</button> '
      + '<a href="/zq-admin/schools/' + school._id + '/faq" class="btn btn-gray">Cancel</a>'
      + "</form></div>"
    ));
  } catch (err) {
    res.send(layout("Error", '<div class="alert red">' + _esc(err.message) + "</div>"));
  }
});

// ── Add question (POST) - supports multi-file attachments ─────────────────────
router.post("/schools/:id/faq/q/add",
  requireSupplierAdmin,
  faqAttachUpload.array("attachments", 10),
  async (req, res) => {
  try {
    const school     = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");
    const question   = String(req.body.question || "").trim();
    const answer     = String(req.body.answer || "").trim();
    const categoryId = String(req.body.categoryId || "contact").trim();
    const pdfUrl     = String(req.body.pdfUrl || "").trim();
    const pdfLabel   = String(req.body.pdfLabel || "").trim();
    const order      = parseInt(req.body.order || "0", 10);

    if (!question || !answer) {
      return res.redirect("/zq-admin/schools/" + school._id + "/faq/cat/" + categoryId + "?error=" + encodeURIComponent("Question and answer are required."));
    }
    const items = school.faqItems || [];
    if (items.length >= 100) {
      return res.redirect("/zq-admin/schools/" + school._id + "/faq/cat/" + categoryId + "?error=" + encodeURIComponent("Maximum 100 questions per school."));
    }

    // Upload attached files to GridFS
    const baseUrl = (process.env.APP_BASE_URL || `https://${req.headers.host}`).replace(/\/$/, "");
    const attachments = [];
    for (const file of (req.files || [])) {
      try {
        const att = await _uploadFaqAttachment(file, school, baseUrl);
        attachments.push(att);
      } catch (uploadErr) {
        console.error("[FAQ attach upload]", uploadErr.message);
      }
    }

    items.push({
      id:          _genFaqId(),
      categoryId,
      question,
      answer,
      pdfUrl:      pdfUrl || undefined,
      pdfLabel:    pdfLabel || undefined,
      attachments,
      active:      true,
      order,
      isDefault:   false
    });
    school.faqItems = items;
    school.markModified("faqItems");
    await school.save();
    res.redirect("/zq-admin/schools/" + school._id + "/faq/cat/" + categoryId + "?success=" + encodeURIComponent("Question added." + (attachments.length ? ` ${attachments.length} file(s) attached.` : "")));
  } catch (err) {
    res.redirect("/zq-admin/schools/" + req.params.id + "/faq?error=" + encodeURIComponent(err.message));
  }
});

// ── Edit question/answer (POST) - supports file upload ─────────────────────────
router.post("/schools/:id/faq/q/:qId/edit",
  requireSupplierAdmin,
  faqAttachUpload.array("attachments", 10),
  async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");
    const q = (school.faqItems || []).find(x => x.id === req.params.qId);
    if (!q) return res.redirect("/zq-admin/schools/" + school._id + "/faq");

    q.categoryId = String(req.body.categoryId || q.categoryId).trim();
    q.question   = String(req.body.question   || q.question).trim();
    q.answer     = String(req.body.answer     || q.answer).trim();
    q.pdfUrl     = String(req.body.pdfUrl     || "").trim() || undefined;
    q.pdfLabel   = String(req.body.pdfLabel   || "").trim() || undefined;
    q.order      = parseInt(req.body.order ?? q.order, 10);
    if (q.isDefault) { q.editedDefault = true; }

    // Remove attachments the admin marked for deletion
    const toRemove = new Set(
      Array.isArray(req.body.removeAttachment)
        ? req.body.removeAttachment
        : (req.body.removeAttachment ? [req.body.removeAttachment] : [])
    );
    if (toRemove.size > 0) {
      q.attachments = (q.attachments || []).filter(a => !toRemove.has(a.id));
    }

    // Upload new files
    const baseUrl = (process.env.APP_BASE_URL || `https://${req.headers.host}`).replace(/\/$/, "");
    const newAtts = [];
    for (const file of (req.files || [])) {
      try {
        const att = await _uploadFaqAttachment(file, school, baseUrl);
        newAtts.push(att);
      } catch (uploadErr) {
        console.error("[FAQ attach upload]", uploadErr.message);
      }
    }
    if (newAtts.length) {
      q.attachments = [...(q.attachments || []), ...newAtts];
    }

    // Update attachment labels if supplied
    const labelMap = req.body.attLabel || {};
    if (typeof labelMap === "object") {
      (q.attachments || []).forEach(a => {
        if (labelMap[a.id]) a.label = String(labelMap[a.id]).trim().slice(0, 80) || a.label;
      });
    }

    school.markModified("faqItems");
    await school.save();
    res.redirect("/zq-admin/schools/" + school._id + "/faq/cat/" + q.categoryId + "?success=" + encodeURIComponent("Question updated."));
  } catch (err) {
    res.redirect("/zq-admin/schools/" + req.params.id + "/faq?error=" + encodeURIComponent(err.message));
  }
});

// ── Toggle question active ─────────────────────────────────────────────────
router.post("/schools/:id/faq/q/:qId/toggle", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");
    const q = (school.faqItems || []).find(x => x.id === req.params.qId);
    if (q) { q.active = !q.active; await school.save(); }
    res.redirect("/zq-admin/schools/" + school._id + "/faq/cat/" + (q?.categoryId || "") + "?success=" + encodeURIComponent("Question " + (q?.active ? "activated" : "hidden") + "."));
  } catch (err) {
    res.redirect("/zq-admin/schools/" + req.params.id + "/faq?error=" + encodeURIComponent(err.message));
  }
});

// ── Delete question ────────────────────────────────────────────────────────
router.post("/schools/:id/faq/q/:qId/delete", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");
    const q = (school.faqItems || []).find(x => x.id === req.params.qId);
    const catId = q?.categoryId || "";
    school.faqItems = (school.faqItems || []).filter(x => x.id !== req.params.qId);
    await school.save();
    res.redirect("/zq-admin/schools/" + school._id + "/faq/cat/" + catId + "?success=" + encodeURIComponent("Question deleted."));
  } catch (err) {
    res.redirect("/zq-admin/schools/" + req.params.id + "/faq?error=" + encodeURIComponent(err.message));
  }
});

// ── Move question up/down ──────────────────────────────────────────────────
router.post("/schools/:id/faq/q/:qId/move", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");
    const q    = (school.faqItems || []).find(x => x.id === req.params.qId);
    if (!q) return res.redirect("/zq-admin/schools/" + school._id + "/faq");
    const dir  = req.body.dir === "up" ? -1 : 1;
    const cats = (school.faqItems || []).filter(x => x.categoryId === q.categoryId).sort((a,b) => (a.order||0)-(b.order||0));
    const idx  = cats.findIndex(x => x.id === q.id);
    const swap = idx + dir;
    if (idx >= 0 && swap >= 0 && swap < cats.length) { const tmp = cats[idx].order; cats[idx].order = cats[swap].order; cats[swap].order = tmp; }
    await school.save();
    res.redirect("/zq-admin/schools/" + school._id + "/faq/cat/" + q.categoryId + "?success=" + encodeURIComponent("Question reordered."));
  } catch (err) {
    res.redirect("/zq-admin/schools/" + req.params.id + "/faq?error=" + encodeURIComponent(err.message));
  }
});


// ─────────────────────────────────────────────────────────────────────────────
// SMART LINK FLYER UPLOAD
// POST /zq-admin/schools/:id/flyer/add
// Accepts PNG/JPG/WEBP. Stores in GridFS bucket "schoolFlyers".
// The serving URL is public so WhatsApp/Meta can fetch it.
// ─────────────────────────────────────────────────────────────────────────────
router.post("/schools/:id/flyer/add",
  requireSupplierAdmin,
  flyerUpload.single("flyerFile"),
  async (req, res) => {
    try {
      const school = await SchoolProfile.findById(req.params.id);
      if (!school) return res.redirect("/zq-admin/schools");
      if (!req.file) throw new Error("Please select an image file to upload.");

      const label    = (req.body.label?.trim()) || "School Flyer";
      const ext      = req.file.mimetype === "image/png" ? "png" : req.file.mimetype === "image/webp" ? "webp" : "jpg";
      const filename = `${school._id}_flyer_${Date.now()}.${ext}`;
      const bucket   = getFlyerBucket();

      await new Promise((resolve, reject) => {
        const uploadStream = bucket.openUploadStream(filename, {
          contentType: req.file.mimetype,
          metadata: { schoolId: school._id.toString(), schoolName: school.schoolName, label, mimeType: req.file.mimetype }
        });
        uploadStream.on("finish", resolve);
        uploadStream.on("error",  reject);
        uploadStream.end(req.file.buffer);
      });

      const baseUrl = process.env.APP_BASE_URL || `https://${req.headers.host}`;
      const fileUrl = `${baseUrl}/zq-admin/schools/flyer/${filename}`;

      school.smartLinkFlyers = school.smartLinkFlyers || [];
      school.smartLinkFlyers.push({ label, url: fileUrl, mimeType: req.file.mimetype, addedAt: new Date() });
      school.markModified("smartLinkFlyers");
      await school.save();

      const sizeMB = (req.file.size / 1024 / 1024).toFixed(2);
      res.redirect(`/zq-admin/schools/${req.params.id}?success=` +
        encodeURIComponent(`Flyer "${label}" uploaded (${sizeMB} MB). Parents will see it when they open your WhatsApp link.`));
    } catch (err) {
      res.redirect(`/zq-admin/schools/${req.params.id}?error=${encodeURIComponent(err.message)}`);
    }
  }
);

// ── POST /zq-admin/schools/:id/flyer/:index/delete ───────────────────────────
router.post("/schools/:id/flyer/:index/delete", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");

    const idx = parseInt(req.params.index);
    if (!isNaN(idx) && school.smartLinkFlyers?.[idx]) {
      const flyer = school.smartLinkFlyers[idx];
      // Delete from GridFS
      try {
        const urlParts = flyer.url.split("/flyer/");
        if (urlParts.length > 1) {
          const filename = urlParts[1];
          const bucket   = getFlyerBucket();
          const files    = await bucket.find({ filename }).toArray();
          if (files.length > 0) await bucket.delete(files[0]._id);
        }
      } catch (gfsErr) {
        console.error("[Flyer GFS Delete]", gfsErr.message);
      }
      school.smartLinkFlyers.splice(idx, 1);
      school.markModified("smartLinkFlyers");
      await school.save();
    }
    res.redirect(`/zq-admin/schools/${req.params.id}?success=${encodeURIComponent("Flyer removed.")}`);
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}?error=${encodeURIComponent(err.message)}`);
  }
});

// [Apply routes moved to routes/schoolApplyRouter.js - mount at root: app.use('/', schoolApplyRouter)]

// ─────────────────────────────────────────────────────────────────────────────
// APPLY QR & SETTINGS
// GET  /zq-admin/schools/:id/apply-qr  → show application link & QR settings
// POST /zq-admin/schools/:id/apply-qr  → save changes
// ─────────────────────────────────────────────────────────────────────────────
router.get("/schools/:id/apply-qr", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const ok  = req.query.success ? `<div style="background:#dcfce7;color:#16a34a;padding:14px;border-radius:8px;margin-bottom:16px">✅ ${esc(req.query.success)}</div>` : "";
    const err = req.query.error   ? `<div style="background:#fee2e2;color:#dc2626;padding:14px;border-radius:8px;margin-bottom:16px">❌ ${esc(req.query.error)}</div>`   : "";

    const af        = school.applicationForm || {};
    const webFormUrl = `https://cripfcnt.com/apply/school/${school._id}`;
    const waLink    = "https://wa.me/" + (process.env.WHATSAPP_BOT_NUMBER || "263771143904").replace(/\D/g,"")
                      + "?text=" + encodeURIComponent("ZQ:SCHOOL:" + school._id);
    const qrApi     = "https://api.qrserver.com/v1/create-qr-code/?size=200x200&data="
                      + encodeURIComponent(waLink) + "&color=085041&bgcolor=FFFFFF&qzone=2";

    const gradeOpts = (af.gradeOptions || []).join(", ");

    res.send(layout(`Apply QR: ${esc(school.schoolName)}`, `
      <a href="/zq-admin/schools/${school._id}" class="back-link">← Back to ${esc(school.schoolName)}</a>
      ${ok}${err}

      <!-- ── APPLICATION LINKS ─────────────────────────────────────────── -->
      <div class="panel" style="margin-bottom:16px">
        <h3>📝 Application Links &amp; QR Code</h3>

        <div style="display:grid;grid-template-columns:1fr auto;gap:16px;align-items:start;margin-bottom:20px">
          <div>
            <p style="font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px">Web Application Form URL</p>
            <code style="display:block;background:#f0fdf4;padding:10px 14px;border-radius:8px;font-size:13px;word-break:break-all;border:1px solid #bbf7d0">${webFormUrl}</code>
            <div style="display:flex;gap:8px;margin-top:8px">
              <button onclick="navigator.clipboard.writeText('${webFormUrl}');this.textContent='✅ Copied!';setTimeout(()=>this.textContent='📋 Copy URL',1800)"
                style="padding:6px 14px;background:#16a34a;color:white;border:none;border-radius:6px;font-size:12px;cursor:pointer">📋 Copy URL</button>
              <a href="${webFormUrl}" target="_blank" style="padding:6px 14px;background:#1d4ed8;color:white;border-radius:6px;font-size:12px;text-decoration:none">🔗 Open Form</a>
            </div>
            <p style="font-size:11px;color:var(--muted);margin-top:6px">Share this URL with parents via email, social media, or website.</p>
          </div>
          <div style="text-align:center">
            <img src="${qrApi}" alt="Apply QR Code" style="width:120px;height:120px;border:1px solid #bbf7d0;border-radius:8px;padding:4px">
            <div style="margin-top:6px">
              <a href="https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(waLink)}&color=085041&bgcolor=FFFFFF&qzone=2" download="apply-qr.png" target="_blank"
                style="font-size:11px;color:#1d4ed8;text-decoration:none">⬇ Download QR</a>
            </div>
            <p style="font-size:10px;color:var(--muted);margin-top:3px">Scan to apply on WhatsApp</p>
          </div>
        </div>

        <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:12px 16px;margin-top:4px">
          <p style="font-size:12px;color:#1e40af;margin:0">
            💡 <strong>How it works:</strong> Parents scan the QR code or open the web URL.
            The web form collects name, phone, grade and submits to your school.
            The WhatsApp link opens the ZimQuote bot where they can apply, ask questions and view fees.
          </p>
        </div>
      </div>

      <!-- ── APPLICATION FORM SETTINGS ─────────────────────────────────── -->
      <div class="panel" style="max-width:800px">
        <h3>⚙️ Application Form Settings</h3>
        <p style="font-size:13px;color:var(--muted);margin-bottom:20px">
          These settings control the web application form and the WhatsApp apply flow shown to parents.
        </p>

        <form method="POST" action="/zq-admin/schools/${school._id}/apply-qr" class="edit-form">

          <div class="form-grid">
            <div class="fg">
              <label>Intake Year / Label</label>
              <input name="afIntakeYear" value="${esc(af.intakeYear || "")}" placeholder="e.g. 2027 Form 1 Intake" />
              <span style="font-size:11px;color:var(--muted)">Shown at top of apply form</span>
            </div>
            <div class="fg">
              <label>Notify Email (receives completed applications)</label>
              <input name="afNotifyEmail" type="email"
                     value="${esc(af.notifyEmail || school.email || "")}" placeholder="admin@school.co.zw" />
              <span style="font-size:11px;color:var(--muted)">We send form submissions here</span>
            </div>
            <div class="fg full">
              <label>Grade / Form Options (comma-separated)</label>
              <input name="afGradeOptions" value="${esc(gradeOpts)}"
                     placeholder="e.g. ECD A, Grade 1, Form 1, Form 2, Form 3, Form 4" />
              <span style="font-size:11px;color:var(--muted)">Shown as a selection list to parents on WhatsApp</span>
            </div>
            <div class="fg full">
              <label>Online Application / Registration Link</label>
              <input name="registrationLink" value="${esc(school.registrationLink || "")}"
                     placeholder="e.g. https://forms.gle/abc123 or https://stjohns.ac.zw/apply" />
              <span style="font-size:11px;color:var(--muted)">Optional external form link. Parents who tap "Apply Online" are sent here.</span>
            </div>
            <div class="fg full">
              <label>Application Form PDF URL (printable - sent to parents via WhatsApp)</label>
              <input name="afRawFormUrl" value="${esc(af.rawFormUrl || school.applicationFormUrl || "")}"
                     placeholder="https://..." />
              ${(af.rawFormUrl || school.applicationFormUrl)
                ? `<span style="font-size:11px;color:#16a34a">✅ PDF set - <a href="${esc(af.rawFormUrl || school.applicationFormUrl)}" target="_blank">Preview</a></span>`
                : `<span style="font-size:11px;color:var(--muted)">Paste a public PDF URL or upload via the Brochures panel</span>`}
            </div>
          </div>

          <div style="margin-top:4px;padding:12px 16px;background:#fefce8;border:1px solid #fde68a;border-radius:8px;margin-bottom:16px">
            <p style="font-size:12px;color:#92400e;margin:0">
              ⚠️ <strong>Admissions Open/Closed</strong> is controlled from the school profile page.
              <a href="/zq-admin/schools/${school._id}" style="color:#1d4ed8">Go to profile →</a>
            </p>
          </div>

          <div class="form-actions">
            <button type="submit" class="btn btn-green">&#x1F4BE; Save Settings</button>
            <a href="/zq-admin/schools/${school._id}" class="btn btn-gray">Cancel</a>
          </div>
        </form>
      </div>

      <!-- Brochures quick-view panel -->
      <div class="panel">
        <div class="panel-head">
          <h3>&#x1F4C4; Brochures, Documents &amp; Pictures (${(school.brochures||[]).length})</h3>
          <a href="/zq-admin/schools/${school._id}/brochures" class="btn btn-sm btn-blue">&#x270F; Manage All Files</a>
        </div>
        <p style="font-size:13px;color:var(--muted);margin-bottom:14px;line-height:1.6">
          These files are sent automatically to every parent who opens your school WhatsApp link.
          PDFs are sent as downloadable documents; images are sent as WhatsApp photos.
        </p>
        ${(school.brochures||[]).length ? `
        <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px">
          <thead><tr style="background:var(--surface2)">
            <th style="padding:8px 10px;text-align:left">Type</th>
            <th style="padding:8px 10px;text-align:left">Name</th>
            <th style="padding:8px 10px;text-align:left">View</th>
          </tr></thead>
          <tbody>
            ${(school.brochures||[]).map(b => {
              const isImg = b.isImage || /\.(jpg|jpeg|png|webp)$/i.test(b.url);
              return `<tr style="border-bottom:1px solid var(--border)">
                <td style="padding:8px 10px">${isImg ? '<span style="background:#eff6ff;color:#1d4ed8;padding:2px 7px;border-radius:8px;font-size:11px;font-weight:600">IMAGE</span>' : '<span style="background:#fef3c7;color:#92400e;padding:2px 7px;border-radius:8px;font-size:11px;font-weight:600">PDF</span>'}</td>
                <td style="padding:8px 10px;font-weight:500">${esc(b.label)}</td>
                <td style="padding:8px 10px"><a href="${esc(b.url)}" target="_blank" style="font-size:12px;color:#1d4ed8">View &#x2192;</a></td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>` : '<p style="font-size:13px;color:var(--muted)">No files uploaded yet. Use <strong>Manage All Files</strong> above to upload your first brochure or picture.</p>'}
        <a href="/zq-admin/schools/${school._id}/brochures" class="btn btn-blue">&#x2B06; Upload New Brochure / Picture</a>
      </div>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${esc(err.message)}</div>`));
  }
});

router.post("/schools/:id/apply-qr", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id);
    if (!school) return res.redirect("/zq-admin/schools");

    const afIntakeYear   = (req.body.afIntakeYear   || "").trim();
    const afNotifyEmail  = (req.body.afNotifyEmail  || "").trim();
    const afGradeOptions = (req.body.afGradeOptions || "").split(",").map(s => s.trim()).filter(Boolean);
    const afRawFormUrl   = (req.body.afRawFormUrl   || "").trim();
    const registrationLink = (req.body.registrationLink || "").trim();

    const existingAf = school.applicationForm || {};
    school.applicationForm = {
      ...existingAf,
      intakeYear:   afIntakeYear   || existingAf.intakeYear   || "",
      notifyEmail:  afNotifyEmail  || existingAf.notifyEmail  || "",
      gradeOptions: afGradeOptions.length ? afGradeOptions : (existingAf.gradeOptions || []),
      rawFormUrl:   afRawFormUrl   || existingAf.rawFormUrl   || ""
    };
    school.markModified("applicationForm");
    if (afRawFormUrl) school.applicationFormUrl = afRawFormUrl;
    if (registrationLink) school.registrationLink = registrationLink;

    await school.save();

    res.redirect(`/zq-admin/schools/${school._id}/apply-qr?success=${encodeURIComponent("Application settings saved successfully!")}`);
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}/apply-qr?error=${encodeURIComponent(err.message)}`);
  }
});


// ─────────────────────────────────────────────────────────────────────────────
// SCHOOL SMART LINK CONTACTS VIEWER
// GET  /zq-admin/schools/:id/contacts        → all visitors (SchoolContact records)
// GET  /zq-admin/schools/:id/contacts/export → CSV download
// GET  /zq-admin/schools/:id/contact-settings → canViewContacts toggle
// POST /zq-admin/schools/:id/contact-settings → save flag
// ─────────────────────────────────────────────────────────────────────────────

router.get("/schools/:id/contacts", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const page     = Math.max(0, parseInt(req.query.page || "0", 10));
    const pageSize = 50;

    const [total, contacts] = await Promise.all([
      SchoolContact.countDocuments({ schoolId: school._id }),
      SchoolContact.find({ schoolId: school._id })
        .sort({ lastSeen: -1 })
        .skip(page * pageSize)
        .limit(pageSize)
        .lean()
    ]);

    const totalPages = Math.ceil(total / pageSize);
    const srcLabel = { profile:"Profile link", apply:"Apply link", enquiry:"Enquiry", brochure:"Brochure" };
    const statusColor = { new:"gray", contacted:"blue", enrolled:"green", not_interested:"red" };

    const successMsg = req.query.success
      ? `<div style="background:#dcfce7;color:#16a34a;padding:12px 16px;border-radius:8px;margin-bottom:16px">✅ ${esc(req.query.success)}</div>`
      : "";

    res.send(layout(`School: ${esc(school.schoolName)} - Contacts`, `
      <a href="/zq-admin/schools/${school._id}" class="back-link">← Back to School</a>
      ${successMsg}

      <div class="panel">
        <div class="panel-head" style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:10px">
          <div>
            <h3>👥 Smart Link Contacts - ${esc(school.schoolName)}</h3>
            <p style="font-size:12px;color:var(--muted);margin:4px 0 0">
              Every parent who opened this school's smart link, applied, or sent an enquiry.
              ${school.canViewContacts ? badge("Chatbot Access ON", "green") : badge("Chatbot Access OFF", "gray")}
            </p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <a href="/zq-admin/schools/${school._id}/contacts/export" class="btn btn-gray" style="font-size:13px">⬇ Export CSV</a>
            <a href="/zq-admin/schools/${school._id}/contact-settings" class="btn btn-purple" style="font-size:13px">⚙️ Contact Settings</a>
          </div>
        </div>

        ${!total ? `
        <div style="padding:40px;text-align:center;color:var(--muted)">
          <div style="font-size:40px;margin-bottom:12px">📭</div>
          <p>No contacts recorded yet.</p>
          <p style="font-size:12px;margin-top:8px">Contacts are captured automatically when a parent opens the school's smart link.</p>
        </div>` : `

        <div style="display:flex;gap:16px;margin-bottom:16px;flex-wrap:wrap">
          ${stat(total, "Total contacts", "blue")}
          ${stat(contacts.filter(c => c.converted).length + (page > 0 ? "+" : ""), "Applications (this page)", "green")}
          ${stat(contacts.filter(c => c.source === "apply").length + (page > 0 ? "+" : ""), "Apply link opens (this page)", "")}
        </div>

        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Phone</th>
              <th>Name</th>
              <th>Source</th>
              <th>Grade interest</th>
              <th>Views</th>
              <th>First seen</th>
              <th>Last seen</th>
              <th>Applied</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${contacts.map((c, i) => {
              const dispPhone = c.phone.startsWith("263") ? "0" + c.phone.slice(3) : c.phone;
              const firstName = c.parentName || c.name || "-";
              const firstD = new Date(c.firstSeen).toLocaleDateString("en-GB", { day:"numeric", month:"short", year:"2-digit" });
              const lastD  = new Date(c.lastSeen).toLocaleDateString("en-GB", { day:"numeric", month:"short", year:"2-digit" });
              return `
              <tr>
                <td style="color:var(--muted);font-size:12px">${page * pageSize + i + 1}</td>
                <td><a href="/zq-admin/search-logs/contact/${esc(c.phone)}" class="btn-link" style="font-weight:600">${esc(dispPhone)}</a></td>
                <td style="font-size:13px">${esc(firstName)}</td>
                <td>${badge(srcLabel[c.source] || c.source, c.source === "apply" ? "green" : c.source === "enquiry" ? "blue" : "gray")}</td>
                <td style="font-size:12px;color:var(--muted)">${esc(c.gradeInterest || "-")}</td>
                <td>${c.viewCount}</td>
                <td style="font-size:12px;color:var(--muted)">${firstD}</td>
                <td style="font-size:12px;color:var(--muted)">${lastD}</td>
                <td>${c.converted ? badge("✅ Yes", "green") : badge("No", "gray")}</td>
                <td>${badge(c.status || "new", statusColor[c.status] || "gray")}</td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>

        ${totalPages > 1 ? `
        <div style="display:flex;gap:8px;justify-content:center;padding:16px 0;flex-wrap:wrap">
          ${page > 0 ? `<a href="?page=${page-1}" class="btn btn-gray">← Prev</a>` : ""}
          <span style="padding:8px 12px;font-size:13px;color:var(--muted)">Page ${page+1} of ${totalPages}</span>
          ${page < totalPages-1 ? `<a href="?page=${page+1}" class="btn btn-blue">Next →</a>` : ""}
        </div>` : ""}
        `}
      </div>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${err.message}</div>`));
  }
});

router.get("/schools/:id/contacts/export", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.status(404).send("Not found");

    const contacts = await SchoolContact.find({ schoolId: school._id })
      .sort({ lastSeen: -1 }).lean();

    const rows = [
      ["Phone", "Display Phone", "Parent Name", "Student Name", "Grade Interest", "Source", "Views", "First Seen", "Last Seen", "Applied", "Status"]
    ];
    for (const c of contacts) {
      const disp = c.phone.startsWith("263") ? "0" + c.phone.slice(3) : c.phone;
      rows.push([
        c.phone, disp,
        c.parentName || c.name || "",
        c.studentName || "",
        c.gradeInterest || "",
        c.source || "",
        c.viewCount,
        c.firstSeen ? new Date(c.firstSeen).toISOString().slice(0,10) : "",
        c.lastSeen  ? new Date(c.lastSeen).toISOString().slice(0,10)  : "",
        c.converted ? "Yes" : "No",
        c.status || "new"
      ]);
    }

    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g,'""')}"`).join(",")).join("\n");
    const filename = `${school.schoolName.replace(/\s+/g,"_")}_contacts_${new Date().toISOString().slice(0,10)}.csv`;
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (err) {
    res.status(500).send(err.message);
  }
});

// ── School contact settings (canViewContacts toggle) ─────────────────────────
router.get("/schools/:id/contact-settings", requireSupplierAdmin, async (req, res) => {
  try {
    const school = await SchoolProfile.findById(req.params.id).lean();
    if (!school) return res.redirect("/zq-admin/schools");

    const successMsg = req.query.success
      ? `<div style="background:#dcfce7;color:#16a34a;padding:12px 16px;border-radius:8px;margin-bottom:16px">✅ ${esc(req.query.success)}</div>`
      : "";

    res.send(layout(`School: ${esc(school.schoolName)} - Contact Settings`, `
      <a href="/zq-admin/schools/${school._id}" class="back-link">← Back to School</a>
      ${successMsg}

      <div class="panel" style="max-width:600px">
        <div class="panel-head">
          <h3>⚙️ Contact Database Settings - ${esc(school.schoolName)}</h3>
        </div>

        <div style="background:#fef9c3;color:#a16207;border-radius:8px;padding:12px 16px;margin-bottom:18px;font-size:13px;line-height:1.6">
          <strong>Admin-only setting.</strong> The school admin can only enable the chatbot
          contact viewer if Typhon grants access here. Schools cannot self-enable this feature.
        </div>

        <form method="POST" action="/zq-admin/schools/${school._id}/contact-settings">
          <table style="width:100%;border-collapse:collapse;margin-bottom:20px">
            <thead>
              <tr>
                <th style="text-align:left;padding:10px 12px;background:#f8fafc;border-bottom:2px solid #e2e8f0;font-size:11px;color:#64748b;text-transform:uppercase">Feature</th>
                <th style="text-align:left;padding:10px 12px;background:#f8fafc;border-bottom:2px solid #e2e8f0;font-size:11px;color:#64748b;text-transform:uppercase">What it does</th>
                <th style="text-align:center;padding:10px 12px;background:#f8fafc;border-bottom:2px solid #e2e8f0;font-size:11px;color:#64748b;text-transform:uppercase">Enabled</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td style="padding:14px 12px;font-weight:600">👥 Chatbot contact viewer</td>
                <td style="padding:14px 12px;color:#64748b;font-size:13px">
                  School admin can type <strong>"my contacts"</strong> in the WhatsApp bot to see
                  a paginated list of all parents who opened their smart link, applied, or sent an enquiry.
                  Shows phone, name (if captured), source, and date.
                </td>
                <td style="padding:14px 12px;text-align:center">
                  <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer">
                    <input type="checkbox" name="canViewContacts" value="true"
                           ${school.canViewContacts ? "checked" : ""}
                           style="width:18px;height:18px;cursor:pointer" />
                    <span style="font-size:13px">${school.canViewContacts ? badge("Enabled", "green") : badge("Disabled", "gray")}</span>
                  </label>
                </td>
              </tr>
            </tbody>
          </table>

          <div style="display:flex;gap:10px">
            <button type="submit" class="btn btn-purple">💾 Save Settings</button>
            <a href="/zq-admin/schools/${school._id}/contacts" class="btn btn-gray">👥 View Contacts</a>
            <a href="/zq-admin/schools/${school._id}" class="btn btn-gray">Cancel</a>
          </div>
        </form>
      </div>
    `));
  } catch (err) {
    res.send(layout("Error", `<div class="alert red">${err.message}</div>`));
  }
});

router.post("/schools/:id/contact-settings", requireSupplierAdmin, async (req, res) => {
  try {
    const canViewContacts = req.body.canViewContacts === "true";
    await SchoolProfile.findByIdAndUpdate(req.params.id, { $set: { canViewContacts } });
    const school = await SchoolProfile.findById(req.params.id).lean();
    const msg = canViewContacts
      ? `Chatbot contact viewer enabled for ${school?.schoolName || "this school"}`
      : `Chatbot contact viewer disabled for ${school?.schoolName || "this school"}`;
    res.redirect(`/zq-admin/schools/${req.params.id}/contact-settings?success=${encodeURIComponent(msg)}`);
  } catch (err) {
    res.redirect(`/zq-admin/schools/${req.params.id}/contact-settings?error=${encodeURIComponent(err.message)}`);
  }
});

export default router;