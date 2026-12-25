# School enquiries: school reads the message, number masked

Server: `/var/www/cripf777` · pm2 app `cripfcnt`. No new packages, no `.env` changes, no new Meta templates.

## Files

| From this zip | Change |
|---|---|
| `routes/supplierAdmin.js` | School Activity gets a "📖 Let the school read the enquiry" tick box (CRLF kept). Built on the file you sent today, so the 🛡️ Verify menu link stays |
| `services/schoolApplicationLeads.js` | Enquiries sent with the option show the message, and the parent number is masked on the notification. Built on the copy from the school-trials zip (23 Dec) |

```bash
cd /var/www/cripf777
B=bak-$(date +%F-%H%M); mkdir -p $B && cp routes/supplierAdmin.js services/schoolApplicationLeads.js $B/
# upload the 2 files, then:
node --check routes/supplierAdmin.js && node --check services/schoolApplicationLeads.js && pm2 restart cripfcnt
```

## How to use it
1. Open Admin → 🏫 School Activity, choose **📩 Enquiry** and type the parent's message. Add their number if you have it.
2. Tick **📖 Let the school read the enquiry - number masked on the notification**.
3. Pick the schools and send.

**What each school gets.** It works for every school, 🧪 trial schools included. The notification shows:
* the school name
* "Parent message: *the parent's actual words*"
* the number masked, e.g. `077 *** **67`
* the ref, and a **💬 View Enquiry** button

**What happens when they tap View Enquiry:**
* **Fully activated school:** the full enquiry with the parent's real number and a WhatsApp reply link, the same as today.
* **Trial, inactive or expired school:** the message stays readable and the number stays masked, with **🔓 Activate & Open** ($100/year, EcoCash). Once they pay, the same enquiry opens with the number.

Each enquiry is saved under **School Applications** (source `admin_activity`), so you can see it, resend it or send it open from there.

**Not changed:**
* With the box unticked, School Activity works exactly as before (Auto / Masked / Show).
* Profile-view alerts, applications and organic parent enquiries are unchanged.

## Checked
* **School enquiry service** (11 checks against the real file):
  * cold template and in-window card show the message with the masked number and keep the View button
  * trial preview shows the message with the number masked, plus Activate
  * paid school opens the full number
  * without the option, everything is unchanged
* **School Activity send route** (5 checks): 3 schools (trial, paid, inactive) all get the message with the number masked. With the option off, a paid school still gets the full number, and profile views are unaffected.
* **The page in a headless browser:** the box appears only for Enquiry and posts the choice.
* **Earlier test suites:** the chatbot and Verify suites still pass. Both files parse-checked with Acorn.

## Rollback
Copy the 2 files back from `bak-<date>/` and run `pm2 restart cripfcnt`.
