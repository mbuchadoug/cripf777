# ZimQuote - Quote Desk upgrade + Phase 1 + 2  (v2026-12-24 evening)

One zip with **everything** (requests-only bot, Inbox, request alerts, and the new
Quote Desk). Deploy it whether or not you already uploaded Phase 1 / Phase 2.

## Quote Desk - what's new
### Why your quote failed
You typed `40-METRE BOREHOLE DRILLING & CASING x 1 x 1900`. The old reader only knew
`Item x qty @ price`. It now reads all of these (the old formats still work the same):
| Typed | Read as |
|---|---|
| `Borehole drilling x 1 x 1900` | 1 × $1,900 |
| `Cement 50kg x 20 @ 9.50` · `20 x cement @ 9.5` · `Delivery @ 15` | as before |
| `Cement, 20, 9.50` · `Cement | 20 | 9.50` · pasted from Excel | 20 × $9.50 |
| `Cement 50kg 20 9.50` | 20 × $9.50 |
| `Call-out fee $25` · `Labour 120` | 1 × $25 · 1 × $120 |
| `$1,900.00` · `1,250` · `9,50` | 1900 · 1250 · 9.50 |
The WhatsApp admin quote flow uses the same reader, so it benefits too.

### A simple line table (products and services)
- **📦 Products / 🔧 Services** switch with one-tap lines: Delivery, Transport… / Labour,
  Call-out fee, Materials, Transport, Site visit. Services is picked automatically for jobs
  (borehole, repair, plumbing…).
- Columns: **Description · Qty · Unit price · Total** - totals and the customer's price
  (with your markup) update as you type. **Enter** = next line. Incomplete lines are marked
  and skipped.
- Starts filled with the customer's own items (you just add prices).
- **✍️ Paste lines** box still there (seller prices, Excel) → *Add these to the table*.

### 👁 Preview before sending
- **👁 Preview PDF** makes the PDF exactly as the customer will see it, shown on the page.
  It is marked *PREVIEW*, uses **no quote number**, books **nothing**, sends **nothing**.
- Then: **📤 Send this to the customer** (tick 💳 Pay button, edit the message) ·
  **✏️ Edit these lines** (back into the table) · **🗑 Discard preview**.
- Sending makes the real numbered quotation (QT-… in your books) from the same lines.
- **📤 Create & send now** and **📄 Create PDF only** still work as before.

### 💬 Chat with 💳 pay buttons
- The **Conversation** box has *Ask for payment $* + *what for* (e.g. "50% deposit") → the
  message gets a **💳 Pay** button. Customer replies come back to the same conversation.

### 🌍 Diaspora customers can now pay
This customer is **+27** (South Africa). EcoCash payment requests only accept Zimbabwe
numbers, so foreign customers never got a Pay button. Now, for a non-Zimbabwe number, the
Pay button asks them for **any Zimbabwe EcoCash / OneMoney number** (e.g. family at home)
and sends the PIN prompt there. Zimbabwe customers get exactly the same Pay button as before.
When a diaspora payment comes in you get the *💳 Payment received* alert - record it in
the Quote Desk books (Record payment) as usual.

## Fix to Phase 2
Inbox pay buttons now use their own ids (`zqi_…`). In the Phase 2 zip they shared the
Quote Desk's `zqp_…` ids, and a customer tapping **Pay** on a quotation could have been told
the link expired. If you already deployed Phase 2, deploying this zip fixes it.

## Files (12)
| File | |
|---|---|
| `services/quoteDesk.js` | line reader, preview/draft, send-draft, chat pay, diaspora pay |
| `routes/quoteDeskAdmin.js` | new quotation panel, preview, chat pay |
| `routes/quoteEditorClient.js` | NEW - the line-table script |
| `models/quoteRequest.js` | + `payKind` on quotes (1 line) |
| `services/zqConcierge.js` | Inbox (Phase 1+2) + the pay-button fix |
| `services/zqRequestAlerts.js` · `routes/zqInboxAdmin.js` | Phase 2 (unchanged) |
| `routes/meta_webhook.js` · `services/chatbotEngine.js` · `services/metaMenus.js` · `services/sellerSearchList.js` · `routes/supplierAdmin.js` | Phase 1/2 (unchanged, CRLF kept) |

## Deploy
```bash
cd /var/www/cripf777
mkdir -p ~/bak-qd && cp services/quoteDesk.js routes/quoteDeskAdmin.js models/quoteRequest.js ~/bak-qd/
mkdir -p private/inbox
# upload the 12 files
pm2 restart cripfcnt
```
Open a quote request → you should see the line table with **👁 Preview PDF**.

## Test (3 minutes)
1. Open QR-0E38B → table shows "Borehole drilling…" → type 1900 in Unit price → **👁 Preview PDF**.
2. Check the PDF on the page → **📤 Send this to the customer** with 💳 Pay ticked.
3. In Conversation: "Deposit please" + amount `1` → Send → check the customer gets a Pay button.

## Rollback
Copy the 3 files back from `~/bak-qd/` and restart (`quoteEditorClient.js` is harmless if left).
