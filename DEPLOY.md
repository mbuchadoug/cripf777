# Quotations and admin alerts that arrive outside the 24-hour window

Server: `/var/www/cripf777` · pm2 app `cripfcnt`. No new packages.

## What changes
**Customers, when they haven't messaged in 24 h:**
* **Quotation:** arrives exactly like your second screenshot. The **PDF is attached**, with **Accept & Pay** (or 💳 Pay when you add a pay button), **Ask a question** and **No thanks** (template `zq_quotation_ready`).
* **Invoice / receipt:** PDF attached plus **Message us** (`zq_document_ready`).
* **Messages, seller prices and contacts:** a short update with a **View update** button. Tapping it delivers the full message with its buttons (`zq_customer_update`).
* **The seller-question template** ("A seller needs more details… Their question: Your quotation…") is **never used for customers again**.

**Admins (0771446827 and the other admin numbers), when they're outside 24 h:**
* **Every alert** comes as `zq_admin_alert` with an **Open** button. This covers new quote requests, customer replies, accepted / declined quotes, seller prices, Jobs Desk bookings (biker, truck, plumber, electrician) and biker requests.
* **Open** does what the main button would do: open the request, set the price, and so on.
* **Inside 24 h** nothing changes: you get the normal message with all its buttons.

**Until a new template shows APPROVED,** each send falls back to the next one that's already live, so nothing goes silent:
* **Quotation:** `zq_quotation_ready` → queue + `zq_customer_update` → `zq_quote_update` → `zq_ride_update`
* **Admin:** `zq_admin_alert` → `zq_ride_update` (what reaches you today)

## Step 1: submit the 4 templates
Open **Admin → 📨 Alert Templates** and click **📤 Submit to Meta** on each of these:
* `zq_quotation_ready`
* `zq_document_ready`
* `zq_customer_update`
* `zq_admin_alert`

The two PDF templates need a sample PDF. The page uploads one for you, using the app id it reads from your token. If Meta refuses that upload, create those two in WhatsApp Manager by hand, using the texts below (Header = **Document**, upload any PDF).

### `zq_quotation_ready` · Utility · English
* **Header:** Document (PDF)
* **Body:**
```
Your quotation {{1}} is ready.
From: {{2}}
Total: {{3}}
Request: {{4}}
The quotation PDF is attached. Tap a button below to accept and pay, ask a question or say no thanks. This is an automated message from ZimQuote.
```
* **Samples:** QT-000009 · ZimQuote · $400.00 · QR-7330F
* **Buttons (quick reply):** `Accept & Pay` · `Ask a question` · `No thanks`
* **What tapping does:**
  * **Accept & Pay:** opens the EcoCash / OneMoney payment if the quote has a pay button; otherwise it accepts the quote.
  * **Ask a question:** opens the chat with ZimQuote.
  * **No thanks:** declines the quote.

### `zq_document_ready` · Utility · English
* **Header:** Document (PDF)
* **Body:**
```
Your {{1}} from ZimQuote is ready.
Reference: {{2}}
Amount: {{3}}
The document is attached. Tap Message us below if you have any questions. This is an automated message from ZimQuote.
```
* **Samples:** invoice INV-000012 · QR-7330F · $400.00
* **Button:** `Message us`

### `zq_customer_update` · Utility · English
* **Body:**
```
You have a new update on ZimQuote.
Reference: {{1}}
Update: {{2}}
Tap View update below to see it and reply. This is an automated message from ZimQuote.
```
* **Samples:** QR-7330F · A seller sent a price for your request.
* **Button:** `View update`

### `zq_admin_alert` · Utility · English
* **Body:**
```
New ZimQuote activity needs your attention.
Type: {{1}}
Details: {{2}}
Reference: {{3}}
Tap Open below to act on it. This is an automated alert from ZimQuote.
```
* **Samples:** New quote request · 0771 472 618 · Harare · 20 bags of cement · QR-7330F
* **Button:** `Open`

## Step 2: deploy
| From this zip | Change |
|---|---|
| `services/quoteDesk.js` | Quotations, invoices and receipts go out with the PDF template when the customer is outside 24 h. New update nudge chain (the seller-question template is removed). Admin alerts outside 24 h use `zq_admin_alert`. New requests are claimed so the watchdog doesn't send them twice |
| `services/assuredDesk.js` | Jobs Desk admin alerts outside 24 h: `zq_admin_alert` with Open, then `zq_ride_update` as before |
| `services/zqRequestAlerts.js` | Watchdog: outside 24 h → `zq_admin_alert` with Open, then `zq_ride_update` |
| `services/zqLeadAlerts.js` | The 4 new templates, PDF-header sending, sample-PDF upload on submit, admin alert helper |
| `routes/zqAlertTemplatesAdmin.js` | The page shows document headers and multiple buttons |

```bash
cd /var/www/cripf777
B=bak-$(date +%F-%H%M); mkdir -p $B/services $B/routes
cp services/quoteDesk.js services/assuredDesk.js services/zqRequestAlerts.js services/zqLeadAlerts.js $B/services/
cp routes/zqAlertTemplatesAdmin.js $B/routes/
# upload the 5 files, then:
for f in services/quoteDesk.js services/assuredDesk.js services/zqRequestAlerts.js services/zqLeadAlerts.js routes/zqAlertTemplatesAdmin.js; do node --check $f || echo "CHECK $f"; done
pm2 restart cripfcnt
```

Admin numbers: 263771446827 is already on every alert list by default (`ZQ_ADMIN_ALERT_PHONES`, `ZQ_REQUEST_ALERT_PHONES`). If you set those in `.env`, keep it in the list.

## Test (once the templates are approved)
1. Use a phone that hasn't messaged the bot for a day as the customer. Send it a quote from the Quote Desk. It should arrive as a PDF with three buttons; tap **Accept & Pay**.
2. Don't message the bot from 0771446827 for a day, then make a quote request from another phone. You should get **"New ZimQuote activity…"** with **Open**; tap it and the request opens.

## Checked
* **Quote Desk outside 24 h** (17 checks):
  * quotation with PDF + 3 button payloads, the 💳 pay-button variant, and nothing queued
  * each fallback step when a template isn't approved; the seller-question template never used
  * View update delivering the queued quote, invoice and receipt PDFs
  * admins outside 24 h get the template with Open, admins inside get the normal buttons
* **Watchdog** (5 checks): quote and biker alerts to 0771446827 with Open; the fallback to `zq_ride_update`.
* **Submitting the templates** (4 checks): the sample PDF upload, the Document header, the 3 buttons.
* **Existing suites:** Jobs Desk and Quote Desk t3, t4, t5, tadmin, tqe and tmove all pass. In `t`, one check was updated: admins now get `zq_admin_alert` (still with the "price XXXX 6" hint) instead of `zq_ride_update`. The other failing check there is the old one about 6 services.
* **Syntax:** all files parse-checked with Acorn.

## Rollback
Copy the 5 files back from `bak-<date>/` and run `pm2 restart cripfcnt`.
