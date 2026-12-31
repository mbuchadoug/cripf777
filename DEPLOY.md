# ZimQuote: school alerts for trial and unpaid schools (31 Dec 2026)

## What was wrong (Flint Hill)
A payment was matched to a school by **phone number** as well as by school.
Flint Hill shares a number with another school that paid $100. That payment
switched Flint Hill's trial off, so parents' full numbers went out with no
buttons, on the old `school_profile_view` template. The harness reproduces your
screenshot exactly with the old code.

Now only a school's **own** payments count. Any trial that was switched off this
way has to be restored once (step 4).

## What changes
| File | Change |
|---|---|
| services/schoolApplicationLeads.js | Payments are matched by school only. **Unpaid (inactive or expired) schools are masked too**, with the same 🔓 Activate buttons and $100 EcoCash (`ZQ_SCHOOL_MASK_INACTIVE=0` turns this off). Adds the admin delivery report and the trial repair. |
| services/schoolNotifications.js | Views, enquiries, visit and place requests, Apply taps and Smart Card leads go out masked with buttons. In the 24h window that is a buttons card; outside it, `zq_view_alert` (See Visitor) or `zq_enquiry_alert` (View Enquiry). Each event sends the admins **one** report: the real number, plus what each school number got (template or buttons, ✅ or ❌). |
| services/schoolApplicationForm.js | "Application form opened" for a locked school: masked, with Activate, and works outside 24h. Sends the admin report. |
| routes/supplierAdmin.js | School Activity (admin on behalf of a parent) passes the real number to the admin report (2 lines). |
| routes/schoolAdmin.js | New **🔔 Alert Check** button on every school page, a **Send test** button, and **/zq-admin/school-trial-repair**. |

Paid schools behave as before: full number on the same templates.

## 1. Check the server files (stop if any line says FAILED)
```bash
cd /var/www/cripf777
md5sum -c <<'EOF'
fdd4efe236da749df2a4608941e7b3c0  services/schoolApplicationLeads.js
b0b9f8adcb7df1f6fdcd62d4c2a65e6a  services/schoolNotifications.js
b50784c770e854edecbb236e4a54e03b  services/schoolApplicationForm.js
c9d61f5cbda6aa638a3dbe4d5ed25564  routes/supplierAdmin.js
85355229a6c72a936bf0822faaafcaca  routes/schoolAdmin.js
EOF
```
If `schoolApplicationLeads.js` FAILS, don't deploy. Send me that file first; it was not in this upload.

## 2. Back up and deploy
```bash
cd /var/www/cripf777
B=backup_school_alerts_$(date +%Y%m%d_%H%M); mkdir -p $B/services $B/routes
cp services/{schoolApplicationLeads,schoolNotifications,schoolApplicationForm}.js $B/services/
cp routes/{supplierAdmin,schoolAdmin}.js $B/routes/
# upload the zip, then:
unzip -o ~/zimquote-school-alerts.zip -d /tmp/zqsa
cp /tmp/zqsa/services/*.js services/ && cp /tmp/zqsa/routes/*.js routes/
md5sum -c <<'EOF'
03833d6e3d6e0d08e7d021b97366e33b  services/schoolApplicationLeads.js
6e19c96a2593e69f2d76cd14db424203  services/schoolNotifications.js
0fca6b2cd5dbffba716d0ac2f5ee351f  services/schoolApplicationForm.js
b268bc428d738681b19d90b06a99d0cc  routes/supplierAdmin.js
4473a26409b5e756ef6a194d5ea332e0  routes/schoolAdmin.js
EOF
pm2 restart cripfcnt && pm2 logs cripfcnt --lines 40
```
No new templates are needed. These files use the approved `zq_view_alert`, `zq_enquiry_alert` and `school_new_application`. No `.env` change is needed.

## 3. Undo
```bash
cd /var/www/cripf777 && cp $B/services/*.js services/ && cp $B/routes/*.js routes/ && pm2 restart cripfcnt
```

## 4. Restore cut-short trials (do this once)
Open **https://cripfcnt.com/zq-admin/school-trial-repair**. It lists every school whose trial another school's payment ended. It skips trials you ended yourself. Tap **Restore all**.

## 5. Test (Flint Hill)
1. Open Flint Hill and tap **🔔 Alert Check**. It should say **🔒 MASKED - TRIAL**. The page also shows:
   - every number that gets the alerts, flagging admin numbers, whether each is inside 24h, and other schools on the same number;
   - template approval status;
   - the school's payments.
2. Type a parent number and tap **Send test** (Profile view). The page lists what each number got. For example:
   - `263771446827: ✅ zq_view_alert template (See Visitor button) · showed 078 XXX XX58`
3. On the school phone, tap **See Visitor**. It opens the **🔓 Activate & View** card with the $100 EcoCash payment.
4. On the admin phones, check the report: "School profile viewed: Flint Hill… 🔒 TRIAL · school saw 078 XXX XX58 + 🔓 Activate $100 · School got → …". Its "Customer number" is the **full** parent number.
5. Repeat with **Enquiry**. The school gets `zq_enquiry_alert` (View Enquiry, message hidden). The admin report shows the real number and the message.
6. Test an unpaid (inactive) school the same way. It should also say **MASKED - NOT ACTIVATED**.

## Switches (.env, optional)
- `ZQ_SCHOOL_MASK_INACTIVE=0`: mask trial schools only, and give unpaid schools full numbers as before.
- `ZQ_SCHOOL_DELIVERY_REPORT=0`: no extra admin report for enquiries and applications. Views keep their single admin alert.
