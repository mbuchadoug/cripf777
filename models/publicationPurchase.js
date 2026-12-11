// models/publicationPurchase.js
// Records a completed Stripe purchase of a Publication. Mirrors auditPurchase.js
// so the gating logic feels identical, but in its own collection.
import mongoose from "mongoose";

const PublicationPurchaseSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
    index: true
  },

  publicationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Publication",
    required: true,
    index: true
  },

  pricePaid: { type: Number, required: true }, // cents
  currency:  { type: String, default: "usd" },

  stripeSessionId:     { type: String, required: true, unique: true },
  stripePaymentIntent: String,
  customerEmail:       String,
  status:              { type: String, default: "completed" },

  purchasedAt: { type: Date, default: Date.now }
}, {
  collection: "publication_purchases"
});

export default mongoose.model("PublicationPurchase", PublicationPurchaseSchema);
