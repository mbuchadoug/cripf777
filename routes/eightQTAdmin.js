// routes/eightQTAdmin.js
// Admin panel for the 8 Quotients Test:
//   - Quotient config (active, question count, descriptions)
//   - Question bank (CSV upload + inline edit)
//   - Archetype management
//   - Certificate template config
//   - Analytics dashboard
//   - Attempt explorer: full quiz review, right/wrong per answer
//   - Certificate preview (no payment required)
//   - Manual certificate issuance
//   - Cert pipeline (high-scorers without certs)
//   - Search + CSV export

import { Router } from "express";
import multer from "multer";
import { parse } from "csv-parse";
import fs from "fs";
import crypto from "crypto";
import { ensureAuth } from "../middleware/authGuard.js";
import EightQTConfig from "../models/eightQTConfig.js";
import EightQTQuiz from "../models/eightQTQuiz.js";
import EightQTQuestion from "../models/eightQTQuestion.js";
import mongoose from "mongoose";
import EightQTArchetype from "../models/eightQTArchetype.js";
import EightQTCertTemplate from "../models/eightQTCertTemplate.js";
import EightQTAttempt from "../models/eightQTAttempt.js";
import EightQTCertPurchase from "../models/eightQTCertPurchase.js";
import { generateEightQTCertPdf } from "../services/eightQTCertPdf.js";

const router = Router();
const upload = multer({ dest: "uploads/", limits: { fileSize: 5 * 1024 * 1024 } });

// ── Guard: super_admin OR readonly_admin ────────────────────────────
function adminOnly(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Unauthorised" });
  const allowed = ["super_admin", "readonly_admin", "org_admin"];
  const adminEmails = (process.env.ADMIN_EMAILS || "")
    .split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
  const isAdminEmail = adminEmails.includes((req.user.email || "").toLowerCase());
  if (isAdminEmail || allowed.includes(req.user.role)) return next();
  return res.status(403).json({ error: "Forbidden" });
}

function writeOnly(req, res, next) {
  if (req.user?.role === "readonly_admin") {
    return res.status(403).json({ error: "Read-only access - cannot modify" });
  }
  next();
}

// ── Central Africa Time helpers ─────────────────────────────────────
// Admins are in Zimbabwe (Africa/Harare, UTC+2, no DST). Timestamps are
// stored in Mongo as UTC and stay that way - these only affect DISPLAY,
// so nothing breaks if the VPS clock is set to UTC (it should be).
const CAT_TZ = "Africa/Harare";

const _catStamp = new Intl.DateTimeFormat("en-GB", {
  timeZone: CAT_TZ,
  day: "2-digit", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
  hour12: false
});

// "19 Jul 2026 16:42:03" - safe for spreadsheets, no ambiguity
function catDateTime(d) {
  if (!d) return "";
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return "";
  return _catStamp.format(dt).replace(",", "");
}

// Elapsed time between two instants as "12m 34s" / "1h 05m"
function durationText(start, end) {
  if (!start || !end) return "";
  const ms = new Date(end).getTime() - new Date(start).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "";
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

router.use(ensureAuth, adminOnly);

// ══════════════════════════════════════════════════════════════
// RENDER: Admin Panel
// GET /admin/8qt
// ══════════════════════════════════════════════════════════════
router.get("/", async (req, res) => {
  try {
    const configs = await EightQTConfig.find().sort({ displayOrder: 1 }).lean();
    const template = await EightQTCertTemplate.findOne({ active: true }).lean();
    const totalAttempts = await EightQTAttempt.countDocuments();
    const finished = await EightQTAttempt.countDocuments({ status: "finished" });
    const certIssued = await EightQTAttempt.countDocuments({ certificateStatus: "issued" });
    const certPaid = await EightQTAttempt.countDocuments({ certificateStatus: "paid" });
    const anonymous = await EightQTAttempt.countDocuments({ userId: null });

    const avgPipeline = [
      { $match: { status: "finished" } },
      { $unwind: "$quotientScores" },
      { $group: {
          _id: "$quotientScores.code",
          avgScore: { $avg: "$quotientScores.score" },
          name: { $first: "$quotientScores.name" }
        }
      },
      { $sort: { avgScore: 1 } }
    ];
    const quotientAverages = await EightQTAttempt.aggregate(avgPipeline);

    const archetypeAgg = await EightQTAttempt.aggregate([
      { $match: { status: "finished", archetypeName: { $ne: null } } },
      { $group: { _id: "$archetypeName", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 5 }
    ]);

    const certRequested = await EightQTAttempt.countDocuments({ certificateStatus: { $ne: "none" } });

    const quizzes = await EightQTQuiz.find().sort({ isDefault: -1, updatedAt: -1 }).lean();

    res.render("8qt/admin/panel", {
      configs,
      template,
      quizzes,
      stats: {
        totalAttempts,
        finished,
        certIssued,
        certPaid,
        certRequested,
        anonymous,
        conversionRate: finished > 0
          ? Math.round((certRequested / finished) * 100) : 0
      },
      quotientAverages,
      archetypeAgg
    });
  } catch (err) {
    console.error("[8qt admin]", err);
    res.status(500).send("Error loading admin panel");
  }
});

// ══════════════════════════════════════════════════════════════
// QUOTIENT CONFIG
// ══════════════════════════════════════════════════════════════

router.get("/config", async (req, res) => {
  const configs = await EightQTConfig.find().sort({ displayOrder: 1 }).lean();
  res.json({ configs });
});

router.post("/config/seed", writeOnly, async (req, res) => {
  const count = await EightQTConfig.countDocuments();
  if (count > 0) return res.json({ message: "Already seeded", count });

  const defaults = [
    { code: "CsQ", name: "Consciousness",  questionCount: 8, displayOrder: 1, color: "#2f6ef7" },
    { code: "RQ",  name: "Responsibility", questionCount: 8, displayOrder: 2, color: "#7c3aed" },
    { code: "IQ",  name: "Interpretation", questionCount: 8, displayOrder: 3, color: "#0d9488" },
    { code: "PQ",  name: "Purpose",        questionCount: 8, displayOrder: 4, color: "#d97706" },
    { code: "FQ",  name: "Frequencies",    questionCount: 8, displayOrder: 5, color: "#e11d48" },
    { code: "CvQ", name: "Civilization",   questionCount: 8, displayOrder: 6, color: "#059669" },
    { code: "NQ",  name: "Negotiation",    questionCount: 8, displayOrder: 7, color: "#4f46e5" },
    { code: "TQ",  name: "Technology",     questionCount: 8, displayOrder: 8, color: "#ea580c" }
  ];

  await EightQTConfig.insertMany(defaults);
  res.json({ ok: true, message: "Seeded 8 quotients", count: 8 });
});

router.patch("/config/:code", writeOnly, async (req, res) => {
  try {
    const allowed = [
      "name", "description", "dominantInterpretation", "developmentEdge",
      "questionCount", "weight", "active", "displayOrder", "color"
    ];
    const update = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) update[k] = req.body[k];
    }
    const doc = await EightQTConfig.findOneAndUpdate(
      { code: req.params.code },
      { $set: update },
      { new: true }
    );
    if (!doc) return res.status(404).json({ error: "Not found" });
    res.json({ ok: true, config: doc });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// QUESTION BANK
// ══════════════════════════════════════════════════════════════

router.get("/questions", async (req, res) => {
  try {
    const filter = {};
    if (req.query.quotient) filter.quotient = req.query.quotient;
    if (req.query.active !== undefined) filter.active = req.query.active === "true";
    if (req.query.batch) filter.importBatch = req.query.batch;
    // Language filter: "en"/"sn"/"all". Absent -> "en" so the default admin
    // view shows the original English bank unchanged. "all" shows everything.
    // For English, also include pre-partition questions that have no lang field.
    if (req.query.lang === "sn") {
      filter.lang = "sn";
    } else if (req.query.lang !== "all") {
      filter.$or = [{ lang: "en" }, { lang: { $exists: false } }, { lang: null }];
    }

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = 20;
    const total = await EightQTQuestion.countDocuments(filter);
    const questions = await EightQTQuestion.find(filter)
      .sort({ quotient: 1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    res.json({ questions, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /admin/8qt/questions/import - CSV upload
// CSV columns: quotient, text, opt_a_text, opt_a_scores (JSON),
//              opt_b_text, opt_b_scores, opt_c_text, opt_c_scores,
//              opt_d_text, opt_d_scores, is_blended
// POST /admin/8qt/questions/import - CSV upload
// CSV columns: quotient, text, opt_a_text, opt_a_scores (JSON),
//              opt_b_text, opt_b_scores, opt_c_text, opt_c_scores,
//              opt_d_text, opt_d_scores, is_blended
// Optional form fields (multipart text alongside the file):
//   quizTitle   - if present, a FIXED quiz is created from this upload's
//                 questions, titled by admin, attemptable at /8qt/q/:slug
//   quizDefault - "true" to make that quiz the default served at /8qt
router.post("/questions/import", writeOnly, upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file uploaded" });

  const batch = crypto.randomUUID();
  // Language partition for this whole upload. Same CSV template regardless of
  // language - the language is chosen in the form, not in the file. Defaults
  // to English so existing tooling/scripts keep working unchanged.
  const SUPPORTED_LANGS = ["en", "sn"];
  const lang = SUPPORTED_LANGS.includes(String(req.body.lang || "").toLowerCase())
    ? String(req.body.lang).toLowerCase()
    : "en";
  const results = [];
  const errors = [];
  let rowNum = 0;

  try {
    await new Promise((resolve, reject) => {
      fs.createReadStream(req.file.path)
        .pipe(parse({ columns: true, trim: true, skip_empty_lines: true }))
        .on("data", row => {
          rowNum++;
          try {
            if (!row.quotient || !row.text) {
              errors.push({ row: rowNum, error: "Missing quotient or text" });
              return;
            }

            const options = [];
            for (const letter of ["a", "b", "c", "d"]) {
              const text = row[`opt_${letter}_text`];
              if (!text) continue;
              let scores = {};
              try { scores = JSON.parse(row[`opt_${letter}_scores`] || "{}"); }
              catch { scores = {}; }
              options.push({ text, scores });
            }

            if (options.length < 2) {
              errors.push({ row: rowNum, error: "Need at least 2 options" });
              return;
            }

            results.push({
              quotient: row.quotient.trim(),
              text: row.text.trim(),
              options,
              isBlended: row.is_blended === "true" || row.is_blended === "1",
              active: true,
              lang,
              createdBy: req.user._id,
              importBatch: batch
            });
          } catch (e) {
            errors.push({ row: rowNum, error: e.message });
          }
        })
        .on("end", resolve)
        .on("error", reject);
    });

    let inserted = 0;
    let insertedDocs = [];
    if (results.length > 0) {
      insertedDocs = await EightQTQuestion.insertMany(results, { ordered: false });
      inserted = insertedDocs.length;
    }

    fs.unlink(req.file.path, () => {});

    // ── Optionally wrap this upload as a titled, attemptable quiz ──
    // Three admin modes (mutually exclusive, all batched under `batch`):
    //   1. Bank only        - no quizTitle, no appendQuizId
    //   2. Create new quiz  - quizTitle set: fixed quiz from THIS upload's
    //                         questions, shareable at /8qt/q/:slug,
    //                         optionally made default
    //   3. Append to quiz   - appendQuizId set: pushes this upload's
    //                         questions onto an existing FIXED quiz
    let quiz = null;
    const quizTitle    = (req.body.quizTitle || "").trim();
    const appendQuizId = (req.body.appendQuizId || "").trim();

    if (appendQuizId && inserted > 0) {
      try {
        if (!mongoose.isValidObjectId(appendQuizId)) throw new Error("Invalid quiz id");
        const target = await EightQTQuiz.findById(appendQuizId);
        if (!target) throw new Error("Quiz to append to was not found");
        if (target.mode !== "fixed") throw new Error("Can only append questions to a FIXED quiz");
        // Never mix languages inside one quiz.
        const targetLang = (target.lang || "en");
        if (targetLang !== lang) {
          throw new Error(`Language mismatch: this upload is "${lang}" but the quiz is "${targetLang}". Import into a ${targetLang} quiz, or create a new ${lang} quiz.`);
        }
        target.questionIds.push(...insertedDocs.map(d => d._id));
        await target.save();
        quiz = target;
      } catch (e) {
        errors.push({ row: 0, error: `Append to quiz failed: ${e.message}` });
      }
    } else if (quizTitle && inserted > 0) {
      try {
        quiz = await EightQTQuiz.create({
          title: quizTitle,
          description: `Imported from CSV on ${new Date().toISOString().slice(0, 10)} (${inserted} questions)`,
          mode: "fixed",
          lang,
          questionIds: insertedDocs.map(d => d._id),
          shuffleQuestions: true,
          shuffleOptions: true,
          active: true,
          isDefault: req.body.quizDefault === "true",
          // Per-quiz retake policy straight from the upload form
          retakeDays:           Math.max(0, Number(req.body.retakeDays) || 0),
          maxAttemptsPerPerson: Math.max(0, Number(req.body.maxAttempts) || 0),
          // Per-attempt size cap: each participant gets `size` questions drawn
          // from this quiz's pool (0 = serve all). Future appended uploads
          // grow the pool, NOT the test length. Defaults to 8 when the form
          // does not send a value, so a stale admin panel can never create
          // an accidental serve-everything quiz again.
          size: req.body.quizSize !== undefined
            ? Math.max(0, Number(req.body.quizSize) || 0)
            : 8,
          importBatch: batch,
          createdBy: req.user._id
        });
        if (quiz.isDefault) {
          await EightQTQuiz.updateMany(
            { _id: { $ne: quiz._id }, lang }, { $set: { isDefault: false } });
        }
      } catch (e) {
        // Duplicate slug etc. - questions are already imported; report but don't fail
        errors.push({ row: 0, error: `Quiz creation failed: ${e.message}` });
      }
    }

    res.json({
      ok: true,
      inserted,
      errors,
      batch,
      lang,
      quiz: quiz ? { _id: quiz._id, title: quiz.title, slug: quiz.slug, url: `/8qt/q/${quiz.slug}`, isDefault: quiz.isDefault, lang: quiz.lang || lang } : null,
      message: `Imported ${inserted} ${lang.toUpperCase()} questions. ${errors.length} errors.${quiz ? ` Quiz "${quiz.title}" created.` : ""}`
    });
  } catch (err) {
    fs.unlink(req.file.path, () => {});
    res.status(500).json({ error: err.message, errors });
  }
});

// ── Upload batches: every CSV import is stamped with a UUID (importBatch) ──
// GET /admin/8qt/questions/batches - list batches with counts + linked quiz
// NOTE: registered before any /questions/:id route so "batches" never
//       matches as an :id parameter.
router.get("/questions/batches", async (req, res) => {
  try {
    const batches = await EightQTQuestion.aggregate([
      { $match: { importBatch: { $ne: null } } },
      { $group: {
          _id: "$importBatch",
          total:  { $sum: 1 },
          active: { $sum: { $cond: ["$active", 1, 0] } },
          firstAt: { $min: "$createdAt" },
          quotients: { $addToSet: "$quotient" },
          lang: { $first: "$lang" }
        }
      },
      { $sort: { firstAt: -1 } },
      { $limit: 50 }
    ]);
    // Attach the quiz created from each batch (if any)
    const quizByBatch = {};
    const quizzes = await EightQTQuiz.find({ importBatch: { $in: batches.map(b => b._id) } })
      .select("title slug importBatch isDefault active").lean();
    for (const q of quizzes) quizByBatch[q.importBatch] = q;
    for (const b of batches) b.quiz = quizByBatch[b._id] || null;
    res.json({ ok: true, batches });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Enable or disable an entire upload batch in one click
// PATCH /admin/8qt/questions/batch/:batch  { active: true|false }
router.patch("/questions/batch/:batch", writeOnly, async (req, res) => {
  try {
    const active = req.body.active === true || req.body.active === "true";
    const r = await EightQTQuestion.updateMany(
      { importBatch: req.params.batch },
      { $set: { active } }
    );
    res.json({ ok: true, active, modified: r.modifiedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Disable an entire upload batch in one click (soft delete)
// DELETE /admin/8qt/questions/batch/:batch
router.delete("/questions/batch/:batch", writeOnly, async (req, res) => {
  try {
    const r = await EightQTQuestion.updateMany(
      { importBatch: req.params.batch },
      { $set: { active: false } }
    );
    res.json({ ok: true, disabled: r.modifiedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Single question with full options + scores (for admin preview drawer)
// GET /admin/8qt/questions/:id
router.get("/questions/:id", async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "bad id" });
    const question = await EightQTQuestion.findById(req.params.id).lean();
    if (!question) return res.status(404).json({ error: "Question not found" });
    res.json({ ok: true, question });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/questions", writeOnly, async (req, res) => {
  try {
    const q = await EightQTQuestion.create({
      ...req.body,
      createdBy: req.user._id
    });
    res.json({ ok: true, question: q });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.patch("/questions/:id", writeOnly, async (req, res) => {
  try {
    const q = await EightQTQuestion.findByIdAndUpdate(
      req.params.id,
      { $set: req.body },
      { new: true }
    );
    if (!q) return res.status(404).json({ error: "Not found" });
    res.json({ ok: true, question: q });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/questions/:id", writeOnly, async (req, res) => {
  try {
    await EightQTQuestion.findByIdAndUpdate(req.params.id, { $set: { active: false } });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// ARCHETYPES
// ══════════════════════════════════════════════════════════════

router.get("/archetypes", async (req, res) => {
  const archetypes = await EightQTArchetype.find()
    .sort({ priority: -1 }).lean();
  res.json({ archetypes });
});

router.post("/archetypes", writeOnly, async (req, res) => {
  try {
    const arch = await EightQTArchetype.create(req.body);
    res.json({ ok: true, archetype: arch });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.patch("/archetypes/:id", writeOnly, async (req, res) => {
  try {
    const arch = await EightQTArchetype.findByIdAndUpdate(
      req.params.id, { $set: req.body }, { new: true }
    );
    if (!arch) return res.status(404).json({ error: "Not found" });
    res.json({ ok: true, archetype: arch });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/archetypes/:id", writeOnly, async (req, res) => {
  try {
    await EightQTArchetype.findByIdAndUpdate(req.params.id, { $set: { active: false } });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// ARCHETYPE SEEDER - one per dominant quotient + default fallback
// POST /admin/8qt/archetypes/seed-defaults
// Idempotent: matches by name, updates if exists, creates if missing.
// Every finished attempt will land on the archetype whose quotient
// is that participant's HIGHEST score; ties break by displayOrder.
// ══════════════════════════════════════════════════════════════
router.post("/archetypes/seed-defaults", writeOnly, async (req, res) => {
  try {
    const seeds = [
      {
        name: "The Conscious Navigator", dominantQuotient: "CsQ", priority: 10,
        tagline: "Sees the whole board before making a move.",
        description: "Your strongest signal is Consciousness. You read situations, people and yourself with unusual clarity, noticing what others miss. Organisations rely on you for honest situational awareness - you are the early-warning system and the compass.",
        reflectionPrompts: [
          "Where has your awareness spotted a problem before anyone else - and did you act on it?",
          "Which blind spot do you suspect you still have, and who could help you see it?"
        ]
      },
      {
        name: "The Responsible Builder", dominantQuotient: "RQ", priority: 10,
        tagline: "Owns the outcome, not just the task.",
        description: "Your strongest signal is Responsibility. You take ownership where others take cover, and you finish what you start. Teams anchor on you because commitments made to you - and by you - actually land.",
        reflectionPrompts: [
          "What is one responsibility you carry that nobody formally assigned to you?",
          "Where might over-ownership be preventing others from growing?"
        ]
      },
      {
        name: "The Insightful Interpreter", dominantQuotient: "IQ", priority: 10,
        tagline: "Turns noise into meaning.",
        description: "Your strongest signal is Interpretation. You translate complexity - data, behaviour, ambiguity - into meaning others can act on. You are the bridge between what is happening and what it actually means.",
        reflectionPrompts: [
          "When did your reading of a situation change a decision for the better?",
          "Whose perspective do you least understand right now - and what would it take to interpret it fairly?"
        ]
      },
      {
        name: "The Purposeful Pathfinder", dominantQuotient: "PQ", priority: 10,
        tagline: "Knows why before deciding how.",
        description: "Your strongest signal is Purpose. Direction comes naturally to you - you connect daily work to a larger why, and you pull others toward it. Without people like you, effort scatters; with you, it converges.",
        reflectionPrompts: [
          "What purpose are you serving that you have never said out loud?",
          "Where are you busy but not aligned - and what would realignment cost?"
        ]
      },
      {
        name: "The Frequency Harmoniser", dominantQuotient: "FQ", priority: 10,
        tagline: "Tunes the energy of every room they enter.",
        description: "Your strongest signal is Frequencies. You sense and set the emotional wavelength of a group - calming turbulence, lifting flat energy, matching the moment. Culture forms around people like you.",
        reflectionPrompts: [
          "Which environments drain your frequency, and which amplify it?",
          "When did you last deliberately shift a room's energy - what did it make possible?"
        ]
      },
      {
        name: "The Civilisation Steward", dominantQuotient: "CvQ", priority: 10,
        tagline: "Builds things meant to outlast them.",
        description: "Your strongest signal is Civilization. You think in systems, institutions and legacy - what endures beyond the quarter, beyond the founder, beyond you. You are the keeper of standards and the architect of continuity.",
        reflectionPrompts: [
          "What are you building that should still exist in twenty years?",
          "Which tradition around you deserves protecting - and which deserves retiring?"
        ]
      },
      {
        name: "The Bridge Negotiator", dominantQuotient: "NQ", priority: 10,
        tagline: "Finds the deal inside the deadlock.",
        description: "Your strongest signal is Negotiation. You locate shared interest where others see only conflict, and you trade positions without trading trust. Progress that requires two unwilling parties usually requires you first.",
        reflectionPrompts: [
          "What is a conflict you resolved that nobody thanked you for?",
          "Where are you compromising too early instead of negotiating fully?"
        ]
      },
      {
        name: "The Technology Pioneer", dominantQuotient: "TQ", priority: 10,
        tagline: "Adopts tomorrow's tools today.",
        description: "Your strongest signal is Technology. You reach for leverage - tools, automation, new methods - before they are obvious, and you multiply what a team can do. You are the force that keeps an organisation from being outrun.",
        reflectionPrompts: [
          "Which manual process around you is quietly begging to be automated?",
          "What technology are you avoiding - and is that wisdom or comfort?"
        ]
      },
      {
        name: "The Emerging Thinker", dominantQuotient: null, priority: 0, isDefault: true,
        tagline: "At the beginning of a deliberate journey.",
        description: "Your profile shows balanced, early-stage signals across the eight quotients. This is not a verdict - it is a starting line. Retake the assessment as you grow and watch your dominant quotient reveal itself.",
        reflectionPrompts: [
          "Which of the eight quotients do you most want to strengthen this quarter?",
          "What would a 10% braver version of you do differently this week?"
        ]
      }
    ];

    let created = 0, updated = 0;
    for (const seed of seeds) {
      const existing = await EightQTArchetype.findOne({ name: seed.name });
      if (existing) {
        await EightQTArchetype.updateOne({ _id: existing._id }, { $set: { ...seed, active: true } });
        updated++;
      } else {
        await EightQTArchetype.create({ ...seed, active: true, conditions: [] });
        created++;
      }
    }

    res.json({ ok: true, created, updated, message: `Seeded archetypes: ${created} created, ${updated} updated.` });
  } catch (err) {
    console.error("[8qt archetype seed]", err);
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// CERTIFICATE TEMPLATE
// ══════════════════════════════════════════════════════════════

router.get("/template", async (req, res) => {
  const template = await EightQTCertTemplate.findOne({ active: true }).lean();
  res.json({ template });
});

router.post("/template", writeOnly, async (req, res) => {
  try {
    await EightQTCertTemplate.updateMany({}, { $set: { active: false } });
    const t = await EightQTCertTemplate.create({ ...req.body, active: true });
    res.json({ ok: true, template: t });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.patch("/template/:id", writeOnly, async (req, res) => {
  try {
    const t = await EightQTCertTemplate.findByIdAndUpdate(
      req.params.id, { $set: req.body }, { new: true }
    );
    res.json({ ok: true, template: t });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Certificate pricing (standalone) ────────────────────────────────
// Lets an admin change certificate prices without touching any other
// template field. Accepts either dollars (standardPrice / premiumPrice)
// or raw cents (standardPriceCents / premiumPriceCents); dollars win if
// both are sent. Always writes the ACTIVE template, creating one if the
// system has never had a template configured.
// GET  /admin/8qt/pricing
// POST /admin/8qt/pricing
function _toCents(dollars, cents, fallback) {
  const d = Number(dollars);
  if (dollars !== undefined && dollars !== null && dollars !== "" && Number.isFinite(d) && d >= 0) {
    return Math.round(d * 100);
  }
  const c = Number(cents);
  if (cents !== undefined && cents !== null && cents !== "" && Number.isFinite(c) && c >= 0) {
    return Math.round(c);
  }
  return fallback;
}

router.get("/pricing", async (req, res) => {
  try {
    const t = await EightQTCertTemplate.findOne({ active: true })
      .select("_id label standardPriceCents premiumPriceCents currency")
      .lean();
    if (!t) return res.json({ ok: true, template: null });
    res.json({
      ok: true,
      template: t,
      standardPrice: (t.standardPriceCents || 0) / 100,
      premiumPrice:  (t.premiumPriceCents  || 0) / 100
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/pricing", writeOnly, async (req, res) => {
  try {
    let t = await EightQTCertTemplate.findOne({ active: true });
    if (!t) {
      // No template yet - create one so pricing can be set on day one.
      await EightQTCertTemplate.updateMany({}, { $set: { active: false } });
      t = await EightQTCertTemplate.create({ active: true });
    }

    const std  = _toCents(req.body.standardPrice, req.body.standardPriceCents, t.standardPriceCents);
    const prem = _toCents(req.body.premiumPrice,  req.body.premiumPriceCents,  t.premiumPriceCents);

    if (!Number.isFinite(std) || std < 0 || !Number.isFinite(prem) || prem < 0) {
      return res.status(400).json({ error: "Prices must be zero or a positive amount." });
    }
    // Stripe rejects non-zero amounts under 50 cents on most currencies.
    if ((std > 0 && std < 50) || (prem > 0 && prem < 50)) {
      return res.status(400).json({ error: "Stripe minimum is 0.50 - use 0 for free, or 0.50 and up." });
    }

    const allowedCurrencies = ["usd", "gbp", "eur"];
    const currency = allowedCurrencies.includes(String(req.body.currency || "").toLowerCase())
      ? String(req.body.currency).toLowerCase()
      : t.currency;

    t.standardPriceCents = std;
    t.premiumPriceCents  = prem;
    t.currency           = currency;
    await t.save();

    res.json({
      ok: true,
      template: {
        _id: t._id,
        standardPriceCents: t.standardPriceCents,
        premiumPriceCents:  t.premiumPriceCents,
        currency:           t.currency
      },
      standardPrice: t.standardPriceCents / 100,
      premiumPrice:  t.premiumPriceCents / 100
    });
  } catch (err) {
    console.error("[8qt pricing]", err);
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// ANALYTICS
// GET /admin/8qt/analytics
// ══════════════════════════════════════════════════════════════
router.get("/analytics", async (req, res) => {
  try {
    const [
      total, finished, abandoned,
      anonymous, registered,
      certNone, certRequested, certPaid, certIssued
    ] = await Promise.all([
      EightQTAttempt.countDocuments(),
      EightQTAttempt.countDocuments({ status: "finished" }),
      EightQTAttempt.countDocuments({ status: "in_progress" }),
      EightQTAttempt.countDocuments({ userId: null }),
      EightQTAttempt.countDocuments({ userId: { $ne: null } }),
      EightQTAttempt.countDocuments({ certificateStatus: "none" }),
      EightQTAttempt.countDocuments({ certificateStatus: "requested" }),
      EightQTAttempt.countDocuments({ certificateStatus: "paid" }),
      EightQTAttempt.countDocuments({ certificateStatus: "issued" })
    ]);

    const quotientAverages = await EightQTAttempt.aggregate([
      { $match: { status: "finished" } },
      { $unwind: "$quotientScores" },
      { $group: {
          _id: "$quotientScores.code",
          name: { $first: "$quotientScores.name" },
          avg: { $avg: "$quotientScores.score" },
          count: { $sum: 1 }
        }
      },
      { $sort: { avg: 1 } }
    ]);

    const archetypeDist = await EightQTAttempt.aggregate([
      { $match: { status: "finished" } },
      { $group: { _id: "$archetypeName", count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);

    const sectorDist = await EightQTAttempt.aggregate([
      { $match: { "profile.sector": { $ne: "" } } },
      { $group: { _id: "$profile.sector", count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);

    const countryDist = await EightQTAttempt.aggregate([
      { $match: { "profile.country": { $ne: "" } } },
      { $group: { _id: "$profile.country", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 10 }
    ]);

    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const dailyAttempts = await EightQTAttempt.aggregate([
      { $match: { createdAt: { $gte: thirtyDaysAgo } } },
      { $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
          count: { $sum: 1 }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    res.json({
      summary: {
        total, finished, abandoned,
        anonymous, registered,
        certNone, certRequested, certPaid, certIssued,
        completionRate: total > 0 ? Math.round((finished / total) * 100) : 0,
        certConversionRate: finished > 0
          ? Math.round(((certRequested + certPaid + certIssued) / finished) * 100) : 0
      },
      quotientAverages,
      archetypeDist,
      sectorDist,
      countryDist,
      dailyAttempts
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// ATTEMPT LIST
// GET /admin/8qt/attempts
// ══════════════════════════════════════════════════════════════
router.get("/attempts", async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = 25;
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.certStatus) filter.certificateStatus = req.query.certStatus;
    // Optional quiz filter. "none" = legacy attempts taken before quizzes
    // existed (quizId null). Anything unparseable is ignored, not fatal.
    if (req.query.quizId === "none") filter.quizId = null;
    else if (req.query.quizId && mongoose.isValidObjectId(req.query.quizId)) filter.quizId = req.query.quizId;

    const total = await EightQTAttempt.countDocuments(filter);
    const attempts = await EightQTAttempt.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("userId", "email displayName")
      .populate("quizId", "title slug lang mode")
      .select("userId quizId quizTitle participantName participantCode archetypeName status certificateStatus certificatePdfUrl certificateVerifyCode certificateName certificateEmail dominantQuotient quotientScores profile createdAt startedAt finishedAt certificateIssuedAt adminIssuedBy adminIssueNote")
      .lean();

    res.json({ attempts, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// ATTEMPT SEARCH
// GET /admin/8qt/attempts/search?q=...&status=...&certStatus=...
// ══════════════════════════════════════════════════════════════
router.get("/attempts/search", async (req, res) => {
  try {
    const q = req.query.q?.trim() || "";
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = 25;
    const filter = {};

    if (req.query.status)     filter.status = req.query.status;
    if (req.query.certStatus) filter.certificateStatus = req.query.certStatus;
    if (req.query.archetype)  filter.archetypeName = new RegExp(req.query.archetype, "i");
    if (req.query.quizId === "none") filter.quizId = null;
    else if (req.query.quizId && mongoose.isValidObjectId(req.query.quizId)) filter.quizId = req.query.quizId;

    if (q) {
      filter.$or = [
        { participantName:   new RegExp(q, "i") },
        { participantCode:   new RegExp(q, "i") },
        { certificateName:   new RegExp(q, "i") },
        { certificateEmail:  new RegExp(q, "i") },
        { archetypeName:     new RegExp(q, "i") },
        { quizTitle:         new RegExp(q, "i") },
        { "profile.country": new RegExp(q, "i") },
        { "profile.sector":  new RegExp(q, "i") }
      ];
    }

    const total = await EightQTAttempt.countDocuments(filter);
    const attempts = await EightQTAttempt.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("userId", "email displayName")
      .populate("quizId", "title slug lang mode")
      .select("userId quizId quizTitle participantName participantCode archetypeName status certificateStatus certificatePdfUrl certificateVerifyCode certificateName certificateEmail dominantQuotient quotientScores profile createdAt startedAt finishedAt certificateIssuedAt adminIssuedBy adminIssueNote")
      .lean();

    res.json({ attempts, total, page, pages: Math.ceil(total / limit) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// ATTEMPT DETAIL - full quiz review with right/wrong per answer
// GET /admin/8qt/attempts/:id
// ══════════════════════════════════════════════════════════════
router.get("/attempts/:id", async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findById(req.params.id)
      .populate("userId", "email displayName firstName lastName")
      .populate("archetypeId", "name tagline description reflectionPrompts")
      .lean();

    if (!attempt) return res.status(404).json({ error: "Attempt not found" });

    // Hydrate questions for all answered question IDs
    const questionIds = attempt.answers.map(a => a.questionId);
    const questions = await EightQTQuestion.find({ _id: { $in: questionIds } }).lean();
    const questionMap = {};
    for (const q of questions) questionMap[String(q._id)] = q;

    // Map answers by question ID for O(1) lookup
    const answerMap = {};
    for (const a of attempt.answers) {
      answerMap[String(a.questionId)] = a;
    }

    const reviewRows = [];

    for (let i = 0; i < attempt.questionIds.length; i++) {
      const qid    = String(attempt.questionIds[i]);
      const q      = questionMap[qid];
      if (!q) continue;

      const answer   = answerMap[qid] || null;
      const optOrder = attempt.optionsOrder?.[i] || q.options.map((_, idx) => idx);

      // Best option = highest points for this question's primary quotient
      const primaryQ = q.quotient;
      let bestOrigIdx = 0;
      let bestPts     = -1;
      for (let oi = 0; oi < q.options.length; oi++) {
        const pts = Number(q.options[oi].scores?.[primaryQ] || 0);
        if (pts > bestPts) { bestPts = pts; bestOrigIdx = oi; }
      }

      // Build display options in the order participant saw them
      const displayOptions = optOrder.map((origIdx, displayPos) => {
        const opt      = q.options[origIdx];
        const totalPts = Object.values(opt.scores || {}).reduce((s, v) => s + Number(v), 0);
        return {
          displayPos,
          origIdx,
          text:      opt.text,
          scores:    opt.scores,
          totalPoints: totalPts,
          isBest:    origIdx === bestOrigIdx,
          wasChosen: answer ? answer.selectedIndex === origIdx : false
        };
      });

      const earnedPts = answer
        ? Object.values(answer.scores || {}).reduce((s, v) => s + Number(v), 0)
        : 0;

      // Correct = chose the highest-scoring option for the primary quotient
      const isCorrect = answer ? answer.selectedIndex === bestOrigIdx : null;

      reviewRows.push({
        questionNumber: i + 1,
        questionId:  qid,
        quotient:    q.quotient,
        text:        q.text,
        isBlended:   q.isBlended,
        options:     displayOptions,
        skipped:     !answer,
        isCorrect,
        earnedPts,
        bestPts,
        chosenIndex: answer?.selectedIndex ?? null,
        chosenText:  answer != null ? (q.options[answer.selectedIndex]?.text ?? "-") : "Not answered"
      });
    }

    const answered  = reviewRows.filter(r => !r.skipped).length;
    const correct   = reviewRows.filter(r => r.isCorrect === true).length;
    const incorrect = reviewRows.filter(r => r.isCorrect === false).length;
    const accuracy  = answered > 0 ? Math.round((correct / answered) * 100) : 0;

    // Per-quotient accuracy breakdown
    const quotientBreakdown = {};
    for (const row of reviewRows) {
      if (!quotientBreakdown[row.quotient]) {
        quotientBreakdown[row.quotient] = { total: 0, correct: 0, skipped: 0 };
      }
      const qb = quotientBreakdown[row.quotient];
      qb.total++;
      if (row.skipped)        qb.skipped++;
      else if (row.isCorrect) qb.correct++;
    }

    res.json({
      attempt,
      reviewRows,
      summary:   { answered, correct, incorrect, accuracy },
      quotientBreakdown
    });
  } catch (err) {
    console.error("[admin attempt detail]", err);
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// ADMIN CERTIFICATE PREVIEW
// Generates a PDF for any finished attempt without changing
// the participant's certificateStatus or payment flow.
// PDF goes to /certificates/8qt/preview/ subdirectory.

// ══════════════════════════════════════════════════════════════
// ADMIN CERTIFICATE PREVIEW
// Generates a PDF for any finished attempt without changing
// the participant's certificateStatus or payment flow.
//
// GET /admin/8qt/attempts/:id/preview-cert
// ══════════════════════════════════════════════════════════════
router.get("/attempts/:id/preview-cert", async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findById(req.params.id);
    if (!attempt) return res.status(404).json({ error: "Attempt not found" });
    if (attempt.status !== "finished") {
      return res.status(400).json({ error: "Attempt not yet finished" });
    }

    // If already officially issued, return that PDF directly
    if (attempt.certificatePdfUrl && attempt.certificateStatus === "issued") {
      return res.json({
        ok: true,
        url: attempt.certificatePdfUrl,
        verifyCode: attempt.certificateVerifyCode,
        note: "returning existing issued certificate"
      });
    }

    const template  = await EightQTCertTemplate.findOne({ active: true }).lean();
    let archetype   = null;
    if (attempt.archetypeId) {
      archetype = await EightQTArchetype.findById(attempt.archetypeId).lean();
    }

    // Use the proper 8QT cert builder - NOT buildCertificateHtml from certificateTemplate.js
    const { url, verifyCode } = await generateEightQTCertPdf({
      attempt: attempt.toObject(),
      template,
      archetype
    });

    console.log(`[admin] Preview cert for attempt ${attempt._id}: ${url}`);
    res.json({ ok: true, url, verifyCode, note: "admin preview - participant payment status unchanged" });
  } catch (err) {
    console.error("[admin preview-cert]", err);
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// MANUAL CERTIFICATE ISSUANCE
// Issues a certificate for any finished attempt without payment.
// Use for: complimentary certs, researchers, VIPs, corrections.
// Writes adminIssuedBy + adminIssueNote for audit trail.
//
// POST /admin/8qt/attempts/:id/issue-cert
// Body: { fullName, email, orgName?, notes? }
// ══════════════════════════════════════════════════════════════
router.post("/attempts/:id/issue-cert", writeOnly, async (req, res) => {
  try {
    const { fullName, email, orgName, notes } = req.body;
    if (!fullName || !email) {
      return res.status(400).json({ error: "fullName and email are required" });
    }

    const attempt = await EightQTAttempt.findById(req.params.id);
    if (!attempt) return res.status(404).json({ error: "Attempt not found" });
    if (attempt.status !== "finished") {
      return res.status(400).json({ error: "Cannot issue certificate for unfinished attempt" });
    }

    // Write cert details to attempt before generating - the builder reads these
    attempt.certificateName  = fullName.trim();
    attempt.certificateEmail = email.trim().toLowerCase();
    attempt.certificateOrg   = orgName?.trim() || "";

    const template  = await EightQTCertTemplate.findOne({ active: true }).lean();
    let archetype   = null;
    if (attempt.archetypeId) {
      archetype = await EightQTArchetype.findById(attempt.archetypeId).lean();
    }

    const { url, verifyCode } = await generateEightQTCertPdf({
      attempt: attempt.toObject(),
      template,
      archetype
    });

    attempt.certificatePdfUrl     = url;
    attempt.certificateVerifyCode = verifyCode;
    attempt.certificateStatus     = "issued";
    attempt.certificateIssuedAt   = new Date();
    attempt.adminIssuedBy         = req.user._id;
    attempt.adminIssueNote        = notes?.trim() || "Manually issued by admin";

    await attempt.save();

    console.log(`[admin] Manual cert issued for attempt ${attempt._id} → ${url} by ${req.user.email}`);
    res.json({ ok: true, url, verifyCode, attemptId: attempt._id });
  } catch (err) {
    console.error("[admin issue-cert]", err);
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// ADMIN RE-GENERATE CERT (for paid/requested/issued attempts)
// POST /admin/8qt/attempts/:id/regenerate-cert
// ══════════════════════════════════════════════════════════════
router.post("/attempts/:id/regenerate-cert", writeOnly, async (req, res) => {
  try {
    const attempt = await EightQTAttempt.findById(req.params.id);
    if (!attempt) return res.status(404).json({ error: "Attempt not found" });
    if (!["paid", "requested", "issued"].includes(attempt.certificateStatus)) {
      return res.status(400).json({ error: "Attempt has not been paid for" });
    }

    const template  = await EightQTCertTemplate.findOne({ active: true }).lean();
    let archetype   = null;
    if (attempt.archetypeId) {
      archetype = await EightQTArchetype.findById(attempt.archetypeId).lean();
    }

    const { url, verifyCode } = await generateEightQTCertPdf({
      attempt: attempt.toObject(),
      template,
      archetype
    });

    attempt.certificatePdfUrl     = url;
    attempt.certificateVerifyCode = verifyCode;
    attempt.certificateStatus     = "issued";
    attempt.certificateIssuedAt   = new Date();
    await attempt.save();

    console.log(`[admin] Certificate re-generated for attempt ${attempt._id}: ${url}`);
    res.json({ ok: true, url, verifyCode });
  } catch (err) {
    console.error("[admin] regenerate-cert error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// CERT PIPELINE
// Finished participants without certificates, sorted by avg score.
// Use for targeted nudges or complimentary issuances.
//
// GET /admin/8qt/cert-pipeline?minScore=60&limit=50&certStatus=none
// ══════════════════════════════════════════════════════════════
router.get("/cert-pipeline", async (req, res) => {
  try {
    const minScore  = Number(req.query.minScore || 0);
    const limit     = Math.min(Number(req.query.limit || 50), 200);
    const certState = req.query.certStatus || "none";

    const matchStage = { status: "finished" };
    if (certState !== "all") matchStage.certificateStatus = certState;

    const pipeline = [
      { $match: matchStage },
      { $addFields: {
          overallScore: {
            $cond: {
              if:   { $gt: [{ $size: "$quotientScores" }, 0] },
              then: { $avg: "$quotientScores.score" },
              else: 0
            }
          }
        }
      },
      ...(minScore > 0 ? [{ $match: { overallScore: { $gte: minScore } } }] : []),
      { $sort: { overallScore: -1 } },
      { $limit: limit },
      { $project: {
          participantName:   1,
          participantCode:   1,
          certificateName:   1,
          certificateEmail:  1,
          archetypeName:     1,
          dominantQuotient:  1,
          overallScore:      1,
          quotientScores:    1,
          certificateStatus: 1,
          finishedAt:        1,
          "profile.sector":  1,
          "profile.country": 1
        }
      }
    ];

    const results = await EightQTAttempt.aggregate(pipeline);
    res.json({ ok: true, count: results.length, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// CSV EXPORT - all finished attempts
// GET /admin/8qt/export/csv
// ══════════════════════════════════════════════════════════════
router.get("/export/csv", async (req, res) => {
  try {
    const filter = { status: "finished" };
    if (req.query.certStatus) filter.certificateStatus = req.query.certStatus;

    const attempts = await EightQTAttempt.find(filter)
      .select("participantName participantCode certificateName certificateEmail certificateOrg archetypeName dominantQuotient developmentEdge quotientScores certificateStatus certificateIssuedAt createdAt startedAt finishedAt profile adminIssueNote quizId quizTitle")
      .populate("quizId", "title slug lang")
      .lean();

    const quotientCodes = ["CsQ", "RQ", "IQ", "PQ", "FQ", "CvQ", "NQ", "TQ"];
    const headers = [
      "Participant Name", "Code", "Quiz", "Quiz Code", "Quiz Lang",
      "Certificate Name", "Email", "Organisation",
      "Archetype", "Dominant Q", "Development Edge", "Cert Status",
      "Country", "Sector", "Finished At", "Cert Issued At", "Admin Note",
      "Started (CAT)", "Finished (CAT)", "Duration", "Cert Issued (CAT)",
      ...quotientCodes.flatMap(c => [`${c} Score`, `${c} Band`])
    ];

    const rows = attempts.map(a => {
      const scoreMap = {};
      for (const s of (a.quotientScores || [])) scoreMap[s.code] = s;
      return [
        a.participantName || "",
        a.participantCode || "",
        a.quizId?.title || a.quizTitle || "Legacy (no quiz)",
        a.quizId?.slug  || "",
        a.quizId?.lang  || "",
        a.certificateName || "",
        a.certificateEmail || "",
        a.certificateOrg || "",
        a.archetypeName || "",
        a.dominantQuotient || "",
        a.developmentEdge || "",
        a.certificateStatus || "",
        a.profile?.country || "",
        a.profile?.sector || "",
        a.finishedAt   ? new Date(a.finishedAt).toISOString().split("T")[0]        : "",
        a.certificateIssuedAt ? new Date(a.certificateIssuedAt).toISOString().split("T")[0] : "",
        a.adminIssueNote || "",
        catDateTime(a.startedAt || a.createdAt),
        catDateTime(a.finishedAt),
        durationText(a.startedAt || a.createdAt, a.finishedAt),
        catDateTime(a.certificateIssuedAt),
        ...quotientCodes.flatMap(c => [
          scoreMap[c]?.score ?? "",
          scoreMap[c]?.band  ?? ""
        ])
      ];
    });

    const csv = [headers, ...rows]
      .map(row => row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(","))
      .join("\r\n");

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", `attachment; filename="8qt-attempts-${Date.now()}.csv"`);
    res.send(csv);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════
// EXPORT: Attempts summary as a downloadable PDF
// GET /admin/8qt/export/pdf?status=finished&certStatus=issued  (filters optional)
// Lists every attempt: who (name or anonymous code), registered vs anonymous,
// email, country, quiz, status, certificate status, and dates.
// Zero dependencies - builds the PDF itself (Helvetica, A4 landscape).
// ══════════════════════════════════════════════════════════════
function _pdfEsc(s) {
  return String(s == null ? "" : s)
    .replace(/[^\x00-\xFF]/g, "?")
    .replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")
    .replace(/[\r\n\t]/g, " ");
}
function _buildPdf(pages) {
  const parts = {}; const pageNums = []; let n = 5; const cs = [];
  for (const c of pages) { const cn = n++, pn = n++; pageNums.push(pn); cs.push({ cn, pn, c }); }
  parts[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  parts[2] = `<< /Type /Pages /Kids [${pageNums.map(p => p + " 0 R").join(" ")}] /Count ${pageNums.length} >>`;
  parts[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  parts[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  for (const o of cs) {
    parts[o.cn] = `<< /Length ${Buffer.byteLength(o.c, "latin1")} >>\nstream\n${o.c}\nendstream`;
    parts[o.pn] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${o.cn} 0 R >>`;
  }
  const total = n - 1; let out = "%PDF-1.4\n"; const off = [];
  for (let i = 1; i <= total; i++) { off[i] = Buffer.byteLength(out, "latin1"); out += `${i} 0 obj\n${parts[i]}\nendobj\n`; }
  const xs = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${total + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= total; i++) out += String(off[i]).padStart(10, "0") + " 00000 n \n";
  out += `trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xs}\n%%EOF`;
  return Buffer.from(out, "latin1");
}
function _attemptsPdf({ title, subtitle, stats, cols, rows }) {
  const PW = 842, PH = 595, M = 30, top = PH - M, bottom = M + 16, size = 8, lh = 12.5;
  const wc = w => Math.max(3, Math.floor((w - 6) / (size * 0.5)));
  const trunc = (s, w) => { s = String(s == null ? "" : s); const m = wc(w); return s.length > m ? s.slice(0, m - 2) + ".." : s; };
  let pages = [], buf = "", y;
  const row = (vals, bold) => { const f = bold ? "F2" : "F1"; let x = M; for (let i = 0; i < cols.length; i++) { buf += `BT /${f} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${_pdfEsc(trunc(vals[i], cols[i].w))}) Tj ET\n`; x += cols[i].w; } y -= lh; };
  const rule = () => { buf += `0.7 w 0.8 0.82 0.86 RG ${M} ${y + lh - 2} m ${PW - M} ${y + lh - 2} l S\n`; };
  const header = first => {
    buf = ""; y = top;
    if (first) {
      buf += `BT /F2 15 Tf 1 0 0 1 ${M} ${y} Tm (${_pdfEsc(title)}) Tj ET\n`; y -= 19;
      if (subtitle) { buf += `BT /F1 9 Tf 1 0 0 1 ${M} ${y} Tm (${_pdfEsc(subtitle)}) Tj ET\n`; y -= 15; }
      buf += `BT /F2 9 Tf 1 0 0 1 ${M} ${y} Tm (${_pdfEsc(stats)}) Tj ET\n`; y -= 20;
    }
    row(cols.map(c => c.h), true); rule();
  };
  header(true);
  for (const r of rows) { if (y < bottom) { pages.push(buf); header(false); } row(cols.map(c => r[c.key]), false); }
  pages.push(buf);
  const tot = pages.length;
  pages = pages.map((p, i) => p + `BT /F1 7 Tf 1 0 0 1 ${M} ${M - 8} Tm (${_pdfEsc("CRIPFCnt 8QT - Attempts Summary  -  page " + (i + 1) + " of " + tot)}) Tj ET\n`);
  return _buildPdf(pages);
}

router.get("/export/pdf", async (req, res) => {
  try {
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.certStatus) filter.certificateStatus = req.query.certStatus;

    const attempts = await EightQTAttempt.find(filter)
      .select("userId participantName participantCode certificateName certificateEmail certificateStatus status createdAt startedAt finishedAt profile quizTitle quizId")
      .populate("userId", "email firstName lastName")
      .populate("quizId", "title")
      .sort({ createdAt: -1 })
      .lean();

    const rows = attempts.map((a, i) => {
      const reg = !!a.userId;
      const name = a.certificateName
        || (reg ? [a.userId.firstName, a.userId.lastName].filter(Boolean).join(" ") : "")
        || a.participantName || a.participantCode || "-";
      const email = a.certificateEmail || (reg ? a.userId.email : "") || "-";
      return {
        idx: String(i + 1),
        name,
        type: reg ? "Registered" : "Anonymous",
        email,
        country: a.profile?.country || "",
        quiz: a.quizId?.title || a.quizTitle || "-",
        status: a.status === "finished" ? "Finished" : "In progress",
        cert: a.certificateStatus || "none",
        started: catDateTime(a.startedAt || a.createdAt),
        finished: catDateTime(a.finishedAt)
      };
    });

    const total = attempts.length;
    const finished = attempts.filter(a => a.status === "finished").length;
    const anon = attempts.filter(a => !a.userId).length;
    const issued = attempts.filter(a => a.certificateStatus === "issued").length;
    const stats = `Total ${total}   Finished ${finished}   In progress ${total - finished}   Registered ${total - anon}   Anonymous ${anon}   Certificates issued ${issued}`;

    const cols = [
      { key: "idx",      h: "#",              w: 26 },
      { key: "name",     h: "Participant",    w: 130 },
      { key: "type",     h: "Type",           w: 66 },
      { key: "email",    h: "Email",          w: 150 },
      { key: "country",  h: "Country",        w: 58 },
      { key: "quiz",     h: "Quiz",           w: 80 },
      { key: "status",   h: "Status",         w: 60 },
      { key: "cert",     h: "Cert",           w: 52 },
      { key: "started",  h: "Started (CAT)",  w: 78 },
      { key: "finished", h: "Finished (CAT)", w: 78 }
    ];

    const pdf = _attemptsPdf({
      title: "CRIPFCnt 8QT - Attempts Summary",
      subtitle: `Generated ${catDateTime(new Date())}`,
      stats,
      cols,
      rows
    });

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="8qt-attempts-summary-${Date.now()}.pdf"`);
    return res.send(pdf);
  } catch (err) {
    console.error("[8qt attempts pdf]", err);
    res.status(500).json({ error: err.message });
  }
});


// ══════════════════════════════════════════════════════════════
// EXPORT: Download the whole 8QT question bank (with answers)
// GET /admin/8qt/questions-export?format=zip|json|csv
//   Optional filters: ?lang=en|sn  ?active=true|false  (default: everything)
// Zero dependencies - builds the zip itself.
// ══════════════════════════════════════════════════════════════
function _zipCrc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return (~c) >>> 0;
}
function _zipStore(files) {
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const data = f.data, crc = _zipCrc32(data), size = data.length;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(size, 18); lh.writeUInt32LE(size, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    parts.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8); ch.writeUInt16LE(0, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(size, 20); ch.writeUInt32LE(size, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36); ch.writeUInt32LE(0, 38); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + data.length;
  }
  const centralStart = offset;
  let centralSize = 0;
  for (const c of central) centralSize += c.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(centralStart, 16); end.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, ...central, end]);
}

router.get("/questions-export", async (req, res) => {
  try {
    const format = String(req.query.format || "zip").toLowerCase();

    const filter = {};
    if (req.query.active === "true")  filter.active = true;
    if (req.query.active === "false") filter.active = false;
    if (req.query.lang === "sn") filter.lang = "sn";
    else if (req.query.lang === "en") filter.$or = [{ lang: "en" }, { lang: { $exists: false } }, { lang: null }];

    const questions = await EightQTQuestion.find(filter)
      .sort({ quotient: 1, createdAt: 1 })
      .lean();

    const jsonData = questions.map(q => ({
      _id: String(q._id),
      quotient: q.quotient,
      lang: q.lang || "en",
      text: q.text,
      isBlended: !!q.isBlended,
      active: q.active !== false,
      importBatch: q.importBatch || null,
      createdAt: q.createdAt,
      options: (q.options || []).map(o => ({ text: o.text, scores: o.scores || {} }))
    }));
    const jsonStr = JSON.stringify(jsonData, null, 2);

    const scoresToStr = sc => Object.entries(sc || {}).map(([k, v]) => `${k}:${v}`).join(" | ");
    const maxOpts = questions.reduce((m, q) => Math.max(m, (q.options || []).length), 0) || 4;
    const headers = ["Quotient", "Lang", "Question", "Active", "Blended"];
    for (let i = 1; i <= maxOpts; i++) headers.push(`Option ${i}`, `Option ${i} Scores`);
    const rows = questions.map(q => {
      const row = [q.quotient, q.lang || "en", q.text, q.active !== false ? "yes" : "no", q.isBlended ? "yes" : "no"];
      for (let i = 0; i < maxOpts; i++) {
        const o = (q.options || [])[i];
        row.push(o ? o.text : "", o ? scoresToStr(o.scores) : "");
      }
      return row;
    });
    const csvStr = [headers, ...rows]
      .map(r => r.map(v => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`).join(","))
      .join("\r\n");

    const stamp = Date.now();

    if (format === "json") {
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Content-Disposition", `attachment; filename="8qt-questions-${stamp}.json"`);
      return res.send(jsonStr);
    }
    if (format === "csv") {
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", `attachment; filename="8qt-questions-${stamp}.csv"`);
      return res.send(csvStr);
    }

    const zip = _zipStore([
      { name: "8qt-questions.json", data: Buffer.from(jsonStr, "utf8") },
      { name: "8qt-questions.csv",  data: Buffer.from(csvStr, "utf8") }
    ]);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="8qt-questions-${stamp}.zip"`);
    return res.send(zip);
  } catch (err) {
    console.error("[8qt questions export]", err);
    res.status(500).json({ error: err.message });
  }
});


// ══════════════════════════════════════════════════════════════
// QUIZZES  (dynamic size + fixed titled quizzes)
// ══════════════════════════════════════════════════════════════

// List quizzes (+ bank size per quotient, for the builder UI)
// GET /admin/8qt/quizzes
router.get("/quizzes", async (req, res) => {
  try {
    // Optional lang filter: "en"/"sn"/"all" (absent = all, so nothing hides
    // unexpectedly). The UI passes a specific lang when a tab is selected.
    const quizFilter = {};
    if (req.query.lang === "en" || req.query.lang === "sn") quizFilter.lang = req.query.lang;

    const quizzes = await EightQTQuiz.find(quizFilter).sort({ isDefault: -1, updatedAt: -1 }).lean();
    // enrich fixed quizzes with a live count of still-active questions
    for (const q of quizzes) {
      if (!q.lang) q.lang = "en"; // legacy quizzes are English
      if (q.mode === "fixed") {
        q.liveCount = await EightQTQuestion.countDocuments({ _id: { $in: q.questionIds || [] }, active: true });
      }
    }
    // Bank counts split by language so the builder can show "en 32 · sn 16"
    const bankAgg = await EightQTQuestion.aggregate([
      { $match: { active: true } },
      { $group: { _id: { lang: "$lang", quotient: "$quotient" }, count: { $sum: 1 } } }
    ]);
    const langFilter = (req.query.lang === "en" || req.query.lang === "sn") ? req.query.lang : null;
    const bankByQuotient = [];  // back-compat shape (filtered to the requested lang, or en)
    const bankByLang = {};      // { en: {CsQ:4,...}, sn: {...} }
    for (const row of bankAgg) {
      const l = row._id.lang || "en";
      (bankByLang[l] = bankByLang[l] || {})[row._id.quotient] = row.count;
      if ((langFilter || "en") === l) bankByQuotient.push({ _id: row._id.quotient, count: row.count });
    }
    res.json({ ok: true, quizzes, bankByQuotient, bankByLang });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Single quiz (for editing)
// GET /admin/8qt/quizzes/:id
router.get("/quizzes/:id", async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "bad id" });
    const quiz = await EightQTQuiz.findById(req.params.id)
      .populate("questionIds", "text quotient active")
      .lean();
    if (!quiz) return res.status(404).json({ error: "Quiz not found" });
    res.json({ ok: true, quiz });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Quiz PREVIEW (dry run) ──────────────────────────────────────────
// Simulates exactly what a participant would be served, WITHOUT creating
// an attempt. Fixed quizzes return the curated set; dynamic quizzes run a
// real draw (hit "Redraw" in the UI to see another sample). Options are
// returned with their score maps and the best-scoring option flagged.
// GET /admin/8qt/quizzes/:id/preview
router.get("/quizzes/:id/preview", async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "bad id" });
    const quiz = await EightQTQuiz.findById(req.params.id).lean();
    if (!quiz) return res.status(404).json({ error: "Quiz not found" });

    const shuffle = arr => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    };

    let questions = [];
    let poolSize = null;
    if (quiz.mode === "fixed") {
      const ids = (quiz.questionIds || []).map(String);
      const docs = await EightQTQuestion.find({ _id: { $in: ids } }).lean();
      const byId = {};
      for (const d of docs) byId[String(d._id)] = d;
      const pool = ids.map(id => byId[id]).filter(Boolean); // admin order
      poolSize = pool.length;

      // Mirror the participant-facing per-attempt cap: draw `size` from the
      // pool with even quotient spread. Hit "Redraw" to see another sample.
      const cap = Math.max(0, Number(quiz.size) || 0);
      if (cap > 0 && pool.length > cap) {
        const byQuotient = {};
        for (const q of pool) (byQuotient[q.quotient] = byQuotient[q.quotient] || []).push(q);
        const codes = shuffle(Object.keys(byQuotient));
        const base = Math.floor(cap / codes.length);
        let rem = cap - base * codes.length;
        const counts = codes.map(() => base + (rem-- > 0 ? 1 : 0));
        questions = codes.flatMap((code, i) => shuffle(byQuotient[code]).slice(0, counts[i]));
        if (questions.length < cap) {
          const chosen = new Set(questions.map(q => String(q._id)));
          const rest = pool.filter(q => !chosen.has(String(q._id)));
          questions.push(...shuffle(rest).slice(0, cap - questions.length));
        }
        questions = shuffle(questions);
      } else {
        questions = pool;
      }
    } else {
      const size = Math.max(1, Number(quiz.size) || 8);
      // Match pre-partition English questions (no lang field) as well as "en".
      const lq = (quiz.lang === "sn")
        ? { lang: "sn" }
        : { $or: [{ lang: "en" }, { lang: { $exists: false } }, { lang: null }] };
      const activeCodes = (quiz.quotients && quiz.quotients.length)
        ? quiz.quotients
        : (await EightQTConfig.find({ active: true }).lean()).map(c => c.code);
      if (quiz.drawStrategy === "random") {
        const pool = await EightQTQuestion.find({ quotient: { $in: activeCodes }, active: true, ...lq }).lean();
        questions = shuffle(pool).slice(0, size);
      } else {
        const codes = shuffle([...activeCodes]);
        const base = Math.floor(size / codes.length);
        let rem = size - base * codes.length;
        const counts = codes.map(() => base + (rem-- > 0 ? 1 : 0));
        const buckets = await Promise.all(codes.map(async (code, i) => {
          if (counts[i] <= 0) return [];
          const pool = await EightQTQuestion.find({ quotient: code, active: true, ...lq }).lean();
          return shuffle(pool).slice(0, counts[i]);
        }));
        questions = shuffle(buckets.flat());
      }
    }

    // Flag the best option per question (highest points toward its primary quotient)
    const preview = questions.map((q, n) => {
      let bestIdx = 0, bestPts = -1;
      (q.options || []).forEach((opt, oi) => {
        const pts = Number(opt.scores?.[q.quotient] || 0);
        if (pts > bestPts) { bestPts = pts; bestIdx = oi; }
      });
      return {
        n: n + 1,
        _id: q._id,
        quotient: q.quotient,
        isBlended: q.isBlended,
        active: q.active,
        text: q.text,
        options: (q.options || []).map((opt, oi) => ({
          text: opt.text, scores: opt.scores || {}, isBest: oi === bestIdx
        }))
      };
    });

    res.json({
      ok: true,
      quiz: {
        _id: quiz._id, title: quiz.title, slug: quiz.slug, mode: quiz.mode, lang: quiz.lang || "en",
        size: quiz.size, drawStrategy: quiz.drawStrategy, isDefault: quiz.isDefault,
        retakeDays: quiz.retakeDays || 0, maxAttemptsPerPerson: quiz.maxAttemptsPerPerson || 0,
        avoidRepeatQuestions: quiz.avoidRepeatQuestions !== false,
        opensAt: quiz.opensAt, closesAt: quiz.closesAt
      },
      count: preview.length,
      poolSize,
      questions: preview
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create
// POST /admin/8qt/quizzes  { title, mode, size, drawStrategy, quotients[], questionIds[], shuffleQuestions, shuffleOptions, active, isDefault }
router.post("/quizzes", writeOnly, async (req, res) => {
  try {
    const body = req.body || {};
    if (!body.title || !String(body.title).trim()) {
      return res.status(400).json({ error: "title is required" });
    }
    const doc = {
      title: String(body.title).trim(),
      description: body.description || "",
      lang: (body.lang === "sn") ? "sn" : "en",
      mode: body.mode === "fixed" ? "fixed" : "dynamic",
      size: body.size !== undefined ? Math.max(0, Number(body.size) || 0) : 8, // 0 = serve all (fixed mode)
      drawStrategy: body.drawStrategy === "random" ? "random" : "even",
      quotients: Array.isArray(body.quotients) ? body.quotients : [],
      questionIds: Array.isArray(body.questionIds) ? body.questionIds : [],
      shuffleQuestions: body.shuffleQuestions !== false && body.shuffleQuestions !== "false",
      shuffleOptions:   body.shuffleOptions   !== false && body.shuffleOptions   !== "false",
      retakeDays:           Math.max(0, Number(body.retakeDays) || 0),
      maxAttemptsPerPerson: Math.max(0, Number(body.maxAttemptsPerPerson) || 0),
      avoidRepeatQuestions: body.avoidRepeatQuestions !== false && body.avoidRepeatQuestions !== "false",
      opensAt:  body.opensAt  ? new Date(body.opensAt)  : null,
      closesAt: body.closesAt ? new Date(body.closesAt) : null,
      active: body.active !== false && body.active !== "false",
      isDefault: !!body.isDefault && body.isDefault !== "false",
      createdBy: req.user._id
    };
    if (body.slug) doc.slug = String(body.slug).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    const quiz = await EightQTQuiz.create(doc);
    // Only one default PER LANGUAGE
    if (quiz.isDefault) {
      await EightQTQuiz.updateMany(
        { _id: { $ne: quiz._id }, lang: quiz.lang }, { $set: { isDefault: false } });
    }
    res.json({ ok: true, quiz });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: "A quiz with that slug already exists" });
    res.status(500).json({ error: err.message });
  }
});

// Update
// PATCH /admin/8qt/quizzes/:id
router.patch("/quizzes/:id", writeOnly, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "bad id" });
    const allowed = ["title", "description", "mode", "size", "drawStrategy",
      "quotients", "questionIds", "shuffleQuestions", "shuffleOptions", "active", "isDefault", "slug",
      "retakeDays", "maxAttemptsPerPerson", "avoidRepeatQuestions", "opensAt", "closesAt"];
    const update = {};
    for (const k of allowed) if (req.body[k] !== undefined) update[k] = req.body[k];
    if (update.size !== undefined) update.size = Math.max(0, Number(update.size) || 0); // 0 = serve all (fixed mode)
    if (update.retakeDays !== undefined) update.retakeDays = Math.max(0, Number(update.retakeDays) || 0);
    if (update.maxAttemptsPerPerson !== undefined) update.maxAttemptsPerPerson = Math.max(0, Number(update.maxAttemptsPerPerson) || 0);
    if (update.opensAt  !== undefined) update.opensAt  = update.opensAt  ? new Date(update.opensAt)  : null;
    if (update.closesAt !== undefined) update.closesAt = update.closesAt ? new Date(update.closesAt) : null;
    if (update.slug) update.slug = String(update.slug).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

    // NOTE: `lang` is intentionally NOT in `allowed` - a quiz can't change
    // language, since that would strand its questions in the other partition.
    const quiz = await EightQTQuiz.findByIdAndUpdate(req.params.id, { $set: update }, { new: true });
    if (!quiz) return res.status(404).json({ error: "Quiz not found" });
    if (update.isDefault === true || update.isDefault === "true") {
      await EightQTQuiz.updateMany(
        { _id: { $ne: quiz._id }, lang: quiz.lang || "en" }, { $set: { isDefault: false } });
    }
    res.json({ ok: true, quiz });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: "A quiz with that slug already exists" });
    res.status(500).json({ error: err.message });
  }
});

// Set default (unset the rest)
// POST /admin/8qt/quizzes/:id/default
router.post("/quizzes/:id/default", writeOnly, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "bad id" });
    const quiz = await EightQTQuiz.findByIdAndUpdate(
      req.params.id, { $set: { isDefault: true, active: true } }, { new: true }
    );
    if (!quiz) return res.status(404).json({ error: "Quiz not found" });
    // Only clear the default within the SAME language, so en and sn each keep
    // their own default served at /8qt and /8qt/sn respectively.
    await EightQTQuiz.updateMany(
      { _id: { $ne: quiz._id }, lang: quiz.lang || "en" }, { $set: { isDefault: false } });
    res.json({ ok: true, quiz });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete
// DELETE /admin/8qt/quizzes/:id
router.delete("/quizzes/:id", writeOnly, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: "bad id" });
    await EightQTQuiz.findByIdAndDelete(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;