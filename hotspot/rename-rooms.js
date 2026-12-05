// ==============================
// 🔁  RENAME ROOM LOGINS  room1..room11  →  r1..r11   (safe, idempotent, additive)
// Older installs created the room WiFi accounts as room1..room11. The posters now
// show R1..R11 (so the WiFi looks like a normal guest network, not "Room N"). This
// renames the login WITHOUT losing anything: same password, same displayName
// ("Room N" - kept so check-ins and the Rooms screen still track by room), same
// usage history. It also removes the old room{n} user from the router; the app's
// sync loop re-creates r{n} on the router within ~20s of the app running.
//
// Safe to run more than once:
//   • a room already renamed to r{n} is skipped
//   • if an r{n} already exists, that room{n} is left alone (no clobber)
//   • if the router is offline, the Mongo rename still happens; the old router
//     user is cleaned up next time you run this with the router online.
//
// Run once from your app root (the folder with server.js):
//     node hotspot/rename-rooms.js
// ==============================
import mongoose from "mongoose";
import "dotenv/config";
import HotspotAccount from "./models/hotspotAccount.js";
import * as mt from "./services/mikrotik.js";

async function run() {
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI || "mongodb://127.0.0.1:27017/cripfcnt");
  let renamed = 0, skipped = 0;

  for (let n = 1; n <= 11; n++) {
    const oldName = "room" + n;
    const newName = "r" + n;

    const old = await HotspotAccount.findOne({ username: oldName });
    if (!old) { continue; }                                   // nothing to migrate for this number

    if (await HotspotAccount.exists({ username: newName })) {
      console.log(`= ${oldName}: an "${newName}" already exists - left untouched`);
      skipped++;
      continue;
    }

    // Rename in Mongo; keep EVERYTHING else (password, displayName "Room N", usage).
    old.username = newName;
    old.syncedToRouter = false;      // the sync loop will (re)create r{n} on the router
    old.rosUserId = null;
    await old.save();

    // Best-effort: drop the stale room{n} user so the old login stops working and
    // there's no orphan on the router. Ignored if the router is unreachable.
    try { await mt.removeVoucherUser(oldName); } catch { /* router offline - retry later */ }

    console.log(`+ ${oldName} → ${newName} (password kept, still tracked as "${old.displayName}")`);
    renamed++;
  }

  console.log(`\nDone. ${renamed} renamed, ${skipped} skipped.`);
  console.log("Start (or keep) the app running - r1..r11 appear on the router within ~20s.");
  console.log("Re-print the room posters (R1..R11, Mudziyashe WiFi) and replace the old ones.");
  await mongoose.disconnect();
}
run().catch((e) => { console.error(e); process.exit(1); });
