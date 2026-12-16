# Publications / Research subsystem - integration (cripfcnt.com)

Everything here is **additive**. It adds new files, two router mounts, and one
`if` branch in the Stripe webhook. It does **not** touch SCOI, subscriptions,
grocery, founders, 8QT, or any payment flow that already works.

New Stripe metadata type: **`publication_purchase`** (nothing else uses it).
New collections: **`publications`**, **`publication_purchases`** (brand new).

---

## 1. Copy these files into your project (same folders as SCOI)

```
models/publication.js
models/publicationPurchase.js
utils/publicationCompleteHtml.js
utils/publicationImportNormalizer.js
utils/generatePublicationPdf.js
routes/publications.js
routes/admin_publications.js
```

They reuse your existing deps only: `express`, `mongoose`, `stripe`, `multer`,
`puppeteer`, and your `middleware/authGuard.js` (`ensureAuth`). No new npm
installs.

---

## 2. server.js - add 2 imports (near your other route imports, ~line 101)

```js
import publicationsRoutes from "./routes/publications.js";
import adminPublicationsRoutes from "./routes/admin_publications.js";
```

## 3. server.js - add 2 mounts (AFTER passport/session + body parsers; put them
right next to `app.use(foundersRoutes)`)

```js
app.use(publicationsRoutes);       // /research, /research/:slug, checkout, read, download, /api/research/featured
app.use(adminPublicationsRoutes);  // /admin/publications ...
```

> Order note: these must come **after** `app.use(passport.session())` (so
> `req.user` exists) and after the JSON/urlencoded body parsers (so the price
> form posts). Mounting beside `foundersRoutes` satisfies both. They define
> their own full paths, so a root mount (no prefix) is correct - the same
> pattern as `app.use(foundersRoutes)`.

---

## 4. routes/stripe_webhook.js - add ONE branch

At the top, add the import:

```js
import { recordPublicationPurchase } from "./publications.js";
```

Inside `if (event.type === "checkout.session.completed") { ... }`, next to your
other `meta.type` branches, add:

```js
    // 9️⃣ PUBLICATION / RESEARCH PURCHASE ($9.99 default)
    if (meta.type === "publication_purchase") {
      try {
        await recordPublicationPurchase(session);   // idempotent; also auto-generates the PDF
      } catch (err) {
        console.error("[publication webhook]", err.message);
      }
    }
```

That's the whole webhook change. (Even without it, purchases still complete:
the `/research/:slug/read` page verifies the Stripe session server-side as a
fallback - exactly like your SCOI success page. The webhook just makes it
instant and generates the PDF ahead of time.)

---

## 5. Make sure the PDF output folder is served

Your app already serves `public/` statically and `/docs`. The generator writes
to `public/docs/publications/…` and links as `/docs/publications/…`, which your
existing static mounts already cover. Nothing to add. (The folder is created
automatically on first PDF.)

---

## 6. Admin access

Admin pages are gated by `ensureAdmin`: a signed-in user whose email is in
`ADMIN_EMAILS` (comma-separated, same env you already use), or whose user has
`isAdmin === true` / `role === "admin"`. No new env needed if `ADMIN_EMAILS` is
already set.

---

## 7. (Optional) feature the latest research on your homepage

A JSON feed is ready at **`GET /api/research/featured?limit=6`**. Drop this into
your homepage template to show preview cards that link to the paywall:

```html
<section id="latest-research" style="max-width:1040px;margin:40px auto;padding:0 20px">
  <h2 style="font-family:Georgia,serif;color:#0F1C2E">Latest Research</h2>
  <div id="research-cards" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px"></div>
</section>
<script>
fetch('/api/research/featured?limit=6').then(r=>r.json()).then(items=>{
  document.getElementById('research-cards').innerHTML = items.map(p=>`
    <a href="${p.url}" style="text-decoration:none;color:inherit;border:1px solid #E8E6E0;border-radius:14px;overflow:hidden;display:block;background:#fff">
      <div style="background:linear-gradient(140deg,#0F1C2E,#1E3A5F);color:#fff;padding:18px">
        <div style="font-size:.62rem;letter-spacing:.12em;text-transform:uppercase;color:#C9A961">${p.series||'CRIPFCnt Research'}</div>
        <div style="font-family:Georgia,serif;font-size:1.15rem;margin-top:6px">${p.title}</div>
      </div>
      <div style="padding:14px 16px">
        <div style="font-size:.85rem;color:#374151;line-height:1.5;max-height:5.4em;overflow:hidden">${p.abstract||''}</div>
        <div style="margin-top:12px;font-weight:700;color:#0F1C2E">${p.priceDisplay} · Read preview →</div>
      </div>
    </a>`).join('');
});
</script>
```

(If `#latest-research` shows nothing, you simply have no **published**
publications yet - drafts don't appear publicly.)


---

## 8. What's new in this version (flexible templates)

- **Prices read from anywhere.** The importer now reads `pricing.launch` /
  `launch_price` / `individual` / `standard_price`, `suggested_price_usd`,
  `metadata.price`, or explicit cents. The launch / lowest single-reader tier
  wins and the full tier table is preserved on the publication. Default stays
  $9.99 only when no price is found. The admin import screen shows the detected
  price, and you can always override it in the form or on the list.
- **AI source channel, highlighted.** `assessment_channel` (e.g. "Google AI",
  "ChatGPT") or `research_contributors` is captured as `sourceChannel` and shown
  as an **"Assessed by …"** gold badge on the cover, the preview, the listing
  cards, the homepage card and the PDF. (Future: filter/choose by channel - the
  field is stored, so a `?channel=ChatGPT` filter is a small add.)
- **Default preview.** Upload a full report with **no preview file** and the
  system builds one automatically: cover + "Assessed by" badge + headline +
  abstract + keywords + a locked **"What's inside the full report"** contents
  list (from `table_of_contents`, `sections`, or the report's analytical
  blocks) + the access notice. If a report embeds a `public_preview` block, that
  content is used for the preview. Supplying a preview file still overrides.
- **New shapes supported.** Reports with no `sections[]` (scoreboard / executive
  summary / methodology objects) render as professional tables automatically.
  Metadata wrapped in `publication{}` / `public_preview{}` is read correctly.


---

## 9. Catalog sequence numbers (unique, ordered - no repeats)

Publications are numbered with a single running catalog number, in upload order
(oldest = No. 01), so repeated module numbers (several "Study Textbook No. 06")
no longer collide.

- New field `seq` on the Publication model, back-filled automatically by
  `Publication.ensureSeq()` - called on the `/research` listing, the featured
  API, and the admin list. **No migration step**: the first time any of those
  loads after you deploy, every published publication gets numbered by
  `createdAt` order, continuing after the current highest number. A publication
  gets its number the moment it is **published**.
- The displayed series label is rewritten for the number only: an existing
  "No. NN" in the series is replaced with the catalog number (so the theme name
  is kept), and a series with no number gets " · No. NN" appended. The stored
  `series` text is never changed - this is display-only.
- `/research`, the featured feed and the admin list are ordered by `seq`
  ascending (reading order, No. 01 first).
- To renumber everything from scratch (e.g. after deleting some), clear the
  field once in Mongo and let it rebuild: `db.publications.updateMany({}, { $unset: { seq: "" } })`
  then load `/admin/publications`. To pin a specific publication to a specific
  number, set its `seq` directly in Mongo; `ensureSeq()` only fills blanks and
  always continues above the current maximum, so it won't overwrite yours.

Changed files: `models/publication.js`, `routes/publications.js`,
`routes/admin_publications.js`, `utils/publicationCompleteHtml.js`.
`server.js` and `views/website/index.hbs` are unchanged (the homepage cards
don't show the series line, so nothing repeats there).
