# ZimQuote Assured: Book a Service (Phase 1)

What this adds: biker / delivery, plumber, electrician and grocery shopping, all done the same way:
**the customer asks → you set the price → the customer pays (EcoCash or card) → you assign someone → done.**

The customer only ever deals with ZimQuote.

## Files (copy over the server copies, same paths)

| File | New / changed | What |
|---|---|---|
| `models/assuredJob.js` | NEW | One booking: request, price, payment, partner, payout, history |
| `services/assuredDesk.js` | NEW | All chatbot screens (customer, admin, partner), payments, reminders |
| `routes/assuredAdmin.js` | NEW | Web **✅ Jobs Desk** at `/zq-admin/jobs` |
| `services/chatbotEngine.js` | changed (+9 lines) | One hook, next to the school-applications hook |
| `services/metaMenus.js` | changed | "⚡ Book a Service" replaces "🏍️ Request a Biker" and sits near the top; "📧 Business Email" removed from the main menus (still in My Store); Schools & Tutors now above My Orders |
| `routes/supplierAdmin.js` | changed (+4 lines) | Import, sidebar link "✅ Jobs Desk", route registration |
| `routes/meta_webhook.js` | changed (+2 hooks) | Photos / documents for an open booking go to that booking (see note below) |

> **`meta_webhook.js` note:** I built this from the most recent copy I have, from **5 December** (the one with ZimQuote Mail attachments). If you've changed `meta_webhook.js` on the server since then, **don't overwrite it**. Either send me your current file, or add the 3 small pieces yourself; each is marked "ZimQuote Assured":
> 1. the `tryAssuredMedia()` helper (just above `downloadMetaMediaAsText`)
> 2. one line after the Mail line in the **image** section
> 3. one line after the Mail line in the **document** section
>
> Without the hook, everything else still works; customers just aren't asked for photos (text replies still go through).

Then run:
```
cd /var/www/cripf777 && pm2 restart cripfcnt
```
You don't need any new packages or `.env` changes. It uses your existing Paynow (`services/paynow.js`, `PAYNOW_MERCHANT_EMAIL`), Stripe (`STRIPE_SECRET_KEY`) and admin alert numbers.

## How the customer uses it

Menu → **⚡ Book a Service**, then pick one:
- 🏍️ **Biker / Delivery**: "Where from?" (they can type *Avondale to Borrowdale* in one go), then "What and when?". That's 2 messages.
- 🔧 **Plumber** / ⚡ **Electrician**: "What needs fixing?", then "Where and when?".
- 🛒 **We Buy Groceries**: [🧺 Hampers] opens your existing grocery shop; [📝 My Own List] asks what to buy, then who to deliver to (them or someone else: name, phone, area).
- 📋 **My Bookings**: track a booking, pay, or rate it.

The request is saved and they're told "you'll get your price in a few minutes".

When you price it, they get **💰 Your price is ready, $6.00** with:
- Zimbabwe number: [📱 EcoCash $6.00] [💳 Card / Other No.] [❌ No Thanks]. One tap sends the PIN prompt.
- Number abroad (diaspora): [💳 Card $60.00] [📱 EcoCash Number] [❌ No Thanks].

After paying they get a receipt. When you assign someone they get "Your rider is booked: Tafara, 077…", then [✅ Received] and a ⭐ rating.

The old "Request a Biker" buttons, rider-group links and typed words ("delivery", "need a biker", "courier") all open the new pay-first flow. Registered riders typing "rider" still get their Rider Menu.

## Photos, documents and chatting

- **After a request**, the customer is asked: "📷 Have a photo or document? (optional) Send up to 4 now… No photos? No problem." Skipping means doing nothing.
- **Each photo or document** is saved privately on the server and attached to the booking:
  - Admins who've chatted in the last 24h get the photo on WhatsApp.
  - Everyone gets one summary: "📎 ZQA-7K3F · customer sent 3 files" with [💬 Reply] [💲 Set Price] [📄 Open Job].
  - The customer gets one "📷 Got 3 files" reply per batch, not one per photo.
- **Accepted:** JPG, PNG, WEBP, PDF, Word, Excel and text files, up to 16 MB each and 10 per booking. Videos are politely refused.
- **Asking the customer something:** tap **💬 Ask Customer / Reply** on WhatsApp (or use the box on the job's web page) and type, e.g. "Please send a photo of the geyser". The customer just replies with text, photos or documents, and it comes back to you with [💬 Reply] [💲 Set Price].
- **Paying:** after you send the price, the customer taps Pay, or simply replies **ok** / **yes** / **pay** to get the Pay buttons. If they ask "can you do 20?", that comes to you; tap **💲 Change Price**.
- **Leaving the conversation:** typing **menu** (or tapping any other button) ends it. Typing **cancel** shows the booking with its buttons.
- **On the web:** every job page has a **💬 Messages & files** panel with photos inline, documents as links and a send box. The desk list shows 📎 for files and 💬 when the customer replied.
- **Optional `.env`:**
  - `ZQ_ASSURED_MAX_FILES=10` changes the per-booking limit.
  - `ZQ_ASSURED_FILES_DIR=/var/www/cripf777/private/assured` (the default) is where files are stored. They're never public.

## How you (admin) run it on WhatsApp

1. **New request alert** has the buttons [💲 Set Price] [💬 Ask Customer] [❌ Can't Do]. Tap Set Price, then tap a price, or type `6` or `45 includes parts`. For a route you've priced before, it shows "Last time: $5".
2. **PAID alert** has [👷 Assign Partner]. Pick a ZimQuote rider or plumber or a partner you've used before, then tap their pay (70% / 80% / Skip). Or type `Tafara 0772123456 4.5` (name, number, pay).
3. The partner gets the job with the customer's number and **their pay only**, never your price, plus a [✅ Job Done] button. They can also reply `done ZQA-7K3F`.

Commands you can type any time:
- `jobs`
- `price 7K3F 6`
- `assign 7K3F Tafara 0772123456 4.5`
- `done 7K3F`
- `job 7K3F`

Reminders: if a request isn't priced within 10 minutes, or a paid job isn't assigned within 15 minutes, you get one reminder.

## Web: ✅ Jobs Desk (`/zq-admin/jobs`)

- **Tabs:** Needs you (to price, to assign, refunds) · Awaiting payment · In progress · Done · Closed · All.
- **Figures:** paid this month, margin this month, owed to partners.
- **On each job:** set or change the price, resend it, check the payment, mark paid (cash), assign or reassign, mark done, decline, mark refunded, set the partner's pay, and add a note. Each job also shows its full history.
- **➕ New Request:** for customers who phone you. Add a price and they get the Pay card straight away.
- **💵 Partner Payouts:** what you owe each partner, with a [Mark paid] button.

## Delivery outside WhatsApp's 24-hour window

Messages to someone who hasn't chatted in 24h use your **already-approved** template `zq_ride_update` (reference + one line):
- Customers get "…Reply PAY to pay".
- Admins get "…Reply: price 7K3F 6".
- Partners get "…Reply DONE ZQA-7K3F".

There's no new template to submit.

## Optional `.env` switches

```
ZQ_ASSURED_DELIVERY=0            # put "Request a Biker" back to the old rider-auction flow
ZQ_ASSURED_ADMIN_PHONES=263771446827,263789901058   # who prices / assigns (default = admin alert numbers)
ZQ_ASSURED_CARD=0                # hide card payments
ZQ_ASSURED_RETURN_URL=https://zimqoute.co.zw/      # page after a card payment
```

## Payments: safety

- **EcoCash / OneMoney** goes to ZimQuote's own Paynow. It's checked every 10s for 3 minutes, and a background check runs every 2 minutes, so a pm2 restart mid-payment never loses a paid booking.
- **Card** uses Stripe Checkout and is confirmed by checking the session (polled for 15 minutes, then every 2 minutes for 24h). No webhook change is needed. The session carries `metadata.type = "zq_assured"`; your existing Stripe webhook can ignore it.
- **Refunds** are done by you (EcoCash or Stripe dashboard). Tap **💸 Mark Refunded** and the customer is told.

## Tested before delivery

- **82 + 42 automated checks, all passed** (the 42 cover photos, documents and chat). Covered:
  - delivery, plumber and diaspora-groceries flows
  - admin pricing by button and by typed command
  - template fallback
  - EcoCash success, failure and retry
  - card payment
  - assign by list, typed or web, with payout and margin
  - partner done, rating, cancel, refund and decline
  - cash payments
  - the delivery switch
  - menu and button escapes
  - reminders
  - WhatsApp limits (buttons ≤20 chars, rows ≤24, ≤10 rows, no newlines in template values)
- **28 web desk checks, all passed.**
- **Model** validated with real Mongoose.
- **Syntax:** all files parse (`acorn --ecma2024 --module`).
- **Line endings:** CRLF kept on the 3 existing files.
