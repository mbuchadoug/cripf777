// routes/quoteEditorClient.js
// Browser script for the Quote Desk quotation editor (served by routes/quoteDeskAdmin.js
// at /zq-admin/quote-desk-editor-js - no ".js" ending, nginx serves those itself).
// Rows: description · qty · unit price · line total. Pasted lines are read by the
// SAME parser as the server (POST /zq-admin/quote-desk/parse-lines).
export const QUOTE_EDITOR_JS = String.raw`
(function () {
  var root = document.getElementById("qe-root");
  if (!root) return;
  var body = document.getElementById("qe-rows");
  var paste = document.getElementById("qlines");
  var form = document.getElementById("qe-form");
  var CHIPS = {
    product: [["🚚 Delivery", 1, ""], ["🚛 Transport", 1, ""], ["📦 Packaging", 1, ""]],
    service: [["👷 Labour", 1, ""], ["📍 Call-out fee", 1, ""], ["🧱 Materials", 1, ""], ["🚚 Transport", 1, ""], ["🔍 Site visit / assessment", 1, ""]]
  };
  function money(n) { return "$" + (Math.round((Number(n) || 0) * 100) / 100).toFixed(2); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function mode() { var m = form.querySelector("input[name=qmode]:checked"); return m ? m.value : "product"; }

  function addRow(item, qty, unit, focus) {
    var tr = document.createElement("tr");
    tr.innerHTML =
      '<td><input class="qe-item" placeholder="' + (mode() === "service" ? "e.g. Borehole drilling 40 m" : "e.g. Cement 50kg") + '" value="' + esc(item || "") + '" style="width:100%"></td>' +
      '<td><input class="qe-qty" type="number" min="0" step="any" value="' + (qty == null || qty === "" ? 1 : qty) + '" style="width:80px"></td>' +
      '<td><input class="qe-unit" type="number" min="0" step="any" placeholder="0.00" value="' + (unit == null ? "" : unit) + '" style="width:110px"></td>' +
      '<td class="qe-tot" style="text-align:right;white-space:nowrap">-</td>' +
      '<td><button type="button" class="btn btn-sm btn-gray qe-del" title="Remove line">✕</button></td>';
    body.appendChild(tr);
    tr.querySelector(".qe-del").onclick = function () { tr.remove(); if (!body.children.length) addRow(); recalc(); };
    tr.querySelectorAll("input").forEach(function (el) {
      el.addEventListener("input", recalc);
      el.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); var last = body.lastElementChild === tr; if (last) addRow(null, null, null, true); else tr.nextElementSibling.querySelector(".qe-item").focus(); }
      });
    });
    if (focus) tr.querySelector(".qe-item").focus();
    recalc();
    return tr;
  }
  function rows() {
    var out = [];
    body.querySelectorAll("tr").forEach(function (tr) {
      var item = tr.querySelector(".qe-item").value.trim();
      var qty = Number(tr.querySelector(".qe-qty").value);
      var uRaw = tr.querySelector(".qe-unit").value;
      var unit = uRaw === "" ? NaN : Number(uRaw);
      out.push({ tr: tr, item: item, qty: qty, unit: unit, ok: !!item && qty > 0 && unit >= 0, empty: !item && uRaw === "" });
    });
    return out;
  }
  function recalc() {
    var sub = 0, n = 0, bad = 0;
    rows().forEach(function (r) {
      var cell = r.tr.querySelector(".qe-tot");
      if (r.ok) { var t = Math.round(r.qty * r.unit * 100) / 100; sub += t; n++; cell.textContent = money(t); cell.style.color = ""; }
      else if (r.empty) { cell.textContent = "-"; cell.style.color = ""; }
      else { bad++; cell.textContent = r.item ? "add price" : "add description"; cell.style.color = "#b91c1c"; }
    });
    var mk = Number((document.getElementById("qmk") || {}).value || 0);
    var total = mk > 0 ? Math.round(sub * (1 + mk / 100) * 100) / 100 : Math.round(sub * 100) / 100;
    document.getElementById("qe-sum").innerHTML =
      "<strong>" + n + "</strong> line" + (n === 1 ? "" : "s") + " · Subtotal <strong>" + money(sub) + "</strong>" +
      (mk > 0 ? " · +" + mk + "% markup → customer pays <strong style='font-size:17px'>" + money(total) + "</strong>" : " · Customer pays <strong style='font-size:17px'>" + money(total) + "</strong>") +
      (bad ? " · <span style='color:#b91c1c'>⚠ " + bad + " line(s) incomplete - they are skipped</span>" : "");
  }
  function setChips() {
    var box = document.getElementById("qe-chips");
    box.innerHTML = "";
    (CHIPS[mode()] || []).forEach(function (c) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "btn btn-sm btn-gray"; b.textContent = "+ " + c[0];
      b.onclick = function () { var label = c[0].replace(/^\S+\s/, ""); var empty = rows().filter(function (r) { return r.empty; })[0]; if (empty) { empty.tr.querySelector(".qe-item").value = label; empty.tr.querySelector(".qe-unit").focus(); recalc(); } else { addRow(label, c[1], "").querySelector(".qe-unit").focus(); } };
      box.appendChild(b);
    });
    body.querySelectorAll(".qe-item").forEach(function (el) { el.placeholder = mode() === "service" ? "e.g. Borehole drilling 40 m" : "e.g. Cement 50kg"; });
  }
  async function readPasted(text, opts) {
    opts = opts || {};
    var t = String(text || "").trim();
    if (!t) return 0;
    var res = await fetch("/zq-admin/quote-desk/parse-lines", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "text=" + encodeURIComponent(t), credentials: "same-origin" });
    var data = await res.json();
    var empties = rows().filter(function (r) { return r.empty; });
    empties.forEach(function (r) { r.tr.remove(); });
    (data.lines || []).forEach(function (l) { addRow(l.item, l.qty, l.unit); });
    if (!body.children.length) addRow();
    var msg = document.getElementById("qe-pastemsg");
    msg.textContent = (data.lines || []).length + " line(s) added" + ((data.errors || []).length ? " · not read: " + data.errors.join(" | ") : "");
    msg.style.color = (data.errors || []).length ? "#b45309" : "#166534";
    if (opts.clear) paste.value = (data.errors || []).join("\n");
    return (data.lines || []).length;
  }
  document.getElementById("qe-add").onclick = function () { addRow(null, null, null, true); };
  document.getElementById("qe-paste-btn").onclick = function () { readPasted(paste.value, { clear: true }); };
  form.querySelectorAll("input[name=qmode]").forEach(function (r) { r.addEventListener("change", setChips); });
  var mkEl = document.getElementById("qmk"); if (mkEl) mkEl.addEventListener("input", recalc);
  form.addEventListener("submit", function (e) {
    var good = rows().filter(function (r) { return r.ok; }).map(function (r) { return { item: r.item, qty: r.qty, unit: r.unit }; });
    document.getElementById("qe-json").value = JSON.stringify(good);
    var pasted = paste.value.split("\n").filter(function (l) { return l.trim() && !/^\s*#/.test(l); }).length;
    var noLines = e.submitter && e.submitter.hasAttribute("data-nolines");   // e.g. "Ask partners for prices" - no prices needed yet
    if (!good.length && !pasted && !noLines) { e.preventDefault(); alert("Add at least one line: a description, quantity and price."); return; }
    var btn = e.submitter; if (btn) { setTimeout(function () { btn.disabled = true; btn.textContent = "Working…"; }, 10); }
  });

  // Helpers used by the seller panels ("use these lines", "use reply")
  window.useLines = function (b) { readPasted(b.getAttribute("data-lines")); root.scrollIntoView({ behavior: "smooth", block: "start" }); };
  window.useReply = function (t, sid) {
    paste.value = (paste.value ? paste.value + "\n" : "") + "# from seller: " + String(t).replace(/\n/g, " ") + "\n";
    if (sid) { var k = document.getElementById("qkind"); k.value = "seller"; document.getElementById("sellerbox").style.display = "grid"; document.getElementById("qsid").value = sid; }
    document.getElementById("qe-pastebox").open = true; paste.focus();
    root.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  window.qeLoad = function (list) { body.innerHTML = ""; (list || []).forEach(function (l) { addRow(l.item, l.qty, l.unit); }); if (!body.children.length) addRow(); root.scrollIntoView({ behavior: "smooth", block: "start" }); };

  var init = [];
  try { init = JSON.parse(root.getAttribute("data-init") || "[]"); } catch (_) {}
  if (init.length) init.forEach(function (l) { addRow(l.item, l.qty, l.unit); }); else addRow();
  setChips();
})();
`;
