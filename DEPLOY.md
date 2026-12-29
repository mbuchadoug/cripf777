# 👷 Assign jobs to trucks, riders, trades & sellers: approve, follow up, push from search logs

Server: `/var/www/cripf777` · pm2 app `cripfcnt`. No new packages, no `.env` changes.
Built on what's on the server now: the *partners + alerts* zip, and the Jobs Desk page from 23 Dec.

## What you can do now

**1. On the Jobs Desk job page** (for example ZQA-8DJD, *Needs Price*), a new **👷 Partner prices** box:
* **📤 Ask trucks / riders / trades for prices**: opens the picker on the right type. Tick as many as you like and send.
  * They get it on WhatsApp, even outside 24 h.
  * **The customer's number is hidden.**
  * The customer isn't messaged.
* **Replies show in the box**, with a price (`$120 can do Saturday`, `60`) or just a note (`only available Sunday`).
* **💲 Use +20%** fills *Set the price* with their price + 20%. Edit it, then send it to the customer.
* **✅ Choose** depends on whether the job is paid:
  * **Not paid yet:** they're saved as **⭐ Picked**, their price becomes the payout, and they're told *"your price was picked"*.
  * **Paid:** they're **assigned straight away**. The customer and the partner are told, exactly as with *Assign a partner*.
* **Once the customer pays,** *Assign a partner* already has **⭐ Picked** selected, with their pay filled in. Click Assign.

**2. Getting back to a partner:** on the Quote Desk request, *Message seller* now reaches them **even if they haven't messaged in 24 h** (template). Their reply comes back to you. *Forward*, *Connect* and *Use these prices* work as before.

**3. From Search Logs:** every typed message on a contact's search-log page has three buttons:
* **🧾 Quote it**: an itemised PDF quote via Quick Quote.
* **📤 Ask partners**: trucks, riders, trades and sellers send you prices.
* **🚚 Push to Jobs Desk**: makes a Jobs Desk booking (truck, delivery, plumber, electrician, groceries).
  * The form is pre-filled: it guesses the service, From → To and the truck size (*"truck from mbare to ruwa 3 ton"* → 🚚, Mbare → Ruwa, 1.5–3 ton).
  * **The customer isn't messaged.**

The single search page has *🚚 Push to Jobs Desk* too, and so does **⚡ Quick Quote** (for any number or message).

If a search log shows a Jobs Desk request (*"New truck request ZQA-…"*), it gets **📤 Ask trucks / riders / trades for prices** instead.

**4. 📤 Partner Jobs** (new in the sidebar, under Quick Quote): one board of everything you've sent to partners and their answers.
* Filters: ⏳ Waiting for replies · 💬 Replied - choose one · ✅ Chosen.
* Types: 🚚 Trucks · 🏍️ Riders · 🏪 Sellers & trades.

## Files
| File | Change |
|---|---|
| `services/quoteDesk.js` | A bare price (`60`, `$120 can do Saturday`) is read as a price; `chooseSeller` (pick or assign); web messages to partners also go outside 24 h. |
| `routes/quoteDeskAdmin.js` | ✅ Choose per partner, *chosen* status, banner linking to the Jobs Desk booking or delivery, "sent as template" messages. |
| `routes/supplierAdmin.js` | 🚚 Push to Jobs Desk, 📤 Partner Jobs board and sidebar link, search-log buttons, readable truck sizes. CRLF kept. |
| `routes/assuredAdmin.js` | Jobs Desk job page: 👷 Partner prices box; ⭐ Picked in *Assign a partner* (pay filled in). |

### ⚠️ Check `routes/assuredAdmin.js` first
It's built on the 23 Dec version. Check that yours is the same:
```bash
cd /var/www/cripf777 && md5sum routes/assuredAdmin.js
# must print 96e563c56ad155bed9b416bdebe71b55
```
* **Same:** copy it.
* **Different:** someone changed it since. **Don't copy that one file**, and send it to me to merge. Everything else still works without it, from Quick Quote, Search Logs and the Quote Desk; only the box on the Jobs Desk page is missing.

## Deploy
```bash
cd /var/www/cripf777
mkdir -p backup/partnerjobs && cp services/quoteDesk.js routes/quoteDeskAdmin.js routes/supplierAdmin.js routes/assuredAdmin.js backup/partnerjobs/
# copy the files from this zip over the originals (assuredAdmin.js only if the md5 matched), then:
for f in services/quoteDesk.js routes/quoteDeskAdmin.js routes/supplierAdmin.js routes/assuredAdmin.js; do node --check $f && echo "$f ok"; done
pm2 restart cripfcnt
```
**Undo:** copy the files back from `backup/partnerjobs/` and run `pm2 restart cripfcnt`.

## Test (5 minutes)
1. **Ask:** open **ZQA-8DJD** on the Jobs Desk → **📤 Ask trucks for prices**. Pick 🚚 Trucks (or type your other number under *Add sellers by phone*) and send.
2. **Reply:** from that phone, tap **💵 Send my price** and type `120 can do Saturday`. It shows in *👷 Partner prices* and on your WhatsApp.
3. **Choose:** tap **✅ Choose**. The job shows **⭐ Picked** and the partner gets *"your price was picked"*.
4. **Push:** Search Logs → a contact → **🚚 Push to Jobs Desk** → check the form → **Create**. The new job opens.
