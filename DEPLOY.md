# One "View Enquiry" alert for schools and sellers

Server: `/var/www/cripf777` · pm2 app `cripfcnt`. No new packages. No new `.env` keys are needed; the page uses the WABA id the Broadcast page already finds.

## What changes

The same rule now applies to **🏫 School Activity** and **👁 Profile Activity** enquiries.

**You choose, per send:**
* **Message:** 📖 *Open* (they read it in the alert) or 🔒 *Hidden* ("tap View Enquiry to read it").
* **Number:** *Auto* or *🎁 Full to everyone* (a free sample).
  * **Auto:** the **full** number goes to paid / activated accounts. 🧪 Trial and inactive accounts get it **masked** as `077 XXX XX18`.
  * **🎁 Full to everyone:** this one enquiry opens fully, even for a trial account.

**Every alert carries a 💬 View Enquiry button:**
* **Paid / activated:** the full enquiry with the number and a wa.me chat link.
* **Trial / inactive:** the masked card plus **🔓 Activate & View**, at the same prices as today:
  * **Schools:** $100 / year
  * **Sellers:** $10 / month or $80 / year
  * Payment is EcoCash / OneMoney.
* **After paying:** schools open the enquiry in full. Sellers get the full enquiry replayed automatically.

**Seller profile views (Profile Activity):** unpaid sellers get the masked visitor and a **See Visitor → Activate** button. This starts once `zq_view_alert` is approved; until then the old alert is used.

**Masks** no longer use `*`. WhatsApp was turning `077 *** **18` into bold, so it showed `077 * **18`. Masks are now `077 XXX XX18`, and names are masked as `R••• M•••`.

## Templates: two new ones cover everything
Open **Admin → 📨 Alert Templates** (new menu item). It shows each template's status, read live from Meta.

1. Click **📤 Submit to Meta** on these two:
   * `zq_enquiry_alert`: "New enquiry for {{1}} … From … Message … Reference …" with a **[View Enquiry]** button
   * `zq_view_alert`: "Someone viewed {{1}} … Visitor … Via … Time …" with a **[See Visitor]** button
2. Both are Utility, English, and work for schools and sellers alike; the button decides what opens. Your old `school_enquiry_waiting` / `school_view_activate` can be resubmitted from the same page if they were rejected.
3. Wait for them to show **APPROVED** (minutes to hours).

Until they're approved nothing breaks. Alerts skip any template that isn't approved and use the ones already live:
* **Schools:** `school_enquiry_waiting`, then `school_new_enquiry`. This is the one in your screenshot.
* **Sellers:** `supplier_new_request_v2`. Its buttons are wired to **View Enquiry** / Main Menu.

## Files

| From this zip | Change |
|---|---|
| `services/zqLeadAlerts.js` | **NEW.** Shared templates, Meta status check and submit, seller enquiry send / open, seller view alert |
| `routes/zqAlertTemplatesAdmin.js` | **NEW.** 📨 Alert Templates page |
| `routes/supplierAdmin.js` | School Activity and Profile Activity: message open/hidden and number auto/full. Adds the menu link. Based on the bulk-fix file you sent (CRLF kept) |
| `services/schoolApplicationLeads.js` | Uses `zq_enquiry_alert` first. Full number for activated schools, masked for trial / inactive. New masks. Includes yesterday's open-message change |
| `services/zqConcierge.js` | One hook so a seller's **View Enquiry** tap opens the enquiry. Based on the Verify pack |

```bash
cd /var/www/cripf777
B=bak-$(date +%F-%H%M); mkdir -p $B/services $B/routes
cp services/schoolApplicationLeads.js services/zqConcierge.js $B/services/
cp routes/supplierAdmin.js $B/routes/
# upload the 5 files, then:
for f in services/zqLeadAlerts.js routes/zqAlertTemplatesAdmin.js routes/supplierAdmin.js services/schoolApplicationLeads.js services/zqConcierge.js; do node --check $f || echo "CHECK $f"; done
pm2 restart cripfcnt
```

## Test after deploying
1. **📨 Alert Templates:** submit the two new templates.
2. **School Activity:**
   1. Choose Enquiry, put your own number as the parent, and pick a 🧪 trial school whose alert number is your other phone.
   2. Choose Open + Auto and send.
   3. You get the message with `077 XXX XX..`. Tap View Enquiry: you see the Activate card ($100).
3. **Profile Activity:**
   1. Do the same with a trial seller.
   2. Tap View Enquiry: you see the masked card with $10 / $80 **🔓 Activate & View**.

## Checked
* **Templates and alerts:** 24 checks on the real services:
  * schools and sellers, open / hidden message, trial / inactive / paid / free sample
  * the in-window card, and the fallback when a template is pending
  * replay after paying, a stranger can't open someone else's enquiry
  * the view alert, and submitting a template to Meta
* **Send routes:** 15 checks on Profile Activity and School Activity, including that the old modes are unchanged when the new box isn't used.
* **The Alert Templates page:** 5 checks.
* **Both admin pages clicked through in a headless browser**, and all 29 page scripts parse.
* **Earlier test suites still pass:** chatbot t3, t5, t7, t8, t10, t11 and Verify t12.

## Rollback
1. Copy the 3 changed files back from `bak-<date>/`.
2. Delete `services/zqLeadAlerts.js` and `routes/zqAlertTemplatesAdmin.js`.
3. Run `pm2 restart cripfcnt`.
