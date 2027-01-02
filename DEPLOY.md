# ZimQuote: one-screen forms, job cards with team permissions, and year/term reports

This pack **replaces** the previous `zimquote-reports-jobcards.zip`. Don't deploy that one.

## ⚠️ 0. Check first: is your old reports page still there?

The previous pack had a file called `routes/financeReports.js`. Your server already had a file with that name: the 📊 Reports page at `/finance-reports`. This pack uses `routes/bizMoneyReports.js` instead, so your file is left alone.

```bash
cd /var/www/cripf777
md5sum routes/financeReports.js
```

- If it shows `ac5c77aa20b4e890b9526480d5452f80`, the previous pack overwrote your reports page. Put your own copy back (from git, or your PC) before going on. If you can't find one, send me a message and I'll help.
- If it shows anything else, your file is fine. Go on.

## What's in this pack

| File | New or changed | What it does |
|---|---|---|
| services/bizForms.js | new | The five one-screen WhatsApp forms (receipt, invoice, quotation, expense, stock) and what happens when they are submitted. |
| scripts/zq-forms-setup.mjs | new | Creates and publishes the five forms on your WhatsApp account. |
| services/jobCards.js | new | Job cards on WhatsApp, with per-person permissions and job-cards-only members. |
| routes/jobCardsAdmin.js | new | 🛠 Job Cards and 👥 Team & Permissions pages, plus the company's read-only view. |
| services/bizReports.js | new | Year / term / quarter / month / custom money reports by clerk and branch. |
| routes/bizMoneyReports.js | new | The 📅 Year · Term · Clerks page, 📒 Detailed Ledger, CSV, print, and the company link. |
| routes/financeNav.js | changed (CRLF) | Four new finance tabs. |
| routes/supplierFinancialAdmin.js | changed (CRLF) | Registers the new pages, before `/:phone`. |
| routes/meta_webhook.js | changed (CRLF) | A submitted form goes to `bizForms.js`. Nothing else is touched. |
| services/chatbotEngine.js | changed (CRLF) | Job cards hook and forms hook. |
| services/metaMenus.js | changed (CRLF) | 🛠 Job Cards on the business home menu. |
| server.js | changed (CRLF) | One import and one `app.use("/reports", …)` for the company link. |

## 1. Check the server files are the ones this pack was built on
```bash
md5sum routes/supplierFinancialAdmin.js routes/financeNav.js routes/meta_webhook.js services/chatbotEngine.js services/metaMenus.js server.js
```

You should see one of the two values for each file:

| File | Original | Previous pack already deployed |
|---|---|---|
| routes/supplierFinancialAdmin.js | b03293cc2e63f6ca34bc1bf963205ea9 | 35c865ab834d5d40048a984896b795be |
| routes/financeNav.js | 0b1f6cae8f55e02c86f98fe87968b3d2 | - |
| routes/meta_webhook.js | 8a98a6dcff15212c7d629e87aebf98d0 | - |
| services/chatbotEngine.js | e79bcf44662574075f20ccc3273f40a5 | fa15444ebbffe9e5dbf3967d557d9639 |
| services/metaMenus.js | 76f17c2aeb57a512b806a412b6cbfd55 | 2886c949a363050c4468cd20144231f0 |
| server.js | 8a96c9e74a8483b0f68b30d33a446441 | - |

If any file shows something else, stop and send me that file.

## 2. Back up
```bash
mkdir -p ~/bak/forms-jobcards
cp routes/supplierFinancialAdmin.js routes/financeNav.js routes/meta_webhook.js services/chatbotEngine.js services/metaMenus.js server.js ~/bak/forms-jobcards/
```

## 3. Deploy
Unzip into `/var/www/cripf777`, keeping the folders. Then check:
```bash
md5sum routes/bizMoneyReports.js routes/financeNav.js routes/jobCardsAdmin.js routes/meta_webhook.js routes/supplierFinancialAdmin.js services/bizForms.js services/bizReports.js services/chatbotEngine.js services/jobCards.js services/metaMenus.js scripts/zq-forms-setup.mjs server.js
```
You should see:
```
ebd45906dcfff405701895881b780b47  routes/bizMoneyReports.js
3c263209da1a4f38b598efdd151d2f68  routes/financeNav.js
c7fdd2d593236d0fe8c3f0aba17892f7  routes/jobCardsAdmin.js
3992495cebc19e7230de252b116f582f  routes/meta_webhook.js
6efa44287ac80eaf397205527cfbaed1  routes/supplierFinancialAdmin.js
8506613eba5073d752dfca0a9f39c770  services/bizForms.js
e93fb6aceb0dcb614b52f8e55425b1f8  services/bizReports.js
7880eb92d618a7e65381bc1ef096622d  services/chatbotEngine.js
afe37776c7742e91bd99daf34dfcebf0  services/jobCards.js
2886c949a363050c4468cd20144231f0  services/metaMenus.js
31d0399dba33f7efe6907f23445ba079  scripts/zq-forms-setup.mjs
a0fb737209190100bb0e57796e0ebd18  server.js
```

Then restart:
```bash
pm2 restart cripfcnt && pm2 logs cripfcnt --lines 30
```

At this point everything works exactly as before. The forms only switch on after step 4.

## 4. Switch the forms on
```bash
node scripts/zq-forms-setup.mjs
```

Each of the five forms should show **✅ created + published**.

- **If a form shows ⚠️ with validation errors:** copy the output to me. That form keeps using the old questions meanwhile.
- **To switch the forms off again:** run `node scripts/zq-forms-setup.mjs --off`, or add `ZQ_FORMS=off` to `.env` and restart.
- **If the script can't find your WhatsApp account:** add `WHATSAPP_BUSINESS_ACCOUNT_ID=<id>` to `.env`.

## 5. Test from a staff number
1. **Receipt.** Tap 💰 Sales → 🧾 New Receipt and a form opens. Pick Walk-in, Item 1 = a product, Qty 2, then tap Preview. The usual preview appears. Tap Generate and the PDF comes, as before.
2. **Step-by-step fallback.** Tap 🧾 New Receipt, then reply **STEPS**. The old questions run once.
3. **Back-dated invoice.** Make an invoice in the form with yesterday's date. Check in Financial Records that it shows on that date.
4. **Expense.** 💸 Record Expense → fill the form → Save. It shows under Financial Records.
5. **Stock.** 📊 Stock Control → 📥 Record Stock In → form. Check "On hand now" is right.
6. **Job cards only member.** Admin → Financial Records → 👥 Team & Permissions → add one. They get a WhatsApp message with ➕ Raise a Job Card.

## Undo
```bash
cp ~/bak/forms-jobcards/supplierFinancialAdmin.js ~/bak/forms-jobcards/financeNav.js ~/bak/forms-jobcards/meta_webhook.js routes/
cp ~/bak/forms-jobcards/chatbotEngine.js ~/bak/forms-jobcards/metaMenus.js services/
cp ~/bak/forms-jobcards/server.js .
pm2 restart cripfcnt
```

The new files can stay. Nothing uses them after the undo.
