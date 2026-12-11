// models/adminAlertPref.js
// One settings document (key "global") for ZimQuote admin activity alerts:
// which activity types go to the admin WhatsApp numbers, pause, and when each
// admin number last messaged the bot (WhatsApp only delivers plain bot messages
// inside the 24-hour window after the admin's last message).
import mongoose from "mongoose";

const AdminAlertPrefSchema = new mongoose.Schema({
  key:         { type: String, default: "global", unique: true },
  whatsapp: {
    search: { type: Boolean, default: true },   // product / service / school / tutor searches
    quote:  { type: Boolean, default: true },   // quote requests
    biker:  { type: Boolean, default: true },   // biker searches + requests
    view:   { type: Boolean, default: true },   // school / supplier / tutor / biker profile views
    review: { type: Boolean, default: true }    // new / updated reviews
  },
  includeOwn:  { type: Boolean, default: false },  // alert when an admin number itself searches/views
  pausedUntil: { type: Date, default: null },
  lastInbound: { type: mongoose.Schema.Types.Mixed, default: {} }   // { "2637…": Date }
}, { timestamps: true, minimize: false });

export default mongoose.models.AdminAlertPref || mongoose.model("AdminAlertPref", AdminAlertPrefSchema);
