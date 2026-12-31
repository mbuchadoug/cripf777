// scripts/zq-button-test.mjs - ask Meta directly why the button templates fail.
// Run on the server:  cd /var/www/cripf777 && node scripts/zq-button-test.mjs 263789901058
// It (1) prints how each button template is defined on Meta, then (2) sends each one
// to the number you give, built EXACTLY like the alert code builds it, and prints
// Meta's own answer (message id = works, or the exact error code + reason).
import "dotenv/config";
import axios from "axios";

const V = "v24.0";
const TOKEN = process.env.META_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;
const PNID = process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID || process.env.PHONE_NUMBER_ID;
const TO = String(process.argv[2] || "263789901058").replace(/\D+/g, "");
const H = { headers: { Authorization: `Bearer ${TOKEN}` }, timeout: 20000 };
const err = e => JSON.stringify(e?.response?.data?.error || { message: e.message });
const NAMES = ["zq_view_alert", "zq_enquiry_alert", "school_new_application", "school_view_activate", "school_enquiry_waiting"];

console.log(`Bot phone id: ${PNID} · token: ${TOKEN ? "set" : "MISSING"} · test number: ${TO}\n`);

// 1) Which account owns the bot number, and how are the templates defined there?
let owner = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || "";
try {
  const pn = await axios.get(`https://graph.facebook.com/${V}/${PNID}`, { ...H, params: { fields: "display_phone_number,verified_name" } });
  console.log(`Bot number: ${pn.data.display_phone_number} (${pn.data.verified_name})`);
} catch (e) { console.log("Bot number lookup failed:", err(e)); }
try {
  const d = await axios.get(`https://graph.facebook.com/${V}/debug_token`, { params: { input_token: TOKEN, access_token: TOKEN }, timeout: 20000 });
  const ids = [...new Set((d.data?.data?.granular_scopes || []).filter(s => /whatsapp/.test(s.scope)).flatMap(s => s.target_ids || []))];
  for (const id of ids) {
    let nums = [];
    try { nums = (await axios.get(`https://graph.facebook.com/${V}/${id}/phone_numbers`, { ...H, params: { fields: "id,display_phone_number" } })).data.data || []; } catch (_) {}
    const owns = nums.some(n => String(n.id) === String(PNID));
    if (owns) owner = id;
    console.log(`Account ${id}${owns ? "  <== owns the bot number" : ""}: ${nums.map(n => n.display_phone_number).join(", ") || "-"}`);
  }
} catch (e) { console.log("debug_token failed:", err(e)); }

const defs = {};
if (owner) {
  try {
    const r = await axios.get(`https://graph.facebook.com/${V}/${owner}/message_templates`, { ...H, params: { limit: 200, fields: "name,status,language,category,components" } });
    for (const t of r.data.data || []) if (NAMES.includes(t.name)) {
      const body = (t.components || []).find(c => c.type === "BODY")?.text || "";
      const btns = ((t.components || []).find(c => c.type === "BUTTONS")?.buttons || []).map(b => `${b.type}:"${b.text}"`);
      defs[t.name] = { vars: (body.match(/\{\{\d+\}\}/g) || []).length, btns: btns.length };
      console.log(`\n${t.name} · ${t.status} · ${t.category} · language=${t.language} · body vars=${defs[t.name].vars} · buttons=${btns.join(", ") || "NONE"}\n  "${body.replace(/\n/g, " / ")}"`);
    }
  } catch (e) { console.log("Template list failed:", err(e)); }
}

// 2) Send each one exactly like the alert code does
const tests = {
  zq_view_alert: [["Test School", "078 XXX XX58", "ZimQuote school search", "31 Dec, 17:27"], ["sapp_pkg_000000000000000000000000"]],
  zq_enquiry_alert: [["Test School", "078 XXX XX58", "Parent message - hidden, tap View Enquiry to read it", "ENQ-TEST1"], ["sapp_open_000000000000000000000000"]],
  school_new_application: [["Test School", "Grade 1 · 2027 intake", "APP-TEST1", "31 Dec 2026, 17:27"], ["sapp_open_000000000000000000000000"]],
  school_view_activate: [["Test School", "078 XXX XX58", "31 Dec, 17:27"], ["sapp_pkg_000000000000000000000000"]],
  school_enquiry_waiting: [["Test School", "Parent message", "ENQ-TEST1", "31 Dec 2026, 17:27"], ["sapp_open_000000000000000000000000"]]
};
console.log("\n── Sending to " + TO + " ──");
for (const [name, [vars, payloads]] of Object.entries(tests)) {
  const components = [{ type: "body", parameters: vars.map(t => ({ type: "text", text: t })) },
    ...payloads.map((p, i) => ({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload: p }] }))];
  try {
    const r = await axios.post(`https://graph.facebook.com/${V}/${PNID}/messages`,
      { messaging_product: "whatsapp", to: TO, type: "template", template: { name, language: { code: "en" }, components } },
      { headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, timeout: 20000 });
    console.log(`✅ ${name}: accepted, message id ${r.data?.messages?.[0]?.id}`);
  } catch (e) { console.log(`❌ ${name}: ${err(e)}`); }
}
console.log("\nCopy everything above and send it to Claude.");
process.exit(0);