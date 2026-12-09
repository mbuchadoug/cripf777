// ==============================
// 🔄 VOUCHER SYNC
// Runs on a timer. Does four jobs each pass:
//   1. Reads who's online → records which phone (MAC) used each voucher.
//   2. Updates uptime / data used, flips finished uptime vouchers to "used".
//   3. Expires "clock" vouchers whose window has passed (disable + kick).
//   4. Retries any vouchers/bypass devices that failed to reach the router.
// Everything is wrapped so a router outage never crashes the app.
// ==============================

import Voucher from "../models/voucher.js";
import BypassDevice from "../models/bypassDevice.js";
import HotspotPlan from "../models/hotspotPlan.js";
import HotspotAccount from "../models/hotspotAccount.js";
import HotspotSetting from "../models/hotspotSetting.js";
import * as mt from "./mikrotik.js";

const acctRate = (a) => (a.upKbps || a.downKbps) ? `${a.upKbps || 0}k/${a.downKbps || 0}k` : null;
const acctProfile = (a) => `ha_${a.upKbps || 0}_${a.downKbps || 0}_d${a.deviceCap || 1}`;

// ── Fair-use check for one live voucher/account ──
// If the entity is pulling data too fast, or has used more than the volume
// threshold since its meter was last zeroed, slow it down on the router and flag
// it. Never touches an exempt or already-throttled entity. Mutates `e`; returns
// true when something changed that is worth saving. Safe when the router is down
// (it just flags and retries next pass). All rules are no-ops unless the owner
// turned fair-use on and set a non-zero threshold.
async function evalFairUse(e, s, now, isAccount) {
  if (!s || !s.fairUseEnabled || e.exemptFromLimit || e.throttled) return false;
  const nowBytes = (e.bytesIn || 0) + (e.bytesOut || 0);
  const usedMB = Math.max(0, (nowBytes - (e.usageBaseBytes || 0)) / 1048576);
  let hit = null;
  if (s.fairUseVolumeMB > 0 && usedMB >= s.fairUseVolumeMB) hit = "fair-use: data cap";
  if (!hit && s.fairUseBurstMBMin > 0 && e.rateCheckAt) {
    const dtMin = (now - new Date(e.rateCheckAt).getTime()) / 60000;
    const dMB = (nowBytes - (e.rateCheckBytes || 0)) / 1048576;
    if (dtMin >= 0.3 && (dMB / dtMin) >= s.fairUseBurstMBMin) hit = "fair-use: too fast";
  }
  e.rateCheckBytes = nowBytes;
  e.rateCheckAt = now;
  if (!hit) return true;   // only advanced the burst sampler
  try {
    await mt.throttleUser(isAccount ? e.username : e.code, {
      downKbps: s.throttleDownKbps, upKbps: s.throttleUpKbps, deviceCap: e.deviceCap
    });
    e.throttled = true;
  } catch { /* router busy/offline → leave unthrottled so next pass retries */ }
  e.flagged = true;
  e.throttleReason = hit;
  return true;
}

let timer = null;
let running = false;

export function startSync(intervalMs = Number(process.env.HOTSPOT_SYNC_MS || 20000)) {
  if (timer) return;
  timer = setInterval(() => { syncOnce().catch(() => {}); }, intervalMs);
  // First pass shortly after boot.
  setTimeout(() => { syncOnce().catch(() => {}); }, 4000);
  console.log(`[hotspot] sync loop every ${Math.round(intervalMs / 1000)}s`);
}

export async function syncOnce() {
  if (running) return;
  running = true;
  try {
    if (mt.isConfigured()) {
      await pullUsage();
      await resyncPending();
    }
    await expireClockVouchers();
    await expireAccounts();
    await updateRoomSessions();
  } catch (err) {
    console.error("[hotspot sync]", err?.message || err);
  } finally {
    running = false;
  }
}

// ── Automatic room occupancy detection ──
// Every pass, look at each room's live devices and keep an open "session" while any
// device is online. When a room goes quiet for longer than the gap, the session is
// closed. This is how check-ins are traced without anyone typing anything: the guest
// just connects with the room's posted code, and the connection times tell the story.
const ROOM_ONLINE_MS = 6 * 60 * 1000;   // a device seen within 6 min counts as online now
async function updateRoomSessions(now = new Date()) {
  let gapMs = 60 * 60 * 1000;
  try { const s = await HotspotSetting.get(); if (s && s.roomSessionGapMin > 0) gapMs = s.roomSessionGapMin * 60 * 1000; } catch { /* default gap */ }
  const rooms = await HotspotAccount.find({ username: /^r(oom)?\d+$/ });
  for (const a of rooms) {
    const devs = a.devices || [];
    const online = devs.filter(d => d.lastSeen && (now - new Date(d.lastSeen).getTime()) < ROOM_ONLINE_MS);
    const totalBytes = (a.bytesIn || 0) + (a.bytesOut || 0);
    const isActive = a.status === "active" && online.length > 0;
    let open = (a.roomSessions || []).find(s => !s.endAt);
    let changed = false;

    if (isActive) {
      if (!open) {
        a.roomSessions.push({ startAt: now, lastActiveAt: now, macs: [], deviceCount: 0, peakDevices: 0, dataStartBytes: totalBytes, dataUsedMB: 0 });
        open = a.roomSessions[a.roomSessions.length - 1];
        changed = true;
      }
      const macs = new Set(open.macs || []);
      for (const d of online) { if (d.mac) macs.add(d.mac); }
      open.macs = Array.from(macs);
      open.deviceCount = open.macs.length;
      open.peakDevices = Math.max(open.peakDevices || 0, online.length);
      open.lastActiveAt = now;
      open.dataUsedMB = Math.max(0, Math.round((totalBytes - (open.dataStartBytes || 0)) / 1048576));
      changed = true;
    } else if (open && (now - new Date(open.lastActiveAt).getTime()) > gapMs) {
      open.endAt = open.lastActiveAt;                 // ended when it last had a device online
      open.dataUsedMB = Math.max(0, Math.round((totalBytes - (open.dataStartBytes || 0)) / 1048576));
      changed = true;
    }

    if (a.roomSessions.length > 200) { a.roomSessions = a.roomSessions.slice(-200); changed = true; }
    if (changed) { try { await a.save(); } catch { /* next pass */ } }
  }
}

// 1 + 2 - read live sessions and per-user usage, write back to Mongo.
async function pullUsage() {
  const { sessions, usageByCode } = await mt.snapshot();
  const now = new Date();
  let S = null; try { S = await HotspotSetting.get(); } catch { /* fair-use just stays off this pass */ }

  // Live sessions → record devices + mark active.
  for (const s of sessions) {
    if (!s.code) continue;
    const v = await Voucher.findOne({ code: s.code });
    if (!v) continue;

    if (!v.firstUsedAt) v.firstUsedAt = now;
    v.lastSeenAt = now;
    if (v.status === "unused") v.status = "active";

    // Start the clock window on first login for "clock" plans.
    if (v.durationType === "clock" && !v.validUntil) {
      v.validUntil = new Date(now.getTime() + v.durationMinutes * 60000);
    }

    if (s.mac) {
      const dev = v.devices.find((d) => d.mac === s.mac);
      if (dev) {
        dev.lastSeen = now;
        if (s.ip) dev.ip = s.ip;
        if (s.hostname) dev.hostname = s.hostname;
      } else {
        v.devices.push({ mac: s.mac, ip: s.ip, hostname: s.hostname, firstSeen: now, lastSeen: now });
      }
    }
    await v.save();
  }

  // Per-user counters (works even after they log out).
  for (const [code, u] of Object.entries(usageByCode)) {
    const v = await Voucher.findOne({ code });
    if (!v) continue;
    let changed = false;
    if (u.uptimeUsedSec > v.uptimeUsedSec) { v.uptimeUsedSec = u.uptimeUsedSec; changed = true; }
    if (u.bytesIn  !== v.bytesIn)  { v.bytesIn  = u.bytesIn;  changed = true; }
    if (u.bytesOut !== v.bytesOut) { v.bytesOut = u.bytesOut; changed = true; }

    // Uptime plan fully consumed → router already logged them out.
    if (v.durationType === "uptime" &&
        v.status !== "used" && v.status !== "disabled" &&
        v.uptimeUsedSec >= v.durationMinutes * 60) {
      v.status = "used"; changed = true;
    }

    // Fair-use: slow + flag heavy/too-fast codes (only while live).
    let fu = false;
    if (v.status === "active") { try { fu = await evalFairUse(v, S, now, false); } catch { /* ignore */ } }
    if (changed || fu) await v.save();
  }

  // Accounts share the same hotspot-user namespace - record their usage too.
  await pullAccountUsage(sessions, usageByCode, S, now);
}

// Same as pullUsage, but for long-lived accounts (matched by username).
async function pullAccountUsage(sessions, usageByCode, S = null, now = new Date()) {
  for (const s of sessions) {
    if (!s.code) continue;
    const a = await HotspotAccount.findOne({ username: String(s.code).toLowerCase() });
    if (!a) continue;
    if (!a.firstUsedAt) a.firstUsedAt = now;
    a.lastSeenAt = now;
    if (s.mac) {
      const dev = a.devices.find((d) => d.mac === s.mac);
      if (dev) { dev.lastSeen = now; if (s.ip) dev.ip = s.ip; if (s.hostname) dev.hostname = s.hostname; }
      else a.devices.push({ mac: s.mac, ip: s.ip, hostname: s.hostname, firstSeen: now, lastSeen: now });
    }
    await a.save();
  }
  for (const [code, u] of Object.entries(usageByCode)) {
    const a = await HotspotAccount.findOne({ username: String(code).toLowerCase() });
    if (!a) continue;
    let changed = false;
    if (u.uptimeUsedSec > a.uptimeUsedSec) { a.uptimeUsedSec = u.uptimeUsedSec; changed = true; }
    if (u.bytesIn !== a.bytesIn) { a.bytesIn = u.bytesIn; changed = true; }
    if (u.bytesOut !== a.bytesOut) { a.bytesOut = u.bytesOut; changed = true; }

    // Fair-use: slow + flag heavy/too-fast accounts (rooms, staff) while active.
    let fu = false;
    if (a.status === "active") { try { fu = await evalFairUse(a, S, now, true); } catch { /* ignore */ } }
    if (changed || fu) await a.save();
  }
}

// Subscription accounts whose window has passed → disable + kick (reversible by top-up).
async function expireAccounts() {
  const now = new Date();
  const due = await HotspotAccount.find({
    billing: "subscription", status: "active", validUntil: { $lte: now }
  });
  for (const a of due) {
    a.status = "expired";
    await a.save();
    if (mt.isConfigured()) {
      try { await mt.setUserDisabled(a.username, true); await mt.kick(a.username); } catch { /* retried next pass */ }
    }
  }
}

// 3 - clock vouchers past their window.
async function expireClockVouchers() {
  const now = new Date();
  const due = await Voucher.find({
    durationType: "clock",
    status: { $in: ["active"] },
    validUntil: { $lte: now }
  });
  for (const v of due) {
    v.status = "expired";
    await v.save();
    if (mt.isConfigured()) {
      try { await mt.setUserDisabled(v.code, true); await mt.kick(v.code); } catch { /* retried next pass */ }
    }
  }
}

// 4 - push anything that never reached the router.
async function resyncPending() {
  const vouchers = await Voucher.find({ syncedToRouter: false, status: { $ne: "disabled" } }).limit(50);
  for (const v of vouchers) {
    try {
      const plan = await HotspotPlan.findOne({ key: v.planKey });
      const profileName = plan ? plan.rosProfile() : `hs_${v.planKey}`;
      if (plan) await mt.ensureProfile({
        name: profileName,
        sharedUsers: v.deviceCap,
        rateLimit: plan.rateLimitString()
      });
      const id = await mt.addVoucherUser({
        code: v.code,
        profile: profileName,
        limitUptimeMinutes: v.durationType === "uptime" ? v.durationMinutes : 0,
        dataCapMB: v.dataCapMB || 0
      });
      v.rosUserId = id;
      v.syncedToRouter = true;
      v.lastSyncError = null;
      await v.save();
    } catch (err) {
      v.lastSyncError = err?.message || String(err);
      await v.save();
    }
  }

  const devices = await BypassDevice.find({ syncedToRouter: false, active: true }).limit(50);
  for (const d of devices) {
    try {
      const id = await mt.addBypass(d.mac, d.label, (d.upKbps || d.downKbps) ? `${d.upKbps || 0}k/${d.downKbps || 0}k` : "");
      d.rosBindingId = id;
      d.syncedToRouter = true;
      d.lastSyncError = null;
      await d.save();
    } catch (err) {
      d.lastSyncError = err?.message || String(err);
      await d.save();
    }
  }

  // Accounts that never reached the router (created while it was offline).
  const accts = await HotspotAccount.find({ syncedToRouter: false, status: { $ne: "suspended" } }).limit(50);
  for (const a of accts) {
    try {
      await mt.ensureProfile({ name: acctProfile(a), sharedUsers: a.deviceCap, rateLimit: acctRate(a) });
      a.rosUserId = await mt.upsertAccountUser({
        username: a.username, password: a.password, profile: acctProfile(a),
        limitUptimeMinutes: a.billing === "prepaid" ? a.timeAllowanceMin : 0,
        dataCapMB: a.dataCapMB || 0
      });
      a.syncedToRouter = true;
      a.lastSyncError = null;
      await a.save();
    } catch (err) {
      a.lastSyncError = err?.message || String(err);
      await a.save();
    }
  }
}