// routes/publications.js
// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC Publications / Research subsystem + Stripe-gated download.
// Completely additive - new paths under /research and /api/research, a new
// Stripe metadata.type ("publication_purchase"), new collections. Nothing in
// SCOI, subscriptions, grocery, founders or 8QT is touched.
//
// Flow:
//   /research                → public listing of PUBLISHED publications
//   /research/:slug          → public PREVIEW (teaser) + "$9.99 unlock" CTA
//   /research/:slug/checkout → Stripe checkout  (auth; id in URL survives login)
//   /research/:slug/read     → full research (auth + purchase; self-verifies session)
//   /research/:slug/download → full PDF download (auth + purchase)
//   /research/mine           → the signed-in user's purchased research
//   /api/research/featured   → JSON feed of published previews (for the homepage)
// ─────────────────────────────────────────────────────────────────────────────
import { Router } from "express";
import Stripe from "stripe";
import Publication from "../models/publication.js";
import PublicationPurchase from "../models/publicationPurchase.js";
import { publicationCompleteHtml } from "../utils/publicationCompleteHtml.js";
import { generatePublicationPdf } from "../utils/generatePublicationPdf.js";
import { ensureAuth } from "../middleware/authGuard.js";
import fs from "fs";
import path from "path";

const router = Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const SITE = () => process.env.SITE_URL || process.env.BASE_URL || "";
const money = (c) => `$${((c || 0) / 100).toFixed(2)}`;
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Build the displayed series label. Keeps the AUTHOR'S Study Textbook number
// (textbookNo) and adds the chapter so repeats are disambiguated:
//   "Study Textbook No. 06 — The Individual… · Ch 2"
// A publication with no textbook number is shown exactly as uploaded (no invented
// number). textbookNo/chapterNo come from the Publication; the series carries the
// theme wording.
function tbLabel(pub) {
  const base = String(pub.series || "CRIPFCnt - Research & Publications");
  const tb = pub.textbookNo;
  if (tb == null || !Number.isFinite(Number(tb))) return base;  // no invented number
  const nn = String(tb).padStart(2, "0");
  let label = /No\.?\s*\d+/i.test(base) ? base.replace(/No\.?\s*0*\d+/i, `No. ${nn}`) : `Study Textbook No. ${nn} — ${base}`;
  if (Number.isFinite(Number(pub.chapterNo))) label += ` · Ch ${pub.chapterNo}`;
  return label;
}

// Order: numbered textbooks first (by textbook, then chapter, then upload order),
// then the un-numbered publications (upload order) in their own group at the end.
function tbSort(a, b) {
  const an = a.textbookNo == null, bn = b.textbookNo == null;
  if (an !== bn) return an ? 1 : -1;
  if (!an && a.textbookNo !== b.textbookNo) return a.textbookNo - b.textbookNo;
  const ac = Number.isFinite(a.chapterNo) ? a.chapterNo : 1e9;
  const bc = Number.isFinite(b.chapterNo) ? b.chapterNo : 1e9;
  if (ac !== bc) return ac - bc;
  return new Date(a.createdAt) - new Date(b.createdAt);
}

// ── Shared page shell (self-contained - no layout/partial dependency) ─────────
function shell(title, body, opts = {}) {
  return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="Comparative intellectual research and structured reports by Donald Mataranyika - CRIPFCnt.">
<style>
@import url('https://fonts.googleapis.com/css2?family=Crimson+Pro:ital,wght@0,400;0,500;0,600;0,700;1,400;1,600&family=Inter:wght@400;500;600;700;800&display=swap');
:root{
  --navy:#1E3A5F;--navy-dark:#0F1C2E;--gold:#C9A961;--gold-deep:#B8943F;--gold-light:#E5D4A6;
  --paper:#F8F9FA;--white:#fff;--ink:#212529;--line:#E9ECEF;--muted:#495057;--soft:#6B7280;
  --serif:'Crimson Pro',Georgia,serif;--sans:'Inter',system-ui,sans-serif;
  --shadow-sm:0 2px 8px rgba(30,58,95,.08);--shadow-md:0 10px 30px rgba(30,58,95,.13);
}
*{box-sizing:border-box;}
body{margin:0;background:var(--paper);color:var(--ink);font-family:var(--sans);-webkit-font-smoothing:antialiased;line-height:1.6;}
a{color:inherit;}
.wrap{max-width:1040px;margin:0 auto;padding:0 clamp(18px,4vw,32px);}
/* Sticky header */
.topbar{position:sticky;top:0;z-index:50;background:rgba(255,255,255,.92);backdrop-filter:saturate(180%) blur(10px);border-bottom:1px solid var(--line);}
.topbar-in{max-width:1040px;margin:0 auto;padding:16px clamp(18px,4vw,32px);display:flex;align-items:center;justify-content:space-between;gap:16px;}
.brand{font-family:var(--serif);font-weight:700;font-size:1.3rem;letter-spacing:-.01em;color:var(--navy-dark);text-decoration:none;}
.brand em{color:var(--gold-deep);font-style:normal;}
.brand span{font-family:var(--sans);font-size:.62rem;letter-spacing:.22em;text-transform:uppercase;color:var(--gold-deep);font-weight:700;display:block;margin-top:2px;}
.navlinks{display:flex;align-items:center;gap:22px;}
.navlinks a{color:var(--muted);text-decoration:none;font-size:.85rem;font-weight:500;}
.navlinks a:hover{color:var(--navy);}
@media(max-width:560px){.navlinks a.hide-sm{display:none;}}
/* Hero */
.hero{background:linear-gradient(140deg,var(--navy-dark),var(--navy));color:#fff;}
.hero-in{max-width:1040px;margin:0 auto;padding:clamp(48px,8vw,84px) clamp(18px,4vw,32px);}
.hero .label{font-size:.75rem;font-weight:700;letter-spacing:.2em;text-transform:uppercase;color:var(--gold-light);margin-bottom:18px;}
.hero h1{font-family:var(--serif);font-weight:700;font-size:clamp(2.1rem,5vw,3.2rem);line-height:1.12;margin:0 0 16px;letter-spacing:-.01em;}
.hero p{color:rgba(255,255,255,.72);font-size:1.05rem;line-height:1.7;max-width:620px;margin:0;}
.hero .rule{width:64px;height:3px;background:var(--gold);margin:26px 0 0;border-radius:2px;}
/* Buttons */
.btn{display:inline-block;background:var(--navy);color:#fff;font-weight:700;border:none;border-radius:4px;padding:12px 24px;font-size:.9rem;text-decoration:none;cursor:pointer;font-family:inherit;transition:background .2s,transform .2s;}
.btn:hover{background:var(--navy-dark);transform:translateY(-1px);}
.btn-gold{background:var(--gold);color:var(--navy-dark);}
.btn-gold:hover{background:var(--gold-deep);color:#fff;}
.btn-ghost{background:transparent;border:1px solid var(--line);color:var(--muted);}
.btn-ghost:hover{background:#fff;border-color:var(--navy);color:var(--navy);transform:none;}
.btn-nav{background:var(--navy);color:#fff;}
/* Section heads */
.section-label{font-size:.78rem;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--gold-deep);margin:0 0 10px;}
.pagehead{margin:0 0 10px;font-family:var(--serif);font-size:clamp(1.9rem,4vw,2.6rem);font-weight:700;color:var(--navy-dark);line-height:1.15;}
.pagelede{color:var(--muted);font-size:1.02rem;margin:0;max-width:640px;line-height:1.7;}
/* Cards */
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:24px;margin:40px 0 10px;}
.card{background:var(--white);border:1px solid var(--line);border-radius:2px;overflow:hidden;display:flex;flex-direction:column;transition:box-shadow .3s,transform .3s;}
.card:hover{box-shadow:var(--shadow-md);transform:translateY(-4px);}
.card-top{display:block;background:linear-gradient(135deg,var(--navy-dark),var(--navy));color:#fff;padding:24px 22px;text-decoration:none;}
.card-eyebrow{font-size:.62rem;letter-spacing:.16em;text-transform:uppercase;color:var(--gold-light);font-weight:700;margin-bottom:12px;}
.card-title{font-family:var(--serif);font-size:1.32rem;font-weight:700;line-height:1.22;margin:0;}
.card-sub{font-size:.82rem;color:rgba(255,255,255,.62);margin-top:8px;line-height:1.4;}
.card-chan{display:inline-block;margin-top:12px;font-size:.66rem;font-weight:700;letter-spacing:.04em;color:var(--navy-dark);background:var(--gold);padding:3px 10px;border-radius:20px;}
.card-body{padding:20px 22px;flex:1;display:flex;flex-direction:column;}
.card-abstract{font-size:.92rem;color:var(--muted);line-height:1.65;margin:0 0 18px;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;}
.card-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:auto;padding-top:16px;border-top:1px solid var(--line);}
.card-price{font-family:var(--serif);font-weight:700;font-size:1.5rem;color:var(--navy);}
.card-price small{display:block;font-family:var(--sans);font-size:.68rem;color:var(--soft);font-weight:500;letter-spacing:.02em;}
/* Unlock CTA */
.cta{background:var(--white);border:1px solid var(--line);border-top:3px solid var(--gold);border-radius:2px;box-shadow:var(--shadow-sm);padding:clamp(26px,4vw,36px);margin:28px 0;text-align:center;display:flex;flex-direction:column;align-items:center;gap:12px;}
.cta .eyebrow{font-size:.72rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--gold-deep);}
.cta .price{font-family:var(--serif);font-size:clamp(2rem,5vw,2.6rem);font-weight:700;color:var(--navy-dark);line-height:1;}
.cta .sub{color:var(--soft);font-size:.9rem;max-width:460px;line-height:1.6;}
.cta .row{display:flex;gap:12px;flex-wrap:wrap;justify-content:center;}
/* Doc frame (wraps the rendered publication) */
.docframe{background:var(--white);border:1px solid var(--line);border-radius:2px;overflow:hidden;margin:4px 0;}
.empty{background:var(--white);border:1px dashed #D7DBE0;border-radius:2px;padding:56px 32px;text-align:center;color:var(--soft);margin:40px 0;}
.flash{background:#FBF6EA;border:1px solid var(--gold-light);color:#8A6D23;border-radius:2px;padding:12px 16px;font-size:.9rem;margin:18px 0;}
/* Footer */
.foot{background:var(--navy-dark);color:rgba(255,255,255,.6);margin-top:60px;}
.foot-in{max-width:1040px;margin:0 auto;padding:40px clamp(18px,4vw,32px);display:flex;flex-wrap:wrap;gap:16px;justify-content:space-between;align-items:center;font-size:.82rem;}
.foot a{color:rgba(255,255,255,.72);text-decoration:none;}.foot a:hover{color:var(--gold);}
.foot .fb{font-family:var(--serif);font-size:1.1rem;color:var(--gold);font-weight:700;}
.section{padding:48px 0;}
</style></head><body>
<header class="topbar"><div class="topbar-in">
  <a class="brand" href="/research">CRIP<em>F</em>Cnt<span>Research &amp; Publications</span></a>
  <nav class="navlinks">
    <a href="/research">All research</a>
    ${opts.user ? `<a href="/research/mine" class="hide-sm">My library</a>` : ""}
    <a href="/scoi" class="hide-sm">SCOI</a>
    <a href="/">Home</a>
  </nav>
</div></header>
${body}
<footer class="foot"><div class="foot-in">
  <div><span class="fb">CRIPFCnt</span> · Research &amp; Publications</div>
  <div>© ${new Date().getFullYear()} Donald Mataranyika · <a href="/">cripfcnt.com</a></div>
</div></footer>
</body></html>`;
}

async function hasPurchased(userId, publicationId) {
  if (!userId) return false;
  const p = await PublicationPurchase.findOne({ userId, publicationId }).lean();
  return !!p;
}

// ── PUBLIC LISTING ────────────────────────────────────────────────────────────
router.get("/research", async (req, res) => {
  try {
    await Publication.ensureTextbookMeta();
    const pubs = (await Publication.find({ status: "published" }).lean()).sort(tbSort);

    const cardFor = (p) => `
      <article class="card">
        <a class="card-top" href="/research/${esc(p.slug)}">
          <div class="card-eyebrow">${esc(tbLabel(p))}</div>
          <h3 class="card-title">${esc(p.title)}</h3>
          ${p.subtitle ? `<div class="card-sub">${esc(p.subtitle)}</div>` : ""}
          ${p.sourceChannel ? `<span class="card-chan">Assessed by ${esc(p.sourceChannel)}</span>` : ""}
        </a>
        <div class="card-body">
          <p class="card-abstract">${esc(p.abstract || "")}</p>
          <div class="card-foot">
            <span class="card-price">${esc(money(p.priceCents))}<small>full research</small></span>
            <a class="btn" href="/research/${esc(p.slug)}">Read preview →</a>
          </div>
        </div>
      </article>`;

    // Split into numbered textbooks + un-numbered "Other" group.
    const numbered = pubs.filter((p) => p.textbookNo != null);
    const other = pubs.filter((p) => p.textbookNo == null);
    const grpHead = (t) => `<h2 style="grid-column:1/-1;font-family:var(--serif);font-size:1.4rem;color:var(--navy-dark);margin:12px 0 0;">${esc(t)}</h2>`;
    const cards = numbered.map(cardFor).join("")
      + (other.length ? grpHead("Other Publications") + other.map(cardFor).join("") : "");
    const body = `
      <section class="hero"><div class="hero-in">
        <div class="label">Research &amp; Publications</div>
        <h1>Ideas, examined in full.</h1>
        <p>Comparative intellectual research and structured reports authored by Donald Mataranyika. Read the preview free - unlock the complete report, scorecards and references as a professional PDF.</p>
        <div class="rule"></div>
      </div></section>
      <div class="wrap"><div class="section">
        ${pubs.length ? `<div class="grid">${cards}</div>` : `<div class="empty">No publications yet. Check back soon.</div>`}
      </div></div>`;
    res.send(shell("Research & Publications - CRIPFCnt", body, { user: req.user }));
  } catch (err) {
    console.error("[publications listing]", err);
    res.status(500).send("Failed to load research");
  }
});

// ── JSON FEED (for the homepage to embed featured previews) ──────────────────
router.get("/api/research/featured", async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 6, 24);
    await Publication.ensureTextbookMeta();
    const pubs = (await Publication.find({ status: "published" }).lean()).sort(tbSort).slice(0, limit);
    res.json(pubs.map((p) => ({
      slug: p.slug, title: p.title, subtitle: p.subtitle || null,
      textbookNo: p.textbookNo ?? null, chapterNo: p.chapterNo ?? null, series: tbLabel(p),
      abstract: p.abstract || null, keywords: p.keywords || [],
      price: (p.priceCents || 0) / 100, priceDisplay: money(p.priceCents),
      url: `/research/${p.slug}`
    })));
  } catch (err) {
    console.error("[research featured api]", err);
    res.status(500).json({ error: "failed" });
  }
});

// ── MY LIBRARY ────────────────────────────────────────────────────────────────
router.get("/research/mine", ensureAuth, async (req, res) => {
  try {
    const purchases = await PublicationPurchase.find({ userId: req.user._id }).sort({ purchasedAt: -1 }).lean();
    const ids = purchases.map((p) => p.publicationId);
    const pubs = await Publication.find({ _id: { $in: ids } }).lean();
    const byId = Object.fromEntries(pubs.map((p) => [String(p._id), p]));
    const cards = purchases.map((pur) => {
      const p = byId[String(pur.publicationId)];
      if (!p) return "";
      return `<article class="card"><a class="card-top" href="/research/${esc(p.slug)}/read">
        <div class="card-eyebrow">${esc(tbLabel(p))}</div>
        <h3 class="card-title">${esc(p.title)}</h3>
        ${p.subtitle ? `<div class="card-sub">${esc(p.subtitle)}</div>` : ""}</a>
        <div class="card-body"><div class="card-foot" style="border-top:none;padding-top:0;">
          <a class="btn" href="/research/${esc(p.slug)}/read">Read</a>
          <a class="btn btn-ghost" href="/research/${esc(p.slug)}/download">Download PDF</a>
        </div></div></article>`;
    }).join("");
    const body = `
      <section class="hero"><div class="hero-in">
        <div class="label">Your Account</div>
        <h1>My Library</h1>
        <p>The research you've unlocked - read it online or download the PDF anytime.</p>
        <div class="rule"></div>
      </div></section>
      <div class="wrap"><div class="section">
        ${purchases.length ? `<div class="grid">${cards}</div>` : `<div class="empty">You haven't unlocked any research yet. <a href="/research" style="color:var(--navy);font-weight:600">Browse research →</a></div>`}
      </div></div>`;
    res.send(shell("My Library - CRIPFCnt Research", body, { user: req.user }));
  } catch (err) {
    console.error("[research mine]", err);
    res.status(500).send("Failed to load your library");
  }
});

// ── PUBLIC PREVIEW ────────────────────────────────────────────────────────────
router.get("/research/:slug", async (req, res) => {
  try {
    const pub = await Publication.findOne({ slug: req.params.slug, status: "published" }).lean();
    if (!pub) return res.status(404).send(shell("Not found", `<div class="wrap"><div class="section"><div class="empty">This research is not available.</div></div></div>`, { user: req.user }));

    const owned = req.user ? await hasPurchased(req.user._id, pub._id) : false;
    const previewSource = pub.previewRaw || pub.raw || {};
    const previewHtml = publicationCompleteHtml(previewSource, { mode: "preview", sourceChannel: pub.sourceChannel, seriesOverride: tbLabel(pub) });

    const cta = owned
      ? `<div class="cta">
           <div class="eyebrow">Unlocked</div>
           <div style="font-family:var(--serif);font-size:1.4rem;font-weight:700;color:var(--navy-dark)">You own this research</div>
           <div class="row">
             <a class="btn btn-gold" href="/research/${esc(pub.slug)}/read">Read full research →</a>
             <a class="btn btn-ghost" href="/research/${esc(pub.slug)}/download">Download PDF</a>
           </div>
         </div>`
      : `<div class="cta">
           <div class="eyebrow">Full research · one-time purchase</div>
           <div class="price">${esc(money(pub.priceCents))}</div>
           <div class="sub">Unlock the complete report - full sections, numerical scorecards, sensitivity analysis and the reference register - plus a downloadable, professionally designed PDF.</div>
           <a class="btn btn-gold" href="/research/${esc(pub.slug)}/checkout">Unlock full research →</a>
           ${req.user ? "" : `<div class="sub" style="font-size:.82rem">You'll sign in first, then return right here to pay.</div>`}
         </div>`;

    const body = `<div class="wrap"><div class="section">
      ${cta}
      <div class="docframe">${previewHtml}</div>
      ${cta}
    </div></div>`;
    res.send(shell(`${esc(pub.title)} - CRIPFCnt Research`, body, { user: req.user }));
  } catch (err) {
    console.error("[publication preview]", err);
    res.status(500).send("Failed to load research");
  }
});

// ── CHECKOUT (auth; slug in URL survives the login round-trip) ────────────────
router.get("/research/:slug/checkout", ensureAuth, async (req, res) => {
  try {
    const pub = await Publication.findOne({ slug: req.params.slug }).lean();
    if (!pub) return res.status(404).send("Publication not found");
    if (pub.status !== "published") return res.redirect("/research");

    // Already owns it → straight to reading.
    if (await hasPurchased(req.user._id, pub._id)) return res.redirect(`/research/${pub.slug}/read`);

    const price = Number.isInteger(pub.priceCents) && pub.priceCents > 0 ? pub.priceCents : 999;
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      customer_email: req.user.email,
      line_items: [{
        price_data: {
          currency: pub.currency || "usd",
          product_data: {
            name: `Research: ${pub.title}`.slice(0, 250),
            description: (pub.subtitle || pub.series || "CRIPFCnt Research Publication").slice(0, 250)
          },
          unit_amount: price
        },
        quantity: 1
      }],
      metadata: {
        type: "publication_purchase",
        userId: req.user._id.toString(),
        publicationId: pub._id.toString(),
        slug: pub.slug,
        price: price.toString()
      },
      success_url: `${SITE()}/research/${pub.slug}/read?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${SITE()}/research/${pub.slug}`
    });
    return res.redirect(session.url);
  } catch (err) {
    console.error("[publication checkout]", err);
    return res.status(500).send("Checkout failed. Please try again.");
  }
});

// Record a purchase + auto-generate the full PDF. Idempotent. Used by both the
// webhook and the success-page fallback below.
export async function recordPublicationPurchase(session) {
  const meta = session.metadata || {};
  if (meta.type !== "publication_purchase") return false;
  const { userId, publicationId, price } = meta;
  if (!userId || !publicationId) return false;

  const exists = await PublicationPurchase.findOne({ stripeSessionId: session.id }).lean();
  if (exists) return true;

  await PublicationPurchase.create({
    userId,
    publicationId,
    pricePaid: parseInt(price, 10) || 0,
    stripeSessionId: session.id,
    stripePaymentIntent: session.payment_intent || null,
    customerEmail: session.customer_email || session.customer_details?.email || null,
    status: "completed"
  });

  // Auto-generate the full PDF once, so the download is instant.
  try {
    const pub = await Publication.findById(publicationId);
    if (pub && !pub.pdfUrl) {
      const { generatePublicationPdf } = await import("../utils/generatePublicationPdf.js");
      const pdf = await generatePublicationPdf({ pub, mode: "full" });
      pub.pdfUrl = pdf.url;
      await pub.save();
    }
  } catch (e) {
    console.error("[publication purchase auto-pdf]", e.message);
  }
  console.log(`[publication purchase] ✅ ${publicationId} by ${userId}`);
  return true;
}

// ── READ FULL (auth + purchase; self-verifies the Stripe session as fallback) ──
router.get("/research/:slug/read", ensureAuth, async (req, res) => {
  try {
    const pub = await Publication.findOne({ slug: req.params.slug }).lean();
    if (!pub) return res.status(404).send("Not found");

    let owned = await hasPurchased(req.user._id, pub._id);

    // Fallback: webhook may not have fired yet - verify the session server-side.
    if (!owned && req.query.session_id) {
      try {
        const session = await stripe.checkout.sessions.retrieve(req.query.session_id);
        if (session.payment_status === "paid" && session.metadata?.type === "publication_purchase"
            && session.metadata.publicationId === String(pub._id)) {
          await recordPublicationPurchase(session);
          owned = true;
        }
      } catch (e) { console.error("[publication read verify]", e.message); }
    }

    if (!owned) return res.redirect(`/research/${pub.slug}`);

    const fullHtml = publicationCompleteHtml(pub.raw || pub.previewRaw || {}, { mode: "full", sourceChannel: pub.sourceChannel, seriesOverride: tbLabel(pub) });
    const bar = `<div class="cta">
        <div class="eyebrow">Unlocked</div>
        <div style="font-family:var(--serif);font-size:1.4rem;font-weight:700;color:var(--navy-dark)">Full research</div>
        <a class="btn btn-gold" href="/research/${esc(pub.slug)}/download">Download PDF →</a>
      </div>`;
    const body = `<div class="wrap"><div class="section">
      ${bar}
      <div class="docframe">${fullHtml}</div>
      ${bar}
    </div></div>`;
    res.send(shell(`${esc(pub.title)} - CRIPFCnt Research`, body, { user: req.user }));
  } catch (err) {
    console.error("[publication read]", err);
    res.status(500).send("Failed to load research");
  }
});

// ── DOWNLOAD FULL PDF (auth + purchase) ───────────────────────────────────────
router.get("/research/:slug/download", ensureAuth, async (req, res) => {
  try {
    const pub = await Publication.findById((await Publication.findOne({ slug: req.params.slug }).select("_id"))?._id);
    if (!pub) return res.status(404).send("Not found");
    if (!(await hasPurchased(req.user._id, pub._id))) return res.redirect(`/research/${pub.slug}`);

    const safeName = `CRIPFCnt-Research-${String(pub.slug || pub._id).replace(/[^a-zA-Z0-9-_]/g, "-")}.pdf`;

    if (pub.pdfUrl) {
      const existing = path.join(process.cwd(), "public", pub.pdfUrl);
      if (fs.existsSync(existing)) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
        return fs.createReadStream(existing).pipe(res);
      }
    }
    const pdf = await generatePublicationPdf({ pub, mode: "full" });
    await Publication.findByIdAndUpdate(pub._id, { $set: { pdfUrl: pdf.url } });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
    return fs.createReadStream(pdf.filepath).pipe(res);
  } catch (err) {
    console.error("[publication download]", err);
    res.status(500).send(`Download failed: ${err.message}`);
  }
});

export default router;