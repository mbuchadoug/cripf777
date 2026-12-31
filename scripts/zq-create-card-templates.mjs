// scripts/zq-create-card-templates.mjs
// Creates the 4 "card" templates - the same text and buttons as the in-chat
// cards - on the WhatsApp account that owns the ZimQuote bot number.
//   cd /var/www/cripf777 && node scripts/zq-create-card-templates.mjs           (create + status)
//   cd /var/www/cripf777 && node scripts/zq-create-card-templates.mjs status    (status only)
import "dotenv/config";
const LA = await import("../services/zqLeadAlerts.js");
const NAMES = ["school_app_card", "school_enq_card", "school_view_card", "zq_admin_activity"];
console.log("Account that owns the bot number:", await LA.wabaId());
if (process.argv[2] !== "status") {
  for (const n of NAMES) {
    try { console.log(`📤 ${n}: submitted - ${await LA.submitToOwner(n)}`); }
    catch (e) { console.log(`⚠️ ${n}: ${e.message}`); }
  }
}
const d = await LA.templateDoctor(NAMES);
const own = d.accounts.find(a => a.owns);
for (const n of NAMES) {
  const t = own?.templates?.[n];
  const needBtn = n !== "zq_admin_activity";
  const good = t && t.status === "APPROVED" && (!needBtn || t.buttons.length === 2);
  console.log(t ? `${good ? "✅" : "⏳"} ${n} · ${t.status} · ${t.category} · buttons=${t.buttons.join(", ") || "none"}${t.reason && t.reason !== "NONE" ? " · " + t.reason : ""}` : `❌ ${n} · not on the account yet`);
}
console.log("\nWhen all 4 say ✅, schools and admins get the cards with buttons outside 24h - no restart needed.");
process.exit(0);
