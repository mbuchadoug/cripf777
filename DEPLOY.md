# ZimQuote: Book a Service + Seller Trials + Quote Desk upgrade + first-message menu

This zip contains everything from the earlier "Book a Service" deliveries plus this round. Copy the files over the server copies (same paths), then run:

```
cd /var/www/cripf777 && pm2 restart cripfcnt
```

There are no new packages and no new `.env` keys are required.

## ⚠️ Read first: 4 files built from older copies

I didn't have today's server versions of these, so they're built from the newest copies I had:

| File | My copy is from |
|---|---|
| `services/quoteDesk.js` | 11 Dec |
| `routes/quoteDeskAdmin.js` | 11 Dec |
| `models/quoteRequest.js` | 11 Dec |
| `routes/meta_webhook.js` | 5 Dec |

If you've changed any of them since those dates, **don't overwrite**. Send me your current file and I'll apply the changes to it. Every change is marked with a comment (`ZimQuote Assured`, `Silent trial`, `sellerTrial`, `Markup`, `Pay button`), so they're easy to find.

All other files were built from the copies you uploaded today.

## Files

| File | What changed |
|---|---|
| `services/sellerTrial.js` | **NEW** - silent seller trials, masked leads, $10/$80 EcoCash activation |
| `services/assuredDesk.js`, `models/assuredJob.js`, `routes/assuredAdmin.js` | Book a Service (unchanged this round) |
| `services/chatbotEngine.js` | First-message menu moved to the very top; seller-trial hook; orders to trial sellers are held |
| `services/metaMenus.js` | "🔓 Activate Plan" for trial sellers (main menu, business menu, My Store) |
| `services/sellerChat.js` | Buyers see ZimQuote's line instead of a trial seller's phone and address; quote requests, orders, enquiries and bookings to trial sellers are held |
| `services/supplierNotifications.js` | Profile views: masked for trial sellers and tutors |
| `services/tutorSearch.js` | Trial tutors: enquiries held, contact shown as ZimQuote |
| `services/supplierSearch.js` | No phone or website in results for trial sellers |
| `services/quoteDesk.js` | Sellers price in simple lines and get their own PDF; markup, plain PDF, caption and 💳 Pay button; trial sellers masked |
| `routes/quoteDeskAdmin.js` | 🔎 Find sellers (search, filters, tick boxes); seller price tables; quote-form extras |
| `routes/supplierAdmin.js` | 🧪 Trial / ⏹ End trial (bulk and per seller); trial filter and badge; Manual Activation ends a trial; ✅ Jobs Desk link |
| `routes/meta_webhook.js` | Photos and documents for bookings; a new number's first photo or document gets the menu |
| `models/supplierProfile.js` | Trial fields |
| `models/quoteRequest.js` | Seller price lines and PDF; quote caption, markup, plain and Pay fields |

## 1. Every new number gets the main menu

Whatever a brand-new person sends first, they get the welcome guide and the main menu. That includes "hi", "delivery", "cement", "1", a voice note, a sticker, a photo or a document.

It now runs **before every other handler**, so nothing can catch it first.

Left alone on purpose, so your marketing keeps working:
- shared smart links (ZQ:…, school, group and seller links) and the "Quote" / "Bikers" link words
- button taps
- people you registered yourself (sellers, schools, riders)

## 2. Book a Service: partner is optional

You don't have to assign anyone; **✅ Mark Done** works on any paid job. When you do assign, pick one of:
- a ZimQuote rider, plumber or electrician (from the list)
- someone you've used before
- anyone you type, e.g. `Tafara 0772123456 4.5`

## 3. Seller trials (silent), like schools

**Admin → Suppliers:**
- Tick sellers → **🧪 Trial selected**. Use **⏹ End trial** to switch it off.
- Filter: *🧪 On trial* / *💰 Paid*.
- Each seller's page has a **🧪 Trial** button, which shows how many leads are waiting.
- A **🎁 Manual Activation** also ends the trial.

Nothing is ever sent to the seller when you switch a trial on or off.

**A trial seller is listed:** they're searchable and their smart link works. But:
- **Buyers** see "📞 ZimQuote 0789 901 058" instead of the seller's number, and no address (set `ZQ_SUPPORT_PHONE` to change the number).
- **Every lead is masked.** Quote requests, smart-link quotes, orders, bookings, enquiries and tutor enquiries arrive as "🔒 Customer enquiry waiting · 077 *** **67 · 12 words hidden" with **[🔓 Activate & View]**. Outside 24h this uses the approved `supplier_new_request_v2` template, with its button pointing to Activate.
- **Profile views** show masked numbers. The real list comes after they pay.
- **Taps that would show a customer** (View & Quote, Enter Prices, Accept order, My Orders, Upgrade Plan…) open the Activate card instead.
- **Their menus** start with **🔓 Activate Plan**.

**Activate:** the card shows "📬 3 customers waiting" with **[📅 $10 / month] [📆 $80 / year]**. Then **[📱 Pay 0772…]** sends the EcoCash/OneMoney PIN prompt. On payment:
- the listing is active (basic, 30 or 365 days) and the linked business is upgraded
- the trial switches off
- the seller gets a receipt, **the list of people who viewed them, and every held lead in full, with its buttons** (Accept, Enter Prices…)
- you get a WhatsApp alert, and the payment shows in Payments (`SupplierSubscriptionPayment`, reference `ZQS-…`)

You're told when a trial seller gets a lead, opens Activate, or pays (via Live Activity and your admin alerts).

Prices are adjustable: `ZQ_SELLER_MONTHLY=10`, `ZQ_SELLER_ANNUAL=80`. Your normal plan list (Basic $50/yr etc.) is unchanged for non-trial sellers.

## 4. Quote Desk: forward to sellers, they price, you mark up and send

**On the web (`/zq-admin/quote-desk/<request>`):**
1. **🔎 Find sellers on ZimQuote:** search by product, name, category, area or phone. Filter by All / ✅ Paid / Listed / 💤 Inactive / 🧪 Trial. Tick (or "Tick all"), add a note, then **📤 Send to ticked sellers**.
2. **Sellers price simply.** They tap **💵 Send my price** and type one item per line, e.g. `Cement 50kg x 20 @ 9.50` / `Delivery @ 20` / `note: available today`.
   - They instantly get **their own PDF** quotation and a summary, with **[💬 Message ZimQuote] [✏️ Change Prices]**.
   - Free text and photos still work.
   - 🧪 Trial sellers only see a masked request with Activate.
3. **You get it on WhatsApp and the web as a table:** items, qty, prices, total and the seller's PDF. Tap **⬇ Use these prices** to drop them into the quote builder. Seller messages and questions also come to you (existing chat).
4. **Make the quotation:**
   - edit the lines
   - **Your markup %**, applied per item; the preview shows what the customer pays
   - **📄 Plain PDF** (no logo or company details), or your ZimQuote branding as before
   - **Message sent with the PDF**: your own caption
   - **💳 Add Pay button**: the customer gets [💳 Pay $241.60]
   - then **📤 Create PDF & send**, or **📄 Create PDF only** to check first
5. **The customer receives** the PDF, your message with the total, and **[💳 Pay $X] [💬 Ask a question] [❌ No thanks]**.
   - Pay uses your existing EcoCash payment requests (`zqPayments`), and you're alerted when it's paid.
   - The quote list shows "💳 Pay button: requested / 💰 Paid".
   - The Pay button needs a Zimbabwe EcoCash/OneMoney number; for anyone else the quote is sent without it.

## Tested before delivery

All of these ran in a test setup that simulates WhatsApp, EcoCash and the database.

- **Book a Service:** 82 checks, all pass.
- **Photos, documents and chat:** 42 checks, all pass.
- **Jobs desk (web):** 28 checks, all pass.
- **Seller trials + Quote Desk:** 52 checks, all pass.
  - Trials: bulk trial, silent, masked leads, held + replayed, $80 payment, revert / unlock.
  - Quote Desk: trial seller masked, seller lines → PDF, markup, plain PDF, caption + Pay button.
- **Quote Desk web page:** 11 checks, all pass. Covered the seller finder (search, filters, tick boxes), price tables, markup + Pay on send, and quote list status.
- **Models:** validated with real Mongoose (supplierProfile, quoteRequest, assuredJob).

The engine, menus, `sellerChat` and `supplierAdmin` changes are too large to run in that setup. They were parse-checked and reviewed line by line instead.

All files parse (`acorn --ecma2024 --module`), and line endings are kept on every existing file.

**Please check live after deploying:**
1. Message the bot from a brand-new number.
2. Trial a test seller and send them an enquiry.
3. Pay $10 for that seller from a test EcoCash line.
4. Forward a quote request to a seller, price it, and send a marked-up quote with a Pay button.
