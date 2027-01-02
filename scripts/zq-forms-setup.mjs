// scripts/zq-forms-setup.mjs - create + publish the one-screen WhatsApp forms (Flows)
//   cd /var/www/cripf777 && node scripts/zq-forms-setup.mjs            list / create the missing ones
//   cd /var/www/cripf777 && node scripts/zq-forms-setup.mjs --replace  publish a fresh version of every form
//   cd /var/www/cripf777 && node scripts/zq-forms-setup.mjs --off      stop using the forms (old questions come back)
// The form ids are saved in MongoDB (zq_settings, _id "zq_flows"); the bot picks them up within 5 minutes.
import "dotenv/config";
import axios from "axios";
import mongoose from "mongoose";
import { KINDS, buildFlowJson } from "../services/bizForms.js";
import { wabaId } from "../services/zqLeadAlerts.js";

const V = process.env.META_GRAPH_VERSION || "v21.0";
const TOKEN = process.env.META_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;
const H = { Authorization: `Bearer ${TOKEN}` };
const replace = process.argv.includes("--replace"), off = process.argv.includes("--off");
const err = (e) => JSON.stringify(e?.response?.data?.error || e.message);

await mongoose.connect(process.env.MONGODB_URI);
const col = mongoose.connection.collection("zq_settings");
if (off) { await col.deleteOne({ _id: "zq_flows" }); console.log("Forms switched off - the bot is back to the step-by-step questions (within 5 minutes)."); process.exit(0); }

const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || await wabaId();
if (!waba) { console.log("❌ Could not find the WhatsApp Business Account id. Add WHATSAPP_BUSINESS_ACCOUNT_ID=... to .env"); process.exit(1); }
console.log(`WhatsApp account ${waba}\n`);
let existing = [];
try { existing = (await axios.get(`https://graph.facebook.com/${V}/${waba}/flows`, { headers: H, params: { fields: "id,name,status", limit: 200 } })).data?.data || []; }
catch (e) { console.log("❌ Could not list forms:", err(e)); process.exit(1); }

const saved = (await col.findOne({ _id: "zq_flows" })) || {};
const out = { ...saved };
for (const [kind, k] of Object.entries(KINDS)) {
  const mine = existing.filter(f => f.name === k.name || f.name.startsWith(k.name + "_v")).sort((a, b) => b.name.localeCompare(a.name));
  const live = mine.find(f => f.status === "PUBLISHED");
  if (live && !replace) { out[kind] = { id: live.id, name: live.name }; console.log(`✅ ${kind.padEnd(8)} ${live.name} (${live.id}) published`); continue; }
  const name = mine.length ? `${k.name}_v${mine.length + 1}` : k.name;
  try {
    const r = await axios.post(`https://graph.facebook.com/${V}/${waba}/flows`, { name, categories: ["OTHER"], flow_json: JSON.stringify(buildFlowJson(kind)), publish: true }, { headers: H });
    const d = r.data || {};
    if (d.validation_errors?.length) { console.log(`⚠️  ${kind.padEnd(8)} ${name} created (${d.id}) but NOT published:`); d.validation_errors.forEach(v => console.log("     -", v.error_type || "", v.message || JSON.stringify(v))); continue; }
    out[kind] = { id: d.id, name };
    console.log(`✅ ${kind.padEnd(8)} ${name} (${d.id}) created + published`);
  } catch (e) { console.log(`❌ ${kind.padEnd(8)} ${name}: ${err(e)}`); }
}
await col.updateOne({ _id: "zq_flows" }, { $set: { ...out, updatedAt: new Date() } }, { upsert: true });
console.log("\nSaved. The bot uses these forms within 5 minutes (pm2 restart cripfcnt makes it immediate).");
console.log("Forms that failed keep using the old step-by-step questions.");
process.exit(0);
