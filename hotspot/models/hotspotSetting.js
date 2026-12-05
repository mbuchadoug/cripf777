import mongoose from "mongoose";

// ==============================
// ⚙️ HOTSPOT SETTING  (single global document)
// Small knobs the owner controls from the UI. Right now: the cap on how many
// user accounts may exist. Kept as a singleton so it is cheap to read.
// ==============================

const HotspotSettingSchema = new mongoose.Schema({
  key: { type: String, default: "global", unique: true, index: true },
  maxAccounts: { type: Number, default: 50 },   // 0 = unlimited

  // ── QR / auto-login settings ──
  // loginBase: where the MikroTik hotspot login page lives, as the phone reaches
  // it. The auto-login QR points at <loginBase>/login?username=CODE&password=CODE.
  // Use the hotspot gateway IP (e.g. http://192.168.88.1) OR, better for covering
  // every SSID with one URL, a hotspot dns-name you set on all servers
  // (e.g. http://login.central). No trailing slash.
  loginBase: { type: String, default: process.env.HOTSPOT_LOGIN_BASE || "http://192.168.88.1" },
  // joinSsid: the open network name the "scan to join" QR connects phones to.
  joinSsid:  { type: String, default: process.env.HOTSPOT_JOIN_SSID || "Central Cyber" },
  // receiptWifiOptions: comma-separated WiFi names the admin can choose from when
  // printing a receipt (the "Connect to …" line), e.g. "Central Cyber,Restaurant".
  receiptWifiOptions: { type: String, default: process.env.HOTSPOT_RECEIPT_WIFIS || "Central Cyber,Restaurant" },

  // ── Fair-use data control ──
  // Protects the monthly data budget (Starlink ~1 TB/month) by SLOWING heavy
  // users instead of cutting them off. All off-by-default-safe: with fairUseEnabled
  // false nothing auto-changes, and the two thresholds at 0 each disable that rule.
  fairUseEnabled:    { type: Boolean, default: false },  // master switch for AUTO throttling
  fairUseVolumeMB:   { type: Number,  default: 3072 },   // auto-slow after this much data per code/stay (0 = off)
  fairUseBurstMBMin: { type: Number,  default: 300 },    // auto-slow if pulling faster than this MB/minute (0 = off)
  throttleDownKbps:  { type: Number,  default: 1024 },   // the slow speed applied when throttled (down)
  throttleUpKbps:    { type: Number,  default: 512 },    // the slow speed applied when throttled (up)
  dataBudgetGB:      { type: Number,  default: 1024 },   // monthly budget shown on the Data dashboard (1 TB)

  updatedAt: { type: Date, default: Date.now }
}, { strict: true });

// Fetch-or-create the single settings doc.
HotspotSettingSchema.statics.get = async function () {
  let s = await this.findOne({ key: "global" });
  if (!s) s = await this.create({ key: "global" });
  return s;
};

const HotspotSetting =
  mongoose.models.HotspotSetting || mongoose.model("HotspotSetting", HotspotSettingSchema);

export default HotspotSetting;
