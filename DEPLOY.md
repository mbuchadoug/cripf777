# ZimQuote: school fee range (fixed - now on the pages you actually use)

## Why the last zip didn't show it
server.js mounts `routes/schoolAdmin.js` BEFORE `routes/supplierAdmin.js`:

    app.use("/zq-admin", schoolAdminRoutes);    // line 589 - wins
    app.use("/zq-admin", supplierAdminRoutes);  // line 590

So every /zq-admin/schools/... page (list, school page, Edit, Fees) comes from `schoolAdmin.js`. The box I put in `supplierAdmin.js` sits on a page that never shows. This zip adds the range to `schoolAdmin.js`.

## Where you set the range (no exact fees needed)
1. **Schools list** (/zq-admin/schools): new **Fees / range** column. Every school without fees has `$ __ to $ __ 💾`. Type and save without leaving the list.
2. **School page**: yellow **Fee range per term** box at the top of the Fees panel.
3. **Edit page**: yellow box above Fee Schedule (the Fee Schedule is now marked optional).
4. **Manage Fees page**: the same box at the top.

Parents see "$100-$500/term (estimate)" on the school card, the fee message and the search list. Exact fees, if any, always show instead. For a school with no exact fees, the range also sets the Budget / Mid / Premium filter, using the middle of the range (under $300 = budget, $300-$800 = mid, over $800 = premium). Leave both boxes blank and save to remove a range.

## Files (all go together)
| File | Server path |
|---|---|
| routes/schoolAdmin.js | /var/www/cripf777/routes/ - the fix |
| models/schoolProfile.js | /var/www/cripf777/models/ - REQUIRED, otherwise the range is not saved |
| services/schoolFAQ.js | /var/www/cripf777/services/ - shows the estimate to parents |
| services/schoolSearch.js | /var/www/cripf777/services/ - search list + earlier number fix |
| routes/supplierAdmin.js | /var/www/cripf777/routes/ - same as the last zip |

Then run `pm2 restart cripfcnt` and refresh the Schools page (Ctrl+F5).
