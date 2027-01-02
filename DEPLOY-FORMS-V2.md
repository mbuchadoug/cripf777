# Forms v2: add more items, required date, optional time, preview + Fix, bulk, repeat, better Sales menu

Changes **2 files** (`services/bizForms.js`, `services/metaMenus.js`) and publishes **new versions** of the 5 forms.
Your current forms keep working until the new ones are live.

## 1. Guard: the files on the server should be the ones from the last pack
```bash
cd /var/www/cripf777
md5sum services/bizForms.js services/metaMenus.js
```
| File | expected now | after this pack |
|---|---|---|
| services/bizForms.js | 769626f6a8710c7517a0bd857d92fc9c | bd33c1f48bdd472222b19715f710a786 |
| services/metaMenus.js | 2886c949a363050c4468cd20144231f0 | 53c3307dbeba2c8c556d7fa4d097d03f |

If metaMenus.js is **different**, don't copy it. Send it to me and I'll add the new Sales menu to your version.
bizForms.js can be copied either way.

## 2. Backup and copy
```bash
mkdir -p ~/bak/forms-v2 && cp -a services/bizForms.js services/metaMenus.js ~/bak/forms-v2/
# from the unzipped pack:
cp services/bizForms.js services/metaMenus.js /var/www/cripf777/services/
cp flows/*.json /var/www/cripf777/flows/
md5sum /var/www/cripf777/services/bizForms.js /var/www/cripf777/services/metaMenus.js
```

## 3. Publish the new forms (important - the old ones are already published and can't be edited)
```bash
cd /var/www/cripf777
node scripts/zq-forms-setup.mjs --replace
pm2 restart cripfcnt
```
You should see `zq_form_receipt_v2 … PUBLISHED` (and the same for the other 4), then `5/5 forms live`.
- **⚠️ with errors on any form:** that form keeps its old version, so nothing breaks.
  Copy the error lines here and I'll fix them.

## 4. Test on WhatsApp
1. **Sales menu:** it now has two sections. **Record**: Receipt / Invoice / Quotation / 🔁 Repeat Last Sale /
   💸 Record Expense, each with a one-line hint. **View**: the three View options and Back.
2. **New Receipt:**
   1. Step 1 is customer, **date (required, today already filled in)**, time (optional) and note. Tap **Next: add items**.
   2. Step 2 has items 1-4 and **Bulk items**. Tap **➕ Add more items** for rows 5-8, and again for 9-12.
   3. Tap **Preview**. The chat shows the preview with customer, date/time and total, and *Nothing is saved yet*.
3. Open the list: **✏️ Fix in form** reopens the form with everything filled in (items as lines in Bulk items).
   Change a price, tap Preview again, then **✅ Save & send PDF**. The PDF should arrive as before.
4. **New Invoice**, back-dated to yesterday, time 14:30. Check the date on the preview and on the PDF.
5. **🔁 Repeat Last Sale:** the last sale's customer and items are filled in, with today's date.
6. **Record Expense:** amount + category, plus 2 lines in *More expenses* (e.g. `Rent 300`, `Fuel 20`) → preview of 3 →
   **✅ Save all 3**.
7. **Stock In:** product + qty, plus a line in *Many products* (`Cement 20 @ 9`) → preview → **✅ Save**.

If anything misbehaves: `pm2 logs cripfcnt --lines 80 | grep FORMS`

## Undo
```bash
cd /var/www/cripf777 && cp -a ~/bak/forms-v2/* services/
node scripts/zq-forms-setup.mjs --set receipt=1731935248547051 invoice=1662884054991939 quote=1166575972857076 expense=1045272058057240 stock=1911690450179104
pm2 restart cripfcnt
```
This puts back the previous code and the previous forms (their ids from your last setup run).
