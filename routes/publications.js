// routes/publications.js
// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC Publications / Research subsystem + Stripe-gated download.
// Completely additive — new paths under /research and /api/research, a new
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

// ── Shared page shell (self-contained — no layout/partial dependency) ─────────
function shell(title, body, opts = {}) {
  return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=Crimson+Pro:ital,wght@0,400;0,600;0,700;1,400&family=Inter:wght@400;500;600;700;800&display=swap');
:root{--navy:#0F1C2E;--navy2:#1E3A5F;--gold:#B8943F;--gold2:#C9A961;--cream:#FBFAF7;--ln:#E8E6E0;--g500:#6B7280;--g700:#374151;}
*{box-sizing:border-box;}body{margin:0;background:var(--cream);color:#14202E;font-family:'Inter',system-ui,sans-serif;}
.wrap{max-width:960px;margin:0 auto;padding:0 20px;}
.topbar{background:var(--navy);color:#fff;padding:14px 0;}
.topbar .wrap{display:flex;align-items:center;justify-content:space-between;gap:12px;}
.brand{font-weight:800;letter-spacing:.02em;color:#fff;text-decoration:none;font-size:1.02rem;}
.brand b{color:var(--gold2);}
.navlinks a{color:#DCE3EC;text-decoration:none;font-size:.86rem;margin-left:18px;}
.navlinks a:hover{color:#fff;}
.btn{display:inline-block;background:var(--gold);color:var(--navy);font-weight:700;border:none;border-radius:10px;padding:12px 22px;font-size:.95rem;text-decoration:none;cursor:pointer;font-family:inherit;}
.btn:hover{background:var(--gold2);}
.btn-ghost{background:transparent;border:1px solid var(--ln);color:var(--g700);}
.btn-nav{background:var(--navy2);color:#fff;}
.cta{display:flex;flex-direction:column;align-items:center;gap:10px;background:#fff;border:1px solid #EADFC2;border-radius:16px;padding:26px;margin:22px 0;text-align:center;}
.cta .price{font-family:'Crimson Pro',serif;font-size:2rem;font-weight:700;color:var(--navy);}
.cta .sub{color:var(--g500);font-size:.9rem;}
.foot{color:var(--g500);font-size:.78rem;text-align:center;padding:30px 0;}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:18px;margin:26px 0;}
.card{background:#fff;border:1px solid var(--ln);border-radius:16px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 1px 2px rgba(15,28,46,.04);}
.card-top{background:linear-gradient(140deg,var(--navy),var(--navy2));color:#fff;padding:20px;}
.card-eyebrow{font-size:.64rem;letter-spacing:.14em;text-transform:uppercase;color:var(--gold2);font-weight:700;margin-bottom:8px;}
.card-title{font-family:'Crimson Pro',serif;font-size:1.3rem;font-weight:700;line-height:1.15;margin:0;}
.card-sub{font-size:.82rem;opacity:.85;margin-top:6px;font-style:italic;}
.card-body{padding:18px 20px;flex:1;display:flex;flex-direction:column;}
.card-abstract{font-size:.9rem;color:var(--g700);line-height:1.55;margin:0 0 16px;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;}
.card-foot{display:flex;align-items:center;justify-content:space-between;margin-top:auto;}
.card-price{font-weight:800;color:var(--navy);}
.pagehead{margin:34px 0 6px;font-family:'Crimson Pro',serif;font-size:2.1rem;font-weight:700;color:var(--navy);}
.pagelede{color:var(--g500);font-size:1rem;margin:0 0 6px;max-width:620px;}
.empty{background:#fff;border:1px dashed var(--ln);border-radius:16px;padding:40px;text-align:center;color:var(--g500);margin:26px 0;}
.flash{background:#FBF6EA;border:1px solid #EADFC2;color:#8A6D23;border-radius:10px;padding:10px 14px;font-size:.88rem;margin:16px 0;}
</style></head><body>
<div class="topbar"><div class="wrap">
  <a class="brand" href="/research">CRIPFCnt <b>Research</b></a>
  <div class="navlinks">
    <a href="/research">All research</a>
    ${opts.user ? `<a href="/research/mine">My library</a>` : ""}
    <a href="/">Home</a>
  </div>
</div></div>
<div class="wrap">${body}</div>
<div class="foot">© ${new Date().getFullYear()} CRIPFCnt · Research &amp; Publications · Donald Mataranyika</div>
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
    const pubs = await Publication.find({ status: "published" }).sort({ createdAt: -1 }).lean();
    const cards = pubs.map((p) => `
      <div class="card">
        <a class="card-top" href="/research/${esc(p.slug)}" style="text-decoration:none">
          <div class="card-eyebrow">${esc(p.series || "CRIPFCnt Research")}</div>
          <h3 class="card-title">${esc(p.title)}</h3>
          ${p.subtitle ? `<div class="card-sub">${esc(p.subtitle)}</div>` : ""}
        </a>
        <div class="card-body">
          <p class="card-abstract">${esc(p.abstract || "")}</p>
          <div class="card-foot">
            <span class="card-price">${esc(money(p.priceCents))}</span>
            <a class="btn" href="/research/${esc(p.slug)}">Read preview →</a>
          </div>
        </div>
      </div>`).join("");
    const body = `
      <h1 class="pagehead">Research &amp; Publications</h1>
      <p class="pagelede">Comparative intellectual research and structured reports. Read the preview free; unlock the full report with a one-time purchase.</p>
      ${pubs.length ? `<div class="grid">${cards}</div>` : `<div class="empty">No publications yet. Check back soon.</div>`}`;
    res.send(shell("Research & Publications — CRIPFCnt", body, { user: req.user }));
  } catch (err) {
    console.error("[publications listing]", err);
    res.status(500).send("Failed to load research");
  }
});

// ── JSON FEED (for the homepage to embed featured previews) ──────────────────
router.get("/api/research/featured", async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 6, 24);
    const pubs = await Publication.find({ status: "published" }).sort({ createdAt: -1 }).limit(limit).lean();
    res.json(pubs.map((p) => ({
      slug: p.slug, title: p.title, subtitle: p.subtitle || null, series: p.series || null,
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
      return `<div class="card"><a class="card-top" href="/research/${esc(p.slug)}/read" style="text-decoration:none">
        <div class="card-eyebrow">${esc(p.series || "CRIPFCnt Research")}</div>
        <h3 class="card-title">${esc(p.title)}</h3></a>
        <div class="card-body"><div class="card-foot">
          <a class="btn-nav btn" href="/research/${esc(p.slug)}/read">Read</a>
          <a class="btn btn-ghost" href="/research/${esc(p.slug)}/download">Download PDF</a>
        </div></div></div>`;
    }).join("");
    const body = `<h1 class="pagehead">My Library</h1>
      ${purchases.length ? `<div class="grid">${cards}</div>` : `<div class="empty">You haven't unlocked any research yet. <a href="/research">Browse research →</a></div>`}`;
    res.send(shell("My Library — CRIPFCnt Research", body, { user: req.user }));
  } catch (err) {
    console.error("[research mine]", err);
    res.status(500).send("Failed to load your library");
  }
});

// ── PUBLIC PREVIEW ────────────────────────────────────────────────────────────
router.get("/research/:slug", async (req, res) => {
  try {
    const pub = await Publication.findOne({ slug: req.params.slug, status: "published" }).lean();
    if (!pub) return res.status(404).send(shell("Not found", `<div class="empty">This research is not available.</div>`, { user: req.user }));

    const owned = req.user ? await hasPurchased(req.user._id, pub._id) : false;
    const previewSource = pub.previewRaw || pub.raw || {};
    const previewHtml = publicationCompleteHtml(previewSource, { mode: "preview" });

    const cta = owned
      ? `<div class="cta">
           <div style="font-weight:700;color:var(--navy)">You own this research</div>
           <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center">
             <a class="btn" href="/research/${esc(pub.slug)}/read">Read full research</a>
             <a class="btn btn-ghost" href="/research/${esc(pub.slug)}/download">Download PDF</a>
           </div>
         </div>`
      : `<div class="cta">
           <div class="price">${esc(money(pub.priceCents))}</div>
           <div class="sub">One-time purchase · full research, scorecards, sensitivity analysis &amp; references · downloadable PDF</div>
           <a class="btn" href="/research/${esc(pub.slug)}/checkout">Unlock full research →</a>
           ${req.user ? "" : `<div class="sub">You'll sign in first, then return here to pay.</div>`}
         </div>`;

    const body = `${cta}${previewHtml}${cta}`;
    res.send(shell(`${pub.title} — CRIPFCnt Research`, body, { user: req.user }));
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

    // Fallback: webhook may not have fired yet — verify the session server-side.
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

    const fullHtml = publicationCompleteHtml(pub.raw || pub.previewRaw || {}, { mode: "full" });
    const bar = `<div class="cta"><div style="font-weight:700;color:var(--navy)">Full research unlocked</div>
      <a class="btn" href="/research/${esc(pub.slug)}/download">Download PDF</a></div>`;
    res.send(shell(`${pub.title} — CRIPFCnt Research`, `${bar}${fullHtml}${bar}`, { user: req.user }));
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
