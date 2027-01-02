# Forms fix: make the receipt / invoice / quote / expense / stock forms actually open

**Why you still saw the old questions:** the forms only open once they are **created and
published on your WhatsApp account** (by `scripts/zq-forms-setup.mjs`). Until then, the bot
quietly fell back to the old step-by-step questions and didn't say why. It now prints
the reason in the logs, and there is a check script that tells you what is missing.

## 1. Backup and copy (on the server)
```bash
cd /var/www/cripf777
mkdir -p ~/bak/forms-fix && cp -a services/bizForms.js scripts/zq-forms-setup.mjs ~/bak/forms-fix/ 2>/dev/null
# unzip the pack somewhere, then:
cp services/bizForms.js            /var/www/cripf777/services/
cp scripts/zq-forms-setup.mjs scripts/zq-forms-check.mjs /var/www/cripf777/scripts/
cp -r flows                        /var/www/cripf777/
md5sum services/bizForms.js scripts/zq-forms-setup.mjs scripts/zq-forms-check.mjs
```
The md5s should be:

| File | md5 |
|---|---|
| services/bizForms.js | 769626f6a8710c7517a0bd857d92fc9c |
| scripts/zq-forms-setup.mjs | d322c229a187e041b6f1187914ff0159 |
| scripts/zq-forms-check.mjs | 6e037f8ab3065b9f171e3499ca54d1a1 |

## 2. See what's missing
```bash
node scripts/zq-forms-check.mjs
```
Every line should be ✅.
- **Section 1 shows ❌** (chatbotEngine, meta_webhook or bizForms): the forms/job-cards pack was not
  fully copied. Deploy `zimquote-forms-jobcards-reports.zip` first, following its DEPLOY.md.
- **Section 2 shows ❌ "no form id saved":** go to step 3.

## 3. Create and publish the forms on WhatsApp
```bash
node scripts/zq-forms-setup.mjs
```
You want to see `5/5 forms live`.
- **"Could not find the WhatsApp Business Account id":** add
  `WHATSAPP_BUSINESS_ACCOUNT_ID=<id>` to `.env`, then run it again. The id is in
  WhatsApp Manager → Account tools.
- **"Could not list forms" / permission error:** the token in `.env` needs
  `whatsapp_business_management`. Your permanent system-user token normally has it.
- **A form shows ⚠️ with errors:** send me the lines under it and I'll fix the form.

### If the script can't create them, do it by hand (about 5 minutes)
```bash
node scripts/zq-forms-setup.mjs --export     # writes flows/zq_form_*.json
```
For each file:
1. In WhatsApp Manager, go to **Account tools → Flows → Create flow**.
2. Use the file's name (e.g. `zq_form_receipt`) and category **Other**.
3. Pick the blank template, delete its sample, and paste the file's contents.
4. Tap **Save**, then **Publish**.
5. Copy the flow id shown in the address bar.

Then save the ids:
```bash
node scripts/zq-forms-setup.mjs --set receipt=ID invoice=ID quote=ID expense=ID stock=ID
```

## 4. Restart and test
```bash
pm2 restart cripfcnt
node scripts/zq-forms-check.mjs 263771446827     # sends a real receipt form to your phone
```
1. On WhatsApp: **Sales → New Receipt**. Instead of *Select Branch*, you should get a
   message with an **Open receipt form** button.
2. Tap it. You should see one screen with branch, customer, 5 item rows (item / qty / price),
   other items, date and note.
3. Tap **Preview**. You get the normal preview; tap Generate and the PDF comes as before.
4. Try the same for New Invoice, New Quotation, Record Expense and Stock In.

If the old questions still show, run:
```bash
pm2 logs cripfcnt --lines 50 | grep FORMS
```
It prints one line with the exact reason, e.g. `trial package`, `no published form`,
or `Meta refused the form …`. Send me that line.

Replying **steps** (or using the Sales menu again) still gives the old questions, one time only.

## Undo
```bash
cd /var/www/cripf777 && cp -a ~/bak/forms-fix/* services/ 2>/dev/null
node scripts/zq-forms-setup.mjs --off && pm2 restart cripfcnt
```
`--off` alone brings back the old questions for everyone straight away. It doesn't delete any data.
