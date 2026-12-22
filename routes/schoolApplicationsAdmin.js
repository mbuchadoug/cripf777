// routes/schoolApplicationsAdmin.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote Admin → 📝 SCHOOL APPLICATIONS  (apply for a school on behalf of a parent)
//
// Registered from routes/supplierAdmin.js (same router, login and layout):
//   import { registerSchoolApplicationsAdminRoutes } from "./schoolApplicationsAdmin.js";
//   registerSchoolApplicationsAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat });
//
//   GET  /zq-admin/school-applications                 all applications (filters)
//   GET  /zq-admin/school-applications/new             form (?school=<id> preselects)
//   POST /zq-admin/school-applications/new             create + alert the school
//   GET  /zq-admin/school-applications/school-info/:id JSON for the form (access, branches)
//   GET  /zq-admin/school-applications/:id             detail + what the school sees
//   POST /zq-admin/school-applications/:id/resend      alert the school again
//   POST /zq-admin/school-applications/:id/status      new | opened | contacted | closed
//   POST /zq-admin/school-applications/:id/open        send THIS one open (forceOpen)
//   POST /zq-admin/school-applications/:id/delete
//   GET  /zq-admin/school-applications/:id/pdf         download the application PDF
//   POST /zq-admin/school-applications/access/:schoolId   auto | locked | unlocked
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";
import SchoolProfile from "../models/schoolProfile.js";
import SchoolOnlineApplication from "../models/schoolOnlineApplication.js";
import {
  createSchoolApplication, notifySchoolOfApplication, schoolAppAccess, suggestLock,
  setSchoolAppAccess, buildApplicationPdf, schoolNotifyPhones, schoolLabel,
  maskName, maskPhone, maskEmail, displayZw, fmtWhen, APP_TEMPLATE, UNLOCK_PRICE
} from "../services/schoolApplicationLeads.js";

const isId = s => /^[a-f0-9]{24}$/i.test(String(s || ""));
const STATUS = {
  new:       ["🆕 Not opened", "yellow"],
  opened:    ["📄 Opened", "blue"],
  contacted: ["✅ Contacted", "green"],
  closed:    ["Closed", "gray"]
};
const CHANNEL = {
  card: "Button card (in 24h window)", template: "Template + View button",
  lead_template: "school_new_lead template (card on next reply)", text: "Plain text", email: "Email", failed: "Failed"
};
function withMsg(url, key, msg) { return url + (url.includes("?") ? "&" : "?") + key + "=" + encodeURIComponent(msg); }
function backTo(req, fallback) {
  const ref = String(req.get("referer") || "");
  return /\/zq-admin\//.test(ref) ? ref.replace(/[?&](ok|err)=[^&]*/g, "") : fallback;
}

export function registerSchoolApplicationsAdminRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat }) {
  const msgBox = req =>
    (req.query.ok ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">✅ ${esc(req.query.ok)}</div>` : "") +
    (req.query.err ? `<div style="background:#fee2e2;color:#991b1b;padding:12px 14px;border-radius:8px;margin-bottom:14px">⚠️ ${esc(req.query.err)}</div>` : "");

  const accessBadge = acc => acc.unlocked
    ? badge(`🔓 ${acc.label}`, "green")
    : badge(`🔒 ${acc.label}`, "orange");

  // ── LIST ──────────────────────────────────────────────────────────────────
  router.get("/school-applications", requireSupplierAdmin, async (req, res) => {
    try {
      const { school = "", status = "", q = "", hot = "" } = req.query;
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = 40;
      const f = {};
      if (isId(school)) f.schoolId = new mongoose.Types.ObjectId(school);
      if (STATUS[status]) f.status = status;
      if (hot === "1") { f.lockedHits = { $gt: 0 }; f.status = "new"; }
      if (q) {
        const rx = { $regex: String(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
        f.$or = [{ schoolName: rx }, { studentName: rx }, { parentName: rx }, { parentPhone: rx }, { ref: rx }];
      }
      const [rows, total, cAll, cNew, cLocked, cHot, cOpened] = await Promise.all([
        SchoolOnlineApplication.find(f).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
        SchoolOnlineApplication.countDocuments(f),
        SchoolOnlineApplication.countDocuments({}),
        SchoolOnlineApplication.countDocuments({ status: "new" }),
        SchoolOnlineApplication.countDocuments({ status: "new", lockedAtSend: true }),
        SchoolOnlineApplication.countDocuments({ status: "new", lockedHits: { $gt: 0 } }),
        SchoolOnlineApplication.countDocuments({ status: { $in: ["opened", "contacted"] } })
      ]);
      const schoolIds = [...new Set(rows.map(r => String(r.schoolId)))];
      const schools = await SchoolProfile.find({ _id: { $in: schoolIds } }).lean();
      const sMap = Object.fromEntries(schools.map(s => [String(s._id), s]));
      const accMap = {};
      for (const s of schools) accMap[String(s._id)] = await schoolAppAccess(s);

      const filterSchool = isId(school) ? (sMap[school] || await SchoolProfile.findById(school).lean()) : null;

      const trs = rows.map(r => {
        const s = sMap[String(r.schoolId)];
        const acc = s ? accMap[String(s._id)] : null;
        const open = r.forceOpen || acc?.unlocked;
        const st = STATUS[r.status] || [r.status, "gray"];
        const sent = (r.notifyLog || []).filter(l => l.ok && l.channel !== "email").length;
        return `<tr>
          <td><a href="/zq-admin/school-applications/${r._id}"><strong>${esc(r.ref)}</strong></a><br><span style="font-size:11px;color:var(--muted)">${esc(fmtWhen(r.createdAt))}</span></td>
          <td>${s ? `<a href="/zq-admin/schools/${s._id}">${esc(schoolLabel(s, r))}</a>` : esc(r.schoolName)}<br>${acc ? (open ? badge("🔓 opens in full", "green") : badge("🔒 preview + unlock", "orange")) : ""}</td>
          <td><strong>${esc(r.studentName)}</strong><br><span style="font-size:12px;color:var(--muted)">${esc(r.grade || "-")}${r.intakeYear ? " · " + esc(r.intakeYear) : ""}</span></td>
          <td>${esc(r.parentName || "-")}<br><span style="font-size:12px">${esc(displayZw(r.parentPhone) || "-")}</span></td>
          <td>${badge(st[0], st[1])}${r.lockedHits ? `<br><span style="font-size:12px;color:#c2410c;font-weight:600">🔥 tried to open ${r.lockedHits}×</span>` : ""}</td>
          <td style="font-size:12px">${sent ? `📲 ${sent} number${sent === 1 ? "" : "s"}` : `<span style="color:#dc2626">not delivered</span>`}${r.openCount ? `<br>👁 opened ${r.openCount}×` : ""}</td>
          <td style="white-space:nowrap">
            <a class="btn btn-sm btn-blue" href="/zq-admin/school-applications/${r._id}">View</a>
            <a class="btn btn-sm btn-gray" href="/zq-admin/school-applications/${r._id}/pdf">PDF</a>
          </td>
        </tr>`;
      }).join("");

      const pages = Math.max(1, Math.ceil(total / limit));
      const qs = p => "?" + new URLSearchParams({ ...req.query, page: String(p) }).toString();

      res.send(layout("School Applications", `
        ${msgBox(req)}
        <div class="panel-head" style="margin-bottom:12px">
          <h2 style="margin:0">📝 School Applications${filterSchool ? ` - ${esc(filterSchool.schoolName)}` : ""}</h2>
          <a href="/zq-admin/school-applications/new${filterSchool ? `?school=${filterSchool._id}` : ""}" class="btn btn-green">➕ New Application</a>
        </div>
        <p style="color:var(--muted);font-size:13px;margin:-4px 0 14px">Apply for a school on behalf of a parent. The school is alerted on WhatsApp with a <strong>View Application</strong> button. Fully activated schools open it in full; trial / unpaid schools see a masked preview and can unlock with EcoCash ($${UNLOCK_PRICE}/year).</p>
        <div class="stats-grid">
          ${stat(cAll, "All applications")}
          ${stat(cNew, "Not opened yet", "orange")}
          ${stat(cLocked, "Waiting behind unlock", "orange")}
          ${stat(`<a href="?hot=1" style="color:inherit">${cHot}</a>`, "🔥 School tried to open", "red")}
          ${stat(cOpened, "Opened by school", "green")}
        </div>
        <form method="GET" style="display:flex;gap:8px;flex-wrap:wrap;margin:14px 0">
          ${isId(school) ? `<input type="hidden" name="school" value="${esc(school)}">` : ""}
          <input name="q" value="${esc(q)}" placeholder="Search school, student, parent, phone, ref" style="flex:1;min-width:220px;padding:8px 10px;border:1px solid var(--border);border-radius:6px">
          <select name="status" style="padding:8px;border:1px solid var(--border);border-radius:6px">
            <option value="">All statuses</option>
            ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${status === k ? "selected" : ""}>${v[0]}</option>`).join("")}
          </select>
          <button class="btn btn-blue">Filter</button>
          ${(q || status || hot || isId(school)) ? `<a href="/zq-admin/school-applications" class="btn btn-gray">Clear</a>` : ""}
        </form>
        <div class="panel" style="padding:0;overflow-x:auto">
          ${rows.length ? `<table>
            <thead><tr><th>Ref</th><th>School</th><th>Student</th><th>Parent</th><th>Status</th><th>Delivery</th><th></th></tr></thead>
            <tbody>${trs}</tbody></table>`
          : `<p style="padding:24px;color:var(--muted)">No applications yet. <a href="/zq-admin/school-applications/new">Create the first one →</a></p>`}
        </div>
        ${pages > 1 ? `<div style="margin-top:12px;display:flex;gap:6px">${page > 1 ? `<a class="btn btn-sm btn-gray" href="${qs(page - 1)}">← Prev</a>` : ""}<span style="padding:6px">Page ${page} of ${pages}</span>${page < pages ? `<a class="btn btn-sm btn-gray" href="${qs(page + 1)}">Next →</a>` : ""}</div>` : ""}
      `));
    } catch (e) {
      console.error("[SCHOOL APPS ADMIN] list:", e);
      res.status(500).send(layout("School Applications", `<div class="panel">Error: ${esc(e.message)}</div>`));
    }
  });

  // ── JSON for the form ─────────────────────────────────────────────────────
  router.get("/school-applications/school-info/:id", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.id)) return res.status(400).json({ error: "bad id" });
      const s = await SchoolProfile.findById(req.params.id).lean();
      if (!s) return res.status(404).json({ error: "not found" });
      const acc = await schoolAppAccess(s);
      res.json({
        id: String(s._id), name: s.schoolName, active: !!s.active,
        ends: s.subscriptionEndsAt ? fmtWhen(s.subscriptionEndsAt) : "",
        access: acc, suggestLock: await suggestLock(s),
        phones: schoolNotifyPhones(s).map(displayZw),
        branches: (s.branches || []).filter(b => b && b.name && b.active !== false).map(b => ({ id: String(b.id), name: b.name })),
        grades: Array.isArray(s.applicationForm?.gradeOptions) ? s.applicationForm.gradeOptions : [],
        intake: s.applicationForm?.intakeYear || ""
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── NEW (form) ────────────────────────────────────────────────────────────
  router.get("/school-applications/new", requireSupplierAdmin, async (req, res) => {
    try {
      const schools = await SchoolProfile.find({}, { schoolName: 1, city: 1, suburb: 1, active: 1, applicationsAccess: 1 })
        .sort({ schoolName: 1 }).lean();
      const pre = isId(req.query.school) ? String(req.query.school) : "";
      const opt = s => `<option value="${s._id}" ${pre === String(s._id) ? "selected" : ""}>${esc(s.schoolName)}${s.city ? " - " + esc([s.suburb, s.city].filter(Boolean).join(", ")) : ""}${s.active ? "" : " (not active)"}${s.applicationsAccess === "locked" ? " 🔒 trial" : ""}</option>`;
      const inp = (name, label, ph = "", extra = "") =>
        `<div class="fg"><label>${label}</label><input name="${name}" placeholder="${esc(ph)}" ${extra} /></div>`;

      res.send(layout("New Application", `
        <a href="/zq-admin/school-applications" class="back-link">← Back to Applications</a>
        ${msgBox(req)}
        <div class="panel" style="max-width:860px">
          <h3>📝 New application on behalf of a parent</h3>
          <p style="color:var(--muted);font-size:13px;margin:-4px 0 16px">The school gets a WhatsApp alert with a <strong>View Application</strong> button straight away.</p>
          <form method="POST" action="/zq-admin/school-applications/new" class="edit-form" id="appForm">
            <div class="form-grid">
              <div class="fg full">
                <label>School *</label>
                <input id="schoolFilter" placeholder="Type to filter schools…" style="margin-bottom:6px" autocomplete="off" />
                <select name="schoolId" id="schoolSel" required size="6" style="width:100%">
                  ${schools.map(opt).join("")}
                </select>
              </div>
              <div class="fg full" id="schoolInfo" style="display:none;background:#f8fafc;border:1px solid var(--border);border-radius:8px;padding:12px;font-size:13px"></div>
              <div class="fg" id="branchWrap" style="display:none">
                <label>Branch / campus</label>
                <select name="branchId" id="branchSel"><option value="">Main school</option></select>
              </div>
            </div>

            <h4 style="margin:18px 0 8px">👤 Student</h4>
            <div class="form-grid">
              ${inp("studentName", "Student full name *", "e.g. Tatenda Moyo", "required minlength=2")}
              <div class="fg"><label>Grade / form applying for</label><input name="grade" id="gradeInp" list="gradeList" placeholder="e.g. Form 1" /><datalist id="gradeList"></datalist></div>
              ${inp("intakeYear", "Intake", "e.g. 2027 / Term 1 2027", 'id="intakeInp"')}
              ${inp("dob", "Date of birth", "e.g. 12 March 2014")}
              <div class="fg"><label>Gender</label><select name="gender"><option value="">-</option><option>Male</option><option>Female</option></select></div>
              <div class="fg"><label>Day / boarding</label><select name="boarding"><option value="">-</option><option value="Day">Day</option><option value="Boarding">Boarding</option></select></div>
              ${inp("currentSchool", "Current school", "optional")}
            </div>

            <h4 style="margin:18px 0 8px">👪 Parent / guardian</h4>
            <div class="form-grid">
              ${inp("parentName", "Parent / guardian name", "e.g. Rudo Moyo")}
              <div class="fg"><label>Relationship</label><select name="relationship"><option value="">-</option><option>Mother</option><option>Father</option><option>Guardian</option><option>Grandparent</option><option>Sibling</option><option>Other</option></select></div>
              ${inp("parentPhone", "Parent phone / WhatsApp *", "0771234567", 'required pattern="[0-9+ ]{9,16}"')}
              ${inp("parentEmail", "Parent email", "optional", 'type="email"')}
              <div class="fg full"><label>Address / area</label><input name="address" placeholder="optional" /></div>
              <div class="fg full"><label>Notes for the school</label><textarea name="notes" rows="3" maxlength="900" placeholder="e.g. Wants a boarding place, sibling already at the school, prefers a call after 5pm"></textarea></div>
            </div>

            <h4 style="margin:18px 0 8px">🔐 How the school receives it</h4>
            <div class="fg full" style="display:grid;gap:8px">
              <label style="font-weight:400"><input type="radio" name="lock" value="lock" id="lockLock"> <strong>Trial - lock behind activation</strong> (school sees a masked preview; parent name, number, details and PDF open after the $${UNLOCK_PRICE}/year EcoCash activation)</label>
              <label style="font-weight:400"><input type="radio" name="lock" value="auto" id="lockAuto"> <strong>Follow the school's status</strong> (opens in full if they're fully activated, preview if not)</label>
              <label style="font-weight:400"><input type="radio" name="lock" value="open" id="lockOpen"> <strong>Send this one open</strong> (full details even on trial - a free sample, the school stays locked for the next ones)</label>
            </div>
            <div class="fg full" style="margin-top:10px">
              <label style="font-weight:400"><input type="checkbox" name="notify" value="1" checked> Alert the school on WhatsApp now</label><br>
              <label style="font-weight:400"><input type="checkbox" name="confirmParent" value="1"> Send the parent a WhatsApp confirmation (only delivers if they messaged ZimQuote in the last 24h)</label>
            </div>
            <div class="form-actions" style="margin-top:16px">
              <button type="submit" class="btn btn-green">📨 Create &amp; alert school</button>
              <a href="/zq-admin/school-applications" class="btn btn-gray">Cancel</a>
            </div>
          </form>
        </div>
        <script>
        (function(){
          var sel = document.getElementById('schoolSel'), filt = document.getElementById('schoolFilter');
          var info = document.getElementById('schoolInfo'), bw = document.getElementById('branchWrap'), bs = document.getElementById('branchSel');
          var gl = document.getElementById('gradeList'), intake = document.getElementById('intakeInp');
          function h(s){ return String(s == null ? '' : s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
          filt.addEventListener('input', function(){
            var q = filt.value.toLowerCase();
            Array.prototype.forEach.call(sel.options, function(o){ o.hidden = q && o.text.toLowerCase().indexOf(q) < 0; });
          });
          function load(){
            if (!sel.value) return;
            fetch('/zq-admin/school-applications/school-info/' + sel.value, { credentials: 'same-origin' })
              .then(function(r){ return r.json(); }).then(function(d){
                if (d.error) return;
                var acc = d.access || {};
                info.style.display = 'block';
                info.innerHTML = '<strong>' + h(d.name) + '</strong> · ' + (d.active ? '🟢 active' : '🔴 not active') +
                  (d.ends ? ' · ends ' + h(d.ends) : '') + '<br>Applications: ' + (acc.unlocked ? '🔓 ' : '🔒 ') + h(acc.label) +
                  '<br>Alert goes to: ' + (d.phones.length ? h(d.phones.join(', ')) : '<span style="color:#dc2626">no WhatsApp number on file</span>');
                bs.innerHTML = '<option value="">Main school</option>' + d.branches.map(function(b){ return '<option value="' + h(b.id) + '">' + h(b.name) + '</option>'; }).join('');
                bw.style.display = d.branches.length ? 'block' : 'none';
                gl.innerHTML = (d.grades || []).map(function(g){ return '<option value="' + h(g) + '">'; }).join('');
                if (d.intake && !intake.value) intake.value = d.intake;
                document.getElementById(d.suggestLock ? 'lockLock' : 'lockAuto').checked = true;
              }).catch(function(){});
          }
          sel.addEventListener('change', load);
          if (sel.value) load(); else document.getElementById('lockAuto').checked = true;
        })();
        </script>
      `));
    } catch (e) {
      console.error("[SCHOOL APPS ADMIN] new form:", e);
      res.status(500).send(layout("New Application", `<div class="panel">Error: ${esc(e.message)}</div>`));
    }
  });

  // ── NEW (create) ──────────────────────────────────────────────────────────
  router.post("/school-applications/new", requireSupplierAdmin, async (req, res) => {
    const b = req.body || {};
    try {
      const lockChoice = String(b.lock || "auto");
      const { lead, notify, access } = await createSchoolApplication({
        schoolId: b.schoolId, branchId: b.branchId,
        studentName: b.studentName, grade: b.grade, intakeYear: b.intakeYear, dob: b.dob, gender: b.gender,
        boarding: b.boarding, currentSchool: b.currentSchool,
        parentName: b.parentName, relationship: b.relationship, parentPhone: b.parentPhone,
        parentEmail: b.parentEmail, address: b.address, notes: b.notes,
        source: "admin_web", createdBy: "admin"
      }, {
        lock: lockChoice === "lock",
        forceOpen: lockChoice === "open",
        notify: b.notify === "1",
        confirmParent: b.confirmParent === "1"
      });
      const sentN = (notify.sent || []).length, failN = (notify.failed || []).length;
      const msg = b.notify === "1"
        ? `${lead.ref} created - school alerted on ${sentN} number${sentN === 1 ? "" : "s"}${failN ? `, ${failN} failed` : ""}. ` +
          (access.unlocked ? "It opens in full for them." : "They see a preview and can unlock with EcoCash.") +
          (notify.parent ? ` Parent confirmation: ${notify.parent}.` : "")
        : `${lead.ref} created (school not alerted yet - use Resend).`;
      res.redirect(withMsg(`/zq-admin/school-applications/${lead._id}`, failN && !sentN ? "err" : "ok", msg));
    } catch (e) {
      console.error("[SCHOOL APPS ADMIN] create:", e.message);
      res.redirect(withMsg(`/zq-admin/school-applications/new${isId(b.schoolId) ? `?school=${b.schoolId}` : ""}`, "err", e.message));
    }
  });

  // ── ACCESS for a school ───────────────────────────────────────────────────
  router.post("/school-applications/access/:schoolId", requireSupplierAdmin, async (req, res) => {
    const back = backTo(req, `/zq-admin/schools/${req.params.schoolId}`);
    try {
      if (!isId(req.params.schoolId)) throw new Error("Bad school id");
      const m = await setSchoolAppAccess(req.params.schoolId, String(req.body.mode || "auto"));
      const label = { auto: "follow the school's activation", locked: "trial - preview + EcoCash unlock", unlocked: "always open" }[m];
      res.redirect(withMsg(back, "ok", `Applications access set to: ${label}.`));
    } catch (e) { res.redirect(withMsg(back, "err", e.message)); }
  });

  // ── DETAIL ────────────────────────────────────────────────────────────────
  router.get("/school-applications/:id", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.id)) return res.redirect("/zq-admin/school-applications");
      const r = await SchoolOnlineApplication.findById(req.params.id).lean();
      if (!r) return res.redirect(withMsg("/zq-admin/school-applications", "err", "Application not found"));
      const s = await SchoolProfile.findById(r.schoolId).lean();
      const acc = s ? await schoolAppAccess(s) : { unlocked: false, label: "School missing", mode: "auto" };
      const open = r.forceOpen || acc.unlocked;
      const st = STATUS[r.status] || [r.status, "gray"];
      const row = (k, v) => v ? `<dt>${k}</dt><dd>${esc(v)}</dd>` : "";

      const preview = open
        ? `<p style="font-size:13px;color:#166534;margin:0 0 8px">🔓 Opens in full: student and parent details, the parent's number with a WhatsApp link, and the PDF.</p>`
        : `<p style="font-size:13px;color:#9a3412;margin:0 0 8px">🔒 The school sees this masked preview with a <strong>🔓 Open with EcoCash</strong> button ($${UNLOCK_PRICE}/year):</p>
           <pre style="white-space:pre-wrap;background:#0b141a;color:#e9edef;padding:14px;border-radius:10px;font-size:12.5px;line-height:1.5;margin:0">🔒 Application preview · ${esc(r.ref)}
🏫 ${esc(s ? schoolLabel(s, r) : r.schoolName)}
🎓 ${esc([r.grade, r.intakeYear ? r.intakeYear + " intake" : ""].filter(Boolean).join(" · ") || "Not stated")}
👤 Student: ${esc(maskName(r.studentName))}${r.parentName ? `\n👪 Parent: ${esc(maskName(r.parentName))}` : ""}${r.parentPhone ? `\n📞 Contact: ${esc(maskPhone(r.parentPhone))}` : ""}${r.parentEmail ? `\n✉️ Email: ${esc(maskEmail(r.parentEmail))}` : ""}
📅 Received: ${esc(fmtWhen(r.createdAt))}</pre>`;

      const logRows = (r.notifyLog || []).slice().reverse().map(l => `<tr>
          <td style="font-size:12px">${esc(fmtWhen(l.at))}</td>
          <td>${esc(l.channel === "email" ? l.phone : displayZw(l.phone))}</td>
          <td>${l.ok ? badge(CHANNEL[l.channel] || l.channel, "green") : badge("Failed", "red")}</td>
          <td style="font-size:11px;color:#b91c1c;max-width:320px;word-break:break-word">${esc(l.error || "")}</td></tr>`).join("");

      res.send(layout(`School Applications: ${r.ref}`, `
        <a href="/zq-admin/school-applications" class="back-link">← Back to Applications</a>
        ${msgBox(req)}
        <div class="two-col">
          <div class="panel">
            <div class="panel-head"><h3>📄 ${esc(r.ref)} · ${esc(r.studentName)}</h3>${badge(st[0], st[1])}</div>
            <dl class="detail-list">
              <dt>School</dt><dd>${s ? `<a href="/zq-admin/schools/${s._id}">${esc(schoolLabel(s, r))}</a>` : esc(r.schoolName)}</dd>
              ${row("Grade", r.grade)}${row("Intake", r.intakeYear)}${row("Date of birth", r.dob)}${row("Gender", r.gender)}
              ${row("Day / boarding", r.boarding)}${row("Current school", r.currentSchool)}
              ${row("Parent", r.parentName ? r.parentName + (r.relationship ? ` (${r.relationship})` : "") : "")}
              ${row("Phone", displayZw(r.parentPhone))}${row("Email", r.parentEmail)}${row("Address", r.address)}${row("Notes", r.notes)}
              <dt>Created</dt><dd>${esc(fmtWhen(r.createdAt))} · ${esc(r.source)}</dd>
              <dt>School opened</dt><dd>${r.firstOpenedAt ? esc(fmtWhen(r.firstOpenedAt)) + ` · ${r.openCount}×` : "Not yet"}</dd>
              <dt>Tried while locked</dt><dd>${r.lockedHits ? `<strong style="color:#c2410c">🔥 ${r.lockedHits}×</strong> · last ${esc(fmtWhen(r.lastLockedHitAt))} - good time to follow up` : "-"}</dd>
            </dl>
            <div class="action-row" style="margin-top:12px">
              <form method="POST" action="/zq-admin/school-applications/${r._id}/resend" style="display:inline"><button class="btn btn-blue">🔔 Resend alert</button></form>
              <a class="btn btn-gray" href="/zq-admin/school-applications/${r._id}/pdf">⬇ PDF</a>
              ${!open ? `<form method="POST" action="/zq-admin/school-applications/${r._id}/open" style="display:inline" onsubmit="return confirm('Send THIS application open (full details) even though the school is locked?')"><button class="btn btn-green">🎁 Send this one open</button></form>` : ""}
              <form method="POST" action="/zq-admin/school-applications/${r._id}/status" style="display:inline">
                <select name="status" style="padding:7px;border:1px solid var(--border);border-radius:6px">
                  ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${r.status === k ? "selected" : ""}>${v[0]}</option>`).join("")}
                </select>
                <button class="btn btn-gray">Set status</button>
              </form>
              <form method="POST" action="/zq-admin/school-applications/${r._id}/delete" style="display:inline" onsubmit="return confirm('Delete this application for good?')"><button class="btn" style="background:#fef2f2;color:#dc2626;border:1px solid #fecaca">Delete</button></form>
            </div>
          </div>
          <div class="panel">
            <div class="panel-head"><h3>👁 What the school sees</h3>${s ? accessBadge(acc) : ""}</div>
            ${preview}
            ${s ? `<form method="POST" action="/zq-admin/school-applications/access/${s._id}" style="display:flex;gap:8px;align-items:center;margin-top:14px;flex-wrap:wrap">
              <label style="font-size:13px">School access:</label>
              <select name="mode" style="padding:7px;border:1px solid var(--border);border-radius:6px">
                <option value="auto" ${acc.mode === "auto" ? "selected" : ""}>Follow activation (default)</option>
                <option value="locked" ${acc.mode === "locked" ? "selected" : ""}>Trial - preview + EcoCash unlock</option>
                <option value="unlocked" ${acc.mode === "unlocked" ? "selected" : ""}>Always open</option>
              </select>
              <button class="btn btn-sm btn-blue">Save</button>
            </form>
            <p style="font-size:12px;color:var(--muted);margin-top:8px">Trial unlocks by itself once the school pays $${UNLOCK_PRICE}/year by EcoCash (or you record a paid Manual Activation). They are then told their waiting applications are open.</p>` : ""}
            <h4 style="margin:18px 0 6px">📲 Alerts sent</h4>
            ${logRows ? `<table><thead><tr><th>When</th><th>To</th><th>How</th><th></th></tr></thead><tbody>${logRows}</tbody></table>` : `<p style="color:var(--muted);font-size:13px">Not alerted yet.</p>`}
            <p style="font-size:11px;color:var(--muted);margin-top:8px">Template in use: <code>${esc(APP_TEMPLATE)}</code> (set ZQ_SCHOOL_APP_TEMPLATE in .env). Until it is approved, the approved <code>school_new_lead</code> template is used and the View button card arrives on the school's next message.</p>
          </div>
        </div>
      `));
    } catch (e) {
      console.error("[SCHOOL APPS ADMIN] detail:", e);
      res.status(500).send(layout("School Applications", `<div class="panel">Error: ${esc(e.message)}</div>`));
    }
  });

  router.post("/school-applications/:id/resend", requireSupplierAdmin, async (req, res) => {
    const url = `/zq-admin/school-applications/${req.params.id}`;
    try {
      if (!isId(req.params.id)) throw new Error("Bad id");
      const r = await notifySchoolOfApplication(req.params.id);
      const n = (r.sent || []).length, f = (r.failed || []).length;
      if (!n && !f) return res.redirect(withMsg(url, "err", "The school has no WhatsApp number on file."));
      res.redirect(withMsg(url, n ? "ok" : "err", `Alert sent to ${n} number${n === 1 ? "" : "s"}${f ? `, ${f} failed` : ""}.`));
    } catch (e) { res.redirect(withMsg(url, "err", e.message)); }
  });

  router.post("/school-applications/:id/open", requireSupplierAdmin, async (req, res) => {
    const url = `/zq-admin/school-applications/${req.params.id}`;
    try {
      if (!isId(req.params.id)) throw new Error("Bad id");
      await SchoolOnlineApplication.updateOne({ _id: req.params.id }, { $set: { forceOpen: true } });
      res.redirect(withMsg(url, "ok", "This application now opens in full for the school. Use Resend to alert them again."));
    } catch (e) { res.redirect(withMsg(url, "err", e.message)); }
  });

  router.post("/school-applications/:id/status", requireSupplierAdmin, async (req, res) => {
    const url = `/zq-admin/school-applications/${req.params.id}`;
    try {
      const st = String(req.body.status || "");
      if (!isId(req.params.id) || !STATUS[st]) throw new Error("Bad status");
      await SchoolOnlineApplication.updateOne({ _id: req.params.id },
        { $set: { status: st, ...(st === "contacted" ? { contactedAt: new Date() } : {}) } });
      res.redirect(withMsg(url, "ok", `Status set to ${STATUS[st][0]}.`));
    } catch (e) { res.redirect(withMsg(url, "err", e.message)); }
  });

  router.post("/school-applications/:id/delete", requireSupplierAdmin, async (req, res) => {
    try {
      if (isId(req.params.id)) await SchoolOnlineApplication.deleteOne({ _id: req.params.id });
      res.redirect(withMsg("/zq-admin/school-applications", "ok", "Application deleted."));
    } catch (e) { res.redirect(withMsg("/zq-admin/school-applications", "err", e.message)); }
  });

  router.get("/school-applications/:id/pdf", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.id)) return res.status(400).send("Bad id");
      const r = await SchoolOnlineApplication.findById(req.params.id).lean();
      if (!r) return res.status(404).send("Not found");
      const s = await SchoolProfile.findById(r.schoolId).lean();
      const buf = await buildApplicationPdf(r, s || { schoolName: r.schoolName });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="Application-${r.ref}.pdf"`);
      res.send(buf);
    } catch (e) {
      console.error("[SCHOOL APPS ADMIN] pdf:", e);
      res.status(500).send("Could not build the PDF: " + esc(e.message));
    }
  });
}

/** Small panel for the school profile page (routes/schoolAdmin.js). Never throws. */
export async function schoolApplicationsPanel(school, esc) {
  try {
    const acc = await schoolAppAccess(school);
    const [total, fresh, hot] = await Promise.all([
      SchoolOnlineApplication.countDocuments({ schoolId: school._id }),
      SchoolOnlineApplication.countDocuments({ schoolId: school._id, status: "new" }),
      SchoolOnlineApplication.countDocuments({ schoolId: school._id, status: "new", lockedHits: { $gt: 0 } })
    ]);
    return `
        <div class="panel" style="border-left:4px solid #0f766e">
          <div class="panel-head" style="margin-bottom:4px"><h3>📝 Online Applications</h3>
            <a href="/zq-admin/school-applications/new?school=${school._id}" class="btn btn-sm btn-green">➕ Add application</a></div>
          <p style="font-size:13px;margin:4px 0 6px"><strong>${total}</strong> total · <strong>${fresh}</strong> not opened${hot ? ` · <span style="color:#c2410c;font-weight:600">🔥 tried to open ${hot}</span>` : ""}
            · <a href="/zq-admin/school-applications?school=${school._id}">view all →</a></p>
          <p style="font-size:13px;margin:0 0 8px">Access: <strong>${acc.unlocked ? "🔓" : "🔒"} ${esc(acc.label)}</strong></p>
          <form method="POST" action="/zq-admin/school-applications/access/${school._id}" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <select name="mode" style="padding:6px;border:1px solid var(--border);border-radius:6px;font-size:13px">
              <option value="auto" ${acc.mode === "auto" ? "selected" : ""}>Follow activation (default)</option>
              <option value="locked" ${acc.mode === "locked" ? "selected" : ""}>Trial - preview + EcoCash unlock</option>
              <option value="unlocked" ${acc.mode === "unlocked" ? "selected" : ""}>Always open</option>
            </select>
            <button class="btn btn-sm btn-blue">Save</button>
          </form>
        </div>`;
  } catch (e) {
    return "";
  }
}
