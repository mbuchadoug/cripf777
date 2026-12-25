# Fix: Suppliers list ticks and bulk buttons

**Problem:** on Admin → Suppliers, ticking a box left "0 selected", and Activate, Deactivate, Trial and End trial did nothing.

**Cause:** one line in the page's script, the Trial confirmation message, had `\n` and `\'` written once instead of twice. On the server those turned into a real line break and a bare `'` inside a string in the browser. That is a syntax error, so the browser skipped the whole script.

**Change:** that one line only, in `routes/supplierAdmin.js`. It is built on the file you sent (with Verify, School Activity, etc.) and keeps CRLF line endings. The other 28 page scripts in the file were all checked and are fine.

```bash
cd /var/www/cripf777
cp routes/supplierAdmin.js routes/supplierAdmin.js.bak-$(date +%F-%H%M)
# upload routes/supplierAdmin.js, then:
node --check routes/supplierAdmin.js && pm2 restart cripfcnt
```

Then press Ctrl+F5 on the Suppliers page so the browser loads the new page.

**Checked in a headless browser:**
* Ticking 2 rows shows "2 selected", and Select all shows all rows.
* Trial shows its confirmation and posts `action=trial` with the ids.
* Activate and Deactivate post correctly.

The server side (`/suppliers/bulk-status`) was already fine and is unchanged.
