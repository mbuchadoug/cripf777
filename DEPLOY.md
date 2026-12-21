# ZimQuote - Private tutors boost, tutor enquiries, full reviews

## Files (copy over the server copies in /var/www/cripf777)
models/supplierProfile.js      a tutor that becomes ACTIVE is added to the Private Tutors group automatically
services/groupSmartLink.js     school group links list tutors after the schools (one numbered list);
                               "Private Tutors" list button; default tutor group + auto-sync;
                               group link opens go to your admin alerts (Live Activity + WhatsApp)
services/schoolSearch.js       school search results suggest private tutors (button + share link)
services/tutorSearch.js        tutor enquiries now DELIVER (template when the tutor is outside 24h);
                               enquiry limit 900 characters shown; admin alerted of every enquiry
services/chatbotEngine.js      a parent typing an enquiry is captured FIRST (never taken as a search)
services/reviews.js            reviews always shown in full; 500-character limit shown;
                               too-long comments asked to shorten (not cut)
services/adminActivity.js      longer alert details so full review comments fit

## Restart
pm2 restart cripfcnt --update-env

## Which group is the "Private Tutors" group
1. ZQ_TUTOR_GROUP_SLUG in .env (optional), else
2. a tutor group whose slug/name contains "private tutor", else
3. your oldest tutor group, else
4. it creates one: slug "private-tutors"  (link: wa.me/263771143904?text=ZQ:TGROUP:private-tutors)
All active tutors are synced into it automatically (on activation + every 10 min when lists open).

## New template (Meta → Message templates) - optional but recommended
Category Utility · Name tutor_new_enquiry · Language English (en) · numbered variables · no buttons
Body:
  New parent enquiry received on ZimQuote.

  Tutor: {{1}}
  Parent number: {{2}}
  Message: {{3}}
  Time: {{4}}

  This is an automated activity alert from ZimQuote.
Samples: Mr Moyo Maths · 0772 111 222 · Do you teach O-level maths on Saturdays? · 21 Dec, 11:40
Until it is approved, tutors outside the 24h window get your approved school_new_enquiry
template (shows "School: <Tutor name> (private tutor)") - so enquiries are delivered today.

## Test (from a phone that is not a tutor)
1. Open a school group link → schools, then "Private tutors" with numbers → reply a tutor's number.
2. Tutor profile opens; tutor gets "someone viewed you"; you get the view alert.
3. Tap ✉️ Send Enquiry → type a question → tutor receives it (even if they haven't chatted in days).
4. Search schools → tap 🧑‍🏫 Private Tutors → numbered list → reply a number.
5. ⭐ Reviews on a tutor → long comments show in full; comment prompt shows 500-character limit.
