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

## How you (admin) run it on WhatsApp

1. **New request alert** has the buttons [💲 Set Price] [❌ Can't Do] [📋 All Jobs]. Tap Set Price, then tap a price, or type `6` or `45 includes parts`. For a route you've priced before, it shows "Last time: $5".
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

- **82 automated checks, all passed.** Covered:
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
