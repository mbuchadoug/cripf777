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
  markPayRequestPaid, checkPayRequest
} from "../services/zqConcierge.js";
import { startRequestAlerts } from "../services/zqRequestAlerts.js";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 16 * 1024 * 1024, files: 1 } });
const money = n => `$${Number(n || 0).toFixed(2)}`;
const PAY_COLOR = { sent: "orange", pending: "blue", paid: "green", failed: "red", cancelled: "gray" };

const col = n => mongoose.connection.collection(n);
const fmt = d => d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" }) : "-";
const KIND = { question: ["Question", "blue"], need: ["Request (not sent)", "orange"], chat: ["Message", "gray"], reply: ["Reply", "green"],
  media: ["Photo / file", "purple"], file: ["File sent", "green"], payment: ["Payment", "green"] };

export function registerZqInboxAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat }) {
  startRequestAlerts();   // 🔔 every new request → WhatsApp to the alert numbers (services/zqRequestAlerts.js)
  const flash = req =>
    (req.query.success ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">✅ ${esc(req.query.success)}</div>` : "") +
    (req.query.error ? `<div class="alert red" style="margin-bottom:14px">❌ ${esc(req.query.error)}</div>` : "");

  router.get("/inbox", requireSupplierAdmin, async (req, res) => {
    try {
      const { show = "open", q = "" } = req.query;
      const filter = {};
      if (show === "unread") filter.unread = { $gt: 0 };
      if (show === "open") filter.$or = [{ unread: { $gt: 0 } }, { lastAt: { $gte: new Date(Date.now() - 7 * 86400000) } }];
      if (q.trim()) filter._id = { $regex: q.trim().replace(/\D+/g, "") || "^$" };
      const [threads, unreadN, todayN] = await Promise.all([
        col("zq_inbox_threads").find(filter).sort({ unread: -1, lastAt: -1 }).limit(300).toArray(),
        col("zq_inbox_threads").countDocuments({ unread: { $gt: 0 } }),
        col("zq_inbox").countDocuments({ dir: "in", at: { $gte: new Date(new Date().setHours(0, 0, 0, 0)) } })
      ]);
      const rows = threads.map(t => {
        const [kl, kc] = KIND[t.lastKind] || ["Message", "gray"];
        return `<tr style="${t.unread ? "background:#f0f9ff" : ""}">
          <td><a class="btn-link" href="/zq-admin/inbox/${esc(t._id)}"><strong>${esc(t._id)}</strong></a>${t.unread ? ` ${badge(`${t.unread} new`, "red")}` : ""}</td>
          <td>${t.lastDir === "out" ? "↩️ " : ""}${esc(t.lastText || "")}</td>
          <td>${badge(kl, kc)}</td>
          <td><small>${fmt(t.lastAt)}</small></td>
        </tr>`;
      }).join("");
      res.send(layout("Inbox", `${flash(req)}
<div class="stats-grid">${stat(unreadN, "Unread conversations", "red")}${stat(todayN, "Messages today", "blue")}</div>
<div class="panel">
  <div class="panel-head"><h3>💬 Inbox <span class="count">${threads.length}</span></h3>
    <form class="filter-form" method="GET">
      <input name="q" value="${esc(q)}" placeholder="Phone number">
      <select name="show">${[["open", "Unread + last 7 days"], ["unread", "Unread only"], ["all", "All"]].map(([v, l]) => `<option value="${v}" ${show === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <button>Filter</button>
    </form></div>
  <p class="muted" style="margin-bottom:10px">Questions and typed requests from WhatsApp. Seller search is off, so people who type instead of tapping land here. Requests they confirm with <em>Get Prices</em> also appear on the Quote Desk.</p>
  <div style="overflow-x:auto"><table>
    <thead><tr><th>Phone</th><th>Last message</th><th>Type</th><th>When</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="4" class="muted" style="text-align:center;padding:30px">No messages.</td></tr>`}</tbody>
  </table></div>
</div>`));
    } catch (err) { res.send(layout("Inbox", `<div class="alert red">Error: ${esc(err.message)}</div>`)); }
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
            <div style="white-space:pre-wrap">${esc(m.text || "")}</div>
            <div class="muted" style="font-size:11px;margin-top:4px">${out ? `↩️ ${esc(m.by || "admin")}` : badge(kl, kc)} · ${fmt(m.at)}</div>
          </div></div>`;
      }).join("");
      res.send(layout(`Inbox: ${p}`, `${flash(req)}
<a href="/zq-admin/inbox" class="back-link">← Inbox</a>
<div class="panel">
  <div class="panel-head"><h3>💬 ${esc(p)}</h3>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <a class="btn btn-sm btn-gray" href="/zq-admin/search-logs/contact/${esc(p)}">🔎 What they did</a>
      <a class="btn btn-sm btn-gray" href="/zq-admin/quote-desk?tab=all&q=${esc(p)}">📝 Quote Desk</a>
      <form method="POST" action="/zq-admin/inbox/${esc(p)}/close" style="display:inline"><button class="btn btn-sm btn-gray">✔ Done</button></form>
    </div></div>
  <div style="background:#f8fafc;border-radius:10px;padding:10px;max-height:520px;overflow-y:auto" id="thread">${bubbles || `<p class="muted">No messages yet.</p>`}</div>
</div>
<div class="panel edit-form">
  <h3>Reply on WhatsApp</h3>
  <p class="muted" style="margin-bottom:8px">${inWin ? "🟢 They messaged in the last 24 h - your reply arrives as a normal message with buttons." : "🟡 Outside the 24 h window - your reply goes as the approved update template (one line, no buttons). When they answer, the chat opens again."}</p>
  <form method="POST" action="/zq-admin/inbox/${esc(p)}/reply" enctype="multipart/form-data">
    <div class="fg full"><textarea name="text" rows="4" maxlength="3000" placeholder="Type your reply… (for a file this is the caption)"></textarea></div>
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
<script>var t=document.getElementById("thread");if(t)t.scrollTop=t.scrollHeight;</script>`));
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

  router.post("/inbox/:phone/close", requireSupplierAdmin, async (req, res) => {
    const p = normPhone(req.params.phone);
    try { await closeChat(p); res.redirect(`/zq-admin/inbox?success=${encodeURIComponent("Marked done - their next message will be handled by the bot.")}`); }
    catch (err) { res.redirect(`/zq-admin/inbox/${p}?error=${encodeURIComponent(err.message)}`); }
  });
}

export default registerZqInboxAdminRoutes;
