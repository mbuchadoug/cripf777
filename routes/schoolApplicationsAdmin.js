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
//   GET  /zq-admin/school-trials                       🧪 trial schools + start a trial
//   POST /zq-admin/school-trials/:schoolId/start|extend|end
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";
import SchoolProfile from "../models/schoolProfile.js";
import SchoolOnlineApplication from "../models/schoolOnlineApplication.js";
import {
  createSchoolApplication, notifySchoolOfApplication, schoolAppAccess, suggestLock,
  setSchoolAppAccess, buildApplicationPdf, schoolNotifyPhones, schoolLabel,
  maskName, maskPhone, maskEmail, displayZw, fmtWhen, APP_TEMPLATE, ENQ_TEMPLATE, UNLOCK_PRICE,
  startSchoolTrial, extendSchoolTrial, endSchoolTrial, isTrialSchool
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
      const { school = "", status = "", q = "", hot = "", kind = "" } = req.query;
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = 40;
      const f = {};
      if (isId(school)) f.schoolId = new mongoose.Types.ObjectId(school);
      if (STATUS[status]) f.status = status;
      if (kind === "enquiry") f.kind = "enquiry";
      else if (kind === "application") f.kind = { $ne: "enquiry" };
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
          <td>${r.kind === "enquiry" ? "💬" : "📄"} <a href="/zq-admin/school-applications/${r._id}"><strong>${esc(r.ref)}</strong></a><br><span style="font-size:11px;color:var(--muted)">${esc(fmtWhen(r.createdAt))} · ${esc(r.source)}</span></td>
          <td>${s ? `<a href="/zq-admin/schools/${s._id}">${esc(schoolLabel(s, r))}</a>` : esc(r.schoolName)}<br>${acc ? (open ? badge("🔓 opens in full", "green") : badge("🔒 preview + unlock", "orange")) : ""}</td>
          <td>${r.kind === "enquiry"
              ? `<span style="font-size:12px">${esc((r.message || "").slice(0, 90))}${(r.message || "").length > 90 ? "…" : ""}</span><br><span style="font-size:11px;color:var(--muted)">${esc(r.enquiryType || "message")}${r.grade ? " · " + esc(r.grade) : ""}</span>`
              : `<strong>${esc(r.studentName)}</strong><br><span style="font-size:12px;color:var(--muted)">${esc(r.grade || "-")}${r.intakeYear ? " · " + esc(r.intakeYear) : ""}</span>`}</td>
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
          <h2 style="margin:0">📝 Applications &amp; Enquiries${filterSchool ? ` - ${esc(filterSchool.schoolName)}` : ""}</h2>
          <span style="display:flex;gap:8px">
            <a href="/zq-admin/school-applications/new${filterSchool ? `?school=${filterSchool._id}` : ""}" class="btn btn-green">➕ New Application</a>
            <a href="/zq-admin/school-applications/new?kind=enquiry${filterSchool ? `&school=${filterSchool._id}` : ""}" class="btn btn-blue">💬 New Enquiry</a>
            <a href="/zq-admin/school-trials" class="btn btn-gray">🧪 Trials</a>
          </span>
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
          <select name="kind" style="padding:8px;border:1px solid var(--border);border-radius:6px">
            <option value="">Applications &amp; enquiries</option>
            <option value="application" ${kind === "application" ? "selected" : ""}>📄 Applications</option>
            <option value="enquiry" ${kind === "enquiry" ? "selected" : ""}>💬 Enquiries</option>
          </select>
          <select name="status" style="padding:8px;border:1px solid var(--border);border-radius:6px">
            <option value="">All statuses</option>
            ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${status === k ? "selected" : ""}>${v[0]}</option>`).join("")}
          </select>
          <button class="btn btn-blue">Filter</button>
          ${(q || status || hot || kind || isId(school)) ? `<a href="/zq-admin/school-applications" class="btn btn-gray">Clear</a>` : ""}
        </form>
        <div class="panel" style="padding:0;overflow-x:auto">
          ${rows.length ? `<table>
            <thead><tr><th>Ref</th><th>School</th><th>Student / enquiry</th><th>Parent</th><th>Status</th><th>Delivery</th><th></th></tr></thead>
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
      const kindQ = req.query.kind === "enquiry" ? "enquiry" : "application";
      const opt = s => `<option value="${s._id}" ${pre === String(s._id) ? "selected" : ""}>${esc(s.schoolName)}${s.city ? " - " + esc([s.suburb, s.city].filter(Boolean).join(", ")) : ""}${s.active ? "" : " (not active)"}${s.applicationsAccess === "locked" ? " 🔒 trial" : ""}</option>`;
      const inp = (name, label, ph = "", extra = "") =>
        `<div class="fg"><label>${label}</label><input name="${name}" placeholder="${esc(ph)}" ${extra} /></div>`;

      res.send(layout("New Application", `
        <a href="/zq-admin/school-applications" class="back-link">← Back to Applications</a>
        ${msgBox(req)}
        <div class="panel" style="max-width:860px">
          <h3>📝 New application or enquiry on behalf of a parent</h3>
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

            <h4 style="margin:18px 0 8px">What are you sending?</h4>
            <div class="fg full" style="display:flex;gap:18px;flex-wrap:wrap">
              <label style="font-weight:600"><input type="radio" name="kind" value="application" ${kindQ === "application" ? "checked" : ""}> 📄 Application (student + PDF)</label>
              <label style="font-weight:600"><input type="radio" name="kind" value="enquiry" ${kindQ === "enquiry" ? "checked" : ""}> 💬 Enquiry (parent's message / visit / place)</label>
            </div>
            <div id="enqBox" style="display:none">
              <div class="form-grid" style="margin-top:10px">
                <div class="fg"><label>Enquiry type</label><select name="enquiryType">
                  <option value="message">💬 Question / message</option>
                  <option value="place">🎓 Asking about a place</option>
                  <option value="visit">📅 Wants to visit the school</option>
                </select></div>
                <div class="fg full"><label>Parent's message *</label><textarea name="message" id="msgInp" rows="4" maxlength="1500" placeholder="e.g. Good day, I'd like to know if you have a Grade 2 place for 2027 and the fees for day scholars."></textarea></div>
              </div>
            </div>

            <h4 style="margin:18px 0 8px">👤 Student <span id="stuOpt" style="font-weight:400;color:var(--muted);font-size:12px;display:none">(optional for enquiries)</span></h4>
            <div class="form-grid">
              ${inp("studentName", "Student full name", "e.g. Tatenda Moyo", 'id="stuInp" minlength=2')}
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
              <label style="font-weight:400"><input type="radio" name="lock" value="lock" id="lockLock"> <strong>Trial - lock behind activation</strong> (school sees a masked preview; names, number, message, details and PDF open after the $${UNLOCK_PRICE}/year EcoCash activation - puts the school on 🧪 trial)</label>
              <label style="font-weight:400"><input type="radio" name="lock" value="auto" id="lockAuto"> <strong>Follow the school's status</strong> (opens in full if they're fully activated, preview if not)</label>
              <label style="font-weight:400"><input type="radio" name="lock" value="open" id="lockOpen"> <strong>Send this one open</strong> (full details even on trial - a free sample, the school stays locked for the next ones)</label>
            </div>
            <div class="fg full" style="margin-top:10px">
              <label style="font-weight:400"><input type="checkbox" name="notify" value="1" checked> Alert the school on WhatsApp now</label><br>
              <label style="font-weight:400"><input type="checkbox" name="confirmParent" value="1"> Send the parent a WhatsApp confirmation (only delivers if they messaged ZimQuote in the last 24h)</label>
            </div>
            <div class="form-actions" style="margin-top:16px">
              <button type="submit" class="btn btn-green" id="subBtn">📨 Create &amp; alert school</button>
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
          function kindUi(){
            var k = (document.querySelector('input[name="kind"]:checked') || {}).value || 'application';
            var enq = k === 'enquiry';
            document.getElementById('enqBox').style.display = enq ? 'block' : 'none';
            document.getElementById('stuOpt').style.display = enq ? 'inline' : 'none';
            document.getElementById('stuInp').required = !enq;
            document.getElementById('msgInp').required = enq;
            document.getElementById('subBtn').innerHTML = enq ? '💬 Send enquiry &amp; alert school' : '📨 Create &amp; alert school';
          }
          Array.prototype.forEach.call(document.querySelectorAll('input[name="kind"]'), function(r){ r.addEventListener('change', kindUi); });
          kindUi();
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
        kind: b.kind === "enquiry" ? "enquiry" : "application", enquiryType: b.enquiryType, message: b.message,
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
      res.redirect(withMsg(`/zq-admin/school-applications/new?kind=${b.kind === "enquiry" ? "enquiry" : "application"}${isId(b.schoolId) ? `&school=${b.schoolId}` : ""}`, "err", e.message));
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
           <pre style="white-space:pre-wrap;background:#0b141a;color:#e9edef;padding:14px;border-radius:10px;font-size:12.5px;line-height:1.5;margin:0">🔒 ${r.kind === "enquiry" ? "Enquiry" : "Application"} preview · ${esc(r.ref)}
🏫 ${esc(s ? schoolLabel(s, r) : r.schoolName)}
${r.kind === "enquiry" ? `📝 ${esc(r.enquiryType || "message")}${r.message ? `\n💬 Message: 🔒 ${String(r.message).trim().split(/\s+/).length} words waiting` : ""}` : `🎓 ${esc([r.grade, r.intakeYear ? r.intakeYear + " intake" : ""].filter(Boolean).join(" · ") || "Not stated")}
👤 Student: ${esc(maskName(r.studentName))}`}${r.parentName ? `\n👪 Parent: ${esc(maskName(r.parentName))}` : ""}${r.parentPhone ? `\n📞 Contact: ${esc(maskPhone(r.parentPhone))}` : ""}${r.parentEmail ? `\n✉️ Email: ${esc(maskEmail(r.parentEmail))}` : ""}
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
            <div class="panel-head"><h3>${r.kind === "enquiry" ? "💬" : "📄"} ${esc(r.ref)} · ${esc(r.studentName || r.parentName || "Enquiry")}</h3>${badge(st[0], st[1])}</div>
            <dl class="detail-list">
              <dt>School</dt><dd>${s ? `<a href="/zq-admin/schools/${s._id}">${esc(schoolLabel(s, r))}</a>` : esc(r.schoolName)}</dd>
              ${r.kind === "enquiry" ? row("Enquiry", r.enquiryType || "message") + row("Message", r.message) : ""}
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
              <form method="POST" action="/zq-admin/school-applications/${r._id}/delete" style="display:inline" onsubmit="return confirm('Delete this ${r.kind === "enquiry" ? "enquiry" : "application"} for good? The school is NOT told.')"><button class="btn" style="background:#fef2f2;color:#dc2626;border:1px solid #fecaca">Delete (school not told)</button></form>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
              ${s?.phone ? `<a class="btn btn-sm btn-gray" href="/zq-admin/inbox/${esc(String(s.phone).replace(/\D+/g, ""))}">💬 Chat with the school</a>` : ""}
              ${r.parentPhone ? `<a class="btn btn-sm btn-gray" href="/zq-admin/inbox/${esc(r.parentPhone)}">💬 Chat with the parent</a>` : ""}
            </div>
            <details style="margin-top:12px"><summary style="cursor:pointer;font-weight:600">✏️ Edit parent number / name / message (the school is not told)</summary>
              <form method="POST" action="/zq-admin/school-applications/${r._id}/edit" class="edit-form" style="margin-top:8px">
                <div class="form-grid">
                  <div class="fg"><label>Parent number</label><input name="parentPhone" value="${esc(r.parentPhone ? displayZw(r.parentPhone) : "")}" placeholder="0771234567"></div>
                  <div class="fg"><label>Parent name</label><input name="parentName" value="${esc(r.parentName || "")}"></div>
                  ${r.kind === "enquiry" ? `<div class="fg full"><label>Message</label><textarea name="message" rows="3">${esc(r.message || "")}</textarea></div>` : `<div class="fg"><label>Student name</label><input name="studentName" value="${esc(r.studentName || "")}"></div><div class="fg"><label>Grade</label><input name="grade" value="${esc(r.grade || "")}"></div>`}
                </div>
                <button class="btn btn-sm btn-blue">Save quietly</button> <small class="muted">Saved only. Use 🔔 Resend alert if you want the school to get it again.</small>
              </form>
            </details>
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
            <p style="font-size:11px;color:var(--muted);margin-top:8px">Template in use: <code>${esc(r.kind === "enquiry" ? ENQ_TEMPLATE : APP_TEMPLATE)}</code> (set ${r.kind === "enquiry" ? "ZQ_SCHOOL_ENQ_TEMPLATE" : "ZQ_SCHOOL_APP_TEMPLATE"} in .env). Until it is approved, an already-approved template (${r.kind === "enquiry" ? "school_new_enquiry" : "school_new_lead"}) is used and the View button card arrives on the school's next message.</p>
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

  // ✏️ Quiet edit (admin fixes a number / name / message) - nothing is sent to the school
  router.post("/school-applications/:id/edit", requireSupplierAdmin, async (req, res) => {
    const url = `/zq-admin/school-applications/${req.params.id}`;
    try {
      if (!isId(req.params.id)) throw new Error("Bad id");
      const b = req.body || {};
      const set = {};
      if (b.parentPhone !== undefined) {
        let d = String(b.parentPhone || "").replace(/\D+/g, "");
        if (d.startsWith("0") && d.length === 10) d = "263" + d.slice(1);
        if (d && d.length < 11) throw new Error("That parent number looks wrong - use 0771234567.");
        set.parentPhone = d;
      }
      for (const k of ["parentName", "studentName", "grade"]) if (b[k] !== undefined) set[k] = String(b[k]).trim().slice(0, 120);
      if (b.message !== undefined) set.message = String(b.message).trim().slice(0, 1500);
      await SchoolOnlineApplication.updateOne({ _id: req.params.id }, { $set: set, $push: { notifyLog: { $each: [{ phone: "admin", channel: "edited", ok: true, error: "edited quietly by admin", at: new Date() }], $slice: -60 } } });
      res.redirect(withMsg(url, "ok", "Saved - the school was not notified."));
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

  // ══════════════════════════════════════════════════════════════════════════
  // 🧪 SCHOOL TRIALS
  // ══════════════════════════════════════════════════════════════════════════
  router.get("/school-trials", requireSupplierAdmin, async (req, res) => {
    try {
      const trials = await SchoolProfile.find({ $or: [{ trialActive: true }, { applicationsAccess: "locked" }] })
        .sort({ trialEndsAt: 1, schoolName: 1 }).lean();
      const ids = trials.map(t => t._id);
      const agg = await SchoolOnlineApplication.find({ schoolId: { $in: ids }, status: "new" },
        { schoolId: 1, kind: 1, lockedHits: 1 }).lean();
      const by = {};
      for (const a of agg) {
        const k = String(a.schoolId);
        by[k] = by[k] || { app: 0, enq: 0, hits: 0 };
        a.kind === "enquiry" ? by[k].enq++ : by[k].app++;
        by[k].hits += a.lockedHits || 0;
      }
      const others = await SchoolProfile.find({ trialActive: { $ne: true }, applicationsAccess: { $ne: "locked" } },
        { schoolName: 1, city: 1, active: 1 }).sort({ schoolName: 1 }).lean();
      let paid30 = 0;
      try {
        const SSP = (await import("../models/schoolSubscriptionPayment.js")).default;
        paid30 = await SSP.countDocuments({ status: "paid", reference: /^SCHA-/, paidAt: { $gt: new Date(Date.now() - 30 * 864e5) } });
      } catch (_) {}
      const totals = Object.values(by).reduce((t, x) => ({ app: t.app + x.app, enq: t.enq + x.enq, hits: t.hits + x.hits }), { app: 0, enq: 0, hits: 0 });

      const day = d => d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "-";
      const left = d => { if (!d) return ""; const n = Math.ceil((new Date(d) - Date.now()) / 864e5); return n < 0 ? `<span style="color:#dc2626">ended ${-n}d ago</span>` : `${n} day${n === 1 ? "" : "s"} left`; };
      const rows = trials.map(s => {
        const x = by[String(s._id)] || { app: 0, enq: 0, hits: 0 };
        return `<tr>
          <td><a href="/zq-admin/schools/${s._id}"><strong>${esc(s.schoolName)}</strong></a><br><span style="font-size:12px;color:var(--muted)">${esc([s.suburb, s.city].filter(Boolean).join(", "))}</span></td>
          <td>${s.active ? badge("Listed", "green") : badge("Hidden", "gray")}<br><span style="font-size:12px">${s.trialEndsAt ? esc(day(s.trialEndsAt)) + "<br>" + left(s.trialEndsAt) : "Until you end it"}<br><span style="color:var(--muted)">since ${esc(day(s.trialStartedAt))}</span></span></td>
          <td style="font-size:13px">📄 ${x.app} · 💬 ${x.enq}<br><a href="/zq-admin/school-applications?school=${s._id}" style="font-size:12px">open →</a></td>
          <td>${x.hits ? `<strong style="color:#c2410c">🔥 ${x.hits}×</strong>` : "-"}</td>
          <td style="white-space:nowrap">
            <a class="btn btn-sm btn-green" href="/zq-admin/school-applications/new?school=${s._id}">➕ App</a>
            <a class="btn btn-sm btn-blue" href="/zq-admin/school-applications/new?kind=enquiry&school=${s._id}">💬 Enquiry</a>
            <form method="POST" action="/zq-admin/school-trials/${s._id}/extend" style="display:inline"><input type="hidden" name="days" value="14"><button class="btn btn-sm btn-gray">+14 days</button></form>
            <form method="POST" action="/zq-admin/school-trials/${s._id}/end" style="display:inline" onsubmit="return confirm('End the trial? Silent - the listing goes back to how it was before.')"><input type="hidden" name="mode" value="revert"><button class="btn btn-sm" style="background:#fff7ed;color:#c2410c;border:1px solid #fed7aa">⏹ End trial</button></form>
            <form method="POST" action="/zq-admin/school-trials/${s._id}/end" style="display:inline" onsubmit="return confirm('Give this school full access without payment?')"><input type="hidden" name="mode" value="unlock"><button class="btn btn-sm btn-gray">🎁 Full access</button></form>
            <form method="POST" action="/zq-admin/school-trials/${s._id}/end" style="display:inline" onsubmit="return confirm('End the trial and hide this school from search?')"><input type="hidden" name="mode" value="hide"><button class="btn btn-sm" style="background:#fef2f2;color:#dc2626;border:1px solid #fecaca">End &amp; hide</button></form>
          </td></tr>`;
      }).join("");

      res.send(layout("School Trials", `
        ${msgBox(req)}
        <div class="panel-head" style="margin-bottom:8px"><h2 style="margin:0">🧪 School Trials</h2>
          <a href="/zq-admin/school-applications" class="btn btn-gray">📝 Applications &amp; Enquiries</a></div>
        <p style="color:var(--muted);font-size:13px;margin:0 0 14px"><strong>Trials are silent</strong> - starting or ending one sends the school nothing; they notice it through the masked info, each with an Activate button. A trial school is <strong>listed and searchable</strong> (school search &amp; school groups). Parent numbers in profile views / Who Viewed Me are <strong>masked</strong>, and every enquiry and application opens as a <strong>preview</strong> with an <strong>🔓 Activate &amp; Open</strong> button: they see the $${UNLOCK_PRICE}/year package, enter an EcoCash number and approve the prompt. Payment ends the trial automatically.</p>
        <div class="stats-grid">
          ${stat(trials.length, "Schools on trial", "orange")}
          ${stat(totals.app + totals.enq, "Leads waiting behind unlock", "orange")}
          ${stat(totals.hits, "🔥 Tried to open", "red")}
          ${stat(paid30, "Paid via unlock (30 days)", "green")}
        </div>
        <div class="panel" style="margin-top:14px">
          <h3>Start a trial</h3>
          <form method="POST" action="/zq-admin/school-trials/start" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <input id="tFilter" placeholder="Filter…" style="padding:8px;border:1px solid var(--border);border-radius:6px;width:160px" autocomplete="off">
            <select name="schoolId" id="tSel" required style="padding:8px;border:1px solid var(--border);border-radius:6px;min-width:280px">
              <option value="">Choose a school…</option>
              ${others.map(s => `<option value="${s._id}">${esc(s.schoolName)}${s.city ? " - " + esc(s.city) : ""}${s.active ? "" : " (not active)"}</option>`).join("")}
            </select>
            <select name="days" style="padding:8px;border:1px solid var(--border);border-radius:6px">
              <option value="0" selected>Until I end it</option>${[7, 14, 30, 60, 90].map(d => `<option value="${d}">${d} days</option>`).join("")}
            </select>
            <button class="btn btn-green">🧪 Start trial</button>
          </form>
          <script>(function(){var f=document.getElementById('tFilter'),s=document.getElementById('tSel');f.addEventListener('input',function(){var q=f.value.toLowerCase();Array.prototype.forEach.call(s.options,function(o,i){if(i)o.hidden=q&&o.text.toLowerCase().indexOf(q)<0;});});})();</script>
        </div>
        <div class="panel" style="padding:0;overflow-x:auto;margin-top:14px">
          ${rows ? `<table><thead><tr><th>School</th><th>Trial ends</th><th>Waiting</th><th>Tried</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
                 : `<p style="padding:20px;color:var(--muted)">No schools on trial yet.</p>`}
        </div>
      `));
    } catch (e) {
      console.error("[SCHOOL TRIALS] page:", e);
      res.status(500).send(layout("School Trials", `<div class="panel">Error: ${esc(e.message)}</div>`));
    }
  });

  router.post("/school-trials/start", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.body.schoolId)) throw new Error("Choose a school.");
      const _d = Math.max(0, Number(req.body.days) || 0);
      const s = await startSchoolTrial(req.body.schoolId, { days: _d, activate: true });
      res.redirect(withMsg(backTo(req, "/zq-admin/school-trials"), "ok", `🧪 ${s.schoolName} is on trial ${_d ? "for " + _d + " days" : "until you end it"} - listed, numbers masked, leads held until the $${UNLOCK_PRICE} EcoCash activation. The school was not notified.`));
    } catch (e) { res.redirect(withMsg(backTo(req, "/zq-admin/school-trials"), "err", e.message)); }
  });
  router.post("/school-trials/:schoolId/start", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.schoolId)) throw new Error("Bad school id");
      const _d = Math.max(0, Number(req.body.days) || 0);
      const s = await startSchoolTrial(req.params.schoolId, { days: _d, activate: true });
      res.redirect(withMsg(backTo(req, `/zq-admin/schools/${req.params.schoolId}`), "ok", `🧪 ${s.schoolName} is on trial ${_d ? "for " + _d + " days" : "until you end it"} (silent - the school was not notified).`));
    } catch (e) { res.redirect(withMsg(backTo(req, "/zq-admin/school-trials"), "err", e.message)); }
  });
  router.post("/school-trials/:schoolId/extend", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.schoolId)) throw new Error("Bad school id");
      const ends = await extendSchoolTrial(req.params.schoolId, Number(req.body.days) || 14);
      res.redirect(withMsg(backTo(req, "/zq-admin/school-trials"), "ok", `Trial extended to ${fmtWhen(ends)}.`));
    } catch (e) { res.redirect(withMsg(backTo(req, "/zq-admin/school-trials"), "err", e.message)); }
  });
  router.post("/school-trials/:schoolId/end", requireSupplierAdmin, async (req, res) => {
    try {
      if (!isId(req.params.schoolId)) throw new Error("Bad school id");
      const mode = req.body.mode === "deactivate" ? "hide" : String(req.body.mode || "revert");
      const r = await endSchoolTrial(req.params.schoolId, { mode, silent: true });
      res.redirect(withMsg(backTo(req, "/zq-admin/school-trials"), "ok",
        (r.mode === "unlock" ? "Trial ended - full access given (no payment)." : r.mode === "hide" ? "Trial ended - the school is hidden from search." : `Trial ended - listing back to ${r.active ? "listed" : "not listed"} as before.`) + " Silent - the school was not notified."));
    } catch (e) { res.redirect(withMsg(backTo(req, "/zq-admin/school-trials"), "err", e.message)); }
  });
}

/** Small panel for the school profile page (routes/schoolAdmin.js). Never throws. */
export async function schoolApplicationsPanel(school, esc) {
  try {
    const acc = await schoolAppAccess(school);
    const onTrial = isTrialSchool(school) && !acc.unlocked;
    const tEnd = school.trialEndsAt || school.subscriptionEndsAt;
    const trialBox = onTrial
      ? `<div style="background:#fefce8;border:1px solid #fde68a;border-radius:8px;padding:10px 12px;margin:0 0 10px;font-size:13px">
           🧪 <strong>On trial</strong> ${school.trialEndsAt ? `until ${esc(fmtWhen(school.trialEndsAt))}` : "until you end it"} · silent · listed &amp; searchable · parent numbers masked · leads held until $${UNLOCK_PRICE}/year EcoCash
           <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
             <form method="POST" action="/zq-admin/school-trials/${school._id}/extend"><input type="hidden" name="days" value="14"><button class="btn btn-sm btn-gray">+14 days</button></form>
             <form method="POST" action="/zq-admin/school-trials/${school._id}/end" onsubmit="return confirm('End the trial? Silent - the listing goes back to how it was before.')"><input type="hidden" name="mode" value="revert"><button class="btn btn-sm" style="background:#fff7ed;color:#c2410c;border:1px solid #fed7aa">⏹ End trial</button></form>
             <form method="POST" action="/zq-admin/school-trials/${school._id}/end" onsubmit="return confirm('Give full access without payment?')"><input type="hidden" name="mode" value="unlock"><button class="btn btn-sm btn-gray">🎁 Full access</button></form>
             <form method="POST" action="/zq-admin/school-trials/${school._id}/end" onsubmit="return confirm('End the trial and hide the school from search?')"><input type="hidden" name="mode" value="hide"><button class="btn btn-sm" style="background:#fef2f2;color:#dc2626;border:1px solid #fecaca">End &amp; hide</button></form>
           </div></div>`
      : `<form method="POST" action="/zq-admin/school-trials/${school._id}/start" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:0 0 10px;font-size:13px">
           <span>🧪 Put on trial:</span>
           <select name="days" style="padding:5px;border:1px solid var(--border);border-radius:6px"><option value="0" selected>Until I end it</option>${[7, 14, 30, 60, 90].map(d => `<option value="${d}">${d} days</option>`).join("")}</select>
           <button class="btn btn-sm btn-green" onclick="return confirm('Put on trial? Silent - the school is listed now; numbers, enquiries and applications are masked with Activate buttons until you end it or they pay $${UNLOCK_PRICE}/year.')">Start trial</button>
         </form>`;
    const [total, fresh, hot] = await Promise.all([
      SchoolOnlineApplication.countDocuments({ schoolId: school._id }),
      SchoolOnlineApplication.countDocuments({ schoolId: school._id, status: "new" }),
      SchoolOnlineApplication.countDocuments({ schoolId: school._id, status: "new", lockedHits: { $gt: 0 } })
    ]);
    return `
        <div class="panel" style="border-left:4px solid #0f766e">
          <div class="panel-head" style="margin-bottom:4px"><h3>📝 Applications, Enquiries &amp; Trial</h3>
            <span style="display:flex;gap:6px">
              <a href="/zq-admin/school-applications/new?school=${school._id}" class="btn btn-sm btn-green">➕ Application</a>
              <a href="/zq-admin/school-applications/new?kind=enquiry&school=${school._id}" class="btn btn-sm btn-blue">💬 Enquiry</a>
            </span></div>
          ${trialBox}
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
