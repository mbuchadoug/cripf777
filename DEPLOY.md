# ZimQuote: verification badges + right-place routing

Server: `/var/www/cripf777` · pm2 app `cripfcnt`. Backend only; the website is not touched.

This zip has **two updates together**:
* **New:** 🛡️ verification badges.
* **Included again:** the routing update from the last zip (misplaced requests and photos). If you already deployed it, the copies here are the same files plus the verification hooks, so uploading them again is safe.

## Files

| From this zip | Change |
|---|---|
| `services/zqVerify.js` | **NEW.** Verification requests, seller steps on WhatsApp, badge, ZimQuote review |
| `routes/zqVerifyAdmin.js` | **NEW.** Admin pages under `/zq-admin/verify` |
| `services/zqConcierge.js` | Routing update, plus 2 small hooks: the seller's photos and taps reach the verification steps |
| `routes/zqInboxAdmin.js` | Routing update, plus it registers the Verify pages and adds a "🛡️ Verify sellers" button |
| `routes/supplierAdmin.js` | Only adds "🛡️ Verify" to the side menu (CRLF kept) |
| `services/assuredDesk.js` | The website-pack version, plus: **✅ verified partners are listed first** when you assign a Jobs Desk job |
| `services/chatbotEngine.js` | Routing update (first-time website messages). CRLF kept |
| `routes/quoteDeskAdmin.js` | Routing update (move to the Jobs Desk) |
| `routes/truckAdmin.js` | Routing update (phone filled from the Inbox) |

```bash
cd /var/www/cripf777
B=bak-$(date +%F-%H%M); mkdir -p $B/services $B/routes
cp services/zqConcierge.js services/assuredDesk.js services/chatbotEngine.js $B/services/
cp routes/zqInboxAdmin.js routes/supplierAdmin.js routes/quoteDeskAdmin.js routes/truckAdmin.js $B/routes/
# upload the 9 files, then:
for f in services/zqVerify.js routes/zqVerifyAdmin.js services/zqConcierge.js routes/zqInboxAdmin.js routes/supplierAdmin.js services/assuredDesk.js services/chatbotEngine.js routes/quoteDeskAdmin.js routes/truckAdmin.js; do node --check $f || echo "CHECK $f"; done
pm2 restart cripfcnt && pm2 logs cripfcnt --lines 30
```

No new packages. Nothing to add to `.env`.

Optional: `ZQ_REVIEW_PHONE=2637…` sets the number that ZimQuote reviews are recorded under. If it isn't set, `ZQ_SUPPORT_PHONE` is used, then 263789901058.

## How it works

**1. Ask many sellers at once** (Admin → 🛡️ Verify → *Ask sellers*)
* **Filter** by name/phone, type, category, town, badge (not verified by default) and paid.
  * Types: 🏪 sellers/shops, 🔧 trades & services, 🧑‍🏫 tutors. Riders are left out.
* **Choose who:** tick sellers, or tick the header box to select all.
* **Choose what to ask for:**
  * 🪪 ID or passport
  * 🏢 Company registration / certificate of incorporation
  * 📍 Proof of address or site
  * 🛠️ Photos of work (up to 6)
  * 🎓 Qualifications
  * 🧾 ZIMRA tax clearance
  * 🔗 Website / Facebook link
  * ⭐ Customer reference
* **Add a short note** if you like, then tap **📤 Send request**.
* **How they get it:**
  * Messaged in the last 24 h: a card with **📤 Send now / ⏰ Later / 💬 Ask a question**.
  * Otherwise: the one-line template, "…Reply VERIFY to start".
* Sends go out in the background, about 3 per second.
* Asking someone who already has an open request adds the new items to that request; it doesn't send a second one.

**2. The seller sends things one step at a time**
* Example: "🛡️ Verification 2/4 - 📍 Proof of address. Please send…".
* Each step has **⏭ Skip** and **✅ Finish**. Everything is optional.
* Photos and PDFs go to the right item. For work photos they can send several, then get one "send more or Next" message.
* Typed text is saved on the item, e.g. an address or a link.
* While they are doing this, the "what is this photo for?" card stays out of the way.
* Any seller can also type **verify**, "get verified" or "badge" to start on their own.
  * Defaults: tutors → ID, qualifications, reference. Trades → ID, address, work photos. Shops → ID, company registration, address, work photos.
* When they finish, you get a WhatsApp alert with a link to their page. Every file is also in their 💬 Inbox.

**3. You decide** (*To review* tab → the seller)
* **Each item:** ✅ OK, or 🔁 Ask again. Ask again sends them your note, e.g. "photo of the shop sign please", and that step again.
* **✅ Give the badge, with or without any documents.** Choose from ✅ Verified, 🪪 ID checked and 🏢 Verified business, and add an internal note.
  * You can also add an optional ⭐ ZimQuote review. It shows as "ZimQuote check: …" and the rating is recalculated.
  * The seller is told on WhatsApp. **Remove badge** is there too.
* **⭐ Review only:** add a review without a badge.
* **🛡️ Ask for:** ask for more items at any time.
* **💬 Message them:** send a WhatsApp message from the web. Their reply comes to the Inbox.
* **📷 Photos in their Inbox:** photos they sent outside the steps can be added to the verification ("Add to verification as…").

**4. Where the badge counts**
* **Tutors:** they stay in parent search exactly as before. Search and profiles already show ✅ for verified tutors, so the badge now appears there.
* **Jobs Desk:** when you assign a job, verified partners are listed first and marked ✅.
* The badge is stored on the seller as `verified`, `verifyBadges`, `verifiedAt`, `verifiedBy` and `verifyNote`. Nothing else on the seller changes.

## Test after deploying
1. Admin → 🛡️ Verify → tick your own test seller → tick 🪪 and 🛠️ → Send.
2. On that phone: tap 📤 Send now, send an ID photo, send 2 work photos, then tap Finish. You get the admin alert.
3. Open the link → ✅ OK each item → Give the badge with ⭐ 5 → the seller gets the "You're verified" message.

## Checked
* **New tests:** 38 checks passed against the real chatbot engine and the admin pages:
  * bulk send inside and outside 24 h
  * adding to an open request
  * the full seller flow (photos, typed note, skip, photo burst, next, finish)
  * typed "verify"
  * ask again, OK, badge on and off, and a badge with no documents for a tutor (still a searchable tutor)
  * review, message, and attaching an Inbox photo
* **Existing tests:** every routing and Inbox suite (t3-t11) passes, and so do the Quote Desk suites (t3, t4, t5, tadmin, tqe, tmove).
  * The old `t` suite still has its one out-of-date check: it expects 6 services and Trucks makes 7.
* **Syntax:** all 9 files parse-checked with Acorn. The files in the zip are the tested copies.

## Rollback
1. Copy the files back from `bak-<date>/`.
2. Delete `services/zqVerify.js` and `routes/zqVerifyAdmin.js`.
3. Run `pm2 restart cripfcnt`.

Badges already given stay on the sellers and do no harm.
