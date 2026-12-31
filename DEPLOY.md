# ZimQuote: school alerts with buttons outside 24h + an admin copy (31 Dec 2026, v2)

## Why Tots Academy got a plain message with no button
Before sending the button template `zq_view_alert`, the code asked Meta which
templates are approved. Your Meta token can see more than one WhatsApp account
(ZimQuote line, CRIPFCnt line). The code read the template list from the first
account, which was probably not the ZimQuote line. That list doesn't contain
`zq_view_alert`, so the code skipped it as "not approved" and sent the old
button-less `school_profile_view`.

I reproduced your screenshot word for word with the code you have now.

## What this changes
- **The right WhatsApp account.** The code now picks the account that owns the bot's own number, 263771143904.
- **Button templates always really go to Meta.** Nothing is skipped on a guess any more.
- **Language fix.** If a template only exists as English (US) or English (UK), it resends in that language.
- **Second button template.** If Meta refuses `zq_view_alert`, the view goes out on `zq_enquiry_alert`, which carries the same masked number and the same 🔓 button.
- **Outside 24h the school gets:**
  - **Views, Apply taps and application-form opens:** `zq_view_alert` → **See Visitor** → the $100 Activate card.
  - **Enquiries, visits and place enquiries:** `zq_enquiry_alert` → **View Enquiry** → masked preview + Activate.
  - **Applications:** `school_new_application` → **View Application** → "🔒 Application preview" with **Activate & Open / All Applications / Menu**.
- **Inside 24h the school gets the buttons cards from your screenshots:**
  - views: "A parent viewed your school profile" with **Activate & View / Who Viewed Me**;
  - applications: "New application received" with **View Application** and the Activate button.
- **Admins:**
  - each admin number gets a **copy of exactly what the school got**: same template, same buttons, same masked number;
  - plus the short alert as before ("School profile viewed: X · Chisipite, Harare · 🔒 trial…") with the **full** customer number.
  - The long "School got →" text is gone.
- **Alert Check page** (school page → 🔔 Alert Check) now shows which WhatsApp account is used and the last error Meta gave for each button template.

## 1. Check the server files (stop if any line says FAILED)
```bash
cd /var/www/cripf777
md5sum -c <<'EOF'
03833d6e3d6e0d08e7d021b97366e33b  services/schoolApplicationLeads.js
6e19c96a2593e69f2d76cd14db424203  services/schoolNotifications.js
0fca6b2cd5dbffba716d0ac2f5ee351f  services/schoolApplicationForm.js
60dbd28f3b0a2efe6c66db202094bf88  services/zqLeadAlerts.js
4473a26409b5e756ef6a194d5ea332e0  routes/schoolAdmin.js
EOF
```
If `zqLeadAlerts.js` FAILS, don't deploy. Send me that file.

## 2. Back up and deploy
```bash
cd /var/www/cripf777
B=backup_school_alerts2_$(date +%Y%m%d_%H%M); mkdir -p $B/services $B/routes
cp services/{schoolApplicationLeads,schoolNotifications,schoolApplicationForm,zqLeadAlerts}.js $B/services/ && cp routes/schoolAdmin.js $B/routes/
unzip -o ~/zimquote-school-alerts-v2.zip -d /tmp/zqsa2
cp /tmp/zqsa2/services/*.js services/ && cp /tmp/zqsa2/routes/*.js routes/
md5sum -c <<'EOF'
3b0910f18b7048bbd64638c4bf55d591  services/schoolApplicationLeads.js
132065148c1962b0f4a9703fe33eeb2f  services/schoolNotifications.js
4bea1dafa434c42cb48aa77948898e98  services/schoolApplicationForm.js
0e94019fb7b76d21b232746facbda57e  services/zqLeadAlerts.js
12be8c3e2c6fdbbfc65ea3d3d1190cd7  routes/schoolAdmin.js
EOF
pm2 restart cripfcnt
```
Optional but safest: if you know the ZimQuote WhatsApp Business Account ID (WhatsApp Manager → Account tools), put it in `.env`:
```
WHATSAPP_BUSINESS_ACCOUNT_ID=<that id>
```
Then run `pm2 restart cripfcnt --update-env`.

## 3. Undo
```bash
cd /var/www/cripf777 && cp $B/services/*.js services/ && cp $B/routes/*.js routes/ && pm2 restart cripfcnt
```

## 4. Test (2 minutes)
1. Open Tots Academy and tap **🔔 Alert Check**. Check the "WhatsApp account" line, then tap **Send test** (Profile view).
   - Each line should say `zq_view_alert template (See Visitor button) · showed 078 XXX XX58`.
2. On the school phone, the message has a **See Visitor** button. Tapping it opens the Activate card ($100, EcoCash).
3. Both admin phones get the same message, plus the short admin alert with the full number.
4. If a line says something other than `zq_view_alert`, the page now shows Meta's own error under "Templates". Send me that line.
5. Watch the log for Meta errors:
   ```bash
   pm2 logs cripfcnt --lines 200 | grep "ZQ TEMPLATE"
   ```
   No output means no button template was refused.

## Switches (.env, optional)
- `ZQ_ADMIN_SCHOOL_COPY=0`: stop the admin copies.
- `ZQ_SCHOOL_MASK_INACTIVE=0`: mask trial schools only.
