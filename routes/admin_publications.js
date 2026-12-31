// routes/admin_publications.js
// ─────────────────────────────────────────────────────────────────────────────
// ADMIN Publications / Research manager. Upload (JSON file OR paste), list,
// view, set price, publish/unpublish, generate & download PDF, delete.
// Fully additive. Gated to admins (ADMIN_EMAILS env, or user.isAdmin/role).
//
// Mount AFTER express.json()/urlencoded() (multipart is handled here by multer).
// ─────────────────────────────────────────────────────────────────────────────
import { Router } from "express";
import multer from "multer";
import fs from "fs";
import path from "path";
import Publication from "../models/publication.js";
import PublicationPurchase from "../models/publicationPurchase.js";
import { normalizePublication } from "../utils/publicationImportNormalizer.js";
import { publicationCompleteHtml } from "../utils/publicationCompleteHtml.js";
import { generatePublicationPdf } from "../utils/generatePublicationPdf.js";
import { ensureAuth } from "../middleware/authGuard.js";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
const money = (c) => `$${((c || 0) / 100).toFixed(2)}`;
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ── Admin guard ──────────────────────────────────────────────────────────────
function ensureAdmin(req, res, next) {
  ensureAuth(req, res, () => {
    const admins = (process.env.ADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const email = ((req.user && req.user.email) || "").toLowerCase();
    const isAdmin = (admins.length && admins.includes(email)) || req.user?.isAdmin === true || req.user?.role === "admin";
    if (!isAdmin) return res.status(403).send("Admins only.");
    next();
  });
}

function shell(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');
:root{--navy:#0F1C2E;--navy2:#1E3A5F;--gold:#B8943F;--cream:#FBFAF7;--ln:#E8E6E0;--g500:#6B7280;--g700:#374151;}
*{box-sizing:border-box;}body{margin:0;background:var(--cream);color:#14202E;font-family:'Inter',system-ui,sans-serif;}
.wrap{max-width:1040px;margin:0 auto;padding:0 20px 60px;}
.top{background:var(--navy);color:#fff;padding:16px 0;}.top .wrap{padding-bottom:0;display:flex;justify-content:space-between;align-items:center;}
.top b{color:#C9A961;}
h1{font-size:1.5rem;margin:26px 0 4px;}.lede{color:var(--g500);margin:0 0 20px;font-size:.92rem;}
.btn{display:inline-block;background:var(--gold);color:var(--navy);font-weight:700;border:none;border-radius:9px;padding:9px 16px;font-size:.86rem;text-decoration:none;cursor:pointer;font-family:inherit;}
.btn:hover{filter:brightness(1.05);}.btn-ghost{background:#fff;border:1px solid var(--ln);color:var(--g700);}
.btn-nav{background:var(--navy2);color:#fff;}.btn-danger{background:#fff;border:1px solid #E7C3C3;color:#A33;}
.btn-sm{padding:6px 11px;font-size:.78rem;}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--ln);border-radius:12px;overflow:hidden;}
th{background:var(--navy);color:#fff;text-align:left;padding:11px 12px;font-size:.76rem;letter-spacing:.02em;}
td{padding:11px 12px;border-bottom:1px solid var(--ln);font-size:.85rem;vertical-align:middle;}
tr:last-child td{border-bottom:none;}
.pill{font-size:.7rem;font-weight:700;padding:2px 9px;border-radius:20px;letter-spacing:.03em;}
.pill-pub{background:#E7F3EC;color:#1E7A46;}.pill-draft{background:#F0EFEA;color:#8A7A3A;}
.actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center;}
.card{background:#fff;border:1px solid var(--ln);border-radius:14px;padding:22px;margin:18px 0;}
label{display:block;font-weight:600;font-size:.85rem;margin:14px 0 6px;}
input[type=text],input[type=number],textarea{width:100%;border:1px solid var(--ln);border-radius:9px;padding:10px 12px;font-family:inherit;font-size:.86rem;}
textarea{min-height:150px;font-family:ui-monospace,Menlo,monospace;font-size:.78rem;}
.muted{color:var(--g500);font-size:.8rem;}.row2{display:grid;grid-template-columns:1fr 1fr;gap:18px;}
@media(max-width:720px){.row2{grid-template-columns:1fr;}}
.flash{background:#FBF6EA;border:1px solid #EADFC2;color:#8A6D23;border-radius:10px;padding:12px 14px;font-size:.85rem;margin:14px 0;}
.hint{background:#F4F7FB;border:1px solid #DCE6F1;color:#2A4A6B;border-radius:10px;padding:12px 14px;font-size:.82rem;margin:10px 0;}
code{background:#F0EFEA;padding:1px 6px;border-radius:5px;font-size:.82em;}
</style></head><body>
<div class="top"><div class="wrap"><div><b>CRIPFCnt</b> · Publications Admin</div>
<div><a class="btn btn-sm btn-ghost" href="/research" target="_blank">View public site ↗</a></div></div></div>
<div class="wrap">${body}</div>
<script>
async function act(url, method){const r=await fetch(url,{method:method||'POST',headers:{'Accept':'application/json'}});
  if(r.ok){location.reload();}else{const t=await r.text();alert('Failed: '+t);}}
async function delPub(id,title){if(!confirm('Delete "'+title+'"? This cannot be undone.'))return;
  const r=await fetch('/admin/publications/'+id,{method:'DELETE'});if(r.ok)location.reload();else alert('Delete failed');}
async function genPdf(id){const b=event.target;b.disabled=true;b.textContent='Generating…';
  const r=await fetch('/admin/publications/'+id+'/generate-pdf',{method:'POST'});
  if(r.ok){location.reload();}else{b.disabled=false;b.textContent='Gen PDF';alert('PDF failed: '+await r.text());}}
</script></body></html>`;
}

// ── LIST ──────────────────────────────────────────────────────────────────────
router.get("/admin/publications", ensureAdmin, async (req, res) => {
  try {
    await Publication.ensureTextbookMeta();
    const pubs = (await Publication.find({}).lean()).sort((a, b) => {
      const an = a.textbookNo == null, bn = b.textbookNo == null;
      if (an !== bn) return an ? 1 : -1;
      if (!an && a.textbookNo !== b.textbookNo) return a.textbookNo - b.textbookNo;
      const ac = Number.isFinite(a.chapterNo) ? a.chapterNo : 1e9, bc = Number.isFinite(b.chapterNo) ? b.chapterNo : 1e9;
      if (ac !== bc) return ac - bc;
      return new Date(a.createdAt) - new Date(b.createdAt);
    });
    const counts = await PublicationPurchase.aggregate([{ $group: { _id: "$publicationId", n: { $sum: 1 } } }]);
    const sales = Object.fromEntries(counts.map((c) => [String(c._id), c.n]));

    const rows = pubs.map((p) => `
      <tr>
        <td>
          <form class="actions" method="POST" action="/admin/publications/${p._id}/textbook" style="gap:4px;align-items:center">
            <span class="muted" style="font-size:.72rem">No.</span>
            <input type="number" name="textbookNo" min="0" placeholder="—" value="${p.textbookNo ?? ""}" style="width:54px;padding:4px 6px;font-size:.78rem" title="Study Textbook number (blank = none)">
            <span class="muted" style="font-size:.72rem">Ch</span>
            <input type="number" name="chapterNo" min="0" placeholder="—" value="${p.chapterNo ?? ""}" style="width:48px;padding:4px 6px;font-size:.78rem" title="Chapter within the textbook">
            <button class="btn btn-sm btn-ghost" type="submit" title="Save textbook no. &amp; chapter">Save</button>
          </form>
        </td>
        <td><strong>${esc(p.title)}</strong><br><span class="muted">/research/${esc(p.slug)}</span></td>
        <td>${esc(money(p.priceCents))}</td>
        <td><span class="pill ${p.status === "published" ? "pill-pub" : "pill-draft"}">${esc(p.status)}</span></td>
        <td>${p.pdfUrl ? "✅" : "-"}</td>
        <td>${sales[String(p._id)] || 0}</td>
        <td><div class="actions">
          <a class="btn btn-sm btn-nav" href="/admin/publications/${p._id}">View</a>
          <button class="btn btn-sm btn-ghost" onclick="genPdf('${p._id}')">Gen PDF</button>
          <a class="btn btn-sm btn-ghost" href="/admin/publications/${p._id}/download-pdf">Download</a>
          <button class="btn btn-sm ${p.status === "published" ? "btn-ghost" : "btn"}" onclick="act('/admin/publications/${p._id}/status')">${p.status === "published" ? "Unpublish" : "Publish"}</button>
          <button class="btn btn-sm btn-danger" onclick="delPub('${p._id}','${esc(p.title).replace(/'/g, "")}')">Delete</button>
        </div>
        <form class="actions" style="margin-top:6px" method="POST" action="/admin/publications/${p._id}/price">
          <input type="number" name="price" step="0.01" min="0" value="${((p.priceCents || 0) / 100).toFixed(2)}" style="width:92px;padding:5px 8px;font-size:.78rem">
          <button class="btn btn-sm btn-ghost" type="submit">Set price</button>
        </form></td>
      </tr>`).join("");

    const body = `
      <h1>Publications &amp; Research</h1>
      <p class="lede">Upload research, set a price, publish, and let readers unlock the full PDF for ${esc(money(999))} (default). The <strong>Textbook No.</strong> is the author's study-textbook number (chapters of one textbook share it); <strong>Ch</strong> orders chapters within a textbook. Leave Textbook No. blank for a publication with no study-textbook number — it lists under “Other Publications”. Both auto-fill from the series on import; edit and Save to correct. SCOI reports are separate and unaffected.</p>
      <p><a class="btn" href="/admin/publications/new">+ Upload new publication</a></p>
      ${pubs.length ? `<table><thead><tr><th>Textbook&nbsp;/&nbsp;Ch</th><th>Title</th><th>Price</th><th>Status</th><th>PDF</th><th>Sales</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table>`
        : `<div class="flash">No publications yet. Click <strong>Upload new publication</strong> to add your first one.</div>`}`;
    res.send(shell("Publications Admin", body));
  } catch (err) {
    console.error("[admin publications list]", err);
    res.status(500).send("Failed to load");
  }
});

// ── NEW (upload form) ─────────────────────────────────────────────────────────
router.get("/admin/publications/new", ensureAdmin, (req, res) => {
  const body = `
    <p><a class="muted" href="/admin/publications">← Back to list</a></p>
    <h1>Upload a publication</h1>
    <p class="lede">Provide the <strong>full (paid)</strong> research, and optionally a <strong>preview</strong> teaser. Each can be a <code>.json</code> file or pasted JSON. Templates are flexible - any structure is preserved and rendered.</p>
    <div class="hint">If you don't supply a preview, readers see an auto-generated teaser (cover + abstract + keywords). Price defaults to <strong>${esc(money(999))}</strong> when your JSON has none; you can change it anytime.</div>
    <form class="card" method="POST" action="/admin/publications" enctype="multipart/form-data">
      <div class="row2">
        <div>
          <h3 style="margin:0 0 4px">Preview (public teaser)</h3>
          <label>Upload preview .json <span class="muted">(optional)</span></label>
          <input type="file" name="previewFile" accept="application/json,.json">
          <label>…or paste preview JSON</label>
          <textarea name="previewJson" placeholder='{ "metadata": { "title": "…" }, "abstract": "…", "keywords": [ … ] }'></textarea>
        </div>
        <div>
          <h3 style="margin:0 0 4px">Full research (paid) <span style="color:#A33">*</span></h3>
          <label>Upload full .json</label>
          <input type="file" name="fullFile" accept="application/json,.json">
          <label>…or paste full JSON</label>
          <textarea name="fullJson" placeholder='{ "metadata": { "title": "…", "price": 9.99 }, "sections": [ … ] }'></textarea>
        </div>
      </div>
      <label>Price (USD) <span class="muted">- leave blank to use the JSON price or the ${esc(money(999))} default</span></label>
      <input type="number" name="price" step="0.01" min="0" placeholder="9.99" style="max-width:160px">
      <label style="display:flex;align-items:center;gap:8px;margin-top:16px;font-weight:500">
        <input type="checkbox" name="publish" value="1" style="width:auto"> Publish immediately (otherwise saved as draft)</label>
      <div style="margin-top:18px"><button class="btn" type="submit">Import publication →</button></div>
    </form>`;
  res.send(shell("Upload publication", body));
});

// ── CREATE ────────────────────────────────────────────────────────────────────
router.post("/admin/publications",
  ensureAdmin,
  upload.fields([{ name: "previewFile", maxCount: 1 }, { name: "fullFile", maxCount: 1 }]),
  async (req, res) => {
    try {
      const fullInput = req.files?.fullFile?.[0]?.buffer?.toString("utf8") || req.body.fullJson || "";
      const previewInput = req.files?.previewFile?.[0]?.buffer?.toString("utf8") || req.body.previewJson || null;
      if (!fullInput || !String(fullInput).trim()) {
        return res.status(400).send(shell("Error", `<div class="flash">The full research document is required. <a href="/admin/publications/new">Go back</a>.</div>`));
      }

      const { record, warnings } = normalizePublication(fullInput, { previewInput: previewInput || undefined });

      // Price override from the form (dollars) wins when provided.
      if (req.body.price != null && String(req.body.price).trim() !== "") {
        const d = Number(req.body.price);
        if (Number.isFinite(d) && d >= 0) record.priceCents = Math.round(d * 100);
      }
      if (req.body.publish === "1") record.status = "published";

      // Ensure a unique slug.
      let slug = record.slug, i = 2;
      while (await Publication.exists({ slug })) { slug = `${record.slug}-${i++}`; }
      record.slug = slug;

      const pub = await Publication.create(record);
      console.log(`[admin publications] created ${pub._id} (${pub.slug})`);
      return res.redirect(`/admin/publications/${pub._id}?created=1`);
    } catch (err) {
      console.error("[admin publications create]", err);
      return res.status(500).send(shell("Error", `<div class="flash">Import failed: ${esc(err.message)}. <a href="/admin/publications/new">Try again</a>.</div>`));
    }
  }
);

// ── VIEW (admin) ──────────────────────────────────────────────────────────────
router.get("/admin/publications/:id", ensureAdmin, async (req, res) => {
  try {
    const pub = await Publication.findById(req.params.id).lean();
    if (!pub) return res.status(404).send("Not found");
    const previewHtml = publicationCompleteHtml(pub.previewRaw || pub.raw || {}, { mode: "preview", sourceChannel: pub.sourceChannel });
    const fullHtml = publicationCompleteHtml(pub.raw || {}, { mode: "full", sourceChannel: pub.sourceChannel });

    const body = `
      <p><a class="muted" href="/admin/publications">← Back to list</a></p>
      ${req.query.created ? `<div class="flash">✅ Publication imported. It's a <strong>draft</strong> - click Publish when ready.</div>` : ""}
      <h1>${esc(pub.title)}</h1>
      <p class="lede">${esc(pub.subtitle || "")}</p>
      <div class="card">
        <div class="actions">
          <span class="pill ${pub.status === "published" ? "pill-pub" : "pill-draft"}">${esc(pub.status)}</span>
          <span class="muted">Price ${esc(money(pub.priceCents))}</span>
          <span class="muted">· /research/${esc(pub.slug)}</span>
        </div>
        <div class="actions" style="margin-top:14px">
          <button class="btn btn-sm ${pub.status === "published" ? "btn-ghost" : "btn"}" onclick="act('/admin/publications/${pub._id}/status')">${pub.status === "published" ? "Unpublish" : "Publish"}</button>
          <button class="btn btn-sm btn-ghost" onclick="genPdf('${pub._id}')">Generate PDF</button>
          <a class="btn btn-sm btn-ghost" href="/admin/publications/${pub._id}/download-pdf">Download full PDF</a>
          <a class="btn btn-sm btn-ghost" href="/admin/publications/${pub._id}/download-preview-pdf">Download preview PDF</a>
          ${pub.status === "published" ? `<a class="btn btn-sm btn-nav" href="/research/${esc(pub.slug)}" target="_blank">Public page ↗</a>` : ""}
        </div>
      </div>
      <h2 style="font-size:1.1rem;margin-top:30px">Preview (what the public sees)</h2>
      <div style="border:1px solid var(--ln);border-radius:14px;overflow:hidden;margin-bottom:30px">${previewHtml}</div>
      <h2 style="font-size:1.1rem">Full research (paid)</h2>
      <div style="border:1px solid var(--ln);border-radius:14px;overflow:hidden">${fullHtml}</div>`;
    res.send(shell(`${pub.title} - Admin`, body));
  } catch (err) {
    console.error("[admin publication view]", err);
    res.status(500).send("Failed to load");
  }
});

// ── SET TEXTBOOK NO. / CHAPTER ────────────────────────────────────────────────
router.post("/admin/publications/:id/textbook", ensureAdmin, async (req, res) => {
  try {
    const parseNum = (v) => {
      if (v == null || String(v).trim() === "") return null;
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const textbookNo = parseNum(req.body?.textbookNo);
    const chapterNo = parseNum(req.body?.chapterNo);
    // tbResolved=true so ensureTextbookMeta won't re-parse over the admin's value.
    await Publication.findByIdAndUpdate(req.params.id, { $set: { textbookNo, chapterNo, tbResolved: true } });
    return res.redirect("/admin/publications");
  } catch (err) { console.error("[admin publication textbook]", err); return res.status(500).send("Failed"); }
});

// ── SET PRICE ─────────────────────────────────────────────────────────────────
router.post("/admin/publications/:id/price", ensureAdmin, async (req, res) => {
  try {
    const d = Number(req.body?.price);
    if (!Number.isFinite(d) || d < 0) return res.status(400).send("Invalid price");
    await Publication.findByIdAndUpdate(req.params.id, { $set: { priceCents: Math.round(d * 100) } });
    return res.redirect("/admin/publications");
  } catch (err) { console.error("[admin publication price]", err); return res.status(500).send("Failed"); }
});

// ── TOGGLE PUBLISH ────────────────────────────────────────────────────────────
router.post("/admin/publications/:id/status", ensureAdmin, async (req, res) => {
  try {
    const pub = await Publication.findById(req.params.id);
    if (!pub) return res.status(404).json({ error: "Not found" });
    pub.status = pub.status === "published" ? "draft" : "published";
    await pub.save();
    if (pub.status === "published") await Publication.ensureTextbookMeta();  // resolve textbook no. + chapter
    return res.json({ success: true, status: pub.status });
  } catch (err) { console.error("[admin publication status]", err); return res.status(500).json({ error: err.message }); }
});

// ── GENERATE PDF (full + preview) ─────────────────────────────────────────────
router.post("/admin/publications/:id/generate-pdf", ensureAdmin, async (req, res) => {
  try {
    const pub = await Publication.findById(req.params.id);
    if (!pub) return res.status(404).json({ error: "Not found" });
    const full = await generatePublicationPdf({ pub, mode: "full" });
    pub.pdfUrl = full.url;
    if (pub.previewRaw) {
      try { const prev = await generatePublicationPdf({ pub, mode: "preview" }); pub.previewPdfUrl = prev.url; } catch {}
    }
    await pub.save();
    return res.json({ success: true, url: full.url });
  } catch (err) { console.error("[admin publication gen-pdf]", err); return res.status(500).send(err.message); }
});

// ── DOWNLOAD (full / preview) ─────────────────────────────────────────────────
async function streamPdf(res, pub, mode) {
  const safeName = `CRIPFCnt-${mode}-${String(pub.slug || pub._id).replace(/[^a-zA-Z0-9-_]/g, "-")}.pdf`;
  const stored = mode === "preview" ? pub.previewPdfUrl : pub.pdfUrl;
  if (stored) {
    const p = path.join(process.cwd(), "public", stored);
    if (fs.existsSync(p)) {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
      return fs.createReadStream(p).pipe(res);
    }
  }
  const pdf = await generatePublicationPdf({ pub, mode });
  const field = mode === "preview" ? "previewPdfUrl" : "pdfUrl";
  await Publication.findByIdAndUpdate(pub._id, { $set: { [field]: pdf.url } });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
  return fs.createReadStream(pdf.filepath).pipe(res);
}

router.get("/admin/publications/:id/download-pdf", ensureAdmin, async (req, res) => {
  try {
    const pub = await Publication.findById(req.params.id);
    if (!pub) return res.status(404).send("Not found");
    return streamPdf(res, pub, "full");
  } catch (err) { console.error("[admin publication download]", err); res.status(500).send(err.message); }
});

router.get("/admin/publications/:id/download-preview-pdf", ensureAdmin, async (req, res) => {
  try {
    const pub = await Publication.findById(req.params.id);
    if (!pub) return res.status(404).send("Not found");
    return streamPdf(res, pub, "preview");
  } catch (err) { console.error("[admin publication preview download]", err); res.status(500).send(err.message); }
});

// ── DELETE ────────────────────────────────────────────────────────────────────
router.delete("/admin/publications/:id", ensureAdmin, async (req, res) => {
  try {
    const pub = await Publication.findByIdAndDelete(req.params.id);
    if (!pub) return res.status(404).json({ error: "Not found" });
    for (const u of [pub.pdfUrl, pub.previewPdfUrl]) {
      if (u) fs.unlink(path.join(process.cwd(), "public", u), () => {});
    }
    return res.json({ success: true });
  } catch (err) { console.error("[admin publication delete]", err); return res.status(500).json({ error: err.message }); }
});

export default router;