import express from "express";
import Stripe from "stripe";
import dotenv from "dotenv";
import User from "../models/user.js";
import AuditPurchase from "../models/auditPurchase.js";
import Payment from "../models/payment.js";
import { processSuccessfulPayment } from "./payments.js";
// ── 8QT certificate handler ──────────────────────────────────
import { handle8QTCertificate } from "./stripe_webhook_8qt.js";
// ── Grocery order handler (ZimQuote delivery) ─────────────────
import { markPaidByReference } from "./groceryOrders.js";

dotenv.config();

const router = express.Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

router.post("/", async (req, res) => {
  const sig = req.headers["stripe-signature"];
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;

  let event;

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      sig,
      endpointSecret
    );
  } catch (err) {
    console.error("❌ Webhook verification failed:", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // ✅ PAYMENT SUCCESS
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const meta = session.metadata || {};

    // 1️⃣ LIVE SCOI CREDITS
    if (meta.userId && meta.credits) {
      const credits = Number(meta.credits);
      if (credits > 0) {
        await User.findByIdAndUpdate(meta.userId, {
          $inc: { auditCredits: credits },
          $set: { paidAt: new Date() }
        });
        console.log(`✅ Added ${credits} SCOI credits to user ${meta.userId}`);
      }
    }

    // 2️⃣ SCOI AUDIT REPORT PURCHASE (with auto PDF generation)
    if (meta.type === "scoi_audit_report") {
      const { userId, auditId, auditModel, price } = meta;

      if (!userId || !auditId) {
        console.error("❌ Missing metadata for audit purchase");
        return;
      }

      const exists = await AuditPurchase.findOne({
        stripeSessionId: session.id
      });

      if (exists) {
        console.log("⚠️ Duplicate webhook ignored:", session.id);
        return;
      }

      try {
        await AuditPurchase.create({
          userId,
          auditId,
          pricePaid: Number(price || 0),
          stripeSessionId: session.id
        });

        console.log(`✅ SCOI audit purchased: ${auditId} by user ${userId}`);

        // Get audit
        let audit;
        if (auditModel === "SpecialScoiAudit") {
          const SpecialScoiAudit = (await import("../models/specialScoiAudit.js")).default;
          audit = await SpecialScoiAudit.findById(auditId);
        } else {
          const PlacementAudit = (await import("../models/placementAudit.js")).default;
          audit = await PlacementAudit.findById(auditId);
        }

        if (!audit) {
          console.error(`❌ Audit not found: ${auditId}`);
          return;
        }

        // ✨ AUTO-GENERATE PDF
        if (!audit.pdfUrl) {
          console.log(`[PDF Auto-Gen] Generating PDF for audit: ${auditId}`);

          // FIX: the util file is generateScoiAuditPdf.js and exports generateScoiAuditPdf
          const { generateScoiAuditPdf: generateScoiPdf } = await import("../utils/generateScoiAuditPdf.js");
         // const pdf = await generateScoiPdf(audit);
         const pdf = await generateScoiPdf({ audit, req });

          audit.pdfUrl = pdf.url;
          audit.isPaid = true;
          await audit.save();

          console.log(`[PDF Auto-Gen] ✅ PDF generated: ${pdf.url}`);
        } else {
          audit.isPaid = true;
          await audit.save();
          console.log(`[PDF Auto-Gen] PDF already exists`);
        }

      } catch (err) {
        console.error('[SCOI Purchase Error]', err);
      }
    }

    // 3️⃣ EMPLOYEE UPGRADE
    if (meta.upgradeType === "employee_full_access" && meta.orgSlug === "cripfcnt-school") {
      // ... existing employee upgrade code ...
    }

    // 4️⃣ 8QT CERTIFICATE PURCHASE
    if (meta.type === "8qt_certificate") {
      try {
        await handle8QTCertificate(session);
      } catch (err) {
        // Log but don't fail the webhook - Stripe needs a 200
        console.error("[8qt webhook] certificate handler error:", err.message);
      }
    }

    // 6️⃣ SUBSCRIPTION (parent/teacher plan via Stripe card)
    if (meta.type === "subscription" && (meta.paymentId || meta.reference)) {
      try {
        let payment = meta.paymentId ? await Payment.findById(meta.paymentId) : null;
        if (!payment && meta.reference) payment = await Payment.findOne({ reference: meta.reference });
        if (payment) {
          await processSuccessfulPayment(payment._id); // flips user to paid + assigns paid quizzes
          console.log(`✅ Subscription activated via Stripe for payment ${payment._id}`);
        } else {
          console.error("[stripe subscription] no matching payment for", meta);
        }
      } catch (err) {
        console.error("[stripe subscription webhook]", err.message);
      }
    }

    // 6️⃣b ST EURIT WEBSITE APPLICATION (registration fee via card)
    if (meta.type === "steurit_application" && meta.reference) {
      try {
        const { completeSteuritApplication } = await import("./steuritApplyRouter.js");
        await completeSteuritApplication(meta.reference, "card");
        console.log(`✅ St Eurit application paid via Stripe: ${meta.reference}`);
      } catch (err) {
        // Log but don't fail the webhook - Stripe needs a 200.
        console.error("[steurit application webhook]", err.message);
      }
    }

    // 7️⃣ FOUNDERS 100 - first-year membership ($5,000)
    if (meta.type === "founders_membership" && meta.userId) {
      try {
        const { activateFoundersMembership } = await import("./founders.js");
        await activateFoundersMembership(meta.userId, session);
        console.log(`✅ Founders membership activated via Stripe for user ${meta.userId}`);
      } catch (err) {
        console.error("[founders membership webhook]", err.message);
      }
    }

    // 8️⃣ FOUNDERS 100 - annual renewal ($250)
    if (meta.type === "founders_renewal" && meta.userId) {
      try {
        const { renewFoundersMembership } = await import("./founders.js");
        await renewFoundersMembership(meta.userId, session);
        console.log(`✅ Founders renewal applied via Stripe for user ${meta.userId}`);
      } catch (err) {
        console.error("[founders renewal webhook]", err.message);
      }
    }

    // 5️⃣ GROCERY ORDER (ZimQuote delivery)
    if (meta.type === "grocery_order" && meta.reference) {
      try {
        await markPaidByReference(meta.reference, "stripe");
        console.log(`✅ Grocery order paid via Stripe: ${meta.reference}`);
      } catch (err) {
        // Log but don't fail the webhook - Stripe needs a 200.
        console.error("[grocery stripe webhook]", err.message);
      }
    }
  }

  res.json({ received: true });
});

export default router;