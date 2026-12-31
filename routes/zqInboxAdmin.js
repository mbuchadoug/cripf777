// routes/zqInboxAdmin.js
// ─────────────────────────────────────────────────────────────────────────────
// ZimQuote Admin → 💬 INBOX  (services/zqConcierge.js)
// Questions and typed requests from WhatsApp land here; admin replies from the
// web. Replies go out as WhatsApp messages with buttons (inside the 24 h
// window) or as the approved zq_ride_update template (outside it). For 24 h
// after a reply, whatever the customer types comes back to this thread.
//
//   /inbox            conversations (unread first)
//   /inbox/:phone     one conversation + reply box
// Registered from routes/supplierAdmin.js:
//   registerZqInboxAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat });
// ─────────────────────────────────────────────────────────────────────────────
import mongoose from "mongoose";
import multer from "multer";
import {
  closeChat, normPhone, adminReplyWithPay, adminSendFile, inboxFilePath,
  markPayRequestPaid, checkPayRequest,
  routeTo, whoIs, fileInboxMedia, FILE_AS_LABELS, createFromChat, suggestPlace
} from "../services/zqConcierge.js";
import { startRequestAlerts } from "../services/zqRequestAlerts.js";
import { registerZqVerifyAdminRoutes } from "./zqVerifyAdmin.js";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 16 * 1024 * 1024, files: 1 } });
const money = n => `$${Number(n || 0).toFixed(2)}`;
const PAY_COLOR = { sent: "orange", pending: "blue", paid: "green", failed: "red", cancelled: "gray" };

const col = n => mongoose.connection.collection(n);
const fmt = d => d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" }) : "-";
const KIND = { question: ["Question", "blue"], need: ["Request (not sent)", "orange"], chat: ["Message", "gray"], reply: ["Reply", "green"],
  media: ["Photo / file", "purple"], file: ["File sent", "green"], payment: ["Payment", "green"], note: ["Admin action", "teal"], partner: ["Partner · job", "teal"] };
// Who is this number on ZimQuote? (one batch lookup for the list)
const WHO_ICON = { product: "🏪 Seller", service: "🔧 Trades", hospitality: "🏨 Venue", tutor: "🎓 Tutor", biker: "🏍️ Rider", truck: "🚚 Truck", school: "🏫 School" };
async function whoMap(phones = []) {
  const out = {};
  const ps = [...new Set(phones.map(normPhone).filter(Boolean))];
  if (!ps.length) return out;
  const variants = ps.flatMap(p => [p, "+" + p, p.startsWith("263") ? "0" + p.slice(3) : p]);
  const back = v => normPhone(v);
  await Promise.all([
    col("supplierprofiles").find({ phone: { $in: variants } }, { projection: { phone: 1, businessName: 1, profileType: 1, riderDisplayName: 1, active: 1 } }).limit(600).toArray()
      .then(l => l.forEach(x => { out[back(x.phone)] = { name: x.profileType === "biker" ? (x.riderDisplayName || x.businessName) : x.businessName, type: x.profileType || "product", link: `/zq-admin/${x.profileType === "biker" ? "bikers" : "suppliers"}/${x._id}`, paid: !!x.active }; })).catch(() => {}),
    col("truckowners").find({ phone: { $in: variants } }, { projection: { phone: 1, name: 1, regNumber: 1, status: 1 } }).limit(600).toArray()
      .then(l => l.forEach(x => { out[back(x.phone)] = out[back(x.phone)] || { name: `${x.name || ""}${x.regNumber ? " · " + x.regNumber : ""}`, type: "truck", link: `/zq-admin/trucks/${x._id}` }; })).catch(() => {}),
    col("schoolprofiles").find({ phone: { $in: variants } }, { projection: { phone: 1, schoolName: 1 } }).limit(300).toArray()
      .then(l => l.forEach(x => { out[back(x.phone)] = out[back(x.phone)] || { name: x.schoolName, type: "school", link: `/zq-admin/schools/${x._id}` }; })).catch(() => {})
  ]);
  return out;
}
const QUICK_ASKS = [
  ["🪪 ID photo", "Please send a clear photo of the front of your National ID. Only the ZimQuote team sees it."],
  ["🚚 Truck + plate", "Please send a clear photo of your truck with the number plate showing."],
  ["🏍️ You + bike", "Please send a photo of yourself with your motorbike, with the number plate showing."],
  ["📍 Route", "Where must we collect from, and where must it be delivered? Please also tell us the day and time."],
  ["📦 What & how much", "What exactly do you need (item, size, quantity) and in which area?"],
  ["❓ Rider / truck / customer?", "Are you registering as a delivery rider, a truck owner, or do you need a service? Reply RIDER, TRUCK or CUSTOMER."]
];

export function registerZqInboxAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat }) {
  startRequestAlerts();   // 🔔 every new request → WhatsApp to the alert numbers (services/zqRequestAlerts.js)
  registerZqVerifyAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat });   // 🛡️ /zq-admin/verify (verification badges)
  const flash = req =>
    (req.query.success ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">✅ ${esc(req.query.success)}</div>` : "") +
    (req.query.error ? `<div class="alert red" style="margin-bottom:14px">❌ ${esc(req.query.error)}</div>` : "");

  router.get("/inbox", requireSupplierAdmin, async (req, res) => {
    try {
      const { show = "open", q = "", who = "" } = req.query;
      const filter = {};
      if (show === "unread") filter.unread = { $gt: 0 };
      if (show === "open") filter.$or = [{ unread: { $gt: 0 } }, { lastAt: { $gte: new Date(Date.now() - 7 * 86400000) } }];
      if (q.trim()) filter._id = { $regex: q.trim().replace(/\D+/g, "") || "^$" };
      const [threads, unreadN, todayN] = await Promise.all([
        col("zq_inbox_threads").find(filter).sort({ unread: -1, lastAt: -1 }).limit(300).toArray(),
        col("zq_inbox_threads").countDocuments({ unread: { $gt: 0 } }),
        col("zq_inbox").countDocuments({ dir: "in", at: { $gte: new Date(new Date().setHours(0, 0, 0, 0)) } })
      ]);
      const wm = await whoMap(threads.map(t => t._id));
      const shown = threads.filter(t => !who || (who === "partners" ? !!wm[t._id] : !wm[t._id]));
      const rows = shown.map(t => {
        const [kl, kc] = KIND[t.lastKind] || ["Message", "gray"];
        const w = wm[t._id];
        return `<tr style="${t.unread ? "background:#f0f9ff" : ""}">
          <td><a class="btn-link" href="/zq-admin/inbox/${esc(t._id)}"><strong>${w?.name ? esc(w.name) : esc(t._id)}</strong></a>${t.unread ? ` ${badge(`${t.unread} new`, "red")}` : ""}
            <br><small class="muted">${w ? `${esc(WHO_ICON[w.type] || w.type)} · ` : "👤 Customer · "}${esc(t._id)}</small></td>
          <td>${t.lastDir === "out" ? "↩️ " : ""}${esc(t.lastText || "")}</td>
          <td>${badge(kl, kc)}</td>
          <td><small>${fmt(t.lastAt)}</small></td>
        </tr>`;
      }).join("");
      res.send(layout("Inbox", `${flash(req)}
<div class="stats-grid">${stat(unreadN, "Unread conversations", "red")}${stat(todayN, "Messages today", "blue")}</div>
<div class="panel">
  <div class="panel-head"><h3>💬 Inbox <span class="count">${shown.length}</span> <a class="btn btn-sm btn-gray" href="/zq-admin/verify" style="margin-left:8px">🛡️ Verify sellers</a></h3>
    <form class="filter-form" method="GET">
      <input name="q" value="${esc(q)}" placeholder="Phone number">
      <select name="who">${[["", "Everyone"], ["partners", "🤝 Sellers, riders, tutors, trucks"], ["customers", "👤 Customers"]].map(([v, l]) => `<option value="${v}" ${who === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <select name="show">${[["open", "Unread + last 7 days"], ["unread", "Unread only"], ["all", "All"]].map(([v, l]) => `<option value="${v}" ${show === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <button>Filter</button>
    </form></div>
  <form method="GET" action="/zq-admin/inbox/new" style="display:flex;gap:8px;flex-wrap:wrap;background:#f0f9ff;border:1px solid #bae6fd;border-radius:10px;padding:10px;margin-bottom:12px">
    <strong style="align-self:center">✍️ New chat</strong>
    <input name="q" placeholder="Phone number, or a seller / rider / tutor / truck / school name" style="flex:1;min-width:260px">
    <button class="btn btn-sm btn-blue">💬 Start chat</button>
  </form>
  <p class="muted" style="margin-bottom:10px">Questions and typed requests from WhatsApp. Seller search is off, so people who type instead of tapping land here. Requests they confirm with <em>Get Prices</em> also appear on the Quote Desk.</p>
  <div style="overflow-x:auto"><table>
    <thead><tr><th>Phone</th><th>Last message</th><th>Type</th><th>When</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="4" class="muted" style="text-align:center;padding:30px">No messages.</td></tr>`}</tbody>
  </table></div>
</div>`));
    } catch (err) { res.send(layout("Inbox", `<div class="alert red">Error: ${esc(err.message)}</div>`)); }
  });

  // ✍️ New chat: a phone number opens the chat straight away; a name lists matches
  router.get("/inbox/new", requireSupplierAdmin, async (req, res) => {
    try {
      const q = String(req.query.q || "").trim();
      const d = q.replace(/\D+/g, "");
      if (d.length >= 9 && d.length >= q.replace(/[\s+()-]/g, "").length - 1) return res.redirect(`/zq-admin/inbox/${normPhone(q)}`);
      if (q.length < 2) return res.redirect("/zq-admin/inbox?error=" + encodeURIComponent("Type a phone number or at least 2 letters of a name."));
      const rx = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
      const [sp, tr, sc] = await Promise.all([
        col("supplierprofiles").find({ $or: [{ businessName: rx }, { riderDisplayName: rx }, { riderLegalName: rx }] }, { projection: { phone: 1, businessName: 1, profileType: 1, riderDisplayName: 1, location: 1, active: 1 } }).limit(30).toArray().catch(() => []),
        col("truckowners").find({ $or: [{ name: rx }, { regNumber: rx }] }, { projection: { phone: 1, name: 1, regNumber: 1, city: 1 } }).limit(20).toArray().catch(() => []),
        col("schoolprofiles").find({ schoolName: rx }, { projection: { phone: 1, schoolName: 1, city: 1 } }).limit(15).toArray().catch(() => [])
      ]);
      const list = [
        ...sp.map(x => ({ phone: x.phone, name: x.profileType === "biker" ? (x.riderDisplayName || x.businessName) : x.businessName, type: x.profileType || "product", where: [x.location?.area, x.location?.city].filter(Boolean).join(", "), paid: x.active })),
        ...tr.map(x => ({ phone: x.phone, name: `${x.name || ""}${x.regNumber ? " · " + x.regNumber : ""}`, type: "truck", where: x.city || "" })),
        ...sc.map(x => ({ phone: x.phone, name: x.schoolName, type: "school", where: x.city || "" }))
      ].filter(x => normPhone(x.phone));
      if (list.length === 1) return res.redirect(`/zq-admin/inbox/${normPhone(list[0].phone)}`);
      res.send(layout("Inbox", `<a href="/zq-admin/inbox" class="back-link">← Inbox</a>
<div class="panel"><h3>✍️ New chat · "${esc(q)}" <span class="count">${list.length}</span></h3>
  ${list.length ? `<table><thead><tr><th>Name</th><th>Type</th><th>Where</th><th>Phone</th><th></th></tr></thead><tbody>${list.map(x => `<tr>
    <td><strong>${esc(x.name || "-")}</strong></td><td>${esc(WHO_ICON[x.type] || x.type)}${x.paid ? " · paid" : ""}</td><td>${esc(x.where)}</td><td>${esc(normPhone(x.phone))}</td>
    <td><a class="btn btn-sm btn-blue" href="/zq-admin/inbox/${esc(normPhone(x.phone))}">💬 Chat</a></td></tr>`).join("")}</tbody></table>`
    : `<p class="muted">Nobody found. Type their phone number instead.</p>`}
</div>`));
    } catch (err) { res.send(layout("Inbox", `<div class="alert red">Error: ${esc(err.message)}</div>`)); }
  });

  // Live refresh of one conversation (the page polls this every 15 s)
  router.get("/inbox/:phone/live", requireSupplierAdmin, async (req, res) => {
    try {
      const p = normPhone(req.params.phone);
      const t = await col("zq_inbox_threads").findOne({ _id: p }, { projection: { lastAt: 1 } });
      if (t?.lastAt && String(new Date(t.lastAt).getTime()) !== String(req.query.since || "")) {
        await col("zq_inbox_threads").updateOne({ _id: p }, { $set: { unread: 0 } }).catch(() => {});
      }
      res.json({ lastAt: t?.lastAt ? new Date(t.lastAt).getTime() : 0 });
    } catch (e) { res.json({ lastAt: 0 }); }
  });

  router.get("/inbox/:phone", requireSupplierAdmin, async (req, res) => {
    const p = normPhone(req.params.phone);
    try {
      const [msgs, thread, pays] = await Promise.all([
        col("zq_inbox").find({ phone: p }).sort({ at: -1 }).limit(150).toArray(),
        col("zq_inbox_threads").findOne({ _id: p }),
        col("zq_payreq").find({ phone: p }).sort({ at: -1 }).limit(20).toArray()
      ]);
      if (thread?.unread) await col("zq_inbox_threads").updateOne({ _id: p }, { $set: { unread: 0 } });
      const who = await whoIs(p).catch(() => ({}));
      const recentTxt = msgs.filter(m => m.dir === "in" && !m.media && m.text && !/^(👆|💬) Tapped/.test(m.text) && Date.now() - new Date(m.at).getTime() < 48 * 3600 * 1000)
        .slice(0, 5).reverse().map(m => m.text).join("\n").slice(0, 1200);
      const sug = suggestPlace(recentTxt);
      let route = { pickup: "", dropoff: "" };
      try { const { parseWhatWhere } = await import("../services/bikerPlaces.js"); const r = parseWhatWhere(recentTxt.split("\n").find(l => /\bto\b|→|->/i.test(l)) || ""); route = { pickup: r.pickup || "", dropoff: r.dropoff || "" }; } catch (_) {}
      const fileOpts = Object.entries(FILE_AS_LABELS).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("");
      const chips = [
        who.truck ? `<a class="btn btn-sm btn-gray" href="/zq-admin/trucks/${who.truck._id}">🚚 Truck owner · ${esc(who.truck.status)}${who.truck.regNumber ? " · " + esc(who.truck.regNumber) : ""}</a>` : "",
        who.rider ? `<a class="btn btn-sm btn-gray" href="/zq-admin/bikers/${who.rider._id}">🏍️ Rider${who.rider.active ? " · paid" : ""}${who.rider.riderKyc?.status ? " · ID " + esc(who.rider.riderKyc.status) : ""}</a>` : "",
        who.seller ? `<a class="btn btn-sm btn-gray" href="/zq-admin/suppliers/${who.seller._id}">🏪 ${esc(who.seller.businessName || "Seller")}${who.seller.active ? " · paid" : ""}</a>` : "",
        who.jobs ? `<a class="btn btn-sm btn-gray" href="/zq-admin/jobs?q=${esc(p)}">📦 ${who.jobs} open booking(s)</a>` : "",
        who.quotes ? `<a class="btn btn-sm btn-gray" href="/zq-admin/quote-desk?tab=all&q=${esc(p)}">📝 ${who.quotes} open quote request(s)</a>` : ""
      ].filter(Boolean).join(" ") || `<span class="muted">New to ZimQuote - not a rider, truck owner or seller yet.</span>`;
      const lastIn = thread?.lastInAt ? new Date(thread.lastInAt).getTime() : 0;
      const inWin = lastIn && Date.now() - lastIn < 23 * 3600 * 1000;
      const bubbles = msgs.slice().reverse().map(m => {
        const out = m.dir === "out";
        const [kl, kc] = KIND[m.kind] || ["Message", "gray"];
        return `<div style="display:flex;justify-content:${out ? "flex-end" : "flex-start"};margin:6px 0">
          <div style="max-width:72%;background:${out ? "#dcfce7" : "#fff"};border:1px solid #e2e8f0;border-radius:12px;padding:10px 12px">
            ${m.media?.file ? (m.media.image
              ? `<a href="/zq-admin/inbox/file/${esc(m.media.file)}" target="_blank"><img src="/zq-admin/inbox/file/${esc(m.media.file)}" style="max-width:260px;max-height:260px;border-radius:8px;display:block;margin-bottom:6px"></a>`
              : `<a class="btn btn-sm btn-gray" href="/zq-admin/inbox/file/${esc(m.media.file)}" target="_blank">📎 ${esc(m.media.name || "file")} (${Math.ceil((m.media.size || 0) / 1024)} KB)</a>`) : ""}
            ${m.media?.file && !out ? (m.filedAs ? `<div style="font-size:12px;color:#166534;margin:4px 0">📁 Filed: ${esc(FILE_AS_LABELS[m.filedAs] || m.filedAs)}</div>`
              : `<form method="POST" action="/zq-admin/inbox/${esc(p)}/file" style="display:flex;gap:6px;margin:6px 0;flex-wrap:wrap"><input type="hidden" name="file" value="${esc(m.media.file)}">
                 <select name="as" style="font-size:12px;padding:4px"><option value="">📁 File this photo as…</option>${fileOpts}</select><button class="btn btn-sm btn-blue" style="padding:4px 10px">File</button></form>`) : ""}
            <div style="white-space:pre-wrap">${esc(m.text || "")}</div>
            <div class="muted" style="font-size:11px;margin-top:4px">${out ? `↩️ ${esc(m.by || "admin")}` : badge(kl, kc)} · ${fmt(m.at)}</div>
          </div></div>`;
      }).join("");
      res.send(layout(`Inbox: ${p}`, `${flash(req)}
<a href="/zq-admin/inbox" class="back-link">← Inbox</a>
<div class="panel">
  <div class="panel-head"><h3>💬 ${esc(who.truck?.name || (who.rider ? (who.rider.businessName || "Rider") : "") || who.seller?.businessName || p)}${who.truck || who.rider || who.seller ? ` <small class="muted">${esc(p)}</small>` : ""}</h3>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <a class="btn btn-sm btn-gray" href="/zq-admin/search-logs/contact/${esc(p)}">🔎 What they did</a>
      <a class="btn btn-sm btn-gray" href="/zq-admin/quote-desk?tab=all&q=${esc(p)}">📝 Quote Desk</a>
      <a class="btn btn-sm btn-gray" href="/zq-admin/partner-desk/new?kind=truck&src=inbox:${esc(p)}">🚚 To Trucks desk</a>
      <a class="btn btn-sm btn-gray" href="/zq-admin/partner-desk/new?kind=biker&src=inbox:${esc(p)}">🏍️ To Bikers desk</a>
      <form method="POST" action="/zq-admin/inbox/${esc(p)}/close" style="display:inline"><button class="btn btn-sm btn-gray">✔ Done</button></form>
    </div></div>
  <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px"><strong style="font-size:13px">On ZimQuote:</strong> ${chips}</div>
  <div style="background:#f8fafc;border-radius:10px;padding:10px;max-height:520px;overflow-y:auto" id="thread">${bubbles || `<p class="muted">No messages yet.</p>`}</div>
</div>
<div class="panel edit-form">
  <h3>↩️ Reply on WhatsApp</h3>
  <p class="muted" style="margin-bottom:8px">${inWin ? "🟢 They messaged in the last 24 h - your reply arrives as a normal message with buttons." : "🟡 Outside the 24 h window - your reply goes as the approved update template (one line, no buttons). When they answer, the chat opens again."}</p>
  <form method="POST" action="/zq-admin/inbox/${esc(p)}/reply" enctype="multipart/form-data">
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">${QUICK_ASKS.map(([l, t]) => `<button type="button" class="btn btn-sm btn-gray" style="padding:3px 9px;font-size:12px" data-t="${esc(t)}" onclick="var a=document.getElementById('rtext');a.value=(a.value?a.value+'\\n':'')+this.getAttribute('data-t');a.focus()">${esc(l)}</button>`).join("")}</div>
    <div class="fg full"><textarea id="rtext" name="text" rows="3" maxlength="3000" placeholder="Type your reply… (Ctrl + Enter to send · for a file this is the caption)" onkeydown="if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();this.form.requestSubmit?this.form.requestSubmit():this.form.submit();}"></textarea></div>
    <div class="form-grid">
      <div class="fg"><label>Buttons under the message</label>
        <select name="buttons">
          <option value="chat">💬 Reply · 🏠 Main Menu</option>
          <option value="quote">📝 Request a Quote · 💬 Reply</option>
          <option value="book">⚡ Book a Service · 💬 Reply</option>
          <option value="list">🏪 List My Business · 💬 Reply</option>
          <option value="none">No buttons</option>
        </select></div>
      <div class="fg"><label>📎 Photo or PDF (optional, max 16 MB)</label><input type="file" name="file" accept="image/jpeg,image/png,image/webp,application/pdf"></div>
      <div class="fg"><label>💳 Ask for payment - amount USD (optional)</label><input name="amount" inputmode="decimal" placeholder="e.g. 25"></div>
      <div class="fg"><label>Payment is for</label><input name="payFor" maxlength="200" placeholder="e.g. 20 bags cement delivered to Avondale"></div>
    </div>
    <p class="muted" style="font-size:12px;margin:6px 0 10px">With an amount, the message gets a <strong>💳 Pay with EcoCash</strong> button (EcoCash / OneMoney PIN prompt via Paynow). Outside 24 h they can reply <strong>PAY</strong>. Files only go inside 24 h.</p>
    <button class="btn btn-green">Send</button>
  </form>
</div>
<details class="panel" style="border:2px solid #bfdbfe"${who.truck || who.rider || who.seller ? "" : " open"}>
  <summary style="cursor:pointer;font-weight:700;font-size:16px">➡️ Put this in the right place <small class="muted" style="font-weight:400">(sign-ups, bookings, quote requests)</small></summary>
  <p class="muted" style="margin-bottom:10px">Misplaced? Send them to the right sign-up, or turn the chat into a booking or a quote request. ${inWin ? "🟢 Inside 24 h - they get the real buttons." : "🟡 Outside 24 h - sign-ups go as a one-line template telling them what to reply."}</p>
  <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
    ${[["triage", "❓ Ask: what is this for?"], ["rider", "🏍️ Start rider sign-up"], ["truck", "🚚 Start truck sign-up"], ["seller", "🏪 Send List-my-business"], ["quote", "📝 Send Request a Quote"], ["book", "⚡ Send Book a Service"]]
      .map(([k, l]) => `<form method="POST" action="/zq-admin/inbox/${esc(p)}/route" style="display:inline"><input type="hidden" name="to" value="${k}"><button class="btn btn-sm btn-gray">${l}</button></form>`).join("")}
    <a class="btn btn-sm btn-gray" href="/zq-admin/trucks/new?phone=${esc(p)}">✍️ Register truck myself</a>
    <a class="btn btn-sm btn-gray" href="/zq-admin/bikers/new?phone=${esc(p)}">✍️ Register rider myself</a>
  </div>
  <form method="POST" action="/zq-admin/inbox/${esc(p)}/create" class="edit-form" style="background:#f8fafc;border-radius:10px;padding:12px">
    <strong>Create from this chat</strong>${sug ? ` <span class="muted">· looks like a <b>${esc(sug.label)}</b></span>` : ""}
    <div class="form-grid" style="margin-top:8px">
      <div class="fg"><label>Make it a</label><select name="kind">
        ${[["truck", "🚚 Truck booking (Jobs Desk)"], ["delivery", "🏍️ Delivery / biker (Jobs Desk)"], ["plumbing", "🔧 Plumber (Jobs Desk)"], ["electrical", "⚡ Electrician (Jobs Desk)"], ["quote", "📝 Quote request (Quote Desk)"]]
          .map(([k, l]) => `<option value="${k}" ${(sug?.kind || "quote") === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="fg"><label>Pickup / from (truck, delivery)</label><input name="pickup" value="${esc(route.pickup)}" placeholder="e.g. Avondale"></div>
      <div class="fg"><label>Drop-off / to</label><input name="dropoff" value="${esc(route.dropoff)}" placeholder="e.g. Ruwa"></div>
      <div class="fg"><label>Area (plumber, electrician, quote)</label><input name="area" placeholder="e.g. Mabelreign, Harare"></div>
      <div class="fg"><label>Truck size (optional)</label><input name="vehicle" placeholder="e.g. 5 ton / tipper"></div>
      <div class="fg"><label>Customer name (optional)</label><input name="customerName"></div>
    </div>
    <div class="fg full"><label>Details (what they need)</label><textarea name="details" rows="3" required>${esc(recentTxt)}</textarea></div>
    <button class="btn btn-green">Create &amp; tell the customer</button>
    <small class="muted"> The customer gets the booking / request number on WhatsApp. Then price it on the Jobs Desk or Quote Desk as usual.</small>
  </form>
</details>
<div class="panel">
  <h3>💳 Payments <span class="count">${pays.length}</span></h3>
  ${pays.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Ref</th><th>Amount</th><th>For</th><th>Status</th><th>When</th><th></th></tr></thead><tbody>
  ${pays.map(x => `<tr><td>${esc(x.ref)}</td><td><strong>${money(x.amount)}</strong></td><td>${esc(x.desc || "")}</td>
    <td>${badge(x.status, PAY_COLOR[x.status] || "gray")}${x.number ? `<br><small class="muted">${esc(x.number)}</small>` : ""}${x.method && x.status === "paid" ? `<br><small class="muted">${esc(x.method)}</small>` : ""}</td>
    <td><small>${fmt(x.paidAt || x.at)}</small></td>
    <td>${x.status === "paid" || x.status === "cancelled" ? "" : `
      <form method="POST" action="/zq-admin/inbox/pay/${esc(x.ref)}/check" style="display:inline"><button class="btn btn-sm btn-gray">🔄 Check</button></form>
      <form method="POST" action="/zq-admin/inbox/pay/${esc(x.ref)}/cash" style="display:inline" onsubmit="return confirm('Mark ${esc(x.ref)} as paid in cash? The customer gets a receipt.')"><button class="btn btn-sm btn-green">💵 Paid cash</button></form>
      <form method="POST" action="/zq-admin/inbox/pay/${esc(x.ref)}/cancel" style="display:inline" onsubmit="return confirm('Cancel this payment request?')"><button class="btn btn-sm btn-gray">Cancel</button></form>`}</td></tr>`).join("")}
  </tbody></table></div>` : `<p class="muted">No payment requests yet - add an amount to a reply.</p>`}
</div>
<script>var t=document.getElementById("thread");if(t)t.scrollTop=t.scrollHeight;
(function(){var since=${JSON.stringify(String(thread?.lastAt ? new Date(thread.lastAt).getTime() : 0))};
setInterval(function(){fetch(location.pathname+"/live?since="+since,{credentials:"same-origin"}).then(function(r){return r.json();}).then(function(d){
  if(!d||!d.lastAt||String(d.lastAt)===since)return; since=String(d.lastAt);
  fetch(location.pathname,{credentials:"same-origin"}).then(function(r){return r.text();}).then(function(h){
    var m=new DOMParser().parseFromString(h,"text/html").getElementById("thread"); if(m&&t){t.innerHTML=m.innerHTML;t.scrollTop=t.scrollHeight;}});
}).catch(function(){});},15000);})();</script>`));
    } catch (err) { res.send(layout("Inbox", `<div class="alert red">Error: ${esc(err.message)}</div>`)); }
  });

  router.post("/inbox/:phone/reply", requireSupplierAdmin, (req, res, next) => {
    upload.single("file")(req, res, err => {
      if (err) return res.redirect(`/zq-admin/inbox/${normPhone(req.params.phone)}?error=${encodeURIComponent(err.code === "LIMIT_FILE_SIZE" ? "File is larger than 16 MB." : err.message)}`);
      next();
    });
  }, async (req, res) => {
    const p = normPhone(req.params.phone);
    try {
      const by = req.session?.adminUser || "admin";
      const b = req.body || {};
      const text = String(b.text || "").trim();
      const hasAmt = String(b.amount || "").trim() !== "";
      const notes = [];
      if (req.file?.buffer?.length) {
        if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(req.file.mimetype)) throw new Error("Send a JPG, PNG, WEBP photo or a PDF.");
        await adminSendFile(p, { buffer: req.file.buffer, mime: req.file.mimetype, filename: req.file.originalname, caption: hasAmt ? "" : text, by });
        notes.push("File sent.");
        if (!hasAmt) return res.redirect(`/zq-admin/inbox/${p}?success=${encodeURIComponent(notes.join(" "))}`);
      }
      if (!text && !hasAmt) throw new Error("Type a message, add a file or an amount.");
      const out = await adminReplyWithPay(p, req.file ? (hasAmt ? text : "") : text, { amount: b.amount, payFor: b.payFor, by, buttons: String(b.buttons || "chat") });
      if (out.how === "failed") throw new Error("WhatsApp did not accept the message. Try again, or call them.");
      notes.push(out.pay ? `Payment request ${out.pay.ref} (${money(out.pay.amount)}) sent.` : "Reply sent.");
      if (out.how === "template") notes.push("(As template - outside 24 h.)");
      res.redirect(`/zq-admin/inbox/${p}?success=${encodeURIComponent(notes.join(" "))}`);
    } catch (err) { res.redirect(`/zq-admin/inbox/${p}?error=${encodeURIComponent(err.message)}`); }
  });

  // Customer / admin files (private folder). No file extension in the URL (nginx serves those itself).
  router.get("/inbox/file/:name", requireSupplierAdmin, async (req, res) => {
    const fp = inboxFilePath(req.params.name);
    if (!fp) return res.status(404).type("text").send("File not found.");
    const doc = await col("zq_inbox").findOne({ "media.file": req.params.name }).catch(() => null);
    res.set("Cache-Control", "private, no-store");
    if (doc?.media?.mime) res.type(doc.media.mime);
    if (doc?.media?.name && !doc.media.image) res.set("Content-Disposition", `inline; filename="${String(doc.media.name).replace(/["\r\n]/g, "")}"`);
    res.sendFile(fp);
  });

  const payBack = async (ref) => (await col("zq_payreq").findOne({ ref: String(ref).toUpperCase() }))?.phone || "";
  router.post("/inbox/pay/:ref/cash", requireSupplierAdmin, async (req, res) => {
    const p = await payBack(req.params.ref);
    try {
      const ok = await markPayRequestPaid(req.params.ref, "cash", req.session?.adminUser || "admin");
      res.redirect(`/zq-admin/inbox/${p}?${ok ? "success" : "error"}=${encodeURIComponent(ok ? "Marked paid (cash) - receipt sent." : "Already paid.")}`);
    } catch (err) { res.redirect(`/zq-admin/inbox/${p}?error=${encodeURIComponent(err.message)}`); }
  });
  router.post("/inbox/pay/:ref/check", requireSupplierAdmin, async (req, res) => {
    const p = await payBack(req.params.ref);
    const r = await checkPayRequest(req.params.ref).catch(() => "none");
    res.redirect(`/zq-admin/inbox/${p}?success=${encodeURIComponent({ paid: "Paid ✅ - receipt sent.", pending: "Still waiting for the customer's PIN.", failed: "Payment failed or was cancelled.", none: "No EcoCash attempt yet - the customer hasn't tapped Pay." }[r] || r)}`);
  });
  router.post("/inbox/pay/:ref/cancel", requireSupplierAdmin, async (req, res) => {
    const p = await payBack(req.params.ref);
    await col("zq_payreq").updateOne({ ref: String(req.params.ref).toUpperCase(), status: { $ne: "paid" } }, { $set: { status: "cancelled", cancelledAt: new Date() } }).catch(() => {});
    res.redirect(`/zq-admin/inbox/${p}?success=${encodeURIComponent("Payment request cancelled.")}`);
  });

  // ➡️ Put people / messages in the right place
  const back = (res, p, kind, msg) => res.redirect(`/zq-admin/inbox/${p}?${kind}=${encodeURIComponent(msg)}`);
  router.post("/inbox/:phone/route", requireSupplierAdmin, async (req, res) => {
    const p = normPhone(req.params.phone);
    try {
      const to = String(req.body?.to || "");
      const how = await routeTo(p, to, { by: req.session?.adminUser || "admin" });
      back(res, p, "success", how === "template" ? "Sent as a one-line template (outside 24 h) - they reply with the keyword to start." : "Sent - they now see the right buttons on WhatsApp. Their answers go to that flow, not this Inbox.");
    } catch (err) { back(res, p, "error", err.message); }
  });
  router.post("/inbox/:phone/file", requireSupplierAdmin, async (req, res) => {
    const p = normPhone(req.params.phone);
    try {
      if (!req.body?.as) throw new Error("Choose where the photo goes.");
      const r = await fileInboxMedia(p, String(req.body.file || ""), String(req.body.as), { by: req.session?.adminUser || "admin" });
      res.redirect(`/zq-admin/inbox/${p}?success=${encodeURIComponent(`Filed as ${r.label}${r.note}. Open: ${r.link}`)}`);
    } catch (err) { back(res, p, "error", err.message); }
  });
  router.post("/inbox/:phone/create", requireSupplierAdmin, async (req, res) => {
    const p = normPhone(req.params.phone);
    try {
      const b = req.body || {};
      const r = await createFromChat(p, { kind: String(b.kind || ""), pickup: b.pickup, dropoff: b.dropoff, details: b.details, vehicle: b.vehicle, area: b.area, customerName: b.customerName, by: req.session?.adminUser || "admin" });
      res.redirect(`${r.link}?success=${encodeURIComponent(`${r.ref} created from the Inbox - the customer was told on WhatsApp.`)}`);
    } catch (err) { back(res, p, "error", err.message); }
  });

  router.post("/inbox/:phone/close", requireSupplierAdmin, async (req, res) => {
    const p = normPhone(req.params.phone);
    try { await closeChat(p); res.redirect(`/zq-admin/inbox?success=${encodeURIComponent("Marked done - their next message will be handled by the bot.")}`); }
    catch (err) { res.redirect(`/zq-admin/inbox/${p}?error=${encodeURIComponent(err.message)}`); }
  });
}

export default registerZqInboxAdminRoutes;
