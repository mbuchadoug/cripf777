# ZimQuote: buttons that still arrive outside the 24h window

This pack covers admin chat replies, Inbox replies, pay requests, quote messages, Jobs Desk prices, and the List/Register, Request a Quote and Book options sent by admin.

## What changed

| File | Change |
|---|---|
| services/assuredDesk.js | `notifyAny`: outside 24h, a message with buttons now goes out as a button template (`zq_pay_card` or `zq_request_update`). If that template isn't approved yet, it falls back to the old one-line `zq_ride_update`, exactly as before. Jobs Desk prices go out as a Pay Now card. |
| services/zqConcierge.js | Pay requests pass ref, description and amount through to the template. "Send to…" messages (rider, truck, seller, quote, book, triage) now carry an Open button outside 24h. |
| services/zqLeadAlerts.js | Adds `sendButtonNotice`. Uses button versions: zq_customer_update → `zq_request_reply_alert`, zq_admin_alert → `zq_admin_request_alert`, plus `zq_quotation_ready_btn` and `zq_document_ready_btn`. No .env lines are needed. If zq_customer_update or zq_admin_alert was approved without a button (#132018), they still go out without the button instead of being lost. Quotations and invoices still queue until the customer replies, as before. |
| scripts/zq-template-audit.mjs | New. Shows which templates are approved and how many buttons each has. Run it with `create` to submit the missing ones. |

Nothing else is touched. Inside 24h everything works exactly as before.

## 1. Check the server files are the ones this pack was built on

```bash
cd /var/www/cripf777
md5sum services/assuredDesk.js services/zqConcierge.js services/zqLeadAlerts.js
```

You should see:

```
8524a5f6c72432e52b0639d00ecf0fcd  services/assuredDesk.js
551ecdff6fdb2a789391e90fcfd36093  services/zqConcierge.js
969c6a65a1271d84c0cf8a9682fa2dbd  services/zqLeadAlerts.js
```

If any of them is different, stop and send me that file.

## 2. Back up

```bash
mkdir -p ~/bak/outside24h && cp services/assuredDesk.js services/zqConcierge.js services/zqLeadAlerts.js ~/bak/outside24h/
```

## 3. Deploy

Unzip into `/var/www/cripf777`, keeping the folders. Then:

```bash
md5sum services/assuredDesk.js services/zqConcierge.js services/zqLeadAlerts.js scripts/zq-template-audit.mjs
```

You should see:

```
583d189ead5f1c7e099e120f6cbf6deb  services/assuredDesk.js
cb57610cb83f6c14c0cd89b115cddf49  services/zqConcierge.js
f2a17e88632a4f204377444bb90b31c0  services/zqLeadAlerts.js
580bb6bb2618b73134c45bc337c7d93f  scripts/zq-template-audit.mjs
```

```bash
pm2 restart cripfcnt && pm2 logs cripfcnt --lines 30
```

## 4. Templates

```bash
node scripts/zq-template-audit.mjs          # look only
node scripts/zq-template-audit.mjs create   # submit the missing ones
```

In the audit output:
- ✅ means approved, Utility, with enough buttons.
- ⚠️ means approved but missing buttons. The `_btn` version fixes it.
- ⏳ means still in review.

The PDF-header `_btn` templates may need to be created by hand. If so, the script says so; copy the wording from the chat.

## 5. Test

Use a number that has NOT messaged the bot for over 24h.

1. **Inbox reply:** reply from the web Inbox. You should get "Update on your ZimQuote request" with 📂 Open and 💬 Reply. Tap Reply, type a message, and it lands in the Inbox.
2. **List option:** send a reply with the "List" option. Tap Open and it starts List My Business.
3. **Pay request:** send a reply with an amount. You should get "Payment request from ZimQuote" with 💳 Pay Now. Tap it and the EcoCash prompt appears.
4. **Jobs Desk price:** set a price on a Jobs Desk job. The customer gets the Pay Now card.

If `zq_request_update` or `zq_pay_card` isn't approved yet, the old one-line message still arrives. Nothing is lost.

## Undo

```bash
cp ~/bak/outside24h/*.js services/ && rm -f scripts/zq-template-audit.mjs && pm2 restart cripfcnt
```
