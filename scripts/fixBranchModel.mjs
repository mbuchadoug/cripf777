// scripts/fixBranchModel.mjs
// ─────────────────────────────────────────────────────────────────────────────
// One-off repair after models/branch.js was overwritten with the BikerJob model.
// Branches created while it was broken were saved in "bikerjobs" (they have a
// businessId and no reference). This moves them back into "branches" (same _id,
// so UserRole.branchId links keep working) and removes them from "bikerjobs".
//
//   cd /var/www/cripf777
//   node scripts/fixBranchModel.mjs                     # dry run - shows what it would do
//   node scripts/fixBranchModel.mjs --apply             # do it
//   node scripts/fixBranchModel.mjs --phone=2637XXXXXXXX  # also show everything for one phone
//
// Real biker jobs are never touched: they always have a reference (ZQB-...)
// and a customerPhone, and never a businessId.
// ─────────────────────────────────────────────────────────────────────────────
import mongoose from "mongoose";

try { await import("dotenv/config"); } catch (_) { /* .env loaded some other way */ }

const APPLY = process.argv.includes("--apply");
const phoneArg = (process.argv.find(a => a.startsWith("--phone=")) || "").split("=")[1] || "";
const URI = process.env.MONGODB_URI || process.env.MONGO_URI || "";
if (!URI) { console.error("MONGODB_URI is not set (run from the app folder so .env is found)."); process.exit(1); }

await mongoose.connect(URI);
const db = mongoose.connection.db;
const jobs = db.collection("bikerjobs");
const branches = db.collection("branches");

const misplacedQuery = {
  businessId: { $exists: true, $ne: null },
  $or: [{ reference: { $exists: false } }, { reference: null }, { reference: "" }]
};
const misplaced = await jobs.find(misplacedQuery).toArray();
console.log(`\nBranches saved in "bikerjobs" by mistake: ${misplaced.length}`);
misplaced.slice(0, 20).forEach(d => console.log(`  ${d._id}  business ${d.businessId}  "${d.name || ""}"  default=${!!d.isDefault}  ${d.createdAt ? new Date(d.createdAt).toISOString().slice(0, 10) : ""}`));
if (misplaced.length > 20) console.log(`  … +${misplaced.length - 20} more`);

let moved = 0, already = 0;
if (APPLY && misplaced.length) {
  for (const d of misplaced) {
    const doc = {
      _id: d._id,
      businessId: d.businessId,
      name: d.name || "Main Branch",
      location: d.location || "",
      isDefault: !!d.isDefault,
      active: true,
      createdAt: d.createdAt || new Date(),
      updatedAt: new Date()
    };
    for (const k of ["address", "city", "phone"]) if (d[k]) doc[k] = d[k];
    const exists = await branches.findOne({ _id: d._id }, { projection: { _id: 1 } });
    if (exists) already++;
    else { await branches.insertOne(doc); moved++; }
    await jobs.deleteOne({ _id: d._id, businessId: d.businessId });
  }
  console.log(`✅ Moved ${moved} branch(es) to "branches"${already ? `, ${already} were already there` : ""}; removed them from "bikerjobs".`);
} else if (misplaced.length) {
  console.log(`(dry run - nothing changed. Add --apply to fix.)`);
}

if (phoneArg) {
  const p = phoneArg.replace(/\D+/g, "");
  const variants = [p, "+" + p, p.startsWith("263") ? "0" + p.slice(3) : p];
  console.log(`\n── Everything for ${p} ──`);
  const sps = await db.collection("supplierprofiles").find({ phone: { $in: variants } }, { projection: { businessName: 1, profileType: 1, active: 1, businessId: 1 } }).toArray();
  console.log(`Supplier/tutor profiles: ${sps.length}`); sps.forEach(s => console.log(`  ${s._id}  ${s.businessName}  ${s.profileType}  active=${s.active}  business ${s.businessId}`));
  const roles = await db.collection("userroles").find({ phone: { $in: variants } }).toArray();
  const bizIds = [...new Set(roles.map(r => String(r.businessId)))];
  const biz = await db.collection("businesses").find({ $or: [{ ownerPhone: { $in: variants } }, { _id: { $in: bizIds.filter(x => /^[a-f0-9]{24}$/.test(x)).map(x => new mongoose.Types.ObjectId(x)) } }] }, { projection: { name: 1, supplierProfileId: 1, createdAt: 1 } }).toArray();
  console.log(`Businesses: ${biz.length}`);
  biz.forEach(b => {
    const orphan = !b.supplierProfileId && !sps.some(s => String(s.businessId) === String(b._id));
    console.log(`  ${b._id}  "${b.name}"  ${b.createdAt ? new Date(b.createdAt).toISOString().slice(0, 10) : ""}${orphan ? "  ⚠️ no profile (left over from a failed registration)" : ""}`);
  });
  console.log(`User roles: ${roles.length}`); roles.forEach(r => console.log(`  ${r.role}  business ${r.businessId}  pending=${r.pending}`));
}

await mongoose.disconnect();
console.log("");
