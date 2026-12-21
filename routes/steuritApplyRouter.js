// routes/steuritApplyRouter.js
// ─────────────────────────────────────────────────────────────────────────────
// ST EURIT INTERNATIONAL SCHOOL - WEBSITE APPLICATION ENDPOINT (PAID)
//
// A website application is now only "submitted" (school notified) AFTER the
// parent pays the registration fee by Paynow (EcoCash) or Stripe (card).
//
// Flow:
//   1. Website posts the form  →  /apply/steurit/web-form  (or JSON /apply/steurit/web)
//      → we SAVE a pending SteuritApplication and REDIRECT the parent to a
//        branded pay page. Nothing is emailed to the school yet.
//   2. Pay page  /apply/steurit/pay/:ref  → EcoCash prompt (poll) or card (Stripe).
//   3. On payment success (poll, Stripe success page, or Stripe webhook) we fire
//      the school notification + emails ONCE, and email the parent a receipt.
//
// MOUNTED IN server.js (before zq-admin), unchanged:
//   import steuritApplyRouter from "./routes/steuritApplyRouter.js";
//   app.use("/", steuritApplyRouter);
//
// The Stripe webhook (routes/stripe_webhook.js) calls completeSteuritApplication()
// for meta.type === "steurit_application".
//
// .env:
//   STEURIT_APPLICATION_FEE=100              registration fee (USD), default 100
//   STEURIT_PAY_BASE=https://cripfcnt.com    public base for pay links (falls back to SITE_URL)
//   STEURIT_NOTIFY_EMAIL=info@zimqoute.co.zw  school inbox (unchanged)
//   STEURIT_SCHOOL_ID=<mongo id>             pin the school profile (unchanged)
//   STRIPE_SECRET_KEY / Paynow keys          already configured for payments.js
// ─────────────────────────────────────────────────────────────────────────────

import express from "express";
import nodemailer from "nodemailer";
import crypto from "crypto";
import Stripe from "stripe";
import paynow from "../services/paynow.js";

const router = express.Router();

const NOTIFY_EMAIL = process.env.STEURIT_NOTIFY_EMAIL || "info@zimqoute.co.zw";
const FROM_DISPLAY = "ZimQuote Schools <info@zimqoute.co.zw>";
const REPLY_TO     = "info@zimqoute.co.zw";
const SCHOOL_NAME  = "St Eurit International School";

const APP_FEE  = Number(process.env.STEURIT_APPLICATION_FEE || 100);
const PAY_BASE = (process.env.STEURIT_PAY_BASE || process.env.SITE_URL || "https://cripfcnt.com").replace(/\/$/, "");
const stripe   = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

const ALLOWED_ORIGINS = [
  "https://steuritinternationalschool.org.zw",
  "https://www.steuritinternationalschool.org.zw",
  "https://steuritinternationalschool.org",
  "https://www.steuritinternationalschool.org",
  "http://localhost:5500",
  "http://127.0.0.1:5500"
];

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
const newRef = () => `SAP-${crypto.randomUUID()}`;
// Normalise a Zimbabwe number to 2637........ (digits only) and to local 07.......
function toFull(phone) { const d = String(phone || "").replace(/\D/g, ""); return d.startsWith("0") ? "263" + d.slice(1) : d; }
function toLocal(phone) { let d = String(phone || "").replace(/\D/g, ""); if (d.startsWith("263")) d = "0" + d.slice(3); return d; }

function applyCors(req, res) {
  const origin = req.headers.origin || "";
  if (origin && !ALLOWED_ORIGINS.includes(origin)) console.warn(`[STEURIT APPLY] ⚠ origin not in allowlist: "${origin}"`);
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
}

// ── SELF-CONTAINED MAILER (same SMTP pattern as before) ──────────────────────
function _makeTransporter() {
  const host   = process.env.SMTP_HOST || "smtp.gmail.com";
  const port   = parseInt(process.env.SMTP_PORT || "465");
  const secure = (process.env.SMTP_SECURE || "true") === "true";
  const user   = process.env.SMTP_USER;
  const pass   = process.env.SMTP_PASS;
  if (!user) console.error("[STEURIT APPLY] ❌ SMTP_USER not set in .env - emails will fail");
  if (!pass) console.error("[STEURIT APPLY] ❌ SMTP_PASS not set in .env - emails will fail");
  return nodemailer.createTransport({ host, port, secure, auth: { user, pass }, tls: { rejectUnauthorized: false } });
}

// ── Email the SCHOOL the application (only after payment) ────────────────────
async function emailApplication(data, applicantPhone, amountPaid) {
  const transporter = _makeTransporter();
  const timeStr = new Date().toLocaleString("en-GB", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
    hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare"
  });
  const rows = [
    ["Section",               data.section === "senior" ? "High School" : data.section === "nursery" ? "Nursery / ECD" : "Primary"],
    ["Grade / Form",          data.grade],
    ["Intake Year",           data.intakeYear],
    ["Student Full Name",     data.studentName],
    ["Date of Birth",         data.dob],
    ["Gender",                data.gender],
    ["Nationality",           data.nationality],
    ["Current School",        data.currentSchool],
    ["Home Address / Suburb", data.homeAddress],
    ["Day / Boarding",        data.boardingOption],
    ["Parent / Guardian",     data.parentName],
    ["Relationship",          data.relationship],
    ["Parent Phone (WhatsApp)", data.parentPhone],
    ["Normalised Phone",      applicantPhone ? "+" + applicantPhone : ""],
    ["Parent Email",          data.parentEmail],
    ["Optional Extras",       data.extras],
    ["Medical / Allergies",   data.medical],
    ["Notes",                 data.notes],
    ["Fees Estimate (calculator)", data.feesEstimate],
    ["Registration fee PAID", amountPaid != null ? `US$${Number(amountPaid).toFixed(2)} ✅` : ""],
    ["Submitted Via",         "St Eurit website (steuritinternationalschool.org.zw)"],
    ["Submitted",             timeStr]
  ].filter(([, v]) => String(v ?? "").trim() !== "");
  const tableRows = rows.map(([k, v]) =>
    `<tr><td style="padding:8px 12px;border:1px solid #e2e8f0;font-weight:600;background:#f8fafc;white-space:nowrap">${esc(k)}</td>` +
    `<td style="padding:8px 12px;border:1px solid #e2e8f0">${esc(v)}</td></tr>`).join("");
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="font-family:-apple-system,sans-serif;color:#1a1a1a;margin:0;padding:0;background:#f8fafc">
<div style="max-width:640px;margin:24px auto;background:white;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08)">
  <div style="background:#1B3673;padding:24px;text-align:center">
    <h1 style="color:white;margin:0;font-size:20px">New Website Application (PAID)</h1>
    <p style="color:#FFD108;margin:8px 0 0;font-size:14px">${esc(SCHOOL_NAME)}</p>
  </div>
  <div style="padding:24px">
    <p style="color:#64748b;font-size:14px;margin:0 0 16px">A new application was submitted and the <strong>registration fee has been paid</strong>.</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px">${tableRows}</table>
    <div style="margin-top:20px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:14px;font-size:14px">
      <strong style="color:#16a34a">Next step:</strong> contact the parent on WhatsApp to book the free assessment (Mon–Fri, 0900–1500hrs)
      ${applicantPhone ? `- <a href="https://wa.me/${esc(applicantPhone)}" style="color:#16a34a;font-weight:700">wa.me/${esc(applicantPhone)}</a>` : ""}.
    </div>
  </div>
</div></body></html>`;
  const info = await transporter.sendMail({
    from: FROM_DISPLAY, to: NOTIFY_EMAIL, replyTo: REPLY_TO,
    subject: `📥 PAID St Eurit Application - ${data.studentName} (${data.grade}, ${data.intakeYear})`,
    html
  });
  console.log(`[STEURIT APPLY] ✅ school email sent to ${NOTIFY_EMAIL} id=${info.messageId}`);
}

// ── Email the PARENT a payment receipt (best-effort) ─────────────────────────
async function emailParentConfirmation(app) {
  const to = (app.parentEmail || "").trim();
  if (!to) return; // no email on file - nothing to send (school will WhatsApp them)
  const transporter = _makeTransporter();
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head>
<body style="font-family:-apple-system,sans-serif;color:#1a1a1a;margin:0;padding:0;background:#f8fafc">
<div style="max-width:560px;margin:24px auto;background:white;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08)">
  <div style="background:#1B3673;padding:24px;text-align:center">
    <h1 style="color:white;margin:0;font-size:20px">Payment Received ✅</h1>
    <p style="color:#FFD108;margin:8px 0 0;font-size:14px">${esc(SCHOOL_NAME)}</p>
  </div>
  <div style="padding:24px;font-size:15px;line-height:1.7;color:#374151">
    <p>Dear ${esc(app.parentName || "Parent")},</p>
    <p>We have received your registration-fee payment of <strong>US$${Number(app.amount).toFixed(2)}</strong>
       and your application for <strong>${esc(app.studentName)}</strong> has been submitted to ${esc(SCHOOL_NAME)}.</p>
    <p>Reference: <strong>${esc(app.reference)}</strong></p>
    <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:14px;margin-top:8px">
      📞 The school will contact you on WhatsApp shortly to book the free placement assessment (Mon–Fri, 0900–1500hrs). Keep your phone on.
    </div>
    <p style="color:#94a3b8;font-size:13px;margin-top:18px">This is an automated confirmation. The registration fee is non-refundable.</p>
  </div>
</div></body></html>`;
  const info = await transporter.sendMail({
    from: FROM_DISPLAY, to, replyTo: REPLY_TO,
    subject: `✅ Payment received - ${SCHOOL_NAME} application (${app.studentName})`,
    html
  });
  console.log(`[STEURIT APPLY] ✅ parent receipt emailed to ${to} id=${info.messageId}`);
}

// ── Find the St Eurit school profile (for contact capture + WhatsApp) ────────
async function findSchool() {
  try {
    const SP = (await import("../models/schoolProfile.js")).default;
    if (process.env.STEURIT_SCHOOL_ID) {
      const byId = await SP.findById(process.env.STEURIT_SCHOOL_ID).lean();
      if (byId) return byId;
    }
    return await SP.findOne({ schoolName: /eurit/i }).lean();
  } catch (e) { console.warn("[STEURIT APPLY] school lookup skipped:", e.message); return null; }
}

// ── School lead capture + WhatsApp notify (fires only after payment) ─────────
function runBackgroundNotifications(data, fullP) {
  setImmediate(async () => {
    try {
      const school = await findSchool();
      if (!school) return;
      try {
        const SC = (await import("../models/schoolContact.js")).default;
        await SC.findOneAndUpdate(
          { schoolId: school._id, phone: fullP },
          { $set: { lastSeen: new Date(), source: "apply", converted: true, appliedAt: new Date(),
                    studentName: data.studentName, parentName: data.parentName, gradeInterest: data.grade, applicationData: data },
            $inc: { viewCount: 1 },
            $setOnInsert: { firstSeen: new Date(), phone: fullP, schoolId: school._id } },
          { upsert: true }
        );
      } catch (ce) { console.warn("[STEURIT APPLY CONTACT]", ce.message); }
      try {
        const { notifySchoolWebSubmission } = await import("../services/schoolApplicationForm.js");
        await notifySchoolWebSubmission({ school, data, applicantPhone: fullP });
      } catch (ne) { console.warn("[STEURIT APPLY NOTIFY]", ne.message); }
    } catch (bg) { console.warn("[STEURIT APPLY BG]", bg.message); }
  });
}

// ── Extract + validate the form payload ──────────────────────────────────────
function extractData(b) {
  const clean = (v, max = 400) => String(v ?? "").trim().slice(0, max);
  return {
    section:        clean(b.section, 20),
    grade:          clean(b.grade, 60),
    intakeYear:     clean(b.intakeYear, 8),
    studentName:    clean(b.studentName, 120),
    dob:            clean(b.dob, 20),
    gender:         clean(b.gender, 20),
    nationality:    clean(b.nationality, 60),
    currentSchool:  clean(b.currentSchool, 160),
    homeAddress:    clean(b.homeAddress, 240),
    boardingOption: clean(b.boardingOption, 30),
    parentName:     clean(b.parentName, 120),
    relationship:   clean(b.relationship, 40),
    parentPhone:    clean(b.parentPhone, 30),
    parentEmail:    clean(b.parentEmail, 120),
    extras:         clean(b.extras, 240),
    medical:        clean(b.medical, 600),
    notes:          clean(b.notes, 600),
    feesEstimate:   clean(b.feesEstimate, 800),
    submittedVia:   "steurit-website"
  };
}

// Save a pending application and return it. Returns null if required fields missing.
async function createPendingApplication(b) {
  const data = extractData(b);
  if (!data.studentName || !data.grade || !data.dob || !data.parentName || !data.parentPhone) return { error: "missing" };
  const fullP = toFull(data.parentPhone);
  const SteuritApplication = (await import("../models/steuritApplication.js")).default;
  const app = await SteuritApplication.create({
    reference:   newRef(),
    status:      "pending",
    amount:      APP_FEE,
    studentName: data.studentName,
    grade:       data.grade,
    parentName:  data.parentName,
    parentPhone: fullP,
    parentEmail: data.parentEmail || "",
    data,
    meta:        { submittedVia: data.submittedVia }
  });
  return { app };
}

// ── PAYMENT COMPLETION (idempotent, exported for the Stripe webhook) ─────────
// Mark paid once, then fire school notify + emails exactly once.
export async function completeSteuritApplication(reference, via = "card") {
  const SteuritApplication = (await import("../models/steuritApplication.js")).default;
  await SteuritApplication.findOneAndUpdate(
    { reference, status: { $ne: "paid" } },
    { $set: { status: "paid", paidAt: new Date(), method: via } }
  );
  // Claim the one-time notification atomically (so webhook + poll can't double-send).
  const app = await SteuritApplication.findOneAndUpdate(
    { reference, status: "paid", notified: { $ne: true } },
    { $set: { notified: true } },
    { new: true }
  );
  if (!app) return; // already notified, or not paid
  const data = app.data || {};
  const fullP = app.parentPhone;
  try { await emailApplication(data, fullP, app.amount); } catch (e) { console.warn("[STEURIT PAY] school email:", e.message); }
  runBackgroundNotifications(data, fullP);               // lead capture + WhatsApp to school
  emailParentConfirmation(app).catch(e => console.warn("[STEURIT PAY] parent email:", e.message));
}

// ── CORS on every /apply/steurit request ──────────────────────────────────────
router.use("/apply/steurit", (req, res, next) => {
  applyCors(req, res);
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
router.options("/apply/steurit/web", (req, res) => { applyCors(req, res); res.sendStatus(204); });
router.get("/apply/steurit/ping", (req, res) => { applyCors(req, res); res.json({ ok: true, service: "steurit-apply", fee: APP_FEE, time: new Date().toISOString() }); });

// Where to send the parent's browser back to after a form-navigation submit.
function siteBase(req) {
  const cand = [req.headers.origin, req.headers.referer].filter(Boolean)
    .map(u => { try { return new URL(u).origin; } catch { return ""; } });
  for (const c of cand) if (ALLOWED_ORIGINS.includes(c)) return c;
  return "https://www.steuritinternationalschool.org.zw";
}

// ── FORM-NAVIGATION ENDPOINT → save pending + go to pay page ─────────────────
router.post("/apply/steurit/web-form", async (req, res) => {
  const back = siteBase(req) + "/apply.html";
  try {
    const b = req.body || {};
    if (String(b.website || "").trim() !== "") { // honeypot
      console.warn("[STEURIT APPLY] 🍯 honeypot (form) - dropping");
      return res.redirect(303, back + "?submitted=1#apply-form");
    }
    const { app, error } = await createPendingApplication(b);
    if (error) return res.redirect(303, back + "?error=missing#apply-form");
    // Full-page navigation to the branded pay page.
    return res.redirect(303, `${PAY_BASE}/apply/steurit/pay/${app.reference}`);
  } catch (err) {
    console.error("[STEURIT APPLY FORM] ❌", err.message);
    res.redirect(303, back + "?error=failed#apply-form");
  }
});

// ── JSON ENDPOINT → save pending + return the pay URL ────────────────────────
router.post("/apply/steurit/web",
  express.json({ limit: "200kb" }),
  express.text({ type: "text/plain", limit: "200kb" }),
  async (req, res) => {
    applyCors(req, res);
    try {
      let b = req.body || {};
      if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }
      if (String(b.website || "").trim() !== "") return res.json({ ok: true }); // honeypot
      const { app, error } = await createPendingApplication(b);
      if (error) return res.status(400).json({ ok: false, error: "Please fill in all required fields: student name, grade, date of birth, parent name and phone number." });
      return res.json({ ok: true, payUrl: `${PAY_BASE}/apply/steurit/pay/${app.reference}`, reference: app.reference, amount: APP_FEE });
    } catch (err) {
      console.error("[STEURIT APPLY] ❌", err.message);
      res.status(500).json({ ok: false, error: "Submission failed. Please try again or contact the school on WhatsApp." });
    }
  }
);

// ── PAY PAGE ──────────────────────────────────────────────────────────────────
function payPageHtml(app, { done = false } = {}) {
  const ecocashReady = true;
  const cardReady = !!stripe;
  const amt = Number(app.amount).toFixed(2);
  const body = done || app.status === "paid"
    ? `<div class="ok">
         <div class="tick">✅</div>
         <h2>Payment received</h2>
         <p>Your application for <strong>${esc(app.studentName)}</strong> has been submitted to ${esc(SCHOOL_NAME)}.</p>
         <p class="ref">Reference ${esc(app.reference)}</p>
         <div class="nxt">📞 The school will WhatsApp you shortly to book the free assessment. Keep your phone on.</div>
         <a class="home" href="https://www.steuritinternationalschool.org.zw">← Back to the school website</a>
       </div>`
    : `<p class="intro">To complete <strong>${esc(app.studentName)}</strong>'s application, please pay the once-off
         <strong>registration fee of US$${amt}</strong>. Choose EcoCash or card below.</p>
       ${ecocashReady ? `
       <div class="opt">
         <div class="opt-h">📱 Pay with EcoCash</div>
         <div class="row">
           <input id="ecoPhone" inputmode="tel" placeholder="EcoCash number e.g. 0771234567" value="${esc(toLocal(app.parentPhone))}">
           <button id="ecoBtn" type="button">Send prompt</button>
         </div>
         <div id="ecoMsg" class="msg"></div>
       </div>` : ""}
       ${cardReady ? `
       <div class="opt">
         <div class="opt-h">💳 Pay with Visa / Mastercard</div>
         <button id="cardBtn" type="button" class="card">Pay US$${amt} by card</button>
         <div id="cardMsg" class="msg"></div>
       </div>` : ""}
       ${!ecocashReady && !cardReady ? `<p class="err">Online payment isn't available right now. Please contact the school office.</p>` : ""}`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<title>Registration fee - ${esc(SCHOOL_NAME)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f0f4f8;min-height:100vh;color:#18212e}
.wrap{max-width:520px;margin:0 auto;padding-bottom:40px}
.hdr{background:linear-gradient(135deg,#1B3673,#245bb0);color:#fff;padding:26px 24px;text-align:center}
.hdr .ico{font-size:40px}
.hdr h1{font-size:20px;font-weight:800;margin-top:6px}
.hdr .sub{color:#FFD108;font-size:13px;margin-top:4px}
.card-box{background:#fff;padding:22px 20px;margin:0}
.intro{font-size:14px;color:#475569;line-height:1.6;margin-bottom:18px}
.opt{border:1px solid #e2e8f0;border-radius:10px;padding:16px;margin-bottom:14px}
.opt-h{font-weight:700;margin-bottom:10px}
.row{display:flex;gap:8px;flex-wrap:wrap}
input{flex:1;min-width:170px;padding:12px 13px;border:2px solid #e2e8f0;border-radius:8px;font-size:16px;outline:none}
input:focus{border-color:#1B3673}
button{padding:12px 16px;background:#1B3673;color:#fff;border:none;border-radius:8px;font-size:15px;font-weight:700;cursor:pointer}
button.card{width:100%;background:#0f172a}
button:disabled{opacity:.6}
.msg{font-size:13px;margin-top:10px;min-height:16px}
.err{color:#b91c1c}
.ok{text-align:center;padding:12px 4px}
.ok .tick{font-size:56px}
.ok h2{color:#16a34a;font-size:22px;margin:6px 0}
.ok p{color:#475569;font-size:14px;line-height:1.6;margin-bottom:8px}
.ok .ref{color:#94a3b8;font-size:12px}
.nxt{background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:14px;font-size:13px;color:#166534;text-align:left;margin-top:12px}
.home{display:inline-block;margin-top:16px;color:#1B3673;font-weight:600;text-decoration:none;font-size:14px}
footer{text-align:center;font-size:12px;color:#94a3b8;padding:18px}
</style></head>
<body><div class="wrap">
  <div class="hdr"><div class="ico">🏫</div><h1>${esc(SCHOOL_NAME)}</h1><div class="sub">Registration Fee</div></div>
  <div class="card-box">${body}</div>
  <footer>Secure payment · EcoCash via Paynow & cards via Stripe</footer>
</div>
<script>
(function(){
  var REF=${JSON.stringify(app.reference)};
  var eb=document.getElementById('ecoBtn'), em=document.getElementById('ecoMsg');
  var cb=document.getElementById('cardBtn'), cm=document.getElementById('cardMsg');
  function j(u,o){return fetch(u,Object.assign({headers:{'Content-Type':'application/json'}},o||{})).then(function(r){return r.json();});}
  function paid(){ em&&(em.innerHTML=''); location.href='/apply/steurit/pay/'+encodeURIComponent(REF)+'?done=1'; }
  if(eb){ eb.onclick=function(){
    var phone=(document.getElementById('ecoPhone').value||'').trim();
    if(!phone){em.innerHTML='<span class=err>Enter your EcoCash number.</span>';return;}
    eb.disabled=true; em.textContent='Sending prompt…';
    j('/apply/steurit/pay/'+encodeURIComponent(REF)+'/ecocash',{method:'POST',body:JSON.stringify({phone:phone})}).then(function(d){
      if(d.alreadyPaid){ paid(); return; }
      if(!d.success){ eb.disabled=false; em.innerHTML='<span class=err>'+(d.error||'Could not send prompt.')+'</span>'; return; }
      em.textContent='📲 '+(d.message||'Approve the prompt on your phone.')+' Waiting…';
      var tries=0, t=setInterval(function(){ tries++;
        j('/apply/steurit/pay/'+encodeURIComponent(REF)+'/poll').then(function(p){
          if(p.status==='paid'){ clearInterval(t); paid(); }
          else if(p.status==='failed'||p.status==='cancelled'){ clearInterval(t); eb.disabled=false; em.innerHTML='<span class=err>Payment '+p.status+'. Please try again.</span>'; }
          else if(tries>40){ clearInterval(t); eb.disabled=false; em.innerHTML='<span class=err>Timed out. If you approved it, refresh this page shortly.</span>'; }
        }).catch(function(){});
      },3000);
    }).catch(function(){ eb.disabled=false; em.innerHTML='<span class=err>Network error. Try again.</span>'; });
  };}
  if(cb){ cb.onclick=function(){
    cb.disabled=true; cm.textContent='Opening secure checkout…';
    j('/apply/steurit/pay/'+encodeURIComponent(REF)+'/stripe',{method:'POST',body:'{}'}).then(function(d){
      if(d.alreadyPaid){ paid(); return; }
      if(d.url){ location.href=d.url; } else { cb.disabled=false; cm.innerHTML='<span class=err>'+(d.error||'Could not start card payment.')+'</span>'; }
    }).catch(function(){ cb.disabled=false; cm.innerHTML='<span class=err>Network error. Try again.</span>'; });
  };}
})();
</script></body></html>`;
}

router.get("/apply/steurit/pay/:ref", async (req, res) => {
  try {
    const SteuritApplication = (await import("../models/steuritApplication.js")).default;
    const app = await SteuritApplication.findOne({ reference: req.params.ref }).lean();
    if (!app) return res.status(404).send("<p style='font-family:sans-serif;padding:40px;text-align:center'>Application not found. Please apply again on the school website.</p>");
    res.type("html").send(payPageHtml(app, { done: req.query.done === "1" }));
  } catch (e) { res.status(500).send("Error: " + esc(e.message)); }
});

// EcoCash (Paynow) USSD push.
router.post("/apply/steurit/pay/:ref/ecocash", express.json(), async (req, res) => {
  try {
    const SteuritApplication = (await import("../models/steuritApplication.js")).default;
    const app = await SteuritApplication.findOne({ reference: req.params.ref });
    if (!app) return res.status(404).json({ success: false, error: "Application not found." });
    if (app.status === "paid") return res.json({ alreadyPaid: true });

    const local = toLocal(req.body?.phone);
    if (!/^07[7-8]\d{7}$/.test(local)) return res.status(400).json({ success: false, error: "Enter a valid EcoCash number (e.g. 0771234567)." });

    // Paynow requires a valid email → never send a blank one (no email errors).
    const payerEmail = (app.parentEmail && app.parentEmail.includes("@"))
      ? app.parentEmail
      : `${local.replace(/\D/g, "")}@ecocash.local`;

    const pr = paynow.createPayment(app.reference, payerEmail);
    pr.add(`${SCHOOL_NAME} - Registration Fee`, app.amount);
    const resp = await paynow.sendMobile(pr, local, "ecocash");
    if (!resp || !resp.success) return res.status(400).json({ success: false, error: (resp && resp.error) || "Failed to send EcoCash prompt. Check your number." });

    app.pollUrl = resp.pollUrl; app.method = "ecocash";
    app.meta = { ...(app.meta || {}), phone: local };
    await app.save();
    return res.json({ success: true, pollUrl: resp.pollUrl, message: `Check your phone (${local}) and approve the EcoCash prompt.` });
  } catch (err) {
    console.error("[STEURIT PAY ecocash]", err.message);
    return res.status(500).json({ success: false, error: "Payment error. Please try again." });
  }
});

// Poll Paynow for EcoCash status.
router.get("/apply/steurit/pay/:ref/poll", async (req, res) => {
  try {
    const SteuritApplication = (await import("../models/steuritApplication.js")).default;
    const app = await SteuritApplication.findOne({ reference: req.params.ref }).lean();
    if (!app) return res.json({ status: "pending" });
    if (app.status === "paid") return res.json({ status: "paid" });
    if (app.status === "failed" || app.status === "cancelled") return res.json({ status: app.status });
    if (app.pollUrl) {
      const pollResult = await paynow.pollTransaction(app.pollUrl);
      const s = String(pollResult.status || "").toLowerCase();
      if (s === "paid") { await completeSteuritApplication(app.reference, "ecocash"); return res.json({ status: "paid" }); }
      if (s === "failed" || s === "cancelled") {
        await SteuritApplication.updateOne({ _id: app._id }, { $set: { status: s } });
        return res.json({ status: s });
      }
    }
    return res.json({ status: "pending" });
  } catch (err) { console.error("[STEURIT PAY poll]", err.message); return res.json({ status: "pending" }); }
});

// Stripe Checkout (cards).
router.post("/apply/steurit/pay/:ref/stripe", express.json(), async (req, res) => {
  try {
    if (!stripe) return res.status(500).json({ error: "Card payments are not configured." });
    const SteuritApplication = (await import("../models/steuritApplication.js")).default;
    const app = await SteuritApplication.findOne({ reference: req.params.ref });
    if (!app) return res.status(404).json({ error: "Application not found." });
    if (app.status === "paid") return res.json({ alreadyPaid: true });

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      customer_email: (app.parentEmail && app.parentEmail.includes("@")) ? app.parentEmail : undefined,
      line_items: [{
        price_data: { currency: "usd", unit_amount: Math.round(app.amount * 100),
          product_data: { name: `${SCHOOL_NAME} - Registration Fee (${app.studentName})` } },
        quantity: 1
      }],
      success_url: `${PAY_BASE}/apply/steurit/pay/${app.reference}/stripe/success?sid={CHECKOUT_SESSION_ID}`,
      cancel_url:  `${PAY_BASE}/apply/steurit/pay/${app.reference}`,
      metadata: { type: "steurit_application", reference: app.reference, applicationId: String(app._id) }
    });
    app.stripeSessionId = session.id; app.method = "card"; await app.save();
    return res.json({ success: true, url: session.url });
  } catch (err) {
    console.error("[STEURIT PAY stripe]", err.message);
    return res.status(500).json({ error: "Could not start card payment." });
  }
});

// Stripe success landing (also verifies inline, so it works even if the webhook lags).
router.get("/apply/steurit/pay/:ref/stripe/success", async (req, res) => {
  try {
    if (stripe && req.query.sid) {
      try {
        const session = await stripe.checkout.sessions.retrieve(String(req.query.sid));
        if (session && session.payment_status === "paid") await completeSteuritApplication(req.params.ref, "card");
      } catch (e) { console.warn("[STEURIT PAY stripe verify]", e.message); }
    }
    return res.redirect(`/apply/steurit/pay/${req.params.ref}?done=1`);
  } catch (err) { return res.redirect(`/apply/steurit/pay/${req.params.ref}`); }
});

export default router;