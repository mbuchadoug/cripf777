// services/fkGate.js  (goes on the CRIPFCnt server: /var/www/cripf777/services/fkGate.js)
// ─────────────────────────────────────────────────────────────────────────────
// Sends Fresh Kambucha staff messages to the Fresh Kambucha system, and keeps
// them away from the CRIPFCnt menu - with NO "not reachable" message, ever.
//
// How it works
//   • Once a minute it fetches the Fresh Kambucha staff numbers (signed request).
//   • A message from one of those numbers (any type: text, button, list, photo,
//     template "Open" tap) is forwarded in the background and CRIPFCnt stays quiet.
//   • If Fresh Kambucha is slow or restarting, it retries (2 s, 5 s, 15 s).
//     The person is never told "not reachable".
//   • Everyone else gets CRIPFCnt as usual.
//
// .env on the CRIPFCnt server (same values as before):
//   FK_RELAY_URL=https://niyonsoft.org/fk/wa/relay
//   FK_RELAY_SECRET=<same secret as FK_RELAY_SECRET on niyonsoft>
//
// Use - the FIRST thing in the CRIPFCnt message handler, before the welcome /
// new-contact / menu code, and in place of the old Fresh Kambucha relay block:
//   import { fkFirst } from "./fkGate.js";          (path from that file)
//   if (await fkFirst(msg, contactName)) return;      // msg = the raw Meta message object
//
import crypto from "crypto";

const URL = () => String(process.env.FK_RELAY_URL || "https://niyonsoft.org/fk/wa/relay").trim();
const SECRET = () => String(process.env.FK_RELAY_SECRET || "").trim();
const sign = (buf) => "sha256=" + crypto.createHmac("sha256", SECRET()).update(buf).digest("hex");
const digits = (p) => String(p || "").replace(/\D/g, "");

let numbers = new Set(), loadedAt = 0, loading = null;
async function loadNumbers() {
  if (!URL() || !SECRET()) return numbers;
  if (Date.now() - loadedAt < 60 * 1000) return numbers;
  if (loading) return loading;
  loading = (async () => {
    try {
      const ts = String(Date.now());
      const r = await fetch(URL().replace(/\/relay\/?$/, "/staff-numbers"), {
        headers: { "x-fk-ts": ts, "x-fk-signature": sign(Buffer.from(`staff:${ts}`)) },
        signal: AbortSignal.timeout(8000),
      });
      const j = await r.json();
      if (j?.ok && Array.isArray(j.numbers)) { numbers = new Set(j.numbers.map(digits)); loadedAt = Date.now(); }
    } catch (e) { console.warn("[fkGate] staff list not loaded (keeping the last one):", e.message); }
    finally { loading = null; }
    return numbers;
  })();
  return loading;
}
loadNumbers();

const FORCED = /^\s*(fk|kombucha|kambucha)\b/i;
function textOf(msg) {
  return msg?.text?.body || msg?.button?.text || msg?.interactive?.button_reply?.title || msg?.interactive?.list_reply?.title || "";
}

async function forward(msg, contactName, attempt = 0) {
  const buf = Buffer.from(JSON.stringify({ message: msg, contactName: contactName || "" }));
  try {
    const r = await fetch(URL(), { method: "POST", headers: { "content-type": "application/json", "x-fk-signature": sign(buf) }, body: buf, signal: AbortSignal.timeout(20000) });
    if (r.status >= 500) throw new Error("HTTP " + r.status);
    return true;
  } catch (e) {
    const wait = [2000, 5000, 15000][attempt];
    if (wait === undefined) { console.error("[fkGate] could not deliver to Fresh Kambucha after retries:", msg?.id, e.message); return false; }
    await new Promise(ok => setTimeout(ok, wait));
    return forward(msg, contactName, attempt + 1);
  }
}

// true  → it is a Fresh Kambucha message: forwarded, CRIPFCnt must do nothing else
// false → not Fresh Kambucha: CRIPFCnt carries on as normal
export async function fkFirst(msg, contactName) {
  if (!msg?.from || !URL() || !SECRET()) return false;
  const set = await loadNumbers();
  const isStaff = set.has(digits(msg.from));
  if (!isStaff && !FORCED.test(textOf(msg))) return false;
  forward(msg, contactName);          // background - never blocks, never sends "not reachable"
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// fkGateWebhook(): mount in server.js on the CRIPFCnt WhatsApp webhook, just
// BEFORE the CRIPFCnt route:
//
//   import { fkGateWebhook } from "./services/fkGate.js";
//   app.use("/wa/cripfcnt", fkGateWebhook());          // ← new line
//   app.use("/wa/cripfcnt", cripfcntWhatsAppRoutes);   // (already there)
//
// A webhook call whose messages are ALL from Fresh Kambucha staff is answered
// here (200 to Meta) and forwarded to Fresh Kambucha. The CRIPFCnt bot never
// sees it, so staff get no CRIPFCnt welcome/menu and no "not reachable" text.
// Everything else (customers, delivery statuses, mixed calls) goes on to the
// CRIPFCnt route unchanged - the raw body is kept, so its signature check still works.
// ─────────────────────────────────────────────────────────────────────────────
function metaSignatureOk(raw, header) {
  const secret = String(process.env.CRIPFCNT_APP_SECRET || "").trim();
  if (!secret) return true;                                   // not configured - same as the CRIPFCnt route
  const want = "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const got = String(header || "");
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
function readRaw(req, limit = 5 * 1024 * 1024) {
  return new Promise((ok, fail) => {
    const parts = []; let n = 0;
    req.on("data", (c) => { n += c.length; if (n > limit) { fail(new Error("too large")); req.destroy(); } else parts.push(c); });
    req.on("end", () => ok(Buffer.concat(parts)));
    req.on("error", fail);
  });
}
export function fkGateWebhook() {
  if (!SECRET()) console.warn("[fkGate] FK_RELAY_SECRET is not set - Fresh Kambucha messages are NOT being separated from CRIPFCnt");
  return async function fkGate(req, res, next) {
    if (req.method !== "POST" || !SECRET()) return next();
    let raw;
    try {
      raw = Buffer.isBuffer(req.body) ? req.body : await readRaw(req);
      req.body = raw; req._body = true;                       // body-parser in the CRIPFCnt route sees it as already read and keeps this raw Buffer
    } catch (e) { return next(e); }
    try {
      if (!metaSignatureOk(raw, req.get("x-hub-signature-256"))) return next();   // let the CRIPFCnt route reject it
      const body = JSON.parse(raw.toString("utf8"));
      const items = [];
      for (const entry of body.entry || []) for (const ch of entry.changes || []) {
        const v = ch.value || {};
        for (const m of v.messages || []) items.push({ m, name: v.contacts?.find(c => c.wa_id === m.from)?.profile?.name || "" });
      }
      if (!items.length) return next();                       // delivery statuses etc. → CRIPFCnt as before
      const set = await loadNumbers();
      const fk = items.filter(x => set.has(digits(x.m.from)) || FORCED.test(textOf(x.m)));
      if (fk.length !== items.length) return next();          // not (only) Fresh Kambucha → CRIPFCnt as before
      res.sendStatus(200);                                    // Meta gets its answer at once
      for (const x of fk) forward(x.m, x.name);               // background, with retries, never a "not reachable" text
    } catch (e) {
      console.error("[fkGate]", e.message);
      if (!res.headersSent) return next();
    }
  };
}
export default fkFirst;