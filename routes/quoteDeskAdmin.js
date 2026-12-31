// routes/quoteDeskAdmin.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote Admin → 📝 QUOTE DESK  (web version of the WhatsApp desk)
//
// Registered from routes/supplierAdmin.js (same router, login and layout):
//   import { registerQuoteDeskAdminRoutes } from "./quoteDeskAdmin.js";
//   registerQuoteDeskAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat });
//
//   /zq-admin/quote-desk            inbox (tabs, search, stats, share link)
//   /zq-admin/quote-desk/new        log a phone-in / walk-in request
//   /zq-admin/quote-desk/:id        request: sellers (suggested - you choose),
//                                   quote builder → PDF → send, chat, connect
// ═════════════════════════════════════════════════════════════════════════════
import QuoteRequest from "../models/quoteRequest.js";
import SupplierProfile from "../models/supplierProfile.js";
import {
  suggestSellers, sendToSellers, sendToTrucks, chooseSeller, buildAndSendQuote, messageCustomer, messageSeller,
  forwardSellerReply, shareContacts, setStatus, adminCreateRequest, parseQuoteLines,
  quoteRequestLink, quotePlainLink, quoteWebLink, getQuoteShortLink, createQuoteShortLink, QUOTE_SHORT_MESSAGE,
  qRef, displayPhone, normPhone, resendQuote, sendDraftQuote, discardDraftQuote,
  sendInvoice, recordPayment, recordCost, booksSummary, syncBooks
} from "../services/quoteDesk.js";
import { QUOTE_EDITOR_JS } from "./quoteEditorClient.js";
import { suggestPlace, createFromChat } from "../services/zqConcierge.js";

const isId = id => /^[a-f0-9]{24}$/i.test(String(id || ""));
const money = n => `$${(Math.round((Number(n) || 0) * 100) / 100).toFixed(2)}`;
const fmt = d => d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" }) : "-";
const ago = d => { if (!d) return "-"; const m = Math.round((Date.now() - new Date(d)) / 60000); return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };
const qr = (data, s = 160) => `https://api.qrserver.com/v1/create-qr-code/?size=${s}x${s}&data=${encodeURIComponent(data)}&qzone=2`;
const STATUS = {
  new: ["🆕 New", "red"], working: ["🛠 Working", "orange"], sent_to_sellers: ["🏪 With sellers", "blue"],
  quoted: ["🧾 Quoted", "purple"], accepted: ["✅ Accepted", "green"], won: ["🏆 Won", "green"],
  lost: ["➖ Lost", "gray"], closed: ["🔒 Closed", "gray"], cancelled: ["❌ Cancelled", "gray"]
};
const OPEN = ["new", "working", "sent_to_sellers", "quoted", "accepted"];

export function registerQuoteDeskAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat }) {
  const sb = s => badge((STATUS[s] || [s])[0], (STATUS[s] || [0, "gray"])[1]);
  const flash = req =>
    (req.query.success ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">✅ ${esc(req.query.success)}</div>` : "") +
    (req.query.error ? `<div class="alert red" style="margin-bottom:14px">❌ ${esc(req.query.error)}</div>` : "");
  const go = (res, url, k, m) => res.redirect(`${url}${url.includes("?") ? "&" : "?"}${k}=${encodeURIComponent(m)}`);
  const nav = active => `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
    <a class="btn btn-sm ${active === "inbox" ? "btn-blue" : "btn-gray"}" href="/zq-admin/quote-desk">📝 Quote Desk</a>
    <a class="btn btn-sm ${active === "new" ? "btn-green" : "btn-gray"}" href="/zq-admin/quote-desk/new">➕ Log a request</a>
    <a class="btn btn-sm btn-gray" href="/zq-admin/quick-quote">⚡ Quick Quote (any number)</a></div>`;

  // ═══════════════════════════════════════════════════════════════════════════
  // INBOX
  // ═══════════════════════════════════════════════════════════════════════════
  router.get("/quote-desk", requireSupplierAdmin, async (req, res) => {
    try {
      const { tab = "open", q = "" } = req.query;
      const f = {};
      if (tab === "open") f.status = { $in: OPEN };
      else if (tab === "done") f.status = { $in: ["won"] };
      else if (tab === "closed") f.status = { $in: ["lost", "closed", "cancelled"] };
      else if (tab !== "all") f.status = tab;
      if (q.trim()) {
        const rx = new RegExp(q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        const ph = normPhone(q);
        f.$or = [{ ref: rx }, { text: rx }, { city: rx }, { area: rx }, { customerName: rx }, ...(ph.length >= 9 ? [{ customerPhone: ph }, { "sellers.phone": ph }] : [])];
      }
      const day = new Date(); day.setHours(0, 0, 0, 0);
      const month = new Date(); month.setDate(1); month.setHours(0, 0, 0, 0);
      const [list, nNew, nOpen, nToday, wonMonth] = await Promise.all([
        QuoteRequest.find(f).sort({ lastActivityAt: -1 }).limit(150).lean(),
        QuoteRequest.countDocuments({ status: "new" }),
        QuoteRequest.countDocuments({ status: { $in: OPEN } }),
        QuoteRequest.countDocuments({ createdAt: { $gte: day } }),
        QuoteRequest.find({ status: "won", closedAt: { $gte: month } }, { dealValue: 1, commission: 1 }).lean()
      ]);
      const dealSum = wonMonth.reduce((s, r) => s + (Number(r.dealValue) || 0), 0);
      const comSum = wonMonth.reduce((s, r) => s + (Number(r.commission) || 0), 0);
      const tabs = [["open", "Open"], ["new", "🆕 New"], ["sent_to_sellers", "With sellers"], ["quoted", "Quoted"], ["accepted", "Accepted"], ["done", "🏆 Won"], ["closed", "Lost / closed"], ["all", "All"]]
        .map(([v, l]) => `<a class="btn btn-sm ${tab === v ? "btn-blue" : "btn-gray"}" href="/zq-admin/quote-desk?tab=${v}">${l}</a>`).join(" ");
      const rows = list.map(r => {
        const replied = (r.sellers || []).filter(s => s.status === "replied").length;
        return `<tr${r.status === "new" ? ' style="background:#fff7ed"' : ""}>
          <td><a class="btn-link" href="/zq-admin/quote-desk/${r._id}"><strong>${esc(qRef(r))}</strong></a><br><small class="muted">${fmt(r.createdAt)}</small></td>
          <td>${esc(r.customerName || "")}<br><small>${esc(displayPhone(r.customerPhone))}</small></td>
          <td style="max-width:340px">${esc(String(r.text || "").slice(0, 140))}${(r.photos || []).length ? " 📷" : ""}</td>
          <td>${esc([r.area, r.city].filter(Boolean).join(", "))}</td>
          <td>${sb(r.status)}</td>
          <td>${(r.sellers || []).length} sent · <strong>${replied}</strong> replied</td>
          <td>${(r.quotes || []).length ? `${(r.quotes || []).length} · ${money(r.quotes[r.quotes.length - 1].total)}` : "-"}</td>
          <td><small>${ago(r.lastActivityAt)}</small></td></tr>`;
      }).join("");
      const link = quoteRequestLink();
      const webLink = quoteWebLink();
      const plain = quotePlainLink();
      const official = await getQuoteShortLink();     // null if not created yet / API unavailable
      res.send(layout("Quote Desk", `
${nav("inbox")}${flash(req)}
<div class="stats-grid">
  ${stat(nNew, "🆕 New - need action", "red")}${stat(nOpen, "Open requests", "blue")}${stat(nToday, "Requests today", "teal")}
  ${stat(wonMonth.length, "Won this month", "green")}${stat(money(dealSum), "Deal value (month)", "green")}${stat(money(comSum), "Your commission (month)", "purple")}
</div>
<div class="panel">
  <h3>📣 Market "Request a Quote" - your links</h3>
  <p class="muted" style="font-size:12px;margin:2px 0 10px">Short, clean links with no odd characters. Use the website link where people need to trust you first (Facebook, posters, flyers), and a WhatsApp link where they're already on WhatsApp (Status, groups, SMS). Every link lands in this Quote Desk.</p>
  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:14px">
    ${[
      ["🌐 Website (branded, builds trust)", webLink, "Opens a short ZimQuote page with a guided form and a WhatsApp button."],
      ["✅ Official WhatsApp short link", official?.link || "", official ? `Opens WhatsApp with “${esc(official.message)}” typed.` : "Not created yet - one click below. Looks like wa.me/message/ABC123 and is issued by WhatsApp itself."],
      ["💬 Plain WhatsApp link", plain, "Works everywhere, opens WhatsApp with “Quote” typed."]
    ].map(([t, l, d]) => `<div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px;display:flex;gap:12px">
      ${l ? `<a href="${qr(l, 300)}" target="_blank" title="Open large QR to download/print"><img src="${qr(l, 96)}" width="96" height="96" alt="QR"></a>` : ""}
      <div style="flex:1;min-width:0"><strong>${t}</strong><br><small class="muted">${d}</small>
        ${l ? `<div style="display:flex;gap:6px;margin-top:8px"><input value="${esc(l)}" readonly style="flex:1;min-width:0;font-size:13px" onclick="this.select()">
          <button type="button" class="btn btn-sm btn-gray" onclick="navigator.clipboard.writeText('${esc(l)}');this.textContent='Copied ✓'">Copy</button></div>`
        : `<form method="POST" action="/zq-admin/quote-desk/shortlink" style="margin-top:8px"><button class="btn btn-sm btn-green">✨ Create official short link</button></form>`}
      </div></div>`).join("")}
  </div>
  <details style="margin-top:12px"><summary><strong>📝 Ready-to-post captions</strong> (copy &amp; paste)</summary>
    ${[
      `Need a price? 📝 Get FREE quotes from trusted sellers in Zimbabwe - building materials, plumbers, electricians, solar, car parts and more. One message, prices come back on WhatsApp.\n👉 ${webLink}`,
      `Stop calling 10 shops for prices 📞❌\nSend one request on WhatsApp and ZimQuote gets you quotes from sellers near you. Free.\n👉 ${official?.link || plain}`,
      `Building? Get cement, bricks, sand & steel quoted FREE 🧱 Tell us what you need and where - quotes come to your WhatsApp.\n👉 ${webLink}`
    ].map(c => `<div style="display:flex;gap:8px;align-items:flex-start;margin-top:8px"><textarea readonly rows="3" style="flex:1;font-size:13px">${esc(c.replace(/\\n/g, "\n"))}</textarea>
      <button type="button" class="btn btn-sm btn-gray" onclick="navigator.clipboard.writeText(this.previousElementSibling.value);this.textContent='Copied ✓'">Copy</button></div>`).join("")}
  </details>
  <p class="muted" style="font-size:12px;margin-top:8px">Link used in bot messages: <code>${esc(link)}</code>${process.env.ZQ_QUOTE_LINK ? "" : " - set <code>ZQ_QUOTE_LINK</code> in .env to the official short link to use it everywhere."}</p>
</div>
<div class="panel">
  <div class="panel-head"><div style="display:flex;gap:6px;flex-wrap:wrap">${tabs}</div>
    <form class="filter-form" method="GET"><input type="hidden" name="tab" value="${esc(tab)}"><input name="q" value="${esc(q)}" placeholder="Ref, phone, words, area"><button>Search</button></form></div>
  <div style="overflow-x:auto"><table>
    <thead><tr><th>Ref</th><th>Customer</th><th>Request</th><th>Where</th><th>Status</th><th>Sellers</th><th>Quotes</th><th>Activity</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="8" class="muted" style="text-align:center;padding:30px">Nothing here.</td></tr>`}</tbody>
  </table></div>
</div>`));
    } catch (e) { res.send(layout("Quote Desk", `<div class="alert red">${esc(e.message)}</div>`)); }
  });

  // Official WhatsApp short link (wa.me/message/…) for marketing
  router.post("/quote-desk/shortlink", requireSupplierAdmin, async (req, res) => {
    try {
      const r = await createQuoteShortLink();
      go(res, "/zq-admin/quote-desk", "success", `Official short link ready: ${r.link} - add ZQ_QUOTE_LINK=${r.link} to .env to use it in all bot messages.`);
    } catch (e) {
      go(res, "/zq-admin/quote-desk", "error", "WhatsApp didn't create the link: " + (e?.response?.data?.error?.message || e.message));
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // LOG A REQUEST (phone-in / walk-in)
  // ═══════════════════════════════════════════════════════════════════════════
  router.get("/quote-desk/new", requireSupplierAdmin, (req, res) => {
    res.send(layout("Quote Desk", `
${nav("new")}${flash(req)}
<div class="panel edit-form" style="max-width:720px"><h3>➕ Log a quote request</h3>
<p class="muted" style="margin-bottom:12px">For customers who call, walk in or message you directly. They'll get updates and the quotation on WhatsApp.</p>
<form method="POST" action="/zq-admin/quote-desk/new">
  <div class="form-grid">
    <div class="fg"><label>Customer WhatsApp *</label><input name="customerPhone" required placeholder="0772 123 456"></div>
    <div class="fg"><label>Customer name</label><input name="customerName" placeholder="Mr Moyo"></div>
  </div>
  <div class="fg full"><label>What do they need? *</label><textarea name="text" rows="4" required placeholder="20 bags cement 50kg, 3m³ river sand, delivered to Avondale"></textarea></div>
  <div class="fg"><label>City (blank = detect from the text)</label><input name="city" placeholder="Harare"></div>
  <label style="display:block;margin:10px 0"><input type="checkbox" name="notify" value="1" checked> Tell the customer on WhatsApp that we received it</label>
  <div class="form-actions"><button class="btn btn-green">Create request</button></div>
</form></div>`));
  });
  router.post("/quote-desk/new", requireSupplierAdmin, async (req, res) => {
    try {
      const b = req.body || {};
      const doc = await adminCreateRequest({ customerPhone: b.customerPhone, customerName: String(b.customerName || "").trim(), text: b.text, city: String(b.city || "").trim(), notifyCustomer: b.notify === "1" });
      go(res, `/zq-admin/quote-desk/${doc._id}`, "success", `Created ${doc.ref}.`);
    } catch (e) { go(res, "/zq-admin/quote-desk/new", "error", e.message); }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // REQUEST DETAIL
  // ═══════════════════════════════════════════════════════════════════════════
  // Quotation editor script (no ".js" ending - nginx serves those itself) + the shared line reader
  router.get("/quote-desk-editor-js", requireSupplierAdmin, (req, res) => {
    res.type("application/javascript").set("Cache-Control", "private, max-age=300").send(QUOTE_EDITOR_JS);
  });
  router.post("/quote-desk/parse-lines", requireSupplierAdmin, (req, res) => {
    const p = parseQuoteLines(String(req.body?.text || "").slice(0, 20000));
    res.json({ lines: p.lines, errors: p.errors, notes: p.notes, total: p.total });
  });

  router.get("/quote-desk/:id", requireSupplierAdmin, async (req, res) => {
    if (!isId(req.params.id)) return res.redirect("/zq-admin/quote-desk");
    try {
      let r = await QuoteRequest.findById(req.params.id).lean();
      if (!r) return res.redirect("/zq-admin/quote-desk");
      if (r.books?.invoiceId || (r.books?.costs || []).length) r = (await syncBooks(r._id)) || r;
      const id = String(r._id);
      const sugg = OPEN.includes(r.status) ? await suggestSellers(r, 20).catch(() => []) : [];
      const sentIds = new Set((r.sellers || []).map(s => String(s.supplierId)));

      // ── 🔎 Find sellers: search every seller, filter paid / unpaid / trial, tick & send ──
      const sq = String(req.query.sq || "").trim().slice(0, 60);
      const sf = ["all", "paid", "inactive", "trial", "active"].includes(req.query.sf) ? req.query.sf : "all";
      // Partner type: sellers (default, as before) · riders · trucks · tutors · trades · hospitality
      const pt = ["", "product", "service", "tutor", "biker", "truck", "hospitality"].includes(String(req.query.pt || "")) ? String(req.query.pt || "") : "";
      let found = [];
      if (OPEN.includes(r.status) && pt === "truck") {
        try {
          const TruckOwner = (await import("../models/truckOwner.js")).default;
          const tq = { status: { $in: sf === "inactive" ? ["draft", "pending", "rejected"] : ["approved", "pending"] } };
          if (sf === "paid") { tq.status = "approved"; tq.paidUntil = { $gt: new Date() }; }
          if (sq) {
            const rx = { $regex: sq.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
            tq.$or = [{ name: rx }, { phone: rx }, { city: rx }, { regNumber: rx }, { vehicle: rx }, { vehicleText: rx }, { makeModel: rx }];
          }
          const trucks = await TruckOwner.find(tq).sort({ paidUntil: -1, jobsDone: -1 }).limit(80).lean();
          let vLabel = v => v;
          try { const T = await import("../services/truckTypes.js"); if (typeof T.vehicleLabel === "function") vLabel = v => { try { return T.vehicleLabel(v) || v; } catch (_) { return v; } }; } catch (_) {}
          found = trucks.map(o => ({ _id: o._id, _truck: true, businessName: `${o.name || o.phone}${o.regNumber ? ` (${o.regNumber})` : ""}`,
            location: { city: o.city }, active: o.status === "approved" && o.paidUntil && new Date(o.paidUntil) > new Date(), truckStatus: o.status,
            categories: [o.vehicle ? vLabel(o.vehicle) : (o.vehicleText || "truck")] }));
        } catch (e) { found = []; }
      } else if (OPEN.includes(r.status) && (sq || req.query.sf || pt)) {
        const fq = { profileType: pt ? pt : { $ne: "biker" }, suspended: { $ne: true } };
        if (sf === "paid")     { fq.active = true; fq.subscriptionStatus = "active"; fq.trialActive = { $ne: true }; }
        if (sf === "active")   fq.active = true;
        if (sf === "inactive") fq.active = false;
        if (sf === "trial")    fq.trialActive = true;
        if (sq) {
          const rx = { $regex: sq.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
          fq.$or = [{ businessName: rx }, { phone: rx }, { "location.city": rx }, { "location.area": rx }, { categories: rx }, { searchTags: rx }, { products: rx }];
        }
        found = await SupplierProfile.find(fq, { businessName: 1, phone: 1, location: 1, active: 1, subscriptionStatus: 1, trialActive: 1, profileType: 1, categories: 1 })
          .sort({ active: -1, tierRank: -1, credibilityScore: -1 }).limit(80).lean().catch(() => []);
      }
      const acctBadge = s => s._truck ? (s.active ? badge("✅ Approved & paid", "green") : badge(s.truckStatus === "approved" ? "💤 Approved, not paid" : "⏳ Not approved yet", "orange"))
        : s.trialActive ? badge("🧪 Trial (sees it masked)", "purple")
        : (s.active && ["active", "trial"].includes(String(s.subscriptionStatus || ""))) ? badge("✅ Paid", "green") : badge("💤 Unpaid", "orange");
      const foundRows = found.map(s => `<tr><td><input type="checkbox" name="${s._truck ? "tid" : "sid"}" value="${s._id}" ${sentIds.has(String(s._id)) ? "disabled" : ""}></td>
          <td><a class="btn-link" href="/zq-admin/${s._truck ? "trucks" : "suppliers"}/${s._id}" target="_blank">${esc(s.businessName || "Seller")}</a>${sentIds.has(String(s._id)) ? " <small class='muted'>(sent)</small>" : ""}</td>
          <td>${esc([s.location?.area, s.location?.city].filter(Boolean).join(", "))}</td><td>${acctBadge(s)}</td>
          <td><small>${esc((s.categories || []).slice(0, 2).join(", ") || s.profileType || "")}</small></td></tr>`).join("");
      const findPanel = OPEN.includes(r.status) ? `<div class="panel" id="find"><h3>🔎 Find sellers, riders, trucks, tutors &amp; trades <small class="muted">(pick as many as you like - they send YOU their prices; the customer's number stays hidden)</small></h3>
  <form method="GET" action="/zq-admin/quote-desk/${id}#find" class="filter-form" style="flex-wrap:wrap">
    <select name="pt">${[["", "🏪 Sellers & services"], ["product", "📦 Product sellers"], ["service", "🔧 Trades / services"], ["biker", "🏍️ Riders (bikers)"], ["truck", "🚚 Trucks / vans"], ["tutor", "🎓 Tutors"], ["hospitality", "🏨 Venues / lodges"]].map(([k, v]) => `<option value="${k}" ${pt === k ? "selected" : ""}>${v}</option>`).join("")}</select>
    <input name="sq" value="${esc(sq)}" placeholder="Name, product, category, area, phone, plate…" style="flex:1;min-width:220px">
    <select name="sf">${[["all", "All sellers"], ["paid", "✅ Paid only"], ["active", "Listed (active)"], ["inactive", "💤 Inactive"], ["trial", "🧪 On trial"]].map(([k, v]) => `<option value="${k}" ${sf === k ? "selected" : ""}>${v}</option>`).join("")}</select>
    <button>Search</button></form>
  ${found.length ? `<form method="POST" action="/zq-admin/quote-desk/${id}/send-sellers">
    <div style="margin:8px 0"><label><input type="checkbox" onclick="document.querySelectorAll('#foundtbl input[name=sid]:not(:disabled),#foundtbl input[name=tid]:not(:disabled)').forEach(c=>c.checked=this.checked)"> Tick all ${found.length}</label></div>
    <div style="overflow-x:auto;max-height:420px;overflow-y:auto"><table id="foundtbl"><thead><tr><th></th><th>Seller</th><th>Where</th><th>Account</th><th>Sells</th></tr></thead><tbody>${foundRows}</tbody></table></div>
    <div class="filter-form" style="margin-top:10px;flex-wrap:wrap">
      <input name="note" placeholder="Note to sellers (optional)" style="flex:1;min-width:200px">
      <label style="white-space:nowrap"><input type="checkbox" name="share" value="1"> Share customer's number</label>
      <button>📤 Send to ticked sellers</button></div>
    <p class="muted" style="font-size:12px;margin-top:6px">Sellers price by typing <code>item x qty @ price</code> lines and get their own PDF; you get the table here. 🧪 Trial sellers get a masked request with an Activate button.</p>
  </form>` : (sq || req.query.sf || pt ? `<p class="muted">No ${pt === "truck" ? "trucks" : pt === "biker" ? "riders" : "partners"} match.</p>` : `<p class="muted">Pick a type (sellers, riders, trucks, tutors…) and/or search by product, name or area, then tick the ones you want.</p>`)}
</div>` : "";
      const winOk = r.customerLastMsgAt && Date.now() - new Date(r.customerLastMsgAt) < 23 * 3600e3;

      const suggRows = sugg.map(x => {
        const s = x.supplier;
        return `<tr><td><input type="checkbox" name="sid" value="${s._id}" ${sentIds.has(String(s._id)) ? "disabled" : ""}></td>
          <td><a class="btn-link" href="/zq-admin/suppliers/${s._id}" target="_blank">${esc(s.businessName || "Seller")}</a>${sentIds.has(String(s._id)) ? " <small class='muted'>(sent)</small>" : ""}</td>
          <td>${esc([s.location?.area, s.location?.city].filter(Boolean).join(", "))}</td>
          <td>${x.active ? badge("✅ Paid/trial", "green") : badge("💤 Unpaid", "orange")}</td>
          <td><small>${esc(s.profileType || "")}</small></td><td>${x.score}</td></tr>`;
      }).join("");

      const isJobOrigin = r.origin?.kind === "aj";
      const sellerRows = (r.sellers || []).map(s => {
        const sid = String(s.supplierId || "");
        const ok = isId(sid);
        const lineText = (s.replyLines || []).map(l => `${l.item} x ${l.qty} @ ${Number(l.unit).toFixed(2)}`).join("\n");
        const linesTbl = (s.replyLines || []).length ? `<table style="font-size:12px;margin:4px 0"><tbody>${s.replyLines.map(l => `<tr><td>${esc(l.item)}</td><td>×${l.qty}</td><td>${money(l.unit)}</td><td><strong>${money(l.total)}</strong></td></tr>`).join("")}<tr><td colspan="3"><strong>Total</strong></td><td><strong>${money(s.replyTotal)}</strong></td></tr></tbody></table>${s.replyPdf ? `<a class="btn-link" href="${esc(s.replyPdf)}" target="_blank">📄 Seller's PDF</a> ` : ""}<button type="button" class="btn btn-sm btn-green" style="margin-top:4px" data-lines="${esc(lineText)}" data-sid="${esc(sid)}" onclick="useLines(this)">⬇ Use these prices</button>` : "";
        return `<tr><td><strong>${ok ? `<a class="btn-link" href="/zq-admin/${s.partnerType === "truck" ? "trucks" : "suppliers"}/${sid}" target="_blank">${esc(s.name)}</a>` : esc(s.name)}</strong>${s.partnerType === "truck" ? " 🚚" : ""}<br><small>${esc(displayPhone(s.phone))}</small> <a class="btn-link" style="font-size:12px" href="/zq-admin/inbox/${esc(normPhone(s.phone))}" title="Open the WhatsApp chat in the Inbox">💬 Chat</a>${s.wasActive ? "" : " " + badge("unpaid", "orange")}${s.heldForTrial ? " " + badge("🧪 trial - masked", "purple") : ""}</td>
          <td>${badge(s.status === "chosen" ? "✅ chosen" : s.status, s.status === "replied" || s.status === "chosen" ? "green" : s.status === "declined" ? "gray" : "blue")}<br><small class="muted">${ago(s.replyAt || s.sentAt)}</small></td>
          <td style="max-width:330px">${linesTbl}${s.replyText && !linesTbl ? `<div style="white-space:pre-wrap">${esc(s.replyText)}</div>` : ""}${s.replyImage ? `<a href="${esc(s.replyImage)}" target="_blank"><img src="${esc(s.replyImage)}" style="max-width:120px;border-radius:6px;margin-top:4px"></a>` : ""}${!s.replyText && !s.replyImage ? "<span class='muted'>-</span>" : ""}
            ${s.replyText ? `<br><button type="button" class="btn btn-sm btn-gray" style="margin-top:6px" onclick="useReply(${JSON.stringify(s.replyText).replace(/"/g, "&quot;")},'${sid}')">⬇ Use in quote</button>` : ""}</td>
          <td><small>${s.customerPhoneShared ? "✅ has customer #" : "🔒 no customer #"}<br>${s.sellerPhoneShared ? "✅ customer has theirs" : "🔒 customer hasn't theirs"}</small></td>
          <td>${ok ? `
            ${s.status !== "chosen" && s.status !== "declined" ? `<form method="POST" action="/zq-admin/quote-desk/${id}/choose" style="display:flex;gap:4px;margin-bottom:4px" onsubmit="return confirm('Choose ${esc(String(s.name || "this partner").replace(/['"\\]/g, ""))}${typeof s.replyTotal === "number" ? " at " + money(s.replyTotal) : ""}?${isJobOrigin ? " On a PAID Jobs Desk booking they are assigned and the customer gets their contact." : ""}')"><input type="hidden" name="sid" value="${sid}"><input name="note" placeholder="Note to them (optional)" style="flex:1;min-width:90px"><button class="btn btn-sm btn-green">✅ Choose</button></form>` : ""}
            ${s.replyText || s.replyImage ? `<form method="POST" action="/zq-admin/quote-desk/${id}/forward" style="margin-bottom:4px"><input type="hidden" name="sid" value="${sid}"><button class="btn btn-sm btn-blue">📤 Forward price</button></form>` : ""}
            <form method="POST" action="/zq-admin/quote-desk/${id}/share" style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:4px"><input type="hidden" name="sid" value="${sid}">
              <button class="btn btn-sm btn-gray" name="mode" value="c" title="Seller gets customer's number">➡️ Give seller cust #</button>
              <button class="btn btn-sm btn-gray" name="mode" value="s" title="Customer gets seller's number">⬅️ Give cust seller #</button>
              <button class="btn btn-sm btn-green" name="mode" value="b">🔁 Both</button></form>
            <form method="POST" action="/zq-admin/quote-desk/${id}/seller-message" style="display:flex;gap:4px"><input type="hidden" name="sid" value="${sid}"><input name="text" placeholder="Message seller…" required style="flex:1"><button class="btn btn-sm btn-gray">Send</button></form>` : ""}</td></tr>`;
      }).join("");

      let payMap = {};
      try {
        const refs = (r.quotes || []).map(q => q.payRef).filter(Boolean);
        if (refs.length) {
          const { ZqPayment } = await import("../services/zqPayments.js");
          (await ZqPayment.find({ reference: { $in: refs } }, { reference: 1, status: 1, paidAt: 1, method: 1 }).lean()).forEach(p => { payMap[p.reference] = p; });
        }
      } catch (_) {}
      const quoteRows = (r.quotes || []).map((q, i) => `<tr><td><a class="btn-link" href="${esc(q.pdfUrl)}" target="_blank">📄 ${esc(q.number)}</a>${q.plain ? " <small class='muted'>(plain)</small>" : ""}${q.markupPct ? ` <small class='muted'>+${q.markupPct}%</small>` : ""}</td>
        <td>${q.plain ? "📄 Plain" : q.kind === "seller" ? "🏪 " + esc(q.sellerName) : "🟢 ZimQuote"}</td><td><strong>${money(q.total)}</strong>${q.payRef ? `<br>${payMap[q.payRef]?.status === "paid" ? badge("💰 Paid " + (payMap[q.payRef].method || ""), "green") : badge("💳 Pay button: " + (payMap[q.payRef]?.status || "sent"), "blue")}` : ""}</td>
        <td><small>${q.sentAt ? fmt(q.sentAt) : "not sent"}${q.deliveryPending ? "<br>📬 queued (24h window)" : ""}</small></td>
        <td>${q.response ? badge(q.response, q.response === "accepted" ? "green" : "gray") : "<small class='muted'>no reply yet</small>"}</td>
        <td><form method="POST" action="/zq-admin/quote-desk/${id}/resend"><input type="hidden" name="qi" value="${i}"><button class="btn btn-sm btn-gray">${q.sentAt ? "Resend" : "Send"}</button></form></td></tr>`).join("");

      const thread = (r.messages || []).map(m => {
        const mine = m.from === "admin";
        const who = m.from === "customer" ? "👤 Customer" : m.from === "seller" ? `🏪 ${esc(m.name || "Seller")}` : m.from === "admin" ? "🛠 ZimQuote" : "⚙️";
        return `<div style="display:flex;justify-content:${mine ? "flex-end" : "flex-start"};margin:6px 0">
          <div style="max-width:78%;background:${mine ? "#dcfce7" : m.from === "seller" ? "#eff6ff" : "#f1f5f9"};padding:8px 12px;border-radius:12px">
          <div style="font-size:11px;color:#64748b">${who}${m.to && m.to !== "admin" ? ` → ${esc(m.to)}` : ""} · ${fmt(m.at)}</div>
          <div style="white-space:pre-wrap">${esc(m.text)}</div>${m.media ? (/\.pdf($|\?)/i.test(m.media) ? `<a class="btn-link" href="${esc(m.media)}" target="_blank">📄 PDF</a>` : `<a href="${esc(m.media)}" target="_blank"><img src="${esc(m.media)}" style="max-width:160px;border-radius:6px;margin-top:4px"></a>`) : ""}</div></div>`;
      }).join("");

      // ── Books panel (ZimQuote quotes are in the admin's own business books) ──
      const bk = booksSummary(r);
      const payRows = bk.payments.map(p => `<tr><td>${fmt(p.at)}</td><td>💵 ${money(p.amount)}</td><td>${esc(p.method)}</td><td>${p.pdfUrl ? `<a class="btn-link" href="${esc(p.pdfUrl)}" target="_blank">🧾 ${esc(p.number)}</a>` : esc(p.number)}</td></tr>`).join("")
        + bk.costList.map(c => `<tr><td>${fmt(c.at)}</td><td style="color:#b91c1c">📉 −${money(c.amount)}</td><td>${esc(c.method || "")}</td><td>${esc(c.note || "Cost of sale")}</td></tr>`).join("");
      const booksPanel = !bk.booked
        ? `<div class="panel"><h3>💰 Invoice &amp; payments</h3><p class="muted">Make a <strong>🟢 ZimQuote quote</strong> above and it's saved in your business books as a QT quotation - then you can send an invoice, record payments (receipts go to the customer) and record what you paid the seller. Seller quotes are the seller's own sale, so they're not booked.</p></div>`
        : `<div class="panel"><h3>💰 Invoice &amp; payments</h3>
  <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px">
    ${stat(money(bk.quoteTotal), `📋 Quote ${esc(bk.quoteNumber)}`, "blue")}
    ${stat(bk.hasInvoice ? money(bk.total) : "-", bk.hasInvoice ? (bk.invoicePdfUrl ? `🧾 <a class="btn-link" href="${esc(bk.invoicePdfUrl)}" target="_blank">${esc(bk.invoiceNumber)}</a>` : `🧾 ${esc(bk.invoiceNumber)}`) : "🧾 Invoice not sent yet", "purple")}
    ${stat(money(bk.paid), bk.balance > 0 ? `💵 Paid · due ${money(bk.balance)}` : "💵 Paid ✅", "green")}
    ${stat(money(bk.costs), "📉 Paid to sellers", "orange")}
    ${stat(money(bk.profit), "📈 Profit (paid − costs)", "teal")}
  </div>
  <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:flex-end">
    <form method="POST" action="/zq-admin/quote-desk/${id}/invoice"><button class="btn btn-blue">🧾 ${bk.hasInvoice ? "Resend invoice" : "Send invoice"}</button></form>
    ${bk.balance > 0 || !bk.hasInvoice ? `<form method="POST" action="/zq-admin/quote-desk/${id}/pay" class="filter-form" style="flex-wrap:wrap">
      <input name="amount" type="number" step="0.01" min="0.01" required placeholder="Amount $" value="${bk.balance || ""}" style="width:110px">
      <select name="method"><option>Cash</option><option>EcoCash</option><option>Bank</option><option>Other</option></select>
      <label style="white-space:nowrap"><input type="checkbox" name="receipt" value="1" checked> Send receipt</label>
      <button class="btn btn-green">💵 Record payment</button></form>` : ""}
    <form method="POST" action="/zq-admin/quote-desk/${id}/cost" class="filter-form" style="flex-wrap:wrap">
      <input name="amount" type="number" step="0.01" min="0.01" required placeholder="Cost $" style="width:100px">
      <input name="note" placeholder="Paid to… (e.g. Avondale Hardware)" style="min-width:200px">
      <button class="btn btn-gray">📉 Record cost</button></form>
  </div>
  ${payRows ? `<table style="margin-top:12px"><thead><tr><th>When</th><th>Amount</th><th>Method</th><th>Receipt / note</th></tr></thead><tbody>${payRows}</tbody></table>` : ""}
  <p class="muted" style="font-size:12px;margin-top:8px">Saved in your business books - invoices, receipts and costs show in your normal reports. Fully paid → request marked 🏆 Won with commission = paid − costs.</p></div>`;

      const sellerOpts = (r.sellers || []).filter(s => isId(String(s.supplierId))).map(s => `<option value="${s.supplierId}">${esc(s.name)}${s.status === "replied" ? " (replied)" : ""}</option>`).join("");
      // Quotation editor: start from the request's own items (prices blank) unless a draft is being edited
      const looksService = /\b(drill|borehole|repair|fix|install|plumb|electric|wiring|build|paint|tiling|weld|clean|labour|service|job|work|mend|construct|roof|fit)/i.test(r.text || "");
      const initRows = (r.items || []).filter(i => i?.name).slice(0, 20).map(i => ({ item: String(i.name).slice(0, 120), qty: Number(i.qty) > 0 ? Number(i.qty) : 1, unit: "" }));
      const dq = r.draftQuote;
      const draftPanel = dq?.pdfUrl ? `
  <div style="border:2px solid #93c5fd;background:#eff6ff;border-radius:12px;padding:14px;margin-bottom:16px">
    <h4 style="margin:0 0 6px">👁 Preview - not sent yet <small class="muted">(${fmt(dq.createdAt)})</small></h4>
    <div style="display:flex;gap:16px;flex-wrap:wrap">
      <iframe src="${esc(dq.pdfUrl)}" style="flex:1;min-width:300px;height:480px;border:1px solid #cbd5e1;border-radius:8px;background:#fff"></iframe>
      <div style="flex:1;min-width:260px">
        <table><tbody>${(dq.lines || []).map(l => `<tr><td>${esc(l.item)}</td><td>× ${esc(l.qty)}</td><td style="text-align:right">${money(l.total)}</td></tr>`).join("")}
          <tr><td colspan="2"><strong>Total${dq.markupPct ? ` (incl. ${dq.markupPct}% markup)` : ""}</strong></td><td style="text-align:right"><strong>${money(dq.total)}</strong></td></tr></tbody></table>
        <p class="muted" style="font-size:12px;margin:8px 0">${dq.kind === "seller" ? `🏪 As ${esc(dq.sellerName || "seller")}'s quote` : dq.plain ? "📄 Plain PDF" : "🟢 ZimQuote quote"} · the real quotation number is given when you send.</p>
        <form method="POST" action="/zq-admin/quote-desk/${id}/send-draft">
          <label style="display:block;margin-bottom:6px"><input type="checkbox" name="pay" value="1" ${dq.opts?.payButton !== false ? "checked" : ""}> 💳 Add Pay button (EcoCash) for ${money(dq.total)}</label>
          <textarea name="caption" rows="2" style="width:100%" placeholder="Message sent with the PDF (optional)">${esc(dq.opts?.caption || "")}</textarea>
          <button class="btn btn-green" style="margin-top:6px">📤 Send this to the customer</button>
        </form>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-sm btn-gray" onclick="qeLoad(${esc(JSON.stringify(dq.rawLines || []))})">✏️ Edit these lines</button>
          <form method="POST" action="/zq-admin/quote-desk/${id}/discard-draft" style="display:inline"><button class="btn btn-sm btn-gray">🗑 Discard preview</button></form>
        </div>
      </div>
    </div>
  </div>` : "";

      res.send(layout(`Quote: ${qRef(r)}`, `
${nav("")}${flash(req)}
<div class="panel">
  <div class="panel-head"><h3>${esc(qRef(r))} ${sb(r.status)}</h3><small class="muted">Created ${fmt(r.createdAt)} · ${esc(r.source)}</small></div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px"><a class="btn btn-sm btn-gray" href="/zq-admin/partner-desk/new?kind=truck&src=qr:${id}">🚚 Send to Trucks Job Desk</a><a class="btn btn-sm btn-gray" href="/zq-admin/partner-desk/new?kind=biker&src=qr:${id}">🏍️ Send to Bikers Job Desk</a></div>
  <dl class="detail-list">
    <dt>Customer</dt><dd>${esc(r.customerName || "")} <strong>${esc(displayPhone(r.customerPhone))}</strong> · <a class="btn-link" href="https://wa.me/${esc(r.customerPhone)}" target="_blank">WhatsApp</a> · <a class="btn-link" href="/zq-admin/quote-desk?tab=all&q=${encodeURIComponent(r.customerPhone)}">History</a>
      <br><small>${winOk ? "🟢 Inside the 24h window - messages deliver now" : "🟡 Outside the 24h window - quotations go as the PDF template (Accept / Ask / No thanks); other messages are queued and a template nudge is sent"}</small></dd>
    <dt>Where</dt><dd>${esc([r.area, r.city].filter(Boolean).join(", ") || "-")}</dd>
    <dt>Request</dt><dd style="white-space:pre-wrap;font-size:15px">${esc(r.text)}</dd>
    ${(r.items || []).length ? `<dt>Items (auto)</dt><dd>${r.items.map(i => esc(`${i.name}${i.qty > 1 ? " × " + i.qty : ""}${i.unit ? " " + i.unit : ""}`)).join(" · ")}</dd>` : ""}
    ${(r.photos || []).length ? `<dt>Photos</dt><dd>${r.photos.map(p => `<a href="${esc(p)}" target="_blank"><img src="${esc(p)}" style="width:110px;height:110px;object-fit:cover;border-radius:8px;margin-right:6px"></a>`).join("")}</dd>` : ""}
    ${r.dealValue != null ? `<dt>Deal</dt><dd>${money(r.dealValue)}${r.commission != null ? ` · commission ${money(r.commission)}` : ""}</dd>` : ""}
  </dl>
  <form method="POST" action="/zq-admin/quote-desk/${id}/status" class="filter-form" style="margin-top:10px;flex-wrap:wrap">
    <select name="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${r.status === k ? "selected" : ""}>${v[0]}</option>`).join("")}</select>
    <input name="dealValue" placeholder="Deal value $" style="width:120px" value="${r.dealValue ?? ""}">
    <input name="commission" placeholder="Your commission $" style="width:150px" value="${r.commission ?? ""}">
    <button>Update status</button></form>
</div>

<div class="panel" id="quote">
  <h3>🧾 Make a quotation <small class="muted">(PDF → customer on WhatsApp)</small></h3>
  ${draftPanel}
  <form method="POST" action="/zq-admin/quote-desk/${id}/quote" class="edit-form" id="qe-form">
    <div id="qe-root" data-init="${esc(JSON.stringify(initRows))}">
      <div style="display:flex;gap:16px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
        <label><input type="radio" name="qmode" value="product" ${looksService ? "" : "checked"}> 📦 Products</label>
        <label><input type="radio" name="qmode" value="service" ${looksService ? "checked" : ""}> 🔧 Services / jobs</label>
        <span id="qe-chips" style="display:flex;gap:6px;flex-wrap:wrap"></span>
      </div>
      <div style="overflow-x:auto"><table>
        <thead><tr><th style="min-width:280px">Description</th><th>Qty</th><th>Unit price $</th><th style="text-align:right">Total</th><th></th></tr></thead>
        <tbody id="qe-rows"></tbody>
      </table></div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:8px 0">
        <button type="button" class="btn btn-sm btn-blue" id="qe-add">➕ Add line</button>
        <span class="muted" style="font-size:12px">Enter = next line · lines without a price are skipped</span>
      </div>
      <div id="qe-sum" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;margin-bottom:10px"></div>
      <details id="qe-pastebox" style="margin-bottom:10px"><summary style="cursor:pointer">✍️ Paste or type lines instead (e.g. from a seller or Excel)</summary>
        <div class="fg full" style="margin-top:8px"><textarea name="lines" id="qlines" rows="4" placeholder="Borehole drilling x 1 x 1900&#10;Cement 50kg x 20 @ 9.50&#10;Call-out fee $25&#10;Labour 120"></textarea></div>
        <button type="button" class="btn btn-sm btn-gray" id="qe-paste-btn">⬆ Add these to the table</button> <span id="qe-pastemsg" style="font-size:12px"></span>
        <p class="muted" style="font-size:12px;margin-top:6px">Any of these work: <code>Item x qty @ price</code> · <code>Item x qty x price</code> · <code>Item, qty, price</code> · <code>Item qty price</code> · <code>Item $price</code>. Lines starting with # are notes for you only.</p>
      </details>
      <input type="hidden" name="rowsJson" id="qe-json" value="[]">
    </div>
    <div class="fg full"><label>Notes / terms on the PDF (optional)</label><input name="notes" placeholder="Delivery Friday · 50% deposit to start · pay on delivery (cash / EcoCash)"></div>
    <div class="form-grid">
      <div class="fg"><label>Your markup %</label><input name="markup" id="qmk" type="number" step="0.5" min="0" max="500" value="0"></div>
      <div class="fg"><label>&nbsp;</label><label style="white-space:nowrap"><input type="checkbox" name="plain" value="1"> 📄 Plain PDF - no logo or company details</label></div>
      <div class="fg"><label>&nbsp;</label><label style="white-space:nowrap"><input type="checkbox" name="pay" value="1" checked> 💳 Add Pay button (EcoCash) for the total</label></div>
    </div>
    <div class="fg full"><label>Message sent with the PDF (optional - replaces the standard text)</label><textarea name="caption" rows="2" placeholder="Hi! Here's your quotation - drilling can start Monday. Tap Pay to confirm."></textarea></div>
    <div class="form-grid">
      <div class="fg"><label>Quote as</label><select name="kind" id="qkind" onchange="document.getElementById('sellerbox').style.display=this.value==='seller'?'grid':'none'">
        <option value="zimquote">🟢 ZimQuote quote</option><option value="seller">🏪 A seller's quote</option></select></div>
      <div id="sellerbox" style="display:none" class="form-grid">
        <div class="fg"><label>Seller</label><select name="sid" id="qsid"><option value="">- type name below -</option>${sellerOpts}</select></div>
        <div class="fg"><label>…or seller name</label><input name="sellerName" placeholder="Off-platform seller name"></div>
      </div>
    </div>
    <div class="form-actions"><button class="btn btn-blue" name="send" value="preview">👁 Preview PDF</button>
      <button class="btn btn-green" name="send" value="1">📤 Create &amp; send now</button>
      <button class="btn btn-gray" name="send" value="0">📄 Create PDF only</button></div>
  </form>
  ${quoteRows ? `<table style="margin-top:14px"><thead><tr><th>Quotation</th><th>As</th><th>Total</th><th>Sent</th><th>Customer</th><th></th></tr></thead><tbody>${quoteRows}</tbody></table>` : ""}
</div>

${booksPanel}

${r.origin?.kind && r.origin?.id ? `<div class="panel" style="background:#f0f9ff;border:1px solid #bae6fd">🔗 Linked to ${r.origin.kind === "aj" ? "✅ Jobs Desk booking" : r.origin.kind === "bj" ? "📦 Delivery" : r.origin.kind === "br" ? "🛒 Marketplace request" : r.origin.kind === "sl" ? "🔎 Search message" : "📇 First message"} <strong>${esc(r.origin.label || "")}</strong>
  ${r.origin.kind === "aj" ? `<a class="btn btn-sm btn-blue" style="margin-left:8px" href="/zq-admin/jobs/${esc(String(r.origin.id))}">Open on the Jobs Desk</a> <small class="muted">- ✅ Choose a partner here: if the booking is paid they are assigned straight away; if not, they're saved as the pick and their price as the payout.</small>`
    : r.origin.kind === "bj" ? `<a class="btn btn-sm btn-blue" style="margin-left:8px" href="/zq-admin/biker-jobs/${esc(String(r.origin.id))}">Open the delivery</a>` : ""}</div>` : ""}
${(r.sellers || []).length ? `<div class="panel"><h3>🏪 Partners on this request <span class="count">${r.sellers.length}</span></h3>
  <p class="muted" style="font-size:12px">Prices and notes come to you, not the customer. ✅ <b>Choose</b> one, forward a price, message them (reaches them even outside 24 h), or connect - you decide who gets whose number.</p>
  <div style="overflow-x:auto"><table><thead><tr><th>Seller</th><th>Status</th><th>Reply</th><th>Numbers</th><th>Actions</th></tr></thead><tbody>${sellerRows}</tbody></table></div></div>` : ""}

${findPanel}

${OPEN.includes(r.status) ? `<div class="panel"><h3>🔎 Suggested sellers <small class="muted">(hints only - you decide)</small></h3>
  <form method="POST" action="/zq-admin/quote-desk/${id}/send-sellers">
  <div style="overflow-x:auto"><table><thead><tr><th></th><th>Seller</th><th>Where</th><th>Account</th><th>Type</th><th>Score</th></tr></thead>
  <tbody>${suggRows || `<tr><td colspan="6" class="muted" style="text-align:center;padding:14px">No suggestions - add sellers by phone below.</td></tr>`}</tbody></table></div>
  <div class="filter-form" style="margin-top:10px;flex-wrap:wrap">
    <input name="extra" placeholder="Add sellers by phone (comma-separated)" style="flex:1;min-width:240px">
    <input name="note" placeholder="Note to sellers (optional)" style="flex:1;min-width:200px">
    <label style="white-space:nowrap"><input type="checkbox" name="share" value="1"> Share customer's number</label>
    <button>📤 Send to selected</button></div>
  </form></div>` : ""}

${OPEN.includes(r.status) ? await (async () => {
  const sug = suggestPlace(r.text || "");
  let rt = { pickup: "", dropoff: "" };
  try { const { parseWhatWhere } = await import("../services/bikerPlaces.js"); const x = parseWhatWhere(String(r.text || "").split(/\r?\n/).find(l => /\bto\b|→|->/i.test(l)) || ""); rt = { pickup: x.pickup || "", dropoff: x.dropoff || "" }; } catch (_) {}
  return `<details class="panel" ${sug ? "open" : ""} style="border:2px solid ${sug ? "#fdba74" : "#e2e8f0"}">
  <summary style="cursor:pointer;font-weight:600">➡️ Wrong place? Move this to the Jobs Desk${sug ? ` <span style="color:#c2410c">- this looks like a <b>${esc(sug.label)}</b></span>` : ""}</summary>
  <p class="muted" style="margin:8px 0">Truck hire, deliveries, plumber and electrician jobs are priced on the ✅ Jobs Desk. This creates the booking, tells the customer the new number on WhatsApp and closes this quote request.</p>
  <form method="POST" action="/zq-admin/quote-desk/${id}/move" class="edit-form">
    <div class="form-grid">
      <div class="fg"><label>Move to</label><select name="kind">${[["truck", "🚚 Truck booking"], ["delivery", "🏍️ Delivery (biker)"], ["plumbing", "🔧 Plumber"], ["electrical", "⚡ Electrician"]].map(([k, l]) => `<option value="${k}" ${(sug?.kind || "truck") === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="fg"><label>Pickup / from</label><input name="pickup" value="${esc(rt.pickup)}" placeholder="needed for truck and delivery"></div>
      <div class="fg"><label>Drop-off / to</label><input name="dropoff" value="${esc(rt.dropoff)}"></div>
      <div class="fg"><label>Area</label><input name="area" value="${esc([r.area, r.city].filter(Boolean).join(", "))}"></div>
      <div class="fg"><label>Truck size (optional)</label><input name="vehicle" placeholder="e.g. 5 ton / tipper"></div>
    </div>
    <div class="fg full"><label>Details</label><textarea name="details" rows="3">${esc(r.text || "")}</textarea></div>
    <button class="btn btn-sm btn-green" onclick="return confirm('Create a Jobs Desk booking and close this quote request?')">➡️ Move &amp; tell the customer</button>
  </form></details>`;
})() : ""}

<div class="panel"><h3>💬 Conversation</h3>
  <div style="max-height:520px;overflow-y:auto;padding:6px;border:1px solid #e2e8f0;border-radius:10px">${thread || "<p class='muted'>No messages yet.</p>"}</div>
  <form method="POST" action="/zq-admin/quote-desk/${id}/message" style="margin-top:10px">
    <div style="display:flex;gap:8px"><textarea name="text" rows="2" required placeholder="Message the customer on WhatsApp… they reply here" style="flex:1"></textarea><button class="btn btn-blue">Send</button></div>
    <div class="filter-form" style="margin-top:6px;flex-wrap:wrap">
      <input name="payAmount" inputmode="decimal" placeholder="💳 Ask for payment $ (optional)" style="width:220px">
      <input name="payFor" placeholder="What for, e.g. 50% deposit" style="flex:1;min-width:200px">
    </div>
    <small class="muted">With an amount, the message gets a 💳 Pay button (EcoCash / OneMoney) - e.g. a deposit before work starts.</small></form></div>

<div class="panel"><h3>🗒 Admin note</h3>
  <form method="POST" action="/zq-admin/quote-desk/${id}/note"><textarea name="adminNote" rows="2" style="width:100%">${esc(r.adminNote || "")}</textarea><button class="btn btn-sm btn-gray">Save</button></form></div>

<script src="/zq-admin/quote-desk-editor-js"></script>`));
    } catch (e) { res.send(layout("Quote Desk", `<div class="alert red">${esc(e.message)}</div>`)); }
  });

  // ── Actions ───────────────────────────────────────────────────────────────
  const act = (path, fn) => router.post(`/quote-desk/:id/${path}`, requireSupplierAdmin, async (req, res) => {
    // Actions started on the Jobs Desk page (e.g. ✅ Choose) go back there
    const jb = String(req.body?.back || "");
    const toJobs = /^\/zq-admin\/jobs\/[a-f0-9]{24}$/.test(jb);
    const back = toJobs ? jb : `/zq-admin/quote-desk/${req.params.id}`;
    try { if (!isId(req.params.id)) throw new Error("Bad id"); go(res, back, toJobs ? "ok" : "success", (await fn(req)) || "Done."); }
    catch (e) { go(res, back, toJobs ? "err" : "error", e.message); }
  });

  act("move", async req => {
    const r = await QuoteRequest.findById(req.params.id).lean();
    if (!r) throw new Error("Request not found");
    const b = req.body || {};
    const by = req.session?.adminUser || "admin";
    const out = await createFromChat(r.customerPhone, { kind: String(b.kind || ""), pickup: b.pickup, dropoff: b.dropoff, area: b.area, vehicle: b.vehicle,
      details: `${String(b.details || r.text || "").trim()}\n(Moved from quote request ${qRef(r)})`, customerName: r.customerName || "", by });
    await setStatus(r._id, "closed", { note: `Moved to Jobs Desk ${out.ref}` });
    return `Moved to the Jobs Desk as ${out.ref} - the customer was told. Price it there: ${out.link}`;
  });

  act("send-sellers", async req => {
    const b = req.body || {};
    const ids = [].concat(b.sid || []).filter(isId);
    const tids = [].concat(b.tid || []).filter(isId);
    for (const ph of String(b.extra || "").split(/[,\s;]+/).filter(Boolean)) {
      const n = normPhone(ph);
      const v = [n, "+" + n, "0" + n.slice(3)];
      const sp = await SupplierProfile.findOne({ phone: { $in: v } }, { _id: 1 }).lean();      // sellers, trades, tutors, riders
      if (sp) { ids.push(String(sp._id)); continue; }
      let tr = null;
      try { tr = await (await import("../models/truckOwner.js")).default.findOne({ phone: { $in: v } }, { _id: 1 }).lean(); } catch (_) {}
      if (tr) { tids.push(String(tr._id)); continue; }
      throw new Error(`Nobody on ZimQuote has the number ${ph} (seller, rider or truck).`);
    }
    if (!ids.length && !tids.length) throw new Error("Tick at least one seller, rider or truck - or add a phone number.");
    const opts = { shareCustomerPhone: b.share === "1", note: String(b.note || "").trim() };
    const done = [...(ids.length ? await sendToSellers(req.params.id, ids, opts) : []), ...(tids.length ? await sendToTrucks(req.params.id, tids, opts) : [])];
    if (!done.length) throw new Error("Nothing sent - those partners were already on this request or have no WhatsApp number.");
    return `Sent to ${done.length}: ${done.join(", ")} - their prices come to you here and on WhatsApp. The customer's number was ${opts.shareCustomerPhone ? "shared" : "NOT shared"}.`;
  });
  act("quote", async req => {
    const b = req.body || {};
    const raw = String(b.lines || "").split("\n").filter(l => !/^\s*#/.test(l)).join("\n");   // "# from seller" helper lines are ignored
    const p = parseQuoteLines(raw);
    // Lines from the table editor (rowsJson) + anything typed / pasted in the text box
    let rowsIn = [];
    try { rowsIn = JSON.parse(String(b.rowsJson || "[]")); } catch (_) { rowsIn = []; }
    const rowLines = (Array.isArray(rowsIn) ? rowsIn : []).slice(0, 80).map(x => ({ item: String(x?.item || "").trim().slice(0, 120), qty: Number(x?.qty), unit: Number(x?.unit) }))
      .filter(l => l.item && l.qty > 0 && l.unit >= 0).map(l => ({ ...l, total: Math.round(l.qty * l.unit * 100) / 100 }));
    p.lines = [...rowLines, ...p.lines];
    if (!p.lines.length) throw new Error(p.errors.length ? `Couldn't read: "${p.errors[0]}". Fill in the table (description, qty, price) or type e.g. Borehole drilling x 1 x 1900` : "Add at least one line with a description, quantity and price.");
    const preview = b.send === "preview";
    const kind = b.kind === "seller" ? "seller" : "zimquote";
    if (kind === "seller" && !isId(b.sid) && !String(b.sellerName || "").trim()) throw new Error("Choose a seller or type the seller's name.");
    const r = await buildAndSendQuote(req.params.id, {
      lines: p.lines, notes: [String(b.notes || "").trim(), p.notes].filter(Boolean).join("\n"),
      kind, supplierId: isId(b.sid) ? b.sid : null, sellerNameOverride: String(b.sellerName || "").trim(), send: b.send === "1" && !preview,
      markupPct: Number(b.markup) || 0, plain: b.plain === "1", caption: String(b.caption || "").trim(),
      payButton: preview ? b.pay === "1" : (b.send === "1" && b.pay === "1"), draft: preview
    });
    if (preview) return `Preview ready - ${money(r.quote.total)}. Check the PDF below, then tap 📤 Send this to the customer.${p.errors.length ? ` Skipped ${p.errors.length} unreadable line(s).` : ""}`;
    return b.send === "1"
      ? `Quotation ${r.quote.number} (${money(r.quote.total)}${r.quote.markupPct ? `, incl. ${r.quote.markupPct}% markup` : ""}) ${r.via ? `sent as the WhatsApp PDF template ${r.via} (customer outside the 24h window)` : r.delivered ? "sent to the customer" : "queued - customer is outside the 24h window (nudge sent)"}${r.quote.payRef ? " with a 💳 Pay button" : b.pay === "1" ? " (no Pay button - customer number isn't a Zimbabwe EcoCash line)" : ""}.${p.errors.length ? ` Skipped ${p.errors.length} unreadable line(s).` : ""}`
      : `PDF ${r.quote.number} created (${money(r.quote.total)}) - not sent.`;
  });
  act("resend", async req => {
    const r = await QuoteRequest.findById(req.params.id).lean();
    const qi = Number(req.body.qi);
    const q = r?.quotes?.[qi];
    if (!q) throw new Error("Quotation not found");
    const res = await resendQuote(String(r._id), qi);
    return res.via ? `Quotation ${q.number} sent as the WhatsApp PDF template ${res.via} (outside the 24h window).` : res.delivered ? `Quotation ${q.number} sent to the customer.` : "Queued for when the customer replies (outside 24h window).";
  });
  act("message", async req => {
    const t = String(req.body.text || "").trim();
    if (!t) throw new Error("Type a message.");
    const amt = String(req.body.payAmount || "").trim();
    const r = await messageCustomer(req.params.id, t, { payAmount: amt || null, payFor: String(req.body.payFor || "").trim() });
    return (r.delivered ? "Sent to the customer" : "Queued - customer is outside the 24h window (nudge sent)") + (amt ? " with a 💳 Pay button." : ".");
  });
  act("send-draft", async req => {
    const r = await sendDraftQuote(req.params.id, { payButton: req.body.pay === "1", caption: String(req.body.caption || "") });
    return `Quotation ${r.quote.number} (${money(r.quote.total)}) ${r.via ? `sent as the WhatsApp PDF template ${r.via} (customer outside the 24h window)` : r.delivered ? "sent to the customer" : "queued - customer is outside the 24h window (nudge sent)"}${r.quote.payRef ? " with a 💳 Pay button" : req.body.pay === "1" ? " (no Pay button - customer number isn't a Zimbabwe EcoCash line)" : ""}.`;
  });
  act("discard-draft", async req => { await discardDraftQuote(req.params.id); return "Preview discarded."; });
  act("seller-message", async req => {
    if (!isId(req.body.sid)) throw new Error("Bad seller");
    const via = await messageSeller(req.params.id, req.body.sid, String(req.body.text || "").trim());
    if (via === "failed") throw new Error("Couldn't reach them - they're outside the 24 h window and the template was refused (see 📲 Alert Check).");
    return via && !["buttons", "text"].includes(via) ? `Sent as a WhatsApp template (${via}) - they hadn't messaged in 24 h; their reply comes back here.` : "Sent to the partner.";
  });
  act("choose", async req => {
    const r = await chooseSeller(req.params.id, req.body.sid, { by: req.session?.adminUser || "web-admin", note: String(req.body.note || "").trim() });
    return r.result === "assigned"
      ? `✅ ${r.name} chosen and ASSIGNED on the Jobs Desk ${r.jobRef}${r.price !== null ? ` (payout ${money(r.price)})` : ""} - customer and partner told.`
      : `✅ ${r.name} chosen${r.price !== null ? ` at ${money(r.price)}` : ""} and told their price was picked.${r.jobRef ? ` Saved on ${r.jobRef}: set the customer's price there; once paid, assign them (they're first in the list).` : " Now quote the customer (add your markup)."}`;
  });
  act("forward", async req => {
    const r = await forwardSellerReply(req.params.id, req.body.sid);
    return r.delivered ? "Price forwarded to the customer." : "Queued for the customer (outside 24h window).";
  });
  act("share", async req => {
    const mode = ["c", "s", "b"].includes(req.body.mode) ? req.body.mode : "b";
    await shareContacts(req.params.id, req.body.sid, mode);
    return mode === "c" ? "Seller now has the customer's number." : mode === "s" ? "Customer now has the seller's number." : "Both now have each other's numbers.";
  });
  act("status", async req => {
    const s = String(req.body.status || "");
    if (!STATUS[s]) throw new Error("Unknown status");
    await setStatus(req.params.id, s, { dealValue: req.body.dealValue, commission: req.body.commission });
    return "Status updated.";
  });
  act("invoice", async req => {
    const r = await sendInvoice(req.params.id, { by: "web-admin" });
    return `Invoice ${r.invoice.number} (${money(r.invoice.total)}) ${r.delivered ? (r.already ? "resent" : "sent") + " to the customer" : "queued - customer is outside the 24h window (nudge sent)"}.`;
  });
  act("pay", async req => {
    const amount = Number(String(req.body.amount || "").replace(/[^\d.]/g, ""));
    const r = await recordPayment(req.params.id, { amount, method: req.body.method, by: "web-admin", sendReceipt: req.body.receipt === "1" });
    return `Payment ${money(r.applied)} saved · ${r.receiptNumber}` + (amount > r.applied ? ` (only ${money(r.applied)} was due)` : "") +
      (r.paidInFull ? " · fully paid - marked Won." : ` · balance ${money(r.invoice.balance)}.`);
  });
  act("cost", async req => {
    const amount = Number(String(req.body.amount || "").replace(/[^\d.]/g, ""));
    await recordCost(req.params.id, { amount, note: String(req.body.note || "").trim(), by: "web-admin" });
    return `Cost ${money(amount)} saved.`;
  });
  act("note", async req => {
    await QuoteRequest.updateOne({ _id: req.params.id }, { $set: { adminNote: String(req.body.adminNote || "").slice(0, 3000) } });
    return "Note saved.";
  });
}

export default registerQuoteDeskAdminRoutes;
