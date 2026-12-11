# ZimQuote - Reviews (sellers, service providers, tutors, bikers, schools)

## Files - copy over the server copies in /var/www/cripf777
NEW  models/review.js                 one review per person per profile (+ one per order / biker job)
NEW  models/reviewStat.js             keeps each profile's old star average so nothing is lost
NEW  services/reviews.js              WhatsApp review flow, rating maths, owner + admin alerts
NEW  routes/reviewsAdmin.js           /zq-admin/reviews - list, filter, hide (reverse), restore, delete
     services/chatbotEngine.js        reviews handled first (never mistaken for a search / city / menu number);
                                      order ratings saved as reviews; "My Reviews" shows the real reviews
     services/sellerChat.js           menu row renamed "⭐ Reviews & rating" (was a dead-end stub)
     services/tutorSearch.js          ⭐ Reviews under the tutor profile
     services/bikerDispatch.js        ⭐ Reviews on the rider profile; delivery ratings + notes saved as reviews
     services/schoolFAQ.js            school smart-link profile: rating line + ⭐ Reviews
     services/schoolSearch.js         school search result: ⭐ Reviews
     services/adminActivity.js        new "⭐ Reviews" alert type with a "🚫 Hide review" button
     models/adminAlertPref.js         review alerts on/off
     models/searchCommandLog.js       "review" flow
     routes/supplierAdmin.js          ⭐ Reviews in the menu, on each supplier page, Search Logs filter
     routes/adminActivityAdmin.js     review colour on the Live Activity feed
     routes/schoolAdmin.js            ⭐ Parent Reviews panel + review link on each school page
     routes/supplierSmartLinkAdmin.js ⭐ Review Link card on the seller Smart Link page

No server.js change. No migration: existing star ratings are kept as a baseline the first
time a profile gets a written review.

## Restart
pm2 restart cripfcnt --update-env

## .env (optional)
ZQ_ADMIN_ALERT_TEMPLATE=zq_admin_activity      # once Meta approves your admin template
ZQ_REVIEW_TEMPLATE=zq_new_review              # once Meta approves the owner template below

## Owner template (Meta → Message templates → Create)
Category: Utility · Name: zq_new_review · Language: English (en) · Numbered variables · No header, no buttons
Body:
  New review for {{1}} on ZimQuote.

  Rating: {{2}}
  Comment: {{3}}

  Your overall rating is now {{4}}.

  Reply REVIEWS to see all your reviews. This is an automated account notice from ZimQuote.
Samples: {{1}} Mama Bakers · {{2}} 4/5 · {{3}} Fresh bread and friendly staff · {{4}} 4.3/5 from 12 ratings

Until it is approved, owners who messaged the bot in the last 24h get the full alert with buttons;
others get a plain text attempt.

## Test after deploy (from a phone that is NOT the seller's)
1. Open a seller smart link → menu → ⭐ Reviews & rating → tap ⭐⭐⭐⭐⭐ → type a comment.
2. Seller's phone gets "New review…"; your admin phones get "⭐ 5/5 for …" with 🚫 Hide review.
3. Tap 🚫 Hide review → the rating drops back; /zq-admin/reviews shows it as hidden → ↩️ Restore.
4. Tutor profile, rider profile and school link each show ⭐ Reviews.
5. Seller types "reviews" → sees their reviews + review link.
6. Send yourself the review link from a supplier's Smart Link page and open it.
