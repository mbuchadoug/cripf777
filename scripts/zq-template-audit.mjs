// scripts/zq-template-audit.mjs - which "outside 24h" templates are approved, and do they have buttons?
// Run on the server:
//   cd /var/www/cripf777 && node scripts/zq-template-audit.mjs            (just look)
//   cd /var/www/cripf777 && node scripts/zq-template-audit.mjs create     (also submit the missing ones)
// Nothing is sent to any customer. "create" only submits templates that do not exist yet.
import "dotenv/config";
import { templateDoctor, submitToOwner, ALERT_TEMPLATES } from "../services/zqLeadAlerts.js";

const NEED_BUTTONS = {
  zq_request_update: 2, zq_pay_card: 2,
  zq_customer_update: 1, zq_request_reply_alert: 1,
  zq_quotation_ready: 3, zq_quotation_ready_btn: 3,
  zq_document_ready: 1, zq_document_ready_btn: 1,
  zq_admin_alert: 1, zq_admin_request_alert: 1,
  zq_job_card: 2, zq_job_update_card: 2, zq_partner_reply_card: 1,
  supplier_new_request_v2: 2, zq_ride_update: 0
};
// Made by the script if missing (the _btn twins copy the wording Meta already approved)
const CREATE = ["zq_request_update", "zq_request_reply_alert", "zq_admin_request_alert", "zq_quotation_ready_btn", "zq_document_ready_btn"];

const names = Object.keys(NEED_BUTTONS);
const doc = await templateDoctor(names);
const acc = doc.accounts.find(a => a.owns) || doc.accounts[0];
if (!acc) { console.log("❌ Could not read any WhatsApp account with this token."); process.exit(1); }
console.log(`WhatsApp account ${acc.id}${acc.owns ? " (owns the bot number ✅)" : " (could NOT prove it owns the bot number)"}\n`);

const missing = [];
for (const n of names) {
  const t = acc.templates[n];
  const want = NEED_BUTTONS[n];
  if (!t) { console.log(`➖ ${n.padEnd(26)} not on the account`); missing.push(n); continue; }
  const btn = t.buttons.length;
  const ok = t.status === "APPROVED" && btn >= want && t.category === "UTILITY";
  const note = [t.status, t.category, `${btn} button(s)${btn < want ? ` - needs ${want}` : ""}`, t.reason].filter(Boolean).join(" · ");
  console.log(`${ok ? "✅" : t.status === "APPROVED" ? "⚠️ " : "⏳"} ${n.padEnd(26)} ${note}`);
}

if (process.argv[2] !== "create") {
  console.log("\nTo submit the missing ones:  node scripts/zq-template-audit.mjs create");
  process.exit(0);
}
console.log("");
for (const n of CREATE) {
  if (!missing.includes(n)) continue;
  if (!ALERT_TEMPLATES[n]) continue;
  try { console.log(`📨 ${n}: ${await submitToOwner(n)}`); }
  catch (e) { console.log(`❌ ${n}: ${e.message}  → create it by hand (details in DEPLOY.md)`); }
}
process.exit(0);
