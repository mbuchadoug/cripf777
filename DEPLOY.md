# ZimQuote Phase 1 + 2 - Requests, Inbox, Pay buttons, Request alerts  (v2026-12-24)

This zip has **everything from Phase 1** plus Phase 2, so deploy it even if Phase 1 isn't live yet.

## Phase 2 - what's new
### 🔔 Every request reaches 0771446827 on WhatsApp - guaranteed
A watchdog checks every 30 s and sends each new request **once**, with the web link to act on it:
| Request | Opens |
|---|---|
| 📝 Quote request (Request a Quote / Get Prices) | /zq-admin/quote-desk/… |
| ⚡ Book a Service - biker, truck, plumber, electrician, groceries for family | /zq-admin/jobs/… |
| 🏍️ Biker request (rider flow) | /zq-admin/biker-jobs/… |
| 🚚 Truck owner waiting for approval | /zq-admin/trucks/… |
| 🏍️ New rider registered | /zq-admin/bikers/… |
| 🛒 Grocery order PAID | /zq-admin/grocery/orders |
| 💬 Question / message / 📷 photo / file (max 1 alert per chat per 10 min) | /zq-admin/inbox/… |
| 💳 Inbox payment received | /zq-admin/inbox/… |

- Inside 24 h → normal message. **Outside 24 h → the approved `zq_ride_update` template**, so it is never silently dropped.
- No doubles: if a flow already reached you (Book a Service alerts with its own template fallback; Quote Desk texts you when you're inside 24 h), the watchdog skips it.
- Requests created by you on the web are not alerted. Requests older than 10 min at restart are not re-sent.
- More numbers: `ZQ_REQUEST_ALERT_PHONES=263771446827,263789901058`. Off: `ZQ_REQUEST_ALERTS=off`.

### 📷 Photos & files in the Inbox
- A photo or document nobody else was waiting for (not a logo, school brochure, rider ID, booking photo, quote photo or mail attachment) used to be **ignored**. Now it goes to the Inbox, the customer is told *"Got your photo - it's with our team"*, and you're alerted.
- Files are stored privately in `private/inbox/` (only logged-in admins can open them).

### 📎 Send files & 💳 pay buttons from the web
In a conversation, the reply box now has:
- **📎 Photo or PDF** (max 16 MB, inside 24 h - WhatsApp rule). The text becomes the caption.
- **💳 Amount + "Payment is for"** → the message gets a **💳 Pay with EcoCash** button.
  Customer taps → pay from this number or another → EcoCash / OneMoney PIN prompt (Paynow) →
  receipt to the customer, *"Payment received"* alert to you, shown in the thread.
  Outside 24 h the template says *"Reply PAY to pay with EcoCash"* - typing **PAY** opens it.
- **💳 Payments** panel per customer: 🔄 Check · 💵 Paid cash (sends the receipt) · Cancel.

## Phase 1 (same as before)
No seller search lists; typed needs → Get Prices (Quote Desk) / Book a Service; questions → Inbox;
"What do you need?" for old search buttons; schools & tutors search kept; smart links kept;
rider-link bookings → Book a Service; new main menu with 💬 Ask ZimQuote; admin 💬 Inbox.

## Files
| File | |
|---|---|
| `services/zqConcierge.js` | NEW - requests / questions / inbox / media / pay requests |
| `services/zqRequestAlerts.js` | NEW - 🔔 request watchdog |
| `routes/zqInboxAdmin.js` | NEW - 💬 Inbox pages (files, payments) |
| `routes/meta_webhook.js` | unclaimed photos / documents → Inbox (CRLF kept) |
| `services/chatbotEngine.js` | Phase 1 hooks (CRLF kept) |
| `services/metaMenus.js` | Phase 1 menus (CRLF kept) |
| `services/sellerSearchList.js` | Phase 1 safety net (CRLF kept) |
| `routes/supplierAdmin.js` | Inbox nav + registration + reply button (CRLF kept) |

No model changes. New collections: `zq_inbox`, `zq_inbox_threads`, `zq_payreq`. The watchdog marks
handled requests with `zqAlertedAt` / `zqAlertedPendingAt` / `zqAlertedPaidAt` (extra fields, harmless).
Uses packages you already have: multer, form-data, axios, Paynow (`services/paynow.js`).

## Deploy
```bash
cd /var/www/cripf777
mkdir -p ~/bak-p2 && cp services/chatbotEngine.js services/metaMenus.js services/sellerSearchList.js routes/supplierAdmin.js routes/meta_webhook.js ~/bak-p2/ 2>/dev/null
# upload the 8 files
mkdir -p private/inbox
pm2 restart cripfcnt
pm2 logs cripfcnt --lines 120 | grep -E "ZQ CONCIERGE|REQUEST ALERT|SELLER PICK|SUPPLIER ADMIN"
```
You should see:
```
[ZQ CONCIERGE] loaded v2026-12-24 - seller search OFF (requests only)
[REQUEST ALERT] v2026-12-24 watching quotes, bookings, bikers, trucks, riders, groceries, inbox → 263771446827
[SELLER PICK] module loaded: v5-requests-only-guard
[SUPPLIER ADMIN] loaded: 💬 Inbox + requests-only (v2026-12-24)
```
Each alert logs `[REQUEST ALERT] quote QR-… → 263771446827:template` (or `:text`).

## Test on your phone (5 minutes) - use a number that is NOT an admin
1. Book a biker (Book a Service → Biker) → within 30 s 0771446827 gets **🔔 New booking** with the Jobs Desk link.
2. Type `cement 20 bags avondale` → ✅ Get Prices → 0771446827 gets **🔔 New quote request** (if you haven't messaged the bot in 24 h; otherwise the Quote Desk's own message).
3. Send a photo → *"Got your photo"* → it shows in /zq-admin/inbox.
4. In the Inbox reply with an amount `1` → tap **💳 Pay with EcoCash** on the phone → pay $1 → receipt + **💳 Payment received** alert.

## Rollback
Copy the 5 files back from `~/bak-p2/` and restart. The 3 new files are harmless if left.
Switches: `ZQ_SELLER_SEARCH=on` (old search), `ZQ_BIKER_MODE=riders`, `ZQ_REQUEST_ALERTS=off`.
