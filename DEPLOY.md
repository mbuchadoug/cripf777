# Fix: "E11000 duplicate key … bikerjobs index: reference_1 dup key: { reference: null }"

## What was wrong
`models/branch.js` on the server contains a copy of the **BikerJob** model, not the
Branch model. So every `Branch.create(...)` saved into the `bikerjobs` collection.
The first one worked (reference = null); every one after that hit the unique
`reference` index and failed.

That breaks anything that creates a business branch:
- Register Tutor / Register Supplier in admin
- New businesses / sellers registering on WhatsApp
- "Add Branch"

It also explains the missing tutor: the Business and UserRole were created, then
the Branch step crashed, so the tutor profile was never saved.

## Files
- `models/branch.js` - the real Branch model again (CRLF kept)
- `scripts/fixBranchModel.mjs` - NEW, one-off repair (dry run by default)

## Steps
```bash
cd /var/www/cripf777
cp models/branch.js models/branch.js.bak-bikerjob     # keep the broken copy, just in case
# upload models/branch.js and scripts/fixBranchModel.mjs from this zip

node scripts/fixBranchModel.mjs                          # 1. dry run - lists branches stuck in bikerjobs
node scripts/fixBranchModel.mjs --apply                  # 2. moves them back to "branches"
node scripts/fixBranchModel.mjs --phone=2637XXXXXXXX     # 3. optional: see what exists for the tutor's number

pm2 restart cripfcnt
```

Then register the tutor again in /zq-admin/suppliers/new-tutor.

## Notes
- Real biker jobs are never touched: the script only moves documents that have a
  `businessId` and no `reference`.
- Moved branches keep the same `_id`, so staff branch links (UserRole.branchId) keep working.
- Step 3 marks businesses "left over from a failed registration". They're harmless;
  delete them in the admin only if you want a clean list.
- After the restart, look for any new E11000 errors: `pm2 logs cripfcnt --lines 100 | grep E11000`
