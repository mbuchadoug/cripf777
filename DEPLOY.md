# ZimQuote: school fee range (estimate)

On the school page in admin (Suppliers admin → school → edit form), under the Term fees there is a new box:

**💵 Fee range per term - if you're not sure of the exact fees**: From $ ___ to $ ___

- Type e.g. 100 and 500, or 500 and 1000, then Save. Leave both blank to remove it.
- Parents see **$100-$500/term (estimate)** on the school card, the fee message and the search list, with "please confirm the exact fees with the school".
- Exact fees always win: if the school has Term fees or a fee schedule entered, those show and the range is ignored. To show the range, leave the Term fee boxes blank.
- For a school with no exact fees, the range also sets the Budget / Mid / Premium search filter, using the middle of the range (under $300 = budget, $300-$800 = mid, over $800 = premium).

Nothing else changes.

## Files

| File | Server path |
|---|---|
| models/schoolProfile.js | /var/www/cripf777/models/ (adds feeRangeMin / feeRangeMax) |
| routes/supplierAdmin.js | /var/www/cripf777/routes/ |
| services/schoolFAQ.js | /var/www/cripf777/services/ |
| services/schoolSearch.js | /var/www/cripf777/services/ |

`supplierAdmin.js` and `schoolSearch.js` already include the fixes from `zimquote-school-numbers-trials.zip`. If you haven't deployed that zip yet, deploy it first and then this one on top.

Then run `pm2 restart cripfcnt`.
