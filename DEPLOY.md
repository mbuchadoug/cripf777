# ⚡ Quick Quote + fix for lost first-message requests

Server: `/var/www/cripf777` · pm2 app `cripfcnt`. No new packages, no `.env` changes.

## 0. Bug fix: new customers' quote requests were lost (`services/chatbotEngine.js`)
**What happened:** a brand-new number's first message passes two "first message" guards.
* The early guard knows website texts such as *"Request a quote: materials for a 3-bedroom house…"*, *"Hire a truck: …"* and *"Book a plumber: …"*, and lets them through.
* The older safety-net guard further down didn't know them, so it sent the **welcome menu** and the request was dropped.

The text only showed up in **Contacts** ("first message"), never on the Quote Desk, Jobs Desk, Inbox or Search Logs. A photo sent later did reach the Inbox, but with no text.

**Fixed:** the safety-net now skips anything the early guard let through on purpose, so those requests reach the Quote Desk / Jobs Desk.
* "hi", single words, photos and button taps from new numbers behave exactly as before.
* 3 lines changed; CRLF kept.

**Recovering the ones already lost:**
* **⚡ Quick Quote** now lists them under *"Possibly missed or misdirected"*: new numbers from the last 7 days whose first message asked for something and that have no request or booking.
* **Contacts** now has a **🧾 Quote** link under each number.
* **263773630512** (materials for a 3-bedroom house) is one of them. They messaged at 00:54 today, so they're inside the 24 h window until about 00:50 tomorrow. Quote them today and it arrives as a normal chat card.

## What's new

### 1. Admin → ⚡ Quick Quote (`/zq-admin/quick-quote`)
It's in the sidebar under 📝 Quote Desk.

**Possibly misdirected (last 3 days)** lists messages that need a person to answer:
* marketplace requests no seller quoted
* searches that found nothing
* deliveries no rider priced

Tap **🧾 Quote this** on any of them.

**Find their messages:** type a number to see everything it sent, wherever it landed:
* 📝 Quote request
* 🛒 Marketplace request
* 🏍️ Delivery
* ✅ Jobs Desk booking (truck, delivery, plumber, electrician)
* 🔎 Search

**No request at all:** type the number, add lines and send.

**On the form:**
* Fix the wording in **"What they asked for"**.
* **⬇ Turn this message into lines** turns "20 bags cement 50kg" into 20 × cement 50kg (bags). You add the prices.
* Then choose **👁 Preview PDF first** or **📤 Create & send**.

**What gets saved and sent:**
* It's saved as a normal **Quote Desk** request, so these all work as usual: Accept & Pay, Ask, No thanks, invoice, receipts and your books.
* The customer gets **one** quotation and no "request received" message. Admins don't get a "new request" alert for it.
* **Marketplace request:** tick 🔒 to close the original quietly. That stops the "No quotes received" message later.
* **Delivery or Jobs Desk booking:** a note is added to its timeline. Nothing is cancelled and the customer isn't messaged twice.

### 2. "🧾 Quote this" buttons
* **Delivery page:** under Actions.
* **Marketplace photo review page.**
* **Search log page.**
* **Quote Desk:** a ⚡ Quick Quote button in the top bar.

### 3. On WhatsApp (admin numbers)
Type `quote 0772 123 456`, or `quote 0772 123 456 20 bags cement`, then type the priced lines as usual:
`Cement 50kg x 20 @ 9.50`

Tap **🟢 ZimQuote quote** and it's sent.

### 4. Outside the 24-hour window
* **Quotations** go as the approved template **`zq_quotation_ready`**, with the PDF attached and **Accept & Pay / Ask a question / No thanks**. The customer gets it without replying first.
* **The page shows which it will be.**
  * 🟢 The customer messaged in the last 24 h: the normal chat card is used.
  * 🟡 Otherwise: the template is used.
  * Only real customer messages count, so a wrong guess can only mean the template is used.
* **If the template can't send** (not approved yet, or Meta billing blocked), it falls back to what happens today: the quote is queued and a short nudge is sent.

**Jobs Desk truck and delivery bookings:** **Set price** there still sends the single-price EcoCash card. That already reaches customers outside 24 h through `zq_ride_update`. Use Quick Quote when you want an itemised PDF.

## Before you test: templates must be able to send
1. Open **Admin → 📨 Alert Templates** and check **`zq_quotation_ready`** shows **APPROVED**. If it isn't there, submit it; the text is in the 26 Dec pack.
2. Pay any **unpaid balance** at business.facebook.com → Billing. Meta error **131042** blocks **every** template, so nothing outside 24 h arrives until it's paid.

## Files (5 complete files, replace as-is)
| File | Change |
|---|---|
| `routes/supplierAdmin.js` | ⚡ Quick Quote pages (including lost first messages), sidebar link, 🧾 links on Contacts, photo review and search log pages. CRLF kept. |
| `routes/quoteDeskAdmin.js` | ⚡ Quick Quote button; result messages say when the PDF went by template. |
| `routes/bikerAdmin.js` | 🧾 "Quote the customer yourself" button on the delivery page. |
| `services/chatbotEngine.js` | First-message fix (section 0). Built on the copy you uploaded this morning. CRLF kept. |
| `services/quoteDesk.js` | `adminQuickRequest`, `readItemsForQuote`, the WhatsApp `quote <number>` shortcut, and a `via` field on send results. |

`services/quoteDesk.js` is the same as the server copy you uploaded today, which is the **26 Dec "quotes anytime" version**: the one with `zq_quotation_ready` and `zqLeadAlerts.js`. It needs `services/zqLeadAlerts.js` from the 26 or 27 Dec pack, which you already have if the Activate-buttons pack is deployed.
Check: `grep -c sendFirst services/zqLeadAlerts.js` should print 2 or more.

## Deploy
```bash
cd /var/www/cripf777
mkdir -p backup/quickquote && cp routes/supplierAdmin.js routes/quoteDeskAdmin.js routes/bikerAdmin.js services/quoteDesk.js services/chatbotEngine.js backup/quickquote/
# copy the 5 files from this zip over the originals, then:
for f in routes/supplierAdmin.js routes/quoteDeskAdmin.js routes/bikerAdmin.js services/quoteDesk.js services/chatbotEngine.js; do node --check $f && echo "$f ok"; done
pm2 restart cripfcnt && pm2 logs cripfcnt --lines 40 --nostream
```
**Undo:** copy the five files back from `backup/quickquote/` and run `pm2 restart cripfcnt`.

## Test (5 minutes)
0. **First-message fix:** from a phone that has **never** messaged the bot, open the website's Request a Quote tool and send. It must show on the 📝 Quote Desk, not the welcome menu. The log should show no `[FIRST MESSAGE] welcome` line for that number.
1. **Quote any number:** Admin → **⚡ Quick Quote**, type your other number (0789 901 058). Add `Test item x 1 @ 1` and click **📤 Create & send**. The PDF arrives with Accept & Pay / Ask / No thanks.
2. **WhatsApp shortcut:** from 0771 446 827, send the bot `quote 0789 901 058 test`. Type `Test x 2 @ 3`, then tap 🟢 ZimQuote quote.
3. **Template outside 24 h:** use a number that hasn't messaged the bot today. The success line should say *"sent as the WhatsApp PDF template zq_quotation_ready"*. If it says *queued*, check step 1 of "Before you test", then:
   `pm2 logs cripfcnt --lines 200 --nostream | grep -iE "QDESK|131042|zq_quotation_ready"`
