# ZimQuote Phase 1 - Requests, not search  (v2026-12-24)

## What changes for customers
- **No more seller search lists.** "Find, Buy & Hire" is gone from every menu.
  Old search buttons (Find, Search Again, categories, "Search all cities")
  open a **"What do you need?"** list instead: Request a Quote · Book a Service ·
  Groceries · Schools & Tutors · Ask ZimQuote.
- **Typing never jumps to "search city" any more.** What people type goes into a flow:
  | They type | They get |
  |---|---|
  | a need - "20 bags cement avondale", "plumber glen view" | their text back + **✅ Get Prices** (goes straight into the Quote Desk as a request), plus **Book a Plumber / Electrician / Biker / Truck** when it's a quick job |
  | a question - "so I will find jobs here?", "how much to Ruwa?" | "✅ Got your message - an agent will reply here" → lands in the admin **💬 Inbox** |
  | "I'm a plumber", "I want jobs", "list my truck" | List My Business / List My Truck / Ask ZimQuote |
  | school / tutor words | 🎓 Schools & Tutors button |
  | "ok", "thanks", "okay thank you" | friendly nudge with Request a Quote / Book a Service |
- **Schools & tutors search unchanged** (main menu → 🎓 Schools & Tutors → type). An armed school / tutor / college search still owns what they type.
- **Seller smart links (ZQ:S:…) and group links unchanged** - a customer opening a seller's own link still sees that seller.
- **Bikers:** booking from a rider's own link now goes to **Book a Service → delivery** (admin prices and assigns). "Request a Biker" already did. Customers no longer see "no riders online".
- **New main menu:** Book a Service · Request a Quote · Buy Groceries · Schools & Tutors · My Orders · List My Business · Ask ZimQuote.

## What changes for you (admin)
- **💬 Inbox** in the admin menu (under Quote Desk): every question / typed request, unread first.
  Open a conversation → type a reply → pick the buttons under it (Reply / Request a Quote /
  Book a Service / List My Business) → **Send**.
  - Inside 24 h: normal WhatsApp message with buttons.
  - Outside 24 h: goes as the approved `zq_ride_update` template (one line).
  - For 24 h after your reply, whatever the customer types comes back to the same thread.
  - **✔ Done** hands the customer back to the bot.
- Search-log contact pages have a **💬 Reply in Inbox** button.
- New admin alert types in Live Activity: `zq_inbox_question` / `zq_inbox_chat` (WhatsApp alert) and `zq_inbox_need` (no WhatsApp alert - you see it in the inbox).

## Files
| File | |
|---|---|
| `services/zqConcierge.js` | **NEW** - the request / question / inbox logic |
| `routes/zqInboxAdmin.js` | **NEW** - 💬 Inbox pages |
| `services/chatbotEngine.js` | 1 tap intercept + 8 small hooks at the top of the old search blocks (CRLF kept) |
| `services/metaMenus.js` | menus (CRLF kept) |
| `services/sellerSearchList.js` | safety net: a seller list is never sent while search is off (CRLF kept) |
| `routes/supplierAdmin.js` | Inbox nav + route registration + reply button (CRLF kept) |

Nothing else, no model changes. Data goes in two new collections: `zq_inbox`, `zq_inbox_threads`.

## Deploy
```bash
cd /var/www/cripf777
mkdir -p ~/bak-p1 && cp services/chatbotEngine.js services/metaMenus.js services/sellerSearchList.js routes/supplierAdmin.js ~/bak-p1/
# upload the 6 files
pm2 restart cripfcnt
pm2 logs cripfcnt --lines 80 | grep -E "ZQ CONCIERGE|SELLER PICK|SUPPLIER ADMIN"
```
You should see:
```
[ZQ CONCIERGE] loaded v2026-12-24 - seller search OFF (requests only)
[SELLER PICK] module loaded: v5-requests-only-guard
[SUPPLIER ADMIN] loaded: 💬 Inbox + requests-only (v2026-12-24)
```

## Test on your phone (2 minutes)
1. `hi` → new menu, no "Find, Buy & Hire", has 💬 Ask ZimQuote.
2. `cement 20 bags avondale` → ✅ Get Prices → "Request received (QR-…)", shows on the Quote Desk.
3. `do you deliver to Ruwa?` → "Got your message" → appears in /zq-admin/inbox → reply from the web.
4. Menu → 🎓 Schools & Tutors → type `maths tutor harare` → tutor results as before.

## Switches (.env, then pm2 restart)
- `ZQ_SELLER_SEARCH=on` - bring the old seller search back (menus and typing), everything else stays.
- `ZQ_BIKER_MODE=riders` - rider-link bookings go back to the old rider-price flow.

## Rollback
Copy the 4 files back from `~/bak-p1/` and restart. The 2 new files are harmless if left.
