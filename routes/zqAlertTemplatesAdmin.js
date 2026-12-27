// routes/zqAlertTemplatesAdmin.js
// Admin → 📨 Alert Templates: status of the WhatsApp templates the enquiry /
// profile-view alerts use, and one-click "Submit to Meta" for missing ones.
//   GET  /zq-admin/alert-templates
//   POST /zq-admin/alert-templates/submit   name=<template>
//   POST /zq-admin/alert-templates/refresh
import { ALERT_TEMPLATES, templateStatuses, submitTemplate, clearStatusCache } from "../services/zqLeadAlerts.js";

export function registerZqAlertTemplatesAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge }) {
  const COLORS = { APPROVED: "green", PENDING: "orange", IN_APPEAL: "orange", REJECTED: "red", PAUSED: "red", DISABLED: "red" };

  router.get("/alert-templates", requireSupplierAdmin, async (req, res) => {
    try {
      const st = await templateStatuses(req.query.fresh === "1");
      const flash =
        (req.query.success ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">✅ ${esc(req.query.success)}</div>` : "") +
        (req.query.error ? `<div class="alert red" style="margin-bottom:14px">❌ ${esc(req.query.error)}</div>` : "") +
        (st.error ? `<div class="alert red" style="margin-bottom:14px">Couldn't read template status from Meta: ${esc(st.error)}. Alerts still try the new templates and fall back to the old ones.</div>` : "");
      const rows = Object.entries(ALERT_TEMPLATES).map(([name, t]) => {
        const s = st.map ? st.map[name] : null;
        const status = s ? s.status : (st.map ? "NOT SUBMITTED" : "UNKNOWN");
        const canSubmit = !t.existing && t.body && (!s || s.status === "REJECTED");
        return `<tr>
          <td><code>${esc(name)}</code>${t.isNew ? ` ${badge("new", "blue")}` : ""}<br><small class="muted">${esc(t.use || "")}</small></td>
          <td>${badge(status, COLORS[status] || "gray")}${s?.reason && s.reason !== "NONE" ? `<br><small class="muted">${esc(s.reason)}</small>` : ""}${s?.category ? `<br><small class="muted">${esc(s.category)}</small>` : ""}</td>
          <td style="max-width:420px">${t.body ? `<pre style="white-space:pre-wrap;font-size:12px;margin:0;background:#f8fafc;padding:8px;border-radius:6px">${esc(t.body)}</pre><small class="muted">${t.header === "DOCUMENT" ? "Header: 📄 Document (the PDF) · " : ""}Button${(t.buttons || []).length > 1 ? "s" : ""}: ${esc((t.buttons || [t.button]).join(" · "))} · Utility · English</small>` : `<small class="muted">Already live - managed in WhatsApp Manager</small>`}</td>
          <td>${canSubmit ? `<form method="POST" action="/zq-admin/alert-templates/submit" onsubmit="return confirm('Submit ${esc(name)} to Meta for approval?')"><input type="hidden" name="name" value="${esc(name)}"><button class="btn btn-sm btn-blue">📤 Submit to Meta</button></form>` : ""}</td>
        </tr>`;
      }).join("");
      res.send(layout("Alert Templates", `${flash}
<div class="panel">
  <div class="panel-head"><h3>📨 Alert templates <small class="muted" style="font-weight:400">(enquiries &amp; profile views for schools and sellers)</small></h3>
    <form method="POST" action="/zq-admin/alert-templates/refresh"><button class="btn btn-sm btn-gray">↻ Refresh status</button></form></div>
  <p class="muted" style="margin:0 0 12px"><b>Quote Desk:</b> <code>zq_quotation_ready</code> sends the quotation PDF with Accept &amp; Pay / Ask a question / No thanks to customers any time; <code>zq_document_ready</code> does invoices and receipts; <code>zq_customer_update</code> covers every other update; <code>zq_admin_alert</code> reaches admins any time with an Open button.<br>
  <b>🔓 Trial / unpaid schools &amp; sellers:</b> they get <code>zq_view_alert</code> / <code>zq_enquiry_alert</code> - the same pattern as school applications: the button (See Visitor / View Enquiry) opens a masked preview with <b>🔓 Activate</b> and the prices. Don't create templates that say "activate" or "unlock" - Meta flags them as Marketing.<br>
  <b>Schools &amp; sellers:</b> <code>zq_enquiry_alert</code> and <code>zq_view_alert</code> serve schools <b>and</b> sellers. Until they show <b>APPROVED</b>, alerts automatically use the older approved templates, so nothing stops working. Approval usually takes a few minutes to a few hours.</p>
  <div style="overflow-x:auto"><table><thead><tr><th>Template</th><th>Status</th><th>Text</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
</div>`));
    } catch (err) { res.send(layout("Alert Templates", `<div class="alert red">Error: ${esc(err.message)}</div>`)); }
  });

  router.post("/alert-templates/submit", requireSupplierAdmin, async (req, res) => {
    const name = String(req.body?.name || "");
    try {
      const status = await submitTemplate(name);
      res.redirect(`/zq-admin/alert-templates?fresh=1&success=${encodeURIComponent(`${name} submitted - status: ${status}. Refresh in a few minutes.`)}`);
    } catch (err) { res.redirect(`/zq-admin/alert-templates?error=${encodeURIComponent(`${name}: ${err.message}`)}`); }
  });

  router.post("/alert-templates/refresh", requireSupplierAdmin, (req, res) => { clearStatusCache(); res.redirect("/zq-admin/alert-templates?fresh=1"); });
}
export default registerZqAlertTemplatesAdminRoutes;
