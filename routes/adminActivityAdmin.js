// routes/adminActivityAdmin.js
// ═════════════════════════════════════════════════════════════════════════════
// ZimQuote Admin → 🔔 LIVE ACTIVITY
//
// Registered from routes/supplierAdmin.js (same router, login and layout):
//   import { registerAdminActivityRoutes } from "./adminActivityAdmin.js";
//   registerAdminActivityRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat });
//
//   /zq-admin/activity            live feed (auto-refresh, sound, desktop alerts) + alert settings
//   /zq-admin/activity/feed       JSON: new activity since ?after=ISO (used by the feed + every admin page)
//   POST /zq-admin/activity/settings   which activity goes to WhatsApp, pause, own-number alerts
//
// Activity = SearchCommandLog entries tagged "activity" (see services/adminActivity.js).
// ═════════════════════════════════════════════════════════════════════════════
import SearchCommandLog from "../models/searchCommandLog.js";
import {
  ACTIVITY_TYPES, adminAlertPhones, getAlertPrefs, saveAlertPrefs, lastInboundAt, displayPhone
} from "../services/adminActivity.js";

const TYPE_COLOR = { search: "blue", quote: "purple", biker: "orange", view: "teal", review: "yellow" };
const fmt = d => d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Africa/Harare" }) : "-";

function item(l) {
  const a = l.meta?.activity || {};
  return {
    id: String(l._id), at: new Date(l.createdAt).toISOString(), when: fmt(l.createdAt),
    type: a.type || "search", kind: a.kind || "", title: a.title || l.rawText || "", detail: a.detail || "",
    phone: l.phone, disp: displayPhone(l.phone), link: a.link || `/zq-admin/search-logs/contact/${l.phone}`
  };
}

export function registerAdminActivityRoutes(router, { requireSupplierAdmin, layout, esc, badge, stat }) {

  // ── JSON feed ─────────────────────────────────────────────────────────────
  router.get("/activity/feed", requireSupplierAdmin, async (req, res) => {
    try {
      const f = { adminTags: "activity" };
      const type = String(req.query.type || "");
      if (ACTIVITY_TYPES[type]) f.adminTags = { $all: ["activity", type] };
      const after = req.query.after ? new Date(String(req.query.after)) : null;
      if (after && !isNaN(after)) f.createdAt = { $gt: after };
      const limit = Math.min(Number(req.query.limit) || 50, 200);
      const rows = await SearchCommandLog.find(f).sort({ createdAt: -1 }).limit(limit).lean();
      res.set("Cache-Control", "no-store");
      res.json({ ok: true, now: new Date().toISOString(), items: rows.map(item) });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message, items: [] });
    }
  });

  // ── Settings ──────────────────────────────────────────────────────────────
  router.post("/activity/settings", requireSupplierAdmin, async (req, res) => {
    try {
      const b = req.body || {};
      const whatsapp = {};
      for (const t of Object.keys(ACTIVITY_TYPES)) whatsapp[t] = b[`wa_${t}`] === "1";
      const patch = { whatsapp, includeOwn: b.includeOwn === "1" };
      const pause = String(b.pause || "keep");
      if (pause === "resume") patch.pausedUntil = null;
      else if (pause === "off") patch.pausedUntil = new Date(Date.now() + 365 * 864e5);
      else if (/^\d+$/.test(pause)) patch.pausedUntil = new Date(Date.now() + Number(pause) * 3600000);
      await saveAlertPrefs(patch);
      res.redirect("/zq-admin/activity?saved=1");
    } catch (e) {
      res.redirect("/zq-admin/activity?error=" + encodeURIComponent(e.message));
    }
  });

  // ── Page ──────────────────────────────────────────────────────────────────
  router.get("/activity", requireSupplierAdmin, async (req, res) => {
    try {
      const type = ACTIVITY_TYPES[req.query.type] ? String(req.query.type) : "";
      const f = type ? { adminTags: { $all: ["activity", type] } } : { adminTags: "activity" };
      const day = new Date(); day.setHours(0, 0, 0, 0);
      const [rows, ...counts] = await Promise.all([
        SearchCommandLog.find(f).sort({ createdAt: -1 }).limit(100).lean(),
        ...Object.keys(ACTIVITY_TYPES).map(t => SearchCommandLog.countDocuments({ adminTags: { $all: ["activity", t] }, createdAt: { $gte: day } }))
      ]);
      const prefs = await getAlertPrefs(true);
      const paused = prefs?.pausedUntil && new Date(prefs.pausedUntil).getTime() > Date.now();
      const phones = adminAlertPhones();
      const windows = await Promise.all(phones.map(async p => ({ p, at: await lastInboundAt(p) })));
      const tpl = process.env.ZQ_ADMIN_ALERT_TEMPLATE || "";

      const chips = [["", "All"], ...Object.entries(ACTIVITY_TYPES).map(([k, v]) => [k, `${v.icon} ${v.label}`])]
        .map(([k, l]) => `<a class="btn btn-sm ${type === k ? "btn-blue" : "btn-gray"}" href="/zq-admin/activity${k ? "?type=" + k : ""}">${l}</a>`).join(" ");

      const rowHtml = r => {
        const it = item(r);
        const t = ACTIVITY_TYPES[it.type] || ACTIVITY_TYPES.search;
        return `<tr data-id="${esc(it.id)}"><td><small>${esc(it.when)}</small></td>
          <td>${badge(`${t.icon} ${t.label}`, TYPE_COLOR[it.type] || "gray")}</td>
          <td><strong>${esc(it.title)}</strong>${it.detail ? `<br><small class="muted">${esc(it.detail)}</small>` : ""}</td>
          <td><a class="btn-link" href="/zq-admin/search-logs/contact/${esc(it.phone)}">${esc(it.disp)}</a><br>
              <a class="btn-link" href="https://wa.me/${esc(it.phone)}" target="_blank">💬 WhatsApp</a></td>
          <td><a class="btn btn-sm btn-blue" href="${esc(it.link)}">Open</a></td></tr>`;
      };

      const winRows = windows.map(w => {
        const open = w.at && Date.now() - w.at < 23 * 3600e3;
        return `<li><strong>${esc(displayPhone(w.p))}</strong> - ${open
          ? `🟢 alerts deliver (you messaged the bot ${fmt(w.at)})`
          : tpl ? `🟡 outside 24h window - template <code>${esc(tpl)}</code> is used`
                : `🟡 outside 24h window - send any message (e.g. <em>alerts</em>) to the bot to receive alerts`}</li>`;
      }).join("");

      res.send(layout("Live Activity", `
${req.query.saved ? `<div style="background:#dcfce7;color:#166534;padding:12px 14px;border-radius:8px;margin-bottom:14px">✅ Alert settings saved.</div>` : ""}
${req.query.error ? `<div class="alert red" style="margin-bottom:14px">❌ ${esc(req.query.error)}</div>` : ""}
<div class="stats-grid">
  ${Object.entries(ACTIVITY_TYPES).map(([k, v], i) => stat(counts[i], `${v.icon} ${v.label} today`, TYPE_COLOR[k])).join("")}
</div>

<div class="panel">
  <div class="panel-head"><h3>🔔 Live activity <span class="count" id="liveCount">${rows.length}</span></h3>
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
      <span id="liveDot" style="font-size:12px;color:#16a34a">● live</span>
      <button type="button" class="btn btn-sm btn-gray" id="soundBtn">🔊 Sound on</button>
      <button type="button" class="btn btn-sm btn-gray" id="notifBtn">🖥 Enable desktop alerts</button>
    </div></div>
  <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">${chips}</div>
  <div style="overflow-x:auto"><table>
    <thead><tr><th>When</th><th>Type</th><th>Activity</th><th>Person</th><th></th></tr></thead>
    <tbody id="feed">${rows.map(rowHtml).join("") || `<tr id="emptyRow"><td colspan="5" class="muted" style="text-align:center;padding:30px">No activity yet - it appears here the moment someone searches, requests a quote or biker, or opens a profile.</td></tr>`}</tbody>
  </table></div>
</div>

<div class="panel">
  <h3>📲 WhatsApp alerts</h3>
  <p class="muted" style="font-size:13px;margin:4px 0 10px">Every activity is always saved here and in Search Logs. Choose what is also sent to your phones${paused ? ` - <strong style="color:#b45309">paused until ${esc(fmt(prefs.pausedUntil))}</strong>` : ""}.</p>
  <ul style="margin:0 0 12px 18px;font-size:13px">${winRows || "<li>No admin numbers set (ZQ_ADMIN_ALERT_PHONES)</li>"}</ul>
  <form method="POST" action="/zq-admin/activity/settings" class="edit-form">
    <div style="display:flex;gap:18px;flex-wrap:wrap;margin-bottom:10px">
      ${Object.entries(ACTIVITY_TYPES).map(([k, v]) => `<label><input type="checkbox" name="wa_${k}" value="1" ${prefs?.whatsapp?.[k] === false ? "" : "checked"}> ${v.icon} ${v.label}</label>`).join("")}
    </div>
    <label style="display:block;margin-bottom:10px"><input type="checkbox" name="includeOwn" value="1" ${prefs?.includeOwn ? "checked" : ""}> Also alert me when my own admin numbers search or view (for testing)</label>
    <div class="filter-form" style="flex-wrap:wrap">
      <select name="pause">
        <option value="keep">- keep pause setting -</option>
        <option value="resume">▶️ Alerts on now</option>
        <option value="1">⏸ Pause 1 hour</option>
        <option value="4">⏸ Pause 4 hours</option>
        <option value="12">⏸ Pause 12 hours</option>
        <option value="off">🔕 Off until I turn them on</option>
      </select>
      <button class="btn btn-green">Save</button>
    </div>
  </form>
  <p class="muted" style="font-size:12px;margin-top:10px">From your phone: reply <strong>alerts</strong> (status), <strong>alerts off</strong>, <strong>alerts on</strong> or <strong>alerts 2h</strong> to the bot.
  Same person + same search/profile within a few minutes sends one alert only; at most ${esc(String(Number(process.env.ZQ_ADMIN_ALERT_HOURLY_CAP) || 60))} alerts per number per hour.</p>
</div>

<script>
(function(){
  var feed = document.getElementById("feed");
  var type = ${JSON.stringify(type)};
  var last = ${JSON.stringify(rows[0] ? new Date(rows[0].createdAt).toISOString() : new Date().toISOString())};
  var colors = { search:"blue", quote:"purple", biker:"orange", view:"teal", review:"yellow" };
  var labels = ${JSON.stringify(Object.fromEntries(Object.entries(ACTIVITY_TYPES).map(([k, v]) => [k, v.icon + " " + v.label])))};
  var sound = true;
  try { sound = localStorage.getItem("zqActSound") !== "0"; localStorage.setItem("zqActUnseen", "0"); localStorage.setItem("zqActLast", last); } catch (e) {}
  var sb = document.getElementById("soundBtn");
  function paintSound(){ sb.textContent = sound ? "🔊 Sound on" : "🔇 Sound off"; }
  paintSound();
  sb.onclick = function(){ sound = !sound; try { localStorage.setItem("zqActSound", sound ? "1" : "0"); } catch (e) {} paintSound(); };
  var nb = document.getElementById("notifBtn");
  function paintNotif(){ if (!("Notification" in window)) { nb.style.display = "none"; return; }
    nb.textContent = Notification.permission === "granted" ? "🖥 Desktop alerts on" : "🖥 Enable desktop alerts"; }
  paintNotif();
  nb.onclick = function(){ if ("Notification" in window) Notification.requestPermission().then(paintNotif); };
  function h(s){ var d = document.createElement("div"); d.textContent = s == null ? "" : String(s); return d.innerHTML; }
  function beep(){ if (!sound) return; try { var C = window.AudioContext || window.webkitAudioContext; var c = new C(); var o = c.createOscillator(); var g = c.createGain();
    o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.value = 0.08; o.start(); setTimeout(function(){ o.stop(); c.close(); }, 180); } catch (e) {} }
  function row(it){
    var tr = document.createElement("tr"); tr.setAttribute("data-id", it.id); tr.style.background = "#fefce8";
    tr.innerHTML = "<td><small>" + h(it.when) + "</small></td>" +
      "<td><span class='badge badge-" + (colors[it.type] || "gray") + "'>" + h(labels[it.type] || it.type) + "</span></td>" +
      "<td><strong>" + h(it.title) + "</strong>" + (it.detail ? "<br><small class='muted'>" + h(it.detail) + "</small>" : "") + "</td>" +
      "<td><a class='btn-link' href='/zq-admin/search-logs/contact/" + h(it.phone) + "'>" + h(it.disp) + "</a><br><a class='btn-link' target='_blank' href='https://wa.me/" + h(it.phone) + "'>💬 WhatsApp</a></td>" +
      "<td><a class='btn btn-sm btn-blue' href='" + h(it.link) + "'>Open</a></td>";
    return tr;
  }
  function tick(){
    fetch("/zq-admin/activity/feed?after=" + encodeURIComponent(last) + (type ? "&type=" + type : ""), { credentials: "same-origin" })
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(d){
        document.getElementById("liveDot").style.color = d ? "#16a34a" : "#dc2626";
        if (!d || !d.items || !d.items.length) return;
        var empty = document.getElementById("emptyRow"); if (empty) empty.remove();
        for (var i = d.items.length - 1; i >= 0; i--) {
          var it = d.items[i];
          if (document.querySelector("tr[data-id='" + it.id + "']")) continue;
          feed.insertBefore(row(it), feed.firstChild);
        }
        last = d.items[0].at;
        try { localStorage.setItem("zqActLast", last); } catch (e) {}
        var c = document.getElementById("liveCount"); c.textContent = feed.querySelectorAll("tr[data-id]").length;
        beep();
        if ("Notification" in window && Notification.permission === "granted") {
          var top = d.items[0];
          try { var n = new Notification((labels[top.type] || "Activity") + (d.items.length > 1 ? " (+" + (d.items.length - 1) + " more)" : ""), { body: top.title + (top.detail ? "\\n" + top.detail : "") + "\\n" + top.disp, tag: "zq-activity" });
            n.onclick = function(){ window.focus(); location.href = top.link; }; } catch (e) {}
        }
      })
      .catch(function(){ document.getElementById("liveDot").style.color = "#dc2626"; });
  }
  setInterval(tick, 5000);
})();
</script>`));
    } catch (e) {
      res.send(layout("Live Activity", `<div class="alert red">${esc(e.message)}</div>`));
    }
  });
}

export default registerAdminActivityRoutes;
