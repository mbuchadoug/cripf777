// utils/generatePublicationPdf.js
// ─────────────────────────────────────────────────────────────────────────────
// Renders a Publication to a professional, flexible PDF using Puppeteer.
//
// Unlike the SCOI generator this is SELF-CONTAINED: it builds a full HTML
// document directly from publicationCompleteHtml(raw) - no Handlebars view is
// required - so it keeps working no matter how the JSON template changes.
//
// Uses the SAME Chrome launch flags proven to work on the CRIPFCnt server
// (the --single-process / --no-zygote flags are deliberately NOT used because
// they crash Chrome on Linux kernel 5.18+ with seccomp).
// ─────────────────────────────────────────────────────────────────────────────
import fs from "fs";
import path from "path";
import { publicationCompleteHtml } from "./publicationCompleteHtml.js";

function buildHtmlDocument(pub, mode) {
  const source = mode === "preview" ? (pub.previewRaw || pub.raw) : (pub.raw || pub.previewRaw);
  const inner  = publicationCompleteHtml(source || {}, { mode, sourceChannel: pub.sourceChannel });
  const title  = pub.title || "Research Publication";
  return `<!doctype html><html lang="en"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${String(title).replace(/[<>]/g, "")}</title>
    <style>
      @import url('https://fonts.googleapis.com/css2?family=Crimson+Pro:ital,wght@0,400;0,600;0,700;1,400&family=Inter:wght@400;500;600;700;800&display=swap');
      html,body{margin:0;padding:0;background:#FBFAF7;}
    </style>
  </head><body>${inner}</body></html>`;
}

/**
 * generatePublicationPdf({ pub, mode })
 *   pub  : a Publication document (Mongoose doc or plain object)
 *   mode : "full" (default) or "preview"
 * returns { filename, filepath, url }
 */
export async function generatePublicationPdf({ pub, mode = "full" } = {}) {
  const safe = typeof pub.toObject === "function" ? pub.toObject({ getters: true }) : pub;
  if (!safe || !safe._id) throw new Error("Invalid publication object - missing _id");

  const baseDir = path.join(process.cwd(), "public", "docs", "publications");
  await fs.promises.mkdir(baseDir, { recursive: true });

  const tag = mode === "preview" ? "preview" : "full";
  const filename = `publication-${safe._id}-${tag}-${Date.now().toString(36)}.pdf`;
  const filepath = path.join(baseDir, filename);

  const html = buildHtmlDocument(safe, mode);

  // ── Import Puppeteer ────────────────────────────────────────────────────────
  let puppeteer;
  try { puppeteer = (await import("puppeteer")).default; }
  catch {
    try { puppeteer = (await import("puppeteer-core")).default; }
    catch { throw new Error("Puppeteer not installed - run: npm install puppeteer"); }
  }

  const browser = await puppeteer.launch({
    headless: "new",
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-sync",
      "--metrics-recording-only",
      "--mute-audio"
    ]
  });

  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "networkidle2", timeout: 30000 });
    await new Promise((r) => setTimeout(r, 1000)); // let fonts settle
    await page.emulateMediaType("print");

    await page.pdf({
      path: filepath,
      format: "A4",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: `
        <div style="font-family:Arial,sans-serif;font-size:9px;color:#94A3B8;
                    width:100%;padding:0 40px;box-sizing:border-box;text-align:right;">
          ${String(safe.series || "CRIPFCnt Research").replace(/[<>]/g, "")}
        </div>`,
      footerTemplate: `
        <div style="font-family:Arial,sans-serif;font-size:9px;color:#94A3B8;
                    width:100%;padding:0 40px;box-sizing:border-box;
                    display:flex;justify-content:space-between;align-items:center;">
          <span>${String(safe.author || "Donald Mataranyika").replace(/[<>]/g, "")}</span>
          <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
        </div>`,
      margin: { top: "52px", right: "0", bottom: "52px", left: "0" }
    });

    console.log(`[Publication PDF] ✅ Generated: ${filename}`);
    return { filename, filepath, url: `/docs/publications/${filename}` };
  } finally {
    await browser.close().catch(() => {});
  }
}

export default generatePublicationPdf;
