// ==============================
// 🏨  SEED LODGE ROOM WIFI LOGINS  (rooms 1-11)  - safe, idempotent, repair-friendly
// ------------------------------------------------------------------------------
// This is what guests use to get online: each room has a login + code printed on
// the poster in the room. This script makes sure those logins EXIST and WORK:
//
//   • creates any missing room account (r1..r11) with the EXACT code on its poster
//   • repairs an existing one: sets its code back to the poster code, makes it
//     active, and re-queues it for the router (fixes "authentication failed")
//   • pushes the login straight to the MikroTik right now (no waiting for sync)
//   • also adds an UPPER-CASE alias (R1) next to the lower-case login (r1), because
//     RouterOS logins are case-sensitive and the posters show R1..R11 - so the code
//     works whether the guest scans the QR or types it in by hand
//
// Safe to run as many times as you like. It never deletes history or usage.
//
// Run it from your app root (the folder that has server.js), with the router ONLINE
// so the alias gets created too:
//     node hotspot/seed-rooms.js
// ==============================
import mongoose from "mongoose";
import "dotenv/config";
import HotspotAccount from "./models/hotspotAccount.js";
import * as mt from "./services/mikrotik.js";

// Defaults for a BRAND-NEW room account (existing rooms keep their own speed/devices).
const DEVICE_CAP = 3;
const DOWN_KBPS  = 10000;   // 10 Mbps
const UP_KBPS    = 5000;    // 5 Mbps

// The codes printed on the room posters. Edit a code here only if you reprint a poster.
const ROOMS = [
  { n:1,  password:"Z7F5C" },
  { n:2,  password:"XFEN5" },
  { n:3,  password:"K9JFV" },
  { n:4,  password:"TPUB5" },
  { n:5,  password:"HRYP3" },
  { n:6,  password:"F4PJJ" },
  { n:7,  password:"2MBEV" },
  { n:8,  password:"4E9UD" },
  { n:9,  password:"8ZA5R" },
  { n:10, password:"VCM8F" },
  { n:11, password:"PPG3M" }
];

const profileName = (a) => `ha_${a.upKbps || 0}_${a.downKbps || 0}_d${a.deviceCap || 1}`;
const rateLimit   = (a) => (a.upKbps || a.downKbps) ? `${a.upKbps || 0}k/${a.downKbps || 0}k` : null;

async function run() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI || "mongodb://127.0.0.1:27017/cripfcnt";
  await mongoose.connect(uri);

  const routerOn = mt.isConfigured();
  if (routerOn) { try { await mt.ping(); } catch (e) { console.log("⚠️  Router configured but not reachable right now:", e?.message || e); } }
  else { console.log("ℹ️  No router configured in this environment - accounts will be created in the database and the app will push them to the router on its next sync. Re-run this with the router online to also add the upper-case alias."); }

  let created = 0, repaired = 0, pushed = 0, failed = 0;

  for (const r of ROOMS) {
    const lower = "r" + r.n;                 // canonical login (matches the app)
    const upper = "R" + r.n;                 // what the poster shows (case-sensitive alias)

    // Find this room under any name it might already have (r1 / R1 / room1 / Room1).
    let a = await HotspotAccount.findOne({ username: new RegExp("^(room|r)" + r.n + "$", "i") });

    if (!a) {
      a = await HotspotAccount.create({
        username: lower, password: r.password,
        displayName: "Room " + r.n, unit: "Room " + r.n,
        type: "tenant", billing: "subscription", durationMinutes: 43200,
        validUntil: null, deviceCap: DEVICE_CAP, downKbps: DOWN_KBPS, upKbps: UP_KBPS,
        price: 0, status: "active", syncedToRouter: false, createdByName: "seed-rooms"
      });
      console.log(`+ ${lower}: created (code ${r.password})`);
      created++;
    } else {
      const oldName = a.username;
      if (oldName !== lower) {                // migrate a legacy name (room1 / R1) → r1
        a.username = lower;
        if (routerOn) { try { await mt.removeVoucherUser(oldName); } catch { /* best effort */ } }
      }
      a.password = r.password;                // the poster code is the source of truth
      a.status = "active";
      a.validUntil = null;                    // rooms stay on; no auto-expiry window
      if (!a.displayName) a.displayName = "Room " + r.n;
      if (!a.unit) a.unit = "Room " + r.n;
      if (!a.deviceCap) a.deviceCap = DEVICE_CAP;
      if (!a.downKbps)  a.downKbps = DOWN_KBPS;
      if (!a.upKbps)    a.upKbps = UP_KBPS;
      a.syncedToRouter = false;
      await a.save();
      console.log(`~ ${lower}: repaired (code reset to ${r.password}${oldName !== lower ? `, renamed from ${oldName}` : ""})`);
      repaired++;
    }

    // Push the login to the router NOW so guests can authenticate immediately.
    if (routerOn) {
      try {
        await mt.ensureProfile({ name: profileName(a), sharedUsers: a.deviceCap, rateLimit: rateLimit(a) });
        a.rosUserId = await mt.upsertAccountUser({ username: lower, password: r.password, profile: profileName(a), limitUptimeMinutes: 0, dataCapMB: a.dataCapMB || 0 });
        // Upper-case alias so the poster's "R1" works when typed by hand (case-sensitive router).
        await mt.upsertAccountUser({ username: upper, password: r.password, profile: profileName(a), limitUptimeMinutes: 0, dataCapMB: a.dataCapMB || 0 });
        a.syncedToRouter = true; a.lastSyncError = null;
        await a.save();
        console.log(`   → on router as ${lower} and ${upper} (password ${r.password})`);
        pushed++;
      } catch (e) {
        a.lastSyncError = e?.message || String(e);
        await a.save();
        console.log(`   ✗ could not push ${lower} to the router: ${a.lastSyncError} (the app will retry on its next sync)`);
        failed++;
      }
    }
  }

  console.log(`\nDone. ${created} created, ${repaired} repaired${routerOn ? `, ${pushed} on the router` : ""}${failed ? `, ${failed} router push(es) failed` : ""}.`);
  if (!routerOn) console.log("Start the app with the router online, or re-run this script, so r1..r11 (and the R1..R11 aliases) reach the MikroTik.");
  console.log("Test one room: connect a phone, open the sign-in page, and enter the room's login + code exactly as on its poster.");
  await mongoose.disconnect();
}
run().catch((e) => { console.error(e); process.exit(1); });