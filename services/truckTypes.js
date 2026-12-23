// services/truckTypes.js
// ─── Truck / van sizes - shared by the customer booking (services/assuredDesk.js),
// truck owner sign-up (services/truckOwners.js) and the admin pages. ─────────────
// Row titles ≤ 24 chars, descriptions ≤ 72 (WhatsApp list limits).

export const VEHICLES = [
  { code: "van",    icon: "🚐", label: "Van / Bakkie",        desc: "Up to 1 ton - parcels, small moves" },
  { code: "t3",     icon: "🚚", label: "1.5 - 3 ton truck",   desc: "Furniture, small house moves" },
  { code: "t8",     icon: "🚚", label: "4 - 8 ton truck",     desc: "House moves, building materials" },
  { code: "t15",    icon: "🚛", label: "10 - 15 ton truck",   desc: "Bulk goods, big loads" },
  { code: "t30",    icon: "🚛", label: "30 ton / flatbed",    desc: "Heavy loads, long distance" },
  { code: "tipper", icon: "🏗️", label: "Tipper",              desc: "Sand, stones, bricks, rubble" },
  { code: "lowbed", icon: "🚜", label: "Lowbed",              desc: "Machinery, cars, equipment" },
  { code: "fridge", icon: "❄️", label: "Refrigerated truck",  desc: "Cold goods - meat, dairy, produce" }
];
export const UNSURE = { code: "any", icon: "❓", label: "Not sure", desc: "Tell us the load - we'll advise" };

export function vehicleBy(code) {
  return VEHICLES.find(v => v.code === code) || (code === UNSURE.code ? UNSURE : null);
}
/** "🚚 1.5 - 3 ton truck", or the typed text when it isn't one of ours. */
export function vehicleLabel(codeOrText) {
  const v = vehicleBy(codeOrText);
  return v ? `${v.icon} ${v.label}` : String(codeOrText || "").trim();
}
/** Best guess from typed text ("3 ton", "tipper", "bakkie"). null when unclear. */
export function vehicleFromText(t) {
  const s = String(t || "").toLowerCase();
  if (/tipp/.test(s)) return "tipper";
  if (/low\s*bed|lowbed/.test(s)) return "lowbed";
  if (/fridge|refrig|cold/.test(s)) return "fridge";
  if (/flat\s*bed|flatbed|30|34|horse|interlink/.test(s)) return "t30";
  if (/van|bakkie|pick\s*up|pickup|1\s*ton/.test(s)) return "van";
  const n = Number((s.match(/(\d+(?:\.\d+)?)\s*(?:t\b|ton|tonne)/) || [])[1]);
  if (n) return n <= 3 ? "t3" : n <= 8 ? "t8" : n <= 15 ? "t15" : "t30";
  return null;
}

export const TRUCK_PLANS = {
  monthly: { key: "monthly", price: Number(process.env.ZQ_TRUCK_MONTHLY) || 10,  days: 30,  per: "month" },
  annual:  { key: "annual",  price: Number(process.env.ZQ_TRUCK_ANNUAL)  || 100, days: 365, per: "year" }
};

export default { VEHICLES, UNSURE, vehicleBy, vehicleLabel, vehicleFromText, TRUCK_PLANS };
