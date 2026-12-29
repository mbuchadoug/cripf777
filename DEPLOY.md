# ZimQuote — Chat with partners from the web Inbox (+ Partner Jobs)

**This zip replaces `zimquote-partner-jobs.zip`.** That one was never deployed, and everything in it is included here. Deploy only this one.

## What you get

### 💬 Inbox (Web → Inbox)
- **Who's who.** Every chat shows the person's name and what they are: 🏪 Seller, 🏍️ Rider, 🚚 Truck, 🎓 Tutor/School, or 👤 Customer.
- **Filter.** Show Everyone, Partners or Customers.
- **✍️ New chat.** Type a phone number (07… or 263…) or a name, e.g. "Moyo" or "Kuda".
  - One match opens the chat.
  - Several matches are listed, each with a 💬 Chat button.
  - The person does not have to message first.
- **Replying is easy.**
  - The reply box sits right under the messages.
  - **Ctrl+Enter** sends.
  - Outside the 24h window the reply goes as the template automatically, as before.
- **Live.** An open chat refreshes by itself every 15 seconds and marks the chat as read.
- **Routing tools folded away.** "Put this in the right place" (make a quote or job) is folded for partners and stays open for customers.

### 📱 Partners can reply in plain words
- After you message a seller, rider, truck or tutor from the Inbox, their next typed message lands in your Inbox for 24h. They don't have to tap anything.
- "menu", "hi", "0" and other menu words still open their menu, as before.
- If they are in the middle of something on the bot (e.g. entering a price for an order), that step still gets their message. The Inbox doesn't steal it.

### 🧾 Job messages appear in the Inbox
Partner prices, notes and your messages about a quote or job (Quote Desk) also appear in that partner's Inbox chat, tagged with the reference, e.g. `[QR-AB12] 💵 Price $45`.

### 💬 Chat buttons everywhere
A 💬 Chat button opens the person's Inbox chat from:
- the rider page
- the seller/tutor page
- the school page
- the truck page
- Quote Desk partner rows
- the Partner Jobs board

### Included from Partner Jobs (not deployed before)
- **✅ Choose a partner's price.**
  - On a paid job it assigns straight away.
  - Otherwise it shows as ⭐ Picked on the Jobs Desk.
- **Jobs Desk.** A 👷 Partner prices box, plus ⭐ Picked at the top of Assign.
- **Search logs.** A 🚚 Push to Jobs Desk button, and the **Partner Jobs** board (sidebar) for trucks, riders and sellers.
- **Bare price replies.** A partner can reply with just an amount ("45", "$45").
- **Messaging partners.** Partner messages go out even outside their 24h window (template).

## Files (8)
| File | Line endings |
|---|---|
| `services/chatbotEngine.js` | CRLF |
| `services/quoteDesk.js` | LF |
| `routes/supplierAdmin.js` | CRLF |
| `routes/quoteDeskAdmin.js` | LF |
| `routes/assuredAdmin.js` | LF |
| `routes/bikerAdmin.js` | LF |
| `routes/truckAdmin.js` | LF |
| `routes/zqInboxAdmin.js` | LF |

No new collections, no `.env` changes, no new templates.

## 1. Check the server files are the ones these were built on
```bash
cd /var/www/cripf777
md5sum services/chatbotEngine.js services/quoteDesk.js routes/supplierAdmin.js routes/quoteDeskAdmin.js routes/assuredAdmin.js routes/bikerAdmin.js routes/truckAdmin.js routes/zqInboxAdmin.js
```
Expected:
```
4b105fa5c962fb3cbbbf997024eac25e  services/chatbotEngine.js
bc87d84461fc34358240a296dbe0cd44  services/quoteDesk.js
8791db58e84f774f565bc7964cd6fc8e  routes/supplierAdmin.js
f89c37f116a75423a8e494d08cd9b025  routes/quoteDeskAdmin.js
96e563c56ad155bed9b416bdebe71b55  routes/assuredAdmin.js
d9ab44d1432654c5dae224300e772d82  routes/bikerAdmin.js
1ab3c8f2e9155a11052bc481a7279bb9  routes/truckAdmin.js
ce238dc06da6afae9097bab43c325df0  routes/zqInboxAdmin.js
```
If any line is different, **stop**: that file was changed on the server since. Send me the server copy and I'll merge it, so nothing is lost.

## 2. Back up
```bash
cd /var/www/cripf777
mkdir -p backup/chat-inbox
cp services/chatbotEngine.js services/quoteDesk.js routes/supplierAdmin.js routes/quoteDeskAdmin.js routes/assuredAdmin.js routes/bikerAdmin.js routes/truckAdmin.js routes/zqInboxAdmin.js backup/chat-inbox/
```

## 3. Deploy
Upload the zip to the server, then:
```bash
cd /var/www/cripf777
unzip -o ~/zimquote-chat-inbox.zip -x DEPLOY.md
for f in services/chatbotEngine.js services/quoteDesk.js routes/supplierAdmin.js routes/quoteDeskAdmin.js routes/assuredAdmin.js routes/bikerAdmin.js routes/truckAdmin.js routes/zqInboxAdmin.js; do node --check $f && echo "$f ok"; done
pm2 restart cripfcnt && pm2 logs cripfcnt --lines 40
```

## Undo
```bash
cd /var/www/cripf777
cp backup/chat-inbox/chatbotEngine.js backup/chat-inbox/quoteDesk.js services/
cp backup/chat-inbox/{supplierAdmin,quoteDeskAdmin,assuredAdmin,bikerAdmin,truckAdmin,zqInboxAdmin}.js routes/
pm2 restart cripfcnt
```

## 4. Test (5 minutes)
1. **Inbox list.** Web → 💬 Inbox: names and 🏪/🏍️/🚚/👤 labels show. Try the Partners and Customers filters.
2. **New chat by name.** ✍️ New chat → type a rider's name → the chat opens. Send "Test from ZimQuote", then press Ctrl+Enter.
3. **Partner reply.** From the rider's phone, reply in plain words (no tap) → within 15s it appears in the open chat on the web.
4. **Menu still works.** From that phone, send "menu" → the normal menu opens.
5. **Chat button.** Open a truck page → 💬 Open chat → the Inbox chat for that number opens.
6. **Partner Jobs.**
   - Quote Desk → send a request to a partner and let them reply "45".
   - Their price shows on the Quote Desk and in their Inbox chat.
   - ✅ Choose works.
7. **Push to Jobs Desk.** Search logs → 🚚 Push to Jobs Desk → the job opens on the Jobs Desk. The customer is not messaged.

If anything misbehaves, run **Undo** and send me `pm2 logs cripfcnt --lines 100`.
