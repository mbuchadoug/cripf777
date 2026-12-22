// services/tutorSearch.js
// ─── ZimQuote Education - PARENT: Find a Private Tutor (TYPE-TO-SEARCH) ───────
//
// A tutor IS a SupplierProfile (profileType: "tutor"), but parents see a
// SCHOOL-STYLE profile - NOT the supplier "products / get quote" store. Opening a
// tutor shows: their pitch, any flyers/brochures, then a clean card (subjects,
// levels, price per hour, mode, qualifications) with an ✉️ Send Enquiry button.
// The tutor is notified of the view WITH the parent's phone number.
//
// Search: parent picks "Private Tutor" then TYPES, e.g.
//     maths olevel harare      english a level borrowdale
//     science tutor online     accounts olevel under $10/hr
// Results are a NUMBERED list - the parent replies with a number to open a tutor
// (so the list can grow without page-by-page tapping).
//
// Arming:  biz → sessionState "tutor_search_input"; non-biz → tempData.tutorSearchActive
// Enquiry: biz → sessionState "tutor_parent_enquiry"; non-biz → tempData.tutorEnquiryState
// ─────────────────────────────────────────────────────────────────────────────

import SupplierProfile from "../models/supplierProfile.js";
import { sendText, sendButtons, sendImage, sendDocument } from "./metaSender.js";
import {
  TUTOR_SUBJECTS, TUTOR_LEVELS, TUTOR_MODES,
  SCHOOL_CITIES, SCHOOL_SUBURB_TO_CITY,
  tutorSubjectLabel, tutorLevelLabel
} from "./schoolPlans.js";

const MAX_RESULTS = 40;
const ENQUIRY_MAX = 900;   // characters a parent can type in one enquiry to a tutor

// ── Synonyms → canonical subject id ──────────────────────────────────────────
const SUBJECT_SYNONYMS = {
  mathematics: ["maths","math","mathematics","additional maths","add maths","pure maths","stats","statistics"],
  english:     ["english","language","literature","english lit","comprehension","grammar"],
  sciences:    ["science","sciences","biology","bio","chemistry","chem","physics","physical science","combined science","integrated science"],
  accounts:    ["accounts","accounting","principles of accounts","poa","commerce","business studies","economics","econ"],
  shona:       ["shona","chishona"],
  ndebele:     ["ndebele","isindebele"],
  ict:         ["ict","computers","computer science","computing","coding","programming","it lessons"],
  geography:   ["geography","geo"],
  history:     ["history"],
  heritage:    ["heritage","fareme","religious studies","divinity","family religion"],
  agriculture: ["agriculture","agric"],
  french:      ["french"],
  art:         ["art","fine art","art and design"],
  music:       ["music","piano","guitar"],
  early_learning: ["early learning","early childhood"]
};

// ── Synonyms → canonical level id (longer phrases first) ─────────────────────
const LEVEL_SYNONYMS = {
  cambridge: ["cambridge","igcse","gcse","as level","a2","checkpoint"],
  alevel:    ["a level","a-level","alevel","advanced level","form 5","form 6","form5","form6","lower 6","upper 6","l6","u6","f5","f6"],
  olevel:    ["o level","o-level","olevel","ordinary level","form 3","form 4","form3","form4","f3","f4"],
  zjc:       ["zjc","form 1","form 2","form1","form2","f1","f2","junior secondary"],
  primary:   ["primary","grade 1","grade 2","grade 3","grade 4","grade 5","grade 6","grade 7","grade one","grade two"],
  ecd:       ["ecd","pre-school","preschool","nursery","reception","grade 0"],
  college:   ["college","university","uni","tertiary","degree","diploma","hexco"],
  adult:     ["adult","professional","corporate"]
};

function _resolveCity(normText) {
  const cities = [...SCHOOL_CITIES].sort((a, b) => b.length - a.length);
  for (const c of cities) {
    if (new RegExp(`\\b${c.toLowerCase().replace(/\s+/g, "\\s+")}\\b`, "i").test(normText)) return c;
  }
  const suburbs = Object.keys(SCHOOL_SUBURB_TO_CITY || {}).sort((a, b) => b.length - a.length);
  for (const sub of suburbs) {
    if (new RegExp(`\\b${sub.toLowerCase().replace(/\s+/g, "\\s+")}\\b`, "i").test(normText)) return SCHOOL_SUBURB_TO_CITY[sub];
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// PARSER
// ─────────────────────────────────────────────────────────────────────────────
export function parseTutorQuery(text = "") {
  const norm = String(text).toLowerCase().replace(/[’']/g, "").replace(/\s+/g, " ").trim();

  let subject = null;
  for (const [id, syns] of Object.entries(SUBJECT_SYNONYMS)) {
    if (syns.some(s => new RegExp(`\\b${s.replace(/\s+/g, "\\s+")}\\b`, "i").test(norm))) { subject = id; break; }
  }
  let level = null;
  for (const [id, syns] of Object.entries(LEVEL_SYNONYMS)) {
    if (syns.some(s => new RegExp(`\\b${s.replace(/\s+/g, "\\s+")}\\b`, "i").test(norm))) { level = id; break; }
  }
  const onlineOnly = /\bonline\b|\bvirtual\b|\bwhatsapp lesson/i.test(norm);
  const city = onlineOnly ? null : _resolveCity(norm);

  let maxRate = null;
  const m =
    norm.match(/(?:under|below|less than|max|up to|upto|<)\s*\$?\s*(\d+)/) ||
    norm.match(/\$\s*(\d+)/) ||
    norm.match(/(\d+)\s*(?:\/\s*hr|\/\s*hour|per hour|dollars?|usd|bucks)/);
  if (m) maxRate = parseInt(m[1], 10);

  return { subject, level, city, onlineOnly, maxRate, raw: text };
}

// ─────────────────────────────────────────────────────────────────────────────
// ARM / ENTRY
// ─────────────────────────────────────────────────────────────────────────────
export async function startTutorSearch(from, biz, saveBiz) {
  if (biz) {
    biz.sessionState = "tutor_search_input";
    biz.sessionData  = { ...(biz.sessionData || {}), tutorSearch: {} };
    if (saveBiz) await saveBiz(biz);
  } else {
    const { default: UserSession } = await import("../models/userSession.js");
    const phone = from.replace(/\D+/g, "");
    await UserSession.findOneAndUpdate(
      { phone },
      { $set: { "tempData.tutorSearchActive": true, "tempData.tutorSearch": {} } },
      { upsert: true }
    );
  }

  return sendButtons(from, {
    text:
`🧑‍🏫 *Find a Private Tutor*

Type the *subject*, *level*, *area* (or "online"), and your *budget per hour*.

📝 *Examples:*
• _maths olevel harare_
• _english a level borrowdale_
• _science tutor online_
• _accounts olevel under $10/hr_
• _shona primary chitungwiza_
• _ict form 4 under $8 an hour_

_You don't need all of it - even just "maths harare" works._
_"under $8/hr" means you want a tutor who charges $8 an hour or less._`,
    buttons: [
      { id: "tutor_show_all", title: "🔎 Show All Tutors" },
      { id: "main_menu_back", title: "🏠 Main Menu" }
    ]
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// FREE-TEXT HANDLER  (armed) - a number opens a tutor, anything else = new search
// ─────────────────────────────────────────────────────────────────────────────
export async function handleTutorFreeTextSearch({ from, text, biz, saveBiz }) {
  const raw = (text || "").trim();
  const search = await _load(from, biz);

  // Reply with a number → open that tutor from the last result list.
  if (/^\d{1,3}$/.test(raw)) {
    // A newer numbered list (sellers, schools, group link…) owns this number
    try { const { newerListThanFor } = await import("./numList.js"); if (await newerListThanFor(from, "tutor")) return false; } catch (_) {}
  }
  if (/^\d{1,3}$/.test(raw) && Array.isArray(search.resultIds) && search.resultIds.length) {
    const idx = parseInt(raw, 10) - 1;
    if (idx >= 0 && idx < search.resultIds.length) {
      return showTutorProfile(from, search.resultIds[idx], biz, saveBiz, { source: "direct" });
    }
    await sendText(from, `Please reply with a number between 1 and ${search.resultIds.length}.`);
    return true;
  }

  const parsed = parseTutorQuery(raw);
  if (!parsed.subject && !parsed.level && !parsed.city && !parsed.onlineOnly && parsed.maxRate == null) {
    await sendText(from,
`🤔 I didn't catch that. Try a subject and an area, for example:
• _maths olevel harare_
• _english online_
• _accounts form 4 under $10 an hour_`
    );
    return true;
  }

  parsed.page = 0;
  await _persist(from, biz, saveBiz, parsed);   // stays armed so numbers/new searches keep working
  return _renderResults(from, biz, saveBiz, parsed);
}

async function _persist(from, biz, saveBiz, search) {
  if (biz) {
    biz.sessionData = { ...(biz.sessionData || {}), tutorSearch: search };
    if (saveBiz) await saveBiz(biz);
  } else {
    const { default: UserSession } = await import("../models/userSession.js");
    const phone = from.replace(/\D+/g, "");
    await UserSession.findOneAndUpdate(
      { phone }, { $set: { "tempData.tutorSearch": search } }, { upsert: true }
    );
  }
}
async function _load(from, biz) {
  if (biz) return biz?.sessionData?.tutorSearch || {};
  const { default: UserSession } = await import("../models/userSession.js");
  const phone = from.replace(/\D+/g, "");
  const sess = await UserSession.findOne({ phone });
  return sess?.tempData?.tutorSearch || {};
}

// ─────────────────────────────────────────────────────────────────────────────
// BUTTON ROUTER
// ─────────────────────────────────────────────────────────────────────────────
export async function handleTutorSearchAction({ action: a, from, biz, saveBiz }) {
  if (typeof a !== "string") return false;

  // ── Tutor GROUP smart-link taps (zqtg_tut_<id> / zqtg_register_<slug>) ───────
  // The chatbot engine already routes every tutor action tap through this
  // handler, so wiring the tutor-group taps here means NO chatbotEngine change
  // is required. Delegates to groupSmartLink.handleTutorGroupTap(), which opens
  // the tutor profile (pitch → flyers → brochures → card) or starts registration.
  if (a.startsWith("zqtg_")) {
    const { handleTutorGroupTap } = await import("./groupSmartLink.js");
    return handleTutorGroupTap({ from, action: a, biz, saveBiz });
  }

  if (a === "tutor_refine")   return startTutorSearch(from, biz, saveBiz);
  if (a === "tutor_show_all") {
    const search = {};
    await _persist(from, biz, saveBiz, search);
    return _renderResults(from, biz, saveBiz, search);
  }
  if (a.startsWith("tutor_open_"))    return showTutorProfile(from, a.replace("tutor_open_", "").trim(), biz, saveBiz, { source: "direct" });
  if (a.startsWith("tutor_enquiry_")) return startTutorEnquiry(from, a.replace("tutor_enquiry_", "").trim(), biz, saveBiz);
  if (a.startsWith("tutor_contact_")) return _showTutorContact(from, a.replace("tutor_contact_", "").trim());
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// QUERY
// ─────────────────────────────────────────────────────────────────────────────
export async function runTutorSearch({ subject, level, city, onlineOnly, maxRate }) {
  const query = { profileType: "tutor", active: true };
  if (subject) query.subjects       = subject;
  if (level)   query.teachingLevels = level;

  if (onlineOnly) {
    query.teachingMode = { $in: ["online", "both"] };
  } else if (city) {
    query.$or = [
      { "location.city": new RegExp(`^${city}$`, "i") },
      { teachingMode: { $in: ["online", "both"] } }
    ];
  }
  if (maxRate != null) {
    query.$and = [{ $or: [{ hourlyRate: { $lte: maxRate } }, { hourlyRate: 0 }] }];
  }

  return SupplierProfile.find(query)
    .sort({ tierRank: -1, rating: -1, hourlyRate: 1 })
    .limit(MAX_RESULTS)
    .lean();
}

// ── One-line summary used in the numbered list ───────────────────────────────
function _tutorLine(t) {
  const subj = (t.subjects || []).slice(0, 3).map(tutorSubjectLabel).join(", ") || "Lessons";
  const lvl  = (t.teachingLevels || []).slice(0, 2).map(tutorLevelLabel).join("/");
  const rate = t.hourlyRate > 0 ? `$${t.hourlyRate}/hr` : "rate on request";
  const mode = t.teachingMode === "online" ? "online"
             : t.teachingMode === "both"   ? "in person or online"
             : (t.location?.area || t.location?.city || "in person");
  return [subj, lvl, rate, mode].filter(Boolean).join(" · ");
}

async function _renderResults(from, biz, saveBiz, search) {
  let tutors = await runTutorSearch(search);

  let note = "";
  if (!tutors.length && search.maxRate != null) {
    tutors = await runTutorSearch({ ...search, maxRate: null });
    if (tutors.length) note = "No tutors within that budget - showing all prices:";
  }
  if (!tutors.length && search.city && !search.onlineOnly) {
    tutors = await runTutorSearch({ ...search, city: null, onlineOnly: true });
    if (tutors.length) note = "No tutors in that area yet - showing online tutors who teach anywhere:";
  }
  if (!tutors.length && search.subject) {
    tutors = await runTutorSearch({ subject: search.subject });
    if (tutors.length) note = "Showing all tutors for that subject:";
  }
  if (!tutors.length) {
    tutors = await runTutorSearch({});
    if (tutors.length) note = "No exact match - here are tutors on ZimQuote:";
  }

  const _tq = [search.subject, search.level, search.city].filter(Boolean).join(" · ") || "any tutor";
  import("./adminActivity.js").then(m => m.adminActivity({
    type: "search", kind: "tutor_search", phone: from, flow: "tutor_search",
    title: tutors.length ? `Tutor search: ${_tq}` : `Tutor search: ${_tq} - no tutors found`,
    detail: `${tutors.length} tutor${tutors.length === 1 ? "" : "s"} shown${note ? " (wider match)" : ""}`,
    subject: _tq, resultMode: tutors.length ? "tutors" : "none", resultCount: tutors.length,
    parsed: { service: search.subject || "", city: search.city || "" },
    link: `/zq-admin/search-logs/contact/${from.replace(/\D+/g, "")}`
  })).catch(() => {});

  if (!tutors.length) {
    await sendText(from,
`🧑‍🏫 *No tutors yet*

We don't have a tutor for that on ZimQuote yet.

📣 Know a good teacher? Tell them to list on ZimQuote - it's just $5 a month and parents will find them here.`
    );
    return sendButtons(from, {
      text: "What would you like to do?",
      buttons: [
        { id: "tutor_refine",   title: "🔄 Search Again" },
        { id: "main_menu_back", title: "🏠 Main Menu" }
      ]
    });
  }

  // Save the ordered ids so a typed number opens the right tutor.
  search.resultIds = tutors.map(t => String(t._id));
  await _persist(from, biz, saveBiz, search);
  try { const { markNumList } = await import("./numList.js"); await markNumList(from, "tutor"); } catch (_) {}

  const lines = tutors.map((t, i) => {
    const badge = t.tierRank >= 3 ? " 🔥" : (t.verified ? " ✅" : "");
    return `*${i + 1}.* 🧑‍🏫 ${t.businessName}${badge}\n     ${_tutorLine(t)}`;
  }).join("\n\n");

  const header = note ? `\u26a0\ufe0f ${note}` : `🧑‍🏫 *Tutors found: ${tutors.length}*`;

  await sendText(from,
`${header}

${lines}

👉 *Reply with a number* (1-${tutors.length}) to see that tutor's full profile and message them.

_Or type a new search, e.g. "maths online under $10/hr"._`
  );

  return sendButtons(from, {
    text: "Or:",
    buttons: [
      { id: "tutor_refine",   title: "🔄 New Search" },
      { id: "main_menu_back", title: "🏠 Main Menu" }
    ]
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// TUTOR PROFILE  (school-style: pitch → flyers → brochures → card → Enquiry)
// ─────────────────────────────────────────────────────────────────────────────
export async function showTutorProfile(from, tutorId, biz, saveBiz, { source = "direct" } = {}) {
  const t = await SupplierProfile.findById(tutorId).lean();
  if (!t || t.profileType !== "tutor") {
    return sendButtons(from, {
      text: "❌ That tutor profile isn't available. Try another search.",
      buttons: [{ id: "tutor_refine", title: "🔄 Search Again" }]
    });
  }

  // Count the view + notify the tutor WITH the parent's phone number.
  SupplierProfile.findByIdAndUpdate(tutorId, { $inc: { monthlyViews: 1, viewCount: 1 } }).catch(() => {});
  try {
    // Notify the tutor AND all their extra notification contacts that their
    // profile was viewed, ALWAYS including the viewer's phone number, via an
    // approved UTILITY template so it is delivered even OUTSIDE the 24-hour
    // session window (with a plain-text fallback inside the window).
    const { notifyAllTutorProfileView } = await import("./supplierNotifications.js");
    notifyAllTutorProfileView(t, source, from).catch(() => {});
  } catch (_) {}

  // 1) Pitch
  if (t.smartLinkPitch && t.smartLinkPitch.trim()) {
    await sendText(from, t.smartLinkPitch.trim());
  }

  // 2) Flyers (images)
  for (const f of (t.smartLinkFlyers || [])) {
    if (!f?.url) continue;
    try { await sendImage(from, { imageUrl: f.url, caption: f.label || "" }); }
    catch (e) { console.warn("[Tutor flyer] send failed:", e.message); }
  }

  // 3) Brochures (documents / images)
  for (const b of (t.brochures || [])) {
    if (!b?.url) continue;
    try {
      if (b.isImage) await sendImage(from, { imageUrl: b.url, caption: b.label || "" });
      else await sendDocument(from, { link: b.url, filename: (b.label || "Brochure") + ".pdf" });
    } catch (e) { console.warn("[Tutor brochure] send failed:", e.message); }
  }

  // 4) Profile card
  const verified = t.verified ? " ✅ *Verified*" : "";
  const featured = t.tierRank >= 3 ? " 🔥 *Featured*" : "";
  const subjects = (t.subjects || []).map(tutorSubjectLabel).join(", ") || "Not specified";
  const levels   = (t.teachingLevels || []).map(tutorLevelLabel).join(", ") || "Not specified";
  // Multi-mode label: prefer teachingModes[]; fall back to the legacy single value.
  const _MODE_LABELS = { in_person: "In person", online: "Online", whatsapp: "WhatsApp" };
  const _modes = (Array.isArray(t.teachingModes) && t.teachingModes.length)
    ? t.teachingModes
    : (t.teachingMode === "both" ? ["in_person", "online"]
       : t.teachingMode ? [t.teachingMode] : ["in_person"]);
  const modeLabel = _modes.map(m => _MODE_LABELS[m] || m).join(", ") || "In person";
  const area     = [t.location?.area, t.location?.city].filter(Boolean).join(", ");

  const rateLine = (!t.rateOnRequest && t.hourlyRate > 0)
    ? `💵 *Price:* $${t.hourlyRate} per hour${t.hourlyCurrency && t.hourlyCurrency !== "USD" ? " " + t.hourlyCurrency : ""}`
    : "💵 *Price:* on request";
  const groupLine = t.groupRate > 0 ? `\n👥 *Group lessons:* $${t.groupRate} per student/hour` : "";
  const examLine  = t.offersExamPrep ? "\n🔥 *Offers exam-prep / holiday intensives*" : "";
  const qualLine  = t.qualifications ? `\n🎓 *Qualifications:* ${t.qualifications}` : "";
  const expLine   = t.experienceYears > 0 ? `\n📅 *Experience:* ${t.experienceYears} year${t.experienceYears === 1 ? "" : "s"}` : "";
  const availLine = t.availability ? `\n🕒 *Available:* ${t.availability}` : "";
  const rating    = (t.reviewCount || 0) > 0
    ? `⭐ ${Number(t.rating).toFixed(1)} (${t.reviewCount} review${t.reviewCount === 1 ? "" : "s"})`
    : "⭐ No reviews yet";

  const card =
`🧑‍🏫 *${t.businessName}*${verified}${featured}
${area ? "📍 " + area : ""}

📚 *Subjects:* ${subjects}
🎯 *Levels:* ${levels}
🖥 *Lessons:* ${modeLabel}
${rateLine}${groupLine}${examLine}${qualLine}${expLine}${availLine}

${rating}`;

  await sendButtons(from, {
    text: card,
    buttons: [
      { id: `tutor_enquiry_${tutorId}`, title: "✉️ Send Enquiry" },
      { id: `tutor_contact_${tutorId}`, title: "📞 Show Contact" },
      { id: "tutor_refine",             title: "🔄 More Tutors" }
    ]
  });
  // ⭐ Reviews (services/reviews.js) - the 3 buttons above are full, so one small strip
  try {
    const { sendReviewsStrip } = await import("./reviews.js");
    await sendReviewsStrip(from, "s", String(t._id), { name: t.businessName, rating: t.rating, count: t.reviewCount });
  } catch (_) {}
  return true;
}

async function _showTutorContact(from, id) {
  const t = await SupplierProfile.findById(id).lean();
  if (!t) return sendText(from, "❌ Not found.");
  // Silent trial: parents reach the tutor through ZimQuote until the tutor activates
  const raw = t.trialActive === true ? (process.env.ZQ_SUPPORT_PHONE || "0789901058").replace(/\s+/g, "") : (t.contactDetails || t.phone || "");
  const display = raw.startsWith("263") ? "0" + raw.slice(3) : raw;
  return sendButtons(from, {
    text:
`📞 *${t.businessName}*

WhatsApp / Call: *${display}*

_Tell them you found them on ZimQuote._`,
    buttons: [
      { id: `tutor_enquiry_${id}`, title: "✉️ Send Enquiry" },
      { id: "tutor_refine",        title: "🔄 More Tutors" }
    ]
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// ENQUIRY  (parent → tutor, with the parent's phone number attached)
// ─────────────────────────────────────────────────────────────────────────────
export async function startTutorEnquiry(from, tutorId, biz, saveBiz) {
  const t = await SupplierProfile.findById(tutorId).lean();
  if (!t) return sendText(from, "❌ Tutor not found.");

  if (biz) {
    biz.sessionState = "tutor_parent_enquiry";
    biz.sessionData  = { ...(biz.sessionData || {}), enquiryTutorId: String(tutorId) };
    if (saveBiz) await saveBiz(biz);
  }
  const { default: UserSession } = await import("../models/userSession.js");
  const phone = from.replace(/\D+/g, "");
  await UserSession.findOneAndUpdate(
    { phone },
    { $set: { "tempData.tutorEnquiryState": "tutor_parent_enquiry", "tempData.enquiryTutorId": String(tutorId),
              "tempData.tutorEnquiryAt": new Date() } },
    { upsert: true }
  );

  return sendText(from,
`✉️ *Send an Enquiry to ${t.businessName}*

Type your question or message below (up to ${ENQUIRY_MAX} characters) and we'll send it to the tutor with your number so they can reply.

_Example: "Do you have space for O-Level Maths on weekends? What are your rates?"_

Type *cancel* to go back.`
  );
}

// Called by the engine when the parent is in the enquiry state.
export async function handleTutorEnquiryState({ from, text, biz, saveBiz }) {
  const message = (text || "").trim();
  const phone = from.replace(/\D+/g, "");
  const { default: UserSession } = await import("../models/userSession.js");

  const _clear = async () => {
    if (biz) { biz.sessionState = "ready"; biz.sessionData = { ...(biz.sessionData || {}), enquiryTutorId: null }; if (saveBiz) await saveBiz(biz); }
    await UserSession.updateOne({ phone }, { $unset: { "tempData.tutorEnquiryState": "", "tempData.enquiryTutorId": "" } });
  };

  if (message.toLowerCase() === "cancel") {
    await _clear();
    return sendButtons(from, { text: "❌ Enquiry cancelled.", buttons: [{ id: "tutor_refine", title: "🔄 Back to Tutors" }] });
  }
  if (!message || message.length < 3) {
    await sendText(from, "❌ Please type your question or message (at least 3 characters).");
    return true;
  }
  if (message.length > ENQUIRY_MAX) {
    await sendText(from, `✂️ Your message is *${message.length} characters* - the limit is *${ENQUIRY_MAX}*. Please shorten it and send it again (or type *cancel*).`);
    return true;
  }

  let tutorId = biz?.sessionData?.enquiryTutorId;
  if (!tutorId) {
    const sess = await UserSession.findOne({ phone }).lean();
    tutorId = sess?.tempData?.enquiryTutorId;
  }
  const t = tutorId ? await SupplierProfile.findById(tutorId).lean() : null;
  if (!t) { await _clear(); return false; }

  SupplierProfile.findByIdAndUpdate(tutorId, { $inc: { responseCount: 0, zqLinkConversions: 1 } }).catch(() => {});
  await _notifyTutorEnquiry(t, from, message);
  await _clear();

  const display = t.trialActive === true ? (process.env.ZQ_SUPPORT_PHONE || "0789901058").replace(/\s+/g, "") : (t.contactDetails || t.phone || "");
  return sendButtons(from, {
    text:
`✅ *Enquiry sent to ${t.businessName}!*

Your message:
_${message}_

The tutor has your number and will contact you on this WhatsApp.${display ? "\n\n📞 " + (display.startsWith("263") ? "0" + display.slice(3) : display) : ""}`,
    buttons: [
      { id: `tutor_contact_${tutorId}`, title: "📞 Show Contact" },
      { id: "tutor_refine",             title: "🔄 More Tutors" }
    ]
  });
}

// ── Deliver a parent's enquiry to the tutor (and their notification numbers) ──
// WhatsApp only delivers free text to people who messaged the bot in the last 24h
// - and the API still answers 200 when it drops the message. So:
//   • tutor messaged the bot in the last ~23h → rich text (parent's wa.me link)
//   • otherwise → approved template, delivered any time:
//       1. ZQ_TUTOR_ENQUIRY_TEMPLATE (default "tutor_new_enquiry") once Meta approves it
//       2. "school_new_enquiry" (already approved, same 4 variables) as the bridge
//   • last resort → plain text
// The admin numbers also get it in Live Activity (type "quote").
function _normZw(p = "") {
  let d = String(p || "").replace(/\D+/g, "");
  if (d.startsWith("0") && d.length === 10) d = "263" + d.slice(1);
  return d;
}
async function _inWindow(phone) {
  try {
    const PhoneContact = (await import("../models/phoneContact.js")).default;
    const c = await PhoneContact.findOne({ phone: _normZw(phone) }, { updatedAt: 1 }).lean();
    return !!c?.updatedAt && Date.now() - new Date(c.updatedAt).getTime() < 23 * 3600 * 1000;
  } catch (_) { return false; }
}
async function _notifyTutorEnquiry(tutor, parentPhone, message) {
  const parent  = _normZw(parentPhone);
  const display = parent.startsWith("263") ? "0" + parent.slice(3) : parent;
  const targets = [...new Set([tutor.phone, ...(tutor.notificationContacts || [])].map(_normZw).filter(Boolean))];
  const ts = new Date().toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" });
  const body =
`📩 *New tutor enquiry from ZimQuote!*

A parent is interested in your lessons.

💬 _"${message}"_

📞 Reply to them on: *${display}*
👉 wa.me/${parent}

Contact them soon - fast replies win students.`;
  const oneLine = String(message).replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, 900) || "-";
  // Silent trial (services/sellerTrial.js): masked teaser now, full enquiry after they pay
  if (tutor.trialActive === true) {
    try {
      const { holdForTrial } = await import("./sellerTrial.js");
      if (await holdForTrial(tutor, { kind: "enquiry", buyerPhone: parent, summary: message, text: body })) return 1;
    } catch (e) { console.warn("[Tutor enquiry] trial hold:", e.message); }
  }
  const tpl = process.env.ZQ_TUTOR_ENQUIRY_TEMPLATE || "tutor_new_enquiry";
  let delivered = 0;
  for (const to of targets) {
    if (to === parent) continue;
    let ok = false;
    if (await _inWindow(to)) {
      try { await sendText(to, body); ok = true; console.log(`[Tutor enquiry] text → ${to} (in window)`); }
      catch (e) { console.warn("[Tutor enquiry] text failed for", to, e.message); }
    }
    if (!ok) {
      try {
        const { _sendTemplate } = await import("./buyerRequestNotifications.js");
        try {
          await _sendTemplate(to, tpl, [tutor.businessName || "Tutor", display, oneLine, ts]);
          ok = true; console.log(`[Tutor enquiry] template ${tpl} → ${to}`);
        } catch (e1) {
          console.warn(`[Tutor enquiry] ${tpl} failed for ${to}: ${e1?.response?.data?.error?.message || e1.message} → school_new_enquiry`);
          await _sendTemplate(to, "school_new_enquiry", [`${tutor.businessName || "Tutor"} (private tutor)`, display, oneLine, ts]);
          ok = true; console.log(`[Tutor enquiry] template school_new_enquiry → ${to}`);
        }
      } catch (e2) {
        console.warn(`[Tutor enquiry] templates failed for ${to}: ${e2?.response?.data?.error?.message || e2.message} → text`);
        try { await sendText(to, body); } catch (_) {}
      }
    }
    if (ok) delivered++;
  }
  try {
    const { adminActivity } = await import("./adminActivity.js");
    adminActivity({
      type: "quote", kind: "tutor_enquiry", phone: parent,
      title: `Tutor enquiry → ${tutor.businessName || "Tutor"}`,
      detail: `"${oneLine}"${delivered ? "" : " · ⚠️ tutor may not have received it"}`,
      subject: `${tutor._id}|${oneLine.slice(0, 40)}`, link: `/zq-admin/suppliers/${tutor._id}`
    }).catch(() => {});
  } catch (_) {}
  return delivered;
}

/**
 * Runs FIRST for every message (chatbotEngine core, next to the reviews hook):
 * while a parent is writing an enquiry to a tutor, their typed text is the
 * enquiry - never a search, a city, a school number or a menu number.
 * A button tap / link / menu word leaves the enquiry and is handled normally.
 */
export async function handleEarlyTutorEnquiry({ from, action }) {
  try {
    const raw = typeof action === "string" ? action.trim() : "";
    if (!raw || raw === "__document_uploaded__") return false;
    const phone = from.replace(/\D+/g, "");
    const { default: UserSession } = await import("../models/userSession.js");
    const s = await UserSession.findOne({ phone }, { "tempData.tutorEnquiryState": 1, "tempData.tutorEnquiryAt": 1 }).lean();
    if (s?.tempData?.tutorEnquiryState !== "tutor_parent_enquiry") return false;

    const { getBizForPhone, saveBizSafe } = await import("./bizHelpers.js");
    const biz = await getBizForPhone(from).catch(() => null);
    const _leave = async () => {
      await UserSession.updateOne({ phone }, { $unset: { "tempData.tutorEnquiryState": "", "tempData.enquiryTutorId": "", "tempData.tutorEnquiryAt": "" } });
      if (biz && biz.sessionState === "tutor_parent_enquiry") {
        biz.sessionState = "ready";
        biz.sessionData = { ...(biz.sessionData || {}), enquiryTutorId: null };
        try { await saveBizSafe(biz); } catch (_) {}
      }
    };
    const at = s.tempData.tutorEnquiryAt ? new Date(s.tempData.tutorEnquiryAt).getTime() : 0;
    if (at && Date.now() - at > 2 * 3600 * 1000) { await _leave(); return false; }      // stale (2h)
    const isButtonOrLink = !/\s/.test(raw) && /^[a-z0-9]+(?:[_:][a-z0-9.\-]+)+$/i.test(raw);
    if (isButtonOrLink || /^(hi|hie|hello|hey|menu|main menu|start|home|back|help|0|00|#)$/i.test(raw)) {
      await _leave();
      return false;
    }
    const r = await handleTutorEnquiryState({ from, text: raw, biz, saveBiz: biz ? saveBizSafe : async () => {} });
    return r !== false;
  } catch (e) {
    console.error("[TUTOR ENQUIRY EARLY]", e.message);
    return false;
  }
}