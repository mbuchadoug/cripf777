// services/bizForms.js
// ═════════════════════════════════════════════════════════════════════════════
// 📝 ONE-SCREEN FORMS for business records (WhatsApp Flows, no data endpoint).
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
const ROWS = 5;

// ═════════════════════════════════════════════════════════════════════════════
// FLOW JSON (what the setup script publishes) - labels ≤ 20 characters
// ═════════════════════════════════════════════════════════════════════════════
const arrDecl = (ex) => ({ type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, description: { type: "string" } } }, __example__: ex });
const boolDecl = (ex) => ({ type: "boolean", __example__: ex });
const strDecl = (ex) => ({ type: "string", __example__: ex });
const footer = (label, payload) => ({ type: "Footer", label, "on-click-action": { name: "complete", payload } });

export function buildFlowJson(kind) {
  const k = KINDS[kind];
  if (!k) throw new Error(`Unknown form ${kind}`);
  const branch = { type: "Dropdown", name: "branch", label: "Branch", required: false, visible: "${data.show_branch}", "data-source": "${data.branches}" };
  let data, children, payload;
  if (["receipt", "invoice", "quote"].includes(kind)) {
    data = {
      intro: strDecl("Fill in what you can - you'll see a preview before it's saved."),
      show_branch: boolDecl(false), branches: arrDecl([{ id: "-", title: "Main branch" }]),
      show_discount: boolDecl(true),
      clients: arrDecl([{ id: "walkin", title: "Walk-in customer" }, { id: "new", title: "➕ New customer" }]),
      products: arrDecl([{ id: "p1", title: "Cement 50kg", description: "$12.50" }])
    };
    children = [{ type: "TextBody", text: "${data.intro}" }, branch,
      { type: "Dropdown", name: "client", label: "Customer", required: true, "data-source": "${data.clients}" },
      { type: "TextInput", name: "new_client", label: "New customer name", required: false, "helper-text": "Only if they're not in the list above" }];
    payload = { branch: "${form.branch}", client: "${form.client}", new_client: "${form.new_client}" };
    for (let i = 1; i <= ROWS; i++) {
      children.push({ type: "Dropdown", name: `p${i}`, label: `Item ${i}`, required: false, "data-source": "${data.products}" });
      children.push({ type: "TextInput", name: `q${i}`, label: `Qty ${i}`, "input-type": "number", required: false, "helper-text": "Blank = 1" });
      children.push({ type: "TextInput", name: `u${i}`, label: `Price ${i}`, "input-type": "number", required: false, "helper-text": "Blank = list price" });
      Object.assign(payload, { [`p${i}`]: `\${form.p${i}}`, [`q${i}`]: `\${form.q${i}}`, [`u${i}`]: `\${form.u${i}}` });
    }
    children.push(
      { type: "TextArea", name: "more", label: "Other items", required: false, "helper-text": "One per line: name qty x price, e.g. Cement 10 x 12.50" },
      { type: "TextInput", name: "discount", label: "Discount %", "input-type": "number", required: false, visible: "${data.show_discount}" },
      { type: "DatePicker", name: "date", label: "Date", required: false, "helper-text": "Blank = today" },
      { type: "TextArea", name: "note", label: "Note", required: false, "helper-text": "Optional - shows on your reports" });
    Object.assign(payload, { more: "${form.more}", discount: "${form.discount}", date: "${form.date}", note: "${form.note}" });
    children.push(footer("Preview", payload));
  } else if (kind === "expense") {
    data = { show_branch: boolDecl(false), branches: arrDecl([{ id: "-", title: "Main branch" }]), categories: arrDecl(EXPENSE_CATEGORIES.map(c => ({ id: c, title: c }))) };
    children = [branch,
      { type: "TextInput", name: "amount", label: "Amount", "input-type": "number", required: true },
      { type: "Dropdown", name: "category", label: "Category", required: true, "data-source": "${data.categories}" },
      { type: "TextInput", name: "description", label: "What for", required: false, "helper-text": "e.g. Diesel for delivery van" },
      { type: "RadioButtonsGroup", name: "method", label: "Paid with", required: true, "data-source": [{ id: "Cash", title: "💵 Cash" }, { id: "EcoCash", title: "📱 EcoCash" }, { id: "Bank", title: "🏦 Bank" }, { id: "Other", title: "Other" }] },
      { type: "DatePicker", name: "date", label: "Date", required: false, "helper-text": "Blank = today" }];
    payload = { branch: "${form.branch}", amount: "${form.amount}", category: "${form.category}", description: "${form.description}", method: "${form.method}", date: "${form.date}" };
    children.push(footer("Save expense", payload));
  } else {
    data = { items: arrDecl([{ id: "i1", title: "Cement 50kg", description: "On hand: 40 bags" }]),
      modes: arrDecl([{ id: "in", title: "📥 Stock in (received)" }, { id: "count", title: "🎯 Counted - set exact" }, { id: "loss", title: "🔧 Loss / damage" }]) };
    children = [
      { type: "RadioButtonsGroup", name: "mode", label: "What happened", required: true, "data-source": "${data.modes}" },
      { type: "Dropdown", name: "item", label: "Product", required: true, "data-source": "${data.items}" },
      { type: "TextInput", name: "qty", label: "Quantity", "input-type": "number", required: true, "helper-text": "Received, counted or lost" },
      { type: "TextInput", name: "cost", label: "Unit cost", "input-type": "number", required: false, "helper-text": "Stock in only - optional" },
      { type: "TextInput", name: "note", label: "Note", required: false }];
    payload = { mode: "${form.mode}", item: "${form.item}", qty: "${form.qty}", cost: "${form.cost}", note: "${form.note}" };
    children.push(footer("Save", payload));
  }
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
// SEND A FORM
// ═════════════════════════════════════════════════════════════════════════════
async function formData(kind, ctx, opts = {}) {
  const { biz, caller } = ctx;
  const brs = await branchesOf(biz);
  const showBranch = isOwner(caller) && brs.length > 0;
  const branches = brs.length ? brs.slice(0, 50).map(b => ({ id: String(b._id), title: cut(b.name, 30) })) : [{ id: "-", title: "Main branch" }];
  const myBranch = effectiveBranch(caller, null, opts.targetBranchId);
  if (["receipt", "invoice", "quote"].includes(kind)) {
    const Client = await M("client"), Product = await M("product");
    const clients = await Client.find({ businessId: biz._id }).sort({ updatedAt: -1 }).limit(95).lean().catch(() => []);
    const prodQ = { businessId: biz._id, isActive: true, ...(myBranch ? { $or: [{ branchId: myBranch }, { branchId: null }, { branchId: { $exists: false } }] } : {}) };
    const products = await Product.find(prodQ).sort({ name: 1 }).limit(100).lean().catch(() => []);
    return {
      intro: `Fill in what you can. You'll see a preview of the ${KINDS[kind].label} before it's saved.`,
      show_branch: showBranch, branches, show_discount: kind !== "receipt",
      clients: [...(kind === "receipt" ? [{ id: "walkin", title: "Walk-in customer" }] : []), { id: "new", title: "➕ New customer (type below)" },
        ...clients.filter(c => c.name || c.phone).map(c => ({ id: String(c._id), title: cut(c.name || c.phone, 30), ...(c.phone && c.name ? { description: cut(c.phone, 60) } : {}) }))].slice(0, 100),
      products: products.length
        ? products.map(p => ({ id: String(p._id), title: cut(p.name, 30), description: cut(`${money(p.unitPrice, biz.currency)}${p.isService ? " · service" : ""}`, 60) }))
        : [{ id: "-", title: "No saved products yet", description: "Type your items in Other items" }]
    };
  }
  if (kind === "expense") return { show_branch: showBranch, branches, categories: EXPENSE_CATEGORIES.map(c => ({ id: c, title: c })) };
  const svc = await import("./stockService.js");
  const items = (await svc.listStockItems(biz._id, null, true)).filter(it => !myBranch || !it.branchId || String(it.branchId) === myBranch).slice(0, 100);
  const modes = [{ id: "in", title: "📥 Stock in (received)" }, { id: "count", title: "🎯 Counted - set exact" }, { id: "loss", title: "🔧 Loss / damage" }];
  if (opts.mode === "loss") modes.unshift(modes.pop());
  return { items: items.map(it => ({ id: String(it._id), title: cut(it.name, 30), description: cut(`On hand: ${Number(it.currentQty || 0)} ${it.unit || ""}`, 60) })), modes };
}

export async function sendForm(from, kind, ctx, opts = {}) {
  const ids = await flowIds();
  const k = KINDS[kind];
  const data = await formData(kind, ctx, opts);
  if (kind === "stock" && !data.items.length) { await sendText(from, "📦 No tracked products yet. Add one under Stock Control → ➕ Track a Product first."); return true; }
  const token = `zqf.${kind}.${ctx.biz._id}.${Date.now().toString(36)}`;
  await axios.post(`https://graph.facebook.com/${V}/${PNID()}/messages`, {
    messaging_product: "whatsapp", recipient_type: "individual", to: digits(from), type: "interactive",
    interactive: {
      type: "flow",
      header: { type: "text", text: cut(`${k.title} - ${ctx.biz.name || ""}`, 60) },
      body: { text: kind === "stock" ? "Tap below, fill in one screen, then Save." : kind === "expense" ? "Tap below, fill in one screen, then Save expense." : `Tap below, fill in one screen, then Preview. Nothing is saved until you tap Generate.` },
      footer: { text: "Prefer questions one by one? Reply STEPS" },
      action: { name: "flow", parameters: { flow_message_version: "3", flow_token: token, flow_id: ids[kind], flow_cta: cut(k.cta, 20), flow_action: "navigate", flow_action_payload: { screen: "FORM", data } } }
    }
  }, { headers: { Authorization: `Bearer ${TOKEN()}` }, timeout: 15000 });
  await setTemp(ctx.phone, { zqForm: { kind, action: opts.action || `form_${kind}`, at: new Date(), targetBranchId: opts.targetBranchId || null } });
  return true;
}

// ═════════════════════════════════════════════════════════════════════════════
// ENGINE HOOK: the taps that used to start the questions now open a form
// ═════════════════════════════════════════════════════════════════════════════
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
    return false;   // any problem → the old questions carry on
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// WEBHOOK: a submitted form (interactive.nfm_reply)
// ═════════════════════════════════════════════════════════════════════════════
function dateFrom(v) {
  const s = String(v ?? "").trim();
  if (!s) return null;
  const d = /^\d{10,13}$/.test(s) ? new Date(Number(s.length === 10 ? s + "000" : s)) : new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00` : s);
  if (isNaN(d)) return null;
  d.setHours(12, 0, 0, 0);
  return d > new Date(Date.now() + 86400000) ? null : d;      // no future dates
}
const reopen = (kind, text) => ({ text, buttons: [B(`form_${kind}`, "🔁 Open form again"), B("main_menu_back", "🏠 Main Menu")] });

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
    await setTemp(ctx.phone, {}, ["zqForm"]);
    if (["receipt", "invoice", "quote"].includes(kind)) return await saveSalesDoc(kind, data, ctx, t.zqForm, say);
    if (kind === "expense") return await saveExpense(data, ctx, say);
    return await saveStock(data, ctx, say);
  } catch (e) {
    console.error("[FORMS] reply:", e.message);
    await say(reopen(kind, `❌ Something went wrong saving that ${KINDS[kind].label}: ${cut(e.message, 120)}`));
    return true;
  }
}

async function saveSalesDoc(kind, d, ctx, pending, say) {
  const { biz, caller, phone } = ctx;
  const [Client, Product] = await Promise.all([M("client"), M("product")]);
  // Customer
  let client = null;
  const cId = String(d.client || "");
  if (cId === "walkin") {
    client = await Client.findOne({ businessId: biz._id, name: "Walk-in customer" }).lean() || (await Client.create({ businessId: biz._id, name: "Walk-in customer" })).toObject?.();
  } else if (cId === "new" || (!isId(cId) && String(d.new_client || "").trim())) {
    const nm = String(d.new_client || "").trim().slice(0, 80);
    if (nm.length < 2) { await say(reopen(kind, "❌ You picked *New customer* - please type their name in *New customer name*.")); return true; }
    client = await Client.findOne({ businessId: biz._id, name: new RegExp(`^${nm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }).lean()
      || (await Client.create({ businessId: biz._id, name: nm })).toObject?.();
  } else if (isId(cId)) {
    client = await Client.findOne({ _id: cId, businessId: biz._id }).lean();
  }
  if (!client?._id) { await say(reopen(kind, "❌ Pick the customer.")); return true; }
  // Items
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
  const more = String(d.more || "").trim();
  let bad = [];
  if (more) {
    const { parseQuickItems } = await import("./invoiceHelpers.js");
    const r = parseQuickItems(more);
    bad = r.errors || [];
    for (const it of r.items) {
      if (!it.hadPrice) {
        const pr = await Product.findOne({ businessId: biz._id, isActive: true, name: new RegExp(`^${it.item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }).lean();
        if (pr && Number(pr.unitPrice) > 0) it.unit = Number(pr.unitPrice);
      }
      items.push({ item: it.item, qty: it.qty, unit: it.unit, qtyUnit: it.qtyUnit || null, isService: !!it.isService, rateUnit: it.rateUnit || null, source: "custom" });
    }
  }
  if (!items.length) { await say(reopen(kind, "❌ Add at least one item: pick it from *Item 1*, or type it in *Other items* (e.g. _Cement 10 x 12.50_).")); return true; }
  const unpriced = items.filter(i => !(Number(i.unit) > 0));
  if (unpriced.length) { await say(reopen(kind, `❌ These items have no price: ${unpriced.map(i => `*${i.item}*`).join(", ")}.\n\nType a price in the *Price* box, or write it in *Other items* like _${unpriced[0].item} 2 x 15_.`)); return true; }
  // Hand over to the normal preview → Generate → save / PDF / alerts
  const { saveBizSafe } = await import("./bizHelpers.js");
  const { sendDocPreview } = await import("./invoiceHelpers.js");
  const when = dateFrom(d.date);
  const disc = Math.min(100, Math.max(0, num(d.discount)));
  const prevBranch = pending?.targetBranchId || biz.sessionData?.targetBranchId || null;
  biz.sessionData = {
    docType: kind, items,
    clientId: String(client._id),
    targetBranchId: effectiveBranch(caller, d.branch, prevBranch),
    discountPercent: kind === "receipt" ? 0 : disc,
    vatPercent: 0,
    docNote: String(d.note || "").trim().slice(0, 500),
    ...(when ? { docDateISO: when.toISOString(), docDate: when.toISOString() } : { docDateISO: new Date(new Date().setHours(12, 0, 0, 0)).toISOString() }),
    fromForm: true
  };
  biz.sessionState = "creating_invoice_confirm";
  if (typeof biz.markModified === "function") biz.markModified("sessionData");
  await saveBizSafe(biz);
  await sendDocPreview(phone, biz, `📝 From your form${bad.length ? ` (skipped: ${bad.join("; ")})` : ""} · ${client.name || "Customer"} - check it, then tap Generate.`);
  return true;
}

async function saveExpense(d, ctx, say) {
  const { biz, caller, phone } = ctx;
  const amount = num(d.amount);
  if (!(amount > 0)) { await say(reopen("expense", "❌ Type the amount.")); return true; }
  const Expense = await M("expense");
  const category = EXPENSE_CATEGORIES.includes(d.category) ? d.category : "Other";
  const method = ["Cash", "EcoCash", "Bank", "Other"].includes(d.method) ? d.method : "Cash";
  const when = dateFrom(d.date) || new Date();
  const exp = new Expense({
    businessId: biz._id, branchId: effectiveBranch(caller, d.branch, biz.sessionData?.targetBranchId || null),
    amount, category, description: String(d.description || "").trim().slice(0, 300) || category, method,
    createdBy: phone, enteredAt: new Date()
  });
  exp.createdAt = when; exp.updatedAt = new Date();
  await exp.save({ timestamps: false });
  await say({ text: `✅ *Expense saved*\n${category} - *${money(amount, biz.currency)}* (${method})${exp.description && exp.description !== category ? `\n_${exp.description}_` : ""}\n📅 ${when.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`,
    buttons: [B("form_expense", "➕ Another expense"), B("main_menu_back", "🏠 Main Menu")] });
  return true;
}

async function saveStock(d, ctx, say) {
  const { biz, phone } = ctx;
  const svc = await import("./stockService.js");
  const item = isId(d.item) ? await svc.getStockItem(d.item) : null;
  if (!item || String(item.businessId) !== String(biz._id)) { await say(reopen("stock", "❌ Pick the product.")); return true; }
  const qty = num(d.qty);
  const note = String(d.note || "").trim().slice(0, 200);
  const base = { businessId: biz._id, stockItemId: item._id, branchId: item.branchId || null, createdBy: phone, currency: biz.currency };
  let line;
  if (d.mode === "count") {
    if (qty < 0) { await say(reopen("stock", "❌ Type the count (0 or more).")); return true; }
    const live = await svc.recomputeItemQty(item._id);
    const delta = qty - Number(live ? live.currentQty : item.currentQty || 0);
    if (Math.abs(delta) > 0.0001) await svc.recordMovement({ ...base, type: "adjustment", qty: delta, reason: note || "Stock count" });
    line = `🎯 Count set to *${qty}* ${item.unit || ""}${Math.abs(delta) > 0.0001 ? ` (${delta > 0 ? "+" : ""}${Math.round(delta * 100) / 100})` : " (no change)"}`;
  } else if (d.mode === "loss") {
    if (!(qty > 0)) { await say(reopen("stock", "❌ Type how many were lost or damaged.")); return true; }
    await svc.recordMovement({ ...base, type: "wastage", qty: -Math.abs(qty), reason: note || "Loss / damage" });
    line = `🔧 Loss recorded: −${qty} ${item.unit || ""}`;
  } else {
    if (!(qty > 0)) { await say(reopen("stock", "❌ Type how many you received.")); return true; }
    await svc.recordMovement({ ...base, type: "purchase", qty, unitCost: num(d.cost) || 0, reason: note || "Stock in" });
    line = `📥 Stock in: +${qty} ${item.unit || ""}${num(d.cost) > 0 ? ` @ ${money(num(d.cost), biz.currency)}` : ""}`;
  }
  const after = await svc.recomputeItemQty(item._id);
  await say({ text: `✅ *${item.name}*\n${line}\n📦 On hand now: *${Number(after?.currentQty ?? 0)}* ${item.unit || ""}`,
    buttons: [B("form_stock", "📦 Another update"), B("stock_menu", "📊 Stock Control"), B("main_menu_back", "🏠 Main Menu")] });
  return true;
}

export default { KINDS, buildFlowJson, flowIds, handleFormsMessage, handleFlowReply, sendForm, clearFlowCache };
