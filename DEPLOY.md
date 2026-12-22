# ZimQuote: School trials + EcoCash activation (builds on yesterday's applications update)

## What a trial school gets
- **Listed:** it shows in school search and school groups like any active school.
- **Profile views and Who Viewed Me:** names and numbers are masked, e.g. `R*** M***` and `077 *** **67`.
- **Enquiries:** this covers parent messages, visit requests, place enquiries and enquiries you send from admin. The school is told "💬 New parent enquiry" with a **View Enquiry** button. Opening it shows a masked preview: "💬 Message: 🔒 23 words waiting".
- **Applications:** this covers ones you send from admin, the WhatsApp application form and the web form. Opening one shows a masked preview. There is no email or PDF until the school pays.
- **Every preview has a 🔓 Activate & Open button.** It works for the main number and for staff numbers:
  1. **Package card:** ZimQuote School Plan, Basic, 1 year, **$100**, the "valid until" date, and what's included. Then **💳 Pay with EcoCash**.
  2. **Enter EcoCash number:** they type e.g. `0771234567` or tap **Use This Number**.
  3. **Prompt sent to their phone:** the message shows the amount and package. They enter their PIN.
  4. The bot checks the payment every 10s for 3 minutes. There is also an **✅ I've Approved** button to check straight away.
  5. **Paid:** the school is active for 12 months, the trial ends, and the payer gets "🎉 Payment confirmed". The enquiry or application they tapped opens in full. The school's other numbers get "🎉 You're fully activated" with the waiting leads.
  6. **Failed or cancelled:** "No money was taken" plus **Try Again**. Typing *menu* at the number step just leaves the payment.
- The line "Your ZimQuote listing has expired / is on a trial…" has been removed. The dividers are shorter, so they don't wrap on phones.
- **Paid and inactive schools:** their alerts are exactly as before.

## Admin
- **Admin → SCHOOLS → 🧪 School Trials:** lists all trial schools with the days left, waiting leads and 🔥 "tried to open" counts. You can:
  - start a trial (7, 14, 30, 60 or 90 days)
  - extend by 14 days
  - end & unlock
  - end & hide
- **🎁 Manual Activation:** a new **🧪 Trial** tick box. "Duration (days)" becomes the trial length, and no payment or receipt is created.
- **The school page:**
  - a "🧪 Trial" badge
  - a panel with **Put on trial / +14 days / End**
  - **➕ Application** and **💬 Enquiry** buttons
- **📝 Applications:** now covers **💬 enquiries** as well, with a kind filter. Use **New Enquiry** to send a parent's message to any school.
- **School Activity:** the existing bulk sender. Trial schools get enquiries as locked View Enquiry leads, and views with a masked number.

## Tutor sign-up
- **School search results:** "🧑‍🏫 Are you a tutor? Reply *tutor signup*…". Also accepted: *become a tutor*, *list as tutor* and *I'm a tutor*.
- **School group links:** a **🧑‍🏫 List as Tutor** button. It is hidden for schools and for existing tutors.
- Both go straight into the existing tutor registration (`reg_type_tutor`). `supplierRegistration.js` is **not** changed.

## Files
| File | Change |
|---|---|
| `services/schoolApplicationLeads.js` | Trial rules, enquiry leads, masking, EcoCash package → number → prompt → poll → activate, tutor signup |
| `models/schoolProfile.js` | + `trialActive`, `trialStartedAt`, `trialEndsAt`, `trialEndedAt` |
| `models/schoolOnlineApplication.js` | + `kind` (application / enquiry), `enquiryType`, `message`, `dedupeKey` |
| `services/schoolNotifications.js` | Trial schools: masked profile views. Enquiries, visits and places become locked leads. |
| `services/schoolApplicationForm.js` | Trial schools: web form applications held. Apply-link visitor masked. |
| `services/chatbotEngine.js` | Trial masking in Who Viewed Me / Enquiries / Applications lists. WhatsApp applications held. Hook for earlier enquiries. |
| `services/metaMenus.js` | Trial line in the school menu, "🔓 Activate Plan" row, 🆕 counts on Enquiries / Applications |
| `services/schoolSearch.js`, `services/groupSmartLink.js` | Tutor sign-up option |
| `routes/schoolApplicationsAdmin.js` | Enquiries, 🧪 Trials page and routes, trial panel |
| `routes/schoolAdmin.js` | Trial tick box in Manual Activation, trial badges |
| `routes/supplierAdmin.js` | Nav "🧪 School Trials", trial-aware School Activity sender |

There are no new packages. `paynow` and `pdfkit` are already used. There are no new keys. Line endings are kept as they were.

## Deploy
```bash
cd /var/www/cripf777
# copy models/, services/, routes/ from the zip over the project
pm2 restart cripfcnt
```

## New template to submit to Meta (Utility, English)
**Name:** `school_enquiry_waiting`
```
New parent enquiry received on ZimQuote.
School: {{1}}
About: {{2}}
Reference: {{3}}
Received: {{4}}
Tap View Enquiry below to read it. This is an automated alert from ZimQuote.
```
**Button:** Quick reply → `View Enquiry`

**Samples:** Flint Hill Junior School · Place enquiry · ENQ-7K2Q4 · 22 Dec 2026, 12:30

Until it's approved, the bot uses your approved `school_new_enquiry` template with a masked number and "reply here to read it". The View Enquiry card then arrives on their next message. `school_new_application` from yesterday works the same way.

Optional `.env`: `ZQ_SCHOOL_ENQ_TEMPLATE=school_enquiry_waiting` (this is the default).

## Test after deploy
1. Admin → 🧪 School Trials → start a 30-day trial for Flint Hill.
2. Click 💬 New Enquiry for Flint Hill. Your staff number gets **View Enquiry**. Tap it to see the masked preview.
3. Tap **Activate & Open**. You get the $100 package card.
4. Tap **Pay with EcoCash** and enter a number. The prompt arrives on that phone.
5. Approve it. You get "Payment confirmed" and the enquiry opens in full. The school drops off the Trials list.

## Update: silent trials with Activate buttons everywhere

### The 🧪 button on Admin → Schools
- **Every school row has a 🧪 Trial button.** One click puts the school on a trial that lasts **until you end it**. The school is not notified.
  - The school becomes listed and searchable.
  - Numbers, enquiries and applications are masked.
  - The school is remembered as it was before the trial (listed or hidden).
- **⏹ End trial** is also silent. The listing goes back to how it was before the trial. Waiting leads are not announced, so the school gets no message.
- **Other ways to end a trial** (on the 🧪 School Trials page and the school's own page): **🎁 Full access** (opens everything with no payment) and **End & hide**.
- **Status filter:** use "🧪 On trial" to list only trial schools.
- A trial can still be given a fixed length (7–90 days) from the Trials page or Manual Activation. The default is "Until I end it".

### How the school finds out, and where it can activate
| Where the school sees masked info | What it gets |
|---|---|
| Profile view alert | Masked number + **🔓 Activate & View** (as a card if they messaged in the last 24h, otherwise the `school_view_activate` button template) |
| Enquiry / application alert | **View Enquiry / View Application** → masked preview → **🔓 Activate & Open** |
| Any alert that had no button | On their next message: "🔓 Parents are looking at your school, N views this week, N waiting" + **Activate Now** (at most once a day, and their message still gets its normal reply) |
| Who Viewed Me / Enquiries / Applications lists | Masked names and numbers + **🔓 Activate Now** |
| School menu | **🔓 Activate Plan** is the first row. The header says "🟢 Listed · 🔒 parents' numbers & messages hidden" (no "trial" wording, no renew date). |
| Settings → Renew Plan, the old Activate buttons, typing *activate* | All go to the same package card → EcoCash |

Every route leads to the same flow: package card ($100, 1 year, what's included) → EcoCash number → prompt on the phone → confirmed → everything opens.

### One more template to submit (Utility, English)
**Name:** `school_view_activate`
```
A parent viewed your school profile on ZimQuote.
School: {{1}}
Parent number: {{2}}
Time: {{3}}
Tap the button below to see the parent's full details. This is an automated activity alert from ZimQuote.
```
**Button:** Quick reply → `Activate & View`

**Samples:** Flint Hill Junior School · 077 *** **67 · 22 Dec, 12:40

Until it's approved, the normal masked `school_profile_view` alert is sent, and the Activate card follows on the school's next message.

Optional `.env`: `ZQ_SCHOOL_VIEW_TEMPLATE=school_view_activate` (this is the default).
