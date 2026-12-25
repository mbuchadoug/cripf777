# ZimQuote: put misplaced requests and photos in the right place

Server: `/var/www/cripf777` · pm2 app `cripfcnt`. Backend only; the website is not touched.

## Files

| From this zip | To the server | Change |
|---|---|---|
| `services/zqConcierge.js` | `services/zqConcierge.js` | "What is this for?" card for photos, routing, filing photos, create-from-chat |
| `services/chatbotEngine.js` | `services/chatbotEngine.js` | First-time numbers: website messages reach their flow (CRLF kept) |
| `routes/zqInboxAdmin.js` | `routes/zqInboxAdmin.js` | Inbox: ➡️ "Put this in the right place" panel, 📁 file photos, quick questions |
| `routes/quoteDeskAdmin.js` | `routes/quoteDeskAdmin.js` | Quote request: ➡️ "Wrong place? Move this to the Jobs Desk" |
| `routes/truckAdmin.js` | `routes/truckAdmin.js` | "Register a truck" form takes the phone from the Inbox link |

```bash
cd /var/www/cripf777
mkdir -p bak-$(date +%F) && cp services/zqConcierge.js services/chatbotEngine.js routes/zqInboxAdmin.js routes/quoteDeskAdmin.js routes/truckAdmin.js bak-$(date +%F)/
# upload the 5 files, then:
for f in services/zqConcierge.js services/chatbotEngine.js routes/zqInboxAdmin.js routes/quoteDeskAdmin.js routes/truckAdmin.js; do node --check $f || echo "CHECK $f"; done
pm2 restart cripfcnt
```

No new packages and no `.env` changes. This builds on the files that are on the server now (Quote Desk upgrade + Phase 1/2), and they match what I started from. The booking desk (`assuredDesk.js`) from the website pack is used as it is.

## What changes for customers
1. **A photo nobody was waiting for** (bike, truck, ID, a part, anything) now gets one card: **"Got your photo - what is it for?"**
   * Options: 🏍️ I'm a rider · 🚚 I own a truck / van · 🏪 List my business · 📝 Get a price for this · ⚡ Book a service · 💬 Something else.
   * **Brand-new numbers** that send a photo without "hi" get this card with a welcome line, instead of the general menu.
   * The caption puts the likely option first: "my 5 ton isuzu" puts truck first, "how much is this" puts the price option first.
   * **Several photos in a row** get one card, then a short "tap an option above" note.
   * **Tapping rider or truck** starts that sign-up straight away. The photos stay in the Inbox for you.
2. **Website messages from first-time numbers** were being swallowed by the welcome menu. Affected: "Hire a truck: …", "Book a plumber: …", "Request a quote: …", "Book a plumber", "Send a parcel", "Request a quote", "find boarding school…". They now go straight to their flow. Ordinary first messages ("hello") still get the welcome + menu.

## What changes for you (admin)
**💬 Inbox → a conversation**
* **"On ZimQuote:" chips:** whether this number is already a truck owner, a rider, a seller, or has open bookings or quote requests, with links.
* **➡️ Put this in the right place:**
  * **Buttons:** ❓ Ask "what is this for?" · 🏍️ Start rider sign-up · 🚚 Start truck sign-up · 🏪 Send List-my-business · 📝 Send Request a Quote · ⚡ Send Book a Service.
    * Inside 24 h they get the real buttons, and their answers go to that flow.
    * Outside 24 h they get a one-line template telling them what to reply, e.g. "reply LIST MY TRUCK".
  * **✍️ Register truck myself / rider myself:** opens the admin form with the number filled in. The rider form may not fill it in; type it there.
  * **Create from this chat:** truck booking, delivery, plumber or electrician (Jobs Desk), or a quote request (Quote Desk).
    * The type, route and details are pre-filled from what they typed.
    * The customer gets the booking or request number on WhatsApp, and you land on the job page to price it.
* **📁 File this photo as…** under every photo they sent. You can file it as a truck photo, the truck owner's ID, an extra truck photo, a rider's ID, or the rider with their bike.
  * **Truck photos** go into the truck owner's photos. A draft owner is created if they have none. Truck photo + ID = "to approve".
  * **Rider photos** go into the rider's ID check, the same place the Riders page reads from. ID + bike photo = "to check". The rider account must exist first; tap Start rider sign-up.
* **Quick questions** above the reply box: 🪪 ID photo · 🚚 Truck + plate · 🏍️ You + bike · 📍 Route · 📦 What & how much · ❓ Rider / truck / customer?
* **Pay buttons:** they work as before (amount field).

**📝 Quote Desk → a request**
* **➡️ Wrong place? Move this to the Jobs Desk:** opens by itself, in orange, when the request looks like a truck, delivery, plumber or electrician job.
  * It creates the booking with the route and a "moved from QR-…" note.
  * It tells the customer the new number and closes the quote request.
  * "40 bags cement delivered to Ruwa" stays a quote; it isn't flagged.

## Test after deploying
1. From a phone that has never messaged the bot, send a photo of anything. You should get the "What is it for?" card. Tap 🏍️ and the rider sign-up starts.
2. Open Inbox → that number → 📁 File this photo as… → 🚚 Truck photo. The truck page now has the photo.
3. Quote Desk → log a request "truck from Avondale to Ruwa" → the orange Move panel appears → Move → you land on a Jobs Desk booking.

## Checked
* **New tests passed:**
  * 35 photo-card, routing, filing and create-from-chat checks
  * 9 Quote Desk move checks
  * 8 first-time website-message checks against the real chatbot engine
* **Existing tests:** all Phase 1/2 Inbox tests pass. Two old checks were updated because a photo now gets the card instead of the old reply.
* **Quote Desk suites** (t3, t4, t5, tadmin, tqe) pass. The older `t` suite has one check that was already out of date: it expects 6 services and Trucks makes it 7.
* **Syntax:** all 5 files parse-checked with Acorn.

## Rollback
Copy the 5 files back from `bak-<date>/` and run `pm2 restart cripfcnt`.
