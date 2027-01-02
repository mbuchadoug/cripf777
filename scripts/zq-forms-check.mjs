// scripts/zq-forms-check.mjs - why is the bot (not) showing the forms?  Sends you a real test form.
//   node scripts/zq-forms-check.mjs 263771446827          (a number that is a user of a business)
import "dotenv/config";
import fs from "fs";
import axios from "axios";
import mongoose from "mongoose";

const V = process.env.META_GRAPH_VERSION || "v21.0";
const H = { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN}` };
const ok = (c, m, fix = "") => console.log(`${c ? "✅" : "❌"} ${m}${!c && fix ? `\n     → ${fix}` : ""}`);
const has = (f, t) => { try { return fs.readFileSync(f, "utf8").includes(t); } catch (_) { return false; } };

console.log("1. Files on the server");
ok(fs.existsSync("services/bizForms.js"), "services/bizForms.js is there", "unzip the pack into /var/www/cripf777");
ok(has("services/chatbotEngine.js", "handleFormsMessage"), "chatbotEngine.js opens forms", "copy the pack's services/chatbotEngine.js");
ok(has("routes/meta_webhook.js", "nfm_reply"), "meta_webhook.js receives submitted forms", "copy the pack's routes/meta_webhook.js");
ok(!/^(off|0|false|no)$/i.test(String(process.env.ZQ_FORMS || "")), "ZQ_FORMS is not off", "remove ZQ_FORMS=off from .env");

await mongoose.connect(process.env.MONGODB_URI);
const F = await import("../services/bizForms.js");
console.log("\n2. Forms on your WhatsApp account");
const ids = await F.flowIds();
for (const [k, v] of Object.entries(F.KINDS)) {
  if (!ids[k]) { ok(false, `${k}: no form id saved`, "run: node scripts/zq-forms-setup.mjs"); continue; }
  try {
    const d = (await axios.get(`https://graph.facebook.com/${V}/${ids[k]}`, { headers: H, params: { fields: "name,status,validation_errors" } })).data;
    ok(d.status === "PUBLISHED", `${k}: ${d.name} (${ids[k]}) ${d.status}`, d.status === "DRAFT" ? "publish it: node scripts/zq-forms-setup.mjs" : "run: node scripts/zq-forms-setup.mjs --replace");
    (d.validation_errors || []).forEach(x => console.log(`     - ${x.error_type || ""}: ${x.message || ""}`));
  } catch (e) { ok(false, `${k}: ${ids[k]} - ${JSON.stringify(e?.response?.data?.error || e.message)}`, "run: node scripts/zq-forms-setup.mjs --replace"); }
}

const phone = String(process.argv[2] || "").replace(/\D+/g, "").replace(/^0/, "263");
if (phone) {
  console.log(`\n3. Sending a test receipt form to ${phone}`);
  const sent = await F.handleFormsMessage({ from: phone, action: "new_receipt" });
  ok(sent, sent ? "form sent - check WhatsApp (the reason is printed above if not)" : "the bot would use the old questions - see the [FORMS] line above for why");
} else console.log("\n3. Add your number to send yourself a test form: node scripts/zq-forms-check.mjs 2637...");
process.exit(0);
