// services/bizForms.js
// ═════════════════════════════════════════════════════════════════════════════
// 📝 FORMS for business records (WhatsApp Flows, no data endpoint).
//   Every form → a PREVIEW in chat → ✅ Save · ✏️ Fix in form (re-opens pre-filled) · ❌ Cancel.
//
//   🧾 New Receipt · 📄 New Invoice · 📋 New Quotation   → customer, up to 5 items
//      from the product list (or typed), discount, date, note → the SAME preview
//      as today (services/invoiceHelpers.sendDocPreview) → ✅ Generate → the SAME
//      save / number / PDF / alerts code in twilioStateBridge.js.
//   💸 Record Expense  → amount, category, what for, paid with, branch, date → saved.
//   📦 Stock In / Adjust → item, what happened (in · counted · loss), qty, cost → saved
//      with services/stockService.js (same as the web stock page).
//
// The old questions still work: reply STEPS to a form, or set ZQ_FORMS=off.
// A form only shows once its Flow exists (scripts/zq-forms-setup.mjs saves the ids
// in zq_settings._id="zq_flows", or set ZQ_FLOW_RECEIPT / _INVOICE / _QUOTE / _EXPENSE / _STOCK).
//
// chatbotEngine hook → handleFormsMessage({ from, action })       (the taps)
// meta_webhook       → handleFlowReply({ from, json })            (the submitted form)
// ═════════════════════════════════════════════════════════════════════════════
import axios from "axios";
import mongoose from "mongoose";
import { sendText, sendButtons } from "./metaSender.js";

const V = process.env.META_GRAPH_VERSION || "v21.0";
const PNID = () => process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID || process.env.PHONE_NUMBER_ID;
const TOKEN = () => process.env.META_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;
const M = async (n) => (await import(`../models/${n}.js`)).default;
const settings = () => mongoose.connection.collection("zq_settings");
const digits = (p) => String(p || "").replace(/\D+/g, "");
const cut = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const isId = (s) => /^[a-f0-9]{24}$/i.test(String(s || ""));
const num = (v) => { const n = Number(String(v ?? "").replace(/[^0-9.\-]/g, "")); return Number.isFinite(n) ? n : 0; };
const money = (n, cur = "USD") => `${cur === "ZWL" ? "Z$" : cur === "ZAR" ? "R" : "$"}${Number(n || 0).toFixed(2)}`;
const B = (id, title) => ({ id, title: cut(title, 20) });

export const KINDS = {
  receipt: { name: "zq_form_receipt", title: "New receipt", cta: "🧾 Open receipt", label: "receipt", env: "ZQ_FLOW_RECEIPT" },
  invoice: { name: "zq_form_invoice", title: "New invoice", cta: "📄 Open invoice", label: "invoice", env: "ZQ_FLOW_INVOICE" },
  quote:   { name: "zq_form_quote",   title: "New quotation", cta: "📋 Open quotation", label: "quotation", env: "ZQ_FLOW_QUOTE" },
  expense: { name: "zq_form_expense", title: "Record expense", cta: "💸 Open expense", label: "expense", env: "ZQ_FLOW_EXPENSE" },
  stock:   { name: "zq_form_stock",   title: "Stock update", cta: "📦 Open stock form", label: "stock update", env: "ZQ_FLOW_STOCK" }
};
const TAP = { new_receipt: "receipt", new_invoice: "invoice", new_quote: "quote", record_expense: "expense", stock_in: "stock", stock_adjust: "stock",
  form_receipt: "receipt", form_invoice: "invoice", form_quote: "quote", form_expense: "expense", form_stock: "stock" };
export const EXPENSE_CATEGORIES = ["Transport", "Utilities", "Rent", "Salaries", "Supplies", "Stock purchase", "Maintenance", "Marketing", "Bank charges", "Food", "Other"];
const ROWS = 12;

// ═════════════════════════════════════════════════════════════════════════════
// FLOW JSON (what the setup script publishes) - labels ≤ 20 characters
//   Sales:   DETAILS (customer · date · time · note) → ITEMS (1-4 + bulk)
//            → ➕ MORE_ITEMS (5-8) → ➕ EXTRA_ITEMS (9-12).  Preview on any items screen.
//   Expense: one screen, with "More expenses" lines.   Stock: one screen, with "Many products" lines.
// ═════════════════════════════════════════════════════════════════════════════
const arrDecl = (ex) => ({ type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, description: { type: "string" } } }, __example__: ex });
const boolDecl = (ex) => ({ type: "boolean", __example__: ex });
const strDecl = (ex) => ({ type: "string", __example__: ex });
const footer = (label, payload) => ({ type: "Footer", label, "on-click-action": { name: "complete", payload } });
const ITEM_SCREENS = [["ITEMS", 1, 4], ["MORE_ITEMS", 5, 8], ["EXTRA_ITEMS", 9, 12]];
const DETAIL_FIELDS = ["branch", "client", "new_client", "date", "time", "discount", "note"];
const BULK_HELP = "One per line: name qty x price. e.g. Cement 10 x 12.50";

export function buildFlowJson(kind) {
  const k = KINDS[kind];
  if (!k) throw new Error(`Unknown form ${kind}`);
  const branch = { type: "Dropdown", name: "branch", label: "Branch", required: false, visible: "${data.show_branch}", "data-source": "${data.branches}" };
  const date = { type: "DatePicker", name: "date", label: "Date", required: true, "init-value": "${data.init_date}" };
  const time = { type: "TextInput", name: "time", label: "Time", required: false, "init-value": "${data.init_time}", "helper-text": "e.g. 14:30 - blank = now" };
  if (["receipt", "invoice", "quote"].includes(kind)) {
    const screens = [{
      id: "DETAILS", title: k.title,
      data: {
        intro: strDecl("Step 1 of 2: customer and date. Next you add the items."),
        show_branch: boolDecl(false), branches: arrDecl([{ id: "-", title: "Main branch" }]),
        show_discount: boolDecl(true),
        clients: arrDecl([{ id: "walkin", title: "Walk-in customer" }, { id: "new", title: "➕ New customer" }]),
        products: arrDecl([{ id: "p1", title: "Cement 50kg", description: "$12.50" }]),
        init_client: strDecl("walkin"), init_new_client: strDecl(""), init_date: strDecl("2027-01-02"), init_time: strDecl(""),
        init_discount: strDecl(""), init_note: strDecl(""), init_bulk: strDecl("")
      },
      layout: { type: "SingleColumnLayout", children: [
        { type: "TextBody", text: "${data.intro}" }, branch,
        { type: "Dropdown", name: "client", label: "Customer", required: true, "init-value": "${data.init_client}", "data-source": "${data.clients}" },
        { type: "TextInput", name: "new_client", label: "New customer name", required: false, "init-value": "${data.init_new_client}", "helper-text": "Only if they're not in the list above" },
        date, time,
        { type: "TextInput", name: "discount", label: "Discount %", required: false, visible: "${data.show_discount}", "init-value": "${data.init_discount}" },
        { type: "TextArea", name: "note", label: "Note", required: false, "init-value": "${data.init_note}", "helper-text": "Optional - shows on your reports" },
        { type: "Footer", label: "Next: add items", "on-click-action": { name: "navigate", next: { type: "screen", name: "ITEMS" }, payload: {} } }
      ] }
    }];
    const base = Object.fromEntries(DETAIL_FIELDS.map(f => [f, `\${screen.DETAILS.form.${f}}`]));
    ITEM_SCREENS.forEach(([id, a, b], si) => {
      const children = [{ type: "TextBody", text: si === 0 ? "Step 2 of 2: pick the items. Blank qty = 1, blank price = your list price." : `Items ${a} to ${b}. Tap Preview when you're done.` }];
      const payload = { ...base, bulk: si === 0 ? "${form.bulk}" : "${screen.ITEMS.form.bulk}" };
      ITEM_SCREENS.slice(0, si).forEach(([pid, pa, pb]) => { for (let i = pa; i <= pb; i++) for (const f of ["p", "q", "u"]) payload[`${f}${i}`] = `\${screen.${pid}.form.${f}${i}}`; });
      for (let i = a; i <= b; i++) {
        children.push({ type: "Dropdown", name: `p${i}`, label: `Item ${i}`, required: false, "data-source": "${screen.DETAILS.data.products}" });
        children.push({ type: "TextInput", name: `q${i}`, label: `Qty ${i}`, "input-type": "number", required: false });
        children.push({ type: "TextInput", name: `u${i}`, label: `Price ${i}`, "input-type": "number", required: false });
        for (const f of ["p", "q", "u"]) payload[`${f}${i}`] = `\${form.${f}${i}}`;
      }
      if (si === 0) children.push({ type: "TextArea", name: "bulk", label: "Bulk items", required: false, "init-value": "${screen.DETAILS.data.init_bulk}", "helper-text": BULK_HELP });
      if (si < ITEM_SCREENS.length - 1) children.push({ type: "EmbeddedLink", text: "➕ Add more items", "on-click-action": { name: "navigate", next: { type: "screen", name: ITEM_SCREENS[si + 1][0] }, payload: {} } });
      children.push(footer("Preview", payload));
      screens.push({ id, title: si === 0 ? "Items" : "More items", terminal: true, success: true, layout: { type: "SingleColumnLayout", children } });
    });
    return { version: "6.3", screens };
  }
  let data, children, payload;
  if (kind === "expense") {
    data = { show_branch: boolDecl(false), branches: arrDecl([{ id: "-", title: "Main branch" }]), categories: arrDecl(EXPENSE_CATEGORIES.map(c => ({ id: c, title: c }))),
      init_amount: strDecl(""), init_description: strDecl(""), init_date: strDecl("2027-01-02"), init_time: strDecl(""), init_bulk: strDecl("") };
    children = [branch,
      { type: "TextInput", name: "amount", label: "Amount", "input-type": "number", required: false, "init-value": "${data.init_amount}" },
      { type: "Dropdown", name: "category", label: "Category", required: true, "data-source": "${data.categories}" },
      { type: "TextInput", name: "description", label: "What for", required: false, "init-value": "${data.init_description}", "helper-text": "e.g. Diesel for delivery van" },
      { type: "RadioButtonsGroup", name: "method", label: "Paid with", required: true, "data-source": [{ id: "Cash", title: "💵 Cash" }, { id: "EcoCash", title: "📱 EcoCash" }, { id: "Bank", title: "🏦 Bank" }, { id: "Other", title: "Other" }] },
      date, time,
      { type: "TextArea", name: "bulk", label: "More expenses", required: false, "init-value": "${data.init_bulk}", "helper-text": "One per line: what + amount. e.g. Fuel 20 or Rent 300" }];
    payload = { branch: "${form.branch}", amount: "${form.amount}", category: "${form.category}", description: "${form.description}", method: "${form.method}", date: "${form.date}", time: "${form.time}", bulk: "${form.bulk}" };
  } else {
    data = { items: arrDecl([{ id: "i1", title: "Cement 50kg", description: "On hand: 40 bags" }]),
      modes: arrDecl([{ id: "in", title: "📥 Stock in (received)" }, { id: "count", title: "🎯 Counted - set exact" }, { id: "loss", title: "🔧 Loss / damage" }]),
      init_bulk: strDecl(""), init_note: strDecl("") };
    children = [
      { type: "RadioButtonsGroup", name: "mode", label: "What happened", required: true, "data-source": "${data.modes}" },
      { type: "Dropdown", name: "item", label: "Product", required: false, "data-source": "${data.items}" },
      { type: "TextInput", name: "qty", label: "Quantity", "input-type": "number", required: false, "helper-text": "Received, counted or lost" },
      { type: "TextInput", name: "cost", label: "Unit cost", "input-type": "number", required: false, "helper-text": "Stock in only - optional" },
      { type: "TextArea", name: "bulk", label: "Many products", required: false, "init-value": "${data.init_bulk}", "helper-text": "One per line: product qty @ cost. e.g. Cement 50kg 20 @ 9" },
      { type: "TextInput", name: "note", label: "Note", required: false, "init-value": "${data.init_note}" }];
    payload = { mode: "${form.mode}", item: "${form.item}", qty: "${form.qty}", cost: "${form.cost}", bulk: "${form.bulk}", note: "${form.note}" };
  }
  children.push(footer("Preview", payload));
  return { version: "6.3", screens: [{ id: "FORM", title: k.title, terminal: true, success: true, data, layout: { type: "SingleColumnLayout", children } }] };
}

// ═════════════════════════════════════════════════════════════════════════════
// Which forms are live
// ═════════════════════════════════════════════════════════════════════════════
let _ids = null, _idsAt = 0;
export async function flowIds() {
  if (_ids && Date.now() - _idsAt < 5 * 60000) return _ids;
  let saved = {};
  try { saved = (await settings().findOne({ _id: "zq_flows" })) || {}; } catch (_) {}
  _ids = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, process.env[v.env] || saved[k]?.id || ""]));
  _idsAt = Date.now();
  return _ids;
}
export function clearFlowCache() { _ids = null; }
const formsOff = () => /^(off|0|false|no)$/i.test(String(process.env.ZQ_FORMS || ""));

// ═════════════════════════════════════════════════════════════════════════════
// Context: business, caller, branches
// ═════════════════════════════════════════════════════════════════════════════
async function ctxFor(from) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const biz = await getBizForPhone(from);
  if (!biz) return null;
  let phone = digits(from); if (phone.startsWith("0")) phone = "263" + phone.slice(1);
  const caller = await (await M("userRole")).findOne({ businessId: biz._id, phone, pending: false }).lean().catch(() => null);
  if (!caller || caller.suspended || caller.locked) return null;
  return { biz, caller, phone };
}
const isOwner = (c) => c?.role === "owner";
async function branchesOf(biz) { try { return await (await M("branch")).find({ businessId: biz._id }).select("name").lean(); } catch (_) { return []; } }
const effectiveBranch = (caller, chosen, sessionBranch) => isOwner(caller) ? (isId(chosen) ? String(chosen) : (sessionBranch || null)) : (caller?.branchId ? String(caller.branchId) : null);

async function sessionTemp(phone) { try { return (await (await M("userSession")).findOne({ phone }).lean())?.tempData || {}; } catch (_) { return {}; } }
async function setTemp(phone, set = {}, unset = []) {
  try { await (await M("userSession")).updateOne({ phone }, { ...(Object.keys(set).length ? { $set: Object.fromEntries(Object.entries(set).map(([k, v]) => [`tempData.${k}`, v])) } : {}), ...(unset.length ? { $unset: Object.fromEntries(unset.map(k => [`tempData.${k}`, ""])) } : {}) }, { upsert: true }); } catch (_) {}
}

// ═════════════════════════════════════════════════════════════════════════════
// DATES & TIMES (Zimbabwe time; ZQ_TZ_OFFSET to change)
// ═════════════════════════════════════════════════════════════════════════════
const TZ = process.env.ZQ_TZ_OFFSET || "+02:00";
const TZ_MS = (() => { const m = TZ.match(/^([+-])(\d{2}):?(\d{2})$/); return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60000 : 0; })();
const localNow = () => new Date(Date.now() + TZ_MS);
const todayStr = () => localNow().toISOString().slice(0, 10);
const nowHM = () => localNow().toISOString().slice(11, 16);
const localParts = (d) => { const x = new Date(new Date(d).getTime() + TZ_MS).toISOString(); return { date: x.slice(0, 10), hm: x.slice(11, 16) }; };
export function parseTime(v) {
  const s = String(v ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return "";
  const m = s.match(/^(\d{1,2})(?:[:h.]?(\d{2}))?(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]); const mi = Number(m[2] || 0);
  if (m[3] === "pm" && h < 12) h += 12;
  if (m[3] === "am" && h === 12) h = 0;
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}
function dateStr(v) {
  const s = String(v ?? "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{10,13}$/.test(s)) return localParts(Number(s.length === 10 ? s + "000" : s)).date;   // older date pickers send a timestamp
  const d = new Date(s); return isNaN(d) ? "" : localParts(d).date;
}
/** date (required, blank → today) + time (optional: blank → now for today, 12:00 for other days) */
export function whenFrom(dateV, timeV) {
  const date = dateStr(dateV) || todayStr();
  if (date > todayStr()) return { err: "The date can't be in the future." };
  const t = parseTime(timeV);
  if (t === null) return { err: `I couldn't read the time *${cut(timeV, 20)}* - type it like _14:30_ or _2:30pm_, or leave it blank.` };
  const hm = t || (date === todayStr() ? nowHM() : "12:00");
  const at = new Date(`${date}T${hm}:00${TZ}`);
  if (isNaN(at)) return { err: "That date isn't valid." };
  const label = `${new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}${t ? `, ${t}` : ""}`;
  return { at, iso: at.toISOString(), date, time: t, label };
}

// ═════════════════════════════════════════════════════════════════════════════
// SEND A FORM (fresh, or pre-filled for ✏️ Fix / 🔁 Repeat)
// ═════════════════════════════════════════════════════════════════════════════
async function formData(kind, ctx, opts = {}) {
  const { biz, caller } = ctx;
  const pre = opts.prefill || {};
  const brs = await branchesOf(biz);
  const showBranch = isOwner(caller) && brs.length > 0;
  const branches = brs.length ? brs.slice(0, 50).map(b => ({ id: String(b._id), title: cut(b.name, 30) })) : [{ id: "-", title: "Main branch" }];
  const myBranch = effectiveBranch(caller, null, opts.targetBranchId);
  const common = { init_date: pre.date || todayStr(), init_time: pre.time || "" };
  if (["receipt", "invoice", "quote"].includes(kind)) {
    const Client = await M("client"), Product = await M("product");
    const clients = await Client.find({ businessId: biz._id }).sort({ updatedAt: -1 }).limit(90).lean().catch(() => []);
    if (isId(pre.client) && !clients.some(c => String(c._id) === pre.client)) {
      const c = await Client.findOne({ _id: pre.client, businessId: biz._id }).lean().catch(() => null);
      if (c) clients.unshift(c);
    }
    const prodQ = { businessId: biz._id, isActive: true, ...(myBranch ? { $or: [{ branchId: myBranch }, { branchId: null }, { branchId: { $exists: false } }] } : {}) };
    const products = await Product.find(prodQ).sort({ name: 1 }).limit(190).lean().catch(() => []);
    const list = [...(kind === "receipt" ? [{ id: "walkin", title: "Walk-in customer" }] : [{ id: "none", title: "- Choose the customer -" }]),
      { id: "new", title: "➕ New customer (type below)" },
      ...clients.filter(c => c.name || c.phone).map(c => ({ id: String(c._id), title: cut(c.name || c.phone, 30), ...(c.phone && c.name ? { description: cut(c.phone, 60) } : {}) }))].slice(0, 100);
    const initClient = list.some(c => c.id === pre.client) ? pre.client : list[0].id;
    return {
      intro: opts.prefill ? `✏️ Everything you entered is filled in. Change what's wrong, then tap Next and Preview again.` : `Step 1 of 2: customer and date. Next you add the items - you'll see a preview of the ${KINDS[kind].label} before it's saved.`,
      show_branch: showBranch, branches, show_discount: kind !== "receipt",
      clients: list,
      products: products.length
        ? products.map(p => ({ id: String(p._id), title: cut(p.name, 30), description: cut(`${money(p.unitPrice, biz.currency)}${p.isService ? " · service" : ""}`, 60) }))
        : [{ id: "-", title: "No saved products yet", description: "Type your items in Bulk items" }],
      init_client: initClient, init_new_client: pre.new_client || "", ...common,
      init_discount: pre.discount ? String(pre.discount) : "", init_note: pre.note || "", init_bulk: pre.bulk || ""
    };
  }
  if (kind === "expense") return { show_branch: showBranch, branches, categories: EXPENSE_CATEGORIES.map(c => ({ id: c, title: c })),
    init_amount: pre.amount ? String(pre.amount) : "", init_description: pre.description || "", ...common, init_bulk: pre.bulk || "" };
  const svc = await import("./stockService.js");
  const items = (await svc.listStockItems(biz._id, null, true)).filter(it => !myBranch || !it.branchId || String(it.branchId) === myBranch).slice(0, 190);
  const modes = [{ id: "in", title: "📥 Stock in (received)" }, { id: "count", title: "🎯 Counted - set exact" }, { id: "loss", title: "🔧 Loss / damage" }];
  if (opts.mode === "loss") modes.unshift(modes.pop());
  return { items: items.map(it => ({ id: String(it._id), title: cut(it.name, 30), description: cut(`On hand: ${Number(it.currentQty || 0)} ${it.unit || ""}`, 60) })), modes,
    init_bulk: pre.bulk || "", init_note: pre.note || "" };
}

export async function sendForm(from, kind, ctx, opts = {}) {
  const ids = await flowIds();
  const k = KINDS[kind];
  const data = await formData(kind, ctx, opts);
  if (kind === "stock" && !data.items.length) { await sendText(from, "📦 No tracked products yet. Add one under Stock Control → ➕ Track a Product first."); return true; }
  const token = `zqf.${kind}.${ctx.biz._id}.${Date.now().toString(36)}`;
  const sales = ["receipt", "invoice", "quote"].includes(kind);
  const body = opts.repeat ? `🔁 Your last ${k.label} is filled in with today's date. Change what you need, then Preview.`
    : opts.prefill ? `✏️ Everything you entered is filled in. Fix what's wrong, then tap Preview again.`
    : sales ? `Tap below: 1️⃣ customer & date, 2️⃣ items (➕ Add more items for more rows, or type many in Bulk items), then Preview. Nothing is saved until you tap Save.`
    : `Tap below, fill in the form, then Preview. Nothing is saved until you tap Save.`;
  await axios.post(`https://graph.facebook.com/${V}/${PNID()}/messages`, {
    messaging_product: "whatsapp", recipient_type: "individual", to: digits(from), type: "interactive",
    interactive: {
      type: "flow",
      header: { type: "text", text: cut(`${opts.prefill && !opts.repeat ? "✏️ Fix " : ""}${k.title} - ${ctx.biz.name || ""}`, 60) },
      body: { text: body },
      footer: { text: "Prefer questions one by one? Reply STEPS" },
      action: { name: "flow", parameters: { flow_message_version: "3", flow_token: token, flow_id: ids[kind], flow_cta: cut(opts.prefill && !opts.repeat ? "✏️ Fix the form" : k.cta, 20), flow_action: "navigate", flow_action_payload: { screen: sales ? "DETAILS" : "FORM", data } } }
    }
  }, { headers: { Authorization: `Bearer ${TOKEN()}` }, timeout: 15000 });
  await setTemp(ctx.phone, { zqForm: { kind, action: opts.action || `form_${kind}`, at: new Date(), targetBranchId: opts.targetBranchId || null } });
  return true;
}

// what to pre-fill when ✏️ Fix is tapped
const qtyTxt = (n) => String(Math.round(Number(n) * 1000) / 1000);
const itemLine = (it) => `${it.item} ${qtyTxt(it.qty)}${it.qtyUnit ? " " + it.qtyUnit : ""} x ${qtyTxt(it.unit)}${it.rateUnit ? "/" + it.rateUnit : ""}`;
async function prefillFor(kind, ctx, last) {
  const { biz } = ctx;
  const d = last?.d || {};
  if (["receipt", "invoice", "quote"].includes(kind)) {
    const sd = biz.sessionData || {};
    if (biz.sessionState === "creating_invoice_confirm" && sd.fromForm && sd.docType === kind && (sd.items || []).length) {
      const lp = sd.docDateISO ? localParts(sd.docDateISO) : { date: todayStr(), hm: "" };
      return { client: sd.clientId ? String(sd.clientId) : d.client, new_client: "", date: lp.date, time: sd.docTime || "",
        discount: sd.discountPercent || "", note: sd.docNote || "", bulk: sd.items.map(itemLine).join("\n") };
    }
    const Product = await M("product");
    const lines = [];
    for (let i = 1; i <= ROWS; i++) {
      if (!isId(d[`p${i}`])) continue;
      const pr = await Product.findOne({ _id: d[`p${i}`], businessId: biz._id }).lean().catch(() => null);
      if (pr) lines.push(`${pr.name} ${num(d[`q${i}`]) > 0 ? qtyTxt(num(d[`q${i}`])) : 1} x ${num(d[`u${i}`]) > 0 ? qtyTxt(num(d[`u${i}`])) : qtyTxt(pr.unitPrice || 0)}`);
    }
    const bulk = String(d.bulk ?? d.more ?? "").trim();
    return { client: d.client, new_client: d.new_client || "", date: dateStr(d.date), time: String(d.time || "").trim(), discount: d.discount || "", note: d.note || "", bulk: [...lines, ...(bulk ? [bulk] : [])].join("\n") };
  }
  if (kind === "expense") return { amount: d.amount || "", description: d.description || "", date: dateStr(d.date), time: String(d.time || "").trim(), bulk: String(d.bulk || "") };
  // stock: the picked product goes into the lines so nothing is lost
  let first = "";
  if (isId(d.item)) { const svc = await import("./stockService.js"); const it = await svc.getStockItem(d.item).catch(() => null); if (it) first = `${it.name} ${d.qty || ""}${num(d.cost) > 0 ? ` @ ${d.cost}` : ""}`.trim(); }
  return { bulk: [first, String(d.bulk || "").trim()].filter(Boolean).join("\n"), note: d.note || "" };
}

async function repeatLast(ctx) {
  const Invoice = await M("invoice");
  const q = { businessId: ctx.biz._id, reversed: { $ne: true }, ...(isOwner(ctx.caller) ? {} : { createdBy: ctx.phone }) };
  const doc = await Invoice.findOne(q).sort({ createdAt: -1 }).lean().catch(() => null);
  if (!doc || !(doc.items || []).length) return null;
  return { kind: doc.type || "invoice", prefill: { client: doc.clientId ? String(doc.clientId) : "", date: todayStr(), time: "", discount: doc.discountPercent || "", note: "",
    bulk: doc.items.map(it => itemLine({ item: it.item, qty: it.qty, unit: it.unit })).join("\n") } };
}

// ═════════════════════════════════════════════════════════════════════════════
// ENGINE HOOK: the taps that used to start the questions now open a form
// ═════════════════════════════════════════════════════════════════════════════
const SPECIAL = new Set(["form_fix", "form_repeat", "zform_save", "zform_cancel"]);
export async function handleFormsMessage({ from, action }) {
  const a = String(action || "").trim().toLowerCase();
  if (!a) return false;
  let phone = digits(from); if (phone.startsWith("0")) phone = "263" + phone.slice(1);
  try {
    // "STEPS" → the old questions, once
    if (/^(steps|step by step|type|questions)$/.test(a)) {
      const t = await sessionTemp(phone);
      if (!t.zqForm?.at || Date.now() - new Date(t.zqForm.at).getTime() > 60 * 60000) return false;
      await setTemp(phone, { zqFormSkip: t.zqForm.kind }, ["zqForm"]);
      const { handleIncomingMessage } = await import("./chatbotEngine.js");
      await handleIncomingMessage({ from, action: t.zqForm.action?.startsWith("form_") ? ({ receipt: "new_receipt", invoice: "new_invoice", quote: "new_quote", expense: "record_expense", stock: "stock_in" }[t.zqForm.kind]) : t.zqForm.action });
      return true;
    }
    if (SPECIAL.has(a)) return await handleSpecial(a, from, phone);
    const kind = TAP[a];
    if (!kind) return false;
    const why = (r) => { console.log(`[FORMS] ${a} from ${phone}: ${r} → old questions`); return false; };
    if (formsOff()) return why("ZQ_FORMS=off");
    const ids = await flowIds();
    if (!ids[kind]) return why(`no published "${KINDS[kind].name}" form yet - run: node scripts/zq-forms-setup.mjs`);
    const t = await sessionTemp(phone);
    if (t.zqFormSkip === kind) { await setTemp(phone, {}, ["zqFormSkip"]); return why("they replied STEPS"); }
    const ctx = await ctxFor(from);
    if (!ctx) return why("not a business user of an active business (or suspended)");
    if (ctx.biz.package === "trial" && (kind === "receipt" || kind === "quote")) return why("trial package - upgrade prompt");
    if (kind === "stock") { const svc = await import("./stockService.js"); if (!(await svc.isStockEnabled(ctx.biz._id))) return why("stock tracking is off"); }
    await sendForm(from, kind, ctx, { action: a, mode: a === "stock_adjust" ? "loss" : "in", targetBranchId: ctx.biz.sessionData?.targetBranchId || null });
    return true;
  } catch (e) {
    console.error(`[FORMS] ${a}: Meta refused the form → old questions:`, JSON.stringify(e?.response?.data?.error || e.message));
    if (SPECIAL.has(a)) { try { await sendButtons(from, { text: "⚠️ Sorry, that didn't work. Please start again from the menu.", buttons: [B("main_menu_back", "🏠 Main Menu")] }); } catch (_) {} return true; }
    return false;   // any problem → the old questions carry on
  }
}

async function handleSpecial(a, from, phone) {
  const menu = B("main_menu_back", "🏠 Main Menu");
  const ctx = await ctxFor(from);
  if (!ctx) { await sendButtons(from, { text: "⚠️ This is for business users only.", buttons: [menu] }); return true; }
  const t = await sessionTemp(phone);
  if (a === "zform_cancel") {
    await setTemp(phone, {}, ["zqPending"]);
    await sendButtons(from, { text: "❌ Cancelled - nothing was saved.", buttons: [menu] });
    return true;
  }
  if (a === "zform_save") {
    const p = t.zqPending;
    if (!p || Date.now() - new Date(p.at).getTime() > 6 * 3600000) { await sendButtons(from, { text: "ℹ️ There's nothing waiting to be saved (or it expired). Open a new form from the menu.", buttons: [menu] }); return true; }
    await setTemp(phone, {}, ["zqPending"]);
    return p.kind === "expense" ? await commitExpenses(p, ctx) : await commitStock(p, ctx);
  }
  const ids = await flowIds();
  if (a === "form_repeat") {
    const r = await repeatLast(ctx);
    if (!r) { await sendButtons(from, { text: "ℹ️ No earlier sale to repeat yet. Start a new one:", buttons: [B("new_receipt", "🧾 New Receipt"), B("new_invoice", "📄 New Invoice"), menu] }); return true; }
    if (formsOff() || !ids[r.kind]) { await sendButtons(from, { text: "ℹ️ Repeat needs the forms switched on. Use the Sales menu instead.", buttons: [menu] }); return true; }
    await sendForm(from, r.kind, ctx, { action: `form_${r.kind}`, prefill: r.prefill, repeat: true, targetBranchId: ctx.biz.sessionData?.targetBranchId || null });
    return true;
  }
  // form_fix
  const last = t.zqFormLast;
  const kind = last?.kind || (ctx.biz.sessionData?.fromForm ? ctx.biz.sessionData.docType : null);
  if (!kind || !KINDS[kind] || formsOff() || !ids[kind]) { await sendButtons(from, { text: "ℹ️ Nothing to fix - open a new form from the menu.", buttons: [menu] }); return true; }
  await sendForm(from, kind, ctx, { action: `form_${kind}`, prefill: await prefillFor(kind, ctx, last), targetBranchId: ctx.biz.sessionData?.targetBranchId || null });
  return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// WEBHOOK: a submitted form (interactive.nfm_reply) → PREVIEW (nothing saved yet)
// ═════════════════════════════════════════════════════════════════════════════
const fixBtns = (kind) => [B("form_fix", "✏️ Fix in form"), B(`form_${kind}`, "🆕 Start again"), B("main_menu_back", "🏠 Main Menu")];
const reopen = (kind, text) => ({ text, buttons: fixBtns(kind) });

export async function handleFlowReply({ from, json }) {
  let data = {};
  try { data = typeof json === "string" ? JSON.parse(json) : (json || {}); } catch (_) { return false; }
  const m = String(data.flow_token || "").match(/^zqf\.(receipt|invoice|quote|expense|stock)\.([a-f0-9]{24})\./);
  if (!m) return false;                                       // not one of our forms
  const kind = m[1];
  const say = async (o) => { try { o.buttons ? await sendButtons(from, o) : await sendText(from, o.text); } catch (e) { console.warn("[FORMS] reply:", e.message); } };
  try {
    const ctx = await ctxFor(from);
    if (!ctx || String(ctx.biz._id) !== m[2]) { await say({ text: "⚠️ That form is for another business or has expired. Open a new one from the menu." }); return true; }
    const t = await sessionTemp(ctx.phone);
    const { flow_token, ...raw } = data;
    await setTemp(ctx.phone, { zqFormLast: { kind, d: raw, at: new Date() } }, ["zqForm"]);
    if (["receipt", "invoice", "quote"].includes(kind)) return await saveSalesDoc(kind, data, ctx, t.zqForm, say);
    if (kind === "expense") return await previewExpenses(data, ctx, say);
    return await previewStock(data, ctx, say);
  } catch (e) {
    console.error("[FORMS] reply:", e.message);
    await say(reopen(kind, `❌ Something went wrong with that ${KINDS[kind].label}: ${cut(e.message, 120)}`));
    return true;
  }
}

async function saveSalesDoc(kind, d, ctx, pending, say) {
  const { biz, caller, phone } = ctx;
  const [Client, Product] = await Promise.all([M("client"), M("product")]);
  const when = whenFrom(d.date, d.time);
  if (when.err) { await say(reopen(kind, `❌ ${when.err}`)); return true; }
  // Customer
  let client = null;
  const cId = String(d.client || "");
  const typed = String(d.new_client || "").trim();
  if (cId === "walkin" && !typed) {
    client = await Client.findOne({ businessId: biz._id, name: "Walk-in customer" }).lean() || (await Client.create({ businessId: biz._id, name: "Walk-in customer" })).toObject?.();
  } else if (cId === "new" || (!isId(cId) && typed)) {
    const nm = typed.slice(0, 80);
    if (nm.length < 2) { await say(reopen(kind, "❌ You picked *New customer* - type their name in *New customer name*.")); return true; }
    client = await Client.findOne({ businessId: biz._id, name: new RegExp(`^${nm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }).lean()
      || (await Client.create({ businessId: biz._id, name: nm })).toObject?.();
  } else if (isId(cId)) {
    client = await Client.findOne({ _id: cId, businessId: biz._id }).lean();
  }
  if (!client?._id) { await say(reopen(kind, "❌ Choose the customer (or pick *New customer* and type the name).")); return true; }
  // Items: rows 1-12, then the bulk lines
  const picks = [];
  for (let i = 1; i <= ROWS; i++) if (isId(d[`p${i}`])) picks.push({ id: String(d[`p${i}`]), q: d[`q${i}`], u: d[`u${i}`] });
  const prods = picks.length ? await Product.find({ _id: { $in: picks.map(p => p.id) }, businessId: biz._id }).lean() : [];
  const items = [];
  for (const p of picks) {
    const pr = prods.find(x => String(x._id) === p.id);
    if (!pr) continue;
    const qty = num(p.q) > 0 ? num(p.q) : 1;
    const unit = num(p.u) > 0 ? num(p.u) : Number(pr.unitPrice || 0);
    items.push({ item: pr.name, qty, unit, isService: !!pr.isService, rateUnit: pr.rateUnit || null, source: "catalogue" });
  }
  const more = String(d.bulk ?? d.more ?? "").trim();
  let bad = [];
  if (more) {
    const { parseQuickItems } = await import("./invoiceHelpers.js");
    const r = parseQuickItems(more);
    bad = r.errors || [];
    for (const it of r.items) {
      if (!it.hadPrice || !(Number(it.unit) > 0)) {
        const pr = await Product.findOne({ businessId: biz._id, isActive: true, name: new RegExp(`^${it.item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }).lean();
        if (pr && Number(pr.unitPrice) > 0) it.unit = Number(pr.unitPrice);
      }
      items.push({ item: it.item, qty: it.qty, unit: it.unit, qtyUnit: it.qtyUnit || null, isService: !!it.isService, rateUnit: it.rateUnit || null, source: "custom" });
    }
  }
  if (!items.length) { await say(reopen(kind, "❌ Add at least one item: pick it in *Item 1*, or type it in *Bulk items* (e.g. _Cement 10 x 12.50_).")); return true; }
  const unpriced = items.filter(i => !(Number(i.unit) > 0));
  if (unpriced.length) { await say(reopen(kind, `❌ These items have no price: ${unpriced.map(i => `*${i.item}*`).join(", ")}.\n\nTap ✏️ Fix in form - everything you typed is kept - and add the price (e.g. _${unpriced[0].item} 2 x 15_).`)); return true; }
  // Hand over to the normal confirm step → Save & Generate → same save / number / PDF / alerts
  const { saveBizSafe } = await import("./bizHelpers.js");
  const disc = Math.min(100, Math.max(0, num(d.discount)));
  const prevBranch = pending?.targetBranchId || biz.sessionData?.targetBranchId || null;
  biz.sessionData = {
    docType: kind, items,
    clientId: String(client._id),
    targetBranchId: effectiveBranch(caller, d.branch, prevBranch),
    discountPercent: kind === "receipt" ? 0 : disc,
    vatPercent: 0,
    docNote: String(d.note || "").trim().slice(0, 500),
    docDateISO: when.iso, docDate: when.iso, docTime: when.time || "",
    fromForm: true
  };
  biz.sessionState = "creating_invoice_confirm";
  if (typeof biz.markModified === "function") biz.markModified("sessionData");
  await saveBizSafe(biz);
  await sendSalesPreview(phone, biz, [`👤 ${client.name || "Customer"}`, `🕒 ${when.label}`, ...(biz.sessionData.docNote ? [`📝 ${cut(biz.sessionData.docNote, 80)}`] : []), ...(bad.length ? [`⚠️ Skipped: ${bad.join("; ")}`] : [])].join("\n"));
  return true;
}

export async function sendSalesPreview(to, biz, extra = "") {
  const { buildDocPreviewText } = await import("./invoiceHelpers.js");
  const label = KINDS[biz.sessionData?.docType]?.label || "document";
  let text = `${buildDocPreviewText(biz, extra)}\n\n_Nothing is saved yet._ Check it, then choose:`;
  const { sendList } = await import("./metaSender.js");
  if (text.length > 3800) { await sendText(to, text); text = `👆 That's your ${label}. Save it, or fix it:`; }
  return sendList(to, { text, buttonLabel: "Save or fix", sections: [
    { title: "Save", rows: [{ id: "inv_generate_pdf", title: "✅ Save & send PDF", description: `Saves the ${label} and sends the PDF` }] },
    { title: "Change it", rows: [
      { id: "form_fix", title: "✏️ Fix in form", description: "Opens the form with everything filled in" },
      { id: "inv_add_item", title: "➕ Add items in chat", description: "Type more, e.g. Cement 10 x 12.50" },
      ...(biz.sessionData?.docType === "receipt" ? [] : [{ id: "inv_set_discount", title: "💸 Set discount %" }]),
      { id: "inv_set_vat", title: "🧾 Set VAT %" },
      { id: "inv_cancel", title: "❌ Cancel", description: "Nothing is saved" }] }
  ] });
}

// ── EXPENSES: form → preview → ✅ Save ───────────────────────────────────────
const catOf = (txt, fallback) => {
  const w = String(txt || "").trim().toLowerCase();
  return EXPENSE_CATEGORIES.find(c => w.startsWith(c.toLowerCase())) || fallback;
};
export function parseExpenseLines(text, fallbackCat) {
  const rows = [], bad = [];
  for (const raw of String(text || "").split(/[\n;]+/)) {
    const line = raw.trim().replace(/[,.]+$/, "");
    if (!line) continue;
    const m = line.match(/^(.*?)[\s:=\-]*(?:\$|usd\s*)?(\d+(?:[.,]\d{1,2})?)\s*(?:usd|\$)?$/i);
    if (!m || !(num(m[2].replace(",", ".")) > 0)) { bad.push(line); continue; }
    const description = m[1].trim() || fallbackCat;
    rows.push({ amount: num(m[2].replace(",", ".")), category: catOf(description, fallbackCat), description: cut(description, 300) });
  }
  return { rows, bad };
}
async function previewExpenses(d, ctx, say) {
  const { biz, caller, phone } = ctx;
  const category = EXPENSE_CATEGORIES.includes(d.category) ? d.category : "Other";
  const method = ["Cash", "EcoCash", "Bank", "Other"].includes(d.method) ? d.method : "Cash";
  const when = whenFrom(d.date, d.time);
  if (when.err) { await say(reopen("expense", `❌ ${when.err}`)); return true; }
  const rows = [];
  if (num(d.amount) > 0) rows.push({ amount: num(d.amount), category, description: cut(String(d.description || "").trim(), 300) || category });
  const { rows: more, bad } = parseExpenseLines(d.bulk, category);
  rows.push(...more);
  if (!rows.length) { await say(reopen("expense", `❌ Type the *Amount*, or list them in *More expenses* (e.g. _Fuel 20_).${bad.length ? `\n\nI couldn't read: ${bad.map(b => `_${cut(b, 40)}_`).join(", ")}` : ""}`)); return true; }
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const branchId = effectiveBranch(caller, d.branch, biz.sessionData?.targetBranchId || null);
  await setTemp(phone, { zqPending: { kind: "expense", rows, method, branchId, iso: when.iso, at: new Date() } });
  await say({ text: `💸 *Expense preview*\n📅 ${when.label} · ${method}\n\n${rows.map((r, i) => `${i + 1}. ${r.category}${r.description !== r.category ? ` - ${r.description}` : ""}: *${money(r.amount, biz.currency)}*`).join("\n")}\n─────────────────\n*TOTAL: ${money(total, biz.currency)}*${bad.length ? `\n⚠️ Skipped (no amount): ${bad.map(b => cut(b, 40)).join("; ")}` : ""}\n\n_Nothing is saved yet._`,
    buttons: [B("zform_save", rows.length > 1 ? `✅ Save all ${rows.length}` : "✅ Save"), B("form_fix", "✏️ Fix in form"), B("zform_cancel", "❌ Cancel")] });
  return true;
}
async function commitExpenses(p, ctx) {
  const { biz, phone } = ctx;
  const Expense = await M("expense");
  const when = new Date(p.iso);
  for (const r of p.rows) {
    const exp = new Expense({ businessId: biz._id, branchId: p.branchId || null, amount: r.amount, category: r.category, description: r.description, method: p.method, createdBy: phone, enteredAt: new Date() });
    exp.createdAt = when; exp.updatedAt = new Date();
    await exp.save({ timestamps: false });
  }
  const total = p.rows.reduce((s, r) => s + r.amount, 0);
  await sendButtons(phone, { text: `✅ *${p.rows.length === 1 ? "Expense saved" : `${p.rows.length} expenses saved`}*\n${p.rows.length === 1 ? `${p.rows[0].category} - ` : "Total "}*${money(total, biz.currency)}* (${p.method})\n📅 ${when.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`,
    buttons: [B("form_expense", "➕ Another expense"), B("main_menu_back", "🏠 Main Menu")] });
  return true;
}

// ── STOCK: form → preview → ✅ Save ──────────────────────────────────────────
function matchItem(items, name) {
  const n = String(name || "").trim().toLowerCase();
  if (!n) return null;
  const exact = items.filter(i => String(i.name).toLowerCase() === n);
  if (exact.length === 1) return exact[0];
  const starts = items.filter(i => String(i.name).toLowerCase().startsWith(n));
  if (starts.length === 1) return starts[0];
  const has = items.filter(i => String(i.name).toLowerCase().includes(n));
  return has.length === 1 ? has[0] : null;
}
async function previewStock(d, ctx, say) {
  const { biz, caller, phone } = ctx;
  const svc = await import("./stockService.js");
  const mode = ["in", "count", "loss"].includes(d.mode) ? d.mode : "in";
  const myBranch = effectiveBranch(caller, null, biz.sessionData?.targetBranchId || null);
  const all = (await svc.listStockItems(biz._id, null, true)).filter(it => !myBranch || !it.branchId || String(it.branchId) === myBranch);
  const rows = [], bad = [];
  if (isId(d.item)) {
    const it = await svc.getStockItem(d.item);
    if (!it || String(it.businessId) !== String(biz._id)) { await say(reopen("stock", "❌ Pick the product again.")); return true; }
    if (String(d.qty ?? "").trim() === "" || num(d.qty) < 0 || (mode !== "count" && !(num(d.qty) > 0))) { await say(reopen("stock", `❌ Type the quantity for *${it.name}*.`)); return true; }
    rows.push({ id: String(it._id), name: it.name, unit: it.unit || "", qty: num(d.qty), cost: num(d.cost) });
  }
  for (const raw of String(d.bulk || "").split(/[\n;]+/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(.+?)\s+(\d+(?:\.\d+)?)\s*(?:[a-z]+\s*)?(?:(?:@|x|×|at)\s*\$?(\d+(?:\.\d+)?))?\s*$/i);
    const it = m ? matchItem(all, m[1]) : null;
    if (!m || !it) { bad.push(cut(line, 40)); continue; }
    rows.push({ id: String(it._id), name: it.name, unit: it.unit || "", qty: num(m[2]), cost: num(m[3]) });
  }
  if (!rows.length) { await say(reopen("stock", `❌ Pick a *Product* and type the *Quantity*, or list them in *Many products* (e.g. _Cement 50kg 20 @ 9_).${bad.length ? `\n\nI couldn't match: ${bad.map(b => `_${b}_`).join(", ")} - use the names in your stock list.` : ""}`)); return true; }
  const lines = rows.map((r, i) => {
    const now = Number(all.find(x => String(x._id) === r.id)?.currentQty ?? 0);
    if (mode === "count") return `${i + 1}. *${r.name}*: counted ${r.qty} ${r.unit} (system says ${now})`;
    if (mode === "loss") return `${i + 1}. *${r.name}*: −${r.qty} ${r.unit} lost (${now} → ${Math.round((now - r.qty) * 100) / 100})`;
    return `${i + 1}. *${r.name}*: +${r.qty} ${r.unit}${r.cost > 0 ? ` @ ${money(r.cost, biz.currency)}` : ""} (${now} → ${Math.round((now + r.qty) * 100) / 100})`;
  });
  const note = String(d.note || "").trim().slice(0, 200);
  await setTemp(phone, { zqPending: { kind: "stock", mode, rows, note, at: new Date() } });
  await say({ text: `📦 *Stock preview - ${mode === "count" ? "🎯 Count" : mode === "loss" ? "🔧 Loss / damage" : "📥 Stock in"}*\n\n${lines.join("\n")}${note ? `\n📝 ${note}` : ""}${bad.length ? `\n⚠️ Not matched: ${bad.join("; ")}` : ""}\n\n_Nothing is saved yet._`,
    buttons: [B("zform_save", rows.length > 1 ? `✅ Save all ${rows.length}` : "✅ Save"), B("form_fix", "✏️ Fix in form"), B("zform_cancel", "❌ Cancel")] });
  return true;
}
async function commitStock(p, ctx) {
  const { biz, phone } = ctx;
  const svc = await import("./stockService.js");
  const out = [];
  for (const r of p.rows) {
    const item = await svc.getStockItem(r.id);
    if (!item || String(item.businessId) !== String(biz._id)) continue;
    const base = { businessId: biz._id, stockItemId: item._id, branchId: item.branchId || null, createdBy: phone, currency: biz.currency };
    if (p.mode === "count") {
      const live = await svc.recomputeItemQty(item._id);
      const delta = r.qty - Number(live ? live.currentQty : item.currentQty || 0);
      if (Math.abs(delta) > 0.0001) await svc.recordMovement({ ...base, type: "adjustment", qty: delta, reason: p.note || "Stock count" });
    } else if (p.mode === "loss") {
      await svc.recordMovement({ ...base, type: "wastage", qty: -Math.abs(r.qty), reason: p.note || "Loss / damage" });
    } else {
      await svc.recordMovement({ ...base, type: "purchase", qty: r.qty, unitCost: r.cost || 0, reason: p.note || "Stock in" });
    }
    const after = await svc.recomputeItemQty(item._id);
    out.push(`✅ *${item.name}*: on hand now *${Number(after?.currentQty ?? 0)}* ${item.unit || ""}`);
  }
  await sendButtons(phone, { text: out.length ? `📦 *Stock saved*\n${out.join("\n")}` : "⚠️ Nothing was saved - those products were not found.",
    buttons: [B("form_stock", "📦 Another update"), B("stock_menu", "📊 Stock Control"), B("main_menu_back", "🏠 Main Menu")] });
  return true;
}

export default { KINDS, buildFlowJson, flowIds, handleFormsMessage, handleFlowReply, sendForm, clearFlowCache, whenFrom, parseTime };
