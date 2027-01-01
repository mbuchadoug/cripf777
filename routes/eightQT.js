// routes/eightQT.js
// Public-facing 8 Quotients Test routes:
//   Step 1: Landing page
//   Step 2: Identity selection (Google / Anonymous / Return with code)
//   Step 3: Optional pre-test profile
//   Step 4: The test (one question at a time)
//   Step 5: Submit + score
//   Step 6: Results page
//   Step 7: Certificate request form
//   Step 8: Stripe checkout initiation
//   Step 9: Verification public URL

import { Router } from "express";
import mongoose from "mongoose";
import crypto from "crypto";
import Stripe from "stripe";
import EightQTConfig from "../models/eightQTConfig.js";
import EightQTQuiz from "../models/eightQTQuiz.js";
import EightQTQuestion from "../models/eightQTQuestion.js";
import EightQTAttempt from "../models/eightQTAttempt.js";
import EightQTArchetype from "../models/eightQTArchetype.js";
import EightQTCertTemplate from "../models/eightQTCertTemplate.js";
import EightQTCertPurchase from "../models/eightQTCertPurchase.js";
import User from "../models/user.js";
// ── Scoring functions (inlined - no external service file needed) ──

function getBand(score) {
  if (score >= 81) return "Recalibrative";
  if (score >= 61) return "Structural";
  if (score >= 41) return "Functional";
  if (score >= 21) return "Developing";
  return "Emerging";
}

// quotientMax (optional): { CsQ: 24, RQ: 6, ... } = max achievable per quotient
// for THIS attempt's served questions. When present it is the correct denominator
// regardless of quiz size/mode. When absent (legacy attempts) we fall back to the
// old questionCount*3 assumption so historical scoring is unchanged.
function computeQuotientScores(answers, configs, quotientMax = null) {
  const rawMap = {};
  for (const cfg of configs) {
    rawMap[cfg.code] = { earned: 0, name: cfg.name, questionCount: cfg.questionCount };
  }
  for (const answer of answers) {
    const qScores = answer.scores || {};
    for (const [code, pts] of Object.entries(qScores)) {
      if (!rawMap[code]) rawMap[code] = { earned: 0, name: code, questionCount: 8 };
      rawMap[code].earned += Number(pts) || 0;
    }
  }
  return configs.map(cfg => {
    const data = rawMap[cfg.code] || { earned: 0, name: cfg.name, questionCount: cfg.questionCount };
    const storedMax = quotientMax && Number.isFinite(Number(quotientMax[cfg.code]))
      ? Number(quotientMax[cfg.code])
      : null;
    const maxPossible = storedMax != null
      ? storedMax
      : (data.questionCount || cfg.questionCount || 8) * 3;
    const pct = maxPossible > 0 ? Math.round((data.earned / maxPossible) * 100) : 0;
    const clamped = Math.min(100, Math.max(0, pct));
    return { code: cfg.code, name: cfg.name, raw: data.earned, max: maxPossible, score: clamped, band: getBand(clamped) };
  });
}

// Max points each quotient can earn from a given set of questions (per-question
// best option toward that code, summed). Handles blended questions and any size.
function computeQuotientMax(questions) {
  const max = {};
  for (const q of questions || []) {
    const perCode = {};
    for (const opt of (q.options || [])) {
      for (const [code, pts] of Object.entries(opt.scores || {})) {
        const p = Number(pts) || 0;
        if (p > (perCode[code] || 0)) perCode[code] = p;
      }
    }
    for (const [code, p] of Object.entries(perCode)) max[code] = (max[code] || 0) + p;
  }
  return max;
}

/**
 * Pick the dominant (or, inverted, weakest) quotient with real tie-breaking.
 * The old logic sorted by score only; with small quizzes (e.g. 8 questions,
 * 1 per quotient) score ties are common and the stable sort meant ties ALWAYS
 * resolved to the first config (CsQ) - so everyone got the same archetype.
 * New order: highest % score -> highest raw points -> random among still-tied.
 * The random pick happens ONCE at submit and is persisted on the attempt, so
 * results stay stable afterwards while distribution varies across attempts.
 */
function pickByScore(quotientScores, highest = true) {
  if (!quotientScores || !quotientScores.length) return null;
  const dir = highest ? 1 : -1;
  const bestScore = quotientScores.reduce((b, s) =>
    (s.score * dir > b * dir ? s.score : b), quotientScores[0].score);
  let tied = quotientScores.filter(s => s.score === bestScore);
  if (tied.length > 1) {
    const bestRaw = tied.reduce((b, s) =>
      ((s.raw || 0) * dir > b * dir ? (s.raw || 0) : b), tied[0].raw || 0);
    tied = tied.filter(s => (s.raw || 0) === bestRaw);
  }
  if (tied.length > 1) {
    return tied[Math.floor(Math.random() * tied.length)].code;
  }
  return tied[0].code;
}

// dominantOverride: pass the dominant already computed at submit so the
// archetype ALWAYS agrees with the attempt's stored dominantQuotient.
async function matchArchetype(quotientScores, dominantOverride = null) {
  const archetypes = await EightQTArchetype.find({ active: true }).sort({ priority: -1 }).lean();
  const scoreMap = {};
  for (const s of quotientScores) scoreMap[s.code] = s.score;

  // Participant's dominant quotient (tie-broken; see pickByScore)
  const dominant = dominantOverride || pickByScore(quotientScores, true);

  const passesConditions = (arch) => (arch.conditions || []).every(cond => {
    const val = scoreMap[cond.quotient] ?? 0;
    switch (cond.operator) {
      case "gte": return val >= cond.value;
      case "lte": return val <= cond.value;
      case "gt":  return val >  cond.value;
      case "lt":  return val <  cond.value;
      case "between": return val >= cond.value && val <= (cond.value2 ?? 100);
      default: return false;
    }
  });

  // Pass 1: dominant-quotient archetypes - fire when that quotient is the
  // participant's highest. Robust for any quiz size. Extra conditions must also pass.
  for (const arch of archetypes) {
    if (arch.isDefault) continue;
    if (!arch.dominantQuotient) continue;
    if (arch.dominantQuotient !== dominant) continue;
    if (passesConditions(arch)) return arch;
  }

  // Pass 2: legacy threshold-only archetypes (unchanged original behaviour)
  for (const arch of archetypes) {
    if (arch.isDefault) continue;
    if (arch.dominantQuotient) continue;
    if ((arch.conditions || []).length && passesConditions(arch)) return arch;
  }

  return archetypes.find(a => a.isDefault) || null;
}

function getDominantAndEdge(quotientScores) {
  if (!quotientScores.length) return { dominant: null, edge: null };
  const dominant = pickByScore(quotientScores, true);
  // Edge = weakest quotient, excluding the dominant so a flat profile
  // still yields two DIFFERENT quotients where possible.
  const rest = quotientScores.filter(s => s.code !== dominant);
  const edge = pickByScore(rest.length ? rest : quotientScores, false);
  return { dominant, edge };
}

const router = Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// ── Helpers ─────────────────────────────────────────────────────────

function generateParticipantCode() {
  const adjectives = ["AMBER", "COBALT", "EMBER", "FERN", "JADE", "IVORY",
    "LUNAR", "NOVA", "ONYX", "PEARL", "SAGE", "SOLAR", "TERRA", "ZINC"];
  const adj = adjectives[Math.floor(Math.random() * adjectives.length)];
  const num = Math.floor(1000 + Math.random() * 9000);
  return `PIQ-${num}-${adj}`;
}

function generateDisplayName(participantCode) {
  const parts = participantCode.split("-"); // PIQ-2847-Amber
  return `Thinker-${parts[2]}-${parts[1]}`;
}

/** Shuffle array in place */
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Supported languages. "en" is the implicit default everywhere.
const SUPPORTED_LANGS = ["en", "sn"];
const LANG_LABELS = { en: "English", sn: "chiShona" };
function normLang(l) {
  const v = String(l || "en").toLowerCase();
  return SUPPORTED_LANGS.includes(v) ? v : "en";
}

/** Build the full question set based on active quotient configs (lang-scoped) */
/**
 * Mongo filter fragment for a language. Critically, questions/quizzes created
 * BEFORE the language partition have NO `lang` field at all (not "en"). A plain
 * { lang: "en" } query would miss them and serve "no questions". So for English
 * we also match documents where lang is missing or null. Shona docs always have
 * lang:"sn" set explicitly, so its match stays exact.
 */
function langQuery(lang) {
  return normLang(lang) === "sn"
    ? { lang: "sn" }
    : { $or: [{ lang: "en" }, { lang: { $exists: false } }, { lang: null }] };
}

// targetTotal caps the WHOLE test (default 8). The old logic took
// cfg.questionCount PER quotient, so with 8 configs and several questions per
// quotient it served far more than intended (e.g. every Shona question).
// Now we draw a total, spread evenly across the quotients that actually have
// questions in this language, and randomised each call.
async function buildQuestionSet(configs, lang = "en", targetTotal = 8) {
  const lq = langQuery(lang);
  const activeCfgs = configs.filter(c => c.active);
  // Bucket available questions per quotient (language-scoped)
  const buckets = {};
  for (const cfg of activeCfgs) {
    const qs = await EightQTQuestion.find({
      quotient: cfg.code, active: true, ...lq
    }).lean();
    if (qs.length) buckets[cfg.code] = shuffle([...qs]);
  }
  const codes = shuffle(Object.keys(buckets));
  if (!codes.length) return [];

  const total = Math.max(1, Number(targetTotal) || 8);
  const counts = distribute(total, codes.length);
  const allQuestions = [];
  codes.forEach((code, i) => {
    allQuestions.push(...buckets[code].slice(0, counts[i]));
  });
  // If some quotients had fewer than their share, top up from whatever's left
  if (allQuestions.length < total) {
    const chosen = new Set(allQuestions.map(q => String(q._id)));
    const rest = shuffle(codes.flatMap(c => buckets[c]).filter(q => !chosen.has(String(q._id))));
    allQuestions.push(...rest.slice(0, total - allQuestions.length));
  }
  // Mix so they're not grouped by quotient from the participant's perspective
  return shuffle(allQuestions);
}

/** Spread `total` across `buckets` as evenly as possible, e.g. (8,8)->all 1s */
function distribute(total, buckets) {
  if (buckets <= 0) return [];
  const base = Math.floor(total / buckets);
  let rem = total - base * buckets;
  return Array.from({ length: buckets }, () => base + (rem-- > 0 ? 1 : 0));
}

/**
 * Resolve which quiz to use.
 *  - explicit id/slug (from ?quiz=, /q/:slug, or session) wins
 *  - else the quiz flagged isDefault
 *  - else null  -> caller falls back to legacy per-quotient behaviour
 */
// lang scopes ONLY the default fallback: an explicit id/slug always wins and
// carries its own language (so a shared Shona link works even if the visitor
// landed on the English page first).
async function resolveActiveQuiz(ref, lang = "en") {
  if (ref) {
    if (mongoose.isValidObjectId(ref)) {
      const byId = await EightQTQuiz.findOne({ _id: ref, active: true }).lean();
      if (byId) return byId;
    }
    const bySlug = await EightQTQuiz.findOne({ slug: String(ref).toLowerCase(), active: true }).lean();
    if (bySlug) return bySlug;
  }
  return await EightQTQuiz.findOne({ isDefault: true, active: true, lang: normLang(lang) }).lean();
}

/**
 * Assemble the served questions for one attempt from a quiz.
 * Reshuffles every call, so each attempt is fresh.
 * Returns the ordered questions array (full docs).
 */
// excludeIds (optional): Set of question _id strings this participant has
// already been served on this quiz. Dynamic draws skip them first, so every
// retake sees fresh material; if the remaining pool is too small the draw
// tops up from previously-seen questions (graceful reset - never blocks).
async function buildQuizQuestionSet(quiz, configs, excludeIds = null) {
  // No quiz configured anywhere -> original per-quotient behaviour, in English.
  if (!quiz) return await buildQuestionSet(configs, "en");

  const qLang = normLang(quiz.lang);

  const excl = excludeIds instanceof Set ? excludeIds : new Set();
  const splitFresh = (pool) => {
    if (!excl.size) return { fresh: pool, seen: [] };
    const fresh = [], seen = [];
    for (const q of pool) (excl.has(String(q._id)) ? seen : fresh).push(q);
    return { fresh, seen };
  };
  // Take n from fresh first, then top up from seen
  const drawFreshFirst = (pool, n) => {
    const { fresh, seen } = splitFresh(pool);
    const picked = shuffle(fresh).slice(0, n);
    if (picked.length < n) picked.push(...shuffle(seen).slice(0, n - picked.length));
    return picked;
  };

  let selected = [];

  if (quiz.mode === "fixed") {
    const ids = (quiz.questionIds || []).map(String);
    let pool = [];
    if (ids.length) {
      const docs = await EightQTQuestion.find({ _id: { $in: ids }, active: true }).lean();
      const byId = {};
      for (const d of docs) byId[String(d._id)] = d;
      pool = ids.map(id => byId[id]).filter(Boolean); // preserve admin order
    }

    // ── Per-attempt size cap (this is the "quiz keeps growing" fix) ──
    // Appending an upload GROWS the quiz's pool, but each participant is only
    // served `size` questions drawn from that pool (0 = serve everything,
    // the old behaviour). The draw spreads evenly across the quotients present
    // in the pool and, via drawFreshFirst, prefers questions this person has
    // NOT seen before - so the quiz rotates through the pool across retakes.
    const cap = Math.max(0, Number(quiz.size) || 0);
    if (cap > 0 && pool.length > cap) {
      const byQuotient = {};
      for (const q of pool) (byQuotient[q.quotient] = byQuotient[q.quotient] || []).push(q);
      const codes = shuffle(Object.keys(byQuotient));
      const counts = distribute(cap, codes.length);
      selected = codes.flatMap((code, i) => drawFreshFirst(byQuotient[code], counts[i]));
      // Some quotient buckets may be smaller than their share - top up from
      // the rest of the pool so we always serve exactly `cap` questions.
      if (selected.length < cap) {
        const chosen = new Set(selected.map(q => String(q._id)));
        const rest = pool.filter(q => !chosen.has(String(q._id)));
        selected.push(...drawFreshFirst(rest, cap - selected.length));
      }
    } else {
      selected = pool;
    }

    if (quiz.shuffleQuestions !== false) selected = shuffle([...selected]);
    return selected;
  }

  // dynamic
  const size = Math.max(1, Number(quiz.size) || 8);
  const activeCodes = (quiz.quotients && quiz.quotients.length)
    ? quiz.quotients
    : configs.filter(c => c.active).map(c => c.code);
  const lq = langQuery(qLang);

  if (quiz.drawStrategy === "random") {
    const pool = await EightQTQuestion.find({ quotient: { $in: activeCodes }, active: true, ...lq }).lean();
    selected = drawFreshFirst(pool, size);
  } else {
    // "even": spread size across quotients; shuffle which quotients get the extras
    const codesShuffled = shuffle([...activeCodes]);
    const counts = distribute(size, codesShuffled.length);
    const buckets = await Promise.all(codesShuffled.map(async (code, i) => {
      if (counts[i] <= 0) return [];
      const pool = await EightQTQuestion.find({ quotient: code, active: true, ...lq }).lean();
      return drawFreshFirst(pool, counts[i]);
    }));
    selected = buckets.flat();
  }

  if (quiz.shuffleQuestions !== false) selected = shuffle(selected);
  return selected;
}

// ══════════════════════════════════════════════════════════════
// STEP 1 - LANDING PAGE
// GET /8qt
// ══════════════════════════════════════════════════════════════
// Shared handler for the landing page in a given language.
async function renderLanding(req, res, lang) {
  try {
    lang = normLang(lang);
    // Remember which language page we're on so the anonymous flow
    // (start -> profile -> POST) resolves the right language even though the
    // profile POST body may not carry it.
    if (req.session) {
      req.session.eightQTLang = lang;
      await req.session.save();
    }
    const configs = await EightQTConfig.find({ active: true })
      .sort({ displayOrder: 1 }).lean();

    // If a quiz was linked via ?quiz=, remember it for this session
    if (req.query.quiz && req.session) {
      req.session.eightQTQuizId = String(req.query.quiz);
      await req.session.save();
    }

    // A session quiz pick only applies on the page of its OWN language, so
    // switching /8qt <-> /8qt/sn cleanly resolves each language's default.
    let sessionRef = req.session?.eightQTQuizId || null;
    if (sessionRef) {
      const picked = await resolveActiveQuiz(sessionRef, lang);
      if (picked && normLang(picked.lang) !== lang) sessionRef = null; // ignore cross-lang pick
    }

    // Reflect the quiz that will actually be served (default or session pick).
    const quiz = await resolveActiveQuiz(sessionRef, lang);
    let totalQuestions;
    if (quiz && quiz.mode === "fixed") {
      const poolLen = (quiz.questionIds || []).length;
      const cap = Math.max(0, Number(quiz.size) || 0);
      totalQuestions = cap > 0 ? Math.min(cap, poolLen) : poolLen;
    } else if (quiz) {
      totalQuestions = Math.max(1, Number(quiz.size) || 8);
    } else {
      // Legacy fallback now serves a capped total (default 8), not per-quotient
      // counts. Show the smaller of that cap and how many questions actually
      // exist in this language (matching pre-partition docs with no lang field).
      const lq = langQuery(lang);
      const available = await EightQTQuestion.countDocuments({ active: true, ...lq });
      totalQuestions = Math.min(8, available) || 8;
    }
    const estimatedMinutes = Math.ceil(totalQuestions * 0.75); // ~45s per question

    // If already logged in and has an in-progress attempt, offer to resume
    let resumeCode = null;
    if (req.user) {
      const ongoing = await EightQTAttempt.findOne({
        userId: req.user._id,
        status: "in_progress"
      }).lean();
      if (ongoing) resumeCode = ongoing._id;
    }

    // Both languages render the SAME English landing template. The landing
    // wording stays English (for international readers); the language partition
    // still applies underneath - /8qt/sn serves the Shona default quiz and
    // Shona questions, only the landing page copy is English.
    res.render("8qt/landing", {
      configs,
      totalQuestions,
      estimatedMinutes,
      resumeCode,
      quiz: quiz || null,
      lang,
      langLabel: LANG_LABELS[lang],
      isShona: lang === "sn",
      user: req.user || null
    });
  } catch (err) {
    console.error("[8qt landing]", err);
    res.status(500).send("Error loading page");
  }
}

// GET /8qt        -> English landing
router.get("/", (req, res) => renderLanding(req, res, "en"));
// GET /8qt/sn     -> chiShona landing (its own default quiz + question pool)
router.get("/sn", (req, res) => renderLanding(req, res, "sn"));

// ══════════════════════════════════════════════════════════════
// ENTRY: Select a titled quiz, then go through the normal flow.
// GET /8qt/q/:slug  (shareable link for fixed / named quizzes)
// ══════════════════════════════════════════════════════════════
router.get("/q/:slug", async (req, res) => {
  try {
    const quiz = await EightQTQuiz.findOne({
      slug: String(req.params.slug || "").toLowerCase(),
      active: true
    }).lean();
    if (!quiz) return res.status(404).render("8qt/error", { message: "Quiz not found." });

    // Scheduling window: fail fast on the shared link with a clear message
    const now = new Date();
    if (quiz.opensAt && now < new Date(quiz.opensAt)) {
      return res.status(403).render("8qt/error", {
        message: `"${quiz.title}" opens on ${new Date(quiz.opensAt).toDateString()}. Please come back then.`
      });
    }
    if (quiz.closesAt && now > new Date(quiz.closesAt)) {
      return res.status(403).render("8qt/error", {
        message: `"${quiz.title}" closed on ${new Date(quiz.closesAt).toDateString()} and is no longer accepting attempts.`
      });
    }

    // Remember the choice for POST /profile
    if (req.session) {
      req.session.eightQTQuizId = String(quiz._id);
      await req.session.save();
    }
    // Land on the page matching the quiz's language so the UI + estimates match.
    return res.redirect(normLang(quiz.lang) === "sn" ? "/8qt/sn" : "/8qt");
  } catch (err) {
    console.error("[8qt quiz entry]", err);
    return res.status(500).render("8qt/error", { message: "Error opening quiz." });
  }
});

// ══════════════════════════════════════════════════════════════
// SHARED: Create an in-progress attempt for the current request.
// This is the single source of truth for turning a "start" action
// (anonymous, Google, or a legacy profile POST) into a live attempt.
// It performs quiz resolution, scheduling-window checks, retake policy,
// fresh-question exclusion, scoring denominators and attempt creation.
//
// The optional `profile` arg carries demographic data. It is now ALWAYS
// optional and NEVER blocks starting - participants can begin with an
// empty profile and (optionally) fill it in AFTER the test, on the
// results page, when they decide whether they want a certificate.
//
// Returns { ok:true, attempt, participantCode, quiz }
//      or { ok:false, status, error } for the caller to surface.
// ══════════════════════════════════════════════════════════════
async function createAttemptForRequest(req, { profile } = {}) {
  const configs = await EightQTConfig.find({ active: true })
    .sort({ displayOrder: 1 }).lean();
  if (!configs.length) {
    return { ok: false, status: 400, error: "Test not yet configured. Please check back soon." };
  }

  // Resolve which quiz to serve: explicit pick -> session -> per-lang default.
  const pageLang = normLang(req.body?.lang || req.query?.lang || req.session?.eightQTLang);
  let quizRef = req.body?.quiz || req.query?.quiz || req.session?.eightQTQuizId || null;
  // Ignore a stale session pick from the other language's page.
  if (quizRef && !req.body?.quiz && !req.query?.quiz) {
    const picked = await resolveActiveQuiz(quizRef, pageLang);
    if (picked && normLang(picked.lang) !== pageLang) quizRef = null;
  }
  const quiz = await resolveActiveQuiz(quizRef, pageLang);

  // ── Scheduling window: refuse new attempts outside [opensAt, closesAt] ──
  if (quiz) {
    const now = new Date();
    if (quiz.opensAt && now < new Date(quiz.opensAt)) {
      return { ok: false, status: 403, error: `"${quiz.title}" opens on ${new Date(quiz.opensAt).toDateString()}. Please come back then.` };
    }
    if (quiz.closesAt && now > new Date(quiz.closesAt)) {
      return { ok: false, status: 403, error: `"${quiz.title}" closed on ${new Date(quiz.closesAt).toDateString()} and is no longer accepting attempts.` };
    }
  }

  // ── Identity for retake policy: userId > session code > IP ──
  const identityOr = [];
  if (req.user?._id) identityOr.push({ userId: req.user._id });
  if (req.session?.eightQTParticipantCode) {
    identityOr.push({ participantCode: req.session.eightQTParticipantCode });
  }
  if (req.ip) identityOr.push({ attemptIp: req.ip });

  // ── Retake policy + fresh-question exclusion (per quiz) ──
  let excludeIds = null;
  if (quiz && identityOr.length) {
    const prior = await EightQTAttempt.find({
      quizId: quiz._id, status: "finished", $or: identityOr
    }).select("finishedAt questionIds").sort({ finishedAt: -1 }).limit(20).lean();

    if (prior.length) {
      const maxA = Number(quiz.maxAttemptsPerPerson) || 0;
      if (maxA > 0 && prior.length >= maxA) {
        return { ok: false, status: 429, error: `You have reached the maximum of ${maxA} attempt${maxA > 1 ? "s" : ""} for "${quiz.title}".` };
      }
      const coolDays = Number(quiz.retakeDays) || 0;
      if (coolDays > 0 && prior[0].finishedAt) {
        const nextAt = new Date(new Date(prior[0].finishedAt).getTime() + coolDays * 86400000);
        if (nextAt > new Date()) {
          return { ok: false, status: 429, error: `You recently completed "${quiz.title}". You can retake it from ${nextAt.toDateString()}.` };
        }
      }
      const fixedCap = Math.max(0, Number(quiz.size) || 0);
      const isSubsetDraw = quiz.mode !== "fixed" ||
        (fixedCap > 0 && (quiz.questionIds || []).length > fixedCap);
      if (isSubsetDraw && quiz.avoidRepeatQuestions !== false) {
        excludeIds = new Set();
        for (const p of prior) {
          for (const qid of (p.questionIds || [])) excludeIds.add(String(qid));
        }
      }
    }
  }

  // Draw questions (language-aware; never mix languages on a non-EN page)
  let questions;
  if (!quiz && pageLang !== "en") {
    questions = await buildQuestionSet(configs, pageLang);
  } else {
    questions = await buildQuizQuestionSet(quiz, configs, excludeIds);
  }
  if (!questions.length) {
    return { ok: false, status: 400, error: pageLang !== "en"
      ? "This assessment isn't available in this language yet. Please check back soon."
      : "No questions available yet. Please check back soon." };
  }

  // Per-quotient max for THIS served set (correct denominator for any size/mode)
  const quotientMax = computeQuotientMax(questions);

  const optionsOrder = questions.map(q =>
    (quiz && quiz.shuffleOptions === false)
      ? [...Array(q.options.length).keys()]
      : shuffle([...Array(q.options.length).keys()])
  );

  // Identity: Google user -> no code; anonymous -> unique participant code.
  let participantCode = req.session?.eightQTParticipantCode || null;
  let userId = req.user?._id || null;
  if (userId) participantCode = null;
  if (!userId && !participantCode) {
    for (let i = 0; i < 10; i++) {
      const c = generateParticipantCode();
      const exists = await EightQTAttempt.findOne({ participantCode: c }).lean();
      if (!exists) { participantCode = c; break; }
    }
    if (!participantCode) participantCode = `PIQ-${Date.now()}-X`;
  }

  const displayName = participantCode ? generateDisplayName(participantCode) : null;

  const attemptDoc = {
    userId,
    participantName: displayName,
    profile: {
      firstName: profile?.firstName?.trim() || "",
      country:   profile?.country?.trim()   || "",
      sector:    profile?.sector?.trim()    || ""
    },
    questionIds: questions.map(q => q._id),
    optionsOrder,
    quizId: quiz?._id || null,
    quizTitle: quiz?.title || null,
    quotientMax,
    status: "in_progress",
    startedAt: new Date(),
    attemptIp: req.ip,
    referrer: req.get("referer") || null
  };
  if (participantCode) attemptDoc.participantCode = participantCode;
  const attempt = await EightQTAttempt.create(attemptDoc);

  if (req.session) {
    req.session.eightQTAttemptId = String(attempt._id);
    if (participantCode) req.session.eightQTParticipantCode = participantCode;
    await req.session.save();
  }

  return { ok: true, attempt, participantCode, quiz };
}

// If this identity already has a live (in_progress) attempt, return it so a
// second "start" click resumes instead of spawning a duplicate attempt.
async function findResumableAttempt(req) {
  const or = [];
  if (req.user?._id) or.push({ userId: req.user._id });
  if (req.session?.eightQTParticipantCode) {
    or.push({ participantCode: req.session.eightQTParticipantCode });
  }
  if (!or.length) return null;
  return await EightQTAttempt.findOne({ status: "in_progress", $or: or })
    .sort({ startedAt: -1 }).lean();
}

// ══════════════════════════════════════════════════════════════
// STEP 2 - IDENTITY: Anonymous start
// POST /8qt/start/anonymous
//
// CHANGED: this now creates the attempt and drops the participant
// STRAIGHT into question 1. No pre-test details form. Demographics /
// certificate name are collected AFTER the test (results page + cert form).
// ══════════════════════════════════════════════════════════════
router.post("/start/anonymous", async (req, res) => {
  try {
    // Resume a live attempt for this session instead of duplicating it.
    const resumable = await findResumableAttempt(req);
    if (resumable) {
      return res.json({ ok: true, participantCode: resumable.participantCode || null, redirect: `/8qt/test/${resumable._id}` });
    }

    const result = await createAttemptForRequest(req, {});
    if (!result.ok) {
      return res.status(result.status || 400).json({ error: result.error });
    }
    return res.json({
      ok: true,
      participantCode: result.participantCode,
      redirect: `/8qt/test/${result.attempt._id}`
    });
  } catch (err) {
    console.error("[8qt start/anonymous]", err);
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// STEP 2 - IDENTITY: Generic start (used after Google auth, and as a
// plain GET entry). Creates the attempt for the current identity and
// redirects straight to the test. Resumes any live attempt first.
// GET /8qt/start
// ══════════════════════════════════════════════════════════════
router.get("/start", async (req, res) => {
  try {
    const resumable = await findResumableAttempt(req);
    if (resumable) return res.redirect(`/8qt/test/${resumable._id}`);

    const result = await createAttemptForRequest(req, {});
    if (!result.ok) {
      return res.status(result.status || 400).render("8qt/error", { message: result.error });
    }
    return res.redirect(`/8qt/test/${result.attempt._id}`);
  } catch (err) {
    console.error("[8qt start]", err);
    return res.status(500).render("8qt/error", { message: "Could not start the assessment. Please try again." });
  }
});

// STEP 2 - IDENTITY: Return with code
// POST /8qt/resume
router.post("/resume", async (req, res) => {
  try {
    const { code } = req.body;
    if (!code) return res.status(400).json({ error: "Code required" });

    // Normalise - codes stored uppercase, user may type any case
    const normCode = code.trim().toUpperCase();
    const attempt = await EightQTAttempt.findOne({ participantCode: new RegExp("^" + normCode + "$", "i") }).lean();
    if (!attempt) return res.status(404).json({ error: "Code not found. Please check and try again." });

    req.session.eightQTParticipantCode = normCode;
    await req.session.save();

    if (attempt.status === "finished") {
      return res.json({ ok: true, redirect: `/8qt/results/${attempt._id}` });
    }
    return res.json({ ok: true, redirect: `/8qt/test/${attempt._id}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// STEP 2 - IDENTITY: Google (existing auth infrastructure)
// GET /8qt/google - sets session marker and redirects to /auth/google
router.get("/google", (req, res) => {
  req.session.signupSource = "8qt";
  // After Google auth, start immediately (no pre-test details form).
  req.session.returnTo = "/8qt/start";
  req.session.save(() => res.redirect("/auth/google"));
});

// ══════════════════════════════════════════════════════════════
// STEP 3 - PRE-TEST OPTIONAL PROFILE
// GET  /8qt/profile
// POST /8qt/profile
// ══════════════════════════════════════════════════════════════
// GET /8qt/profile
// DEPRECATED as a user-facing step. The pre-test details form has been
// removed from the flow (it asked people for details BEFORE they'd even
// seen the test). Any old link/bookmark to it now just starts the test.
router.get("/profile", (req, res) => res.redirect("/8qt/start"));

// POST /8qt/profile
// Kept ONLY for backward compatibility (e.g. a stale cached profile page).
// It now delegates to the shared helper - the profile fields remain fully
// optional and no longer gate the test.
router.post("/profile", async (req, res) => {
  try {
    const { firstName, country, sector } = req.body;

    const resumable = await findResumableAttempt(req);
    if (resumable) {
      return res.json({ ok: true, attemptId: resumable._id, participantCode: resumable.participantCode || null, redirect: `/8qt/test/${resumable._id}` });
    }

    const result = await createAttemptForRequest(req, { profile: { firstName, country, sector } });
    if (!result.ok) {
      return res.status(result.status || 400).json({ error: result.error });
    }
    res.json({
      ok: true,
      attemptId: result.attempt._id,
      participantCode: result.participantCode,
      redirect: `/8qt/test/${result.attempt._id}`
    });
  } catch (err) {
    console.error("[8qt profile/create]", err);
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// STEP 4 - THE TEST
// GET /8qt/test/:attemptId
// ══════════════════════════════════════════════════════════════
router.get("/test/:attemptId", async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findById(req.params.attemptId)
      .populate("questionIds")
      .lean();

    if (!attempt) return res.status(404).render("8qt/error", { message: "Test session not found." });
    if (attempt.status === "finished") return res.redirect(`/8qt/results/${attempt._id}`);

    // Security: only the owner can access
    const sessionCode = req.session?.eightQTParticipantCode;
    const sessionAttemptId = req.session?.eightQTAttemptId;
    const isOwner =
      (req.user && attempt.userId && String(attempt.userId) === String(req.user._id)) ||
      (sessionCode && attempt.participantCode === sessionCode) ||
      (sessionAttemptId && String(attempt._id) === sessionAttemptId);

    if (!isOwner) return res.status(403).render("8qt/error", { message: "Access denied." });

    // Figure out which question to show (first unanswered)
    const answeredIds = new Set(attempt.answers.map(a => String(a.questionId)));
    const questions = attempt.questionIds; // populated
    const currentIndex = questions.findIndex(q => !answeredIds.has(String(q._id)));

    if (currentIndex === -1) {
      // All answered - push to submit
      return res.redirect(`/8qt/submit/${attempt._id}`);
    }

    const currentQ = questions[currentIndex];
    // Apply randomised option order for this question
    const optOrder = attempt.optionsOrder[currentIndex] || currentQ.options.map((_, i) => i);
    const shuffledOptions = optOrder.map(i => ({ ...currentQ.options[i], originalIndex: i }));

    res.render("8qt/test", {
      attempt: { _id: attempt._id, participantCode: attempt.participantCode },
      question: {
        _id: currentQ._id,
        text: currentQ.text,
        options: shuffledOptions
      },
      currentIndex,
      totalQuestions: questions.length,
      progress: Math.round((currentIndex / questions.length) * 100),
      answeredCount: answeredIds.size
    });
  } catch (err) {
    console.error("[8qt test get]", err);
    res.status(500).render("8qt/error", { message: "Error loading question." });
  }
});

// POST /8qt/test/:attemptId/answer - save one answer, redirect to next
router.post("/test/:attemptId/answer", async (req, res) => {
  try {
    const { questionId, selectedIndex } = req.body;
    if (!questionId || selectedIndex === undefined) {
      return res.status(400).json({ error: "Missing answer data" });
    }

    const attempt = await EightQTAttempt.findById(req.params.attemptId);
    if (!attempt || attempt.status === "finished") {
      return res.status(400).json({ error: "Invalid attempt" });
    }

    // Already answered this question?
    const alreadyAnswered = attempt.answers.find(
      a => String(a.questionId) === String(questionId)
    );
    if (alreadyAnswered) {
      return res.json({ ok: true, redirect: `/8qt/test/${attempt._id}` });
    }

    // Load question to get scores for selected option
    const question = await EightQTQuestion.findById(questionId).lean();
    if (!question) return res.status(404).json({ error: "Question not found" });

    const idx = Number(selectedIndex);
    // selectedIndex is the SHUFFLED index; resolve back to original
    const qIndex = attempt.questionIds.findIndex(
      id => String(id) === String(questionId)
    );
    const optOrder = attempt.optionsOrder[qIndex] || question.options.map((_, i) => i);
    const originalIndex = optOrder[idx] ?? idx;

    const selectedOption = question.options[originalIndex];
    const scores = selectedOption?.scores || {};

    attempt.answers.push({
      questionId: question._id,
      quotient: question.quotient,
      selectedIndex: originalIndex,
      scores
    });

    await attempt.save();

    // Check if all questions answered
    if (attempt.answers.length >= attempt.questionIds.length) {
      return res.json({ ok: true, redirect: `/8qt/submit/${attempt._id}` });
    }

    res.json({ ok: true, redirect: `/8qt/test/${attempt._id}` });
  } catch (err) {
    console.error("[8qt answer]", err);
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// STEP 5 - SUBMIT & SCORE
// GET /8qt/submit/:attemptId (triggered after last answer)
// ══════════════════════════════════════════════════════════════
router.get("/submit/:attemptId", async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findById(req.params.attemptId);
    if (!attempt) return res.status(404).render("8qt/error", { message: "Attempt not found" });
    if (attempt.status === "finished") return res.redirect(`/8qt/results/${attempt._id}`);

    // Load active configs for scoring context
    const configs = await EightQTConfig.find({ active: true })
      .sort({ displayOrder: 1 }).lean();

    // Compute scores (uses this attempt's stored per-quotient max when present)
    const quotientScores = computeQuotientScores(attempt.answers, configs, attempt.quotientMax);

    // Dominant/edge first (tie-broken), then match archetype AGAINST that
    // dominant so the archetype always fits this attempt's actual result.
    const { dominant, edge } = getDominantAndEdge(quotientScores);
    const archetype = await matchArchetype(quotientScores, dominant);

    // Save results
    attempt.quotientScores = quotientScores;
    attempt.archetypeId = archetype?._id || null;
    attempt.archetypeName = archetype?.name || "CRIPFCnt Navigator";
    attempt.dominantQuotient = dominant;
    attempt.developmentEdge = edge;
    attempt.status = "finished";
    attempt.finishedAt = new Date();
    await attempt.save();

    res.redirect(`/8qt/results/${attempt._id}`);
  } catch (err) {
    console.error("[8qt submit]", err);
    res.status(500).render("8qt/error", { message: "Error calculating results." });
  }
});

// ══════════════════════════════════════════════════════════════
// STEP 6 - RESULTS PAGE
// GET /8qt/results/:attemptId
// ══════════════════════════════════════════════════════════════
router.get("/results/:attemptId", async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findById(req.params.attemptId)
      .populate("archetypeId")
      .lean();

    if (!attempt) return res.status(404).render("8qt/error", { message: "Results not found." });
    if (attempt.status !== "finished") return res.redirect(`/8qt/test/${attempt._id}`);

    const template = await EightQTCertTemplate.findOne({ active: true }).lean();
    const archetype = attempt.archetypeId;

    // Build dominant/edge config descriptions
    const configs = await EightQTConfig.find({ active: true }).lean();
    const configMap = {};
    for (const c of configs) configMap[c.code] = c;

    const dominantConfig = configMap[attempt.dominantQuotient] || null;
    const edgeConfig = configMap[attempt.developmentEdge] || null;

    // Share URL
    const shareUrl = `${process.env.SITE_URL || ""}/8qt/results/${attempt._id}`;
    const publicProfileUrl = attempt.profilePublic ? shareUrl : null;

    // Ownership: results are shareable, so a public visitor may open someone
    // else's results. Only the owner sees (and can save) the optional details
    // card, and only while those details haven't been captured yet.
    const sessionCode = req.session?.eightQTParticipantCode;
    const sessionAttemptId = req.session?.eightQTAttemptId;
    const isOwner =
      (req.user && attempt.userId && String(attempt.userId) === String(req.user._id)) ||
      (sessionCode && attempt.participantCode === sessionCode) ||
      (sessionAttemptId && String(attempt._id) === sessionAttemptId);

    const p = attempt.profile || {};
    const hasProfile = !!(p.firstName || p.country || p.sector);
    // Don't nag once a cert has been requested/issued (name already collected).
    const certDone = ["requested", "paid", "issued"].includes(attempt.certificateStatus);
    const showProfilePrompt = !!isOwner && !hasProfile && !certDone;

    res.render("8qt/results", {
      attempt,
      archetype,
      quotientScores: attempt.quotientScores || [],
      dominantConfig,
      edgeConfig,
      template,
      shareUrl,
      publicProfileUrl,
      certStatus: attempt.certificateStatus,
      participantCode: attempt.participantCode,
      displayName: attempt.participantName,
      isOwner: !!isOwner,
      showProfilePrompt,
      user: req.user || null
    });
  } catch (err) {
    console.error("[8qt results]", err);
    res.status(500).render("8qt/error", { message: "Error loading results." });
  }
});

// ══════════════════════════════════════════════════════════════
// STEP 6b - OPTIONAL POST-TEST PROFILE (from the results page)
// POST /8qt/results/:attemptId/profile
//
// Replaces the old pre-test details form. Fully optional, non-blocking,
// AJAX-only. Captures demographics AFTER the test so they never stand
// between a participant and question 1. firstName here also pre-fills the
// certificate request form if they go on to request one.
// ══════════════════════════════════════════════════════════════
router.post("/results/:attemptId/profile", async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findById(req.params.attemptId);
    if (!attempt) return res.status(404).json({ error: "Attempt not found" });

    // Only the owner may update the profile.
    const sessionCode = req.session?.eightQTParticipantCode;
    const sessionAttemptId = req.session?.eightQTAttemptId;
    const isOwner =
      (req.user && attempt.userId && String(attempt.userId) === String(req.user._id)) ||
      (sessionCode && attempt.participantCode === sessionCode) ||
      (sessionAttemptId && String(attempt._id) === sessionAttemptId);
    if (!isOwner) return res.status(403).json({ error: "Access denied." });

    const { firstName, country, sector } = req.body;
    const prev = attempt.profile || {};
    attempt.profile = {
      firstName: (firstName ?? prev.firstName ?? "").toString().trim(),
      country:   (country   ?? prev.country   ?? "").toString().trim(),
      sector:    (sector    ?? prev.sector    ?? "").toString().trim()
    };
    await attempt.save();

    res.json({ ok: true, profile: attempt.profile });
  } catch (err) {
    console.error("[8qt results profile]", err);
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// STEP 6c - SHAREABLE QUIZ REVIEW (public, by link)
// GET /8qt/review/:attemptId          -> graded review (marks best vs chosen)
// GET /8qt/review/:attemptId/neutral  -> neutral review (no right/wrong marks)
//
// These are standalone, self-contained branded pages (no layout coupling),
// mirroring the admin answer-by-answer review so a finished attempt can be
// shared by link. Two versions:
//   graded  - same marking as the admin drawer: best option, chosen option,
//             per-question verdict, and an accuracy summary.
//   neutral - shows ONLY what the participant chose. No "best" answer is
//             revealed, nothing is marked right/wrong, no accuracy summary.
//             Safe to share with participants/third parties.
// Results pages are already shareable by attempt id, so these follow the same
// open-by-link model (attempt ids are unguessable Mongo ObjectIds). Nothing
// here changes the existing admin review route or any scoring/payment flow.
// ══════════════════════════════════════════════════════════════

// Minimal HTML escaper for admin-authored question/option text on a public page
function _esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Build the answer-by-answer rows for an attempt (server-side mirror of the
// admin attempt-detail logic, so both stay consistent).
async function buildReviewData(attempt) {
  const questionIds = (attempt.answers || []).map(a => a.questionId);
  const questions = questionIds.length
    ? await EightQTQuestion.find({ _id: { $in: questionIds } }).lean()
    : [];
  const questionMap = {};
  for (const q of questions) questionMap[String(q._id)] = q;

  const answerMap = {};
  for (const a of (attempt.answers || [])) answerMap[String(a.questionId)] = a;

  const rows = [];
  const served = attempt.questionIds || [];
  for (let i = 0; i < served.length; i++) {
    const qid = String(served[i]);
    const q = questionMap[qid];
    if (!q) continue;

    const answer = answerMap[qid] || null;
    const optOrder = attempt.optionsOrder?.[i] || q.options.map((_, idx) => idx);

    // Best option = highest points toward this question's primary quotient
    const primaryQ = q.quotient;
    let bestOrigIdx = 0, bestPts = -1;
    for (let oi = 0; oi < q.options.length; oi++) {
      const pts = Number(q.options[oi].scores?.[primaryQ] || 0);
      if (pts > bestPts) { bestPts = pts; bestOrigIdx = oi; }
    }

    const displayOptions = optOrder.map(origIdx => {
      const opt = q.options[origIdx] || { text: "", scores: {} };
      const totalPts = Object.values(opt.scores || {}).reduce((s, v) => s + Number(v), 0);
      return {
        text: opt.text,
        totalPoints: totalPts,
        isBest: origIdx === bestOrigIdx,
        wasChosen: answer ? answer.selectedIndex === origIdx : false
      };
    });

    const earnedPts = answer
      ? Object.values(answer.scores || {}).reduce((s, v) => s + Number(v), 0) : 0;
    const isCorrect = answer ? answer.selectedIndex === bestOrigIdx : null;

    rows.push({
      questionNumber: i + 1,
      quotient: q.quotient,
      text: q.text,
      isBlended: q.isBlended,
      options: displayOptions,
      skipped: !answer,
      isCorrect,
      earnedPts
    });
  }

  const answered = rows.filter(r => !r.skipped).length;
  const correct = rows.filter(r => r.isCorrect === true).length;
  const incorrect = rows.filter(r => r.isCorrect === false).length;
  const accuracy = answered > 0 ? Math.round((correct / answered) * 100) : 0;

  return { rows, summary: { answered, correct, incorrect, accuracy } };
}

// Render a full standalone review page. mode = "graded" | "neutral".
function renderReviewPage({ attempt, rows, summary, mode, siteUrl }) {
  const neutral = mode === "neutral";
  const name = attempt.certificateName || attempt.participantName || "Participant";
  const quizTitle = attempt.quizTitle || (attempt.quizId && attempt.quizId.title) || "CRIPFCnt 8 Quotients Assessment";
  const gradedUrl  = `${siteUrl}/8qt/review/${attempt._id}`;
  const neutralUrl = `${siteUrl}/8qt/review/${attempt._id}/neutral`;
  const thisUrl = neutral ? neutralUrl : gradedUrl;

  // Quotient score strip (the participant's own result - shown in both modes;
  // it does not mark any answer right or wrong).
  const scoreBars = (attempt.quotientScores || []).map(s => `
    <div class="score-row">
      <span class="s-code">${_esc(s.code)}</span>
      <span class="s-name">${_esc(s.name || s.code)}</span>
      <div class="s-bar-wrap"><div class="s-bar" style="width:${Number(s.score) || 0}%"></div></div>
      <span class="s-score">${Number(s.score) || 0}</span>
      <span class="s-band">${_esc(s.band || "")}</span>
    </div>`).join("");

  // Per-question cards
  const questionCards = rows.map(row => {
    const opts = row.options.map(opt => {
      let cls = "", icon = "&#9675;", badge = "";
      if (neutral) {
        // Neutral: only the participant's choice is marked, no right/wrong.
        if (opt.wasChosen) { cls = "opt-chosen"; icon = "&#9679;"; badge = '<span class="opt-badge opt-badge-chosen">Your response</span>'; }
      } else {
        // Graded: reveal best + mark chosen correct/incorrect.
        if (opt.wasChosen && opt.isBest)      { cls = "opt-best";         icon = "&#10003;"; badge = '<span class="opt-badge opt-badge-ok">Your response · best</span>'; }
        else if (opt.wasChosen && !opt.isBest){ cls = "opt-chosen-wrong"; icon = "&#10007;"; badge = '<span class="opt-badge opt-badge-no">Your response</span>'; }
        else if (opt.isBest)                  { cls = "opt-best-faint";   icon = "&#9675;";  badge = '<span class="opt-badge opt-badge-best">Best option</span>'; }
      }
      const pts = (!neutral && opt.totalPoints > 0) ? `<span class="opt-pts">${opt.totalPoints}pt</span>` : "";
      return `<div class="opt ${cls}">
          <span class="opt-icon">${icon}</span>
          <span class="opt-text">${_esc(opt.text)}</span>
          ${badge}${pts}
        </div>`;
    }).join("");

    let verdict = "";
    if (neutral) {
      verdict = row.skipped ? `<div class="verdict verdict-skip">Not answered</div>` : "";
    } else {
      verdict = row.skipped
        ? `<div class="verdict verdict-skip">Not answered</div>`
        : row.isCorrect
          ? `<div class="verdict verdict-ok">&#10003; Best option chosen (+${row.earnedPts} pts)</div>`
          : `<div class="verdict verdict-no">&#10007; A higher-scoring option was available</div>`;
    }

    return `<div class="qcard">
        <div class="qhead">
          <span class="qnum">Q${row.questionNumber}</span>
          <span class="qchip">${_esc(row.quotient)}</span>
          ${row.isBlended ? '<span class="qchip qchip-blend">blend</span>' : ""}
          ${row.skipped ? '<span class="qchip qchip-skip">skipped</span>' : ""}
        </div>
        <div class="qtext">${_esc(row.text)}</div>
        <div class="opts">${opts}</div>
        ${verdict}
      </div>`;
  }).join("");

  const summaryBlock = neutral ? "" : `
      <div class="summary">
        <div class="sum-cell"><div class="sum-val">${summary.accuracy}%</div><div class="sum-label">Best-option rate</div></div>
        <div class="sum-cell"><div class="sum-val" style="color:var(--green)">${summary.correct}</div><div class="sum-label">Best chosen</div></div>
        <div class="sum-cell"><div class="sum-val" style="color:var(--dark)">${summary.incorrect}</div><div class="sum-label">Other choice</div></div>
      </div>`;

  const legend = neutral ? "" : `
      <div class="legend">
        <span><span class="lg lg-ok">&#10003;</span> best option chosen</span>
        <span><span class="lg lg-no">&#10007;</span> a higher-scoring option existed</span>
        <span><span class="lg lg-best">&#9675;</span> best option (not chosen)</span>
      </div>`;

  // Share controls: the neutral page only ever offers its own (neutral) link,
  // so sharing it never exposes the graded answers. The graded page offers both.
  const shareBtns = neutral
    ? `<button class="sbtn sbtn-navy" data-copy="${neutralUrl}">Copy link</button>`
    : `<button class="sbtn sbtn-navy" data-copy="${gradedUrl}">Copy this (graded) link</button>
       <button class="sbtn sbtn-gold" data-copy="${neutralUrl}">Copy neutral link</button>
       <a class="sbtn sbtn-outline" href="${neutralUrl}" target="_blank" rel="noopener">Open neutral version →</a>`;

  const kicker = neutral ? "Response Review" : "Answer Review";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${_esc(name)} · Quiz Review · CRIPFCnt 8QT</title>
  <link href="https://fonts.googleapis.com/css2?family=Crimson+Pro:ital,wght@0,400;0,600;0,700;1,400&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    :root{--navy:#1E3A5F;--navy-dark:#0F1C2E;--gold:#C9A961;--gold-light:#E5D4A6;--white:#fff;--light:#F8F9FA;--border:#E9ECEF;--text:#212529;--dark:#495057;--green:#059669;--red:#dc2626}
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'Inter',sans-serif;background:var(--light);color:var(--text)}
    .header{background:linear-gradient(135deg,var(--navy-dark),var(--navy));color:var(--white);padding:40px 5% 44px;text-align:center}
    .kicker{font-size:.7rem;letter-spacing:3px;text-transform:uppercase;color:var(--gold);font-weight:600;margin-bottom:10px}
    .header h1{font-family:'Crimson Pro',serif;font-size:clamp(1.6rem,4vw,2.4rem);font-weight:700;margin-bottom:6px}
    .header .sub{color:var(--gold-light);font-size:.9rem}
    .header .meta{color:rgba(255,255,255,.7);font-size:.8rem;margin-top:10px}
    .page{max-width:820px;margin:0 auto;padding:28px 5% 80px}
    .card{background:var(--white);border-radius:12px;padding:24px;border:1px solid var(--border);box-shadow:0 2px 8px rgba(30,58,95,.06);margin-bottom:20px}
    .card-title{font-size:.7rem;letter-spacing:2px;text-transform:uppercase;color:var(--gold);font-weight:600;margin-bottom:14px}

    .summary{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:20px}
    .sum-cell{background:var(--white);border:1px solid var(--border);border-radius:10px;padding:14px;text-align:center}
    .sum-val{font-size:1.7rem;font-weight:700;color:var(--navy);line-height:1}
    .sum-label{font-size:.66rem;text-transform:uppercase;letter-spacing:.8px;color:var(--dark);margin-top:6px}

    .score-row{display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid var(--border)}
    .score-row:last-child{border-bottom:none}
    .s-code{font-size:.7rem;font-weight:700;color:var(--navy);width:40px}
    .s-name{flex:1;font-size:.82rem;color:var(--text)}
    .s-bar-wrap{width:90px;height:6px;background:var(--border);border-radius:99px;overflow:hidden;flex-shrink:0}
    .s-bar{height:100%;border-radius:99px;background:var(--navy)}
    .s-score{font-size:.8rem;font-weight:700;color:var(--navy);width:34px;text-align:right}
    .s-band{font-size:.68rem;color:var(--dark);width:90px;text-align:right}

    .qcard{padding:16px 0;border-bottom:1px solid var(--border)}
    .qcard:last-child{border-bottom:none}
    .qhead{display:flex;align-items:center;gap:8px;margin-bottom:8px}
    .qnum{font-size:.68rem;font-weight:600;color:var(--dark);background:var(--light);padding:2px 8px;border-radius:4px}
    .qchip{font-size:.66rem;font-weight:700;padding:2px 8px;border-radius:4px;background:#eff6ff;color:var(--navy)}
    .qchip-blend{background:#fdf8ef;color:#b8943a}
    .qchip-skip{background:var(--light);color:var(--dark)}
    .qtext{font-family:'Crimson Pro',serif;font-size:1.05rem;font-weight:600;color:var(--navy);line-height:1.45;margin-bottom:12px}
    .opts{display:flex;flex-direction:column;gap:7px}
    .opt{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border:1.5px solid var(--border);border-radius:9px;font-size:.88rem;line-height:1.45;background:var(--white)}
    .opt-chosen{border-color:#bfdbfe;background:#eff6ff}
    .opt-best{border-color:#a7f3d0;background:#ecfdf5}
    .opt-best-faint{border-color:#a7f3d0;background:#f6fffb}
    .opt-chosen-wrong{border-color:#fecaca;background:#fef2f2}
    .opt-icon{flex-shrink:0;font-size:.95rem;color:var(--dark);margin-top:1px}
    .opt-best .opt-icon,.opt-best-faint .opt-icon{color:var(--green)}
    .opt-chosen-wrong .opt-icon{color:var(--red)}
    .opt-chosen .opt-icon{color:var(--navy)}
    .opt-text{flex:1}
    .opt-badge{font-size:.6rem;font-weight:700;text-transform:uppercase;letter-spacing:.5px;padding:2px 7px;border-radius:20px;white-space:nowrap;flex-shrink:0;align-self:center}
    .opt-badge-chosen{background:var(--navy);color:#fff}
    .opt-badge-ok{background:#d1fae5;color:#065f46}
    .opt-badge-no{background:#fee2e2;color:#991b1b}
    .opt-badge-best{background:#d1fae5;color:#065f46}
    .opt-pts{font-size:.68rem;color:var(--dark);flex-shrink:0;align-self:center}
    .verdict{font-size:.74rem;font-weight:600;margin-top:8px}
    .verdict-ok{color:var(--green)}
    .verdict-no{color:var(--red)}
    .verdict-skip{color:var(--dark)}
    .legend{display:flex;gap:16px;flex-wrap:wrap;font-size:.72rem;color:var(--dark);margin-bottom:14px}
    .legend .lg{font-weight:700;margin-right:3px}
    .lg-ok{color:var(--green)}.lg-no{color:var(--red)}.lg-best{color:var(--green)}

    .share{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
    .sbtn{padding:.6rem 1.1rem;border-radius:8px;font-size:.82rem;font-weight:600;cursor:pointer;border:none;text-decoration:none;display:inline-flex;align-items:center;font-family:'Inter',sans-serif;transition:all .15s}
    .sbtn-navy{background:var(--navy);color:#fff}.sbtn-navy:hover{background:var(--navy-dark)}
    .sbtn-gold{background:var(--gold);color:var(--navy-dark)}.sbtn-gold:hover{background:#b8943a}
    .sbtn-outline{background:transparent;color:var(--navy);border:1.5px solid var(--border)}.sbtn-outline:hover{border-color:var(--navy)}
    .note{font-size:.74rem;color:var(--dark);margin-top:10px;line-height:1.5}
    .foot{text-align:center;font-size:.72rem;color:var(--dark);opacity:.7;padding:8px 5% 40px;line-height:1.6}
    @media(max-width:560px){.summary{grid-template-columns:repeat(3,1fr)}.s-name{display:none}}
  </style>
</head>
<body>
  <div class="header">
    <div class="kicker">${kicker}</div>
    <h1>${_esc(name)}</h1>
    <div class="sub">${_esc(quizTitle)}</div>
    <div class="meta">${_esc(attempt.archetypeName || "")}${attempt.dominantQuotient ? " · " + _esc(attempt.dominantQuotient) + " dominant" : ""}</div>
  </div>

  <div class="page">

    <div class="card">
      <div class="card-title">Share this review</div>
      <div class="share">${shareBtns}</div>
      ${neutral
        ? '<p class="note">This is the neutral version: it shows what the participant chose, without marking any answer right or wrong.</p>'
        : '<p class="note">The graded link marks the best option on each question. The neutral link hides all right/wrong marking &mdash; share that one with participants.</p>'}
    </div>

    ${summaryBlock}

    ${scoreBars ? `<div class="card"><div class="card-title">Quotient scores</div>${scoreBars}</div>` : ""}

    <div class="card">
      <div class="card-title">${neutral ? "Responses" : "Answer by answer"}</div>
      ${legend}
      ${questionCards || '<p style="color:var(--dark);font-size:.85rem">No answers recorded.</p>'}
    </div>

  </div>

  <div class="foot">
    CRIPFCnt 8 Quotients Assessment &mdash; a Placement Intelligence profile, not a graded academic qualification.
  </div>

  <script>
    document.querySelectorAll('.sbtn[data-copy]').forEach(function(b){
      b.addEventListener('click', function(){
        var url = b.getAttribute('data-copy');
        var done = function(){ var t = b.textContent; b.textContent = '\\u2713 Copied'; setTimeout(function(){ b.textContent = t; }, 1600); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(done, function(){ window.prompt('Copy this link:', url); });
        } else { window.prompt('Copy this link:', url); }
      });
    });
  </script>
</body>
</html>`;
}

async function _serveReview(req, res, mode) {
  try {
    if (!mongoose.isValidObjectId(req.params.attemptId)) {
      return res.status(404).render("8qt/error", { message: "Review not found." });
    }
    const attempt = await EightQTAttempt.findById(req.params.attemptId)
      .populate("quizId", "title slug")
      .lean();
    if (!attempt) return res.status(404).render("8qt/error", { message: "Review not found." });
    if (attempt.status !== "finished") {
      return res.status(404).render("8qt/error", { message: "This assessment has not been completed yet, so there is no review to show." });
    }

    const { rows, summary } = await buildReviewData(attempt);
    const siteUrl = process.env.SITE_URL || `${req.protocol}://${req.get("host")}`;
    const html = renderReviewPage({ attempt, rows, summary, mode, siteUrl });
    res.set("Content-Type", "text/html; charset=utf-8");
    return res.send(html);
  } catch (err) {
    console.error("[8qt review]", err);
    return res.status(500).render("8qt/error", { message: "Error loading review." });
  }
}

// Neutral registered first (distinct path depth, but explicit for clarity).
router.get("/review/:attemptId/neutral", (req, res) => _serveReview(req, res, "neutral"));
router.get("/review/:attemptId", (req, res) => _serveReview(req, res, "graded"));

// ══════════════════════════════════════════════════════════════
// STEP 7 - CERTIFICATE REQUEST FORM
// GET  /8qt/certificate/:attemptId
// POST /8qt/certificate/:attemptId
// ══════════════════════════════════════════════════════════════
router.get("/certificate/:attemptId", async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findById(req.params.attemptId).lean();
    if (!attempt || attempt.status !== "finished") {
      return res.redirect(`/8qt/${attempt ? `results/${attempt._id}` : ""}`);
    }

    const template = await EightQTCertTemplate.findOne({ active: true }).lean();

    res.render("8qt/cert_request", {
      attempt,
      template,
      user: req.user || null,
      prices: {
        standard: template ? (template.standardPriceCents / 100).toFixed(2) : "9.99",
        premium: template ? (template.premiumPriceCents / 100).toFixed(2) : "24.99"
      },
      error: null
    });
  } catch (err) {
    res.status(500).render("8qt/error", { message: "Error loading certificate page." });
  }
});

router.post("/certificate/:attemptId", async (req, res) => {
  try {
    const { fullName, email, orgName, tier, makePublic } = req.body;
    if (!fullName || !email) {
      return res.status(400).json({ error: "Full name and email are required." });
    }

    const attempt = await EightQTAttempt.findById(req.params.attemptId);
    if (!attempt || attempt.status !== "finished") {
      return res.status(400).json({ error: "Invalid attempt" });
    }

    // Already issued?
    if (attempt.certificateStatus === "issued") {
      return res.json({ ok: true, redirect: `/8qt/results/${attempt._id}` });
    }

    // Update request details
    attempt.certificateName = fullName.trim();
    attempt.certificateEmail = email.trim().toLowerCase();
    attempt.certificateOrg = orgName?.trim() || "";
    attempt.profilePublic = makePublic === "true" || makePublic === "on";
    attempt.certificateStatus = "requested";
    attempt.certificateRequestedAt = new Date();
    await attempt.save();

    // Optional: convert anonymous to registered
    if (!attempt.userId && req.body.password && email) {
      try {
        const existing = await User.findOne({ email: email.toLowerCase() }).lean();
        if (!existing) {
          const newUser = new User({
            email: email.toLowerCase(),
            firstName: fullName.split(" ")[0],
            lastName: fullName.split(" ").slice(1).join(" "),
            role: "parent",
            consumerEnabled: true,
            needsPasswordSetup: false
          });
          await newUser.setPassword(req.body.password);
          newUser.username = await User.createUniqueUsername(
            newUser.firstName, newUser.lastName
          );
          await newUser.save();
          // Link attempt to new user
          attempt.userId = newUser._id;
          await attempt.save();
          console.log(`[8qt] Converted anonymous to registered: ${email}`);
        }
      } catch (e) {
        console.warn("[8qt] user conversion failed:", e.message);
      }
    }

    // Proceed to Stripe
    res.json({ ok: true, redirect: `/8qt/checkout/${attempt._id}?tier=${tier || "standard"}` });
  } catch (err) {
    console.error("[8qt cert request]", err);
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// STEP 8 - STRIPE CHECKOUT
// GET /8qt/checkout/:attemptId
// ══════════════════════════════════════════════════════════════
router.get("/checkout/:attemptId", async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findById(req.params.attemptId).lean();
    if (!attempt || attempt.certificateStatus === "none") {
      return res.redirect(`/8qt/results/${req.params.attemptId}`);
    }
    if (attempt.certificateStatus === "issued") {
      return res.redirect(`/8qt/results/${attempt._id}`);
    }

    const template = await EightQTCertTemplate.findOne({ active: true }).lean();
    const tier = req.query.tier === "premium" ? "premium" : "standard";
    const priceCents = tier === "premium"
      ? (template?.premiumPriceCents || 2499)
      : (template?.standardPriceCents || 999);

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      line_items: [{
        price_data: {
          currency: template?.currency || "usd",
          product_data: {
            name: `${template?.assessmentName || "CRIPFCnt 8 Quotients Assessment"} Certificate (${tier === "premium" ? "Premium" : "Standard"})`,
            description: `Official ${template?.designation || "CRIPFCnt Navigator"} certificate with verification code`
          },
          unit_amount: priceCents
        },
        quantity: 1
      }],
      mode: "payment",
      success_url: `${process.env.SITE_URL}/8qt/cert-success/${attempt._id}?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.SITE_URL}/8qt/certificate/${attempt._id}`,
      customer_email: attempt.certificateEmail || undefined,
      metadata: {
        type: "8qt_certificate",
        attemptId: String(attempt._id),
        participantCode: attempt.participantCode || "",
        userId: attempt.userId ? String(attempt.userId) : "",
        tier,
        participantName: attempt.certificateName || "",
        archetypeName: attempt.archetypeName || ""
      }
    });

    res.redirect(session.url);
  } catch (err) {
    console.error("[8qt checkout]", err);
    res.status(500).render("8qt/error", { message: "Payment setup failed. Please try again." });
  }
});

// Success landing (Stripe redirects here after payment)
// Actual processing happens in webhook - this is just a waiting/confirmation page
router.get("/cert-success/:attemptId", async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findById(req.params.attemptId).lean();
    if (!attempt) return res.redirect("/8qt");

    // If certificate already issued (webhook was very fast), redirect straight to PDF download
    if (attempt.certificateStatus === "issued" && attempt.certificatePdfUrl) {
      const siteUrl = process.env.SITE_URL || "";
      const pdfUrl = attempt.certificatePdfUrl.startsWith("http")
        ? attempt.certificatePdfUrl
        : siteUrl + attempt.certificatePdfUrl;
      return res.redirect(pdfUrl);
    }

    res.render("8qt/cert_success", {
      attempt,
      message: "Payment received. Your certificate is being prepared and will be emailed to you shortly.",
      pdfUrl: attempt.certificatePdfUrl || null
    });
  } catch (err) {
    res.status(500).render("8qt/error", { message: "Error loading confirmation." });
  }
});

// ══════════════════════════════════════════════════════════════
// STEP 9 - PUBLIC VERIFICATION
// GET /8qt/verify/:verifyCode
// ══════════════════════════════════════════════════════════════
router.get("/verify/:verifyCode", async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findOne({
      certificateVerifyCode: req.params.verifyCode.toUpperCase()
    }).lean();

    if (!attempt || attempt.certificateStatus !== "issued") {
      return res.render("8qt/verify", {
        valid: false,
        message: "Certificate not found or not yet issued."
      });
    }

    res.render("8qt/verify", {
      valid: true,
      participantName: attempt.certificateName || attempt.participantName,
      archetypeName: attempt.archetypeName,
      issuedAt: attempt.certificateIssuedAt,
      dominantQuotient: attempt.dominantQuotient,
      // Only show scores if participant made profile public
      scores: attempt.profilePublic ? attempt.quotientScores : null,
      verifyCode: req.params.verifyCode.toUpperCase()
    });
  } catch (err) {
    console.error("[8qt verify]", err);
    res.status(500).render("8qt/error", { message: "Verification lookup failed." });
  }
});

// ══════════════════════════════════════════════════════════════
// API: Get current question data (for AJAX navigation)
// GET /8qt/api/attempt/:attemptId/status
// ══════════════════════════════════════════════════════════════
router.get("/api/attempt/:attemptId/status", async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findById(req.params.attemptId)
      .select("status answers questionIds participantCode certificateStatus certificatePdfUrl")
      .lean();
    if (!attempt) return res.status(404).json({ error: "Not found" });
    const siteUrl = process.env.SITE_URL || "";
    const rawPdf = attempt.certificatePdfUrl || null;
    const pdfUrl = rawPdf
      ? (rawPdf.startsWith("http") ? rawPdf : siteUrl + rawPdf)
      : null;
    res.json({
      status: attempt.status,
      answeredCount: attempt.answers.length,
      totalQuestions: attempt.questionIds.length,
      progress: Math.round((attempt.answers.length / attempt.questionIds.length) * 100),
      certificateStatus: attempt.certificateStatus,
      pdfUrl
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ══════════════════════════════════════════════════════════════
// STRIPE WEBHOOK - POST /8qt/webhook
// Handles checkout.session.completed for type=8qt_certificate.
// This is the ONLY place that generates and issues the cert PDF
// after a successful Stripe payment. The cert-success page is
// just a holding page that polls for the PDF URL.
//
// IMPORTANT: this route needs raw body parsing.
// In your Express app, BEFORE bodyParser.json(), add:
//   app.use("/8qt/webhook", express.raw({ type: "application/json" }));
// OR register this route before any json() middleware.
// ══════════════════════════════════════════════════════════════
router.post("/webhook", async (req, res) => {
  const sig     = req.headers["stripe-signature"];
  const secret  = process.env.STRIPE_WEBHOOK_SECRET_8QT || process.env.STRIPE_WEBHOOK_SECRET;

  let event;
  try {
    // req.body must be the raw buffer - ensure raw body middleware is registered
    // for this path before Express json() parser
    event = stripe.webhooks.constructEvent(req.body, sig, secret);
  } catch (err) {
    console.error("[8qt webhook] signature verification failed:", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type !== "checkout.session.completed") {
    return res.json({ received: true });
  }

  const session = event.data.object;

  // Only handle 8qt certificate purchases
  if (session.metadata?.type !== "8qt_certificate") {
    return res.json({ received: true });
  }

  const attemptId = session.metadata?.attemptId;
  if (!attemptId) {
    console.error("[8qt webhook] No attemptId in metadata");
    return res.json({ received: true });
  }

  // Idempotency: if cert already issued, skip
  try {
    const existing = await EightQTAttempt.findById(attemptId).lean();
    if (!existing) {
      console.error("[8qt webhook] Attempt not found:", attemptId);
      return res.json({ received: true });
    }
    if (existing.certificateStatus === "issued") {
      console.log("[8qt webhook] Already issued, skipping:", attemptId);
      return res.json({ received: true });
    }

    // Record the purchase
    await EightQTCertPurchase.findOneAndUpdate(
      { stripeSessionId: session.id },
      {
        $set: {
          attemptId:   existing._id,
          userId:      existing.userId || null,
          participantCode: existing.participantCode || null,
          stripeSessionId: session.id,
          amountPaid:  session.amount_total || 0,
          currency:    session.currency || "usd",
          tier:        session.metadata?.tier || "standard",
          status:      "complete",
          paidAt:      new Date()
        }
      },
      { upsert: true, new: true }
    );

    // Mark attempt as paid before generating PDF
    await EightQTAttempt.findByIdAndUpdate(attemptId, {
      $set: { certificateStatus: "paid" }
    });

    // Load template + archetype
    const template  = await EightQTCertTemplate.findOne({ active: true }).lean();
    let archetype   = null;
    if (existing.archetypeId) {
      archetype = await EightQTArchetype.findById(existing.archetypeId).lean();
    }

    // Merge cert details from Stripe metadata into attempt object for the builder
    const attemptForPdf = {
      ...existing,
      certificateName:  session.metadata?.participantName || existing.certificateName || existing.participantName || "Participant",
      certificateEmail: session.customer_email || existing.certificateEmail || "",
      certificateOrg:   existing.certificateOrg || ""
    };

    // Generate PDF using the correct 8QT cert builder
    const { generateEightQTCertPdf } = await import("../services/eightQTCertPdf.js");
    const { url, verifyCode } = await generateEightQTCertPdf({
      attempt:   attemptForPdf,
      template,
      archetype
    });

    // Save final state
    await EightQTAttempt.findByIdAndUpdate(attemptId, {
      $set: {
        certificatePdfUrl:     url,
        certificateVerifyCode: verifyCode,
        certificateStatus:     "issued",
        certificateIssuedAt:   new Date(),
        certificateName:       attemptForPdf.certificateName,
        certificateEmail:      attemptForPdf.certificateEmail
      }
    });

    console.log(`[8qt webhook] Certificate issued for attempt ${attemptId}: ${url}`);
  } catch (err) {
    console.error("[8qt webhook] cert generation failed:", err.message, err.stack);
    // Return 200 to Stripe so it doesn't retry - cert generation errors are logged
    // and can be retried manually via admin panel
  }

  res.json({ received: true });
});

export default router;