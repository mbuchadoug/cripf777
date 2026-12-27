# Trial alerts that work like school applications (27 Dec 2026, v2)

## The short version
Use the two templates Meta already approved on 25 Dec as **Utility**: `zq_view_alert` and `zq_enquiry_alert`. They work exactly like `school_new_application`. The alert's button (**See Visitor** / **View Enquiry**) opens a masked preview, and that preview has **🔓 Activate** with the prices.

**Do not create `zq_view_unlock` / `zq_enquiry_unlock`.** Meta flags "activate / unlock / contact them first" wording as Marketing. In the "Category does not match" box, press **Cancel** and leave them.

## Why the 25 Dec templates "didn't work"
- **zq_enquiry_alert did work.** Your admin page shows "4 School tried to open": schools tapped View Enquiry and got the preview + Unlock.
- **zq_view_alert was never sent to schools.** The school profile-view code tried only `school_view_activate` (never approved), then fell back to the old button-less `school_profile_view`. That's your screenshot. It is fixed here.

## What changes
| Locked (trial / unpaid) | Inside 24h | Outside 24h |
|---|---|---|
| School profile view | card [Activate & View] [Who Viewed Me] | **zq_view_alert**: See Visitor → Activate card (was: no button) |
| School enquiry | card [View Enquiry] [**Activate & View**] (was: All Enquiries) | zq_enquiry_alert: View Enquiry → masked preview + Activate |
| Seller / tutor view | card [Activate & See] on **every** alert number | **zq_view_alert**: See Visitor → Activate card. The plain alert only goes where this fails. |
| Seller enquiry | card [**Activate & View**] [View Enquiry] | zq_enquiry_alert: View Enquiry → masked + Activate |
| Seller held lead | card [Activate & View] | zq_enquiry_alert: button → Activate, then the old teaser |

- **Paid accounts are unchanged.**
- Seller masks now use XXX, not ***.

## Files (Acorn-checked)
- `services/zqLeadAlerts.js`
- `services/schoolApplicationLeads.js`
- `services/sellerTrial.js`
- `services/supplierNotifications.js` (CRLF kept)
- `routes/zqAlertTemplatesAdmin.js`

The versions these files were built from:
- `supplierNotifications.js`: the copy you sent today.
- `zqLeadAlerts.js` and `zqAlertTemplatesAdmin.js`: the 26 Dec pack.
- `schoolApplicationLeads.js`: the 25 Dec pack.
- `sellerTrial.js`: the 23 Dec pack.

If you changed any of these on the server since, send them first.

## Deploy
1. Back up the 5 files, then copy these into `/var/www/cripf777`.
2. Run `pm2 restart cripfcnt`.

No Meta work needed.

## Tests
16 checks pass (t19).
