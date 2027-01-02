// services/jobCards.js
// ═════════════════════════════════════════════════════════════════════════════
// 🛠 JOB CARDS - staff of a business raise "what needs fixing" on WhatsApp (or
// the web), one person is RESPONSIBLE, and it is tracked until it is fixed and
// confirmed. Everyone on the card can chat on it. Days open are counted, and
// overdue cards remind the responsible person daily, then the owner/managers.
//
// WhatsApp (chatbotEngine hook, before everything else):
//   "job card" / "job cards" / "report issue" / menu row 🛠 Job Cards → jc_home
//   ➕ Raise → what needs fixing (typed) → priority → photo (optional) → who fixes it
//   Card buttons: ✅ Mark Fixed · 🔧 Working On It · 💬 Reply · 👍 Confirm · 🔁 Not Fixed · 👤 Reassign
// Templates outside 24 h (services/zqLeadAlerts.js sendFirst), falling back to
// the approved zq_request_update button template (assuredDesk.notifyAny):
//   zq_jobcard_assigned [ref, where, issue, priority]   ✅ Mark Fixed · 🔧 Working On It · 💬 Reply
//   zq_jobcard_update   [ref, issue, update]             📂 View · 💬 Reply
//   zq_jobcard_overdue  [ref, issue, responsible, days]  ✅ Mark Fixed · 🔧 Working On It · 💬 Reply
// Storage: collection zq_jobcards (one document per card, history inside).
// ═════════════════════════════════════════════════════════════════════════════
import mongoose from "mongoose";
import { sendText, sendButtons, sendList } from "./metaSender.js";

const col = () => mongoose.connection.collection("zq_jobcards");
const settings = () => mongoose.connection.collection("zq_settings");
const M = async (n) => (await import(`../models/${n}.js`)).default;
const digits = (p) => String(p || "").replace(/\D+/g, "");
export const normPhone = (p) => { let d = digits(p); if (d.startsWith("0") && d.length === 10) d = "263" + d.slice(1); return d; };
const cut = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const oneLine = (s) => String(s || "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
const B = (id, title) => ({ id: String(id).slice(0, 200), title: cut(title, 20) });
const R = (id, title, description) => ({ id: String(id).slice(0, 200), title: cut(title, 24), ...(description ? { description: cut(description, 72) } : {}) });
const isId = (s) => /^[a-f0-9]{24}$/i.test(String(s || ""));
const oid = (s) => new mongoose.Types.ObjectId(String(s));
const SITE = () => String(process.env.ZQ_ADMIN_URL || process.env.BASE_URL || "https://cripfcnt.com").replace(/\/+$/, "");
const DAY = 86400000;

export const PRIORITY = {
  urgent: { label: "🔴 Urgent", days: 1 },
  high:   { label: "🟠 High",   days: 3 },
  normal: { label: "🟢 Normal", days: 7 },
  low:    { label: "⚪ Low",    days: 14 }
};
export const STATUS = {
  open:        "🆕 Open",
  in_progress: "🔧 Being fixed",
  fixed:       "✅ Fixed - waiting for confirmation",
  closed:      "🏁 Closed",
  reopened:    "🔁 Reopened - not fixed"
};
const OPEN = ["open", "in_progress", "reopened"];
const MANAGER = ["owner", "admin", "manager"];

// ── Who may do what with job cards (set on the web: Finance → 👥 Team & permissions)
//    Business staff (UserRole) get a default from their role; anyone can be
//    changed. "Job cards only" members are NOT business users: they never see
//    sales, money or reports - only job cards.
export const PERMS = {
  manage:    { label: "👔 Manage - see all, assign, close", can: { raise: true, fix: true, all: true } },
  raise_fix: { label: "🔧 Raise & fix - can be given jobs",  can: { raise: true, fix: true, all: false } },
  raise:     { label: "🙋 Raise only - report problems",     can: { raise: true, fix: false, all: false } },
  none:      { label: "⛔ No job cards",                      can: { raise: false, fix: false, all: false } }
};
export const defaultPerm = (role) => MANAGER.includes(role) ? "manage" : "raise_fix";
const people = () => mongoose.connection.collection("zq_jobcard_people");
const pid = (businessId, phone) => `${businessId}:${normPhone(phone)}`;
/** Job-card people of a business: staff overrides + "job cards only" members. */
export async function jobPeople(businessId) {
  try { return await people().find({ businessId: isId(businessId) ? oid(businessId) : businessId }).toArray(); } catch (_) { return []; }
}
export async function setPerson(businessId, phone, set = {}) {
  const p = normPhone(phone);
  if (!p || p.length < 11) throw new Error("Enter a WhatsApp number, e.g. 0772 123 456");
  const bid = isId(businessId) ? oid(businessId) : businessId;
  await people().updateOne({ _id: pid(businessId, p) }, { $set: { businessId: bid, phone: p, ...set, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true });
  return p;
}
export async function removePerson(businessId, phone) {
  await people().deleteOne({ _id: pid(businessId, phone), kind: "member" });
}
export const daysOpen = (j) => Math.max(0, Math.floor(((j.closedAt ? new Date(j.closedAt) : j.fixedAt && j.status === "fixed" ? new Date(j.fixedAt) : new Date()) - new Date(j.createdAt)) / DAY));
export const isOverdue = (j) => OPEN.includes(j.status) && j.dueAt && new Date(j.dueAt) < new Date();

// ── People ───────────────────────────────────────────────────────────────────
/** Which business + role is this number in? Active business first. */
export async function bizForPhone(phone) {
  const p = normPhone(phone);
  try {
    const [UR, US, Biz] = await Promise.all([M("userRole"), M("userSession"), M("business")]);
    const sess = await US.findOne({ phone: p }).select("activeBusinessId").lean().catch(() => null);
    let role = sess?.activeBusinessId ? await UR.findOne({ phone: p, businessId: sess.activeBusinessId, pending: false }).lean() : null;
    if (!role) role = await UR.findOne({ phone: p, pending: false }).sort({ updatedAt: -1 }).lean();
    if (role && !role.suspended && !role.locked) {
      const over = await people().findOne({ _id: pid(role.businessId, p) }).catch(() => null);
      const biz = await Biz.findById(role.businessId).lean();
      if (biz) return { biz, role: { ...role, perm: over?.perm || defaultPerm(role.role) } };
    }
    // "Job cards only" member (not a business user)
    const mem = await people().find({ phone: p, kind: "member", active: { $ne: false } }).sort({ updatedAt: -1 }).limit(1).toArray().catch(() => []);
    if (mem[0]) {
      const biz = await Biz.findById(mem[0].businessId).lean();
      if (biz) return { biz, role: { phone: p, name: mem[0].name, role: "member", branchId: mem[0].branchId || null, perm: mem[0].perm || "raise_fix", member: true } };
    }
    return null;
  } catch (_) { return null; }
}
export async function staffOf(businessId) {
  let staff = [];
  try { staff = (await (await M("userRole")).find({ businessId, pending: false }).lean()).filter(s => !s.suspended && !s.locked).map(s => ({ phone: normPhone(s.phone), name: s.name || s.phone, role: s.role || "clerk", branchId: s.branchId ? String(s.branchId) : "" })); }
  catch (_) {}
  const ppl = await jobPeople(businessId);
  const over = Object.fromEntries(ppl.map(x => [x.phone, x]));
  staff = staff.map(s => ({ ...s, perm: over[s.phone]?.perm || defaultPerm(s.role) }));
  for (const m of ppl) if (m.kind === "member" && m.active !== false && !staff.some(s => s.phone === m.phone))
    staff.push({ phone: m.phone, name: m.name || m.phone, role: "member", branchId: m.branchId ? String(m.branchId) : "", perm: m.perm || "raise_fix", member: true });
  return staff.filter(s => s.perm !== "none");
}
async function branchName(branchId) {
  if (!branchId || !isId(branchId)) return "";
  try { return (await (await M("branch")).findById(branchId).select("name").lean())?.name || ""; } catch (_) { return ""; }
}
const managersOf = (staff) => staff.filter(s => s.perm === "manage");
const canManage = (role) => (role?.perm || defaultPerm(role?.role)) === "manage";
const canRaise = (role) => !!PERMS[role?.perm || defaultPerm(role?.role)]?.can.raise;
const nameOf = (staff, phone) => staff.find(s => s.phone === normPhone(phone))?.name || phone;

// ── Sending (inside 24 h: buttons · outside: job card template → zq_request_update) ──
async function notify(to, { tpl, vars, payloads, text, buttons, ref = "Job card", line }) {
  const p = normPhone(to);
  if (!p) return "failed";
  try {
    const A = await import("./assuredDesk.js");
    if (!(await A.inWindow(p)) && tpl) {
      try {
        const LA = await import("./zqLeadAlerts.js");
        const r = await LA.sendFirst(p, [{ name: tpl, vars: vars.map(v => cut(oneLine(v) || "-", 300)), payloads }]);
        if (r.ok) return "template";
      } catch (e) { console.warn(`[JOBCARD] ${tpl} → ${p}: ${e.message}`); }
    }
    return await A.notifyAny(p, { text, buttons, ref, line: line || oneLine(text) });
  } catch (e) {
    console.warn(`[JOBCARD] notify → ${p}: ${e.message}`);
    try { await sendText(p, text); return "text"; } catch (_) { return "failed"; }
  }
}
async function say(to, text) { try { await sendText(to, String(text).slice(0, 4000)); return true; } catch (e) { console.warn("[JOBCARD] text:", e.message); return false; } }
async function ask(to, text, buttons) {
  try { await sendButtons(to, { text: String(text).slice(0, 1020), buttons: buttons.filter(Boolean).slice(0, 3) }); return true; }
  catch (e) { console.warn("[JOBCARD] buttons:", e.message); return say(to, text); }
}
async function pick(to, text, rows) {
  try { await sendList(to, String(text).slice(0, 1020), rows.filter(Boolean).slice(0, 10)); return true; }
  catch (e) { console.warn("[JOBCARD] list:", e.message); return say(to, text + "\n\n" + rows.filter(Boolean).map((r, i) => `${i + 1}. ${r.title}`).join("\n")); }
}

// ── State (UserSession.tempData.jc) ──────────────────────────────────────────
async function getState(phone) {
  try {
    const s = await (await M("userSession")).findOne({ phone: normPhone(phone) }, { "tempData.jc": 1 }).lean();
    const st = s?.tempData?.jc;
    if (st?.at && Date.now() - new Date(st.at).getTime() < 60 * 60000) return st;
  } catch (_) {}
  return null;
}
async function setState(phone, val) {
  try {
    const US = await M("userSession"), p = normPhone(phone);
    if (val == null) await US.updateOne({ phone: p }, { $unset: { "tempData.jc": "" } });
    else await US.updateOne({ phone: p }, { $set: { "tempData.jc": { ...val, at: new Date() } } }, { upsert: true });
  } catch (e) { console.warn("[JOBCARD] state:", e.message); }
}
// The webhook only downloads photos for people on a "send a photo" step
// (tempData.buyerRequestState) - borrow that step while we wait for a job photo.
async function photoStep(phone, on) {
  try {
    const US = await M("userSession"), p = normPhone(phone);
    if (on) await US.updateOne({ phone: p }, { $set: { "tempData.buyerRequestState": "awaiting_photo_upload", "tempData.jcPhoto": true } }, { upsert: true });
    else await US.updateOne({ phone: p, "tempData.jcPhoto": true }, { $unset: { "tempData.buyerRequestState": "", "tempData.jcPhoto": "" } });
  } catch (_) {}
}

// ── Records ──────────────────────────────────────────────────────────────────
async function nextRef(businessId) {
  const r = await settings().findOneAndUpdate({ _id: `jcseq:${businessId}` }, { $inc: { n: 1 } }, { upsert: true, returnDocument: "after" });
  const n = (r?.value || r)?.n || 1;
  return `JC-${String(n).padStart(4, "0")}`;
}
export async function getJob(id) { return isId(id) ? col().findOne({ _id: oid(id) }) : null; }
const hist = (by, name, event, text = "") => ({ at: new Date(), by: normPhone(by) || String(by || ""), name: name || "", event, text: cut(text, 2000) });
const participants = (j) => [...new Set([j.raisedBy?.phone, j.assignedTo?.phone, ...(j.watchers || [])].map(normPhone).filter(Boolean))];

/** Create a job card (WhatsApp or web). → the card */
export async function createJobCard({ businessId, branchId = null, title, details = "", priority = "normal", photos = [], raisedBy, assignTo = null, location = "", category = "", source = "whatsapp" }) {
  const Biz = await M("business");
  const biz = await Biz.findById(businessId).lean();
  if (!biz) throw new Error("Business not found");
  const t = oneLine(title);
  if (t.length < 3) throw new Error("Say what needs fixing (at least 3 letters).");
  const staff = await staffOf(biz._id);
  const raiser = { phone: normPhone(raisedBy?.phone || raisedBy) || "", name: raisedBy?.name || nameOf(staff, raisedBy?.phone || raisedBy) || "Admin" };
  const who = assignTo ? staff.find(s => s.phone === normPhone(assignTo)) || { phone: normPhone(assignTo), name: normPhone(assignTo) } : null;
  const pr = PRIORITY[priority] ? priority : "normal";
  const now = new Date();
  const doc = {
    ref: await nextRef(biz._id), businessId: biz._id, businessName: biz.name || "",
    branchId: branchId && isId(branchId) ? oid(branchId) : null, branchName: await branchName(branchId),
    title: cut(t, 160), details: cut(String(details || "").trim(), 2000), category: cut(oneLine(category), 40), location: cut(oneLine(location), 120),
    priority: pr, status: "open", photos: (photos || []).filter(Boolean).map(u => ({ url: String(u), at: now, by: raiser.phone })),
    raisedBy: raiser, assignedTo: who ? { phone: who.phone, name: who.name } : null, watchers: [],
    dueAt: new Date(now.getTime() + PRIORITY[pr].days * DAY), createdAt: now, updatedAt: now, source,
    remindersSent: 0, lastReminderAt: null,
    history: [hist(raiser.phone, raiser.name, "created", t), ...(who ? [hist(raiser.phone, raiser.name, "assigned", who.name)] : [])]
  };
  const r = await col().insertOne(doc);
  doc._id = r.insertedId;
  await _tellCreated(doc, staff).catch(e => console.warn("[JOBCARD] tell created:", e.message));
  return doc;
}

function cardText(j, staff = []) {
  const last = (j.history || []).filter(h => h.event === "comment").slice(-3);
  return `🛠 *Job card ${j.ref}*${j.branchName ? ` · ${j.branchName}` : ""}
📝 ${j.title}${j.details ? `\n${cut(j.details, 400)}` : ""}${j.location ? `\n📍 ${j.location}` : ""}
${PRIORITY[j.priority]?.label || j.priority} · ${STATUS[j.status] || j.status}
👤 Responsible: *${j.assignedTo?.name || "not assigned yet"}*
🙋 Raised by: ${j.raisedBy?.name || "-"}
📅 Open ${daysOpen(j)} day(s)${isOverdue(j) ? " · ⏰ *OVERDUE*" : ""}${j.photos?.length ? `\n📸 ${j.photos.length} photo(s)` : ""}${last.length ? `\n\n💬 ${last.map(h => `*${h.name || h.by}:* ${cut(h.text, 160)}`).join("\n💬 ")}` : ""}`;
}
const where = (j) => `${j.businessName || "Business"}${j.branchName ? " · " + j.branchName : ""}`;

// ── Who gets told what ───────────────────────────────────────────────────────
async function _tellAssignee(j, byPhone) {
  if (!j.assignedTo?.phone || normPhone(j.assignedTo.phone) === normPhone(byPhone)) return;
  const id = String(j._id);
  await notify(j.assignedTo.phone, {
    tpl: "zq_jobcard_assigned", vars: [j.ref, where(j), j.title, PRIORITY[j.priority]?.label || j.priority],
    payloads: [`jc_fx_${id}`, `jc_wk_${id}`, `jc_r_${id}`],
    text: `🛠 *New job card for you - ${j.ref}*\n\n${cardText(j)}\n\nPlease fix it by *${new Date(j.dueAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}* and update it here.`,
    buttons: [B(`jc_fx_${id}`, "✅ Mark Fixed"), B(`jc_wk_${id}`, "🔧 Working On It"), B(`jc_r_${id}`, "💬 Reply")],
    ref: j.ref, line: `New job card for you: ${j.title} (${PRIORITY[j.priority]?.label}). Tap to update it.`
  });
}
async function _tellUpdate(j, to, update, byPhone, extraButtons = null) {
  const id = String(j._id);
  for (const p of [...new Set(to.map(normPhone).filter(Boolean))]) {
    if (p === normPhone(byPhone)) continue;
    await notify(p, {
      tpl: "zq_jobcard_update", vars: [j.ref, j.title, update], payloads: [`jc_v_${id}`, `jc_r_${id}`],
      text: `🛠 *Job card ${j.ref}*\n📝 ${j.title}\n\n${update}`,
      buttons: extraButtons || [B(`jc_v_${id}`, "📂 View"), B(`jc_r_${id}`, "💬 Reply")],
      ref: j.ref, line: `${j.title}: ${update}`
    });
  }
}
async function _tellCreated(j, staff) {
  await _tellAssignee(j, j.raisedBy?.phone);
  const mgr = managersOf(staff).map(s => s.phone).filter(p => p !== normPhone(j.assignedTo?.phone));
  await _tellUpdate(j, mgr, `New job card raised by ${j.raisedBy?.name || "staff"} · ${PRIORITY[j.priority]?.label} · responsible: ${j.assignedTo?.name || "not assigned - please assign"}`, j.raisedBy?.phone,
    j.assignedTo ? null : [B(`jc_as_${j._id}`, "👤 Assign"), B(`jc_v_${j._id}`, "📂 View"), B(`jc_r_${j._id}`, "💬 Reply")]);
}

// ── Actions (used by WhatsApp and the web) ───────────────────────────────────
async function save(j, set, h) {
  await col().updateOne({ _id: j._id }, { $set: { ...set, updatedAt: new Date() }, ...(h ? { $push: { history: h } } : {}) });
  return { ...j, ...set, history: [...(j.history || []), ...(h ? [h] : [])] };
}
export async function setStatus(id, status, { by, byName = "", note = "" } = {}) {
  const j = await getJob(id);
  if (!j) throw new Error("Job card not found");
  if (!STATUS[status]) throw new Error("Unknown status");
  const staff = await staffOf(j.businessId);
  const name = byName || nameOf(staff, by);
  const set = { status };
  if (status === "fixed") set.fixedAt = new Date();
  if (status === "closed") set.closedAt = new Date();
  if (status === "reopened") Object.assign(set, { fixedAt: null, remindersSent: 0, lastReminderAt: null, dueAt: new Date(Date.now() + Math.min(3, PRIORITY[j.priority]?.days || 3) * DAY) });
  if (status === "in_progress" && !j.startedAt) set.startedAt = new Date();
  const up = await save(j, set, hist(by, name, status, note));
  const mgr = managersOf(staff).map(s => s.phone);
  const id24 = String(j._id);
  if (status === "in_progress") await _tellUpdate(up, [j.raisedBy?.phone, ...mgr], `🔧 ${name} is working on it.${note ? " " + note : ""}`, by);
  if (status === "fixed") {
    await _tellUpdate(up, [j.raisedBy?.phone], `✅ ${name} says it is FIXED${note ? ": " + note : ""}. Please check and confirm.`, by,
      [B(`jc_ok_${id24}`, "👍 Confirm Fixed"), B(`jc_no_${id24}`, "🔁 Not Fixed"), B(`jc_r_${id24}`, "💬 Reply")]);
    await _tellUpdate(up, mgr.filter(p => p !== normPhone(j.raisedBy?.phone)), `✅ Marked fixed by ${name} after ${daysOpen(j)} day(s)${note ? ": " + note : ""}.`, by);
  }
  if (status === "closed") await _tellUpdate(up, [j.assignedTo?.phone, ...mgr], `🏁 Confirmed fixed and closed by ${name}. Took ${daysOpen({ ...j, closedAt: new Date() })} day(s).`, by);
  if (status === "reopened") {
    await _tellAssignee(up, by);
    await _tellUpdate(up, mgr, `🔁 ${name} says it is NOT fixed${note ? ": " + note : ""}. Back to ${j.assignedTo?.name || "the team"}.`, by);
  }
  return up;
}
export async function assign(id, toPhone, { by, byName = "" } = {}) {
  const j = await getJob(id);
  if (!j) throw new Error("Job card not found");
  const staff = await staffOf(j.businessId);
  const who = staff.find(s => s.phone === normPhone(toPhone) && PERMS[s.perm]?.can.fix);
  if (!who) throw new Error("Pick someone who can fix job cards (Team & permissions).");
  const old = j.assignedTo;
  const name = byName || nameOf(staff, by);
  const up = await save(j, { assignedTo: { phone: who.phone, name: who.name }, remindersSent: 0, lastReminderAt: null, ...(j.status === "fixed" ? {} : {}) }, hist(by, name, "assigned", who.name));
  await _tellAssignee(up, by);
  await _tellUpdate(up, [j.raisedBy?.phone, old?.phone].filter(p => p && p !== who.phone), `👤 Now responsible: ${who.name} (set by ${name}).`, by);
  return up;
}
export async function addComment(id, { by, byName = "", text }) {
  const j = await getJob(id);
  if (!j) throw new Error("Job card not found");
  const t = String(text || "").trim();
  if (!t) throw new Error("Type a message");
  const staff = await staffOf(j.businessId);
  const name = byName || nameOf(staff, by);
  const p = normPhone(by);
  await col().updateOne({ _id: j._id }, { $set: { updatedAt: new Date() }, $push: { history: hist(by, name, "comment", t) }, ...(p ? { $addToSet: { watchers: p } } : {}) });
  const up = { ...j, history: [...(j.history || []), hist(by, name, "comment", t)] };
  const mgr = managersOf(staff).map(s => s.phone);
  await _tellUpdate(up, [...participants(j), ...mgr], `💬 ${name}: ${cut(t, 600)}`, by);
  return up;
}
export async function addPhoto(id, url, by) {
  const j = await getJob(id);
  if (!j) throw new Error("Job card not found");
  await col().updateOne({ _id: j._id }, { $push: { photos: { url: String(url), at: new Date(), by: normPhone(by) || String(by || "") } }, $set: { updatedAt: new Date() } });
}
export async function listJobCards(businessId, { status = "", branchId = "", assignee = "", overdue = false, limit = 300 } = {}) {
  const q = { businessId: isId(businessId) ? oid(businessId) : businessId };
  if (status === "open") q.status = { $in: OPEN };
  else if (STATUS[status]) q.status = status;
  if (branchId && isId(branchId)) q.branchId = oid(branchId);
  if (assignee) q["assignedTo.phone"] = normPhone(assignee);
  if (overdue) Object.assign(q, { status: { $in: OPEN }, dueAt: { $lt: new Date() } });
  return col().find(q).sort({ createdAt: -1 }).limit(limit).toArray();
}
/** Per-person accountability + totals. */
export function jobStats(list) {
  const people = {}, t = { total: list.length, open: 0, overdue: 0, fixed: 0, closed: 0, avgDays: 0 };
  let sum = 0, n = 0;
  for (const j of list) {
    if (OPEN.includes(j.status)) t.open++;
    if (isOverdue(j)) t.overdue++;
    if (j.status === "fixed") t.fixed++;
    if (j.status === "closed") { t.closed++; sum += daysOpen(j); n++; }
    const k = j.assignedTo?.phone || "-";
    const p = people[k] = people[k] || { phone: k, name: j.assignedTo?.name || "Not assigned", assigned: 0, open: 0, overdue: 0, done: 0, days: 0, oldest: 0 };
    p.assigned++;
    if (OPEN.includes(j.status)) { p.open++; p.oldest = Math.max(p.oldest, daysOpen(j)); }
    if (isOverdue(j)) p.overdue++;
    if (["fixed", "closed"].includes(j.status)) { p.done++; p.days += daysOpen(j); }
  }
  t.avgDays = n ? Math.round(sum / n * 10) / 10 : 0;
  return { totals: t, people: Object.values(people).map(p => ({ ...p, avgDays: p.done ? Math.round(p.days / p.done * 10) / 10 : 0 })).sort((a, b) => b.overdue - a.overdue || b.open - a.open) };
}

// ═════════════════════════════════════════════════════════════════════════════
// WHATSAPP
// ═════════════════════════════════════════════════════════════════════════════
const ENTRY_RE = /^(job ?cards?|jobs? card|my job ?cards?|report (an )?(issue|fault|problem)|raise (a )?job ?card|tickets?|raise (a )?ticket)[\s!.]*$/i;
const ESCAPE_RE = /^(0|00|#|menu|main menu|hi|hie|hey|hello|start|home|back|cancel|stop|exit|quit)$/i;
const isTap = (raw) => !/\s/.test(raw) && /^[a-z0-9]+(?:_[a-z0-9.\-]+)+$/i.test(raw);

export async function sendJobHome(from, ctx = null) {
  ctx = ctx || await bizForPhone(from);
  if (!ctx) { await say(from, "🛠 Job cards are for staff of a business on ZimQuote. Ask your manager to add you as a user first."); return true; }
  const me = normPhone(from);
  const all = await listJobCards(ctx.biz._id, { status: "open", limit: 200 });
  const mine = all.filter(j => j.assignedTo?.phone === me), raised = all.filter(j => j.raisedBy?.phone === me);
  const late = all.filter(isOverdue);
  await pick(from, `🛠 *Job Cards - ${ctx.biz.name || "your business"}*\n\nReport anything that needs fixing, and track it until it's done.\n\n📋 Open: *${all.length}*${late.length ? ` · ⏰ overdue: *${late.length}*` : ""}`, [
    R("jc_new", "➕ Raise a Job Card", "Something broken or needs attention"),
    PERMS[ctx.role?.perm || defaultPerm(ctx.role?.role)]?.can.fix ? R("jc_mine", `🔧 For me to fix (${mine.length})`, "Job cards you are responsible for") : null,
    R("jc_raised", `🙋 I raised (${raised.length})`, "Track the ones you reported"),
    canManage(ctx.role) ? R("jc_all", `🗂 All open (${all.length})`, late.length ? `${late.length} overdue` : "Every open job card") : null,
    canManage(ctx.role) && late.length ? R("jc_late", `⏰ Overdue (${late.length})`, "Past their fix-by date") : null,
    R("main_menu_back", "🏠 Main Menu")
  ]);
  return true;
}
async function sendList_(from, title, list) {
  if (!list.length) { await ask(from, `${title}\n\nNothing here 👍`, [B("jc_new", "➕ Raise a Job Card"), B("jc_home", "🛠 Job Cards")]); return true; }
  await pick(from, `${title}\n\nTap one to open it.`, [
    ...list.slice(0, 9).map(j => R(`jc_v_${j._id}`, `${isOverdue(j) ? "⏰" : j.status === "fixed" ? "✅" : "🛠"} ${j.ref} ${j.title}`, `${daysOpen(j)}d · ${j.assignedTo?.name || "unassigned"} · ${STATUS[j.status]}`)),
    R("jc_home", "⬅ Back")
  ]);
  return true;
}
async function showCard(from, j, ctx) {
  const me = normPhone(from), id = String(j._id);
  const mgr = canManage(ctx?.role), isFixer = j.assignedTo?.phone === me, isRaiser = j.raisedBy?.phone === me;
  let btns;
  if (j.status === "fixed" && (isRaiser || mgr)) btns = [B(`jc_ok_${id}`, "👍 Confirm Fixed"), B(`jc_no_${id}`, "🔁 Not Fixed"), B(`jc_r_${id}`, "💬 Reply")];
  else if (OPEN.includes(j.status) && (isFixer || mgr)) btns = [B(`jc_fx_${id}`, "✅ Mark Fixed"), mgr && !isFixer ? B(`jc_as_${id}`, "👤 Reassign") : B(`jc_wk_${id}`, "🔧 Working On It"), B(`jc_r_${id}`, "💬 Reply")];
  else btns = [B(`jc_r_${id}`, "💬 Reply"), mgr && j.status !== "closed" ? B(`jc_as_${id}`, "👤 Reassign") : null, B("jc_home", "🛠 Job Cards")];
  await ask(from, cardText(j), btns);
  return true;
}
async function askAssignee(from, ctx, pre = {}) {
  const staff = (await staffOf(ctx.biz._id)).filter(s => PERMS[s.perm]?.can.fix);
  const br = String(ctx.role?.branchId || "");
  staff.sort((a, b) => (b.branchId === br) - (a.branchId === br) || MANAGER.includes(a.role) - MANAGER.includes(b.role));
  await pick(from, `👤 *Who should fix it?*\nThey get the job card on WhatsApp and are responsible until it's done.`, [
    ...staff.slice(0, 9).map(s => R(`${pre.assignOf ? `jc_to_${pre.assignOf}_` : "jc_who_"}${s.phone}`, `${s.phone === normPhone(from) ? "🙋 Me - " : ""}${s.name}`, `${s.role}${s.branchId && s.branchId === br ? " · same branch" : ""}`)),
    pre.assignOf ? null : R("jc_who_mgr", "👔 Manager decides", "Sent to the owner / managers to assign")
  ]);
  return true;
}
async function finishRaise(from, ctx, d, assignTo) {
  await setState(from, null); await photoStep(from, false);
  const me = (await staffOf(ctx.biz._id)).find(s => s.phone === normPhone(from));
  const j = await createJobCard({ businessId: ctx.biz._id, branchId: d.branchId || (ctx.role?.branchId ? String(ctx.role.branchId) : null), title: d.title, details: d.details, priority: d.priority, photos: d.photos || [], raisedBy: { phone: normPhone(from), name: me?.name || ctx.role?.name || "" }, assignTo });
  await ask(from, `✅ *Job card ${j.ref} raised*\n\n📝 ${j.title}\n${PRIORITY[j.priority].label} · fix by ${new Date(j.dueAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}\n👤 Responsible: *${j.assignedTo?.name || "the manager will assign"}*\n\nWe'll message you when it's fixed. Tap below to add anything.`,
    [B(`jc_r_${j._id}`, "💬 Add a note"), B("jc_home", "🛠 Job Cards"), B("main_menu_back", "🏠 Main Menu")]);
  return true;
}

/** chatbotEngine hook. true = handled. */
export async function handleJobCardMessage({ from, action, hasImage = false, imageUrl = null }) {
  const raw = typeof action === "string" ? action.trim() : "";
  const lower = raw.toLowerCase();
  try {
    const st = await getState(from);
    // 📸 photo for the card being raised (the webhook passes it as __buyer_photo_uploaded__)
    if (st && (st.s === "photo" || st.s === "addphoto") && (hasImage || lower === "__buyer_photo_uploaded__")) {
      await photoStep(from, false);
      if (!imageUrl) { await ask(from, "⚠️ We couldn't save that photo. Send it again, or tap Skip.", [B("jc_skip", "⏭ Skip")]); await photoStep(from, true); return true; }
      if (st.s === "addphoto") { await addPhoto(st.id, imageUrl, from); await setState(from, null); const j = await getJob(st.id); await _tellUpdate(j, [...participants(j)], `📸 New photo added by ${nameOf(await staffOf(j.businessId), from)}.`, from); await say(from, `📸 Photo added to ${j.ref}.`); return true; }
      const d = { ...(st.d || {}), photos: [...(st.d?.photos || []), imageUrl] };
      await setState(from, { ...st, s: "assign", d });
      const ctx = await bizForPhone(from);
      return askAssignee(from, ctx);
    }
    if (!raw || raw.startsWith("__")) return false;
    const tap = lower.startsWith("jc_");
    if (!tap && !st && !ENTRY_RE.test(raw)) return false;
    if (!tap && st && isTap(raw)) { await setState(from, null); await photoStep(from, false); return false; }   // another button: leave our steps
    if (!tap && st && ESCAPE_RE.test(raw)) {
      await setState(from, null); await photoStep(from, false);
      if (/^(cancel|stop|exit|quit)$/i.test(raw)) { await ask(from, "👍 Stopped.", [B("jc_home", "🛠 Job Cards"), B("main_menu_back", "🏠 Main Menu")]); return true; }
      return false;
    }
    let ctx = await bizForPhone(from);
    if (!ctx) { if (tap) { await say(from, "🛠 Job cards are for staff of a business on ZimQuote. Ask your manager to add you as a user first."); return true; } return false; }

    if (!canRaise(ctx.role) && !(ctx.role?.perm === "raise_fix" || canManage(ctx.role))) {
      await setState(from, null);
      await say(from, "⛔ Job cards are switched off for your number. Ask your manager to turn them on.");
      return true;
    }
    // ── typed steps ──
    if (!tap && st) {
      if (st.s === "title") {
        const lines = raw.split(/\n+/);
        const title = oneLine(lines[0]);
        if (title.length < 3) { await say(from, "Please type what needs fixing, e.g. *Office aircon not cooling*."); return true; }
        await setState(from, { s: "priority", d: { title: cut(title, 160), details: lines.slice(1).join("\n").trim() } });
        await ask(from, `📝 *${cut(title, 160)}*\n\nHow urgent is it?`, [B("jc_pr_urgent", "🔴 Urgent (1 day)"), B("jc_pr_high", "🟠 High (3 days)"), B("jc_pr_normal", "🟢 Normal (7 days)")]);
        return true;
      }
      if (st.s === "reply" && st.id) {
        const j = await addComment(st.id, { by: from, text: raw });
        await setState(from, null);
        await ask(from, `💬 Sent on ${j.ref}. Everyone on the job card has been told.`, [B(`jc_v_${st.id}`, "📂 View Job Card"), B("jc_home", "🛠 Job Cards")]);
        return true;
      }
      if (st.s === "fixnote" && st.id) { await setState(from, null); const j = await setStatus(st.id, "fixed", { by: from, note: raw }); await say(from, `✅ ${j.ref} marked fixed. ${j.raisedBy?.name || "The person who raised it"} has been asked to confirm.`); return true; }
      if (st.s === "notfixed" && st.id) { await setState(from, null); const j = await setStatus(st.id, "reopened", { by: from, note: raw }); await say(from, `🔁 ${j.ref} reopened - ${j.assignedTo?.name || "the team"} has been told.`); return true; }
      if (st.s === "photo") { await ask(from, "📸 Send a *photo* of the problem, or tap Skip.", [B("jc_skip", "⏭ Skip")]); return true; }
      await setState(from, null);
      return false;
    }
    if (!tap) return sendJobHome(from, ctx);       // "job card" typed

    // ── taps ──
    if (lower === "jc_home") { await setState(from, null); return sendJobHome(from, ctx); }
    if (lower === "jc_more") {
      const { ACTIONS } = await import("./actions.js").catch(() => ({ ACTIONS: {} }));
      const multi = ["silver", "gold", "enterprise"].includes(ctx.biz.package);
      await pick(from, "⚙ *Settings & more*", [R("jc_home", "🛠 Job Cards", "Report & track what needs fixing"), R(ACTIONS.SETTINGS_MENU || "settings_menu", "⚙ Settings"), multi ? R("branches_users_menu", "🏬 Branches & Users") : null, R("main_menu_back", "🏠 Main Menu")]);
      return true;
    }
    if (lower === "jc_new") { await setState(from, { s: "title", d: {} }); await say(from, "🛠 *Raise a job card*\n\n*What needs fixing?* One line, e.g. _Office aircon not cooling_ or _Till printer not printing_.\n\nYou can add more detail on the next lines.\n_Type *cancel* to stop._"); return true; }
    const me = normPhone(from);
    if (lower === "jc_mine") return sendList_(from, "🔧 *For you to fix*", (await listJobCards(ctx.biz._id, { status: "open" })).filter(j => j.assignedTo?.phone === me));
    if (lower === "jc_raised") return sendList_(from, "🙋 *Job cards you raised*", (await listJobCards(ctx.biz._id, { limit: 50 })).filter(j => j.raisedBy?.phone === me && j.status !== "closed"));
    if (lower === "jc_all") return sendList_(from, "🗂 *All open job cards*", (await listJobCards(ctx.biz._id, { status: "open" })).sort((a, b) => isOverdue(b) - isOverdue(a)));
    if (lower === "jc_late") return sendList_(from, "⏰ *Overdue job cards*", await listJobCards(ctx.biz._id, { overdue: true }));
    let m = lower.match(/^jc_pr_(urgent|high|normal|low)$/);
    if (m) {
      if (!st || st.s !== "priority") return sendJobHome(from, ctx);
      await setState(from, { s: "photo", d: { ...st.d, priority: m[1] } });
      await photoStep(from, true);
      await ask(from, "📸 Send a *photo* of the problem (helps the person fixing it), or tap Skip.", [B("jc_skip", "⏭ Skip")]);
      return true;
    }
    if (lower === "jc_skip") {
      await photoStep(from, false);
      if (!st || !["photo", "addphoto"].includes(st.s)) return sendJobHome(from, ctx);
      if (st.s === "addphoto") { await setState(from, null); return true; }
      await setState(from, { ...st, s: "assign" });
      return askAssignee(from, ctx);
    }
    m = lower.match(/^jc_who_(mgr|\d{9,15})$/);
    if (m) {
      if (!st || st.s !== "assign") return sendJobHome(from, ctx);
      return finishRaise(from, ctx, st.d, m[1] === "mgr" ? null : m[1]);
    }
    m = lower.match(/^jc_(v|r|fxq|fx|wk|ok|no|as|ph)_([a-f0-9]{24})$/);
    const m2 = lower.match(/^jc_to_([a-f0-9]{24})_(\d{9,15})$/);
    const j = await getJob(m ? m[2] : m2 ? m2[1] : "");
    if (j && String(j.businessId) !== String(ctx.biz._id)) {
      // Staff of more than one business: use their role in THIS card's business
      try { const r = await (await M("userRole")).findOne({ phone: normPhone(from), businessId: j.businessId, pending: false }).lean(); if (r) ctx = { biz: await (await M("business")).findById(j.businessId).lean(), role: r }; } catch (_) {}
    }
    if (!j || !ctx?.biz || String(j.businessId) !== String(ctx.biz._id)) { await ask(from, "❌ That job card wasn't found.", [B("jc_home", "🛠 Job Cards")]); return true; }
    const id = String(j._id), mgr = canManage(ctx.role), isFixer = j.assignedTo?.phone === me, isRaiser = j.raisedBy?.phone === me;
    if (m2) {
      if (!mgr) { await say(from, "Only the owner or a manager can reassign job cards."); return true; }
      const up = await assign(id, m2[2], { by: from });
      await ask(from, `👤 ${up.ref} is now ${up.assignedTo.name}'s responsibility. They've been told.`, [B(`jc_v_${id}`, "📂 View"), B("jc_home", "🛠 Job Cards")]);
      return true;
    }
    switch (m[1]) {
      case "v": return showCard(from, j, ctx);
      case "r": await setState(from, { s: "reply", id }); await say(from, `💬 *Reply on ${j.ref}* - ${cut(j.title, 80)}\n\nType your message. Everyone on the job card gets it.\n_Type *cancel* to stop._`); return true;
      case "ph": await setState(from, { s: "addphoto", id }); await photoStep(from, true); await ask(from, `📸 Send the photo for ${j.ref}.`, [B("jc_skip", "⏭ Cancel")]); return true;
      case "wk":
        if (!(isFixer || mgr)) { await say(from, `Only ${j.assignedTo?.name || "the responsible person"} or a manager can update this.`); return true; }
        if (!OPEN.includes(j.status)) return showCard(from, j, ctx);
        await setStatus(id, "in_progress", { by: from });
        await ask(from, `🔧 ${j.ref} marked *being fixed*. Tap *Mark Fixed* when it's done.`, [B(`jc_fx_${id}`, "✅ Mark Fixed"), B(`jc_r_${id}`, "💬 Reply")]);
        return true;
      case "fx":
        if (!(isFixer || mgr)) { await say(from, `Only ${j.assignedTo?.name || "the responsible person"} or a manager can mark it fixed.`); return true; }
        if (!OPEN.includes(j.status)) return showCard(from, j, ctx);
        await setState(from, { s: "fixnote", id });
        await ask(from, `✅ *${j.ref} fixed?*\n\nType what was done (e.g. _Replaced the fuse_), or tap below.`, [B(`jc_fxq_${id}`, "✅ Just mark fixed")]);
        return true;
      case "fxq":
        if (!(isFixer || mgr)) { await say(from, "Only the responsible person or a manager can mark it fixed."); return true; }
        await setState(from, null);
        if (!OPEN.includes(j.status)) return showCard(from, j, ctx);
        await setStatus(id, "fixed", { by: from });
        await say(from, `✅ ${j.ref} marked fixed. ${j.raisedBy?.name || "The person who raised it"} has been asked to confirm.`);
        return true;
      case "ok":
        if (!(isRaiser || mgr)) { await say(from, "Only the person who raised it (or a manager) can confirm."); return true; }
        if (j.status === "closed") return showCard(from, j, ctx);
        await setStatus(id, "closed", { by: from });
        await say(from, `🏁 ${j.ref} closed. Thank you!`);
        return true;
      case "no":
        if (!(isRaiser || mgr)) { await say(from, "Only the person who raised it (or a manager) can reopen it."); return true; }
        await setState(from, { s: "notfixed", id });
        await say(from, `🔁 *What's still wrong with ${j.ref}?* Type it - ${j.assignedTo?.name || "the responsible person"} gets it.`);
        return true;
      case "as":
        if (!mgr) { await say(from, "Only the owner or a manager can assign job cards."); return true; }
        return askAssignee(from, ctx, { assignOf: id });
    }
    return false;
  } catch (e) {
    console.error("[JOBCARD]", e.message);
    if (lower.startsWith("jc_")) { await say(from, `⚠️ ${e.message}`); return true; }
    return false;
  }
}
/** Tell someone they can now use job cards (template zq_jobcard_added outside 24 h). */
export async function welcomePerson(businessId, phone) {
  const biz = await (await M("business")).findById(businessId).lean();
  const st = (await staffOf(businessId)).find(x => x.phone === normPhone(phone));
  if (!biz || !st) return "failed";
  const what = PERMS[st.perm]?.can.fix ? "raise job cards and fix the ones given to you" : "raise job cards for anything that needs fixing";
  return notify(st.phone, {
    tpl: "zq_jobcard_added", vars: [biz.name || "your business", what], payloads: ["jc_new", "jc_home"],
    text: `🛠 *Job cards - ${biz.name || "your business"}*\n\nHi ${String(st.name || "").split(" ")[0] || "there"}, you can now ${what} here on WhatsApp.\n\nType *job card* any time.`,
    buttons: [B("jc_new", "➕ Raise a Job Card"), B("jc_home", "🛠 Job Cards")], ref: "Job cards",
    line: `You can now ${what} for ${biz.name || "your business"}. Type job card any time.`
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// REMINDERS - hourly: an overdue card reminds the responsible person once a day;
// from the 3rd reminder the owner / managers are told every day too.
// ═════════════════════════════════════════════════════════════════════════════
export async function sweepJobCards() {
  let sent = 0;
  try {
    const due = await col().find({ status: { $in: OPEN }, dueAt: { $lt: new Date() }, $or: [{ lastReminderAt: null }, { lastReminderAt: { $lt: new Date(Date.now() - 23 * 3600000) } }] }).limit(100).toArray();
    for (const j of due) {
      const id = String(j._id), days = daysOpen(j);
      const vars = [j.ref, j.title, j.assignedTo?.name || "not assigned", String(days)];
      const payloads = [`jc_fx_${id}`, `jc_wk_${id}`, `jc_r_${id}`];
      const text = `⏰ *Job card ${j.ref} is overdue*\n\n📝 ${j.title}\n👤 Responsible: *${j.assignedTo?.name || "not assigned"}*\n📅 Open for *${days} day(s)*\n\nPlease fix it or update it now.`;
      const btns = [B(`jc_fx_${id}`, "✅ Mark Fixed"), B(`jc_wk_${id}`, "🔧 Working On It"), B(`jc_r_${id}`, "💬 Reply")];
      if (j.assignedTo?.phone) { await notify(j.assignedTo.phone, { tpl: "zq_jobcard_overdue", vars, payloads, text, buttons: btns, ref: j.ref, line: `Overdue ${days} day(s): ${j.title}. Please update it.` }); sent++; }
      const n = (j.remindersSent || 0) + 1;
      if (n >= 3 || !j.assignedTo?.phone) {
        const mgr = managersOf(await staffOf(j.businessId)).map(s => s.phone).filter(p => p !== j.assignedTo?.phone);
        for (const p of mgr) { await notify(p, { tpl: "zq_jobcard_overdue", vars, payloads: [`jc_v_${id}`, `jc_as_${id}`, `jc_r_${id}`], text: text + `\n\n⚠️ Reminded ${n} time(s).`, buttons: [B(`jc_v_${id}`, "📂 View"), B(`jc_as_${id}`, "👤 Reassign"), B(`jc_r_${id}`, "💬 Reply")], ref: j.ref, line: `Overdue ${days} day(s), reminded ${n} time(s): ${j.title}` }); sent++; }
      }
      await col().updateOne({ _id: j._id }, { $set: { lastReminderAt: new Date(), remindersSent: n } });
    }
  } catch (e) { console.warn("[JOBCARD] sweep:", e.message); }
  return sent;
}
let _sweeper = null;
export function startJobCardSweeper() {
  if (_sweeper) return;
  _sweeper = setInterval(() => sweepJobCards().catch(() => {}), 60 * 60 * 1000);
  if (_sweeper.unref) _sweeper.unref();
}

export default { handleJobCardMessage, sendJobHome, createJobCard, setStatus, assign, addComment, addPhoto, listJobCards, jobStats, sweepJobCards, startJobCardSweeper, PRIORITY, STATUS };
