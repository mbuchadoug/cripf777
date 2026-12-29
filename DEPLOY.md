# 📤 Send jobs to partners of your choice + 📲 Alert Check

Server: `/var/www/cripf777` · pm2 app `cripfcnt`. No new packages, no `.env` changes.
These files are built on what's on the server now (the Quick Quote zip you deployed this morning).

## 1. Send any request or job to the partners you choose
Works for **trucks, riders (bikers), product sellers, trades / services, tutors and venues**. Pick as many as you like.

**How it works:**
* They get the request on WhatsApp, as a template, so it reaches them even outside the 24 h window.
* **The customer's number is hidden** unless you tick *Share customer's number*.
* They tap **💵 Send my price** and type it (`Truck Mbare → Ruwa x 1 @ 60`). Their price comes to **you**, on the Quote Desk and on WhatsApp, never to the customer.
* You decide what happens next:
  * 🧾 Make the customer one quote (with your markup).
  * Forward a price.
  * Connect them, choosing who gets whose number.
  * Assign the job on the Jobs Desk or Deliveries page.

**Where to start:**
* **A quote request:** Quote Desk → open it → **🔎 Find sellers, riders, trucks, tutors & trades**. Choose the type (🚚 Trucks / 🏍️ Riders / 🔧 Trades / 🎓 Tutors …), search, tick several, then **📤 Send to ticked sellers**. You can also type phone numbers in *Add sellers by phone*; riders and trucks are found by number too.
* **A delivery (riders):** Deliveries → open it → **📤 Ask riders / trucks of my choice for prices**.
* **A Jobs Desk booking (truck, delivery, plumber, electrician):** ⚡ Quick Quote → type the customer's number → **🧾 Quote this** on the booking → **📤 Ask partners for prices first**. The picker opens on the right type: trucks for truck bookings, riders for deliveries, trades for plumbing and electrical.
* **Anything else:** ⚡ Quick Quote → fill in the number and what they need → **📤 Ask partners for prices first**.

**Good to know:**
* One quiet Quote Desk request is kept per job. Asking again adds partners to it; it never makes duplicates, and the customer is not messaged.
* **Trucks** are listed with their status: ✅ Approved & paid, 💤 Approved but not paid, or ⏳ Not approved yet. You can still choose any of them.
* **Trial sellers** still get the masked request with an Activate button, as before.

## 2. 📲 Alert Check: why WhatsApp alerts aren't reaching 0771 446 827
Open **Admin → 📲 Alert Check** (in the sidebar, under Alert Templates).

**What decides how an alert travels:**
* **You messaged the bot from that number in the last 24 h:** you get a normal message.
* **Otherwise:** WhatsApp only allows an approved **template**. The bot tries `zq_admin_alert`, then `zq_ride_update`.
* **If Meta refuses both templates,** the alert only shows on the web. That's what you're seeing.

**What the page shows:**
* Each admin number, when it last messaged the bot, and whether its 24 h window is open.
* The status at Meta of the templates the alerts use.
* **📨 Send test** sends a normal message (if the window is open) plus both templates, and prints Meta's exact answer with what it means.

**What the result tells you:**
* **#131042 (billing problem):** pay the outstanding Meta balance and add a payment method (Business Settings → Billing / WhatsApp Manager → Payment). **No template reaches anyone until this is paid**, including your alerts, sellers' requests and quotations outside 24 h.
* **#132001:** the template doesn't exist in English or isn't approved. Submit it on 📨 Alert Templates.
* **"Accepted by Meta" but nothing arrives:** check WhatsApp Manager → Insights / Payment. Meta accepts the message first, then drops it when billing is blocked.

**Quick workaround:** send the bot "hi" from 0771 446 827 once a day. That keeps your 24 h window open, so alerts arrive as normal messages without templates.

## Files (5 complete files, replace as-is)
| File | Change |
|---|---|
| `services/quoteDesk.js` | New `sendToTrucks`: truck owners get the same request card, price reply and admin alert as sellers. |
| `routes/quoteDeskAdmin.js` | Partner type picker (🚚 Trucks, 🏍️ Riders, Trades, Tutors…); several partners at once; riders and trucks by phone; truck links and badges. |
| `routes/supplierAdmin.js` | 📤 *Ask partners for prices* (from Quick Quote, deliveries and Jobs Desk bookings), 📲 Alert Check page and sidebar link. CRLF kept. |
| `routes/bikerAdmin.js` | 📤 *Ask riders / trucks of my choice for prices* button on the delivery page. |
| `routes/quoteEditorClient.js` | The "Ask partners" button works without priced lines. |

## Deploy
```bash
cd /var/www/cripf777
mkdir -p backup/partners && cp services/quoteDesk.js routes/quoteDeskAdmin.js routes/supplierAdmin.js routes/bikerAdmin.js routes/quoteEditorClient.js backup/partners/
# copy the 5 files from this zip over the originals, then:
for f in services/quoteDesk.js routes/quoteDeskAdmin.js routes/supplierAdmin.js routes/bikerAdmin.js routes/quoteEditorClient.js; do node --check $f && echo "$f ok"; done
pm2 restart cripfcnt
```
**Undo:** copy the 5 files back from `backup/partners/` and run `pm2 restart cripfcnt`.

## Test (5 minutes)
1. **Alert Check:** Admin → 📲 Alert Check → **📨 Send test** on 0771 446 827. Read Meta's answer and check the phone. The server log also shows a line:
   `pm2 logs cripfcnt --lines 50 --nostream | grep "ALERT CHECK"`
2. **Partners:** ⚡ Quick Quote → your other number (0789 901 058), type "Truck Mbare to Ruwa", click **📤 Ask partners for prices first**. Pick 🚚 Trucks or 🏍️ Riders, tick 2, send.
   * Each one gets the request without the customer's number.
   * When they tap **💵 Send my price**, it shows on that Quote Desk page and on your WhatsApp.
