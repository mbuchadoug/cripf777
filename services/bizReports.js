// services/bizReports.js
// ═════════════════════════════════════════════════════════════════════════════
// Business money reports for ANY period, branch and set of clerks - used by the
// finance admin (routes/bizMoneyReports.js) and the company's own report link.
//
// Reads the SAME records the WhatsApp reports read (nothing new is stored):
//   money in   Invoice(type=receipt) · InvoicePayment · CashIncome · RecurringPayment
//   money out  Expense · RecurringExpense · CashPayout (payouts + owner drawings)
//   info       Invoice(type=invoice) raised + still owed · CashHandover (custody only)
// Reversed records are left out. A record belongs to the clerk who recorded it
// (createdBy, else recordedBy; payouts: the till it came from, else the recorder).
//
//   periodFrom({ period, year, term, quarter, month, from, to })  → { start, end, label }
//   buildBizReport({ biz, start, end, branchId, clerks })         → totals, byClerk, byBranch, byMonth, categories, rows
//   buildBizLedger({ biz, start, end, branchId, clerks })         → { opening, rows (running balance), closing }
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";

const DRAW_RE = /draw|owner|personal|private|director/i;
const M = async (n) => (await import(`../models/${n}.js`)).default;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const digits = (p) => String(p || "").replace(/\D+/g, "");

// ── Periods ──────────────────────────────────────────────────────────────────
// Terms follow the Zimbabwe school year (Jan–Apr, May–Aug, Sep–Dec).
export const TERMS = { 1: [0, 3], 2: [4, 7], 3: [8, 11] };
export function periodFrom(q = {}) {
  const now = new Date();
  const year = Number(q.year) || now.getFullYear();
  const p = String(q.period || "year");
  const span = (m1, m2, label) => ({ start: new Date(year, m1, 1, 0, 0, 0, 0), end: new Date(year, m2 + 1, 0, 23, 59, 59, 999), label });
  if (p === "custom" && q.from && q.to) {
    const start = new Date(q.from); start.setHours(0, 0, 0, 0);
    const end = new Date(q.to); end.setHours(23, 59, 59, 999);
    if (!isNaN(start) && !isNaN(end) && start <= end) return { start, end, label: `${fmtDay(start)} – ${fmtDay(end)}`, key: "custom" };
  }
  if (p === "term") { const t = TERMS[Number(q.term)] ? Number(q.term) : 1; return { ...span(...TERMS[t], `Term ${t} ${year} (${MONTHS[TERMS[t][0]]}–${MONTHS[TERMS[t][1]]})`), key: "term" }; }
  if (p === "quarter") { const k = Math.min(4, Math.max(1, Number(q.quarter) || 1)); return { ...span((k - 1) * 3, k * 3 - 1, `Q${k} ${year}`), key: "quarter" }; }
  if (p === "month") { const m = Math.min(11, Math.max(0, (Number(q.month) || now.getMonth() + 1) - 1)); return { ...span(m, m, `${MONTHS[m]} ${year}`), key: "month" }; }
  return { ...span(0, 11, `Year ${year}`), key: "year" };
}
export const fmtDay = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

// ── Collect every money record in the window as one flat list ───────────────
async function collect({ biz, start, end, branchId = null, clerks = [] }) {
  const [Invoice, InvoicePayment, Expense] = await Promise.all([M("invoice"), M("invoicePayment"), M("expense")]);
  const opt = async (n) => { try { return await M(n); } catch (_) { return null; } };
  const [CashIncome, CashPayout, CashHandover, RecurringPayment, RecurringExpense, RecurringAccount] =
    await Promise.all(["cashIncome", "cashPayout", "cashHandover", "recurringPayment", "recurringExpense", "recurringAccount"].map(opt));
  const bq = { businessId: biz._id, ...(branchId ? { branchId } : {}) };
  const cr = { $gte: start, $lte: end };
  const notRev = { reversed: { $ne: true } };
  const safe = (p) => Promise.resolve(p).catch(() => []);
  const [receipts, payments, income, expenses, payouts, handovers, invoices, rbPay, rbExp] = await Promise.all([
    safe(Invoice.find({ ...bq, type: "receipt", createdAt: cr }).select("number total createdBy recordedBy branchId createdAt items").lean()),
    safe(InvoicePayment.find({ ...bq, ...notRev, createdAt: cr }).select("amount method receiptNumber createdBy branchId createdAt").lean()),
    CashIncome ? safe(CashIncome.find({ ...bq, ...notRev, createdAt: cr }).lean()) : [],
    safe(Expense.find({ ...bq, ...notRev, createdAt: cr }).select("amount description category createdBy recordedBy branchId createdAt").lean()),
    CashPayout ? safe(CashPayout.find({ ...bq, ...notRev, date: cr }).lean()) : [],
    CashHandover ? safe(CashHandover.find({ ...bq, ...notRev, handoverAt: cr }).lean()) : [],
    safe(Invoice.find({ ...bq, type: "invoice", createdAt: cr }).select("total balance createdBy branchId").lean()),
    RecurringPayment ? safe(RecurringPayment.find({ businessId: biz._id, date: cr }).lean()) : [],
    RecurringExpense ? safe(RecurringExpense.find({ businessId: biz._id, date: cr }).lean()) : []
  ]);
  // Recurring records have no branch: it lives on the parent account
  let acctBranch = {};
  if ((rbPay.length || rbExp.length) && RecurringAccount) {
    const ids = [...new Set([...rbPay, ...rbExp].map(r => String(r.accountId || "")).filter(Boolean))];
    const accts = await safe(RecurringAccount.find({ _id: { $in: ids } }).select("name branchId").lean());
    acctBranch = Object.fromEntries(accts.map(a => [String(a._id), { b: a.branchId ? String(a.branchId) : "", n: a.name || "Account" }]));
  }
  const rows = [];
  const add = (o) => rows.push({ ...o, amount: r2(o.amount), branchId: o.branchId ? String(o.branchId) : "", by: digits(o.by) });
  for (const r of receipts) add({ at: r.createdAt, kind: "sale", label: "Cash sale", detail: [r.number, (r.items || []).slice(0, 2).map(i => i.item || i.name).filter(Boolean).join(", ")].filter(Boolean).join(" · "), amount: r.total, dir: 1, branchId: r.branchId, by: r.createdBy || r.recordedBy });
  for (const p of payments) add({ at: p.createdAt, kind: "invpay", label: "Invoice payment", detail: [p.receiptNumber, p.method].filter(Boolean).join(" · "), amount: p.amount, dir: 1, branchId: p.branchId, by: p.createdBy });
  for (const i of income) add({ at: i.createdAt, kind: "income", label: i.category || "Other income", detail: i.description || "", amount: i.amount, dir: 1, branchId: i.branchId, by: i.createdBy });
  for (const p of rbPay) { const a = acctBranch[String(p.accountId)] || {}; add({ at: p.date, kind: "billing", label: "Billing payment", detail: [a.n, p.method].filter(Boolean).join(" · "), amount: p.amount, dir: 1, branchId: a.b, by: p.createdBy }); }
  for (const e of expenses) add({ at: e.createdAt, kind: "expense", label: "Expense", category: (e.category || "General").trim() || "General", detail: [e.category, e.description].filter(Boolean).join(" · "), amount: e.amount, dir: -1, branchId: e.branchId, by: e.createdBy || e.recordedBy });
  for (const e of rbExp) { const a = acctBranch[String(e.accountId)] || {}; add({ at: e.date, kind: "expense", label: "Unit expense", category: (e.category || "Property").trim() || "Property", detail: [a.n, e.description].filter(Boolean).join(" · "), amount: e.amount, dir: -1, branchId: a.b, by: e.createdBy }); }
  for (const p of payouts) {
    const draw = DRAW_RE.test(p.reason || "");
    add({ at: p.date || p.createdAt, kind: draw ? "drawing" : "payout", label: draw ? "Owner drawing" : "Payout", detail: `${p.reason || ""}${p.paidToName ? " → " + p.paidToName : ""}`, amount: p.amount, dir: -1, branchId: p.branchId, by: p.fromPhone || p.createdBy || p.recordedBy });
  }
  let rowsF = rows;
  const want = new Set((clerks || []).map(digits).filter(Boolean));
  if (branchId) rowsF = rowsF.filter(r => r.branchId === String(branchId));
  if (want.size) rowsF = rowsF.filter(r => want.has(r.by));
  const invF = want.size ? invoices.filter(i => want.has(digits(i.createdBy))) : invoices;
  const hoF = want.size ? handovers.filter(h => want.has(digits(h.outgoingPhone)) || want.has(digits(h.incomingPhone))) : handovers;
  rowsF.sort((a, b) => new Date(a.at) - new Date(b.at));
  return { rows: rowsF, invoices: invF, handovers: hoF };
}

// Staff + branch names (for labels)
async function names(biz) {
  const out = { staff: {}, branches: {} };
  try { const UR = await M("userRole"); (await UR.find({ businessId: biz._id }).select("phone name role branchId").lean()).forEach(s => { out.staff[digits(s.phone)] = { name: s.name || s.phone, role: s.role || "", branchId: s.branchId ? String(s.branchId) : "" }; }); } catch (_) {}
  try { const Br = await M("branch"); (await Br.find({ businessId: biz._id }).select("name").lean()).forEach(b => { out.branches[String(b._id)] = b.name; }); } catch (_) {}
  return out;
}

const blank = () => ({ sales: 0, invoicePayments: 0, otherIncome: 0, billing: 0, moneyIn: 0, expenses: 0, payouts: 0, drawings: 0, moneyOut: 0, profit: 0, net: 0, count: 0 });
function bump(t, r) {
  const k = { sale: "sales", invpay: "invoicePayments", income: "otherIncome", billing: "billing", expense: "expenses", payout: "payouts", drawing: "drawings" }[r.kind];
  if (!k) return;
  t[k] = r2(t[k] + r.amount); t.count++;
  if (r.dir > 0) t.moneyIn = r2(t.moneyIn + r.amount); else t.moneyOut = r2(t.moneyOut + r.amount);
  t.profit = r2(t.moneyIn - t.expenses);                 // money made after running costs
  t.net = r2(t.moneyIn - t.moneyOut);                    // after payouts + owner drawings too
}

/** Summary for the period: totals + by clerk / branch / month + expense categories. */
export async function buildBizReport({ biz, start, end, branchId = null, clerks = [] }) {
  const [{ rows, invoices, handovers }, nm] = await Promise.all([collect({ biz, start, end, branchId, clerks }), names(biz)]);
  const totals = blank(), byClerk = {}, byBranch = {}, byMonth = {}, categories = {};
  for (const r of rows) {
    bump(totals, r);
    const ck = r.by || "-";
    (byClerk[ck] = byClerk[ck] || { phone: ck, name: nm.staff[ck]?.name || (ck === "-" ? "Not recorded" : ck), role: nm.staff[ck]?.role || "", ...blank() }) && bump(byClerk[ck], r);
    const bk = r.branchId || "-";
    (byBranch[bk] = byBranch[bk] || { id: bk, name: nm.branches[bk] || (bk === "-" ? "Whole business" : "Branch"), ...blank() }) && bump(byBranch[bk], r);
    const d = new Date(r.at), mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    (byMonth[mk] = byMonth[mk] || { key: mk, label: `${MONTHS[d.getMonth()]} ${d.getFullYear()}`, ...blank() }) && bump(byMonth[mk], r);
    if (r.kind === "expense") categories[r.category] = r2((categories[r.category] || 0) + r.amount);
  }
  // Every month of the period shows, even the quiet ones
  for (let d = new Date(start.getFullYear(), start.getMonth(), 1); d <= end; d.setMonth(d.getMonth() + 1)) {
    const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    byMonth[mk] = byMonth[mk] || { key: mk, label: `${MONTHS[d.getMonth()]} ${d.getFullYear()}`, ...blank() };
  }
  const invoiced = r2(invoices.reduce((s, i) => s + (i.total || 0), 0));
  const owed = r2(invoices.reduce((s, i) => s + Math.max(0, i.balance || 0), 0));
  return {
    totals: { ...totals, invoiced, owed, handovers: handovers.length, handedOver: r2(handovers.reduce((s, h) => s + (h.amountCounted || 0), 0)) },
    byClerk: Object.values(byClerk).sort((a, b) => b.moneyIn - a.moneyIn),
    byBranch: Object.values(byBranch).sort((a, b) => b.moneyIn - a.moneyIn),
    byMonth: Object.values(byMonth).sort((a, b) => a.key.localeCompare(b.key)),
    categories: Object.entries(categories).sort((a, b) => b[1] - a[1]),
    rows, names: nm
  };
}

/** Running-balance ledger (like a bank statement) for the same filters. */
export async function buildBizLedger({ biz, start, end, branchId = null, clerks = [] }) {
  const from0 = new Date(biz.createdAt || "2020-01-01"); from0.setHours(0, 0, 0, 0);
  const before = new Date(start.getTime() - 1);
  const [prev, cur, nm] = await Promise.all([
    before > from0 ? collect({ biz, start: from0, end: before, branchId, clerks }) : { rows: [] },
    collect({ biz, start, end, branchId, clerks }),
    names(biz)
  ]);
  const opening = r2(prev.rows.reduce((s, r) => s + r.dir * r.amount, 0));
  let bal = opening, tin = 0, tout = 0;
  const rows = cur.rows.map(r => {
    bal = r2(bal + r.dir * r.amount);
    if (r.dir > 0) tin = r2(tin + r.amount); else tout = r2(tout + r.amount);
    return { ...r, balance: bal, who: nm.staff[r.by]?.name || r.by || "-", branch: nm.branches[r.branchId] || (r.branchId ? "Branch" : "-") };
  });
  return { opening, rows, closing: bal, moneyIn: tin, moneyOut: tout, names: nm };
}

/** Everything for one business's pickers: staff + branches. */
export async function listPeople(biz) {
  const nm = await names(biz);
  return {
    staff: Object.entries(nm.staff).map(([phone, s]) => ({ phone, ...s })).sort((a, b) => a.name.localeCompare(b.name)),
    branches: Object.entries(nm.branches).map(([id, name]) => ({ id, name }))
  };
}

export const _isObjectId = (s) => mongoose.isValidObjectId(String(s || ""));
export default { periodFrom, buildBizReport, buildBizLedger, listPeople, TERMS };
