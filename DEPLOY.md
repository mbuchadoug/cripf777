# ZimQuote: 🚚 Trucks Job Desk + 🏍️ Bikers Job Desk (31 Dec 2026)

## What's new
- **/zq-admin/partner-desk** (also linked from Trucks and Riders). Send any job to truck owners or riders, **approved or not, paid or not**.
  - They get the job card with **💵 Set Price · ❌ Not Available**. Inside 24h it's a buttons card; outside 24h it's the `zq_job_card` template.
  - The **customer's number is hidden** by default. Per job you choose: hidden / approved + paid only / everyone.
- **Set Price:**
  - **approved + paid** partners type a price. Both admins get `zq_partner_reply_card` (📂 Open), and the price shows on the desk.
  - **not approved / not paid** partners get the 🔒 **Activate card**, which runs your existing truck / rider plan with EcoCash.
  - You're told **who tried**, and again **when they tap Activate**.
- **Send to a Job Desk from:**
  - Jobs Desk job: "🚚 / 🏍️ Send to … Job Desk". The partner you choose shows there as ⭐ Picked.
  - Quote Desk request.
  - Inbox chat.
  - Search Logs contact page.
- **Chat with partners** from the job page, to the ticked partners:
  - optional **💵 Set Price** button;
  - optional **💳 Pay** request (the Inbox pay flow);
  - outside 24h it goes as `zq_job_update_card` (📋 View Job · 💬 Reply).
  - Partner replies show on the job page **and in the 💬 Inbox**.
- **✅ Choose** a partner: they get the job, with the customer's details.
- **School enquiries / applications** (admin on behalf of a parent):
  - ✏️ quietly edit the parent number, name or message;
  - delete;
  - the school is **not** notified of either.
  - Also 💬 Chat with the school / parent.

## 1. Check the server files (stop if anything FAILS)
```bash
cd /var/www/cripf777
md5sum -c <<'EOF'
da5f5ad97e9817498b55e3bbbd7da79c  routes/assuredAdmin.js
2083bf6fe17e1670d821ba338ac37cc2  routes/bikerAdmin.js
8a398f227deda1cef568f1026208c5e5  routes/quoteDeskAdmin.js
9dcb5b161a3111f1ff58b5e3efb67eb5  routes/schoolApplicationsAdmin.js
b268bc428d738681b19d90b06a99d0cc  routes/supplierAdmin.js
fbf2f4fa1653958bbf61fddf9384c6b6  routes/truckAdmin.js
8f93c5488b90c0d380cd86bc7b3c53d1  routes/zqInboxAdmin.js
8625b26ef66ab42207f84eb4f2992f47  services/chatbotEngine.js
EOF
```

## 2. Back up + deploy
```bash
cd /var/www/cripf777
B=backup_partnerdesk_$(date +%Y%m%d_%H%M); mkdir -p $B/routes $B/services
cp routes/{assuredAdmin,bikerAdmin,quoteDeskAdmin,schoolApplicationsAdmin,supplierAdmin,truckAdmin,zqInboxAdmin}.js $B/routes/ && cp services/chatbotEngine.js $B/services/
unzip -o ~/zimquote-partner-desks.zip -d /tmp/zqpd && cp /tmp/zqpd/routes/*.js routes/ && cp /tmp/zqpd/services/*.js services/
md5sum -c <<'EOF'
7593fb824b305ed410fd58a50fbb5b4a  routes/assuredAdmin.js
8f47cef4cbc673534ca9a4e084128d89  routes/bikerAdmin.js
e8d356207d200cd8637a7e9c626ffcda  routes/partnerJobsAdmin.js
446ec011b013e84097861f2915d5e296  routes/quoteDeskAdmin.js
fd832bb06ef80c8e62c0f297c78dde5f  routes/schoolApplicationsAdmin.js
89d456419a193e257f5b57637c92fdc1  routes/supplierAdmin.js
9c2bed2d26a8dbb3038067a0c90ada3d  routes/truckAdmin.js
a21cca57ce830f0e71b4953695801e58  routes/zqInboxAdmin.js
e79bcf44662574075f20ccc3273f40a5  services/chatbotEngine.js
3473bbb8a3c0f351f273860f5c287f17  services/partnerJobs.js
EOF
pm2 restart cripfcnt && pm2 logs cripfcnt --lines 30
```
Undo: `cp $B/routes/*.js routes/ && cp $B/services/*.js services/ && rm routes/partnerJobsAdmin.js services/partnerJobs.js && pm2 restart cripfcnt`

## 3. Templates it uses (the ones you submitted)
| Template | Use | Buttons → |
|---|---|---|
| `zq_job_card` | job card to trucks / riders | 💵 Set Price · ❌ Not Available |
| `zq_job_update_card` | your messages to partners | 📋 View Job (or 💵 Set Price) · 💬 Reply |
| `zq_partner_reply_card` | partner price / reply → admins | 📂 Open |
| `zq_pay_card` | not used yet; pay requests go through the Inbox pay flow, which already works | - |

**Until they're approved:**
- partners get the one-line update ("Reply PRICE PJ-xxxxx …"), and typing `PRICE PJ-1A2B3 75` works;
- inside 24h, the buttons cards work straight away.

## 4. Test
1. **/zq-admin/partner-desk?kind=truck → New truck job.**
   - Tick one approved + paid truck and one unpaid one (for example your own test number), then Create & send.
2. **On the unpaid phone, tap 💵 Set Price.**
   - The phone shows the 🔒 Activate card.
   - The admins get "Truck tried to price PJ-…".
   - Tap Activate: the admins get "tapped Activate", and the normal $10 EcoCash flow starts.
3. **On the paid phone, tap 💵 Set Price** and type `75`.
   - The admins get the partner reply, and the price shows on the job page.
4. **On the job page:** message the partner with 💵 Set Price ticked, then **✅ Choose** them.
   - They get the job with the customer's number.
