# ZimQuote: online applications for schools (preview + EcoCash unlock)

## What it does
1. On the web portal you fill in an application for a parent: **Admin → SCHOOLS → 📝 Applications → ➕ New Application**. You can also use the **➕ Add Application** button on any school's page.
2. The school gets a WhatsApp alert, "📝 New application received", with a **📄 View Application** button. The alert goes to the main number, the notification contacts, the branch contacts and the application-form notify phone.
3. What happens when the school taps the button depends on its plan:
   - **Fully activated ($100/year paid):** the school sees the full application, the parent's number with a WhatsApp link, and a PDF to download.
   - **Trial / not activated / expired:** the school sees a masked preview: `T****** M***`, `077 *** **67`, `r****@gmail.com`. The address, notes and PDF stay hidden. There is a **🔓 Open with EcoCash** button that starts the existing $100/year EcoCash payment.
4. When the EcoCash payment is confirmed, the school gets **"🎉 Your applications are open!"** with a button that opens the waiting applications.

## Files
| File | Status |
|---|---|
| `models/schoolOnlineApplication.js` | NEW |
| `services/schoolApplicationLeads.js` | NEW: access rules, masking, WhatsApp cards, PDF, chatbot hook |
| `routes/schoolApplicationsAdmin.js` | NEW: admin pages (registered from supplierAdmin.js) |
| `models/schoolProfile.js` | + `applicationsAccess`, `applicationsLockedAt`, and an after-save hook that sends "applications are open" |
| `services/chatbotEngine.js` | + 1 early hook (next to the reviews / tutor hooks) |
| `services/metaMenus.js` | School menu "📝 Applications" row shows "🆕 N new". Inactive schools see the row when applications are waiting. |
| `routes/supplierAdmin.js` | + import, register, and the nav item "📝 Applications" |
| `routes/schoolAdmin.js` | + "Online Applications" panel and an "➕ Add Application" button on the school page |

There are no new npm packages: `pdfkit` and `form-data` are already used. There are no new keys. Line endings are kept as they were.

## Deploy
```bash
cd /var/www/cripf777
# copy the zip's models/, services/, routes/ over the project (same folders)
pm2 restart cripfcnt
```

Optional `.env` settings (the defaults work):
```
ZQ_SCHOOL_APP_TEMPLATE=school_new_application   # template name once Meta approves it
ZQ_SCHOOL_APP_MIN_PAID=50                       # a paid record ≥ this unlocks a trial school
```

## Submit this template to Meta (Utility, English)
**Name:** `school_new_application`

**Body:**
```
New student application received on ZimQuote.
School: {{1}}
Grade applied for: {{2}}
Reference: {{3}}
Received: {{4}}
Tap View Application below to open it. This is an automated alert from ZimQuote.
```
**Button:** Quick reply → `View Application`

**Samples:** {{1}} Hillcrest College · {{2}} Form 1 · 2027 intake · {{3}} APP-7K2Q4 · {{4}} 21 Dec 2026, 22:30

Until Meta approves it, the bot uses your already-approved `school_new_lead` template. That template has no button, so the **View Application** card is sent automatically when the school next messages the bot. Schools that messaged in the last 24h get the button card straight away.

## Access rules
`SchoolProfile.applicationsAccess` can be set on the school page panel or on any application page:
- **Follow activation (default):** open when the listing is active and not expired.
- **Trial (preview + EcoCash unlock):** preview only. The school unlocks by itself once a paid payment of $50 or more is recorded after the lock, either the EcoCash $100/year payment or a Manual Activation marked paid. It then goes back to "Follow activation".
- **Always open:** an admin override.

On the New Application form you choose how the school receives it:
- **Trial, lock behind activation:** puts the school on Trial.
- **Follow the school's status.**
- **Send this one open:** a free sample. Only this application opens; the next ones stay locked.

The form picks a sensible default: it locks when the school has no paid record in the last 13 months.

## For you on the admin portal
- 🔥 **"School tried to open"**: the school tapped View Application while locked. This is the best moment to call them. It also shows up in 🔔 Live Activity and on your WhatsApp alert numbers.
- On each application: the delivery log (card, template or fallback, per number), **Resend alert**, **⬇ PDF**, **Send this one open**, the status, and Delete.

## Quick test after deploy
1. Pick a trial school and put your own second number in its notification contacts.
2. Create a New Application with "Trial, lock behind activation". You get "📝 New application received".
3. Tap **View Application**. You see the masked preview and **🔓 Open with EcoCash**.
4. Set access to "Always open" on the school page and tap again. You get the full application and the PDF.
