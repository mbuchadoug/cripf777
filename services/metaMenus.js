//metaMenus
import { ACTIONS } from "./actions.js";
import { sendList, sendText, sendButtons } from "./metaSender.js";
import { SUBSCRIPTION_PLANS } from "./subscriptionPlans.js";
import { PACKAGES } from "./packages.js";
import { canAccessSection } from "./roleGuard.js";
import UserRole from "../models/userRole.js";
import { normalizePhone } from "./phone.js";
import { searchOff as _zqSearchOff } from "./zqConcierge.js";

// Seller search is off by default (ZQ_SELLER_SEARCH=on brings it back): menus offer
// requests (quote / booking) + "Ask ZimQuote" instead of "Find, Buy & Hire".
const _findOrAsk = () => _zqSearchOff()
  ? { id: "zqc_ask",       title: "💬 Ask ZimQuote",     description: "Questions? Chat to our team" }
  : { id: "find_supplier", title: "🔍 Find, Buy & Hire" };

function isSupplierRegistrationComplete(supplier) {
  if (!supplier) return false;

  const isService = supplier.profileType === "service";

  if (isService) {
    return Boolean(
      supplier.businessName &&
      supplier.location?.city &&
      supplier.location?.area &&
      Array.isArray(supplier.categories) && supplier.categories.length > 0 &&
      Array.isArray(supplier.products) && supplier.products.length > 0 &&
      typeof supplier.minOrder === "number"
    );
  }

  return Boolean(
    supplier.businessName &&
    supplier.location?.city &&
    supplier.location?.area &&
    Array.isArray(supplier.categories) && supplier.categories.length > 0 &&
    Array.isArray(supplier.products) && supplier.products.length > 0 &&
    supplier.delivery &&
    typeof supplier.delivery.available === "boolean" &&
    typeof supplier.minOrder === "number"
  );
}

// ─── Role-based menu filter ───────────────────────────────────────────────────

async function filterMenuByRole({ from, biz, items }) {
  let phone = normalizePhone(from);
  if (phone.startsWith("0")) phone = "263" + phone.slice(1);

  if (!biz) {
    // No biz in session - but still check if this phone has a role (e.g. supplier with stale session)
    const _fallbackUser = await UserRole.findOne({ phone, pending: false }).sort({ updatedAt: -1 }).lean();
    if (_fallbackUser) {
      const _fbRole = _fallbackUser.role;
      return items.filter(item => {
        if (!item.section) return true;
        if (item.section === "owner_only") return _fbRole === "owner";
        if (item.section === "biz_tools") return true;
        if (_fbRole === "owner") return true;
        return canAccessSection(_fbRole, item.section);
      });
    }
    // Truly no biz and no role: hide all sectioned items
    return items.filter(item => !item.section);
  }

  // Look up by biz._id first; fall back to phone-only (handles UserRole businessId mismatch)
  let user = await UserRole.findOne({ businessId: biz._id, phone, pending: false });
  if (!user) {
    user = await UserRole.findOne({ phone, pending: false });
  }

  const role = user?.role || null;

  return items.filter(item => {
    if (!item.section) return true;

    // owner_only items: only owners see My Store / account management
    if (item.section === "owner_only") return role === "owner";

    // biz_tools: any assigned staff member sees Business Tools
    if (item.section === "biz_tools") return role !== null;

    // All other sections: use roleMatrix
    if (role === "owner") return true;
    if (!role) return canAccessSection("clerk", item.section);
    return canAccessSection(role, item.section);
  });
}

// ─── Branch picker helper ─────────────────────────────────────────────────────
// Used by many menus to let the owner pick a branch before a flow

export async function sendBranchPickerMenu(to, {
  title,
  actionPrefix,
  includeAll = false,
  allLabel = "🌍 All Branches"
}) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const Branch = (await import("../models/branch.js")).default;

  const biz = await getBizForPhone(to);
  if (!biz) {
    const { sendMainMenu } = await import("./metaMenus.js");
    return sendMainMenu(to);
  }

 const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
const { branches } = await ensureDefaultBranch(biz._id);

// no more "Add a branch first" hard-fail

  const items = branches.map(b => ({
    id: `${actionPrefix}${b._id}`,
    title: `🏬 ${b.name}`
  }));

  if (includeAll) {
    items.unshift({ id: `${actionPrefix}all`, title: allLabel });
  }

  items.push({ id: ACTIONS.BACK, title: "⬅ Back" });

  return sendList(to, title, items);
}

/* =============================================================================
   MAIN MENU
============================================================================= */
export async function sendMainMenu(to) {
  const phone = to.replace(/\D+/g, "");

  // Load models fresh every time - no module-level caching issues
  const Business       = (await import("../models/business.js")).default;
  const UserSession    = (await import("../models/userSession.js")).default;
  const UserRole       = (await import("../models/userRole.js")).default;
  const SupplierProfile = (await import("../models/supplierProfile.js")).default;
  const SchoolProfile  = (await import("../models/schoolProfile.js")).default;

  const MENU_MSG = "👋 *Welcome to ZimQuote!*\nZimbabwe's marketplace for products & services.\n\n💡 Type *menu* anytime to come back here, *back* to go back, *help* for help.";

  // Main menu = the root: forget the "back" trail (services/navigation.js)
  try { const { resetNav } = await import("./navigation.js"); await resetNav(to); } catch (_) {}

  // ── Step 1: Resolve business for this phone ──────────────────────────────
  // Priority: real (non-pending) biz from UserRole > session > pending_supplier_ biz
  // A phone may have multiple UserRoles: one on a pending_supplier_ biz (as owner from
  // registration) and one on a real biz (as clerk/manager assigned by admin).
  // Always prefer the real biz.
  let biz = null;

  // First: scan ALL UserRoles for this phone and prefer a real (non-pending) biz
  const allRoles = await UserRole.find({ phone, pending: false }).sort({ updatedAt: -1 }).lean();
  let preferredRoleDoc = null;
  for (const r of allRoles) {
    const candidate = await Business.findById(r.businessId).lean();
    if (candidate && !candidate.name?.startsWith("pending_supplier_")) {
      preferredRoleDoc = r;
      biz = await Business.findById(r.businessId); // full doc (not lean) for session ops
      break;
    }
  }
  // If no real biz found via role, fall back to session
  if (!biz) {
    const session = await UserSession.findOne({ phone }).lean();
    if (session?.activeBusinessId) {
      biz = await Business.findById(session.activeBusinessId);
    }
  }
  // If still no biz, take whatever role exists (pending_supplier_ or nothing)
  if (!biz && allRoles.length > 0) {
    biz = await Business.findById(allRoles[0].businessId);
  }
  // Update session to point to the best biz we found
  if (biz) {
    await UserSession.findOneAndUpdate(
      { phone }, { $set: { phone, activeBusinessId: biz._id } }, { upsert: true }
    );
  }

  // ── Step 2: Load supplier and school profiles ─────────────────────────────
  const supplier = await SupplierProfile.findOne({ phone });
  const school   = await SchoolProfile.findOne({ phone });

  // ── Step 3: If no biz yet, try supplier.businessId ───────────────────────
  if (!biz && supplier?.businessId) {
    biz = await Business.findById(supplier.businessId);
    if (biz) {
      await UserSession.findOneAndUpdate(
        { phone }, { $set: { phone, activeBusinessId: biz._id } }, { upsert: true }
      );
    }
  }

  // ── Step 4: Repair missing UserRole for active suppliers ─────────────────
  if (supplier?.active && biz) {
    const hasRole = await UserRole.findOne({ phone, businessId: biz._id, pending: false }).lean();
    if (!hasRole) {
      await UserRole.findOneAndUpdate(
        { phone, businessId: biz._id },
        { $setOnInsert: { phone, businessId: biz._id, role: "owner", pending: false } },
        { upsert: true }
      );
      console.log("[sendMainMenu] Auto-created owner UserRole for", phone);
    }
  }

  // ── Step 5: Determine role - use the role on the resolved biz ───────────
  let staffRole = null;
  if (biz) {
    staffRole = await UserRole.findOne({ businessId: biz._id, phone, pending: false }).lean();
  }
  // If no role on this specific biz, check if preferredRoleDoc was already found in Step 1
  if (!staffRole && preferredRoleDoc) {
    staffRole = preferredRoleDoc;
  }
  if (!staffRole) {
    staffRole = await UserRole.findOne({ phone, pending: false }).sort({ updatedAt: -1 }).lean();
  }
  const hasStaffRole   = !!staffRole;
  const isOwner        = staffRole?.role === "owner";
  const isTrial        = biz?.package === "trial";
  const isRealBiz      = biz && !biz.name?.startsWith("pending_supplier_");
  const isPendingBiz   = biz && biz.name?.startsWith("pending_supplier_");

  console.log("[sendMainMenu]", phone, {
    hasBiz: !!biz, bizName: biz?.name, hasSupplier: !!supplier,
    supplierActive: supplier?.active, hasRole: hasStaffRole, role: staffRole?.role
  });

  // ── Case 0: School admin ──────────────────────────────────────────────────
  if (school) {
    const { sendSchoolAccountMenu: _sm } = await import("./metaMenus.js");
    return _sm(to, school);
  }

  // ── Case 0b: Biker / rider → their own Rider Menu ────────────────────────
  // (The Rider Menu has a "More (ZimQuote)" row for shopping / business tools.)
  const _biker = supplier?.profileType === "biker"
    ? supplier
    : await SupplierProfile.findOne({ phone, profileType: "biker" }).lean().catch(() => null);
  if (_biker) {
    const { sendRiderMenu } = await import("./bikerDispatch.js");
    const _shown = await sendRiderMenu(to, typeof _biker.toObject === "function" ? _biker.toObject() : _biker, biz).catch(e => {
      console.error("[sendMainMenu] rider menu failed:", e.message); return false;
    });
    if (_shown) return;
  }

  // ── Case 1: Active paid supplier ─────────────────────────────────────────
  if (supplier?.active) {
    // Registered business with tools (not on trial) → business HOME menu, so
    // Sales / Payments / Reports are one tap from "hi". Marketplace options
    // live inside the "Marketplace" row of that menu.
    if (!isTrial && biz) {
      return sendBusinessHomeMenu(to, biz, { isOwner: true });
    }
    // Trial supplier (no invoicing tools yet) → keep marketplace-first menu.
    return sendList(to, MENU_MSG + (supplier.trialActive ? "\n\n🔒 Your customers' numbers are hidden - tap *Activate Plan* to see them." : ""), [
      ...(supplier.trialActive ? [{ id: `stl_pkg_${supplier._id}`, title: "🔓 Activate Plan", description: "$10/month or $80/year · see your customers" }] : []),
      { id: "zqa_home",            title: "⚡ Book a Service",  description: "Biker · Truck · Plumber · Electrician · Groceries" },
      { id: "sup_request_sellers", title: "📝 Request a Quote", description: "Any product or service - we get you prices" },
      { id: "grc_home",            title: "🛒 Buy Groceries" },
      { id: "find_school",         title: "🎓 Schools & Tutors" },
      { id: "my_orders",           title: "📋 My Orders" },
      { id: "my_supplier_account", title: "🏪 My Store" },
      _findOrAsk()
    ]);
  }

  // ── Case 2: Inactive/unpaid supplier ─────────────────────────────────────
  if (supplier && !supplier.active) {
    return sendList(to, MENU_MSG + "\n\n⚠️ Your listing is currently inactive - activate it to appear in search and receive customer enquiries.", [
      ...(hasStaffRole && isRealBiz ? [{ id: "biz_tools_menu", title: "📊 Business Tools" }] : []),
      { id: "zqa_home",            title: "⚡ Book a Service",  description: "Biker · Truck · Plumber · Electrician · Groceries" },
      { id: "sup_request_sellers", title: "📝 Request a Quote", description: "Any product or service - we get you prices" },
      { id: "grc_home",            title: "🛒 Buy Groceries" },
      { id: "find_school",         title: "🎓 Schools & Tutors" },
      { id: "my_orders",           title: "📋 My Orders" },
      { id: "my_supplier_account", title: "🏪 My Store" },
      { id: "sup_upgrade_plan",    title: "💳 Activate Listing" },
      _findOrAsk()
    ]);
  }

  // ── Case 3: Staff member (clerk/manager/owner) with a real business ───────
  if (hasStaffRole && isRealBiz) {
    // Business HOME menu - tools first, marketplace tucked into one row.
    return sendBusinessHomeMenu(to, biz, { isOwner });
  }

  // ── Case 4: Has a biz but it's a pending registration OR has no staff role
  //    → show List My Business so they can complete/start registration ────────
  // ── Case 5: Brand new user - no biz, no supplier, no role ─────────────────
  return sendList(to, MENU_MSG, [
    { id: "zqa_home",            title: "⚡ Book a Service",  description: "Biker · Truck · Plumber · Electrician · Groceries" },
    { id: "sup_request_sellers", title: "📝 Request a Quote", description: "Any product or service - we get you prices" },
    { id: "grc_home",            title: "🛒 Buy Groceries" },
    { id: "find_school",         title: "🎓 Schools & Tutors" },
    { id: "my_orders",           title: "📋 My Orders" },
    { id: "register_supplier",   title: "🏪 List My Business", description: "Shops, trades, services, bikers & trucks" },
    _findOrAsk()
  ]);
}


/* =============================================================================
   BUSINESS TOOLS MENU (for suppliers accessing invoicing features)
============================================================================= */
export async function sendBusinessToolsMenu(to, biz) {
  const pkg = biz?.package || "trial";
  const PAID = ["bronze", "silver", "gold", "enterprise"];
  const isPaid = PAID.includes(pkg);

  const items = [
    { id: ACTIONS.SALES_MENU,    title: "🧾 Sales" },
    { id: ACTIONS.PAYMENTS_MENU, title: "💰 Payments" },
    { id: ACTIONS.CLIENTS_MENU,  title: "👥 Clients" },
    { id: ACTIONS.PRODUCTS_MENU, title: "📦 Products & Services" },
    { id: "stock_menu",          title: "📊 Stock Control" },
    { id: ACTIONS.REPORTS_MENU,  title: "📈 Reports" },
    // Branches & Users - only show for silver+ (multi-branch packages)
    ...(isPaid && ["silver", "gold", "enterprise"].includes(pkg)
      ? [
          { id: ACTIONS.BRANCHES_MENU, title: "🏬 Branches", section: "branches" },
          { id: ACTIONS.USERS_MENU,    title: "👥 Users",    section: "users" }
        ]
      : []),
    { id: ACTIONS.SETTINGS_MENU,   title: "⚙ Settings"         },
    { id: "recurring_billing_menu", title: "🏠 Recurring Billing" },
    { id: ACTIONS.BACK,             title: "⬅ Back"              }
  ];

  let filtered = await filterMenuByRole({ from: to, biz, items });

  // WhatsApp interactive lists are capped at 10 rows. Adding Stock Control can
  // push multi-branch packages (which also show Branches + Users) to 11 rows,
  // and Meta rejects an 11-row list. When that happens, fold Branches + Users
  // into a single "Branches & Users" row that opens a small submenu - nothing
  // is lost and the list fits.
  if (filtered.length > 10) {
    const bIdx = filtered.findIndex(i => i.id === ACTIONS.BRANCHES_MENU);
    const hasUsers = filtered.some(i => i.id === ACTIONS.USERS_MENU);
    if (bIdx !== -1 && hasUsers) {
      filtered = filtered.filter(i => i.id !== ACTIONS.BRANCHES_MENU && i.id !== ACTIONS.USERS_MENU);
      filtered.splice(bIdx, 0, { id: "branches_users_menu", title: "🏬 Branches & Users" });
    }
  }

  return sendList(to, "📊 *Business Tools*", filtered);
}

/* =============================================================================
   BUSINESS HOME MENU  (shown on "hi" once a business is registered)
   ---------------------------------------------------------------------------
   Clients complained that reaching daily tools took too many steps:
   old flow was  hi → Business Tools → Sales.  This makes the business tools
   THE main menu, so Sales / Payments / Reports are one tap from "hi". The
   marketplace options (Request Sellers, Browse & Shop, My Orders, Find a
   School, My Store) are tucked into a single "Marketplace" row so nothing is
   lost. Only registered businesses see this - new/unpaid users keep the
   original marketplace-first menu (see sendMainMenu).
============================================================================= */
export async function sendBusinessHomeMenu(to, biz, { isOwner = false } = {}) {
  const pkg = biz?.package || "trial";
  const isMultiBranch = ["silver", "gold", "enterprise"].includes(pkg);

  const items = [
    { id: ACTIONS.SALES_MENU,       title: "🧾 Sales" },
    { id: ACTIONS.PAYMENTS_MENU,    title: "💰 Payments" },
    { id: ACTIONS.CLIENTS_MENU,     title: "👥 Clients" },
    { id: ACTIONS.PRODUCTS_MENU,    title: "📦 Products & Services" },
    { id: "stock_menu",             title: "📊 Stock Control" },
    { id: ACTIONS.REPORTS_MENU,     title: "📈 Reports" },
    { id: "recurring_billing_menu", title: "🏠 Recurring Billing" },
    { id: ACTIONS.SETTINGS_MENU,    title: "⚙ Settings" },
    ...(isMultiBranch
      ? [
          { id: ACTIONS.BRANCHES_MENU, title: "🏬 Branches", section: "branches" },
          { id: ACTIONS.USERS_MENU,    title: "👥 Users",    section: "users" }
        ]
      : []),
    { id: "marketplace_menu",       title: "🛍️ Marketplace" }
  ];

  let filtered = await filterMenuByRole({ from: to, biz, items });

  // ── Silent seller trial (services/sellerTrial.js): "🔓 Activate Plan" on top ──
  let _trialSp = null;
  try {
    const { trialSellerForPhone } = await import("./sellerTrial.js");
    _trialSp = await trialSellerForPhone(to);
  } catch (_) {}
  if (_trialSp) filtered.unshift({ id: `stl_pkg_${_trialSp._id}`, title: "🔓 Activate Plan", description: "$10/month or $80/year · see your customers" });

  // ── Always show "⚡ Book a Service" (ZimQuote Assured: biker, plumber,
  //    electrician, groceries for family - services/assuredDesk.js) above Marketplace ──
  // Injected AFTER role filtering so it is never dropped, regardless of role.
  if (!filtered.some(i => i.id === "zqa_home")) {
    const _mpIdx = filtered.findIndex(i => i.id === "marketplace_menu");
    const _riderRow = { id: "zqa_home", title: "⚡ Book a Service", description: "Biker · Truck · Plumber · Electrician · Groceries" };
    if (_mpIdx >= 0) filtered.splice(_mpIdx, 0, _riderRow);
    else filtered.push(_riderRow);
  }
  // (Business Email is no longer on the home menu - it stays in My Store → 📧 Business Email.)

  // WhatsApp interactive lists are capped at 10 rows. Same fold pattern as
  // Business Tools: collapse Branches + Users into one row when we overflow.
  if (filtered.length > 10) {
    const bIdx = filtered.findIndex(i => i.id === ACTIONS.BRANCHES_MENU);
    const hasUsers = filtered.some(i => i.id === ACTIONS.USERS_MENU);
    if (bIdx !== -1 && hasUsers) {
      filtered = filtered.filter(i => i.id !== ACTIONS.BRANCHES_MENU && i.id !== ACTIONS.USERS_MENU);
      filtered.splice(bIdx, 0, { id: "branches_users_menu", title: "🏬 Branches & Users" });
    }
  }
  // Hard safety: never send more than 10 rows, but always keep Book a Service + Marketplace.
  if (filtered.length > 10) {
    const mp = filtered.find(i => i.id === "marketplace_menu");
    const rr = filtered.find(i => i.id === "zqa_home");
    const ml = filtered.find(i => i.id === "mail_menu");
    filtered = filtered.filter(i => i.id !== "marketplace_menu" && i.id !== "zqa_home" && i.id !== "mail_menu").slice(0, 7);
    if (rr) filtered.push(rr);
    if (ml) filtered.push(ml);
    if (mp) filtered.push(mp);
  }

  // ── 🛠 Job Cards (services/jobCards.js): own row when it fits; a full menu
  //    folds ⚙ Settings + 🛠 Job Cards into one "Settings & Job Cards" row.
  //    If the 10-row cut above already dropped ⚙ Settings (multi-branch owners),
  //    that row brings Settings + Branches & Users back too.
  if (!filtered.some(i => i.id === "jc_home" || i.id === "jc_more")) {
    const _jcRow = { id: "jc_home", title: "🛠 Job Cards", description: "Report what needs fixing · track it" };
    const _moreRow = { id: "jc_more", title: "⚙ Settings & Job Cards", description: "Settings · branches · report & track what needs fixing" };
    const _setIdx = filtered.findIndex(i => i.id === ACTIONS.SETTINGS_MENU);
    const _bookIdx = filtered.findIndex(i => i.id === "zqa_home");
    if (_setIdx >= 0 && filtered.length < 10) filtered.splice(_setIdx, 0, _jcRow);
    else if (_setIdx >= 0) filtered.splice(_setIdx, 1, _moreRow);
    else if (filtered.length < 10) filtered.splice(_bookIdx >= 0 ? _bookIdx : filtered.length, 0, _moreRow);
    else { const _cut = Math.max(0, (_bookIdx >= 0 ? _bookIdx : filtered.length) - 1); filtered.splice(_cut, 1, _moreRow); }
  }

  const name = biz?.name && !biz.name.startsWith("pending_supplier_") ? biz.name : "Your Business";
  return sendList(to, `👋 *${name}*\nWhat would you like to do?${_trialSp ? "\n🔒 Customer numbers hidden - tap *Activate Plan* to see them." : ""}`, filtered);
}

/* =============================================================================
   MARKETPLACE MENU  (the ZimQuote marketplace options, moved off the home menu)
============================================================================= */
export async function sendMarketplaceMenu(to, biz, { isOwner = false } = {}) {
  const items = [
    { id: "sup_request_sellers", title: "📝 Request a Quote", description: "Any product or service - we get you prices" },
    { id: "zqa_home", title: "⚡ Book a Service", description: "Biker · Truck · Plumber · Electrician · Groceries" },
    _findOrAsk(),
    { id: "grc_home",            title: "🛒 Groceries", description: "Hampers & cart · Harare delivery · EcoCash or card" },
    { id: "my_orders",           title: "📋 My Orders" },
    { id: "find_school",         title: "🎓 Schools & Tutors" },
    ...(isOwner ? [{ id: "my_supplier_account", title: "🏪 My Store" }] : []),
    { id: "main_menu_back",      title: "⬅ Back" }
  ];
  return sendList(to, "🛍️ *ZimQuote Marketplace*", items);
}
/* =============================================================================
   SALES MENU
============================================================================= */
export async function sendSalesMenu(to) {
  // Sections + one-line hints so it's clear which document to use.
  // Cash-first: most Zimbabwean businesses sell for cash, so New Receipt leads.
  return sendList(to, {
    text: "🧾 *Sales* - what do you want to record?\n\nEach one opens a quick form, shows you a preview, and only saves when you tap ✅ Save.",
    buttonLabel: "Choose",
    sections: [
      { title: "Record", rows: [
        { id: ACTIONS.NEW_RECEIPT, title: "🧾 New Receipt", description: "Cash sale - the customer paid now" },
        { id: ACTIONS.NEW_INVOICE, title: "📄 New Invoice", description: "The customer pays later" },
        { id: ACTIONS.NEW_QUOTE, title: "📋 New Quotation", description: "A price offer - nothing owed yet" },
        { id: "form_repeat", title: "🔁 Repeat Last Sale", description: "Same customer & items, today's date" },
        { id: ACTIONS.RECORD_EXPENSE, title: "💸 Record Expense", description: "Money spent - fuel, rent, stock, salaries" }
      ] },
      { title: "View", rows: [
        { id: ACTIONS.VIEW_RECEIPTS, title: "📄 View Receipts" },
        { id: ACTIONS.VIEW_INVOICES, title: "📄 View Invoices" },
        { id: ACTIONS.VIEW_QUOTES, title: "📄 View Quotations" },
        { id: ACTIONS.BACK, title: "⬅ Back" }
      ] }
    ]
  });
}

/* =============================================================================
   CLIENTS MENU
============================================================================= */
export async function sendClientsMenu(to) {
  return sendList(to, "👥 Clients", [
    { id: ACTIONS.ADD_CLIENT, title: "➕ Add Client" },
    { id: ACTIONS.VIEW_CLIENTS, title: "📋 View Clients" },
    { id: ACTIONS.CLIENT_STATEMENT, title: "📄 Client Statement" },
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   PAYMENTS MENU
============================================================================= */
export async function sendPaymentsMenu(to) {
  return sendList(to, "💰 Payments", [
    { id: ACTIONS.PAYMENT_IN, title: "💵 Record payment (IN)" },
    { id: ACTIONS.PAYMENT_OUT, title: "💸 Record expense (OUT)" },
    { id: ACTIONS.BULK_EXPENSE_MODE, title: "📋 Bulk add expenses" },
    { id: ACTIONS.CASH_BALANCE_MENU, title: "💰 Cash Management" },
    { id: ACTIONS.VIEW_EXPENSE_RECEIPTS, title: "🧾 View expense receipts" },
    { id: ACTIONS.VIEW_PAYMENT_HISTORY, title: "📜 View payment history" },
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   CASH BALANCE MENU
============================================================================= */
export async function sendCashBalanceMenu(to) {
  return sendList(to, "💰 Cash Management", [
    { id: ACTIONS.VIEW_CASH_BALANCE,   title: "💵 View cash balance"      },
    { id: ACTIONS.SET_OPENING_BALANCE, title: "📝 Set opening balance"     },
    { id: ACTIONS.RECORD_PAYOUT,       title: "💸 Record payout/drawing"   },
    { id: ACTIONS.RECORD_HANDOVER,     title: "🔄 Shift cash handover"     },
    { id: ACTIONS.BACK,                title: "⬅ Back"                    }
  ]);
}

/* =============================================================================
   BUSINESS MENU
============================================================================= */
export async function sendBusinessMenu(to) {
  const biz = await (await import("./bizHelpers.js")).getBizForPhone(to);

  const items = [
    { id: ACTIONS.BUSINESS_PROFILE, title: "🏢 Business Profile", section: "users" },
    { id: ACTIONS.USERS_MENU, title: "👥 Users", section: "users" },
    { id: ACTIONS.BRANCHES_MENU, title: "🏬 Branches", section: "branches" },
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ];

  const filtered = await filterMenuByRole({ from: to, biz, items });
  return sendList(to, "🏢 Business & Users", filtered);
}

/* =============================================================================
   SETTINGS MENU
============================================================================= */
export async function sendSettingsMenu(from) {
  const biz = await (await import("./bizHelpers.js")).getBizForPhone(from);

  const items = [
    { id: ACTIONS.SETTINGS_CURRENCY, title: "💱 Currency", section: "settings" },
    { id: ACTIONS.SETTINGS_TERMS, title: "📅 Payment terms", section: "settings" },
    { id: ACTIONS.SETTINGS_INV_PREFIX, title: "🧾 Invoice prefix", section: "settings" },
    { id: ACTIONS.SETTINGS_QT_PREFIX, title: "📄 Quote prefix", section: "settings" },
    { id: ACTIONS.SETTINGS_RCPT_PREFIX, title: "🧾 Receipt prefix", section: "settings" },
    { id: ACTIONS.SETTINGS_LOGO, title: "🖼️ Business logo", section: "settings" },
    { id: ACTIONS.SETTINGS_ADDRESS, title: "📍 Business address", section: "settings" },
    { id: ACTIONS.SETTINGS_CLIENTS, title: "👥 View clients", section: "settings" },
    { id: ACTIONS.SETTINGS_BRANCHES, title: "🏬 Branches", section: "branches" }
  ];

  const filtered = await filterMenuByRole({ from, biz, items });
  return sendList(from, "⚙️ Settings", filtered);
}

/* =============================================================================
   INVOICE CONFIRM MENU
============================================================================= */
export async function sendInvoiceConfirmMenu(to, summaryText) {
  return sendList(to, summaryText, [
    { id: "inv_add_item", title: "➕ Add another item" },
    { id: "inv_generate_pdf", title: "📄Save & Generate PDF" },
    { id: "inv_set_discount", title: "💸 Set discount %" },
    { id: "inv_set_vat", title: "🧾 Set VAT %" },
    { id: "inv_cancel", title: "❌ Cancel" }
  ]);
}

/* =============================================================================
   REPORTS MENU  - 2 reports only: Detailed Ledger + Clerk Statement
   Date filter is embedded in the menu list - one tap picks report + period.
   Admin: sees all clerks. Clerk/manager: sees only own statement.
============================================================================= */
export async function sendReportsMenu(to, isGold = false, isSilver = false) {
  const biz = await (await import("./bizHelpers.js")).getBizForPhone(to);
  if (!biz) return sendMainMenu(to);

  const phone      = to.replace(/\D+/g, "");
  const normalized = phone.startsWith("0") ? "263" + phone.slice(1) : phone;
  const caller     = await UserRole.findOne({ phone: normalized, pending: false });

  // Clerk / manager: sees Detailed Ledger (branch-scoped) + My Statement only
  if (caller?.role === "clerk" || caller?.role === "manager") {
    return sendList(to, "📈 Reports - pick report & period:", [
      { id: "rpt_ledger_today",   title: "📋 Ledger · Today"        },
      { id: "rpt_ledger_week",    title: "📋 Ledger · This Week"    },
      { id: "rpt_ledger_month",   title: "📋 Ledger · This Month"   },
      { id: "rpt_ledger_custom",  title: "📋 Ledger · Custom Range" },
      { id: "rpt_ledger_alltime", title: "📋 Ledger · All Time"     },
      { id: "rpt_self_today",     title: "👤 My Stmt · Today"       },
      { id: "rpt_self_week",      title: "👤 My Stmt · This Week"   },
      { id: "rpt_self_month",     title: "👤 My Stmt · This Month"  },
      { id: "rpt_self_custom",    title: "👤 My Stmt · Custom Range"},
      { id: "rpt_self_alltime",   title: "👤 My Stmt · All Time"    }
    ]);
  }

  // Owner / admin: sees both reports + full clerk picker on clerk statement
  // Ledger and Clerk each have 5 periods (today/week/month/custom/alltime) = 10 items exactly.
  return sendList(to, "📈 Reports - pick report & period:", [
    { id: "rpt_ledger_today",   title: "📋 Ledger · Today"        },
    { id: "rpt_ledger_week",    title: "📋 Ledger · This Week"    },
    { id: "rpt_ledger_month",   title: "📋 Ledger · This Month"   },
    { id: "rpt_ledger_custom",  title: "📋 Ledger · Custom Range" },
    { id: "rpt_ledger_alltime", title: "📋 Ledger · All Time"     },
    { id: "rpt_clerk_today",    title: "👤 Clerk · Today"         },
    { id: "rpt_clerk_week",     title: "👤 Clerk · This Week"     },
    { id: "rpt_clerk_month",    title: "👤 Clerk · This Month"    },
    { id: "rpt_clerk_custom",   title: "👤 Clerk · Custom Range"  },
    { id: "rpt_clerk_alltime",  title: "👤 Clerk · All Time"      }
  ]);
}

// Kept for backwards-compat (overall_reports action in switch still calls this)
export async function sendOverallReportsMenu(to, isGold = false, isSilver = false) {
  return sendReportsMenu(to, isGold, isSilver);
}

// Branch-scoped variant - identical list; branchId already in sessionData
export async function sendBranchReportsMenu(to, isGold = false, isSilver = false) {
  return sendList(to, "🏢 Branch Reports - pick report & period:", [
    { id: "rpt_ledger_today",   title: "📋 Ledger · Today"        },
    { id: "rpt_ledger_week",    title: "📋 Ledger · This Week"    },
    { id: "rpt_ledger_month",   title: "📋 Ledger · This Month"   },
    { id: "rpt_ledger_custom",  title: "📋 Ledger · Custom Range" },
    { id: "rpt_ledger_alltime", title: "📋 Ledger · All Time"     },
    { id: "rpt_clerk_today",    title: "👤 Clerk · Today"         },
    { id: "rpt_clerk_week",     title: "👤 Clerk · This Week"     },
    { id: "rpt_clerk_month",    title: "👤 Clerk · This Month"    },
    { id: "rpt_clerk_custom",   title: "👤 Clerk · Custom Range"  },
    { id: "rpt_clerk_alltime",  title: "👤 Clerk · All Time"      }
  ]);
}

/* =============================================================================
   USERS MENU
============================================================================= */
export async function sendUsersMenu(to) {
  const biz = await (await import("./bizHelpers.js")).getBizForPhone(to);

  const items = [
    { id: ACTIONS.INVITE_USER, title: "➕ Invite User", section: "users" },
    { id: ACTIONS.VIEW_INVITES, title: "📨 Pending Invites", section: "users" },
    { id: ACTIONS.VIEW_USERS, title: "👤 Active Users", section: "users" },
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ];

  const filtered = await filterMenuByRole({ from: to, biz, items });
  return sendList(to, "👥 Users", filtered);
}

/* =============================================================================
   BRANCHES MENU
============================================================================= */
export async function sendBranchesMenu(to) {
  return sendList(to, "🏬 Branches", [
    { id: ACTIONS.ADD_BRANCH, title: "➕ Add Branch" },
    { id: ACTIONS.VIEW_BRANCHES, title: "📋 View Branches" },
    { id: ACTIONS.ASSIGN_BRANCH_USERS, title: "👥 Assign Users" },
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   BRANCHES & USERS (combined) - shown only when Business Tools would exceed
   WhatsApp's 10-row list cap. Keeps both destinations reachable in one tap.
============================================================================= */
export async function sendBranchesUsersMenu(to, biz) {
  const items = [
    { id: ACTIONS.BRANCHES_MENU, title: "🏬 Branches", section: "branches" },
    { id: ACTIONS.USERS_MENU,    title: "👥 Users",    section: "users" },
    { id: "biz_tools_menu",      title: "⬅ Back" }
  ];
  const filtered = await filterMenuByRole({ from: to, biz, items });
  return sendList(to, "🏬 *Branches & Users*", filtered);
}

/* =============================================================================
   PRODUCTS MENU
============================================================================= */
export async function sendProductsMenu(to) {
  return sendList(to, "📦 Products & Services", [
    { id: "prod_add_products",        title: "📦 Add Products"           },
    { id: "prod_add_services",        title: "🔧 Add Services"           },
    { id: ACTIONS.VIEW_PRODUCTS,      title: "📋 View Products & Services"},
    { id: "prod_update_prices",       title: "💰 Update Product Prices"  },
    { id: "prod_update_rates",        title: "💰 Update Service Rates"   },
    { id: "stock_menu",               title: "📊 Stock Control"          },
    { id: ACTIONS.BULK_UPLOAD_MENU,   title: "📋 Bulk Paste List"        },
    { id: ACTIONS.BACK,               title: "⬅ Back"                   }
  ]);
}

/* =============================================================================
   STOCK CONTROL MENU  (optional feature - Products & Services → Stock Control)
   Shows an Enable prompt until the business opts in; the full toolset after.
============================================================================= */
export async function sendStockMenu(to, biz) {
  let enabled = false;
  try {
    const { isStockEnabled } = await import("./stockService.js");
    enabled = await isStockEnabled(biz._id);
  } catch (_) {}

  if (!enabled) {
    return sendList(to,
      "📊 *Stock Control*\n\nTrack stock levels for the products you choose. Sales automatically reduce stock, and you get a Stock & Sales report showing movement, money received and money still owed.\n\nThis is optional - turn it on only if you want it.",
      [
        { id: "stock_enable",  title: "✅ Enable Stock Tracking" },
        { id: "products_menu", title: "⬅ Back"                  }
      ]
    );
  }

  return sendList(to, "📊 *Stock Control*", [
    { id: "stock_add_item",  title: "➕ Track a Product"       },
    { id: "stock_in",        title: "📥 Record Stock In"       },
    { id: "stock_adjust",    title: "🔧 Adjust / Wastage"      },
    { id: "stock_view",      title: "📋 View Stock Levels"     },
    { id: "stock_report",    title: "📈 Stock & Sales Report"  },
    { id: "stock_settings",  title: "⚙ Stock Settings"        },
    { id: "products_menu",   title: "⬅ Back"                  }
  ]);
}

/* =============================================================================
   SUBSCRIPTION MENU
============================================================================= */
export async function sendSubscriptionMenu(to) {
  return sendList(to, "💳 Subscription", [
    { id: ACTIONS.BUSINESS_PROFILE, title: "📌 My plan & due date" },
    { id: ACTIONS.SUBSCRIPTION_PAYMENTS, title: "🧾 Payment history" },
    { id: ACTIONS.UPGRADE_PACKAGE, title: "⭐ Upgrade package" },
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   PACKAGES MENU
============================================================================= */
export async function sendPackagesMenu(to, currentPackage) {
  const FEATURE_LABELS = {
    invoice: "Inv", quote: "Quote", receipt: "Rcpt",
    clients: "Clients", payments: "Pay",
    reports_daily: "Rpt(D)", reports_weekly: "Rpt(W)", reports_monthly: "Rpt(M)",
    branches: "Branches", users: "Users"
  };

  function money(plan) {
    if (!plan) return "";
    const cur = (plan.currency || "").toUpperCase();
    const amt = plan.price ?? "";
    if (!cur || amt === "") return "";
    return `${amt} ${cur}/mo`;
  }

  function packageDesc(pkgKey) {
    const pkg = PACKAGES[pkgKey];
    if (!pkg) return "";
    const base = `U:${pkg.users} B:${pkg.branches} D:${pkg.monthlyDocs}/mo`;
    const feats = (pkg.features || []).map(f => FEATURE_LABELS[f] || f).slice(0, 5).join(", ");
    return feats ? `${base} | ${feats}` : base;
  }

  const header = `📦 Your current package: *${currentPackage.toUpperCase()}*\n\n✅ *Payment method: EcoCash only*\nPlease select a package below.`;

  return sendList(to, header, [
    { id: "pkg_bronze", title: `🥉 Bronze - ${money(SUBSCRIPTION_PLANS?.bronze)}`, description: packageDesc("bronze") },
    { id: "pkg_silver", title: `🥈 Silver - ${money(SUBSCRIPTION_PLANS?.silver)}`, description: packageDesc("silver") },
    { id: "pkg_gold", title: `🥇 Gold - ${money(SUBSCRIPTION_PLANS?.gold)}`, description: packageDesc("gold") },
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   INVITE USER MENU (legacy, kept for compatibility)
============================================================================= */
export async function sendInviteUserMenu(to) {
  return sendList(to, "👤 Invite User", [
    { id: ACTIONS.BRANCH_VIEW, title: "📂 View branches" },
    { id: ACTIONS.BRANCH_ADD, title: "➕ Add branch" },
    { id: ACTIONS.BRANCH_ASSIGN_USER, title: "👥 Assign user to branch" },
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   REPORT BRANCH PICKER
============================================================================= */
export async function sendReportBranchPicker(to) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const Branch = (await import("../models/branch.js")).default;

  const biz = await getBizForPhone(to);
  if (!biz) { await sendText(to, "❌ No business found."); return sendMainMenu(to); }

  const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
const { branches } = await ensureDefaultBranch(biz._id);

  const items = [
    { id: "report_branch_all", title: "🌍 All branches" },
    ...branches.map(b => ({ id: `report_branch_${b._id}`, title: `🏬 ${b.name}` })),
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ];

  return sendList(to, "🏢 Select a branch", items);
}

/* =============================================================================
   BRANCH SELECTORS: SALES DOCS (used by VIEW_INVOICES / VIEW_QUOTES / VIEW_RECEIPTS)
============================================================================= */
export async function sendBranchSelectorInvoices(to) {
  return _salesDocBranchSelector(to, "invoice", "📄 View Invoices");
}

export async function sendBranchSelectorQuotes(to) {
  return _salesDocBranchSelector(to, "quote", "📄 View Quotations");
}

export async function sendBranchSelectorReceipts(to) {
  return _salesDocBranchSelector(to, "receipt", "📄 View Receipts");
}

async function _salesDocBranchSelector(to, type, label) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const biz = await getBizForPhone(to);
  if (!biz) return sendMainMenu(to);
  const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
  const { branches } = await ensureDefaultBranch(biz._id);

  const prefix = type === "invoice" ? "view_invoices_branch_"
    : type === "quote" ? "view_quotes_branch_"
    : "view_receipts_branch_";

  // ── Auto-skip branch selector if there is only one branch ─────────────────
  if (branches.length === 1) {
    const { handleIncomingMessage } = await import("./chatbotEngine.js");
    return handleIncomingMessage({ from: to, action: `${prefix}${branches[0]._id}` });
  }

  return sendList(to, `${label} - Select Branch`, [
    { id: `view_all_${type}s`, title: "🌍 All Branches" },
    ...branches.map(b => ({ id: `${prefix}${b._id}`, title: `🏬 ${b.name}` })),
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   BRANCH SELECTOR: PRODUCTS
============================================================================= */
export async function sendBranchSelectorProducts(to) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const Branch = (await import("../models/branch.js")).default;
  const biz = await getBizForPhone(to);
  if (!biz) return sendMainMenu(to);
const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
const { branches } = await ensureDefaultBranch(biz._id);

  return sendList(to, "📦 View Products - Select Branch", [
    { id: "view_all_products", title: "🌍 All Branches" },
    ...branches.map(b => ({ id: `view_products_branch_${b._id}`, title: `🏬 ${b.name}` })),
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   BRANCH SELECTOR: ADD PRODUCT (Owner picks which branch to add a product to)
============================================================================= */
export async function sendBranchSelectorAddProduct(to) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const Branch = (await import("../models/branch.js")).default;
  const biz = await getBizForPhone(to);
  if (!biz) return sendMainMenu(to);
 const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
const { branches } = await ensureDefaultBranch(biz._id);

  return sendList(to, "📦 Add Product - Select Branch", [
    ...branches.map(b => ({ id: `add_product_branch_${b._id}`, title: `🏬 ${b.name}` })),
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   BRANCH SELECTOR: NEW INVOICE / QUOTE / RECEIPT (Owner picks branch for new doc)
============================================================================= */
export async function sendBranchSelectorNewDoc(to, docType) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const biz = await getBizForPhone(to);
  if (!biz) return sendMainMenu(to);
  const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
  const { branches } = await ensureDefaultBranch(biz._id);

  // ── Auto-skip branch selector if there is only one branch ─────────────────
  // Fires the new_doc_branch_{docType}_{branchId} action directly
  if (branches.length === 1) {
    const { handleIncomingMessage } = await import("./chatbotEngine.js");
    return handleIncomingMessage({ from: to, action: `new_doc_branch_${docType}_${branches[0]._id}` });
  }

  const label = docType === "invoice" ? "📄 New Invoice"
    : docType === "quote" ? "📋 New Quotation"
    : "🧾 New Receipt";

  return sendList(to, `${label} - Select Branch`, [
    ...branches.map(b => ({ id: `new_doc_branch_${docType}_${b._id}`, title: `🏬 ${b.name}` })),
    { id: "branch_add_inline", title: "➕ Add Branch" },
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   BRANCH SELECTOR: PAYMENT IN (owner picks branch before recording payment)
============================================================================= */
export async function sendBranchSelectorPaymentIn(to) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const Branch = (await import("../models/branch.js")).default;
  const biz = await getBizForPhone(to);
  if (!biz) return sendMainMenu(to);
  const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
const { branches } = await ensureDefaultBranch(biz._id);

  return sendList(to, "💵 Record Payment - Select Branch", [
    ...branches.map(b => ({ id: `payment_in_branch_${b._id}`, title: `🏬 ${b.name}` })),
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   BRANCH SELECTOR: PAYMENT OUT / EXPENSE (owner picks branch)
============================================================================= */
export async function sendBranchSelectorExpense(to) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const Branch = (await import("../models/branch.js")).default;
  const biz = await getBizForPhone(to);
  if (!biz) return sendMainMenu(to);
 const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
const { branches } = await ensureDefaultBranch(biz._id);

  return sendList(to, "💸 Record Expense - Select Branch", [
    ...branches.map(b => ({ id: `expense_branch_${b._id}`, title: `🏬 ${b.name}` })),
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   BRANCH SELECTOR: BULK EXPENSES
============================================================================= */
export async function sendBranchSelectorBulkExpense(to) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const Branch = (await import("../models/branch.js")).default;
  const biz = await getBizForPhone(to);
  if (!biz) return sendMainMenu(to);
const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
const { branches } = await ensureDefaultBranch(biz._id);

  return sendList(to, "📋 Bulk Expenses - Select Branch", [
    ...branches.map(b => ({ id: `bulk_expense_branch_${b._id}`, title: `🏬 ${b.name}` })),
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   BRANCH SELECTOR: VIEW EXPENSE RECEIPTS
============================================================================= */
export async function sendBranchSelectorViewExpenses(to) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const Branch = (await import("../models/branch.js")).default;
  const biz = await getBizForPhone(to);
  if (!biz) return sendMainMenu(to);
  const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
const { branches } = await ensureDefaultBranch(biz._id);

  return sendList(to, "🧾 Expense Receipts - Select Branch", [
    { id: "view_expense_receipts_branch_all", title: "🌍 All Branches" },
    ...branches.map(b => ({ id: `view_expense_receipts_branch_${b._id}`, title: `🏬 ${b.name}` })),
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   BRANCH SELECTOR: VIEW PAYMENT HISTORY
============================================================================= */
export async function sendBranchSelectorPaymentHistory(to) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const Branch = (await import("../models/branch.js")).default;
  const biz = await getBizForPhone(to);
  if (!biz) return sendMainMenu(to);
  const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
const { branches } = await ensureDefaultBranch(biz._id);

  return sendList(to, "📜 Payment History - Select Branch", [
    { id: "view_payment_history_branch_all", title: "🌍 All Branches" },
    ...branches.map(b => ({ id: `view_payment_history_branch_${b._id}`, title: `🏬 ${b.name}` })),
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   BRANCH SELECTOR: ADD CLIENT (Owner picks branch to associate client)
============================================================================= */
export async function sendBranchSelectorAddClient(to) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const Branch = (await import("../models/branch.js")).default;
  const biz = await getBizForPhone(to);
  if (!biz) return sendMainMenu(to);
  const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
const { branches } = await ensureDefaultBranch(biz._id);

  return sendList(to, "👥 Add Client - Select Branch", [
    ...branches.map(b => ({ id: `add_client_branch_${b._id}`, title: `🏬 ${b.name}` })),
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   BRANCH SELECTOR: VIEW CLIENTS
============================================================================= */
export async function sendBranchSelectorViewClients(to) {
  const { getBizForPhone } = await import("./bizHelpers.js");
  const Branch = (await import("../models/branch.js")).default;
  const biz = await getBizForPhone(to);
  if (!biz) return sendMainMenu(to);
const { ensureDefaultBranch } = await import("./ensureDefaultBranch.js");
const { branches } = await ensureDefaultBranch(biz._id);

  return sendList(to, "📋 View Clients - Select Branch", [
    { id: "view_clients_branch_all", title: "🌍 All Branches" },
    ...branches.map(b => ({ id: `view_clients_branch_${b._id}`, title: `🏬 ${b.name}` })),
    { id: ACTIONS.BACK, title: "⬅ Back" }
  ]);
}

/* =============================================================================
   EXPENSE "ADD ANOTHER" MENU
============================================================================= */
export async function sendExpenseAddAnotherMenu(to) {
  return sendButtons(to, {
    text: "What would you like to do next?",
    buttons: [
      { id: "add_another_expense", title: "➕ Add Another" },
      { id: "expense_generate_receipt", title: "🧾Save & Get Receipt" },
      { id: ACTIONS.MAIN_MENU, title: "🏠 Main Menu" }
    ]
  });
}
/* =============================================================================
   EXPENSE "ADD ANOTHER" MENU
============================================================================= */


/* =============================================================================
   PAYMENT OUT "ADD ANOTHER" MENU (if you have separate payment out flow)
============================================================================= */
export async function sendPaymentOutAddAnotherMenu(to) {
  return sendButtons(to, {
    text: "✅ *Payment Recorded!*\n\nWhat would you like to do next?",
    buttons: [
      { id: "add_another_payment_out", title: "➕ Add Another" },
      { id: ACTIONS.MAIN_MENU, title: "🏠 Main Menu" }
    ]
  });
}




// Add to services/metaMenus.js

export async function sendSuppliersMenu(to) {
  const SupplierProfile = (await import("../models/supplierProfile.js")).default;
  const phone = to.replace(/\D+/g, "");
  const supplier = await SupplierProfile.findOne({ phone });

  const { getBizForPhone } = await import("./bizHelpers.js");
  const biz = await getBizForPhone(to);
  const hasRealBiz = biz && !biz.name.startsWith("pending_supplier_");

// VERIFY this is what your active supplier block looks like:
const searchTip = "\n\n";

if (supplier?.active) {
return sendList(to, `🛒 *ZimQuote Marketplace*${searchTip}`, [

  { id: "sup_request_sellers", title: "📝 Request a Quote" },
    _findOrAsk(),
  { id: "buyer_my_requests",   title: "📋 My Quote Requests" },
  { id: "my_orders",           title: "🛒 My Orders" },
  { id: "my_supplier_account", title: "🏪 My Store" },
  { id: hasRealBiz ? ACTIONS.MAIN_MENU : "onboard_business",
    title: hasRealBiz ? "🏠 Main Menu" : "🧾 Run My Business" }
]);
}

// FIND AND REPLACE the entire supplier && !supplier.active block:
if (supplier && !supplier.active) {
  const complete = isSupplierRegistrationComplete(supplier);
  return sendList(
    to,
    complete
      ? `🏪*ZimQuote Marketplace*${searchTip}\n\n⚠️ Your listing is *not yet active*.\nChoose a plan to go live and start receiving orders.`

      : `🏪 *ZimQuote Marketplace*${searchTip}\n\n⚠️ Your registration is incomplete.\nFinish setup to activate your listing.`,
    [
      { id: "sup_request_sellers", title: "📝 Request a Quote" },      { id: "my_supplier_account", title: "🏪 My Supplier Account" },
      complete
        ? { id: "sup_upgrade_plan",  title: "💳 Activate Listing" }
        : { id: "register_supplier", title: "⏳ Finish Registration" },
      { id: hasRealBiz ? ACTIONS.MAIN_MENU : "onboard_business",
        title: hasRealBiz ? "🏠 Main Menu" : "🧾 Run My Business" }
    ]
  );
}

return sendList(to, `🛒 *ZimQuote Marketplace*${searchTip}`, [
  { id: "sup_request_sellers", title: "📝 Request a Quote" },
  { id: "buyer_my_requests", title: "📋 My Quote Requests" },
  _findOrAsk(),
  { id: "register_supplier", title: "🏪 List My Business" },
  { id: "my_orders",         title: "📋 My Orders" },
  { id: hasRealBiz ? ACTIONS.MAIN_MENU : "onboard_business", title: hasRealBiz ? "🏠 Main Menu" : "🧾 Run My Business" }
]);
}

export async function sendSupplierUpgradeMenu(to, currentTier) {
  return sendList(to, `⭐ Upgrade Your Listing\nCurrent: ${(currentTier || "basic").toUpperCase()}\n\nAll plans include unlimited uploads and unlimited orders.`, [
    { id: "sup_plan_basic_monthly", title: "✅ Basic - $10/mo", description: "Up to 20 live items" },
    { id: "sup_plan_basic_annual", title: "✅ Basic - $50/yr (save $70)", description: "Up to 20 live items" },
    { id: "sup_plan_pro_monthly", title: "⭐ Pro - $12/mo", description: "Up to 60 live items" },
    { id: "sup_plan_pro_annual", title: "⭐ Pro - $120/yr (save $24)", description: "Up to 60 live items" },
    { id: "sup_plan_featured_monthly", title: "🔥 Featured - $25/mo", description: "Up to 150 live items" },
    { id: "sup_plan_corporate_annual", title: "🏢 Corporate $200/yr", description: "Up to 500 items · bulk requests · PDF quotes" },
    { id: "back", title: "⬅ Back" }
  ]);
}



export async function sendSupplierAccountMenu(to, supplierDoc) {
  const SupplierProfile = (await import("../models/supplierProfile.js")).default;
  const phone = to.replace(/\D+/g, "");

  // ── School-aware routing: if this phone belongs to a school, show school menu ─
  const SchoolProfile = (await import("../models/schoolProfile.js")).default;
  const school = await SchoolProfile.findOne({ phone });
  if (school) return sendSchoolAccountMenu(to, school);

  const supplier = supplierDoc || await SupplierProfile.findOne({ phone });
  if (!supplier) return sendSuppliersMenu(to);

  const isService = supplier.profileType === "service";
  const _trial = supplier.trialActive === true;
  const tierLabel = { basic: "Basic $10/mo", pro: "Pro $12/mo", featured: "Featured $25/mo", corporate: "Corporate $200/yr" }[supplier.tier] || supplier.tier || "None";
  const statusIcon = supplier.active ? "🟢" : "🔴";
 const renewDate = supplier.subscriptionEndsAt
  ? new Date(supplier.subscriptionEndsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
  : "-";

  const priceCount = supplier.prices?.length || supplier.rates?.length || 0;
  const productCount = (supplier.products || []).filter(p => p !== "pending_upload").length;
  const liveCount = (supplier.listedProducts || []).filter(Boolean).length;
  const score = (supplier.credibilityScore || 0).toFixed(0);
  const badge = (supplier.credibilityScore || 0) >= 70 && (supplier.completedOrders || 0) >= 10 ? " 🏅" : "";

  return sendList(
    to,
    `🏪 *${supplier.businessName}*${badge}\n` +
    (_trial ? `🟢 Listed · 🔒 customers' numbers hidden\n` : `${statusIcon} ${supplier.active ? "Active" : "Inactive"} · 📦 ${supplier.tier ? tierLabel : "No Plan"}\n`) +
    `📍 ${supplier.location?.area || ""}, ${supplier.location?.city || ""}\n` +
    `⭐ ${(supplier.rating || 0).toFixed(1)} (${supplier.reviewCount || 0} reviews) · Score: ${score}\n` +
    (_trial ? `🔓 *Activate* to see who's asking and reply - $10/month or $80/year.\n\n` : `🗓 Renews: ${renewDate}\n\n`) +
    `${isService ? "Services" : "Products"}: ${supplier.products?.[0] === "pending_upload" ? "⏳ Upload pending" : productCount} · Live: ${liveCount} · ${isService ? "Rates" : "Prices"}: ${priceCount}\n` +
    `👀 Views this month: ${supplier.monthlyViews || 0} · 🛒 Orders this month: ${supplier.monthlyOrders || 0}`,
    [
     ...(_trial ? [{ id: `stl_pkg_${supplier._id}`, title: "🔓 Activate Plan", description: "$10/month or $80/year · see your customers" }] : []),
     { id: "sup_get_my_link",   title: "📲 My Smart Link" },
       { id: "sup_edit_products", title: isService ? "✏️ Manage Services" : "✏️ Manage Products" },
       { id: "sup_manage_listed_products", title: "📋 Manage Listed Items" },
       { id: "sup_update_prices", title: isService ? "💰 Update Rates" : "💰 Update Prices" },
       { id: "sup_my_orders", title: "📦 My Orders" },
       { id: "sup_upgrade_plan", title: "⬆️ Upgrade Plan" },
       { id: "sup_more_options", title: "⚙️ More Options" },
       { id: "mail_menu", title: "📧 Business Email" },
       { id: "main_menu_back", title: "⬅ Main Menu" }

    ]
  );
}



export async function sendSupplierMoreOptionsMenu(to, supplierDoc) {
  const SupplierProfile = (await import("../models/supplierProfile.js")).default;
  const phone = to.replace(/\D+/g, "");
  const supplier = supplierDoc || await SupplierProfile.findOne({ phone });
  if (!supplier) return sendSuppliersMenu(to);

  const statusIcon = supplier.active ? "🟢" : "🔴";

  return sendList(to, "⚙️ Seller Settings", [
    { id: "sup_edit_area", title: "📍 Edit Location" },
    { id: "sup_toggle_delivery", title: "🚚 Toggle Delivery" },
    { id: "sup_toggle_active", title: statusIcon + (supplier.active ? " Deactivate Listing" : " Activate Listing") },
    { id: "sup_my_earnings", title: "💵 Earnings Summary" },
    { id: "sup_my_reviews", title: "⭐ My Reviews" },
    { id: "sup_renew_plan", title: "🔄 Renew Subscription" },
    { id: "zqpay_setup", title: "💳 Accept EcoCash", description: (supplier.payments?.paynowEnabled ? "ON - buyers can Pay Now" : "Let buyers pay you in WhatsApp") },
    { id: "my_supplier_account", title: "⬅ Back" }
  ]);
}


// ─────────────────────────────────────────────────────────────────────────────
// SCHOOL ACCOUNT MENU - shown to school admins instead of supplier menu
// ─────────────────────────────────────────────────────────────────────────────
export async function sendSchoolAccountMenu(to, schoolDoc) {
  const SchoolProfile = (await import("../models/schoolProfile.js")).default;
  const phone  = to.replace(/\D+/g, "");
  const school = schoolDoc || await SchoolProfile.findOne({ phone });

 if (!school) {
  // No school profile - send back to registration
  return sendList(to, "👋 *Welcome to ZimQuote!*\nZimbabwe's marketplace for products & services.", [
    { id: "register_supplier", title: "🏪 List My Business" },
    { id: "sup_request_sellers", title: "📝 Request a Quote" },
    { id: "find_school",       title: "🎓 Schools & Tutors" },
    { id: "my_orders",         title: "📋 My Orders" },
  ]);
}

  const statusIcon    = school.active   ? "🟢" : "🔴";
  const verifiedBadge = school.verified ? " ✅" : "";
  const tierLabel     = { basic: "$100/year", featured: "Featured" }[school.tier] || "$100/year";
  const renewDate     = school.subscriptionEndsAt
    ? new Date(school.subscriptionEndsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
    : "Not active";
  const admissionsLabel = school.admissionsOpen ? "🟢 Open" : "🔴 Closed";
  const facilityCount   = (school.facilities || []).length;
  const curriculumText  = (school.curriculum || []).map(c => c.toUpperCase()).join(" + ") || "Not set";

  // New online applications (services/schoolApplicationLeads.js) - shown on the Applications row
  let _appNew = 0, _enqNew = 0, _trial = false;
  try {
    const SOA = (await import("../models/schoolOnlineApplication.js")).default;
    _appNew = await SOA.countDocuments({ schoolId: school._id, status: "new", kind: { $ne: "enquiry" } });
    _enqNew = await SOA.countDocuments({ schoolId: school._id, status: "new", kind: "enquiry" });
    const { isContactsLocked } = await import("./schoolApplicationLeads.js");
    _trial = school.active && await isContactsLocked(school);
  } catch (_) {}
  const _trialEnd = school.trialEndsAt
    ? new Date(school.trialEndsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "";

if (!school.active) {
  // Inactive school - prompt activation
  return sendList(to,
    `🏫 *${school.schoolName}*${verifiedBadge}\n` +
    `🟡 *Not activated yet* - activate to go live and start getting parents.\n` +
    `📍 ${school.suburb || ""}, ${school.city}\n` +
    `📚 ${curriculumText}\n\n` +
    `_Activate your listing below - just $100/year._`,
    [
      { id: "school_pay_plan",     title: "💳 Activate Listing",  description: "$100/year - go live, get parent alerts" },
      ...(_appNew ? [{ id: "school_applications", title: "📝 Applications", description: `🆕 ${_appNew} waiting for you` }] : []),
      { id: "school_enquiries",    title: "📬 Parent Enquiries",  description: "See who is asking about your school" },
      { id: "school_contacts",     title: "👀 Who Viewed Me",     description: "Parents who opened your profile" },
      { id: "school_my_profile",   title: "👁 View My Profile",   description: "What parents see" },
      { id: "school_more_options", title: "⚙️ Settings",          description: "Fees, admissions, link, email, website" },
      { id: "school_marketplace",  title: "🛍️ Buy Supplies",      description: "Uniforms, stationery, books, services" },
      { id: "main_menu_back",      title: "⬅ Main Menu" }
    ]
  );
}

 return sendList(
  to,
  `🏫 *${school.schoolName}*${verifiedBadge}\n` +
  (_trial ? `🟢 Listed · 🔒 parents' numbers & messages hidden\n` : `${statusIcon} Active · ${tierLabel}\n`) +
  `📍 ${school.suburb || ""}, ${school.city}\n` +
  `📝 Admissions: ${admissionsLabel}\n` +
  `👀 ${school.monthlyViews || 0} views · 📬 ${school.inquiries || 0} enquiries this month\n` +
  (_trial ? `\n🔓 *Activate your school plan* to see every parent who viewed you, read enquiries and open applications - $100/year with EcoCash.\n\n` : `🗓 Renews: ${renewDate}\n\n`) +
  `_Type *menu* any time to come back here._`,
  [
    ...(_trial ? [{ id: `sapp_pkg_${school._id}`, title: "🔓 Activate Plan", description: "$100/year · open numbers, enquiries & applications" }] : []),
    // Daily work first: parents waiting for a reply, then applications.
    { id: "school_enquiries",     title: "📬 Enquiries",         description: _enqNew ? `🆕 ${_enqNew} waiting - tap to view` : "Parent questions, tours & place requests" },
    { id: "school_applications",  title: "📝 Applications",      description: _appNew ? `🆕 ${_appNew} new - tap to view` : "Parents who applied - call them back" },
    { id: "school_contacts",      title: "👀 Who Viewed Me",     description: "Parents who opened your profile" },
    { id: "school_toggle_admissions",
      title: school.admissionsOpen ? "🔴 Close Admissions" : "🟢 Open Admissions",
      description: school.admissionsOpen ? "Admissions are OPEN now" : "Admissions are CLOSED now" },
    { id: "school_share_link",    title: "📣 Share & Grow",      description: "Your smart link, QR & sharing tips" },
    { id: "school_my_fees",       title: "💵 Update Fees",       description: "Term fees parents see" },
    { id: "school_my_profile",    title: "📋 Profile & Details", description: "What parents see about you" },
    { id: "school_more_options",  title: "⚙️ Settings",          description: "Facilities, brochure, link, email, plan" },
    ...(_trial ? [] : [{ id: "school_marketplace",   title: "🛍️ Buy Supplies",      description: "Uniforms, stationery, books, services" }]),
    { id: "main_menu_back",       title: "⬅ Main Menu" }
  ]
);
}

// ── School marketplace submenu (buy supplies / get quotes) ────────────────────
// Keeps the school's home menu focused on running the school, while still giving
// them one tap to the marketplace to source uniforms, stationery, books, etc.
export async function sendSchoolMarketplaceMenu(to) {
  return sendList(to, "🛍️ *Buy Supplies & More*\nSource uniforms, stationery, books, furniture and services from ZimQuote sellers.", [
    { id: "sup_request_sellers", title: "📝 Request a Quote" },
    { id: "zqa_home",            title: "⚡ Book a Service" },
    { id: "find_school",         title: "🎓 Schools & Tutors" },
    { id: "school_account",      title: "⬅ Back to School" }
  ]);
}

// ── School "More Options" menu ────────────────────────────────────────────────
export async function sendSchoolMoreOptionsMenu(to, schoolDoc) {
  const SchoolProfile = (await import("../models/schoolProfile.js")).default;
  const phone  = to.replace(/\D+/g, "");
  const school = schoolDoc || await SchoolProfile.findOne({ phone });
  if (!school) return sendSchoolAccountMenu(to, null);

 const docStatus = school.profilePdfUrl ? "✅ Brochure uploaded" : "📄 No brochure yet";
  const regStatus = school.registrationLink ? "✅ Form link set" : "📝 No form link yet";

  // WhatsApp list rows: title ≤ 24 chars, description ≤ 72 - status goes in
  // the description (the old long titles could make WhatsApp reject the list).
  return sendList(to, "⚙️ *School Settings*\nTap what you want to change.", [
    { id: "school_toggle_admissions",  title: school.admissionsOpen ? "🔴 Close Admissions" : "🟢 Open Admissions",
      description: school.admissionsOpen ? "Admissions are OPEN now" : "Admissions are CLOSED now" },
    { id: "school_my_facilities",      title: "🏊 Facilities",        description: `${(school.facilities || []).length} selected - parents filter by these` },
    { id: "school_upload_brochure",    title: "📄 School Brochure",   description: docStatus },
    { id: "school_update_reg_link",    title: "🔗 Application Link",  description: regStatus },
    { id: "school_update_email",       title: "📧 Update Email",      description: school.email ? String(school.email).slice(0, 72) : "No email set" },
    { id: "school_update_website",     title: "🌐 Update Website",    description: school.website ? String(school.website).slice(0, 72) : "No website set" },
    { id: "school_my_reviews",         title: "⭐ My Reviews" },
    { id: "school_pay_plan",           title: "⬆️ Renew Plan",        description: "$100/year" },
    { id: "school_account",            title: "⬅ Back to School" }
  ]);
}


/* =============================================================================
   RECURRING BILLING MENU
   Entry point from Business Tools → "🏠 Recurring Billing"
   Clerks and owners both use this. All items route to rb_* action handlers.
============================================================================= */
export async function sendRecurringBillingMenu(to) {
  return sendList(to, "🏠 *Recurring Billing*", [
    { id: "rb_accounts",          title: "🏠 Accounts & Units"  },
    { id: "rb_record_payment",    title: "💰 Record Payment"     },
    { id: "rb_generate_invoices", title: "📄 Generate Invoices"  },
    { id: "rb_account_stmt",      title: "📋 Account Statement"  },
    { id: "rb_tenant_stmt",       title: "👤 Tenant Statement"   },
    { id: "rb_billing_stmt",      title: "📊 Billing Statement"  },
    { id: "rb_reminders",         title: "📢 Send Reminders"     },
    { id: "rb_add_expense",       title: "🔧 Add Unit Expense"   },
    { id: "rb_vacate",            title: "🚪 Move Out Tenant"    },
    { id: ACTIONS.BACK,           title: "⬅ Back"                }
  ]);
}

/* =============================================================================
   RECURRING BILLING ACCOUNT PICKER
   Generates a dynamic list of accounts for the clerk to pick from.
   Used by: record payment, account statement, tenant statement, add expense.
============================================================================= */
export async function sendRbAccountPicker(to, accounts, offset = 0) {
  if (!accounts || !accounts.length) {
    const { sendText } = await import("./metaSender.js");
    await sendText(to, "❌ No active accounts found. Add units via the admin portal first.");
    return sendRecurringBillingMenu(to);
  }
  // Meta hard limit: 10 rows per list. Show 8 accounts + Back + optional More.
  const PAGE = 8;
  const page = accounts.slice(offset, offset + PAGE);
  const hasMore = accounts.length > offset + PAGE;

  const items = page.map(a => ({
    id:    `rb_acct_${a._id}`,
    title: `${a.name}${a.ref ? " (" + a.ref + ")" : ""}${a._tenant ? " · " + a._tenant.name : ""}`
  }));

  if (hasMore) items.push({ id: `rb_more_${offset + PAGE}`, title: "➡ More accounts..." });
  items.push({ id: ACTIONS.BACK, title: "⬅ Back" });

  const label = accounts.length > PAGE
    ? `🏠 Select account (${offset + 1}-${Math.min(offset + PAGE, accounts.length)} of ${accounts.length}):`
    : "🏠 Select account / unit:";

  return sendList(to, label, items);
}

/* =============================================================================
   NUMBERED PICKER - replaces interactive lists wherever the number of items
   can exceed Meta's hard 10-row cap (accounts, tenants, billables).
   Sends a single plain-text message with a numbered menu; the person replies
   with the number(s) they want (handled by the calling state in
   twilioStateBridge.js, which stores the ordered list of ids in
   biz.sessionData so a typed "3" can be mapped back to the right record).
   No pagination, no "More..." taps, works the same whether there are 3 items
   or 300 - this directly fixes lists silently truncating to 8-10 entries.
============================================================================= */
export async function sendNumberedPicker(to, title, items, opts = {}) {
  const { sendText } = await import("./metaSender.js");
  if (!items || !items.length) {
    await sendText(to, opts.emptyText || "Nothing to show here yet.");
    return [];
  }
  let msg = `${title}\n${"─".repeat(22)}\n`;
  items.forEach((it, i) => {
    msg += `\n*${i + 1}.* ${it.label}`;
  });
  msg += `\n${"─".repeat(22)}`;
  msg += `\n\n✏️ Reply with the *number* (e.g. *${Math.min(2, items.length)}*)`;
  if (opts.allowBatch) {
    msg += `\n💰 For several payments at once, use *number x amount*, comma-separated:\n   e.g. *1x700, 5x450, 12x300*`;
  }
  msg += `\n0️⃣ Reply *0* to cancel`;
  await sendText(to, msg);
  return items.map(it => it.id);
}