// services/zqLeadAlerts.js
// ═════════════════════════════════════════════════════════════════════════════
// ONE SET OF "VIEW ENQUIRY" ALERTS FOR SCHOOLS AND SELLERS
//
// Two wording-neutral Utility templates (one quick-reply button each) serve
// schools AND sellers, so only two templates ever need Meta approval:
//
//   zq_enquiry_alert   New enquiry for {{1}} · From {{2}} · Message {{3}} · Ref {{4}}   [View Enquiry]
//   zq_view_alert      Someone viewed {{1}} · Visitor {{2}} · Via {{3}} · Time {{4}}   [See Visitor]
//   Locked accounts (trial / unpaid) work like school applications: the alert's
//   button (See Visitor / View Enquiry) opens a masked preview with 🔓 Activate.
//   (Templates that say "activate" get flagged as Marketing by Meta - not used.)
//
// The button payload decides what happens - the template text never changes:
//   schools  → sapp_open_<leadId>      (services/schoolApplicationLeads.js)
//   sellers  → zqe_open_<enquiryId>    (this file - full enquiry, or masked + Activate)
//              stl_pkg_<sellerId>      (services/sellerTrial.js activation, $10/mo · $80/yr)
//
// The rule everywhere:
//   message  OPEN or HIDDEN       - the admin chooses per send
//   number   FULL to paid / activated accounts,
//            MASKED (077 XXX XX18) to trial and inactive ones until they pay.
//            "Free sample" sends one enquiry fully open, even to a trial account.
//   View Enquiry on a locked account → the same Activate card and prices as today
//   (schools $100 / year · sellers $10 / month or $80 / year, EcoCash / OneMoney).
//
// Template status is read from Meta (cached 10 min). A template that is known
// to be missing / pending / rejected is skipped, so the old approved templates
// keep delivering until the new ones are approved. Admin → 📨 Alert Templates
// shows the status and submits any missing template to Meta in one click.
// ═════════════════════════════════════════════════════════════════════════════
import axios from "axios";
import mongoose from "mongoose";

const V = "v24.0";
const PNID  = () => process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID || process.env.PHONE_NUMBER_ID;
const TOKEN = () => process.env.META_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;
const oneLine = s => String(s ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
const cut = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const isId = s => /^[a-f0-9]{24}$/i.test(String(s || ""));
const errText = e => e?.response?.data?.error?.error_user_msg || e?.response?.data?.error?.message || e?.message || String(e);

export function intl(p) {
  let d = String(p || "").replace(/\D+/g, "");
  if (d.startsWith("0") && d.length === 10) d = "263" + d.slice(1);
  if (d.length === 9 && /^7/.test(d)) d = "263" + d;
  return d;
}
export function localNo(p) { const d = intl(p); return d.startsWith("263") && d.length === 12 ? `0${d.slice(3, 6)} ${d.slice(6, 9)} ${d.slice(9)}` : (d ? "+" + d : ""); }
/** 263771472618 → "077 XXX XX18" (no * - WhatsApp would turn *** into bold). */
export function maskNo(p) {
  const d = intl(p);
  if (d.startsWith("263") && d.length === 12) return `0${d.slice(3, 5)} XXX XX${d.slice(-2)}`;
  return d.length > 5 ? `${d.slice(0, 3)} XXX XX${d.slice(-2)}` : "XXX";
}

// ═════════════════════════════════════════════════════════════════════════════
// Templates this platform relies on (bodies match what was submitted to Meta)
// ═════════════════════════════════════════════════════════════════════════════
export const ALERT_TEMPLATES = {
  zq_enquiry_alert: {
    isNew: true, use: "Schools + sellers · every enquiry (open or hidden message)",
    body: "New enquiry for {{1}} on ZimQuote.\nFrom: {{2}}\nMessage: {{3}}\nReference: {{4}}\nTap View Enquiry below to open it and reply. This is an automated alert from ZimQuote.",
    button: "View Enquiry",
    example: ["Firm Foundation Christian Academy", "077 XXX XX18", "Do the fees include transport?", "ENQ-FC0A9"]
  },
  zq_view_alert: {
    isNew: true, use: "Sellers (and schools later) · profile views with a masked visitor",
    body: "Someone viewed {{1}} on ZimQuote.\nVisitor: {{2}}\nVia: {{3}}\nTime: {{4}}\nTap See Visitor below for their details. This is an automated activity alert from ZimQuote.",
    button: "See Visitor",
    example: ["Tino Plumbing", "077 XXX XX18", "Facebook", "25 Dec, 17:52"]
  },
  // ── Quote Desk: documents reach customers OUTSIDE the 24h window, PDF attached + buttons ──
  zq_quotation_ready: {
    isNew: true, header: "DOCUMENT", use: "Quote Desk · quotation PDF + Accept & Pay / Ask a question / No thanks (any time)",
    body: "Your quotation {{1}} is ready.\nFrom: {{2}}\nTotal: {{3}}\nRequest: {{4}}\nThe quotation PDF is attached. Tap a button below to accept and pay, ask a question or say no thanks. This is an automated message from ZimQuote.",
    buttons: ["Accept & Pay", "Ask a question", "No thanks"],
    example: ["QT-000009", "ZimQuote", "$400.00", "QR-7330F"]
  },
  zq_document_ready: {
    isNew: true, header: "DOCUMENT", use: "Quote Desk · invoice / receipt PDF + Message us (any time)",
    body: "Your {{1}} from ZimQuote is ready.\nReference: {{2}}\nAmount: {{3}}\nThe document is attached. Tap Message us below if you have any questions. This is an automated message from ZimQuote.",
    buttons: ["Message us"],
    example: ["invoice INV-000012", "QR-7330F", "$400.00"]
  },
  zq_customer_update: {
    isNew: true, use: "Quote Desk · any other update (messages, seller prices, contacts) - tap to see it",
    body: "You have a new update on ZimQuote.\nReference: {{1}}\nUpdate: {{2}}\nTap View update below to see it and reply. This is an automated message from ZimQuote.",
    button: "View update",
    example: ["QR-7330F", "A seller sent a price for your request."]
  },
  zq_admin_alert: {
    isNew: true, use: "Admins · every new quote / booking / biker / truck request and customer reply (any time)",
    body: "New ZimQuote activity needs your attention.\nType: {{1}}\nDetails: {{2}}\nReference: {{3}}\nTap Open below to act on it. This is an automated alert from ZimQuote.",
    button: "Open",
    example: ["New quote request", "0771 472 618 · Harare · 20 bags of cement", "QR-7330F"]
  },
  // ── Any message with buttons outside 24h (chats, admin replies, register / list / quote options, Set Price …) ──
  zq_request_update: {
    isNew: true, use: "Everyone · admin messages, replies, register / list / quote options, Set Price (any time)",
    body: "🔔 *Update on your ZimQuote request*\n\n🔖 Ref: {{1}}\n📝 {{2}}\n\nTap *Open* to continue, or *Reply* to answer.",
    buttons: ["📂 Open", "💬 Reply"],
    example: ["QR-7330F", "A seller sent a price for your 20 bags of cement. Tap Open: See Prices"]
  },
  zq_pay_card: {
    isNew: true, use: "Everyone · pay requests sent by admin + Jobs Desk prices (any time)",
    body: "💳 *Payment request from ZimQuote*\n\n🔖 Ref: {{1}}\n📝 {{2}}\n💵 Amount: {{3}}\n\nTap *Pay Now* to pay with EcoCash.",
    buttons: ["💳 Pay Now", "💬 Ask a Question"],
    example: ["ZQP-4821", "Delivery of 20 bags of cement to Borrowdale", "$45.00"]
  },
  // ── Button versions of Quote Desk / admin templates (in case the first ones were approved without buttons) ──
  zq_request_reply_alert: {
    isNew: true, use: "Quote Desk · reply / update on a request WITH the View reply button",
    body: "There is a reply on your ZimQuote request {{1}}.\nReply: {{2}}\nTap View reply below to read it and respond to this request.",
    button: "View reply",
    example: ["QR-7330F", "The seller confirmed 20 bags of cement at $12.50 each."]
  },
  zq_quotation_ready_btn: {
    isNew: true, header: "DOCUMENT", use: "Quote Desk · quotation PDF WITH Accept & Pay / Ask a question / No thanks",
    body: "Your quotation {{1}} is ready.\nFrom: {{2}}\nTotal: {{3}}\nRequest: {{4}}\nThe quotation PDF is attached. Tap a button below to accept and pay, ask a question or say no thanks. This is an automated message from ZimQuote.",
    buttons: ["Accept & Pay", "Ask a question", "No thanks"],
    example: ["QT-000009", "ZimQuote", "$400.00", "QR-7330F"]
  },
  zq_document_ready_btn: {
    isNew: true, header: "DOCUMENT", use: "Quote Desk · invoice / receipt PDF WITH Message us",
    body: "Your {{1}} from ZimQuote is ready.\nReference: {{2}}\nAmount: {{3}}\nThe document is attached. Tap Message us below if you have any questions. This is an automated message from ZimQuote.",
    buttons: ["Message us"],
    example: ["invoice INV-000012", "QR-7330F", "$400.00"]
  },
  zq_admin_request_alert: {
    isNew: true, use: "Admins · request waiting for the admin team WITH the Open request button",
    body: "A customer request on ZimQuote is waiting for the admin team to respond.\nRequest type: {{1}}\nRequest details: {{2}}\nRequest reference: {{3}}\nTap Open request below to handle this request.",
    button: "Open request",
    example: ["Quote request", "0771 472 618 · Harare · 20 bags of cement", "QR-7330F"]
  },
  school_enquiry_waiting: {
    use: "Schools · enquiry waiting (older, school-only)",
    body: "New parent enquiry received on ZimQuote.\nSchool: {{1}}\nAbout: {{2}}\nReference: {{3}}\nReceived: {{4}}\nTap View Enquiry below to read it. This is an automated alert from ZimQuote.",
    button: "View Enquiry",
    example: ["Flint Hill Junior School", "Place enquiry", "ENQ-7K2Q4", "22 Dec 2026, 12:30"]
  },
  school_new_application: {
    use: "Schools · new online application",
    body: "New student application received on ZimQuote.\nSchool: {{1}}\nGrade applied for: {{2}}\nReference: {{3}}\nReceived: {{4}}\nTap View Application below to open it. This is an automated alert from ZimQuote.",
    button: "View Application",
    example: ["Hillcrest College", "Form 1 · 2027 intake", "APP-7K2Q4", "21 Dec 2026, 22:30"]
  },
  school_view_activate: {
    use: "Schools · trial profile view with Activate",
    body: "A parent viewed your school profile on ZimQuote.\nSchool: {{1}}\nParent number: {{2}}\nTime: {{3}}\nTap the button below to see the parent's full details. This is an automated activity alert from ZimQuote.",
    button: "Activate & View",
    example: ["Flint Hill Junior School", "077 XXX XX67", "22 Dec, 12:40"]
  },
  school_enq_msg_card: {
    isNew: true, use: "Schools · enquiry with the MESSAGE shown, parent number masked (View Enquiry / All Enquiries)",
    body: "💬 *New parent enquiry*\n\n🏫 {{1}}\n📞 {{2}}\n🔖 Ref: {{3}}\n📅 {{4}}\n\n💬 Message: \"{{5}}\"\n\nTap *View Enquiry* to reply to this parent.",
    buttons: ["💬 View Enquiry", "📋 All Enquiries"],
    example: ["Divaris Makaharis", "078 XXX XX58", "ENQ-741AF", "31 Dec 2026, 17:30", "Do the fees include transport?"]
  },
  // ── CARD templates (31 Dec 2026): the SAME look as the in-chat cards, so a
  // school (and the admin copy) gets the identical message + buttons outside the
  // 24h window. Sent first; the _btn / older ones are fallbacks.
  school_app_card: {
    isNew: true, use: "Schools · new application - same as the in-chat card (View Application / All Applications)",
    body: "📝 *New application received*\n\n🏫 {{1}}\n🎓 {{2}}\n🔖 Ref: {{3}}\n📅 {{4}}\n\nA parent has applied to your school through ZimQuote. Tap *View Application* to open it.",
    buttons: ["📄 View Application", "📋 All Applications"],
    example: ["Flint Hill Junior School", "Grade 2 · 2027 intake", "APP-F6D51", "22 Dec 2026, 06:34"]
  },
  school_enq_card: {
    isNew: true, use: "Schools · new enquiry - same as the in-chat card (View Enquiry / All Enquiries)",
    body: "💬 *New parent enquiry*\n\n🏫 {{1}}\n📝 {{2}}\n🔖 Ref: {{3}}\n📅 {{4}}\n\nA parent has sent your school a message through ZimQuote. Tap *View Enquiry* to read it.",
    buttons: ["💬 View Enquiry", "📋 All Enquiries"],
    example: ["Flint Hill Junior School", "Parent message", "ENQ-741AF", "31 Dec 2026, 17:30"]
  },
  school_view_card: {
    isNew: true, use: "Schools · profile view - same as the in-chat card (Activate & View / Who Viewed Me)",
    body: "👀 *A parent viewed your school profile*\n\n🏫 {{1}}\n📞 {{2}}\n⏰ {{3}}\n\nActivate your school plan to see their full number and contact them.",
    buttons: ["🔓 Activate & View", "👀 Who Viewed Me"],
    example: ["Mubeena Ebrahim Primary School", "071 XXX XX26", "23 Dec 2026, 13:46"]
  },
  zq_admin_activity: {
    isNew: true, use: "Admins · every activity alert in the same layout as the in-chat admin alert (any time)",
    body: "🔔 ZimQuote admin alert\n\n*{{1}}*\n{{2}}\n👤 {{3}}\n🖥 {{4}}\n\nReply ALERTS OFF to stop these alerts.",
    buttons: [],
    example: ["👁 School profile viewed: Mubeena Ebrahim Primary School", "Milton Park, Harare", "071 985 1126", "https://cripfcnt.com/zq-admin/schools/6a05aef203873656cf1cef6e"]
  },
  // ── Same alerts WITH the quick-reply button (31 Dec 2026). The approved
  // zq_view_alert / zq_enquiry_alert / school_new_application were created
  // WITHOUT a button (Meta: "Template does not contain button components"), so
  // the button templates are separate names. Sent first; old names = fallback.
  zq_view_alert_btn: {
    isNew: true, use: "Schools + sellers · profile view, masked visitor, See Visitor → Activate (any time)",
    body: "Someone viewed {{1}} on ZimQuote.\nVisitor: {{2}}\nVia: {{3}}\nTime: {{4}}\nTap See Visitor below for their details. This is an automated activity alert from ZimQuote.",
    button: "See Visitor",
    example: ["Tino Plumbing", "077 XXX XX18", "Facebook", "25 Dec, 17:52"]
  },
  zq_enquiry_alert_btn: {
    isNew: true, use: "Schools + sellers · enquiry, View Enquiry → masked preview + Activate (any time)",
    body: "New enquiry for {{1}} on ZimQuote.\nFrom: {{2}}\nMessage: {{3}}\nReference: {{4}}\nTap View Enquiry below to open it and reply. This is an automated alert from ZimQuote.",
    button: "View Enquiry",
    example: ["Firm Foundation Christian Academy", "077 XXX XX18", "Do the fees include transport?", "ENQ-FC0A9"]
  },
  school_new_application_btn: {
    isNew: true, use: "Schools · new application, View Application → preview + Activate & Open (any time)",
    body: "New student application received on ZimQuote.\nSchool: {{1}}\nGrade applied for: {{2}}\nReference: {{3}}\nReceived: {{4}}\nTap View Application below to open it. This is an automated alert from ZimQuote.",
    button: "View Application",
    example: ["Hillcrest College", "Form 1 · 2027 intake", "APP-7K2Q4", "21 Dec 2026, 22:30"]
  },
  // Already live - listed so you can see their status; not submitted from here.
  school_new_enquiry:              { existing: true, use: "Schools · fallback enquiry alert (no button)" },
  school_profile_view:             { existing: true, use: "Schools · fallback profile view (no button)" },
  supplier_new_request_v2:         { existing: true, use: "Sellers · requests; also the trial teaser fallback (2 buttons)" },
  supplier_link_opened:            { existing: true, use: "Sellers · profile view fallback (no button)" },
  supplier_link_opened_with_phone: { existing: true, use: "Sellers · profile view with number (paid)" },
  zq_ride_update:                  { existing: true, use: "Jobs Desk / bikers / trucks · one-line update; last fallback for admin + customer alerts" },
  zq_quote_update:                 { existing: true, use: "Quote Desk · older one-line update (fallback)" }
};

// ── WABA id (same lookup as the Broadcast page) ──────────────────────────────
let _waba = null;
// Every WhatsApp Business Account the token can reach (env id first)
async function _wabaCandidates() {
  const env = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || process.env.META_WABA_ID || process.env.WABA_ID;
  const ids = env ? [String(env)] : [];
  const t = TOKEN();
  if (t) {
    try {
      const r = await axios.get(`https://graph.facebook.com/${V}/debug_token`, { params: { input_token: t, access_token: t }, timeout: 10000 });
      const sc = r.data?.data?.granular_scopes || [];
      for (const id of sc.filter(x => /whatsapp/.test(x.scope || "")).flatMap(x => x.target_ids || [])) ids.push(String(id));
    } catch (_) {}
  }
  return [...new Set(ids)];
}
async function _wabaPhones(id) {
  try {
    const pr = await axios.get(`https://graph.facebook.com/${V}/${id}/phone_numbers`,
      { params: { fields: "id,display_phone_number,verified_name", limit: 50 }, headers: { Authorization: `Bearer ${TOKEN()}` }, timeout: 10000 });
    return pr.data?.data || [];
  } catch (_) { return null; }
}
/**
 * The WhatsApp Business Account that OWNS this bot's phone number. Templates are
 * per account: a template created on another account (e.g. the CRIPFCnt line)
 * can't be sent from the ZimQuote number - Meta answers "#132001 does not exist".
 */
export async function wabaId() {
  if (_waba) return _waba;
  const ids = await _wabaCandidates();
  const pn = String(PNID() || "");
  for (const id of ids) {
    const ph = await _wabaPhones(id);
    if (ph && ph.some(x => String(x.id) === pn)) { _waba = id; return _waba; }
  }
  // Couldn't prove ownership: env id, else the first one (old behaviour) - not cached
  return ids[0] || null;
}

const DOCTOR_NAMES = ["school_app_card", "school_enq_msg_card", "school_enq_card", "zq_view_alert_btn", "zq_view_alert", "school_profile_view", "school_new_enquiry", "school_new_lead"];
/**
 * Template doctor: for every account the token reaches - does it own the bot's
 * number, and what state are the alert templates in there.
 * → { botPhoneId, owner, accounts: [{ id, owns, phones, templates: { name: { status, category, language, buttons, vars } } }] }
 */
export async function templateDoctor(names = DOCTOR_NAMES) {
  const pn = String(PNID() || "");
  const out = { botPhoneId: pn, owner: "", envWaba: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || process.env.META_WABA_ID || process.env.WABA_ID || "", accounts: [] };
  for (const id of await _wabaCandidates()) {
    const phones = await _wabaPhones(id);
    const acc = { id, owns: !!phones && phones.some(x => String(x.id) === pn), phones: (phones || []).map(x => `${x.display_phone_number || x.id}${x.verified_name ? " (" + x.verified_name + ")" : ""}`), templates: {}, error: phones ? "" : "cannot read this account" };
    if (acc.owns) out.owner = id;
    try {
      let url = `https://graph.facebook.com/${V}/${id}/message_templates`;
      let params = { limit: 200, fields: "name,status,language,category,components,rejected_reason" };
      for (let page = 0; page < 6 && url; page++) {
        const r = await axios.get(url, { params, headers: { Authorization: `Bearer ${TOKEN()}` }, timeout: 15000 });
        for (const t of r.data?.data || []) {
          if (!names.includes(t.name)) continue;
          const body = (t.components || []).find(c => c.type === "BODY")?.text || "";
          const btns = ((t.components || []).find(c => c.type === "BUTTONS")?.buttons || []).map(b => `${b.type}:${b.text}`);
          const prev = acc.templates[t.name];
          if (!prev || t.status === "APPROVED") acc.templates[t.name] = { status: t.status, category: t.category, language: t.language,
            buttons: btns, vars: (body.match(/\{\{\d+\}\}/g) || []).length, reason: t.rejected_reason || "" };
        }
        url = r.data?.paging?.next || null; params = undefined;
      }
    } catch (e) { acc.error = errText(e); }
    out.accounts.push(acc);
  }
  return out;
}
/** Submit one of ALERT_TEMPLATES to the account that owns the bot number. */
export async function submitToOwner(name) {
  _waba = null;
  const id = await wabaId();
  if (!_waba) throw new Error("Could not prove which WhatsApp account owns this bot number - set WHATSAPP_BUSINESS_ACCOUNT_ID in .env to the ZimQuote account id.");
  void id;
  return submitTemplate(name);
}

// ── status cache ─────────────────────────────────────────────────────────────
let _st = { at: 0, map: null, error: "" };
export async function templateStatuses(force = false) {
  if (!force && _st.map && Date.now() - _st.at < 10 * 60000) return _st;
  if (!force && !_st.map && _st.error && Date.now() - _st.at < 2 * 60000) return _st;
  const id = await wabaId();
  if (!id || !TOKEN()) { _st = { at: Date.now(), map: null, error: "WABA id or token not configured" }; return _st; }
  try {
    const map = {};
    let url = `https://graph.facebook.com/${V}/${id}/message_templates`;
    let params = { limit: 200, fields: "name,status,language,category,rejected_reason" };
    for (let page = 0; page < 6 && url; page++) {
      const r = await axios.get(url, { params, headers: { Authorization: `Bearer ${TOKEN()}` }, timeout: 15000 });
      for (const t of r.data?.data || []) {
        const prev = map[t.name];
        // Keep the best language row (an APPROVED "en" wins)
        if (!prev || (t.status === "APPROVED" && prev.status !== "APPROVED")) map[t.name] = { status: t.status, language: t.language, category: t.category, reason: t.rejected_reason || "" };
      }
      url = r.data?.paging?.next || null; params = undefined;
    }
    _st = { at: Date.now(), map, error: "" };
  } catch (e) {
    _st = { at: Date.now(), map: _st.map, error: errText(e) };
  }
  return _st;
}
export function clearStatusCache() { _st = { at: 0, map: null, error: "" }; }
/** true = approved · false = known missing / pending / rejected · null = can't tell (try it). */
export async function isApproved(name) {
  const s = await templateStatuses();
  if (!s.map) return null;
  const t = s.map[name];
  return t ? t.status === "APPROVED" : false;
}
export async function usable(name) { return (await isApproved(name)) !== false; }

// ── send ─────────────────────────────────────────────────────────────────────
// Button versions of templates that were approved WITHOUT a button
export const BUTTON_VERSION = {
  zq_view_alert: process.env.ZQ_VIEW_BTN_TEMPLATE || "zq_view_alert_btn",
  zq_enquiry_alert: process.env.ZQ_ENQUIRY_BTN_TEMPLATE || "zq_enquiry_alert_btn",
  school_new_application: process.env.ZQ_APP_BTN_TEMPLATE || "school_new_application_btn",
  // Quote Desk / admin templates that may have been approved WITHOUT their button
  // (scripts/zq-template-audit.mjs checks and creates the _btn versions)
  zq_customer_update: process.env.ZQ_CUSTOMER_UPDATE_BTN || "zq_request_reply_alert",
  zq_quotation_ready: process.env.ZQ_QUOTATION_BTN || "zq_quotation_ready_btn",
  zq_document_ready: process.env.ZQ_DOCUMENT_BTN || "zq_document_ready_btn",
  zq_admin_alert: process.env.ZQ_ADMIN_ALERT_BTN || "zq_admin_request_alert"
};
// These may still go out WITHOUT their button when the button version isn't
// approved yet (a nudge / an admin alert is better late-buttoned than lost).
// Quotations / documents are NOT on this list: the Quote Desk queues them and
// delivers the full card the moment the customer replies.
const NO_BUTTON_OK = new Set(["zq_customer_update", "zq_admin_alert"]);
export async function sendTemplate(to, name, vars = [], payloads = [], header = null) {
  const alt = payloads.length ? BUTTON_VERSION[name] : "";
  if (alt && alt !== name) {
    try { await _sendTemplateOnce(to, alt, vars, payloads, header); return true; }
    catch (e) {
      // Not approved yet → try the old name (Meta refuses buttons there - the
      // caller's fallback chain then carries on, with both reasons logged)
      try { await _sendTemplateOnce(to, name, vars, payloads, header); return true; }
      catch (e2) {
        if (NO_BUTTON_OK.has(name) && _noButtonsErr(e2)) { await _sendTemplateOnce(to, name, vars, [], header); return "nobutton"; }
        throw new Error(`${alt}: ${errText(e)} | ${name}: ${errText(e2)}`);
      }
    }
  }
  try { return await _sendTemplateOnce(to, name, vars, payloads, header); }
  catch (e) {
    if (payloads.length && NO_BUTTON_OK.has(name) && _noButtonsErr(e)) { await _sendTemplateOnce(to, name, vars, [], header); return "nobutton"; }
    throw e;
  }
}
// Meta: "#132018 … Template does not contain button components, no parameters allowed"
function _noButtonsErr(e) {
  const d = JSON.stringify(e?.response?.data?.error || {}) + " " + (e?.message || "");
  return /132018/.test(d) && /button/i.test(d);
}
async function _sendTemplateOnce(to, name, vars = [], payloads = [], header = null) {
  const components = [];
  if (header?.link) components.push({ type: "header", parameters: [{ type: "document", document: { link: header.link, filename: String(header.filename || "document.pdf").slice(0, 120) } }] });
  if (vars.length) components.push({ type: "body", parameters: vars.map(v => ({ type: "text", text: cut(oneLine(v) || "-", 900) })) });
  payloads.forEach((p, i) => components.push({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload: String(p) }] }));
  const post = code => axios.post(`https://graph.facebook.com/${V}/${PNID()}/messages`,
    { messaging_product: "whatsapp", to: intl(to), type: "template", template: { name, language: { code }, components } },
    { headers: { Authorization: `Bearer ${TOKEN()}`, "Content-Type": "application/json" }, timeout: 15000 });
  try { await post("en"); }
  catch (e) {
    // #132001 = no "en" version: the template may have been created as English (US) / (UK)
    if (e?.response?.data?.error?.code !== 132001 && !/132001|does not exist/i.test(errText(e))) throw e;
    let alt = "";
    try { alt = (await templateStatuses())?.map?.[name]?.language || ""; } catch (_) {}
    const tries = [...new Set([alt, "en_US", "en_GB"].filter(c => c && c !== "en"))];
    let last = e;
    for (const c of tries) { try { await post(c); return true; } catch (e2) { last = e2; } }
    throw last;
  }
  return true;
}
// Last error per template (shown on Admin → School → 🔔 Alert Check)
const _lastErr = new Map();
export function lastTemplateErrors() { return Object.fromEntries(_lastErr); }
/**
 * Try templates in order → { ok, name, error }. Every template is really tried:
 * Meta's answer decides (a status lookup on the wrong account used to skip
 * approved templates as "not approved" and drop the buttons).
 */
export async function sendFirst(to, attempts = []) {
  let error = "";
  for (const a of attempts) {
    if (!a?.name) continue;
    try {
      const r = await sendTemplate(to, a.name, a.vars || [], a.payloads || [], a.header || null);
      _lastErr.delete(a.name);
      return { ok: true, name: a.name, error: "", noButton: r === "nobutton" };
    } catch (e) {
      const m = errText(e);
      error += ` | ${a.name}: ${m}`;
      _lastErr.set(a.name, { at: new Date().toISOString(), error: String(m).slice(0, 200) });
      console.warn(`[ZQ TEMPLATE] ${a.name} → ${intl(to)} failed: ${m}`);
    }
  }
  return { ok: false, name: "", error: error.replace(/^ \| /, "") };
}

// ═════════════════════════════════════════════════════════════════════════════
// ANY message with buttons, outside the 24h window (assuredDesk.notifyAny →
// Inbox replies, admin messages, register / list / quote / book options, pay
// requests, Jobs Desk, trucks, riders …)
//   pay request → zq_pay_card        [ref, what for, amount]   💳 Pay Now · 💬 Ask a Question
//   otherwise   → zq_request_update  [ref, message]            📂 Open · 💬 Reply
// "Open" carries the message's main button (List My Business, Request a Quote,
// Set Price, …) and "Reply" its reply button. → { ok, name, error }
// ═════════════════════════════════════════════════════════════════════════════
const PAY_TPL = () => process.env.ZQ_PAY_CARD_TEMPLATE || "zq_pay_card";
const REQ_TPL = () => process.env.ZQ_REQUEST_UPDATE_TEMPLATE || "zq_request_update";
const MENU_IDS = /^(main_menu_back|main_menu|menu|zq_home)$/i;
const REPLY_IDS = /^(zqc_ask|zqc_iam_chat|pjob_reply_.+|qd_chat_.+|qd_upd_.+|.+_reply(_.+)?)$/i;
export async function sendButtonNotice(to, { ref = "ZimQuote", line = "", buttons = [], pay = null } = {}) {
  const list = (buttons || []).filter(b => b && b.id);
  const reply = list.find(b => REPLY_IDS.test(b.id));
  const open = list.find(b => b !== reply && !MENU_IDS.test(b.id)) || reply || list[0];
  const replyId = reply?.id || "zqc_ask";
  const openId = open?.id || "main_menu_back";
  const hint = open && open !== reply ? ` · Tap Open: ${String(open.title || "").replace(/^[^\p{L}\p{N}]+/u, "")}` : "";
  const tries = [];
  if (pay && pay.ref) {
    tries.push({ name: PAY_TPL(), vars: [pay.ref, cut(oneLine(pay.desc || line || ref), 300) || "ZimQuote", `$${Number(pay.amount || 0).toFixed(2)}`],
      payloads: [pay.payload || `zqi_pay_${String(pay.ref).toLowerCase()}`, replyId] });
  }
  tries.push({ name: REQ_TPL(), vars: [cut(oneLine(ref), 60) || "ZimQuote", cut(oneLine(line) + hint, 900) || "-"], payloads: [openId, replyId] });
  return sendFirst(to, tries);
}

/**
 * Profile view for a LOCKED account (trial / unpaid) - same pattern as school
 * applications: approved Utility template zq_view_alert, its See Visitor button
 * opens the masked visitor + 🔓 Activate card (payload `activate`).
 * → { ok, name, error }
 */
export async function sendLockedViewAlert(to, { label = "your business", visitor = "A visitor", via = "ZimQuote", ts = "", activate, later = "main_menu_back" } = {}) {
  const when = ts || new Date().toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" });
  const vars = [label, visitor || "A visitor", via || "ZimQuote", when];
  void later;
  // Same button (→ 🔓 Activate) on the enquiry template if the view template is refused
  return sendFirst(to, [
    { name: "zq_view_alert", vars, payloads: [activate] },
    { name: "zq_enquiry_alert", vars: [label, visitor || "A visitor", `Viewed your profile (${via || "ZimQuote"}) - tap below to see who`, `VIEW ${when}`], payloads: [activate] }
  ]);
}

/**
 * Enquiry for a LOCKED account - zq_enquiry_alert; View Enquiry opens the masked
 * preview with 🔓 Activate (exactly like View Application on school applications).
 * → { ok, name, error }
 */
export async function sendLockedEnquiryAlert(to, { label = "your business", from = "A customer", about = "Enquiry", message = "", ref = "", activate, open } = {}) {
  return sendFirst(to, [
    { name: "zq_enquiry_alert", vars: [label, from, message || `${about} - hidden, tap View Enquiry to read it`, ref || "ZimQuote"], payloads: [open || activate] }
  ]);
}

// ── submit to Meta ───────────────────────────────────────────────────────────
export async function submitTemplate(name) {
  const t = ALERT_TEMPLATES[name];
  if (!t || !t.body) throw new Error("This template can't be submitted from here.");
  const id = await wabaId();
  if (!id) throw new Error("Could not find your WhatsApp Business Account id. Set WHATSAPP_BUSINESS_ACCOUNT_ID in .env and restart.");
  const components = [];
  if (t.header === "DOCUMENT") components.push({ type: "HEADER", format: "DOCUMENT", example: { header_handle: [await _sampleHandle()] } });
  components.push({ type: "BODY", text: t.body, example: { body_text: [t.example] } });
  const btns = (t.buttons || [t.button]).filter(Boolean);
  if (btns.length) components.push({ type: "BUTTONS", buttons: btns.map(b => ({ type: "QUICK_REPLY", text: b })) });
  const post = comps => axios.post(`https://graph.facebook.com/${V}/${id}/message_templates`,
    { name, language: "en", category: "UTILITY", components: comps },
    { headers: { Authorization: `Bearer ${TOKEN()}`, "Content-Type": "application/json" }, timeout: 20000 });
  try {
    const r = await post(components);
    clearStatusCache();
    return r.data?.status || "PENDING";
  } catch (e) {
    // Some accounts refuse emojis in button text - same buttons, plain text
    if (btns.some(b => /[^\x00-\x7F]/.test(b)) && /button/i.test(errText(e))) {
      const plain = components.map(c => c.type !== "BUTTONS" ? c : { ...c, buttons: c.buttons.map(b => ({ ...b, text: b.text.replace(/[^\x00-\x7F]/g, "").trim() })) });
      try { const r2 = await post(plain); clearStatusCache(); return (r2.data?.status || "PENDING") + " (buttons without emoji)"; }
      catch (e2) { throw new Error(errText(e2)); }
    }
    throw new Error(errText(e));
  }
}

// A DOCUMENT header needs a sample file uploaded to Meta (Resumable Upload API).
async function _appId() {
  if (process.env.META_APP_ID || process.env.WHATSAPP_APP_ID) return process.env.META_APP_ID || process.env.WHATSAPP_APP_ID;
  try {
    const r = await axios.get(`https://graph.facebook.com/${V}/debug_token`, { params: { input_token: TOKEN(), access_token: TOKEN() }, timeout: 10000 });
    return r.data?.data?.app_id ? String(r.data.data.app_id) : null;
  } catch (_) { return null; }
}
async function _samplePdf() {
  try {
    const PDFDocument = (await import("pdfkit")).default;
    return await new Promise((resolve, reject) => {
      const d = new PDFDocument({ size: "A4", margin: 50 }); const parts = [];
      d.on("data", c => parts.push(c)); d.on("end", () => resolve(Buffer.concat(parts))); d.on("error", reject);
      d.fontSize(22).text("ZimQuote - Quotation", { align: "left" }).moveDown();
      d.fontSize(12).text("QT-000009 · Request QR-7330F").moveDown().text("20 bags of cement x $20.00 = $400.00").moveDown().fontSize(14).text("Total: $400.00");
      d.end();
    });
  } catch (_) {
    return Buffer.from("%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF");
  }
}
async function _sampleHandle() {
  const app = await _appId();
  if (!app) throw new Error("Meta needs a sample PDF for this template and the app id couldn't be found. Set META_APP_ID in .env, or create it in WhatsApp Manager (Header: Document, upload any PDF) using the text shown on this page.");
  const pdf = await _samplePdf();
  try {
    const s = await axios.post(`https://graph.facebook.com/${V}/${app}/uploads`, null,
      { params: { file_name: "zimquote-quotation.pdf", file_length: pdf.length, file_type: "application/pdf", access_token: TOKEN() }, timeout: 20000 });
    const up = await axios.post(`https://graph.facebook.com/${V}/${s.data.id}`, pdf,
      { headers: { Authorization: `OAuth ${TOKEN()}`, file_offset: "0", "Content-Type": "application/pdf" }, timeout: 30000, maxBodyLength: Infinity });
    if (!up.data?.h) throw new Error("no handle returned");
    return up.data.h;
  } catch (e) {
    throw new Error(`Uploading the sample PDF to Meta failed (${errText(e)}). Create it in WhatsApp Manager instead: Header = Document, upload any PDF, then paste the text shown on this page.`);
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// ADMINS - alerts that reach them any time (inside 24h: normal message; outside: template)
// ═════════════════════════════════════════════════════════════════════════════
export async function inWindow(phone) {
  try { const m = await import("./assuredDesk.js"); return !!(await m.inWindow(intl(phone))); } catch (_) { return false; }
}
/**
 * One admin alert outside the 24h window: zq_admin_alert [type, details, ref] with an Open
 * button (payload = what the in-window message's main button would do), then the approved
 * one-line zq_ride_update as the last resort. → { ok, name, error }
 */
export async function adminAlertTemplate(to, { type = "ZimQuote activity", details = "", ref = "", payload = "" } = {}) {
  return sendFirst(to, [
    { name: "zq_admin_alert", vars: [cut(oneLine(type), 120) || "ZimQuote activity", cut(oneLine(details), 700) || "-", cut(oneLine(ref), 60) || "-"], payloads: [payload || "qda_desk"] },
    { name: process.env.ZQ_ASSURED_TEMPLATE || "zq_ride_update", vars: [cut(oneLine(ref || type), 60) || "ZimQuote", cut(oneLine(`${type} · ${details}`), 900)] }
  ]);
}

// ═════════════════════════════════════════════════════════════════════════════
// SELLERS - enquiries sent from Admin → Profile Activity
// ═════════════════════════════════════════════════════════════════════════════
const col = n => mongoose.connection.collection(n);
async function SP() { return (await import("../models/supplierProfile.js")).default; }
async function _sender() { return import("./metaSender.js"); }
async function _inWindow(phone) {
  try {
    const PC = (await import("../models/phoneContact.js")).default;
    const c = await PC.findOne({ phone: intl(phone) }, { updatedAt: 1 }).lean();
    return !!c?.updatedAt && Date.now() - new Date(c.updatedAt).getTime() < 23 * 3600 * 1000;
  } catch (_) { return false; }
}
async function _plans() {
  try { return (await import("./sellerTrial.js")).SELLER_PLANS; }
  catch (_) { return { monthly: { price: 10 }, annual: { price: 80 } }; }
}
const money = n => `$${Number(n || 0).toFixed(0)}`;

/** Paid = can see customers. Trial / inactive / suspended = locked. */
export function sellerPaid(sp) {
  return !!sp && sp.trialActive !== true && sp.suspended !== true && sp.subscriptionStatus === "active";
}
export function enquiryRef(id) { return `ENQ-${String(id).slice(-5).toUpperCase()}`; }

function _sellerCard(sp, e, locked) {
  const who = e.visitorPhone ? (locked ? maskNo(e.visitorPhone) : localNo(e.visitorPhone)) : "A customer";
  const msg = String(e.fullNote || e.note || "").trim();
  return `💬 *New customer enquiry*\n\n` +
    `🏪 ${sp.businessName || "Your business"}\n` +
    `📞 ${who}\n` +
    `🔖 Ref: ${e.ref}\n\n` +
    (e.messageOpen && msg ? `💬 "${cut(msg, 700)}"\n\n` : "") +
    `Tap *View Enquiry* to ${locked ? "open it" : (e.messageOpen ? "reply" : "read it and reply")}.`;
}

/**
 * Send one Profile Activity enquiry to a seller (all their alert numbers).
 * `e` is the saved ManualEnquiry record (with _id, ref, note/fullNote, visitorPhone, messageOpen, numberMode).
 * → { ok, locked, channels[] }
 */
export async function sendSellerEnquiry(sp, e, phones = []) {
  const locked = !sellerPaid(sp) && e.numberMode !== "full";
  const msg = oneLine(e.fullNote || e.note || "");
  const who = e.visitorPhone ? (locked ? maskNo(e.visitorPhone) : localNo(e.visitorPhone)) : "A customer";
  const msgVar = e.messageOpen && msg ? cut(msg, 600) : (locked ? "Hidden - tap View Enquiry to read it" : "Tap View Enquiry to read it");
  const payload = `zqe_open_${e._id}`;
  const targets = [...new Set((phones.length ? phones : [sp.phone, ...(sp.notificationContacts || [])]).map(intl).filter(Boolean))];

  // Keep the full lead for replay after paying (sellerTrial.activateSellerPaid replays trialHeld)
  if (locked) {
    const text = `💬 *Customer enquiry* · ${e.ref}\n\n📞 ${e.visitorPhone ? localNo(e.visitorPhone) : "No number given"}${e.visitorPhone ? `\nhttps://wa.me/${intl(e.visitorPhone)}` : ""}\n\n💬 ${msg || "-"}`;
    (await SP()).updateOne({ _id: sp._id }, { $push: { trialHeld: { $each: [{
      at: new Date(), kind: "enquiry", ref: e.ref, buyer: intl(e.visitorPhone), text: text.slice(0, 3500), buttons: []
    }], $slice: -40 } } }).catch(() => {});
  }

  const channels = [];
  let ok = false;
  const { sendButtons } = await _sender();
  for (const to of targets) {
    let done = false;
    if (await _inWindow(to)) {
      const btns = locked
        ? [{ id: `stl_pkg_${sp._id}`, title: "🔓 Activate & View" }, { id: payload, title: "💬 View Enquiry" }]
        : [{ id: payload, title: "💬 View Enquiry" }, { id: "main_menu_back", title: "🏠 Main Menu" }];
      try { await sendButtons(to, { text: _sellerCard(sp, e, locked), buttons: btns }); done = true; channels.push("card"); }
      catch (_) {}
    }
    if (!done && locked) {
      const r = await sendLockedEnquiryAlert(to, { label: sp.businessName || "your business", from: who,
        about: e.messageOpen && msg ? `Customer enquiry - ${cut(msg, 200)}` : "Customer enquiry - details hidden",
        message: msgVar, ref: e.ref, activate: `stl_pkg_${sp._id}`, open: payload });
      if (r.ok) { done = true; channels.push(r.name); }
    }
    if (!done) {
      const r = await sendFirst(to, [
        { name: "zq_enquiry_alert", vars: [sp.businessName || "your business", who, msgVar, e.ref], payloads: [payload] },
        // Approved 2-button fallback (same one the seller trial teaser uses): buttons open the enquiry / later
        { name: process.env.ZQ_SELLER_TEASER_TEMPLATE || "supplier_new_request_v2",
          vars: [locked ? `🔒 Customer enquiry - ${e.messageOpen && msg ? cut(msg, 200) : "details hidden"}` : `Customer enquiry - ${e.messageOpen && msg ? cut(msg, 200) : "tap to read"}`,
                 who === "A customer" ? "ZimQuote customer" : `Customer ${who}`,
                 locked ? "Activate to see the number and reply" : "Reply on WhatsApp", e.ref],
          payloads: [payload, "main_menu_back"] }
      ]);
      if (r.ok) { done = true; channels.push(r.name); }
      else console.warn(`[ZQ LEAD] seller enquiry ${e.ref} → ${to}: ${r.error}`);
    }
    if (done) ok = true;
  }
  return { ok, locked, channels };
}

/** Seller tapped View Enquiry (zqe_open_<id>). */
export async function openSellerEnquiry(from, id) {
  const { sendButtons, sendText } = await _sender();
  if (!isId(id)) { await sendText(from, "That enquiry link is not valid. Type *menu* to continue."); return true; }
  const e = await col("manualenquiries").findOne({ _id: { $in: [new mongoose.Types.ObjectId(id), id] } });
  if (!e) { await sendText(from, "This enquiry is no longer available. Type *menu* to continue."); return true; }
  const Supplier = await SP();
  const sp = e.supplierId ? await Supplier.findById(e.supplierId).lean() : await Supplier.findOne({ phone: e.supplierPhone }).lean();
  const me = intl(from);
  const mine = sp && [sp.phone, ...(sp.notificationContacts || [])].map(intl).includes(me);
  if (!mine) { await sendText(from, "This enquiry belongs to another business."); return true; }
  const locked = !sellerPaid(sp) && e.numberMode !== "full";
  const msg = String(e.fullNote || e.note || "").trim();
  col("manualenquiries").updateOne({ _id: e._id }, { $inc: { openCount: 1 }, $set: { lastOpenedAt: new Date(), ...(locked ? { lockedHits: (e.lockedHits || 0) + 1 } : {}) } }).catch(() => {});
  import("./adminActivity.js").then(m => m.adminActivity({
    type: "view", kind: locked ? "seller_enquiry_locked" : "seller_enquiry_open", phone: me,
    title: `${locked ? "🔒" : "💬"} ${sp.businessName} opened enquiry ${e.ref}`,
    detail: locked ? "Locked - shown the Activate card" : "Opened in full",
    subject: `zqe:${e._id}`, link: `/zq-admin/suppliers/${sp._id}`
  })).catch(() => {});

  if (!locked) {
    await sendButtons(from, {
      text: `💬 *Customer enquiry* · ${e.ref}\n\n🏪 ${sp.businessName}\n` +
        (e.visitorPhone ? `📞 ${localNo(e.visitorPhone)}\n👉 Chat now: https://wa.me/${intl(e.visitorPhone)}\n` : `📞 No number was left - reply here and ZimQuote will pass it on.\n`) +
        `\n💬 ${msg || "(no message)"}\n\n_Reply fast - customers choose quick responders._`,
      buttons: [{ id: "my_supplier_account", title: "🏪 My Store" }, { id: "main_menu_back", title: "🏠 Main Menu" }]
    });
    return true;
  }
  const P = await _plans();
  const words = msg ? msg.split(/\s+/).filter(Boolean).length : 0;
  await sendButtons(from, {
    text: `🔒 *Customer enquiry* · ${e.ref}\n\n🏪 ${sp.businessName}\n` +
      (e.visitorPhone ? `📞 ${maskNo(e.visitorPhone)}\n` : "") +
      (e.messageOpen && msg ? `💬 ${cut(msg, 600)}\n` : (words ? `💬 ${words} words - hidden\n` : "")) +
      `\n🔓 Activate your ZimQuote plan to see this customer's number and reply - *${money(P.monthly.price)} / month* or *${money(P.annual.price)} / year* with EcoCash or OneMoney. Everything waiting opens straight away.`,
    buttons: [{ id: `stl_pkg_${sp._id}`, title: "🔓 Activate & View" }, { id: "main_menu_back", title: "🏠 Main Menu" }]
  });
  return true;
}

/** Seller profile view (not paid): masked visitor + See Visitor → Activate. → { ok, channel } | null when not used */
export async function sendSellerViewLocked(sp, { visitorPhone = "", via = "ZimQuote link", phones = [] } = {}) {
  if (sellerPaid(sp)) return null;
  if (!(await usable("zq_view_alert"))) return null;          // not approved yet → caller keeps the old alert
  if (visitorPhone) {
    (await SP()).updateOne({ _id: sp._id }, { $push: { trialHeld: { $each: [{ at: new Date(), kind: "view", ref: via, buyer: intl(visitorPhone), text: "", buttons: [] }], $slice: -40 } } }).catch(() => {});
  }
  const ts = new Date().toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" });
  const targets = [...new Set((phones.length ? phones : [sp.phone, ...(sp.notificationContacts || [])]).map(intl).filter(Boolean))];
  let ok = false;
  let channel = "";
  const { sendButtons } = await _sender();
  for (const to of targets) {
    if (await _inWindow(to)) {
      try {
        await sendButtons(to, { text: `👀 *Someone viewed ${sp.businessName || "your business"}*\n\n📱 ${visitorPhone ? maskNo(visitorPhone) : "A visitor"}\n🔗 Via: ${via}\n⏰ ${ts}\n\n🔓 Activate to see who's looking at you and reach them first.`,
          buttons: [{ id: `stl_pkg_${sp._id}`, title: "🔓 Activate & View" }, { id: "stl_later", title: "Not now" }] });
        ok = true; channel = channel || "card"; continue;
      } catch (_) {}
    }
    const r = await sendLockedViewAlert(to, { label: sp.businessName || "your business", visitor: visitorPhone ? maskNo(visitorPhone) : "A visitor", via, ts, activate: `stl_pkg_${sp._id}`, later: "stl_later" });
    if (r.ok) { ok = true; channel = r.name; }
  }
  return { ok, channel };
}

/** Early chatbot hook (called from zqConcierge.conciergeAction). */
export async function leadAction(from, action) {
  const a = typeof action === "string" ? action.trim().toLowerCase() : "";
  const m = a.match(/^zqe_open_([a-f0-9]{24})$/);
  if (!m) return false;
  try { return await openSellerEnquiry(from, m[1]); }
  catch (e) { console.error("[ZQ LEAD] open:", e.message); return false; }
}

export default { ALERT_TEMPLATES, templateStatuses, isApproved, usable, sendTemplate, sendFirst, submitTemplate, sendLockedViewAlert, sendLockedEnquiryAlert,
  sendSellerEnquiry, openSellerEnquiry, sendSellerViewLocked, leadAction, sellerPaid, maskNo, localNo, enquiryRef };
