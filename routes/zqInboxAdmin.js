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
import { adminReply, closeChat, normPhone } from "../services/zqConcierge.js";

const col = n => mongoose.connection.collection(n);
const fmt = d => d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" }) : "-";
const KIND = { question: ["Question", "blue"], need: ["Request (not sent)", "orange"], chat: ["Message", "gray"], reply: ["Reply", "green"] };

export function registerZqInboxAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat }) {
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
      const [msgs, thread] = await Promise.all([
        col("zq_inbox").find({ phone: p }).sort({ at: -1 }).limit(150).toArray(),
        col("zq_inbox_threads").findOne({ _id: p })
      ]);
      if (thread?.unread) await col("zq_inbox_threads").updateOne({ _id: p }, { $set: { unread: 0 } });
      const lastIn = thread?.lastInAt ? new Date(thread.lastInAt).getTime() : 0;
      const inWin = lastIn && Date.now() - lastIn < 23 * 3600 * 1000;
      const bubbles = msgs.slice().reverse().map(m => {
        const out = m.dir === "out";
        const [kl, kc] = KIND[m.kind] || ["Message", "gray"];
        return `<div style="display:flex;justify-content:${out ? "flex-end" : "flex-start"};margin:6px 0">
          <div style="max-width:72%;background:${out ? "#dcfce7" : "#fff"};border:1px solid #e2e8f0;border-radius:12px;padding:10px 12px">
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
  <form method="POST" action="/zq-admin/inbox/${esc(p)}/reply">
    <div class="fg full"><textarea name="text" rows="4" required maxlength="3000" placeholder="Type your reply…"></textarea></div>
    <div class="form-grid">
      <div class="fg"><label>Buttons under the message</label>
        <select name="buttons">
          <option value="chat">💬 Reply · 🏠 Main Menu</option>
          <option value="quote">📝 Request a Quote · 💬 Reply</option>
          <option value="book">⚡ Book a Service · 💬 Reply</option>
          <option value="list">🏪 List My Business · 💬 Reply</option>
          <option value="none">No buttons</option>
        </select></div>
    </div>
    <button class="btn btn-green">Send reply</button>
  </form>
</div>
<script>var t=document.getElementById("thread");if(t)t.scrollTop=t.scrollHeight;</script>`));
    } catch (err) { res.send(layout("Inbox", `<div class="alert red">Error: ${esc(err.message)}</div>`)); }
  });

  router.post("/inbox/:phone/reply", requireSupplierAdmin, async (req, res) => {
    const p = normPhone(req.params.phone);
    try {
      const how = await adminReply(p, req.body?.text, { by: req.session?.adminUser || "admin", buttons: String(req.body?.buttons || "chat") });
      if (how === "failed") throw new Error("WhatsApp did not accept the message. Try again, or call them.");
      res.redirect(`/zq-admin/inbox/${p}?success=${encodeURIComponent(how === "template" ? "Sent as template (outside 24 h)." : "Reply sent.")}`);
    } catch (err) { res.redirect(`/zq-admin/inbox/${p}?error=${encodeURIComponent(err.message)}`); }
  });

  router.post("/inbox/:phone/close", requireSupplierAdmin, async (req, res) => {
    const p = normPhone(req.params.phone);
    try { await closeChat(p); res.redirect(`/zq-admin/inbox?success=${encodeURIComponent("Marked done - their next message will be handled by the bot.")}`); }
    catch (err) { res.redirect(`/zq-admin/inbox/${p}?error=${encodeURIComponent(err.message)}`); }
  });
}

export default registerZqInboxAdminRoutes;
