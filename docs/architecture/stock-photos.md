# Stock photos for the WhatsApp groups

The owner asked for this on 15 Dec 2026. The shop has two retailer WhatsApp groups. Staff used to
pick each in-stock photo by hand and send it. Now the app picks the photos, prints the details on
them, and sends them: either from a phone in a few taps, or from the office PC by itself.

## Owner decisions (15 Dec 2026)

- **Which photos:** every article colour that has a photo and either has pairs in stock or is on
  order from Relaxo. "On order" means pairs still to come on an open purchase bill (status
  expected / partial, cartons not yet received).
- **The strip on each photo:**
  - article name, colour and MRP;
  - the sizes in stock;
  - the sizes still to come on an open bill (**Arriving: …**).
- **Badges:** a photo with nothing in stock, only pairs on order, gets **ARRIVING SOON**. An extra
  discount (Master → Shop) gets **EXTRA n% OFF**.
- **Tick menu:**
  - Everything;
  - by division;
  - Gents / Ladies (Kids, Baby) × shop type (Shoes, Sandal, Sneaker, Slipper …);
  - discounted articles.
  A photo is sent once even when several ticks match it.
- **Same photos for both groups.**
- **Photos, not a PDF.**
- **Both ways:**
  - from a phone, in parts of 30;
  - from the office PC to the groups: the full list every N days (default 3), new arrivals and
    items back in stock in between, and a "send now" button.

## Pieces

| Piece | What it does |
|---|---|
| `lib/stock-photos/model.ts` | Pure logic: ticks, menu counts, "new or back in stock", the photo layout (`cardLayout`), order. |
| `lib/stock-photos/list.ts` | Builds the list (2 queries in parallel): article rows with a photo and stock or open bill lines, grouped by article name + colour like the shop. |
| `lib/shop/latest-mrp.ts` | The latest-MRP rule, shared with the shop catalogue. |
| `lib/stock-photos/settings.ts` | Office-PC settings in `app_settings`, what is due (`photoDues`), the run for the PC, finishing a run. |
| `app/inventory/photos` + `components/stock-photos/*` | The screen (Inventory → Stock photos). Photos are drawn on a canvas in the browser and shared with `navigator.share`. |
| `app/api/whatsapp/stock-photos` | The office PC: GET a run, POST that it is done (secret token, like the other `/api/whatsapp/*`). |
| `tools/whatsapp-sender/sender.mjs` | Reports its groups with the "connected" status, draws the strip with `sharp`, posts to the groups. |

**Who can use it:**
- Sharing from a phone (`stockphotos.share`): admin, supervisor, accountant, salesman.
- The office-PC settings (`stockphotos.groups`): admin only.

## One layout, two painters

`cardLayout(item)` returns where every box and text goes on a 1080-wide image:
- the photo is fitted onto white;
- a grey strip goes below it;
- the badges go on the photo.

The phone paints it with canvas (`components/stock-photos/draw-card.ts`). The office PC paints the
same layout as SVG over the photo with `sharp`. The API sends the layout with each photo, so the two
cannot drift apart.

The Blob photos are served with `Access-Control-Allow-Origin: *`, so a canvas drawn from them can
still be exported. Photos are `.webp`; both painters send JPEG, because WhatsApp may treat a `.webp`
as a sticker.

## Office PC (no polling)

Settings are kept in `app_settings`, so no migration is needed:

| Key | Holds |
|---|---|
| `stockPhotos.settings` | groups, auto, everyDays, autoPicks, newArrivals, perDay |
| `stockPhotos.request` | a waiting "Send now" (ticks, who) |
| `stockPhotos.runs` | fullAt / newAt: when the last full list / new-arrivals run finished |
| `stockPhotos.snapshot` | what each sent photo showed (sizes in stock, on order, MRPs) |

The outbox call the PC already makes (`GET /api/whatsapp/outbox`) also returns `stockPhotos`: the
run that is due. It adds 3 sub-selects to the same query. The PC looks:
- at start;
- at the start of sending hours;
- at 15:00 (new);
- on every wake email.

It never looks on a timer.

**Order of runs** (`photoDues`):
1. "Send now", if pressed.
2. The full list, once `everyDays` have passed (with one hour of slack).
3. Otherwise, new arrivals, at most every 3 hours.

A run keeps its id until it is finished. The PC can therefore stop part-way (photo limit, end of
sending hours, WhatsApp trouble) and continue later. `state.json` holds `photoRun.done` =
`key@group`.

**New or back in stock** (`isNewOrChanged`) means any of these since the photo was last sent:
- never sent;
- a size came into stock;
- a size newly on order;
- the MRP changed.

A size selling out is not news. When a run finishes, photos that are no longer in stock or on order
are dropped from the snapshot, so they count as new when they come back. The first new-arrivals run
with no snapshot sends nothing and only records what is there, so the groups are not flooded.

**Group ids** come from the PC (`groupFetchAllParticipating`) and are kept in `whatsapp.status.groups`.
The PC sends them only while connected, and again when it is added to or removed from a group.

## Cost per action

| Action | Database | Time |
|---|---|---|
| Open the screen | 2 queries in parallel (+1 for an admin's office-PC panel) | about 1 s warm; Neon wake-up adds ~1.2 s |
| Ticking | none, the list is filtered in the browser | instant |
| Making / sharing a part | none; ~30 KB per photo from Blob, ~80 KB JPEG made on the phone | ~1–3 s per 30 photos |
| PC outbox look | same 1 query as before, plus 3 small sub-selects | — |
| PC run | 3 queries to get it; 3 queries + 1 transaction to finish | — |
| Settings / Send now | 1 transaction + a wake email | — |

Nothing is cached: stock changes all day.

## Needs before it is useful

- **Photos:** only article colours with a photo appear. On 15 Dec 2026 the test database (the old live
  data) had photos for 1 article. The Flite and Sparx catalogue photos
  (`docs/catalog/catalogue-photos-*.json`, the files already in Blob) were linked only on the old
  development database, which has expired. They still need linking on the live database with
  `scripts/catalog/catalogue-photos.ts link`; that needs the owner's go-ahead.
- **Shop types** (Shoes, Sandal, Sneaker, Slipper) come from Master → Shop → Types. Without them,
  the Gents / Ladies ticks are empty. Everything, Division and Discounted still work.
- **Office PC:**
  - `WHATSAPP_SENDER_TOKEN` must be set on the live site;
  - the updated `sender.mjs`, plus `npm install` for `sharp`;
  - the shop number must be a member of both groups.
