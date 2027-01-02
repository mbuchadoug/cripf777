// scripts/zq-forms-setup.mjs - create + publish the one-screen WhatsApp forms (Flows)
//   node scripts/zq-forms-setup.mjs                  create / publish the missing forms, show their status
//   node scripts/zq-forms-setup.mjs --replace        publish a fresh version of every form
//   node scripts/zq-forms-setup.mjs --export         write the 5 form files to flows/ (to paste in WhatsApp Manager by hand)
//   node scripts/zq-forms-setup.mjs --set receipt=123 invoice=456 ...   use forms you created by hand
//   node scripts/zq-forms-setup.mjs --off            stop using the forms (old questions come back)
// Ids are saved in MongoDB (zq_settings, _id "zq_flows"). Restart (pm2 restart cripfcnt) to use them at once.
import "dotenv/config";
import fs from "fs";
import axios from "axios";
import mongoose from "mongoose";
import { KINDS, buildFlowJson } from "../services/bizForms.js";

const V = process.env.META_GRAPH_VERSION || "v21.0";
const TOKEN = process.env.META_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;
const H = { Authorization: `Bearer ${TOKEN}` };
const G = `https://graph.facebook.com/${V}`;
const arg = (f) => process.argv.includes(f);
const err = (e) => JSON.stringify(e?.response?.data?.error || e?.message || e);

if (arg("--export")) {
  fs.mkdirSync("flows", { recursive: true });
  for (const [kind, k] of Object.entries(KINDS)) { fs.writeFileSync(`flows/${k.name}.json`, JSON.stringify(buildFlowJson(kind), null, 2)); console.log(`📄 flows/${k.name}.json`); }
  console.log("\nIn WhatsApp Manager → Account tools → Flows → Create flow (name as the file, category Other) → delete the sample → paste the file → Save → Publish.");
  console.log("Then: node scripts/zq-forms-setup.mjs --set receipt=<id> invoice=<id> quote=<id> expense=<id> stock=<id>");
  process.exit(0);
}

await mongoose.connect(process.env.MONGODB_URI);
const col = mongoose.connection.collection("zq_settings");
if (arg("--off")) { await col.deleteOne({ _id: "zq_flows" }); console.log("Forms switched off - restart the bot (pm2 restart cripfcnt)."); process.exit(0); }

const saved = (await col.findOne({ _id: "zq_flows" })) || {};
const out = { ...saved };
delete out._id;

if (arg("--set")) {
  for (const a of process.argv.slice(2)) { const m = a.match(/^(receipt|invoice|quote|expense|stock)=(\d+)$/); if (m) { out[m[1]] = { id: m[2], name: KINDS[m[1]].name, manual: true }; console.log(`✅ ${m[1]} = ${m[2]}`); } }
  await col.updateOne({ _id: "zq_flows" }, { $set: { ...out, updatedAt: new Date() } }, { upsert: true });
  console.log("\nSaved. Now: pm2 restart cripfcnt");
  process.exit(0);
}

async function wabaId() {
  if (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID) return process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  try { const m = await import("../services/zqLeadAlerts.js"); if (m.wabaId) return await m.wabaId(); } catch (_) {}
  return "";
}
async function status(id) {
  try { return (await axios.get(`${G}/${id}`, { headers: H, params: { fields: "id,name,status,validation_errors" } })).data; }
  catch (e) { return { id, status: "UNKNOWN", error: err(e) }; }
}
const showErrors = (v) => (v?.validation_errors || []).forEach(x => console.log(`      - ${x.error_type || x.error || ""}: ${x.message || ""}${x.line_start ? ` (line ${x.line_start})` : ""}`));

const waba = await wabaId();
if (!waba) { console.log("❌ Could not find the WhatsApp Business Account id. Add WHATSAPP_BUSINESS_ACCOUNT_ID=<id> to .env (WhatsApp Manager → Account tools → the number after 'WhatsApp Business Account ID')."); process.exit(1); }
console.log(`WhatsApp Business Account ${waba}\n`);
let existing = [];
try { existing = (await axios.get(`${G}/${waba}/flows`, { headers: H, params: { fields: "id,name,status", limit: 200 } })).data?.data || []; }
catch (e) { console.log("❌ Could not list forms:", err(e)); console.log("   The access token needs the whatsapp_business_management permission."); process.exit(1); }

async function publish(id) {
  try { await axios.post(`${G}/${id}/publish`, {}, { headers: H }); } catch (e) { return err(e); }
  return "";
}
async function createFlow(kind, name) {
  const json = JSON.stringify(buildFlowJson(kind));
  try {
    const r = await axios.post(`${G}/${waba}/flows`, { name, categories: ["OTHER"], flow_json: json, publish: true }, { headers: H });
    return r.data?.id;
  } catch (e) {
    // Older API: create empty, upload the JSON, then publish
    console.log(`   (one-step create refused: ${err(e)} - trying upload)`);
    const r = await axios.post(`${G}/${waba}/flows`, { name, categories: ["OTHER"] }, { headers: H });
    const id = r.data?.id;
    const fd = new FormData();
    fd.append("file", new Blob([json], { type: "application/json" }), "flow.json");
    fd.append("name", "flow.json"); fd.append("asset_type", "FLOW_JSON");
    const up = await fetch(`${G}/${id}/assets`, { method: "POST", headers: H, body: fd });
    const uj = await up.json();
    if (uj.validation_errors?.length) { console.log("   Meta found problems in the form:"); showErrors(uj); }
    return id;
  }
}

for (const [kind, k] of Object.entries(KINDS)) {
  const mine = existing.filter(f => f.name === k.name || f.name.startsWith(k.name + "_v")).sort((a, b) => b.name.localeCompare(a.name));
  const live = mine.find(f => f.status === "PUBLISHED");
  if (live && !arg("--replace")) { out[kind] = { id: live.id, name: live.name }; console.log(`✅ ${kind.padEnd(8)} ${live.name} (${live.id}) PUBLISHED`); continue; }
  const draft = !arg("--replace") && mine.find(f => f.status === "DRAFT");
  let id = draft?.id, name = draft?.name;
  if (!id) {
    name = mine.length ? `${k.name}_v${mine.length + 1}` : k.name;
    try { id = await createFlow(kind, name); } catch (e) { console.log(`❌ ${kind.padEnd(8)} could not create ${name}: ${err(e)}`); continue; }
  }
  let st = await status(id);
  if (st.status === "DRAFT" && !(st.validation_errors || []).length) { const pe = await publish(id); if (pe) console.log(`   publish refused: ${pe}`); st = await status(id); }
  if (st.status === "PUBLISHED") { out[kind] = { id, name }; console.log(`✅ ${kind.padEnd(8)} ${name} (${id}) PUBLISHED`); }
  else { console.log(`⚠️  ${kind.padEnd(8)} ${name} (${id}) is ${st.status} - NOT live yet:`); showErrors(st); if (st.error) console.log("      -", st.error); }
}
await col.updateOne({ _id: "zq_flows" }, { $set: { ...out, updatedAt: new Date() } }, { upsert: true });
const live = Object.keys(KINDS).filter(k => out[k]?.id);
console.log(`\n${live.length}/5 forms live: ${live.join(", ") || "none"}.`);
console.log("Now: pm2 restart cripfcnt   then check with: node scripts/zq-forms-check.mjs <your number>");
process.exit(0);
