# ZimQuote: school number replies, trial-school masking, bulk seller trial

## What this fixes

1. **Replying with a number on a school group link sometimes opened "Request Sellers".**
   This happened on numbers that already had an old, unfinished flow saved, for example:
   - a business owner's own phone (yours)
   - a phone that once started Request Sellers

   The number handler treated that leftover as "busy" and skipped the school.
   - Opening a group link now clears an unfinished Request Sellers or order.
   - It also notes which old states were already there, so leftovers can't block the number.
   - A flow started *after* the list (Apply, Ask a Question, a new request, a business flow) still gets the number, as before.
   - The school search results list clears an unfinished Request Sellers in the same way.

2. **Trial schools: masked profile views, enquiries and applications.**
   The patched `schoolNotifications.js` (sent with school trials v2) never reached the server. The copy you sent on 21 Dec has no trial checks, so trial schools got full parent numbers.
   - This copy masks views and holds enquiries, visit requests and place enquiries behind the Activate button.
   - It applies however the school was opened: search, group link, school link or branch.
   - It finds the right school even when one alert number (for example your admin line) is on several schools.
   - Applications (WhatsApp form and web form) were already held in the engine and form service. They now also work when the school's alert number is set only under Application Form → Notify phone.

3. **Suppliers page: no "🧪 Trial selected" button.**
   The file has had it since the last zip, but the server is still running the older `routes/supplierAdmin.js` (phase 1). Upload this one with `sellerTrial.js` and `supplierProfile.js`. Without the model, trial fields are silently dropped.

## Files (copy over the server files)

| File | Server path |
|---|---|
| services/chatbotEngine.js | /var/www/cripf777/services/ |
| services/groupSmartLink.js | /var/www/cripf777/services/ |
| services/schoolNotifications.js | /var/www/cripf777/services/ |
| services/schoolApplicationLeads.js | /var/www/cripf777/services/ |
| services/schoolSearch.js | /var/www/cripf777/services/ |
| services/sellerTrial.js | /var/www/cripf777/services/ (same as last zip) |
| routes/supplierAdmin.js | /var/www/cripf777/routes/ |
| models/supplierProfile.js | /var/www/cripf777/models/ (same as last zip) |

Then run:

```
pm2 restart cripfcnt
pm2 logs cripfcnt --lines 200 | grep "SUPPLIER ADMIN"
```

You should see `[SUPPLIER ADMIN] loaded: bulk Trial / End trial buttons (v2026-12-23)`. If not, the old file is still the one running.

## Check after deploy

1. From your own number, send `ZQ:SGROUP:schools` and reply `12`. The school profile should open, not Request Sellers.
2. Put a test school on trial and open it from another phone. The school's phones should get a masked number with an Activate button.
3. On Suppliers, tick sellers. **🧪 Trial selected** and **⏹ End trial** should appear next to Activate / Deactivate.

If a number still doesn't open, the log shows `[GROUP #] <phone> "12" not opened - busy=… biz=…`. Send me that line.

No new .env values. No new templates.
