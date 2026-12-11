# ZimQuote - Admin Live Activity (search, quote, biker, profile-view alerts)

## Files (copy over the server copies in /var/www/cripf777)
models/searchCommandLog.js        (new enum values + index - existing logs untouched)
models/adminAlertPref.js          NEW
services/adminActivity.js         NEW - one hub: logs to Search Logs + WhatsApps the admins
services/searchCommandLogger.js   no-result searches raise an alert
services/sellerSearchList.js      product / category searches
services/schoolSearch.js          school searches
services/tutorSearch.js           tutor searches
services/bikerDispatch.js         biker hub visits, biker requests, rider profile views
services/quoteDesk.js             quote requests -> activity feed; both numbers get Quote Desk alerts
services/schoolNotifications.js   school profile views
services/supplierNotifications.js supplier / tutor profile views
services/chatbotEngine.js         records admin messages (24h window) + "alerts" commands
routes/adminActivityAdmin.js      NEW - /zq-admin/activity page, feed, settings
routes/supplierAdmin.js           nav item, live toasts on every admin page, Search Logs type filters

## .env (optional - defaults already use your two numbers)
ZQ_ADMIN_ALERT_PHONES=263771446827,263789901058
ZQ_ADMIN_ALERT_HOURLY_CAP=60
ZQ_ADMIN_ALERT_TEMPLATE=zq_admin_activity      # only after Meta approves it

## Restart
pm2 restart cripfcnt --update-env

## WhatsApp 24-hour rule
WhatsApp only delivers free-text bot messages to a number that messaged the bot in the last 24h.
- Quick way: send "alerts" to the bot from each number once a day.
- Permanent way: in Meta WhatsApp Manager create a UTILITY template named zq_admin_activity (English), body:
  New ZimQuote activity: {{1}} Details: {{2}} Customer: {{3}} Open: {{4}} This is an automated alert from ZimQuote.
  Once approved, set ZQ_ADMIN_ALERT_TEMPLATE and restart. The Live Activity page shows each number's status.

## Commands (from either admin number to the bot)
alerts        status
alerts off    stop WhatsApp alerts (web feed keeps running)
alerts on     resume
alerts 2h     pause 2 hours (also 30m, 4h...)

## Test after deploy
1. From a non-admin phone: search "cement", open a seller, request a quote, tap Bikers.
2. /zq-admin/activity shows each row within ~5s; other admin pages show a toast.
3. Both phones get WhatsApp alerts (if inside the 24h window or the template is live).
