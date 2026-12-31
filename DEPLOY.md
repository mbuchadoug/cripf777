# ZimQuote school alerts: final pack (v7) - uses only your approved Utility templates

| Alert (outside 24h) | Template | Buttons → what the tap opens |
|---|---|---|
| Application (bot, web form, /zq-admin/school-applications) | `school_app_card` ✅ | 📄 View Application → 🔒 Application preview + Activate & Open · 📋 All Applications |
| Enquiry with message (bot, School Activity, school-applications) | `school_enq_msg_card` ✅ | 💬 View Enquiry → 🔒 Enquiry preview + Activate & Open · 📋 All Enquiries |
| Enquiry without a message | `school_enq_card` ✅ | same two |
| Profile view (bot, group links, admin web) | `zq_view_alert_btn` ⏳ in review | See Visitor → 🔓 $100 Activate card |
| Admin alert (both admin numbers, full parent number) | your current `ZQ_ADMIN_ALERT_TEMPLATE` ✅ | - |

- **Inside 24h:** the school gets the in-chat cards from your screenshots.
- **Admin 263771446827** also gets every school alert exactly as the school does.
- **Marketing templates are not used:** `school_view_card`, `school_view_alert` and `zq_admin_card` are never sent. You can delete them in WhatsApp Manager.
- **Until `zq_view_alert_btn` is approved:** profile views outside 24h arrive masked without a button, as now.

## Deploy (over any earlier pack)
```bash
cd /var/www/cripf777
B=backup_v7_$(date +%Y%m%d_%H%M); mkdir -p $B/services $B/routes
cp services/{adminActivity,schoolApplicationLeads,schoolNotifications,zqLeadAlerts}.js $B/services/ && cp routes/schoolAdmin.js $B/routes/
unzip -o ~/zimquote-school-alerts-final.zip -d /tmp/zqv7
cp /tmp/zqv7/services/*.js services/ && cp /tmp/zqv7/routes/*.js routes/
md5sum -c <<'EOF'
6f5c1c9915a45fce4e05afbf8843c859  services/adminActivity.js
3a6b131c31e395c2bd757e4c9d910795  services/schoolApplicationLeads.js
10c06ce3fdc8423252a3ef5631ef4ca3  services/schoolNotifications.js
969c6a65a1271d84c0cf8a9682fa2dbd  services/zqLeadAlerts.js
9e532ac27bc220d682008ece0f140ae9  routes/schoolAdmin.js
EOF
pm2 restart cripfcnt
```
Undo: `cp $B/services/*.js services/ && cp $B/routes/*.js routes/ && pm2 restart cripfcnt`

## Test now (applications + enquiries are live)
1. **/zq-admin/school-applications → New Application** for Flint Hill.
   - The school and 0771 446 827 get **📝 New application received** with **View Application / All Applications**.
   - Tap View Application. You should see 🔒 Application preview + Activate & Open.
2. **New Enquiry** with a message.
   - They get **💬 New parent enquiry** with the message, the masked number, and **View Enquiry / All Enquiries**.
3. Both admin phones get the admin alert with the full number.
4. After `zq_view_alert_btn` is approved, go to **🔔 Alert Check → Send test (Profile view)**. You should get **See Visitor**.

## Settings (.env, optional)
- `ZQ_SCHOOL_ENQ_SHOW_MESSAGE=0`: hide the message on enquiries.
- `ZQ_ADMIN_SCHOOL_COPY_PHONES=263771446827`: who gets the school copies.
- `ZQ_SCHOOL_MASK_INACTIVE=0`: mask trial schools only.
