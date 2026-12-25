# ZimQuote: new branded quotation PDF

Server: `/var/www/cripf777` · pm2 app `cripfcnt`

## Files

| From this zip | To the server | What it is |
|---|---|---|
| `services/zqQuotePdf.js` | `services/zqQuotePdf.js` | **New.** Draws the new A4 quotation. |
| `services/quoteDesk.js` | `services/quoteDesk.js` | Uses the new layout, and falls back to the old PDF if anything fails. |
| `public/zq-quote-logo.png` | `public/zq-quote-logo.png` | **New.** Your logo, cut to the rounded icon. |

```bash
cd /var/www/cripf777
cp services/quoteDesk.js services/quoteDesk.js.bak-$(date +%F)
# upload the 3 files, then:
node --check services/zqQuotePdf.js && node --check services/quoteDesk.js && pm2 restart cripfcnt
```

No new packages are needed: it uses `pdfkit`, which the server already uses for supplier receipts. The PDFs still go to `docs/generated/quotes/`, so links, WhatsApp sending, Preview, Send, the Pay button and the books work as before.

## What the quotation looks like now
* **Header:** teal band with the ZimQuote logo, plus "QUOTATION", the number, the date and a valid-until date.
* **Two cards:** "Quotation for" (customer, phone, area, request ref) and "From" (ZimQuote, WhatsApp, website, address).
* **"Re:" line** with what the customer asked for.
* **Table:** # · Description · Qty · Unit price · Amount, with striped rows. Long descriptions wrap, and long quotes run onto more pages with the table header repeated.
* **Total:** a large total box, with the amount in words ("One thousand nine hundred US dollars only").
* **"How to accept this quotation":** 3 steps, the payment methods, and the quote number as the payment reference.
* **Notes & terms:** your notes plus the validity line.
* **Footer:** "Page x of y" on every page.
* **Preview:** a faint "PREVIEW" watermark and "PREVIEW - NOT SENT" in place of the number.
* **Seller quotes:** the seller's name and initials in the header, with "Quoted via ZimQuote".
* **"Plain" quotes:** stay plain, with no logo or company details.
* Emoji in item names are removed from the PDF, because PDF fonts can't print them.

## Optional settings (`.env`)
```
ZQ_QUOTE_ADDRESS=Harare, Zimbabwe          # the "From" card; use | for a new line
ZQ_QUOTE_WEBSITE=zimqoute.co.zw
ZQ_QUOTE_EMAIL=                            # e.g. quotes@zimqoute.co.zw
ZQ_QUOTE_PAY_METHODS=EcoCash · OneMoney · Bank transfer · Cash
ZQ_QUOTE_TERMS=50% deposit for jobs over $500|Delivery within Harare included
ZQ_QUOTE_VALID_DAYS=7
ZQ_QUOTE_PDF=classic                       # only to go back to the old layout
```

## Test
Quote Desk → open any request (e.g. QR-0E38B) → enter prices → **Preview PDF**. You should see the new layout with the PREVIEW watermark. Then send one to yourself.

## Checked
* All Quote Desk tests pass with the old layout (`ZQ_QUOTE_PDF=classic`): t, t3, t4, t5, tadmin and tqe.
* With the new layout, the same flows run and produce real PDFs. The only test lines that stop are two that inspect the old PDF builder's input, which the new layout doesn't use.
* Checked visually: 1-page, 2-page, seller, plain and preview quotes.
* Both files parse-checked with Acorn.

## Rollback
`cp services/quoteDesk.js.bak-<date> services/quoteDesk.js && pm2 restart cripfcnt`, or just set `ZQ_QUOTE_PDF=classic` and restart.
