# ZimQuote Trucks - truck / van hire + truck owner listings

## What it does
**Customers** - ⚡ Book a Service → **🚚 Truck / Van Hire** (or type *need a truck*, *truck hire*, *trucks*, *move house*, *tipper*):
1. Tap the size (van / bakkie, 1.5-3 ton, 4-8 ton, 10-15 ton, 30 ton / flatbed, tipper, lowbed, refrigerated, not sure) or type it ("5 ton").
2. From where to where (or just the area, for hire by the day).
3. Load and when.
4. Optional photos of the load or site, same as other bookings.

You price it (WhatsApp `price XXXX 120` or the Jobs Desk), they pay ZimQuote by EcoCash / card, you assign a truck (optional - pick a listed truck or type any driver's name and number) and set their payout. Then the usual flow: done → rating.

**Truck owners** - ⚡ Book a Service → **🚚 List My Truck**, or List My Business → **🚚 Truck / Van Owner**, or type *list my truck*:
1. Full name as on the ID.
2. Town.
3. Truck size.
4. Number plate + make.
5. 📸 Photo of the truck with the plate.
6. 🪪 Photo of the National ID (photo or PDF).

→ you get an alert with a link and the photos. They pay $10/month or $100/year by EcoCash; they are prompted right after the photos. You approve in **Admin → 🚚 Trucks**. Only **approved + paid** trucks appear in "Assign a partner" on truck bookings (same size first). The owner types *my truck* for their status and can pay, renew or resend photos.

## Admin
- **🚚 Trucks** (new, in the left menu under Jobs Desk). List with filters (to approve, approved + paid, unpaid, size), search by name / phone / plate.
- **Truck page**: photos and ID (private), ✅ approve / ⚠️ reject with a reason / ⛔ suspend, record a cash payment (+1 month / +1 year), send the pay card, message the owner, edit details, see their jobs.
- **✅ Jobs Desk**: truck bookings sit with the others (filter "Truck / Van Hire"). New truck booking: Jobs Desk → New Request → Truck / Van Hire (with size).
- You are alerted on WhatsApp for:
  - new truck requests
  - customer photos
  - owner sign-ups to approve, with the photos
  - owner payments
  - jobs done

## Files
| File | Server path | |
|---|---|---|
| services/truckOwners.js | /var/www/cripf777/services/ | NEW |
| services/truckTypes.js | /var/www/cripf777/services/ | NEW |
| models/truckOwner.js | /var/www/cripf777/models/ | NEW |
| routes/truckAdmin.js | /var/www/cripf777/routes/ | NEW |
| services/assuredDesk.js | /var/www/cripf777/services/ | truck bookings, photo hand-off |
| models/assuredJob.js | /var/www/cripf777/models/ | REQUIRED - adds "truck" + vehicle |
| routes/assuredAdmin.js | /var/www/cripf777/routes/ | truck size on New Request, truck partners |
| routes/supplierAdmin.js | /var/www/cripf777/routes/ | 🚚 Trucks menu link + routes |
| services/chatbotEngine.js | /var/www/cripf777/services/ | truck hook (before Book a Service) |
| services/metaMenus.js | /var/www/cripf777/services/ | "Biker · Truck · Plumber…" text |
| services/supplierRegistration.js | /var/www/cripf777/services/ | 🚚 Truck / Van Owner in List on ZimQuote |

`supplierAdmin.js`, `chatbotEngine.js` and `metaMenus.js` already include all the earlier fixes (school numbers, trials, fee range).

Owner photos reach the bot through the same photo hook as Book a Service (`routes/meta_webhook.js` with `tryAssuredMedia`, from the trials zip). Nothing in the webhook changes. Photos are saved privately in `/var/www/cripf777/private/trucks`.

Then run `pm2 restart cripfcnt`.

## Optional .env
```
ZQ_TRUCK_MONTHLY=10        # default 10
ZQ_TRUCK_ANNUAL=100        # default 100
ZQ_TRUCK_FILES_DIR=...     # default <app>/private/trucks
```
No new WhatsApp templates. Outside the 24h window, owners and customers get the existing `zq_ride_update` one-liner.

## Check after deploy
1. On WhatsApp: menu → ⚡ Book a Service → 🚚 Truck / Van Hire → book one. It appears on the Jobs Desk.
2. From another phone: ⚡ Book a Service → 🚚 List My Truck → finish with 2 photos. It appears in Admin → 🚚 Trucks → To approve.
3. Approve it, then Record payment (cash). Open the truck booking → Assign: the truck is in the list.
