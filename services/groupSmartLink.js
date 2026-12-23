// services/groupSmartLink.js
// ─── ZimQuote Group Smart Link Engine ────────────────────────────────────────
//
// A "group" bundles multiple sellers under one shareable WhatsApp link.
// e.g.  ZQ:GROUP:plumber-zim  →  list of all plumbers → buyer taps one → showSellerMenu
//
// Deep link format:
//   https://wa.me/<BOT>?text=ZQ:GROUP:<slug>
//
// ─── CHATBOT FLOWS ───────────────────────────────────────────────────────────
//
// BUYER / VISITOR FLOW (existing):
//   1. Visitor sends "ZQ:GROUP:<slug>"
//   2. handleGroupSmartLink() sends a WhatsApp list of sellers + "List Your Biz" CTA row
//   3. Visitor taps a seller → handleGroupSellerTap() → showSellerMenu()
//
// NEW - SELLER SELF-REGISTRATION FLOW:
//   1. Visitor taps "➕ List Your Business Here" row  (action: zqg_register_<slug>)
//   2. handleGroupSellerTap() detects "zqg_register_" prefix
//   3. handleGroupRegistrationFlow() is called:
//        a. Checks if visitor is already a registered supplier
//           → if YES: shows their own seller menu + friendly message
//        b. If NOT registered (or incomplete):
//           → Calls startSupplierRegistration() - the exact same WhatsApp flow
//              as tapping "List My Business" on the main menu
//           → Tracks registrationTap counter on the group (analytics)
//           → Notifies admin (non-blocking): who tapped, which group
//
// ─── ADMIN CRUD (called from supplierAdmin.js) ───────────────────────────────
//   createGroup / getAllGroups / getGroupBySlug / addSellerToGroup /
//   removeSellerFromGroup / deleteGroup / setGroupTagline / setGroupCTA /
//   validateGroupSlug
//
// ─── LINK BUILDERS (called from supplierAdmin.js page rendering) ─────────────
//   buildGroupDeepLink / buildGroupQrImageUrl
//
// ─── NEW SCHEMA FIELDS ───────────────────────────────────────────────────────
//   registrationTaps  {Number}  - total "List Your Biz" taps (analytics)
//   ctaText           {String}  - custom CTA label (override default per group)
//
// ─────────────────────────────────────────────────────────────────────────────

import mongoose from "mongoose";
import { sendList, sendText, sendButtons } from "./metaSender.js";
import { showSellerMenu }                   from "./sellerChat.js";
import { isNavReplay }                      from "./navContext.js";

// Shown under every numbered group list (services/navigation.js)
const NAV_LINE = "↩️ *back* · 🏠 *menu* · ❓ *help*";

// ─── Config ───────────────────────────────────────────────────────────────────
const BOT_NUMBER  = (process.env.WHATSAPP_BOT_NUMBER || "263771143904").replace(/\D/g, "");
const BOT_WA_URL  = `https://wa.me/${BOT_NUMBER}`;

// Max entries shown in a numbered group list (one text message, reply with a number)
const GROUP_LIST_MAX = 30;

// ─── Numbered-list helpers (type a number to open an entry) ───────────────────
// Instead of paginated interactive lists, group links now show a NUMBERED text
// list; the visitor replies with a number to open that seller/school/tutor. We
// store the ordered ids + the list type in UserSession so the chatbot engine can
// route the next numeric reply to openGroupEntryByNumber().
async function _armGroupList(from, type, ids, biz = null, saveBiz = null) {
  try {
    const { default: UserSession } = await import("../models/userSession.js");
    await UserSession.findOneAndUpdate(
      { phone: String(from).replace(/\D+/g, "") },
      {
        $set:   { "tempData.grpListType": type, "tempData.grpListIds": ids.map(String),
                  ...(ids.length ? { "tempData.numList": { k: "group", at: Date.now() } } : {}) },
        // Clear any stale BROWSE state so the next numeric reply opens a group entry
        // instead of being swallowed by a leftover branch-picker / search state.
        $unset: {
          "tempData.sfaqState": "", "tempData.sfaqBranchId": "",
          "tempData.schoolSearchActive": "", "tempData.schoolResultIds": "",
          "tempData.tutorSearchActive": "", "tempData.instSearchActive": "",
          "tempData.schoolEnquiryState": "", "tempData.enquirySchoolId": "",
          // Opening a group link is a fresh choice: a half-typed Request Sellers
          // / order from earlier must not swallow the number they reply with
          // (same keys services/sellerSearchList.js clears on a new search).
          "tempData.buyerRequestState": "", "tempData.buyerRequestMode": "",
          "tempData.pendingBuyerRequest": "", "tempData.orderState": "",
          "tempData.pendingQuoteReply": ""
        }
      },
      { upsert: true }
    );
  } catch (_) {}
  // Reset a business owner's stale browse session state (e.g. sfaq_branch_pick,
  // sfaq_menu, school_search_results) so the engine's group-number handler fires
  // on their next reply. Only resets harmless browse states - never a live
  // registration/transaction flow.
  if (biz && saveBiz) {
    try {
      const st = String(biz.sessionState || "");
      if (!st || st === "ready" || st.startsWith("sfaq_") || st.startsWith("school_search")) {
        biz.sessionState = "ready";
        if (biz.sessionData) {
          delete biz.sessionData.faqSchoolId;
          delete biz.sessionData.faqBranchId;
          delete biz.sessionData.schoolSearch;
        }
        await saveBiz(biz);
      }
    } catch (_) {}
  }
  // Snapshot of the flow keys still in the session right now. They were there
  // BEFORE this list was sent (leftovers - this platform never cleans old flow
  // state), so the engine lets the number through unless one of them CHANGES
  // after the list (e.g. the parent tapped Apply or Ask a Question).
  try {
    const { default: UserSession } = await import("../models/userSession.js");
    const _ph = String(from).replace(/\D+/g, "");
    const _s  = await UserSession.findOne({ phone: _ph }, { tempData: 1 }).lean();
    const _td = _s?.tempData || {};
    const pre = {};
    for (const k of GROUP_FLOW_KEYS) if (_td[k]) pre[k] = String(_td[k]);
    if (biz && biz.sessionState) pre.__biz = String(biz.sessionState);
    await UserSession.updateOne({ phone: _ph },
      { $set: { "tempData.grpListPre": pre, "tempData.grpListAt": Date.now() } });
  } catch (_) {}
}

// Flow keys that can own a typed number (snapshotted by _armGroupList, checked
// by the chatbot engine's group-number handler).
export const GROUP_FLOW_KEYS = [
  "scState", "buyerRequestState", "orderState", "tutorEnquiryState", "schoolEnquiryState",
  "schoolSearchActive", "tutorSearchActive", "instSearchActive", "sfaqState", "schoolApplyState"
];

/**
 * Open a group entry (seller / school / tutor) by its 0-based index in the armed
 * list. Called from the chatbot engine when a visitor replies with a number.
 * Returns true if handled.
 */
export async function openGroupEntryByNumber({ from, index, type, ids, biz, saveBiz }) {
  if (!Array.isArray(ids) || !ids.length) return false;
  if (index < 0 || index >= ids.length) {
    await sendText(from, `Please reply with a number between 1 and ${ids.length}.`);
    return true;
  }
  let id = ids[index];
  const _sb = biz ? saveBiz : (async () => {});
  // Mixed list (school group + suggested tutors): ids look like "s:<id>" / "t:<id>"
  if (type === "mixed") {
    const m = String(id).match(/^([st]):([a-f0-9]{24})$/i);
    if (!m) return false;
    type = m[1].toLowerCase() === "t" ? "tutor" : "school";
    id = m[2];
  }
  try {
    if (type === "supplier") {
      import("../models/supplierProfile.js").then(({ default: SP }) => {
        SP.findByIdAndUpdate(id, { $inc: { viewCount: 1, monthlyViews: 1 } }).catch(() => {});
      }).catch(() => {});
      await showSellerMenu(from, id, biz, _sb, { source: "group" });
      return true;
    }
    if (type === "school") {
      const { showSchoolFAQMenu } = await import("./schoolFAQ.js");
      // Notify the school of the view (template-first, fans out to its contacts)
      try {
        const { default: SchoolProfile } = await import("../models/schoolProfile.js");
        SchoolProfile.findById(id).lean().then(async (sch) => {
          if (!sch) return;
          const { notifyAllSchoolProfileView } = await import("./schoolNotifications.js");
          const disp = String(from).startsWith("263") ? "0" + String(from).slice(3) : from;
          notifyAllSchoolProfileView(sch, disp).catch(() => {});
        }).catch(() => {});
      } catch (_) {}
      await showSchoolFAQMenu(from, id, biz, _sb, { source: "school_group" });
      return true;
    }
    if (type === "tutor") {
      try { const { pushScreen } = await import("./navigation.js"); await pushScreen(from, `zqtg_tut_${id}`); } catch (_) {}
      const { showTutorProfile } = await import("./tutorSearch.js");
      await showTutorProfile(from, id, biz, _sb, { source: "tutor_group" });
      return true;
    }
    return false;
  } catch (e) {
    console.error("[GROUP OPEN #]", e.message);
    try { await sendText(from, "❌ Could not open that one. Please reply with another number."); } catch (_) {}
    return true;
  }
}

// ─── Mongoose model ───────────────────────────────────────────────────────────

const supplierGroupSchema = new mongoose.Schema(
  {
    slug:      { type: String, required: true, unique: true, lowercase: true, trim: true },
    name:      { type: String, required: true, trim: true },
    tagline:   { type: String, default: "" },
    active:    { type: Boolean, default: true },

    // ── Analytics ─────────────────────────────────────────────────────────────
    viewCount:        { type: Number, default: 0 }, // group link opens
    registrationTaps: { type: Number, default: 0 }, // "List Your Biz" taps

    // ── Custom CTA label (optional) ───────────────────────────────────────────
    // Shown as the bottom row in the seller list.
    // e.g. "Are you a plumber? Get listed FREE 👇"
    // Falls back to the default label if blank.
    ctaText: { type: String, default: "" },

    // sellers: ordered array of { supplierId, order }
    sellers: [
      {
        supplierId: { type: mongoose.Schema.Types.ObjectId, ref: "SupplierProfile" },
        order:      { type: Number, default: 0 }
      }
    ]
  },
  { timestamps: true }
);

const SupplierGroup = mongoose.models.SupplierGroup
  || mongoose.model("SupplierGroup", supplierGroupSchema);

// ─── Slug validation ──────────────────────────────────────────────────────────

/**
 * Returns null if slug is valid, or an error string if invalid.
 * Slug rules: 2-40 chars, lowercase letters / digits / hyphens only,
 * no leading/trailing hyphen, no double hyphens.
 */
export function validateGroupSlug(slug = "") {
  const s = String(slug).toLowerCase().trim();
  if (s.length < 2)  return "Slug must be at least 2 characters.";
  if (s.length > 40) return "Slug must be 40 characters or less.";
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(s) && !/^[a-z0-9]$/.test(s))
    return "Slug may only contain lowercase letters, numbers, and hyphens, and must not start or end with a hyphen.";
  if (/--/.test(s))
    return "Slug may not contain consecutive hyphens.";
  return null;
}

// ─── Link builders ────────────────────────────────────────────────────────────

export function buildGroupDeepLink(slug) {
  const payload = `ZQ:GROUP:${slug}`;
  return `${BOT_WA_URL}?text=${encodeURIComponent(payload)}`;
}

export function buildGroupQrImageUrl(slug, sizePx = 400) {
  const link    = buildGroupDeepLink(slug);
  const encoded = encodeURIComponent(link);
  return `https://chart.googleapis.com/chart?cht=qr&chs=${sizePx}x${sizePx}&chl=${encoded}&choe=UTF-8`;
}


// ─── CRUD ─────────────────────────────────────────────────────────────────────

export async function getAllGroups() {
  return SupplierGroup.find({}).sort({ createdAt: -1 }).lean();
}

export async function getGroupBySlug(slug) {
  return SupplierGroup.findOne({ slug: String(slug).toLowerCase().trim() }).lean();
}

export async function createGroup({ slug, name, tagline = "" }) {
  const s = String(slug).toLowerCase().trim();
  const err = validateGroupSlug(s);
  if (err) throw new Error(err);

  const existing = await SupplierGroup.findOne({ slug: s });
  if (existing) throw new Error(`Slug "${s}" is already taken.`);

  return SupplierGroup.create({ slug: s, name: String(name).trim(), tagline: String(tagline).trim() });
}

export async function deleteGroup(slug) {
  return SupplierGroup.findOneAndDelete({ slug: String(slug).toLowerCase().trim() });
}

export async function setGroupTagline(slug, tagline) {
  return SupplierGroup.findOneAndUpdate(
    { slug: String(slug).toLowerCase().trim() },
    { $set: { tagline: String(tagline || "").trim() } },
    { new: true }
  );
}

/**
 * Set or clear a custom CTA label for the "List Your Business" row.
 * Pass an empty string to revert to the default label.
 *
 * @example
 *   await setGroupCTA("plumbers-zim", "Are you a plumber? Get listed FREE 👇")
 *   await setGroupCTA("plumbers-zim", "")   // revert to default
 */
export async function setGroupCTA(slug, ctaText) {
  return SupplierGroup.findOneAndUpdate(
    { slug: String(slug).toLowerCase().trim() },
    { $set: { ctaText: String(ctaText || "").trim().slice(0, 72) } }, // WhatsApp row title limit
    { new: true }
  );
}

/**
 * Add a supplier to a group by phone number.
 * Looks up the supplier by phone, then pushes to group.sellers (no duplicates).
 */
export async function addSellerToGroup(slug, phone) {
  const SupplierProfile = (await import("../models/supplierProfile.js")).default;
  const cleanPhone = String(phone || "").replace(/\D/g, "");
  const supplier = await SupplierProfile.findOne({ phone: cleanPhone }).lean();
  if (!supplier) throw new Error(`No supplier found with phone ${cleanPhone}`);

  const group = await SupplierGroup.findOne({ slug: String(slug).toLowerCase().trim() });
  if (!group) throw new Error(`Group "${slug}" not found`);

  const alreadyIn = (group.sellers || []).some(
    s => String(s.supplierId) === String(supplier._id)
  );
  if (alreadyIn) throw new Error(`${supplier.businessName} is already in this group.`);

  const nextOrder = Math.max(0, ...(group.sellers || []).map(s => s.order ?? 0)) + 1;
  group.sellers.push({ supplierId: supplier._id, order: nextOrder });
  await group.save();
  return group;
}

/**
 * Remove a supplier from a group by phone number.
 */
export async function removeSellerFromGroup(slug, phone) {
  const SupplierProfile = (await import("../models/supplierProfile.js")).default;
  const cleanPhone = String(phone || "").replace(/\D/g, "");
  const supplier = await SupplierProfile.findOne({ phone: cleanPhone }).lean();
  if (!supplier) throw new Error(`No supplier found with phone ${cleanPhone}`);

  const group = await SupplierGroup.findOne({ slug: String(slug).toLowerCase().trim() });
  if (!group) throw new Error(`Group "${slug}" not found`);

  group.sellers = (group.sellers || []).filter(
    s => String(s.supplierId) !== String(supplier._id)
  );
  await group.save();
  return group;
}

// ─── Chatbot: handle ZQ:GROUP:<slug> ─────────────────────────────────────────

/**
 * Called when a buyer/visitor sends "ZQ:GROUP:<slug>" (text or QR scan).
 *
 * Renders a WhatsApp interactive list with:
 *   - Up to 9 active sellers (admin-ordered)
 *   - A final "➕ List Your Business Here" CTA row  (action: zqg_register_<slug>)
 *
 * Returns true if handled, false if group not found / inactive.
 */
export async function handleGroupSmartLink({ from, slug, biz, saveBiz }) {
  try {
    const group = await SupplierGroup.findOne({ slug: String(slug).toLowerCase().trim() }).lean();
    if (!group || !group.active) return false;

    // Track view (non-blocking)
    SupplierGroup.findByIdAndUpdate(group._id, { $inc: { viewCount: 1 } }).catch(() => {});

    // Notify admin (non-blocking)
    _notifyAdminGroupOpened(group, from).catch(() => {});

    const sellerIds = (group.sellers || [])
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map(s => s.supplierId);

    const ctaLabel = (group.ctaText || "➕ List Your Business").slice(0, 24);
    const _ctaBtns = [
      { id: `zqg_register_${group.slug}`, title: ctaLabel },
      { id: "main_menu_back",             title: "🏠 Main Menu" }
    ];

    // ── No sellers yet - still show the CTA so they can register ─────────────
    if (!sellerIds.length) {
      await _armGroupList(from, "supplier", [], biz, saveBiz);
      await sendButtons(from, {
        text: `🏪 *${group.name}*\n\nNo businesses listed yet - be the first!`,
        buttons: _ctaBtns
      });
      return true;
    }

    // ── Load active seller profiles ───────────────────────────────────────────
    const SupplierProfile = (await import("../models/supplierProfile.js")).default;
    const sellers = await SupplierProfile.find(
      { _id: { $in: sellerIds }, active: true },
      { businessName: 1, location: 1, profileType: 1, _id: 1 }
    ).lean();

    // Preserve admin-defined order
    const orderedSellers = sellerIds
      .map(id => sellers.find(s => String(s._id) === String(id)))
      .filter(Boolean)
      .slice(0, GROUP_LIST_MAX);

    if (!orderedSellers.length) {
      await _armGroupList(from, "supplier", [], biz, saveBiz);
      await sendButtons(from, {
        text: `😕 No active sellers in *${group.name}* right now.\n\nBe the first to get listed!`,
        buttons: _ctaBtns
      });
      return true;
    }

    // ── NUMBERED text list (reply with a number to open a business) ───────────
    const lines = orderedSellers.map((s, i) => {
      const loc = [s.location?.area, s.location?.city].filter(Boolean).join(", ");
      return `*${i + 1}.* 🏪 ${s.businessName || "Seller"}${loc ? `\n     ${loc}` : ""}`;
    }).join("\n\n");

    await _armGroupList(from, "supplier", orderedSellers.map(s => s._id), biz, saveBiz);

    const tagline = group.tagline || "Reply with a number to view a business - their profile, catalogue and get a quote.";
    await sendText(from,
`🏪 *${group.name}*

${tagline}

${lines}

👉 *Reply with a number* (1-${orderedSellers.length}) to open that business.

${NAV_LINE}`
    );
    await sendButtons(from, { text: "Or:", buttons: _ctaBtns });
    return true;

  } catch (err) {
    console.error("[GROUP SMART LINK ERROR]", err.message);
    return false;
  }
}

// ─── Chatbot: handle zqg_sel_* and zqg_register_* ────────────────────────────

/**
 * Routes list-row taps from the group seller list.
 *
 * Handles two action prefixes:
 *   zqg_sel_<supplierId>    → showSellerMenu()
 *   zqg_register_<slug>     → handleGroupRegistrationFlow()
 *
 * Returns true if handled, false if not.
 */
export async function handleGroupSellerTap({ from, action, biz, saveBiz }) {
  const actionStr = String(action || "").trim();

  // ── Route: registration CTA ───────────────────────────────────────────────
  if (/^zqg_register_/i.test(actionStr)) {
    const slug = actionStr.replace(/^zqg_register_/i, "").trim();
    return handleGroupRegistrationFlow({ from, slug, biz, saveBiz });
  }

  // ── Route: seller profile tap ─────────────────────────────────────────────
  if (/^zqg_sel_/i.test(actionStr)) {
    try {
      const supplierId = actionStr.replace(/^zqg_sel_/i, "").trim();
      if (!supplierId || supplierId.length !== 24) {
        console.warn(`[GROUP SELLER TAP] Invalid supplierId from action="${action}"`);
        return false;
      }

      console.log(`[GROUP SELLER TAP] from=${from} supplierId=${supplierId}`);

      // Track profile view on the supplier (non-blocking)
      import("../models/supplierProfile.js").then(({ default: SupplierProfile }) => {
        SupplierProfile.findByIdAndUpdate(supplierId, {
          $inc: { viewCount: 1, monthlyViews: 1 }
        }).catch(() => {});
      }).catch(() => {});

      await showSellerMenu(from, supplierId, biz, saveBiz, { source: "group" });
      return true;

    } catch (err) {
      console.error("[GROUP SELLER TAP ERROR]", err.message, err.stack);
      try { await sendText(from, "❌ Could not load seller profile. Please try again."); } catch (_) {}
      return true; // prevent chatbotEngine fall-through
    }
  }

  return false;
}

// ─── NEW: Seller self-registration flow ──────────────────────────────────────

/**
 * Handles a tap on the "List Your Business Here" CTA row.
 *
 * Logic:
 *   1. If visitor is already a registered supplier  → show their own menu + note.
 *   2. If NOT registered:
 *        a. Send warm pitch message with benefits
 *        b. Send a registration link  (pre-filled with phone + referral slug)
 *        c. Increment group.registrationTaps  (analytics)
 *        d. Notify admin (non-blocking)
 *
 * Returns true always (fully handled).
 */
export async function handleGroupRegistrationFlow({ from, slug, biz, saveBiz }) {
  try {
    console.log(`[GROUP REGISTER] from=${from} slug=${slug}`);

    // ── Track analytics + notify admin (non-blocking) ────────────────────────
    const group = await SupplierGroup.findOne({ slug: String(slug).toLowerCase().trim() }).lean();
    if (group) {
      SupplierGroup.findByIdAndUpdate(group._id, { $inc: { registrationTaps: 1 } }).catch(() => {});
      _notifyAdminRegistrationTap({ group, visitorPhone: from }).catch(() => {});
    }

    // ── Delegate entirely to startSupplierRegistration ───────────────────────
    // This is the exact same function called when a user taps "List My Business"
    // on the main menu. It handles all cases:
    //   • Already active supplier  → shows their account menu
    //   • Incomplete registration  → resumes where they left off
    //   • First-time visitor       → shows "What would you like to list?" picker
    //     (Products / Services / School) and starts the full WhatsApp reg flow
    const { startSupplierRegistration } = await import("./supplierRegistration.js");
    await startSupplierRegistration(from, biz || null);
    return true;

  } catch (err) {
    console.error("[GROUP REGISTER ERROR]", err.message, err.stack);
    try {
      await sendText(from, "❌ Something went wrong. Please type *menu* to continue.");
    } catch (_) {}
    return true;
  }
}

// ─── Admin group command handler ──────────────────────────────────────────────

/**
 * Handles "admin group <command>" typed by admin phone.
 * Returns true if handled.
 */
export async function handleGroupAdminCommand({ from, text }) {
  const parts  = String(text || "").trim().toLowerCase().split(/\s+/);
  const subCmd = parts[2] || "";
  console.log(`[GROUP ADMIN CMD] from=${from} subCmd=${subCmd}`);
  await sendText(from, `ℹ️ Group admin command received: "${text}". No automated action taken.`);
  return true;
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

async function _notifyAdminGroupOpened(group, visitorPhone) {
  try {
    if (isNavReplay()) return;   // "back" re-opened this screen - not a new visit
    if (await _adminGroupActivity("Seller group link opened", group, visitorPhone)) return;
    const { notifyAdminGroupLinkOpened } = await import("./buyerRequestNotifications.js");
    await notifyAdminGroupLinkOpened({
      groupName:    group.name,
      slug:         group.slug,
      viewCount:    (group.viewCount || 0) + 1,
      visitorPhone: visitorPhone
    });
  } catch (_) {
    // Non-critical
  }
}

/**
 * Notify admin when someone taps "List Your Business" in a group.
 * Uses sendText (session-based) - non-blocking, failure is silent.
 *
 * Message format:
 *   ➕ New registration tap!
 *   Group: Plumbers Zimbabwe (plumbers-zim)
 *   Phone: +263 77 312 3456
 *   Time: 28 May, 14:32
 */
async function _notifyAdminRegistrationTap({ group, visitorPhone }) {
  try {
    const adminPhone = String(
      process.env.ZQ_ADMIN_PHONE || process.env.ADMIN_WHATSAPP_PHONE || ""
    ).replace(/\D/g, "");
    if (!adminPhone || adminPhone.length < 10) return;

    const timeStr = new Date().toLocaleString("en-GB", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
    });

    const displayPhone = _formatPhoneDisplay(visitorPhone);

    await sendText(
      adminPhone,
      `➕ *New registration tap!*\n\n` +
      `Group: *${group.name}* (${group.slug})\n` +
      `Phone: ${displayPhone}\n` +
      `Time: ${timeStr}\n\n` +
      `_This visitor tapped "List Your Business" and was sent the registration link._`
    );
    console.log(`[GROUP REGISTER ADMIN] notified ${adminPhone} - visitor ${visitorPhone} tapped register on "${group.slug}"`);
  } catch (_) {
    // Non-critical - never let this break the main flow
  }
}

// ── Format phone for display  e.g.  "263773123456" → "+263 77 312 3456" ──────
function _formatPhoneDisplay(raw = "") {
  const digits = String(raw).replace(/\D/g, "");
  let d = digits;
  if (d.startsWith("0") && d.length === 10) d = "263" + d.slice(1);
  if (d.startsWith("263") && d.length >= 12) {
    return `+263 ${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8)}`;
  }
  return `+${d}`;
}

// ══════════════════════════════════════════════════════════════════════════════
// ─── SCHOOL GROUP SMART LINKS ─────────────────────────────────────────────────
//
// A "school group" bundles multiple SchoolProfile entries under one shareable link.
// Deep link format: https://wa.me/<BOT>?text=ZQ:SGROUP:<slug>
//
// Chatbot flow:
//   1. Visitor sends "ZQ:SGROUP:<slug>"
//   2. handleSchoolGroupSmartLink() shows WhatsApp list of schools
//      with action IDs  zqsg_sch_<schoolId>
//   3. Visitor taps a school → handleSchoolGroupTap() → showSchoolFAQMenu()
//      (identical experience to opening a ZQ:SCHOOL: deep link)
//   4. Bottom CTA row "🏫 Add My School" → handleSchoolGroupRegFlow()
//      → startSupplierRegistration() with school path pre-selected
//
// Admin CRUD (called from supplierAdmin.js):
//   createSchoolGroup / getAllSchoolGroups / getSchoolGroupBySlug /
//   addSchoolToGroup / removeSchoolFromGroup / deleteSchoolGroup /
//   setSchoolGroupTagline / validateGroupSlug (shared)
//
// Link builders:
//   buildSchoolGroupDeepLink / buildSchoolGroupQrImageUrl
// ══════════════════════════════════════════════════════════════════════════════

// ─── Mongoose model ────────────────────────────────────────────────────────────
const schoolGroupSchema = new mongoose.Schema(
  {
    slug:      { type: String, required: true, unique: true, lowercase: true, trim: true },
    name:      { type: String, required: true, trim: true },
    tagline:   { type: String, default: "" },
    active:    { type: Boolean, default: true },
    ctaText:   { type: String, default: "" },

    viewCount:        { type: Number, default: 0 },
    registrationTaps: { type: Number, default: 0 },

    // schools: ordered array of { schoolId, order }
    schools: [
      {
        schoolId: { type: mongoose.Schema.Types.ObjectId, ref: "SchoolProfile" },
        order:    { type: Number, default: 0 }
      }
    ]
  },
  { timestamps: true }
);

const SchoolGroup = mongoose.models.SchoolGroup
  || mongoose.model("SchoolGroup", schoolGroupSchema);

// ─── Link builders ─────────────────────────────────────────────────────────────

export function buildSchoolGroupDeepLink(slug) {
  const payload = `ZQ:SGROUP:${slug}`;
  return `${BOT_WA_URL}?text=${encodeURIComponent(payload)}`;
}

export function buildSchoolGroupQrImageUrl(slug, sizePx = 400) {
  const link    = buildSchoolGroupDeepLink(slug);
  const encoded = encodeURIComponent(link);
  return `https://chart.googleapis.com/chart?cht=qr&chs=${sizePx}x${sizePx}&chl=${encoded}&choe=UTF-8`;
}

// ─── CRUD ──────────────────────────────────────────────────────────────────────

export async function getAllSchoolGroups() {
  return SchoolGroup.find({}).sort({ createdAt: -1 }).lean();
}

export async function getSchoolGroupBySlug(slug) {
  return SchoolGroup.findOne({ slug: String(slug).toLowerCase().trim() }).lean();
}

export async function createSchoolGroup({ slug, name, tagline = "" }) {
  const s = String(slug).toLowerCase().trim();
  const err = validateGroupSlug(s);
  if (err) throw new Error(err);
  const existing = await SchoolGroup.findOne({ slug: s });
  if (existing) throw new Error(`Slug "${s}" is already taken.`);
  return SchoolGroup.create({ slug: s, name: String(name).trim(), tagline: String(tagline).trim() });
}

export async function deleteSchoolGroup(slug) {
  return SchoolGroup.findOneAndDelete({ slug: String(slug).toLowerCase().trim() });
}

export async function setSchoolGroupTagline(slug, tagline) {
  return SchoolGroup.findOneAndUpdate(
    { slug: String(slug).toLowerCase().trim() },
    { $set: { tagline: String(tagline || "").trim() } },
    { new: true }
  );
}

/**
 * Add a school to a school group by phone number.
 */
export async function addSchoolToGroup(slug, phone) {
  const { default: SchoolProfile } = await import("../models/schoolProfile.js");
  const cleanPhone = String(phone || "").replace(/\D/g, "");
  const school = await SchoolProfile.findOne({ phone: cleanPhone }).lean();
  if (!school) throw new Error(`No school found with phone ${cleanPhone}`);

  const group = await SchoolGroup.findOne({ slug: String(slug).toLowerCase().trim() });
  if (!group) throw new Error(`School group "${slug}" not found`);

  const alreadyIn = (group.schools || []).some(
    s => String(s.schoolId) === String(school._id)
  );
  if (alreadyIn) throw new Error(`${school.schoolName} is already in this group.`);

  const nextOrder = Math.max(0, ...(group.schools || []).map(s => s.order ?? 0)) + 1;
  group.schools.push({ schoolId: school._id, order: nextOrder });
  await group.save();
  return group;
}

/**
 * Remove a school from a school group by phone number.
 */
export async function removeSchoolFromGroup(slug, phone) {
  const { default: SchoolProfile } = await import("../models/schoolProfile.js");
  const cleanPhone = String(phone || "").replace(/\D/g, "");
  const school = await SchoolProfile.findOne({ phone: cleanPhone }).lean();
  if (!school) throw new Error(`No school found with phone ${cleanPhone}`);

  const group = await SchoolGroup.findOne({ slug: String(slug).toLowerCase().trim() });
  if (!group) throw new Error(`School group "${slug}" not found`);

  group.schools = (group.schools || []).filter(
    s => String(s.schoolId) !== String(school._id)
  );
  await group.save();
  return group;
}

// ─── Chatbot: handle ZQ:SGROUP:<slug> ─────────────────────────────────────────

/**
 * Called when a visitor sends "ZQ:SGROUP:<slug>".
 * Sends a WhatsApp list of schools in the group + "Add My School" CTA for non-schools.
 * Returns true if handled, false if group not found / inactive.
 */
export async function handleSchoolGroupSmartLink({ from, slug, biz, saveBiz }) {
  try {
    const group = await SchoolGroup.findOne({ slug: String(slug).toLowerCase().trim() }).lean();
    if (!group || !group.active) return false;

    // Track view (non-blocking)
    SchoolGroup.findByIdAndUpdate(group._id, { $inc: { viewCount: 1 } }).catch(() => {});

    // Notify admin - non-blocking, never breaks main flow
    _notifyAdminSchoolGroupOpened(group, from).catch(() => {});

    const { default: SchoolProfile } = await import("../models/schoolProfile.js");

    // ── Check if visitor is already a registered school ───────────────────────
    const cleanPhone = String(from || "").replace(/\D/g, "");
    const visitorIsSchool = !!(await SchoolProfile.findOne({ phone: cleanPhone }, { _id: 1 }).lean());

    // ── Build CTA buttons (register CTA only for non-registered visitors) ─────
    const ctaLabel = (group.ctaText || "🏫 Add My School").slice(0, 24);
    const _ctaBtns = [];
    if (!visitorIsSchool) _ctaBtns.push({ id: `zqsg_register_${group.slug}`, title: ctaLabel });
    // Tutors: one tap to list their lessons (hidden for schools and existing tutors)
    let _visitorIsTutor = false;
    try {
      const _SPt = (await import("../models/supplierProfile.js")).default;
      _visitorIsTutor = !!(await _SPt.findOne({ phone: cleanPhone, profileType: "tutor" }, { _id: 1 }).lean());
    } catch (_) {}
    const _showTutorCta = !visitorIsSchool && !_visitorIsTutor;
    if (_showTutorCta) _ctaBtns.push({ id: "reg_type_tutor", title: "🧑‍🏫 List as Tutor" });
    _ctaBtns.push({ id: "main_menu_back", title: "🏠 Main Menu" });

    const schoolIds = (group.schools || [])
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map(s => s.schoolId);

    // ── No schools yet ────────────────────────────────────────────────────────
    if (!schoolIds.length) {
      await _armGroupList(from, "school", [], biz, saveBiz);
      await sendButtons(from, { text: `🏫 *${group.name}*\n\nNo schools listed yet - be the first!`, buttons: _ctaBtns });
      return true;
    }

    // ── Load active school profiles ───────────────────────────────────────────
    const schools = await SchoolProfile.find(
      { _id: { $in: schoolIds }, active: true },
      { schoolName: 1, city: 1, suburb: 1, type: 1, branches: 1, _id: 1 }
    ).lean();

    // Preserve admin-defined order
    const orderedSchools = schoolIds
      .map(id => schools.find(s => String(s._id) === String(id)))
      .filter(Boolean)
      .slice(0, GROUP_LIST_MAX);

    if (!orderedSchools.length) {
      await _armGroupList(from, "school", [], biz, saveBiz);
      await sendButtons(from, { text: `😕 No active schools in *${group.name}* right now.`, buttons: _ctaBtns });
      return true;
    }

    // ── NUMBERED text list (reply with a number to open a school) ─────────────
    const lines = orderedSchools.map((s, i) => {
      const loc = [s.suburb, s.city].filter(Boolean).join(", ");
      const branchTag = (s.branches || []).some(b => b && b.name && b.active !== false) ? " · 🏫 branches" : "";
      return `*${i + 1}.* 🏫 ${s.schoolName || "School"}${loc ? `\n     ${loc}${branchTag}` : ""}`;
    }).join("\n\n");

    // ── Private tutors boost: tutors continue the numbering after the schools ──
    let _tut = { tutors: [], total: 0, link: "" };
    try {
      const _city = orderedSchools.map(s => s.city).find(Boolean) || "";
      _tut = await getTutorSuggestions({ city: _city, limit: Math.max(0, Math.min(10, GROUP_LIST_MAX - orderedSchools.length)) });
    } catch (e) { console.warn("[SCHOOL GROUP] tutor suggestions:", e.message); }
    const _tutorLines = [];
    for (let i = 0; i < _tut.tutors.length; i++) _tutorLines.push(await tutorListLine(_tut.tutors[i], orderedSchools.length + i + 1));
    const _totalN = orderedSchools.length + _tut.tutors.length;

    if (_tut.tutors.length) {
      await _armGroupList(from, "mixed", [
        ...orderedSchools.map(s => `s:${s._id}`),
        ..._tut.tutors.map(t => `t:${t._id}`)
      ], biz, saveBiz);
    } else {
      await _armGroupList(from, "school", orderedSchools.map(s => s._id), biz, saveBiz);
    }

    const tagline = group.tagline || "Reply with a number to view a school - fees, facilities and enquire about admissions.";
    const _tutorBlock = _tut.tutors.length
      ? `\n\n🧑‍🏫 *Private tutors - extra lessons & exam prep*\n\n${_tutorLines.join("\n\n")}` +
        (_tut.total > _tut.tutors.length ? `\n\n_+${_tut.total - _tut.tutors.length} more tutors: ${_tut.link}_` : "") +
        (_showTutorCta ? `\n\n🧑‍🏫 _Are you a tutor? Tap *List as Tutor* below to add your lessons._` : "")
      : "";
    await sendText(from,
`🏫 *${group.name}*

${tagline}

${lines}${_tutorBlock}

👉 *Reply with a number* (1-${_totalN}) to open that ${_tut.tutors.length ? "school or tutor" : "school"}.

${NAV_LINE}`
    );
    await sendButtons(from, { text: "Or:", buttons: _ctaBtns });
    return true;

  } catch (err) {
    console.error("[SCHOOL GROUP SMART LINK ERROR]", err.message);
    return false;
  }
}

// ─── Chatbot: handle zqsg_sch_* and zqsg_register_* ───────────────────────────

/**
 * Routes school group list-row taps.
 *   zqsg_sch_<schoolId>   → showSchoolFAQMenu() (same as ZQ:SCHOOL: deep link)
 *   zqsg_register_<slug>  → handleSchoolGroupRegFlow()
 */
export async function handleSchoolGroupTap({ from, action, biz, saveBiz }) {
  const actionStr = String(action || "").trim();

  // ── Route: register CTA ───────────────────────────────────────────────────
  if (/^zqsg_register_/i.test(actionStr)) {
    const slug = actionStr.replace(/^zqsg_register_/i, "").trim();
    return handleSchoolGroupRegFlow({ from, slug, biz, saveBiz });
  }

  // ── Route: school profile tap ─────────────────────────────────────────────
  if (/^zqsg_sch_/i.test(actionStr)) {
    try {
      const schoolId = actionStr.replace(/^zqsg_sch_/i, "").trim();
      if (!schoolId || schoolId.length !== 24) {
        console.warn(`[SCHOOL GROUP TAP] Invalid schoolId from action="${action}"`);
        return false;
      }
      console.log(`[SCHOOL GROUP TAP] from=${from} schoolId=${schoolId}`);

      // Track view on the school (non-blocking)
      const { default: SchoolProfile } = await import("../models/schoolProfile.js");
      SchoolProfile.findByIdAndUpdate(schoolId, { $inc: { monthlyViews: 1 } }).catch(() => {});

      // Notify the ADMIN and the SCHOOL'S OWN contacts that their smart link was
      // opened from a group link. We fetch the FULL school doc (not just name/city)
      // so notifyAllSchoolProfileView has phone + notificationContacts to fan out
      // to. That helper is template-first (school_profile_view), so the school is
      // notified even outside the 24-hour window - exactly like a direct
      // ZQ:SCHOOL: open. Non-blocking; a notify failure never breaks the tap.
      SchoolProfile.findById(schoolId).lean().then(async (sch) => {
        if (!sch) return;
        _notifyAdminSchoolTapped(sch, from).catch(() => {});
        try {
          const { notifyAllSchoolProfileView } = await import("./schoolNotifications.js");
          const displayFrom = String(from).startsWith("263") ? "0" + String(from).slice(3) : from;
          notifyAllSchoolProfileView(sch, displayFrom).catch(() => {});
        } catch (e) {
          console.warn("[SCHOOL GROUP TAP] school-contact notify failed:", e.message);
        }
        try {
          const { captureSchoolContact } = await import("./schoolApplicationForm.js");
          captureSchoolContact({ schoolId, phone: String(from).replace(/\D+/g, ""), source: "school_group" }).catch(() => {});
        } catch (_) {}
      }).catch(() => {});

      // Open school FAQ menu - identical to tapping a ZQ:SCHOOL: link
      const { showSchoolFAQMenu } = await import("./schoolFAQ.js");
      await showSchoolFAQMenu(from, schoolId, biz, saveBiz, { source: "school_group" });
      return true;

    } catch (err) {
      console.error("[SCHOOL GROUP TAP ERROR]", err.message, err.stack);
      try { await sendText(from, "❌ Could not load school profile. Please try again."); } catch (_) {}
      return true;
    }
  }

  return false;
}

// ─── Chatbot: school self-registration from group CTA ─────────────────────────

/**
 * Called when a visitor taps "🏫 Add My School Here".
 * Delegates to startSupplierRegistration() which handles the school path.
 */
export async function handleSchoolGroupRegFlow({ from, slug, biz, saveBiz }) {
  try {
    console.log(`[SCHOOL GROUP REGISTER] from=${from} slug=${slug}`);

    const group = await SchoolGroup.findOne({ slug: String(slug).toLowerCase().trim() }).lean();
    if (group) {
      SchoolGroup.findByIdAndUpdate(group._id, { $inc: { registrationTaps: 1 } }).catch(() => {});
      // Notify admin of registration tap - non-blocking
      _notifyAdminSchoolGroupRegTap({ group, visitorPhone: from }).catch(() => {});
    }

    // Delegate to the same registration flow as "List My Business → I Run a School"
    const { startSupplierRegistration } = await import("./supplierRegistration.js");
    await startSupplierRegistration(from, biz || null);
    return true;

  } catch (err) {
    console.error("[SCHOOL GROUP REGISTER ERROR]", err.message, err.stack);
    try { await sendText(from, "❌ Something went wrong. Please type *menu* to continue."); } catch (_) {}
    return true;
  }
}


// ─── School group admin notification helpers ──────────────────────────────────

/**
 * Notify admin that a school group link was opened.
 * Message includes the group name, slug, view count and visitor phone.
 */
async function _notifyAdminSchoolGroupOpened(group, visitorPhone) {
  try {
    if (isNavReplay()) return;   // "back" re-opened this screen - not a new visit
    if (await _adminGroupActivity("School group link opened", group, visitorPhone)) return;
    const adminPhone = String(
      process.env.ZQ_ADMIN_PHONE || process.env.ADMIN_WHATSAPP_PHONE || ""
    ).replace(/\D/g, "");
    if (!adminPhone || adminPhone.length < 10) return;

    const timeStr = new Date().toLocaleString("en-GB", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
    });
    const displayPhone = _formatPhoneDisplay(visitorPhone);

    await sendText(
      adminPhone,
      `🏫 *School group link opened*\n\n` +
      `Group: *${group.name}* (${group.slug})\n` +
      `Views: ${(group.viewCount || 0) + 1}\n` +
      `Visitor: ${displayPhone}\n` +
      `Time: ${timeStr}`
    );
    console.log(`[SCHOOL GROUP ADMIN] group opened - visitor ${visitorPhone} slug "${group.slug}"`);
  } catch (_) {
    // Non-critical
  }
}

/**
 * Notify admin that a visitor tapped a specific school inside a school group list.
 * Message includes the school name, city and visitor phone.
 */
async function _notifyAdminSchoolTapped(school, visitorPhone) {
  try {
    if (isNavReplay()) return;   // "back" re-opened this screen - not a new visit
    const adminPhone = String(
      process.env.ZQ_ADMIN_PHONE || process.env.ADMIN_WHATSAPP_PHONE || ""
    ).replace(/\D/g, "");
    if (!adminPhone || adminPhone.length < 10) return;
    if (await _isAlertPhone(adminPhone)) return;   // already alerted via the "School profile viewed" activity

    const timeStr = new Date().toLocaleString("en-GB", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
    });
    const displayPhone = _formatPhoneDisplay(visitorPhone);
    const loc = school.city ? ` · ${school.city}` : "";

    await sendText(
      adminPhone,
      `🏫 *School profile tapped from group link*\n\n` +
      `School: *${school.schoolName}*${loc}\n` +
      `Visitor: ${displayPhone}\n` +
      `Time: ${timeStr}`
    );
    console.log(`[SCHOOL GROUP ADMIN] school tapped: "${school.schoolName}" by ${visitorPhone}`);
  } catch (_) {
    // Non-critical
  }
}

/**
 * Notify admin when someone taps "Add My School" in a school group.
 */
async function _notifyAdminSchoolGroupRegTap({ group, visitorPhone }) {
  try {
    const adminPhone = String(
      process.env.ZQ_ADMIN_PHONE || process.env.ADMIN_WHATSAPP_PHONE || ""
    ).replace(/\D/g, "");
    if (!adminPhone || adminPhone.length < 10) return;

    const timeStr = new Date().toLocaleString("en-GB", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
    });
    const displayPhone = _formatPhoneDisplay(visitorPhone);

    await sendText(
      adminPhone,
      `🏫 *New school registration tap!*\n\n` +
      `Group: *${group.name}* (${group.slug})\n` +
      `Phone: ${displayPhone}\n` +
      `Time: ${timeStr}\n\n` +
      `_This visitor tapped "Add My School" and was sent into the school registration flow._`
    );
    console.log(`[SCHOOL GROUP ADMIN] reg tap - visitor ${visitorPhone} on "${group.slug}"`);
  } catch (_) {
    // Non-critical
  }
}


// ══════════════════════════════════════════════════════════════════════════════
// ─── TUTOR GROUP SMART LINKS ──────────────────────────────────────────────────
//
// A "tutor group" bundles multiple PRIVATE TUTORS (SupplierProfile with
// profileType: "tutor") under one shareable link.
// Deep link format: https://wa.me/<BOT>?text=ZQ:TGROUP:<slug>
//
// Chatbot flow (mirrors the school group, but tutor-styled):
//   1. Visitor sends "ZQ:TGROUP:<slug>"
//   2. handleTutorGroupSmartLink() shows a WhatsApp list of tutors
//      with action IDs  zqtg_tut_<tutorId>
//   3. Visitor taps a tutor → handleTutorGroupTap() → showTutorProfile()
//      (identical experience to opening a tutor from a parent search:
//       pitch → FLYERS → BROCHURES → profile card → ✉️ Send Enquiry)
//   4. Bottom CTA row "🧑‍🏫 List as a Tutor" → handleTutorGroupTap()
//      → startSupplierRegistration() (the picker prominently offers Private Tutor)
//
// Admin is notified (non-blocking) when:
//   • the group link is OPENED           → _notifyAdminTutorGroupOpened()
//   • a tutor profile is TAPPED          → _notifyAdminTutorTapped()
//   • someone taps "List as a Tutor"     → _notifyAdminTutorGroupRegTap()
//
// Admin CRUD (called from supplierAdmin.js):
//   createTutorGroup / getAllTutorGroups / getTutorGroupBySlug /
//   addTutorToGroup / removeTutorFromGroup / deleteTutorGroup /
//   setTutorGroupTagline / validateGroupSlug (shared)
//
// Link builders:
//   buildTutorGroupDeepLink / buildTutorGroupQrImageUrl
// ══════════════════════════════════════════════════════════════════════════════

// ─── Mongoose model ────────────────────────────────────────────────────────────
const tutorGroupSchema = new mongoose.Schema(
  {
    slug:      { type: String, required: true, unique: true, lowercase: true, trim: true },
    name:      { type: String, required: true, trim: true },
    tagline:   { type: String, default: "" },
    active:    { type: Boolean, default: true },
    ctaText:   { type: String, default: "" },

    viewCount:        { type: Number, default: 0 },
    registrationTaps: { type: Number, default: 0 },

    // tutors: ordered array of { tutorId, order }
    // tutorId references a SupplierProfile whose profileType === "tutor"
    tutors: [
      {
        tutorId: { type: mongoose.Schema.Types.ObjectId, ref: "SupplierProfile" },
        order:   { type: Number, default: 0 }
      }
    ]
  },
  { timestamps: true }
);

const TutorGroup = mongoose.models.TutorGroup
  || mongoose.model("TutorGroup", tutorGroupSchema);

// ─── Link builders ─────────────────────────────────────────────────────────────

export function buildTutorGroupDeepLink(slug) {
  const payload = `ZQ:TGROUP:${slug}`;
  return `${BOT_WA_URL}?text=${encodeURIComponent(payload)}`;
}

export function buildTutorGroupQrImageUrl(slug, sizePx = 400) {
  const link    = buildTutorGroupDeepLink(slug);
  const encoded = encodeURIComponent(link);
  return `https://chart.googleapis.com/chart?cht=qr&chs=${sizePx}x${sizePx}&chl=${encoded}&choe=UTF-8`;
}

// ─── CRUD ──────────────────────────────────────────────────────────────────────

export async function getAllTutorGroups() {
  return TutorGroup.find({}).sort({ createdAt: -1 }).lean();
}

export async function getTutorGroupBySlug(slug) {
  return TutorGroup.findOne({ slug: String(slug).toLowerCase().trim() }).lean();
}

export async function createTutorGroup({ slug, name, tagline = "" }) {
  const s = String(slug).toLowerCase().trim();
  const err = validateGroupSlug(s);
  if (err) throw new Error(err);
  const existing = await TutorGroup.findOne({ slug: s });
  if (existing) throw new Error(`Slug "${s}" is already taken.`);
  return TutorGroup.create({ slug: s, name: String(name).trim(), tagline: String(tagline).trim() });
}

export async function deleteTutorGroup(slug) {
  return TutorGroup.findOneAndDelete({ slug: String(slug).toLowerCase().trim() });
}

export async function setTutorGroupTagline(slug, tagline) {
  return TutorGroup.findOneAndUpdate(
    { slug: String(slug).toLowerCase().trim() },
    { $set: { tagline: String(tagline || "").trim() } },
    { new: true }
  );
}

/**
 * Add a tutor to a tutor group by phone number.
 * Only SupplierProfiles with profileType "tutor" may be added.
 */
export async function addTutorToGroup(slug, phone) {
  const SupplierProfile = (await import("../models/supplierProfile.js")).default;
  const cleanPhone = String(phone || "").replace(/\D/g, "");
  const tutor = await SupplierProfile.findOne({ phone: cleanPhone }).lean();
  if (!tutor) throw new Error(`No listing found with phone ${cleanPhone}`);
  if (tutor.profileType !== "tutor")
    throw new Error(`${tutor.businessName || cleanPhone} is not a private tutor. Only tutors can be added to a tutor group.`);

  const group = await TutorGroup.findOne({ slug: String(slug).toLowerCase().trim() });
  if (!group) throw new Error(`Tutor group "${slug}" not found`);

  const alreadyIn = (group.tutors || []).some(
    t => String(t.tutorId) === String(tutor._id)
  );
  if (alreadyIn) throw new Error(`${tutor.businessName} is already in this group.`);

  const nextOrder = Math.max(0, ...(group.tutors || []).map(t => t.order ?? 0)) + 1;
  group.tutors.push({ tutorId: tutor._id, order: nextOrder });
  await group.save();
  return group;
}

/**
 * Remove a tutor from a tutor group by phone number.
 */
export async function removeTutorFromGroup(slug, phone) {
  const SupplierProfile = (await import("../models/supplierProfile.js")).default;
  const cleanPhone = String(phone || "").replace(/\D/g, "");
  const tutor = await SupplierProfile.findOne({ phone: cleanPhone }).lean();
  if (!tutor) throw new Error(`No listing found with phone ${cleanPhone}`);

  const group = await TutorGroup.findOne({ slug: String(slug).toLowerCase().trim() });
  if (!group) throw new Error(`Tutor group "${slug}" not found`);

  group.tutors = (group.tutors || []).filter(
    t => String(t.tutorId) !== String(tutor._id)
  );
  await group.save();
  return group;
}

// ─── Chatbot: handle ZQ:TGROUP:<slug> ─────────────────────────────────────────

/**
 * Called when a visitor sends "ZQ:TGROUP:<slug>".
 * Sends a WhatsApp list of tutors in the group + "List as a Tutor" CTA.
 * Returns true if handled, false if group not found / inactive.
 */
export async function handleTutorGroupSmartLink({ from, slug, biz, saveBiz, offset = 0 }) {
  try {
    // Every active tutor belongs in the default Private Tutors group (throttled sync)
    await syncActiveTutorsToDefaultGroup().catch(() => {});
    const group = await TutorGroup.findOne({ slug: String(slug).toLowerCase().trim() }).lean();
    if (!group || !group.active) return false;

    // Track view (non-blocking)
    TutorGroup.findByIdAndUpdate(group._id, { $inc: { viewCount: 1 } }).catch(() => {});

    // Notify admin that the group link was opened - non-blocking, never breaks flow
    _notifyAdminTutorGroupOpened(group, from).catch(() => {});

    const SupplierProfile = (await import("../models/supplierProfile.js")).default;

    // Is the visitor already a registered tutor? (hide the register CTA for them)
    const cleanPhone = String(from || "").replace(/\D/g, "");
    const visitorIsTutor = !!(await SupplierProfile.findOne(
      { phone: cleanPhone, profileType: "tutor" }, { _id: 1 }
    ).lean());

    // ── Build CTA buttons (register CTA only for non-tutor visitors) + subject search
    const ctaLabel = (group.ctaText || "🧑‍🏫 List as a Tutor").slice(0, 24);
    const _ctaBtns = [{ id: `zqtg_search_${group.slug}`, title: "🔍 Search by subject" }];
    if (!visitorIsTutor) _ctaBtns.push({ id: `zqtg_register_${group.slug}`, title: ctaLabel });
    _ctaBtns.push({ id: "main_menu_back", title: "🏠 Main Menu" });   // ≤3 buttons

    const tutorIds = (group.tutors || [])
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map(t => t.tutorId);

    // ── No tutors yet ─────────────────────────────────────────────────────────
    if (!tutorIds.length) {
      await _armGroupList(from, "tutor", [], biz, saveBiz);
      await sendButtons(from, { text: `🧑‍🏫 *${group.name}*\n\nNo tutors listed yet - be the first!`, buttons: _ctaBtns });
      return true;
    }

    // ── Load active tutor profiles ────────────────────────────────────────────
    const tutors = await SupplierProfile.find(
      { _id: { $in: tutorIds }, profileType: "tutor", active: true },
      { businessName: 1, location: 1, subjects: 1, hourlyRate: 1, _id: 1 }
    ).lean();

    // Preserve admin-defined order
    const orderedTutors = tutorIds
      .map(id => tutors.find(t => String(t._id) === String(id)))
      .filter(Boolean)
      .slice(0, GROUP_LIST_MAX);

    if (!orderedTutors.length) {
      await _armGroupList(from, "tutor", [], biz, saveBiz);
      await sendButtons(from, { text: `😕 No active tutors in *${group.name}* right now.`, buttons: _ctaBtns });
      return true;
    }

    // Subject label helper (best-effort; falls back to raw id)
    let tutorSubjectLabel = (id) => id;
    try { ({ tutorSubjectLabel } = await import("./schoolPlans.js")); } catch (_) {}

    // ── NUMBERED text list (reply with a number to open a tutor) ──────────────
    const lines = orderedTutors.map((t, i) => {
      const subj = (t.subjects || []).slice(0, 2).map(tutorSubjectLabel).join(", ");
      const rate = t.hourlyRate > 0 ? `$${t.hourlyRate}/hr` : "rate on request";
      const desc = [subj, rate].filter(Boolean).join(" · ")
        || [t.location?.area, t.location?.city].filter(Boolean).join(", ");
      return `*${i + 1}.* 🧑‍🏫 ${t.businessName || "Tutor"}${desc ? `\n     ${desc}` : ""}`;
    }).join("\n\n");

    await _armGroupList(from, "tutor", orderedTutors.map(t => t._id), biz, saveBiz);

    const tagline = group.tagline || "Reply with a number to view a tutor - subjects, rates & message them directly.";
    await sendText(from,
`🧑‍🏫 *${group.name}*

${tagline}

${lines}

👉 *Reply with a number* (1-${orderedTutors.length}) to open that tutor.

${NAV_LINE}`
    );
    await sendButtons(from, { text: "Or:", buttons: _ctaBtns });
    return true;

  } catch (err) {
    console.error("[TUTOR GROUP SMART LINK ERROR]", err.message);
    return false;
  }
}

// ─── Chatbot: handle zqtg_tut_* and zqtg_register_* ───────────────────────────

/**
 * Routes tutor group list-row taps.
 *   zqtg_tut_<tutorId>       → showTutorProfile()  (pitch → flyers → brochures → card → ✉️ Enquiry)
 *   zqtg_register_<slug>     → handleTutorGroupRegFlow()
 *   zqtg_search_<slug>       → startTutorSearch()   (type-to-search the full tutor pool)
 *   zqtg_more_<slug>_<off>   → handleTutorGroupSmartLink({ offset })  (pagination)
 *
 * Wired from chatbotEngine.js:
 *   • ZQ:TGROUP:<slug> deep link  → handleTutorGroupSmartLink()  (top-level intercept)
 *   • zqtg_* list-reply taps       → this handler                 (ZQTG EARLY HANDLER)
 * plus a?.startsWith("zqtg_") in the isMetaAction whitelist so taps are treated
 * as actions, not free text.
 *
 * Returns true if handled, false if not.
 */
export async function handleTutorGroupTap({ from, action, biz, saveBiz }) {
  const actionStr = String(action || "").trim();

  // ── Route: open the (default) private-tutors list - "🧑‍🏫 Private Tutors" button
  //    on school search results / school pages. zqtg_open_default or zqtg_open_<slug>
  if (/^zqtg_open_/i.test(actionStr)) {
    const want = actionStr.replace(/^zqtg_open_/i, "").trim().toLowerCase();
    let slug = want && want !== "default" ? want : "";
    if (!slug) { const g = await getDefaultTutorGroup().catch(() => null); slug = g?.slug || ""; }
    if (slug && await handleTutorGroupSmartLink({ from, slug, biz, saveBiz })) return true;
    try { const { startTutorSearch } = await import("./tutorSearch.js"); await startTutorSearch(from, biz, saveBiz); }
    catch (_) { await sendText(from, "Type *find tutor* to search for private tutors."); }
    return true;
  }

  // ── Route: search by subject (into the full tutor type-to-search) ─────────
  if (/^zqtg_search_/i.test(actionStr)) {
    try {
      const { startTutorSearch } = await import("./tutorSearch.js");
      await startTutorSearch(from, biz, saveBiz);
      return true;
    } catch (err) {
      console.error("[TUTOR GROUP SEARCH ERROR]", err.message);
      try { await sendText(from, "❌ Could not open tutor search. Type *find tutor* to search."); } catch (_) {}
      return true;
    }
  }

  // ── Route: pagination "More tutors" (zqtg_more_<slug>_<offset>) ────────────
  if (/^zqtg_more_/i.test(actionStr)) {
    const rest = actionStr.replace(/^zqtg_more_/i, "");
    const cut  = rest.lastIndexOf("_");               // slugs never contain "_"
    const slug   = cut >= 0 ? rest.slice(0, cut) : rest;
    const offset = cut >= 0 ? (parseInt(rest.slice(cut + 1), 10) || 0) : 0;
    return handleTutorGroupSmartLink({ from, slug, biz, saveBiz, offset });
  }

  // ── Route: register CTA ───────────────────────────────────────────────────
  if (/^zqtg_register_/i.test(actionStr)) {
    const slug = actionStr.replace(/^zqtg_register_/i, "").trim();
    return handleTutorGroupRegFlow({ from, slug, biz, saveBiz });
  }

  // ── Route: tutor profile tap ──────────────────────────────────────────────
  if (/^zqtg_tut_/i.test(actionStr)) {
    try {
      const tutorId = actionStr.replace(/^zqtg_tut_/i, "").trim();
      if (!tutorId || tutorId.length !== 24) {
        console.warn(`[TUTOR GROUP TAP] Invalid tutorId from action="${action}"`);
        return false;
      }
      console.log(`[TUTOR GROUP TAP] from=${from} tutorId=${tutorId}`);

      // Notify admin that a tutor profile was tapped from a group link (non-blocking).
      // View counting + tutor-side notification are handled inside showTutorProfile,
      // so we do NOT double-increment here.
      const SupplierProfile = (await import("../models/supplierProfile.js")).default;
      SupplierProfile.findById(tutorId).lean().then((t) => {
        if (t) _notifyAdminTutorTapped(t, from).catch(() => {});
      }).catch(() => {});

      // Open the school-style tutor profile - this loads the pitch, any FLYERS
      // (images) and any BROCHURES (documents), then the profile card + Enquiry.
      const { showTutorProfile } = await import("./tutorSearch.js");
      await showTutorProfile(from, tutorId, biz, saveBiz, { source: "tutor_group" });
      return true;

    } catch (err) {
      console.error("[TUTOR GROUP TAP ERROR]", err.message, err.stack);
      try { await sendText(from, "❌ Could not load tutor profile. Please try again."); } catch (_) {}
      return true; // prevent chatbotEngine fall-through
    }
  }

  return false;
}

// ─── Chatbot: tutor self-registration from group CTA ──────────────────────────

/**
 * Called when a visitor taps "🧑‍🏫 List as a Tutor".
 * Delegates to startSupplierRegistration() - the same proven flow used by the
 * school and supplier group CTAs. The listing-type picker prominently offers
 * "🧑‍🏫 Private Tutor", so the visitor can register as a tutor in one tap.
 */
export async function handleTutorGroupRegFlow({ from, slug, biz, saveBiz }) {
  try {
    console.log(`[TUTOR GROUP REGISTER] from=${from} slug=${slug}`);

    const group = await TutorGroup.findOne({ slug: String(slug).toLowerCase().trim() }).lean();
    if (group) {
      TutorGroup.findByIdAndUpdate(group._id, { $inc: { registrationTaps: 1 } }).catch(() => {});
      _notifyAdminTutorGroupRegTap({ group, visitorPhone: from }).catch(() => {});
    }

    const { startSupplierRegistration } = await import("./supplierRegistration.js");
    await startSupplierRegistration(from, biz || null);
    return true;

  } catch (err) {
    console.error("[TUTOR GROUP REGISTER ERROR]", err.message, err.stack);
    try { await sendText(from, "❌ Something went wrong. Please type *menu* to continue."); } catch (_) {}
    return true;
  }
}

// ─── Tutor group admin notification helpers ───────────────────────────────────

/**
 * Notify admin that a tutor group link was opened.
 */
async function _notifyAdminTutorGroupOpened(group, visitorPhone) {
  try {
    if (isNavReplay()) return;   // "back" re-opened this screen - not a new visit
    if (await _adminGroupActivity("Tutor group link opened", group, visitorPhone)) return;
    const adminPhone = String(
      process.env.ZQ_ADMIN_PHONE || process.env.ADMIN_WHATSAPP_PHONE || ""
    ).replace(/\D/g, "");
    if (!adminPhone || adminPhone.length < 10) return;

    const timeStr = new Date().toLocaleString("en-GB", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
    });
    const displayPhone = _formatPhoneDisplay(visitorPhone);

    await sendText(
      adminPhone,
      `🧑‍🏫 *Tutor group link opened*\n\n` +
      `Group: *${group.name}* (${group.slug})\n` +
      `Views: ${(group.viewCount || 0) + 1}\n` +
      `Visitor: ${displayPhone}\n` +
      `Time: ${timeStr}`
    );
    console.log(`[TUTOR GROUP ADMIN] group opened - visitor ${visitorPhone} slug "${group.slug}"`);
  } catch (_) {
    // Non-critical
  }
}

/**
 * Notify admin that a visitor tapped a specific tutor inside a tutor group list.
 */
async function _notifyAdminTutorTapped(tutor, visitorPhone) {
  try {
    if (isNavReplay()) return;   // "back" re-opened this screen - not a new visit
    const adminPhone = String(
      process.env.ZQ_ADMIN_PHONE || process.env.ADMIN_WHATSAPP_PHONE || ""
    ).replace(/\D/g, "");
    if (!adminPhone || adminPhone.length < 10) return;
    if (await _isAlertPhone(adminPhone)) return;   // already alerted via the "Tutor profile viewed" activity

    const timeStr = new Date().toLocaleString("en-GB", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
    });
    const displayPhone = _formatPhoneDisplay(visitorPhone);
    const loc = tutor.location?.city ? ` · ${tutor.location.city}` : "";

    await sendText(
      adminPhone,
      `🧑‍🏫 *Tutor profile tapped from group link*\n\n` +
      `Tutor: *${tutor.businessName}*${loc}\n` +
      `Visitor: ${displayPhone}\n` +
      `Time: ${timeStr}`
    );
    console.log(`[TUTOR GROUP ADMIN] tutor tapped: "${tutor.businessName}" by ${visitorPhone}`);
  } catch (_) {
    // Non-critical
  }
}

/**
 * Notify admin when someone taps "List as a Tutor" in a tutor group.
 */
async function _notifyAdminTutorGroupRegTap({ group, visitorPhone }) {
  try {
    const adminPhone = String(
      process.env.ZQ_ADMIN_PHONE || process.env.ADMIN_WHATSAPP_PHONE || ""
    ).replace(/\D/g, "");
    if (!adminPhone || adminPhone.length < 10) return;

    const timeStr = new Date().toLocaleString("en-GB", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
    });
    const displayPhone = _formatPhoneDisplay(visitorPhone);

    await sendText(
      adminPhone,
      `🧑‍🏫 *New tutor registration tap!*\n\n` +
      `Group: *${group.name}* (${group.slug})\n` +
      `Phone: ${displayPhone}\n` +
      `Time: ${timeStr}\n\n` +
      `_This visitor tapped "List as a Tutor" and was sent into the registration flow._`
    );
    console.log(`[TUTOR GROUP ADMIN] reg tap - visitor ${visitorPhone} on "${group.slug}"`);
  } catch (_) {
    // Non-critical
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// ─── PRIVATE TUTORS BOOST ─────────────────────────────────────────────────────
//
//  • Every ACTIVE tutor is automatically in the default "Private Tutors" group
//    (models/supplierProfile.js calls ensureTutorInDefaultGroup() when a tutor
//    is activated; the whole list is also re-synced at most every 10 minutes).
//  • School searches and school group links suggest these tutors in a numbered
//    list (reply with a number → tutor profile → tutor is notified).
//
//  Which group is "the" private-tutors group:
//    1. .env ZQ_TUTOR_GROUP_SLUG (if set and found)
//    2. a tutor group whose slug/name contains "private tutor"
//    3. the oldest active tutor group
//    4. otherwise one is created: slug "private-tutors", name "Private Tutors"
// ══════════════════════════════════════════════════════════════════════════════
let _defaultTgCache = { at: 0, id: null };
export async function getDefaultTutorGroup() {
  if (_defaultTgCache.id && Date.now() - _defaultTgCache.at < 60 * 1000) {
    const g = await TutorGroup.findById(_defaultTgCache.id).lean();
    if (g) return g;
  }
  let g = null;
  const envSlug = String(process.env.ZQ_TUTOR_GROUP_SLUG || "").toLowerCase().trim();
  if (envSlug) g = await TutorGroup.findOne({ slug: envSlug }).lean();
  if (!g) g = await TutorGroup.findOne({ $or: [{ slug: /private-?tutor/i }, { name: /private\s*tutor/i }] }).sort({ createdAt: 1 }).lean();
  if (!g) g = await TutorGroup.findOne({ active: true }).sort({ createdAt: 1 }).lean();
  if (!g) {
    try {
      g = (await TutorGroup.create({ slug: "private-tutors", name: "Private Tutors", active: true, tutors: [],
        tagline: "Reply with a number to view a tutor - subjects, rates, reviews & send an enquiry." })).toObject();
      console.log("[TUTOR BOOST] created default tutor group 'private-tutors'");
    } catch (e) {
      g = await TutorGroup.findOne({ slug: "private-tutors" }).lean();
    }
  }
  if (g) _defaultTgCache = { at: Date.now(), id: g._id };
  return g;
}

/** Add one tutor (SupplierProfile id) to the default group if active and missing. */
export async function ensureTutorInDefaultGroup(tutorId) {
  try {
    const SupplierProfile = (await import("../models/supplierProfile.js")).default;
    const t = await SupplierProfile.findById(tutorId, { profileType: 1, active: 1, businessName: 1 }).lean();
    if (!t || t.profileType !== "tutor" || !t.active) return false;
    const g = await getDefaultTutorGroup();
    if (!g) return false;
    if ((g.tutors || []).some(x => String(x.tutorId) === String(t._id))) return false;
    const nextOrder = Math.max(0, ...(g.tutors || []).map(x => x.order ?? 0)) + 1;
    const r = await TutorGroup.updateOne(
      { _id: g._id, "tutors.tutorId": { $ne: t._id } },
      { $push: { tutors: { tutorId: t._id, order: nextOrder } } }
    );
    if (r.modifiedCount) console.log(`[TUTOR BOOST] added "${t.businessName}" to tutor group "${g.slug}"`);
    return !!r.modifiedCount;
  } catch (e) {
    console.warn("[TUTOR BOOST] ensureTutorInDefaultGroup:", e.message);
    return false;
  }
}

/** Put every active tutor into the default group (throttled: once per 10 minutes). */
let _lastTutorSync = 0;
export async function syncActiveTutorsToDefaultGroup({ force = false } = {}) {
  if (!force && Date.now() - _lastTutorSync < 10 * 60 * 1000) return 0;
  _lastTutorSync = Date.now();
  try {
    const SupplierProfile = (await import("../models/supplierProfile.js")).default;
    const g = await getDefaultTutorGroup();
    if (!g) return 0;
    const have = new Set((g.tutors || []).map(x => String(x.tutorId)));
    const active = await SupplierProfile.find({ profileType: "tutor", active: true }, { _id: 1 })
      .sort({ tierRank: -1, rating: -1, createdAt: 1 }).lean();
    const missing = active.filter(t => !have.has(String(t._id)));
    if (!missing.length) return 0;
    let order = Math.max(0, ...(g.tutors || []).map(x => x.order ?? 0));
    await TutorGroup.updateOne({ _id: g._id },
      { $push: { tutors: { $each: missing.map(t => ({ tutorId: t._id, order: ++order })) } } });
    console.log(`[TUTOR BOOST] synced ${missing.length} active tutor(s) into "${g.slug}"`);
    return missing.length;
  } catch (e) {
    console.warn("[TUTOR BOOST] sync:", e.message);
    return 0;
  }
}

/**
 * Tutors to suggest next to schools: active tutors from the default group
 * (admin order), tutors in the parent's city first.
 * @returns {{ group, tutors: Array, total: number, link: string }}
 */
export async function getTutorSuggestions({ city = "", limit = 10 } = {}) {
  await syncActiveTutorsToDefaultGroup().catch(() => {});
  const g = await getDefaultTutorGroup().catch(() => null);
  if (!g) return { group: null, tutors: [], total: 0, link: "" };
  const SupplierProfile = (await import("../models/supplierProfile.js")).default;
  const ids = (g.tutors || []).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(x => x.tutorId);
  if (!ids.length) return { group: g, tutors: [], total: 0, link: buildTutorGroupDeepLink(g.slug) };
  const rows = await SupplierProfile.find(
    { _id: { $in: ids }, profileType: "tutor", active: true },
    { businessName: 1, location: 1, subjects: 1, hourlyRate: 1, rateOnRequest: 1, rating: 1, reviewCount: 1, teachingModes: 1, teachingMode: 1 }
  ).lean();
  let ordered = ids.map(id => rows.find(r => String(r._id) === String(id))).filter(Boolean);
  const c = String(city || "").toLowerCase().trim();
  if (c) {
    const isOnline = t => (t.teachingModes || []).some(m => m === "online" || m === "whatsapp") || ["online", "both"].includes(t.teachingMode);
    const local  = ordered.filter(t => String(t.location?.city || "").toLowerCase() === c);
    const online = ordered.filter(t => !local.includes(t) && isOnline(t));
    const rest   = ordered.filter(t => !local.includes(t) && !online.includes(t));
    ordered = [...local, ...online, ...rest];
  }
  return { group: g, tutors: ordered.slice(0, limit), total: ordered.length, link: buildTutorGroupDeepLink(g.slug) };
}

/** One numbered line for a tutor in a list. */
export async function tutorListLine(t, n) {
  let label = (id) => id;
  try { ({ tutorSubjectLabel: label } = await import("./schoolPlans.js")); } catch (_) {}
  const subj = (t.subjects || []).slice(0, 2).map(label).join(", ");
  const rate = (!t.rateOnRequest && t.hourlyRate > 0) ? `$${t.hourlyRate}/hr` : "rate on request";
  const stars = (t.reviewCount || 0) > 0 ? ` · ⭐ ${Number(t.rating || 0).toFixed(1)}` : "";
  const where = t.location?.city ? ` · ${t.location.city}` : "";
  return `*${n}.* 🧑‍🏫 ${t.businessName || "Tutor"}\n     ${[subj, rate].filter(Boolean).join(" · ")}${stars}${where}`;
}

// ── Admin alerts for group links (Live Activity + admin WhatsApp numbers) ─────
async function _isAlertPhone(p) {
  try { const { isAdminAlertPhone } = await import("./adminActivity.js"); return isAdminAlertPhone(p); }
  catch (_) { return false; }
}
/**
 * Raise a "view" activity for a group link open. Returns true when the legacy
 * ZQ_ADMIN_PHONE is one of the alert numbers (so the old message is skipped -
 * no double alerts); false when the legacy message should still go out.
 */
async function _adminGroupActivity(title, group, visitorPhone) {
  try {
    const { adminActivity } = await import("./adminActivity.js");
    adminActivity({
      type: "view", kind: "group_open", phone: visitorPhone,
      title: `${title}: ${group.name}`,
      detail: `${group.slug} · ${(group.viewCount || 0) + 1} opens`,
      subject: `group:${group.slug}`, link: "/zq-admin/activity?type=view"
    }).catch(() => {});
    const legacy = String(process.env.ZQ_ADMIN_PHONE || process.env.ADMIN_WHATSAPP_PHONE || "").replace(/\D/g, "");
    return !legacy || legacy.length < 10 || await _isAlertPhone(legacy);
  } catch (_) { return false; }
}

