import mongoose from "mongoose";

// ==============================
// 👤 HOTSPOT ACCOUNT
// A named, reusable login for regular clients and tenants who DON'T want to
// type a code each visit. It is a normal RouterOS hotspot user, so the SAME
// captive-portal page authenticates it (username + password instead of a code).
//
// Capped three ways, all enforced on the router:
//   • speed   → rate-limit on its user-profile
//   • devices → shared-users on its user-profile
//   • time    → either a rolling window (subscription) or a pool of connected
//               minutes (prepaid). Both are topped up to renew.
// The GLOBAL number of accounts is capped in HotspotSetting.
//
// NOTE: the password is stored as given (not hashed) because the router needs
// the real secret to (re)create the hotspot user on every resync - exactly how
// vouchers store their code. Accounts are low-value WiFi logins, same trust
// model as the rest of this module.
// ==============================

const DeviceSchema = new mongoose.Schema({
  mac:       { type: String, index: true },
  ip:        { type: String },
  hostname:  { type: String },
  firstSeen: { type: Date, default: Date.now },
  lastSeen:  { type: Date, default: Date.now }
}, { _id: false });

const TopupSchema = new mongoose.Schema({
  at:       { type: Date, default: Date.now },
  minutes:  { type: Number, default: 0 },
  amount:   { type: Number, default: 0 },
  currency: { type: String, default: "USD" },
  method:   { type: String, default: "cash" },
  by:       { type: String, default: "" },
  note:     { type: String, default: "" }
}, { _id: false });

// One occupancy SESSION, detected automatically from device activity (not a manual
// check-in). A session opens when a room's WiFi gets a device online after a quiet
// gap, and closes once the room has had no device online for the gap period. One
// room can have several sessions a day. No guest identity is stored - just the
// connection times, how many devices, and how much data. Room accounts only.
const SessionSchema = new mongoose.Schema({
  startAt:        { type: Date,   default: Date.now },  // first activity of this session
  endAt:          { type: Date,   default: null },      // null = still in use
  lastActiveAt:   { type: Date,   default: Date.now },   // last time a device was online
  macs:           { type: [String], default: [] },       // distinct devices seen (MACs, no names)
  deviceCount:    { type: Number, default: 0 },          // distinct devices over the session
  peakDevices:    { type: Number, default: 0 },          // most online at once
  dataStartBytes: { type: Number, default: 0 },          // byte counter when the session opened
  dataUsedMB:     { type: Number, default: 0 }           // data used during this session
}, { _id: true });

const HotspotAccountSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
  password: { type: String, required: true },          // plaintext - pushed to the router as the hotspot secret
  displayName: { type: String, required: true },
  phone: { type: String, default: "", index: true },
  unit:  { type: String, default: "" },                // room / office / tenant unit

  type: { type: String, enum: ["client", "tenant", "staff"], default: "client", index: true },

  // subscription = a rolling time window (validUntil), renewed by top-up. Best for tenants / monthly.
  // prepaid      = a pool of connected minutes (limit-uptime on the router), topped up in chunks.
  billing: { type: String, enum: ["subscription", "prepaid"], default: "subscription" },
  durationMinutes: { type: Number, default: 43200 },   // window length / top-up chunk (43200 = 30 days)
  validUntil:      { type: Date, default: null, index: true },  // subscription expiry
  timeAllowanceMin:{ type: Number, default: 0 },        // prepaid: total minutes granted
  uptimeUsedSec:   { type: Number, default: 0 },

  // ── Caps (enforced on the router via the account's profile) ──
  deviceCap: { type: Number, default: 2, min: 1 },
  downKbps:  { type: Number, default: 0 },              // 0 = unlimited
  upKbps:    { type: Number, default: 0 },
  dataCapMB: { type: Number, default: 0 },              // total data cap in MB (0 = unlimited)

  // ── Billing ──
  price:    { type: Number, default: 0 },               // monthly / per-top-up / room price
  currency: { type: String, default: "USD" },

  // ── Lodge room booking (only used for room accounts) ──
  roomPackage: { type: String, default: "" },           // e.g. "rest" / "night"
  checkInAt:   { type: Date,   default: null },          // current booking's check-in
  guestCount:  { type: Number, default: 0 },             // people in the room (recorded at check-in)

  status: { type: String, enum: ["active", "suspended", "expired"], default: "active", index: true },

  // ── Usage (filled by the sync loop) ──
  bytesIn:  { type: Number, default: 0 },
  bytesOut: { type: Number, default: 0 },

  // ── Fair-use / data control (additive; off unless fair-use is enabled) ──
  // Same meaning as on vouchers. usageBaseBytes is re-zeroed on check-in so a
  // room's data counts per stay. Rooms/staff are the ones we most want to cap.
  exemptFromLimit: { type: Boolean, default: false },
  throttled:       { type: Boolean, default: false },
  throttleReason:  { type: String,  default: "" },
  flagged:         { type: Boolean, default: false },
  usageBaseBytes:  { type: Number,  default: 0 },
  rateCheckBytes:  { type: Number,  default: 0 },
  rateCheckAt:     { type: Date,    default: null },
  firstUsedAt: { type: Date, default: null },
  lastSeenAt:  { type: Date, default: null },
  devices: { type: [DeviceSchema], default: [] },
  topups:  { type: [TopupSchema], default: [] },
  roomSessions: { type: [SessionSchema], default: [] },   // auto-detected occupancy history (room accounts)

  // ── Router link ──
  rosUserId:      { type: String, default: null },
  syncedToRouter: { type: Boolean, default: false, index: true },
  lastSyncError:  { type: String, default: null },

  createdByName: { type: String, default: "" },
  createdAt: { type: Date, default: Date.now },
  lastLogin: { type: Date, default: null }
}, { strict: true });

// RouterOS profile this account maps to - shared by every account with the SAME caps.
HotspotAccountSchema.methods.profileName = function () {
  return `ha_${this.upKbps || 0}_${this.downKbps || 0}_d${this.deviceCap || 1}`;
};

HotspotAccountSchema.methods.rateLimitString = function () {
  if (!this.upKbps && !this.downKbps) return null;
  return `${this.upKbps || 0}k/${this.downKbps || 0}k`;
};

HotspotAccountSchema.methods.remainingMinutes = function () {
  if (this.billing === "prepaid") {
    return Math.max(0, (this.timeAllowanceMin || 0) - Math.floor((this.uptimeUsedSec || 0) / 60));
  }
  if (this.validUntil) return Math.max(0, Math.round((this.validUntil - new Date()) / 60000));
  return 0;
};

const HotspotAccount =
  mongoose.models.HotspotAccount || mongoose.model("HotspotAccount", HotspotAccountSchema);

export default HotspotAccount;
