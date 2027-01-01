# ZimQuote: register trucks & riders on the web (with photos + WhatsApp buttons)

| File | Change |
|---|---|
| routes/truckAdmin.js | **Register Truck** now takes photos (truck with plate, National ID, extras), "Approve now", "Paid cash", and sends a welcome with the right button. Each owner page gets an **📸 Add photos** box and one-tap WhatsApp buttons (💳 Activate · 📸 Ask for photos · 🚚 My Truck · 👋 Welcome). New **📲 Send sign-up button** box. |
| routes/bikerAdmin.js | **Register Rider** now takes an ID photo and a rider + bike photo (the old "paste a link" fields are still there, folded away). The welcome message has the right button (💳 Activate / 🪪 Verify my ID). Each rider page gets an **📸 Upload** box in the ID check, one-tap WhatsApp buttons, and **Message rider** now also works outside 24 h. New **📲 Send sign-up button** box. |
| services/truckOwners.js | One line: the Activate message sent outside 24 h now has the 💳 Activate button. |

Photos go in the same private places as photos sent on WhatsApp: the trucks folder, and `rider_kyc_files` plus `private/rider-kyc`. Customers never see them.

## 1. Check the server files are the ones this pack was built on
```bash
cd /var/www/cripf777
md5sum routes/truckAdmin.js routes/bikerAdmin.js services/truckOwners.js
```
You should see:
```
9c2bed2d26a8dbb3038067a0c90ada3d  routes/truckAdmin.js
8f47cef4cbc673534ca9a4e084128d89  routes/bikerAdmin.js
cbdb684aa237a7f08acdb03aa4085cf2  services/truckOwners.js
```
If any is different, stop and send me that file.

## 2. Back up
```bash
mkdir -p ~/bak/partner-register && cp routes/truckAdmin.js routes/bikerAdmin.js services/truckOwners.js ~/bak/partner-register/
```

## 3. Deploy
Unzip into `/var/www/cripf777`, keeping the folders. Then check:
```bash
md5sum routes/truckAdmin.js routes/bikerAdmin.js services/truckOwners.js
```
You should see:
```
d0940e8b3e3f7d36fd7b4279c3bb1fc0  routes/truckAdmin.js
7e496078f496c513667bea865dc84c18  routes/bikerAdmin.js
84c6b196f72fe0cae96063363a49f83f  services/truckOwners.js
```
```bash
pm2 restart cripfcnt && pm2 logs cripfcnt --lines 30
```

## 4. Test (use your own second number)
1. **Register a truck:** Admin → Trucks → ➕ Register Truck. Fill in the details and pick 2 photos + an ID photo. The owner page should show the photos and the status "⏳ To approve". The number gets "Welcome to ZimQuote Trucks" with 💳 Activate; tap it and the plan card opens.
2. **Register a rider:** Admin → Riders → ➕ Register Rider with both photos. The ID check shows both photos ("🪪 ID to check"). The number gets the welcome with 💳 Activate.
3. **Add photos later:** on an owner or rider page, use 📸 Add photos / Upload. After both the ID and the truck/bike photo are in, the ID check is ready to approve.
4. **Buttons:** on a page, tap 💳 Activate / pay button. It arrives with the button even if that number hasn't messaged the bot for a day.

## Undo
```bash
cp ~/bak/partner-register/truckAdmin.js ~/bak/partner-register/bikerAdmin.js routes/ && cp ~/bak/partner-register/truckOwners.js services/ && pm2 restart cripfcnt
```
