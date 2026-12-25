// services/zqQuotePdf.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote QUOTATION PDF - professional A4 layout with the ZimQuote logo.
// Used by services/quoteDesk.js (buildAndSendQuote). If anything here fails the
// Quote Desk falls back to the classic generatePDF (routes/twilio_biz.js), so a
// quote is never blocked. Switch back to the classic look: ZQ_QUOTE_PDF=classic
//
//   renderQuotePdf({ number, date, validDays, draft, brand: "zimquote"|"seller"|"plain",
//                    from: { name, lines: [] }, to: { name, phone, ref, area },
//                    summary, items: [{ item, qty, unit, total }], notes: [] })
//   → { filename, path }   (written to <root>/docs/generated/quotes/)
//
// Logo: public/zq-quote-logo.png (rounded icon), else public/zimQouteLogo.jpeg.
// Optional .env: ZQ_QUOTE_WEBSITE, ZQ_QUOTE_EMAIL, ZQ_QUOTE_PAY_METHODS, ZQ_QUOTE_TERMS
// ═════════════════════════════════════════════════════════════════════════════
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const QUOTE_DIR = path.join(ROOT, "docs", "generated", "quotes");

const C = { teal: "#035A55", teal2: "#0B6E67", tealSoft: "#E8F2F1", gold: "#F6C437", ink: "#1F2A3A", grey: "#5F6B7A", line: "#D9E2E1", zebra: "#F6F9F9", white: "#FFFFFF" };
const A4 = { w: 595.28, h: 841.89 };
const M = 40;                       // page margin
const FOOT = 46;                    // footer height

// Standard PDF fonts only know Latin-1: drop emoji / other symbols, keep common punctuation.
function clean(s) {
  return String(s == null ? "" : s)
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, "-").replace(/\u2026/g, "...")
    .replace(/[\u2022\u00B7]/g, "·").replace(/\u00D7/g, "x")
    .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\u00FF]/g, "").replace(/[ \t]{2,}/g, " ").trim();
}
const money = (n) => "$" + (Math.round((Number(n) || 0) * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyFmt = (n) => { const v = Number(n) || 0; return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000); };
const fmtDate = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Harare" });

function words(n) {
  const a = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
  const t = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
  const lt1000 = (x) => {
    let s = "";
    if (x >= 100) { s += a[Math.floor(x / 100)] + " hundred"; x %= 100; if (x) s += " and "; }
    if (x >= 20) { s += t[Math.floor(x / 10)]; if (x % 10) s += "-" + a[x % 10]; } else if (x) s += a[x];
    return s;
  };
  const dollars = Math.floor(n), cents = Math.round((n - dollars) * 100);
  if (dollars > 999999999) return "";
  const parts = [];
  const mil = Math.floor(dollars / 1e6), th = Math.floor((dollars % 1e6) / 1000), rest = dollars % 1000;
  if (mil) parts.push(lt1000(mil) + " million");
  if (th) parts.push(lt1000(th) + " thousand");
  if (rest) parts.push((parts.length && rest < 100 ? "and " : "") + lt1000(rest));
  let s = (parts.join(" ") || "zero") + " US dollar" + (dollars === 1 ? "" : "s");
  if (cents) s += " and " + lt1000(cents) + " cent" + (cents === 1 ? "" : "s");
  s = s.charAt(0).toUpperCase() + s.slice(1);
  return s + " only";
}

function logoPath() {
  for (const f of ["zq-quote-logo.png", "zimQouteLogo.png", "zimQouteLogo.jpeg", "zimQouteLogo.jpg"]) {
    const p = path.join(ROOT, "public", f);
    try { if (fs.existsSync(p)) return p; } catch (_) {}
  }
  return null;
}

export async function renderQuotePdf(o = {}) {
  const PDFDocument = (await import("pdfkit")).default;
  const brand = o.brand || "zimquote";
  const site = clean(process.env.ZQ_QUOTE_WEBSITE || "zimqoute.co.zw");
  const email = clean(process.env.ZQ_QUOTE_EMAIL || "");
  const items = (o.items || []).map(l => {
    const qty = Number(l.qty) || 1, unit = Number(l.unit) || 0;
    return { item: clean(l.item) || "Item", qty, unit, total: Math.round((Number(l.total) || qty * unit) * 100) / 100 };
  });
  const total = Math.round(items.reduce((s, l) => s + l.total, 0) * 100) / 100;
  const date = o.date ? new Date(o.date) : new Date();
  const validDays = Number(o.validDays) || 7;
  const valid = new Date(date.getTime() + validDays * 86400000);
  const number = clean(o.number || "");
  const title = clean(o.title || "QUOTATION");

  await fs.promises.mkdir(QUOTE_DIR, { recursive: true });
  const filename = `${(number || "quote").replace(/[^A-Za-z0-9-]+/g, "-")}-${Date.now().toString(36)}.pdf`;
  const file = path.join(QUOTE_DIR, filename);

  const doc = new PDFDocument({ size: "A4", margin: 0, bufferPages: true,
    info: { Title: `${title} ${number}`, Author: brand === "seller" ? clean(o.from?.name) : "ZimQuote", Subject: title, Creator: "ZimQuote" } });
  const out = fs.createWriteStream(file);
  doc.pipe(out);

  const W = A4.w, H = A4.h, CW = W - M * 2;
  const logo = brand === "zimquote" ? logoPath() : null;
  let y = 0;

  // ── Header ────────────────────────────────────────────────────────────────
  function header(first) {
    const hh = first ? 124 : 58;
    const dark = brand !== "plain";
    doc.save().rect(0, 0, W, hh).fill(dark ? C.teal : "#F1F4F6").restore();
    if (dark) doc.save().rect(0, hh, W, 4).fill(C.gold).restore();
    const ink = dark ? C.white : C.ink, soft = dark ? "#BFDCD9" : C.grey;
    let tx = M;
    if (first) {
      if (logo) {
        try { doc.image(logo, M, 26, { width: 68, height: 68 }); tx = M + 82; } catch (_) {}
      } else if (brand === "seller") {
        const ini = clean(o.from?.name || "S").split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase() || "S";
        doc.save().roundedRect(M, 30, 60, 60, 12).fill(C.white).restore();
        doc.font("Helvetica-Bold").fontSize(22).fillColor(C.teal).text(ini, M, 50, { width: 60, align: "center" });
        tx = M + 74;
      }
      const name = brand === "zimquote" ? "ZimQuote" : clean(o.from?.name || "Quotation");
      doc.font("Helvetica-Bold").fontSize(brand === "zimquote" ? 24 : 18).fillColor(ink).text(name, tx, 36, { width: 250, lineBreak: false, ellipsis: true });
      const tag = brand === "zimquote" ? "Quotes, services & deliveries on WhatsApp" : brand === "seller" ? "Quoted via ZimQuote" : "";
      if (tag) doc.font("Helvetica").fontSize(9).fillColor(soft).text(tag, tx, 66, { width: 250 });
      if (brand === "zimquote") doc.font("Helvetica").fontSize(9).fillColor(soft).text(`${site}${email ? "  ·  " + email : ""}`, tx, 79, { width: 250 });
      // right block
      doc.font("Helvetica-Bold").fontSize(26).fillColor(ink).text(title, W - M - 240, 28, { width: 240, align: "right", characterSpacing: 1.5 });
      doc.font("Helvetica-Bold").fontSize(11).fillColor(dark ? C.gold : C.teal).text(o.draft ? "PREVIEW - NOT SENT" : `No. ${number}`, W - M - 240, 62, { width: 240, align: "right" });
      doc.font("Helvetica").fontSize(9).fillColor(soft)
        .text(`Date: ${fmtDate(date)}`, W - M - 240, 80, { width: 240, align: "right" })
        .text(`Valid until: ${fmtDate(valid)}`, W - M - 240, 93, { width: 240, align: "right" });
      return hh + 22;
    }
    doc.font("Helvetica-Bold").fontSize(13).fillColor(ink).text(brand === "zimquote" ? "ZimQuote" : clean(o.from?.name || ""), M, 22, { width: 260 });
    doc.font("Helvetica").fontSize(9).fillColor(soft).text(`${title} ${o.draft ? "(preview)" : number}  ·  continued`, W - M - 260, 25, { width: 260, align: "right" });
    return hh + 22;
  }

  function newPage() { doc.addPage({ size: "A4", margin: 0 }); y = header(false); }
  function ensure(h) { if (y + h > H - FOOT - 20) { newPage(); return true; } return false; }

  y = header(true);

  // ── Parties ───────────────────────────────────────────────────────────────
  const colW = (CW - 16) / 2;
  const toLines = [o.to?.name, o.to?.phone, o.to?.area, o.to?.ref ? `Request ${o.to.ref}` : ""].map(clean).filter(Boolean);
  const fromLines = (o.from?.lines || []).map(clean).filter(Boolean);
  const boxH = Math.max(toLines.length, fromLines.length + 1, 3) * 14 + 34;
  function party(x, label, first, rest) {
    doc.save().roundedRect(x, y, colW, boxH, 8).fill(C.tealSoft).restore();
    doc.save().rect(x, y + 10, 3, boxH - 20).fill(C.teal).restore();
    doc.font("Helvetica-Bold").fontSize(8).fillColor(C.teal).text(label, x + 16, y + 12, { characterSpacing: 1.2 });
    let yy = y + 28;
    if (first) { doc.font("Helvetica-Bold").fontSize(11).fillColor(C.ink).text(first, x + 16, yy, { width: colW - 28, lineBreak: false, ellipsis: true }); yy += 16; }
    doc.font("Helvetica").fontSize(9.5).fillColor(C.grey);
    for (const l of rest) { doc.text(l, x + 16, yy, { width: colW - 28, lineBreak: false, ellipsis: true }); yy += 14; }
  }
  party(M, "QUOTATION FOR", toLines[0] || "Customer", toLines.slice(1));
  party(M + colW + 16, "FROM", brand === "zimquote" ? "ZimQuote" : clean(o.from?.name || ""), fromLines);
  y += boxH + 16;

  if (o.summary) {
    const s = clean(o.summary).slice(0, 300);
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor(C.ink).text("Re: ", M, y, { continued: true }).font("Helvetica").fillColor(C.grey).text(s, { width: CW });
    y = doc.y + 12;
  }

  // ── Items table ───────────────────────────────────────────────────────────
  const cols = [
    { k: "n", t: "#", w: 30, a: "center", p: 3 },
    { k: "item", t: "DESCRIPTION", w: CW - 30 - 52 - 88 - 92, a: "left" },
    { k: "qty", t: "QTY", w: 52, a: "center" },
    { k: "unit", t: "UNIT PRICE", w: 88, a: "right" },
    { k: "total", t: "AMOUNT", w: 92, a: "right" }
  ];
  const PAD = 8;
  function thead() {
    doc.save().roundedRect(M, y, CW, 26, 5).fill(C.teal).restore();
    let x = M;
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor(C.white);
    for (const c of cols) { const p = c.p ?? PAD; doc.text(c.t, x + p, y + 9, { width: c.w - p * 2, align: c.a, characterSpacing: 0.8 }); x += c.w; }
    y += 26;
  }
  thead();
  items.forEach((l, i) => {
    doc.font("Helvetica").fontSize(9.5);
    const hDesc = doc.heightOfString(l.item, { width: cols[1].w - PAD * 2 });
    const rh = Math.max(24, hDesc + 14);
    if (ensure(rh + 4)) thead();
    if (i % 2 === 1) doc.save().rect(M, y, CW, rh).fill(C.zebra).restore();
    const vals = [String(i + 1), l.item, qtyFmt(l.qty), money(l.unit), money(l.total)];
    let x = M;
    cols.forEach((c, j) => {
      doc.font(j === 4 ? "Helvetica-Bold" : "Helvetica").fontSize(9.5).fillColor(j === 0 ? C.grey : C.ink)
        .text(vals[j], x + (c.p ?? PAD), y + 7, { width: c.w - (c.p ?? PAD) * 2, align: c.a, lineBreak: j === 1 });
      x += c.w;
    });
    y += rh;
    doc.save().moveTo(M, y).lineTo(M + CW, y).lineWidth(0.5).strokeColor(C.line).stroke().restore();
  });
  y += 14;

  // ── Totals + how to accept ────────────────────────────────────────────────
  ensure(150);
  const tw = 230, tx = M + CW - tw;
  const topY = y;
  doc.font("Helvetica").fontSize(10).fillColor(C.grey).text(`Subtotal (${items.length} item${items.length === 1 ? "" : "s"})`, tx, y, { width: tw - 100 });
  doc.font("Helvetica").fontSize(10).fillColor(C.ink).text(money(total), tx + tw - 110, y, { width: 110, align: "right" });
  y += 20;
  doc.save().roundedRect(tx, y, tw, 40, 6).fill(C.teal).restore();
  doc.font("Helvetica-Bold").fontSize(10).fillColor(C.white).text("TOTAL (USD)", tx + 14, y + 15, { characterSpacing: 1 });
  doc.font("Helvetica-Bold").fontSize(17).fillColor(C.gold).text(money(total), tx + 90, y + 11, { width: tw - 104, align: "right" });
  y += 48;
  const w = words(total);
  if (w) { doc.font("Helvetica-Oblique").fontSize(8.5).fillColor(C.grey).text(w, tx, y, { width: tw, align: "right" }); y = doc.y; }
  const rightBottom = y;

  if (brand !== "plain") {
    const bw = CW - tw - 20, bx = M;
    const pay = clean(process.env.ZQ_QUOTE_PAY_METHODS || "EcoCash · OneMoney · Bank transfer · Cash");
    const steps = [
      "Tap Accept on the WhatsApp message with this quotation.",
      `Pay with ${pay}. Use reference ${o.draft ? "the quotation number" : number}.`,
      "We confirm your payment and arrange delivery or the job."
    ];
    let by = topY;
    doc.save().roundedRect(bx, by, bw, 118, 8).lineWidth(1).strokeColor(C.line).stroke().restore();
    doc.font("Helvetica-Bold").fontSize(8).fillColor(C.teal).text("HOW TO ACCEPT THIS QUOTATION", bx + 14, by + 12, { characterSpacing: 1.1 });
    by += 30;
    steps.forEach((s, i) => {
      doc.save().circle(bx + 22, by + 6, 8).fill(C.gold).restore();
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor(C.ink).text(String(i + 1), bx + 14, by + 2.5, { width: 16, align: "center" });
      doc.font("Helvetica").fontSize(9).fillColor(C.ink).text(s, bx + 38, by, { width: bw - 52 });
      by = doc.y + 7;
    });
    y = Math.max(rightBottom, topY + 118) + 18;
  } else {
    y = rightBottom + 18;
  }

  // ── Notes & terms ─────────────────────────────────────────────────────────
  const terms = [
    ...(o.notes || []).map(clean).filter(Boolean),
    `This quotation is valid for ${validDays} days, until ${fmtDate(valid)}. Prices are in US dollars and subject to stock availability.`,
    ...(process.env.ZQ_QUOTE_TERMS ? String(process.env.ZQ_QUOTE_TERMS).split("|").map(clean).filter(Boolean) : [])
  ];
  doc.font("Helvetica").fontSize(9);
  const th = terms.reduce((s, t) => s + doc.heightOfString(t, { width: CW - 16 }) + 4, 0) + 26;
  ensure(Math.min(th, 300));
  doc.font("Helvetica-Bold").fontSize(8).fillColor(C.teal).text("NOTES & TERMS", M, y, { characterSpacing: 1.1 });
  y += 15;
  for (const t of terms) {
    ensure(24);
    doc.save().circle(M + 3, y + 4.5, 1.8).fill(C.teal).restore();
    doc.font("Helvetica").fontSize(9).fillColor(C.grey).text(t, M + 12, y, { width: CW - 16 });
    y = doc.y + 4;
  }
  if (brand !== "plain") {
    y += 10; ensure(30);
    doc.font("Helvetica-Bold").fontSize(10).fillColor(C.teal).text("Thank you for choosing ZimQuote.", M, y);
  }

  // ── Footer + preview watermark on every page ──────────────────────────────
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    if (o.draft) {
      doc.save().opacity(0.08).rotate(-32, { origin: [W / 2, H / 2] })
        .font("Helvetica-Bold").fontSize(110).fillColor(C.teal).text("PREVIEW", 0, H / 2 - 60, { width: W, align: "center", lineBreak: false }).restore();
    }
    const fy = H - FOOT + 6;
    doc.save().moveTo(M, fy).lineTo(W - M, fy).lineWidth(0.6).strokeColor(C.line).stroke().restore();
    const left = brand === "seller" ? `Quoted via ZimQuote  ·  ${site}` : brand === "plain" ? "" : `ZimQuote  ·  WhatsApp ${clean(o.botDisplay || "+263 77 114 3904")}  ·  ${site}`;
    doc.font("Helvetica").fontSize(8).fillColor(C.grey).text(left, M, fy + 10, { width: CW - 80, lineBreak: false });
    doc.text(`Page ${i - range.start + 1} of ${range.count}`, W - M - 80, fy + 10, { width: 80, align: "right", lineBreak: false });
  }

  doc.end();
  await new Promise((res, rej) => { out.on("finish", res); out.on("error", rej); });
  return { filename, path: file };
}

export default { renderQuotePdf, QUOTE_DIR };
