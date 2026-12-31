// routes/partnerJobsAdmin.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote Admin → 🚚 TRUCKS JOB DESK · 🏍️ BIKERS JOB DESK  (services/partnerJobs.js)
// Registered from routes/supplierAdmin.js (same router, login and layout):
//   registerPartnerJobsAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat });
//
//   GET  /zq-admin/partner-desk?kind=truck|biker      desk
//   GET  /zq-admin/partner-desk/new?kind=&src=        new job (src = aj:<id> | qr:<id> | bj:<id> | inbox:<phone> | sl:<phone>)
//   POST /zq-admin/partner-desk/new                   create + send to the ticked partners
//   GET  /zq-admin/partner-desk/:id                   one job: who got it, prices, chat, choose
//   POST /zq-admin/partner-desk/:id/send              send to more partners
//   POST /zq-admin/partner-desk/:id/message           message partners (+ 💵 Set Price / 💳 Pay)
//   POST /zq-admin/partner-desk/:id/choose            pick a partner
//   POST /zq-admin/partner-desk/:id/edit              details · customer number option · status
// ═════════════════════════════════════════════════════════════════════════════
import {
  KIND, SHOW, listPartners, createJob, sendJob, messagePartners, choosePartner, listJobs, getJob, prefillFrom, updateJob,
  local, money, fmtWhen, isId, intl
} from "../services/partnerJobs.js";

const withMsg = (url, k, m) => url + (url.includes("?") ? "&" : "?") + k + "=" + encodeURIComponent(m);
const ST = { sent: ["📨 Sent", "blue"], failed: ["❌ Not delivered", "red"], na: ["Not available", "gray"], locked: ["🔒 Tried - must activate", "orange"],
  activating: ["💳 Tapped Activate", "purple"], pricing: ["✍️ Typing price", "teal"], priced: ["💵 Priced", "green"], chosen: ["✅ Chosen", "green"] };

export function registerPartnerJobsAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat }) {
  const flash = req =>
    (req.query.ok ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">✅ ${esc(req.query.ok)}</div>` : "") +
    (req.query.err ? `<div class="alert red" style="margin-bottom:14px">❌ ${esc(req.query.err)}</div>` : "");
  const by = req => req.session?.adminUser || "admin";
  const kindOf = k => (KIND[k] ? k : "truck");
  const nav = (kind, active) => `
<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
  <a class="btn btn-sm ${active === "truck" ? "btn-blue" : "btn-gray"}" href="/zq-admin/partner-desk?kind=truck">🚚 Trucks Job Desk</a>
  <a class="btn btn-sm ${active === "biker" ? "btn-blue" : "btn-gray"}" href="/zq-admin/partner-desk?kind=biker">🏍️ Bikers Job Desk</a>
  <a class="btn btn-sm btn-green" href="/zq-admin/partner-desk/new?kind=${kind}">➕ New ${kind === "biker" ? "rider" : "truck"} job</a>
  <a class="btn btn-sm btn-gray" href="/zq-admin/${kind === "biker" ? "bikers" : "trucks"}">${kind === "biker" ? "🏍️ Riders" : "🚚 Trucks"}</a>
  <a class="btn btn-sm btn-gray" href="/zq-admin/jobs?kind=${kind === "biker" ? "delivery" : "truck"}">✅ Jobs Desk</a>
</div>`;
  const pBadges = p => `${p.ready ? badge("🟢 Approved + paid", "green") : `${p.approved ? badge("✅ Approved", "blue") : badge("⏳ Not approved", "orange")} ${p.paid ? badge("💳 Paid", "teal") : badge("💳 Not paid", "red")}`}`;
  const picker = (list, already = new Set()) => `
<div style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 8px;font-size:13px">
  <button type="button" class="btn btn-sm btn-gray" onclick="document.querySelectorAll('.pj-cb').forEach(c=>{if(!c.disabled)c.checked=true})">Tick all</button>
  <button type="button" class="btn btn-sm btn-gray" onclick="document.querySelectorAll('.pj-cb').forEach(c=>{if(!c.disabled)c.checked=c.dataset.ready==='1'})">Approved + paid only</button>
  <button type="button" class="btn btn-sm btn-gray" onclick="document.querySelectorAll('.pj-cb').forEach(c=>{if(!c.disabled)c.checked=c.dataset.ready!=='1'})">Not approved / not paid only</button>
  <button type="button" class="btn btn-sm btn-gray" onclick="document.querySelectorAll('.pj-cb').forEach(c=>c.checked=false)">Untick all</button>
</div>
<div style="max-height:360px;overflow-y:auto;border:1px solid #e2e8f0;border-radius:10px"><table><tbody>
${list.map(p => `<tr><td style="width:30px"><input type="checkbox" class="pj-cb" name="phones" value="${esc(p.phone)}" data-ready="${p.ready ? 1 : 0}" ${already.has(p.phone) ? "disabled" : "checked"}></td>
  <td><strong>${esc(p.name)}</strong><br><small class="muted">${esc(local(p.phone))}${p.city ? " · " + esc(p.city) : ""}${p.vehicle ? " · " + esc(p.vehicle) : ""}</small></td>
  <td>${pBadges(p)}${already.has(p.phone) ? " " + badge("already sent", "gray") : ""}</td></tr>`).join("") || `<tr><td class="muted" style="padding:16px">Nobody found.</td></tr>`}
</tbody></table></div>`;

  // ── DESK ────────────────────────────────────────────────────────────────────
  router.get("/partner-desk", requireSupplierAdmin, async (req, res) => {
    try {
      const kind = kindOf(req.query.kind);
      const status = ["open", "assigned", "closed", "all"].includes(req.query.status) ? req.query.status : "open";
      const q = String(req.query.q || "").trim();
      const rows = await listJobs({ kind, status: status === "all" ? "" : status, q });
      const tr = rows.map(j => {
        const t = j.targets || [];
        const priced = t.filter(x => x.status === "priced" || x.status === "chosen");
        const best = priced.filter(x => x.price != null).sort((a, b) => a.price - b.price)[0];
        return `<tr>
          <td><a class="btn-link" href="/zq-admin/partner-desk/${j._id}"><strong>${esc(j.ref)}</strong></a><br><small class="muted">${esc(fmtWhen(j.createdAt))}</small></td>
          <td>${esc(j.title)}<br><small class="muted">${esc([j.pickup, j.dropoff].filter(Boolean).join(" → "))}</small></td>
          <td>${t.length} sent · ${priced.length} priced${t.filter(x => x.status === "locked" || x.status === "activating").length ? ` · 🔒 ${t.filter(x => x.status === "locked" || x.status === "activating").length}` : ""}</td>
          <td>${best ? `<strong>${money(best.price)}</strong> <small class="muted">${esc(best.name || "")}</small>` : "-"}</td>
          <td>${j.status === "assigned" ? badge(`✅ ${esc(j.chosen?.name || "Chosen")}`, "green") : j.status === "closed" ? badge("Closed", "gray") : badge("Open", "blue")}</td></tr>`;
      }).join("");
      res.send(layout(KIND[kind].desk, `${nav(kind, kind)}${flash(req)}
<div class="panel">
  <div class="panel-head"><h3>${KIND[kind].icon} ${esc(KIND[kind].desk)} <span class="count">${rows.length}</span></h3>
    <form class="filter-form" method="GET"><input type="hidden" name="kind" value="${kind}">
      <input name="q" value="${esc(q)}" placeholder="Ref, place, partner, phone">
      <select name="status">${[["open", "Open"], ["assigned", "Partner chosen"], ["closed", "Closed"], ["all", "All"]].map(([v, l]) => `<option value="${v}" ${status === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <button>Filter</button></form></div>
  <p class="muted" style="margin-bottom:10px">Send a job to ${kind === "biker" ? "riders" : "truck owners"} - approved or not, paid or not. They get it on WhatsApp with <b>💵 Set Price</b> (template outside 24h). Approved + paid ones type a price; the others get the 🔒 Activate card and you are told who tried. The customer's number stays hidden unless you choose to show it.</p>
  <div style="overflow-x:auto"><table><thead><tr><th>Ref</th><th>Job</th><th>Partners</th><th>Best price</th><th>Status</th></tr></thead>
  <tbody>${tr || `<tr><td colspan="5" class="muted" style="text-align:center;padding:30px">No jobs yet. <a class="btn-link" href="/zq-admin/partner-desk/new?kind=${kind}">Create one</a>, or use "Send to ${KIND[kind].desk}" on the Jobs Desk, Quote Desk, Inbox or Search Logs.</td></tr>`}</tbody></table></div>
</div>`));
    } catch (e) { res.send(layout("Job Desk", `<div class="alert red">Error: ${esc(e.message)}</div>`)); }
  });

  // ── NEW ─────────────────────────────────────────────────────────────────────
  router.get("/partner-desk/new", requireSupplierAdmin, async (req, res) => {
    try {
      const kind = kindOf(req.query.kind);
      const src = String(req.query.src || "");
      const pf = src ? await prefillFrom(src) : { title: "", pickup: "", dropoff: "", details: "", when: "", customerPhone: "", customerName: "", vehicle: "", source: { kind: "manual", id: "" }, jobId: "" };
      const scope = ["all", "ready", "notready"].includes(req.query.scope) ? req.query.scope : "all";
      const list = await listPartners(kind, { scope, city: String(req.query.city || ""), q: String(req.query.pq || "") });
      const qs = (o) => new URLSearchParams({ kind, ...(src ? { src } : {}), ...o }).toString();
      res.send(layout(KIND[kind].desk, `${nav(kind, kind)}${flash(req)}
<div class="panel edit-form">
  <h3>➕ New ${kind === "biker" ? "rider" : "truck"} job ${pf.ref ? `<small class="muted">from ${esc(pf.ref)}</small>` : src ? `<small class="muted">from ${esc(src.split(":")[0])}</small>` : ""}</h3>
  <form method="GET" class="filter-form" style="margin-bottom:10px">
    ${src ? `<input type="hidden" name="src" value="${esc(src)}">` : ""}
    <select name="kind" onchange="this.form.submit()"><option value="truck" ${kind === "truck" ? "selected" : ""}>🚚 Trucks</option><option value="biker" ${kind === "biker" ? "selected" : ""}>🏍️ Bikers</option></select>
    <input name="city" value="${esc(req.query.city || "")}" placeholder="Town (filter partners)">
    <input name="pq" value="${esc(req.query.pq || "")}" placeholder="Partner name / plate">
    <select name="scope">${[["all", "Everyone"], ["ready", "Approved + paid"], ["notready", "Not approved / not paid"]].map(([v, l]) => `<option value="${v}" ${scope === v ? "selected" : ""}>${l}</option>`).join("")}</select>
    <button>Filter partners</button>
  </form>
  <form method="POST" action="/zq-admin/partner-desk/new">
    <input type="hidden" name="kind" value="${kind}"><input type="hidden" name="src" value="${esc(src)}"><input type="hidden" name="jobId" value="${esc(pf.jobId || "")}">
    <div class="form-grid">
      <div class="fg full"><label>Job (one line, partners see this) *</label><input name="title" required value="${esc(pf.title)}" placeholder="${kind === "biker" ? "Parcel, documents · small box" : "Truck hire · 5 tonne · 20 bags of cement"}"></div>
      <div class="fg"><label>From</label><input name="pickup" value="${esc(pf.pickup)}" placeholder="Msasa, Harare"></div>
      <div class="fg"><label>To</label><input name="dropoff" value="${esc(pf.dropoff)}" placeholder="Borrowdale, Harare"></div>
      <div class="fg"><label>When</label><input name="when" value="${esc(pf.when)}" placeholder="Today 2pm / tomorrow morning"></div>
      ${kind === "truck" ? `<div class="fg"><label>Truck size</label><input name="vehicle" value="${esc(pf.vehicle)}" placeholder="5 tonne / 1 tonne bakkie"></div>` : ""}
      <div class="fg"><label>Customer number (admin only)</label><input name="customerPhone" value="${esc(pf.customerPhone ? local(pf.customerPhone) : "")}" placeholder="0771234567"></div>
      <div class="fg"><label>Customer name</label><input name="customerName" value="${esc(pf.customerName)}"></div>
      <div class="fg"><label>Customer number shown to partners?</label><select name="showPhone">${Object.entries(SHOW).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select></div>
    </div>
    <div class="fg full"><label>Details (admin notes - not sent)</label><textarea name="details" rows="3">${esc(pf.details)}</textarea></div>
    <h4 style="margin:14px 0 4px">Send to ${kind === "biker" ? "riders" : "truck owners"} <span class="count">${list.length}</span> <small class="muted"><a href="?${qs({ scope: "all" })}">all</a> · <a href="?${qs({ scope: "ready" })}">approved + paid</a> · <a href="?${qs({ scope: "notready" })}">not approved / not paid</a></small></h4>
    ${picker(list)}
    <div class="form-actions" style="margin-top:12px"><button class="btn btn-green">📤 Create &amp; send</button> <button class="btn btn-gray" name="nosend" value="1">Save without sending</button></div>
  </form>
</div>`));
    } catch (e) { res.send(layout("Job Desk", `<div class="alert red">Error: ${esc(e.message)}</div>`)); }
  });

  router.post("/partner-desk/new", requireSupplierAdmin, async (req, res) => {
    const b = req.body || {};
    const kind = kindOf(b.kind);
    try {
      const [sk, sid] = String(b.src || "").split(/:(.+)/);
      const j = await createJob({ kind, title: b.title, pickup: b.pickup, dropoff: b.dropoff, details: b.details, when: b.when, vehicle: b.vehicle,
        customerPhone: b.customerPhone, customerName: b.customerName, showPhone: b.showPhone, source: { kind: sk || "manual", id: sid || "" }, jobId: b.jobId, by: by(req) });
      const phones = [].concat(b.phones || []).filter(Boolean);
      let msg = `${j.ref} created.`;
      if (!b.nosend && phones.length) {
        const r = await sendJob(j._id, phones, { by: by(req) });
        msg += ` Sent to ${r.sent}${r.failed ? ` (${r.failed} not delivered)` : ""}.`;
      }
      res.redirect(withMsg(`/zq-admin/partner-desk/${j._id}`, "ok", msg));
    } catch (e) { res.redirect(withMsg(`/zq-admin/partner-desk/new?kind=${kind}${b.src ? "&src=" + encodeURIComponent(b.src) : ""}`, "err", e.message)); }
  });

  // ── ONE JOB ─────────────────────────────────────────────────────────────────
  router.get("/partner-desk/:id", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.id)) return res.redirect("/zq-admin/partner-desk");
      const j = await getJob(req.params.id);
      if (!j) return res.redirect(withMsg("/zq-admin/partner-desk", "err", "Job not found"));
      const kind = j.kind;
      const t = (j.targets || []).slice().sort((a, b) => (b.price != null) - (a.price != null) || (a.price ?? 1e9) - (b.price ?? 1e9));
      const already = new Set(t.map(x => x.phone));
      const more = await listPartners(kind, { scope: "all", limit: 300 }).catch(() => []);
      const rows = t.map(x => `<tr>
        <td><input type="checkbox" class="pj-msg" name="phones" value="${esc(x.phone)}" ${x.status === "priced" || x.status === "chosen" || x.status === "pricing" ? "checked" : ""}></td>
        <td><strong>${esc(x.name || local(x.phone))}</strong><br><small class="muted">${esc(local(x.phone))} · <a class="btn-link" href="/zq-admin/inbox/${esc(x.phone)}">💬 chat</a></small></td>
        <td>${x.ready ? badge("🟢 Approved + paid", "green") : badge(`🔒 ${x.why || "not ready"}`, "orange")}</td>
        <td>${badge(...(ST[x.status] || [x.status, "gray"]))}<br><small class="muted">${esc(x.sentVia || "")}${x.error ? " · " + esc(x.error) : ""}</small></td>
        <td>${x.priceText ? `<strong>${x.price != null ? money(x.price) : ""}</strong><div style="font-size:12px;white-space:pre-wrap">${esc(x.priceText)}</div>` : "-"}</td>
        <td>${j.status !== "closed" && x.status !== "chosen" ? `<form method="POST" action="/zq-admin/partner-desk/${j._id}/choose" onsubmit="return confirm('Choose ${esc(String(x.name || "").replace(/['"\\]/g, ""))}? They get the job${j.customerPhone ? " and the customer details" : ""}.')"><input type="hidden" name="phone" value="${esc(x.phone)}"><button class="btn btn-sm btn-green">✅ Choose</button></form>` : ""}</td></tr>`).join("");
      const chat = (j.messages || []).slice(-80).map(m => {
        const out = m.dir === "out", note = m.dir === "note";
        return `<div style="display:flex;justify-content:${out ? "flex-end" : note ? "center" : "flex-start"};margin:5px 0"><div style="max-width:75%;background:${out ? "#dcfce7" : note ? "#fef9c3" : "#fff"};border:1px solid #e2e8f0;border-radius:10px;padding:8px 10px">
          <div style="font-size:11px;color:#64748b">${out ? "↩️ " + esc(m.by || "admin") + " → " : note ? "" : ""}${esc(local(m.phone || ""))} · ${esc(fmtWhen(m.at))}${m.via ? " · " + esc(m.via) : ""}</div>
          <div style="white-space:pre-wrap">${esc(m.text || "")}</div></div></div>`;
      }).join("");
      res.send(layout(`${KIND[kind].desk}: ${j.ref}`, `${nav(kind, kind)}${flash(req)}
<a class="back-link" href="/zq-admin/partner-desk?kind=${kind}">← ${esc(KIND[kind].desk)}</a>
<div class="two-col">
  <div class="panel">
    <div class="panel-head"><h3>${KIND[kind].icon} ${esc(j.ref)} · ${esc(j.title)}</h3>${j.status === "assigned" ? badge(`✅ ${esc(j.chosen?.name || "")}`, "green") : j.status === "closed" ? badge("Closed", "gray") : badge("Open", "blue")}</div>
    <div style="line-height:1.8">📍 ${esc(j.pickup || "-")} → ${esc(j.dropoff || "-")}${j.when ? ` · 📅 ${esc(j.when)}` : ""}${j.vehicle ? ` · 🚚 ${esc(j.vehicle)}` : ""}<br>
    👤 Customer: ${j.customerPhone ? `<a class="btn-link" href="/zq-admin/inbox/${esc(j.customerPhone)}">${esc(local(j.customerPhone))}</a>` : "-"} ${esc(j.customerName || "")} · <b>${esc(SHOW[j.showPhone] || SHOW.none)}</b><br>
    ${j.source?.kind && j.source.kind !== "manual" ? `🔗 From: ${esc(j.source.kind)} ${j.jobId ? `· <a class="btn-link" href="/zq-admin/jobs/${esc(j.jobId)}">Jobs Desk job</a>` : j.source.kind === "qr" ? `· <a class="btn-link" href="/zq-admin/quote-desk/${esc(j.source.id)}">Quote request</a>` : j.source.kind === "inbox" ? `· <a class="btn-link" href="/zq-admin/inbox/${esc(j.source.id)}">Inbox</a>` : ""}<br>` : ""}
    <small class="muted">Created ${esc(fmtWhen(j.createdAt))} by ${esc(j.createdBy || "admin")}</small></div>
    ${j.details ? `<pre style="white-space:pre-wrap;font-family:inherit;background:#f8fafc;padding:10px;border-radius:8px;margin-top:8px">${esc(j.details)}</pre>` : ""}
    <details style="margin-top:10px"><summary style="cursor:pointer;font-weight:600">✏️ Edit · customer number · close</summary>
      <form method="POST" action="/zq-admin/partner-desk/${j._id}/edit" class="edit-form" style="margin-top:8px"><div class="form-grid">
        <div class="fg full"><label>Job</label><input name="title" value="${esc(j.title)}"></div>
        <div class="fg"><label>From</label><input name="pickup" value="${esc(j.pickup)}"></div><div class="fg"><label>To</label><input name="dropoff" value="${esc(j.dropoff)}"></div>
        <div class="fg"><label>When</label><input name="when" value="${esc(j.when)}"></div><div class="fg"><label>Customer number</label><input name="customerPhone" value="${esc(j.customerPhone ? local(j.customerPhone) : "")}"></div>
        <div class="fg"><label>Shown to partners?</label><select name="showPhone">${Object.entries(SHOW).map(([k, v]) => `<option value="${k}" ${j.showPhone === k ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></div>
        <div class="fg"><label>Status</label><select name="status">${[["open", "Open"], ["assigned", "Partner chosen"], ["closed", "Closed"]].map(([v, l]) => `<option value="${v}" ${j.status === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      </div><button class="btn btn-sm btn-blue">Save</button> <small class="muted">The number option applies to cards sent from now on.</small></form>
    </details>
  </div>
  <div class="panel">
    <h3>💬 Chat with partners</h3>
    <div style="background:#f8fafc;border-radius:10px;padding:8px;max-height:360px;overflow-y:auto" id="pjchat">${chat || `<p class="muted">No messages yet.</p>`}</div>
  </div>
</div>
<form method="POST" action="/zq-admin/partner-desk/${j._id}/message" class="panel edit-form">
  <h3>${KIND[kind].icon} Partners <span class="count">${t.length}</span></h3>
  <div style="overflow-x:auto"><table><thead><tr><th><input type="checkbox" onclick="document.querySelectorAll('.pj-msg').forEach(c=>c.checked=this.checked)"></th><th>Partner</th><th>Account</th><th>Status</th><th>Price</th><th></th></tr></thead>
  <tbody>${rows || `<tr><td colspan="6" class="muted" style="text-align:center;padding:16px">Not sent to anyone yet - pick partners below.</td></tr>`}</tbody></table></div>
  <h4 style="margin:14px 0 6px">✍️ Message the ticked partners</h4>
  <div class="fg full"><textarea name="text" rows="2" placeholder="e.g. Can you do it for $70? Pickup at 8am."></textarea></div>
  <div class="form-grid">
    <div class="fg"><label><input type="checkbox" name="price" value="1"> Add 💵 Set Price button</label></div>
    <div class="fg"><label>💳 Ask them to pay (USD, optional)</label><input name="amount" inputmode="decimal" placeholder="e.g. 10"></div>
    <div class="fg"><label>Payment is for</label><input name="payFor" placeholder="e.g. Rider plan / job fee"></div>
  </div>
  <button class="btn btn-blue">📨 Send message</button> <small class="muted">Inside 24h: card with buttons. Outside: zq_job_update_card (📋 View Job · 💬 Reply). Replies come here and to the Inbox.</small>
</form>
<form method="POST" action="/zq-admin/partner-desk/${j._id}/send" class="panel">
  <h3>📤 Send to more ${kind === "biker" ? "riders" : "truck owners"}</h3>
  ${picker(more, already)}
  <div style="margin-top:10px"><button class="btn btn-green">📤 Send job card</button></div>
</form>
<script>var c=document.getElementById("pjchat");if(c)c.scrollTop=c.scrollHeight;</script>`));
    } catch (e) { res.send(layout("Job Desk", `<div class="alert red">Error: ${esc(e.message)}</div>`)); }
  });

  const act = (path, fn) => router.post(`/partner-desk/:id/${path}`, requireSupplierAdmin, async (req, res) => {
    const back = `/zq-admin/partner-desk/${req.params.id}`;
    try { if (!isId(req.params.id)) throw new Error("Bad id"); res.redirect(withMsg(back, "ok", (await fn(req)) || "Done.")); }
    catch (e) { res.redirect(withMsg(back, "err", e.message)); }
  });
  act("send", async (req) => {
    const phones = [].concat(req.body.phones || []).filter(Boolean);
    if (!phones.length) throw new Error("Tick at least one partner.");
    const r = await sendJob(req.params.id, phones, { by: by(req) });
    return `Sent to ${r.sent}${r.failed ? ` · ${r.failed} not delivered` : ""}.`;
  });
  act("message", async (req) => {
    const phones = [].concat(req.body.phones || []).filter(Boolean);
    if (!phones.length) throw new Error("Tick the partners to message.");
    const r = await messagePartners(req.params.id, phones, req.body.text, { price: req.body.price === "1", amount: req.body.amount, payFor: req.body.payFor, by: by(req) });
    const ok = r.filter(x => x.via !== "failed").length;
    return `Message sent to ${ok}/${r.length}.`;
  });
  act("choose", async (req) => {
    const { partner, via } = await choosePartner(req.params.id, req.body.phone, { by: by(req) });
    return `${partner.name} chosen - told via ${via || "-"}.`;
  });
  act("edit", async (req) => { await updateJob(req.params.id, req.body || {}); return "Saved."; });
}

export default registerPartnerJobsAdminRoutes;
