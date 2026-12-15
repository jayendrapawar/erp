# WhatsApp sender (office PC)

Sends the shopkeeper's WhatsApp receipt when a salesman records money with **Collect**, and a
correction when the office marks it **Not handed over**. It sends from the shop's own WhatsApp
as a *linked device*, the way the old ERP sends bills.

It also sends **bills** (from 14 Dec 2026). In Biller → Receipts, tick the bills, tap
**WhatsApp**, then **Send from office WhatsApp**. Each bill goes to its party as a PDF with a short
text. This button only appears once this program is set up for the live app. The database needs
migration 0041 first. Copy the new `sender.mjs` to this PC, then restart the program.

It also posts **stock photos** to the retailers' WhatsApp groups (from 15 Dec 2026). An admin sets
this up in the app under **Inventory → Stock photos → Office PC → WhatsApp groups**:

- which groups get the photos;
- the full list every few days;
- new arrivals and items back in stock in between;
- the most photos a day.

Each photo gets a strip with the article, colour, MRP, sizes in stock and sizes arriving. This
program draws the strip itself. After copying the new `sender.mjs` to this PC, run
`npm install` once (it adds `sharp`, which draws the photos), then restart the program.

The app only puts the messages in a queue. This program picks them up and sends them. It must be
running on this PC for receipts to go out. While it's off, asleep or without internet, receipts
wait in the queue and go out once it's back. Messages older than 30 days are not sent.

Everything you might change is in the app, under **Master → Settings**:

- **Test or parties:** whether receipts go to the shop's own WhatsApp or to the party's mobile.
- **Sending hours and daily limit.**
- **The Gmail** this program watches. It is the same Gmail that emails bills.
- **Link WhatsApp / Link again:** the QR to scan appears right there in Settings.

## How it behaves

- **When it checks:** a short "wake" email arrives in the shop's Gmail within seconds of each
  Collect, and also after each change in Settings. The program checks when that email arrives,
  when it starts, and when sending hours begin. It never checks the app on a timer, so the
  database can sleep (Neon Free plan). Only while Gmail can't be reached does it check once an
  hour, during sending hours.
- **Pace:** one message every 20–40 seconds, only inside the sending hours (default 9:00–21:00 India
  time), up to the daily limit (default 300). Receipts saved outside those hours go out when
  sending hours begin.
- **No repeats:** `sent.json` records every message already sent.
- **Stock photos:** they go out beside the receipts, so receipts never wait behind photos.
  - **When it looks:** when the program starts, when sending hours begin, at 15:00, and on each
    wake email.
  - **Pace:** one photo every 4–8 seconds per group (the next photo is drawn during the pause), up
    to the photos-a-day limit (set in the app; each group counts). Automatic lists go only inside
    the sending hours; a **Send now** from the app goes at any time.
  - **Carrying on:** if the limit, the end of the day or a WhatsApp problem stops a list part-way, it
    continues at the next look. `state.json` remembers each photo and group already done.
  - **Groups:** the shop number must be a member of the groups. If it can't post in a group, that
    group is skipped and the log says why.
- **Status in the app:**
  - Payments → Collections shows *WhatsApp: Sent / Waiting for the office PC / Not sent*. When
    a message is *Not sent*, the office can press **Resend WhatsApp**.
  - Master → Settings shows the linked number, how many receipts are waiting, and the last one
    sent.

## Linking WhatsApp (and linking again)

1. In the app, open **Master → Settings → Link WhatsApp**. If WhatsApp is already linked, the
   button is **Link again**.
2. Within a few seconds this PC logs out of WhatsApp and a QR appears in Settings. The same QR
   is in `qr.png` in this folder.
3. On the shop phone, open WhatsApp → **Linked devices** → **Link a device**, and scan it.
   Settings then shows **Linked**.

The QR is shown for 3 minutes. If nobody scans it, press the button again. Use this after
WhatsApp logs the PC out (it was removed from Linked devices, or the phone was offline for about
14 days), or to switch to another number.

## First setup

1. Install Node.js 20 or newer.
2. In this folder, run `npm install`.
3. Create a file called `.env` in this folder. Never share or commit it.

   ```
   APP_URL=https://shayona-footwear.vercel.app
   SENDER_TOKEN=<the same value as WHATSAPP_SENDER_TOKEN in the app>
   # Only until the app has the Gmail (Master → Settings):
   # GMAIL_USER=...   GMAIL_APP_PASSWORD=...
   ```

4. Run `npm start`. A QR code appears here, in `qr.png` and in Master → Settings. Scan it as in
   step 3 above. The window then shows `WhatsApp connected as +91…`.
5. Start it with Windows (15 Dec 2026): put a shortcut to `start-sender.cmd` in the Startup folder
   (Win+R → `shell:startup` → right-click → New → Shortcut → this folder's `start-sender.cmd`; in its
   Properties set Run: Minimized). It then opens minimized whenever you sign in. `start-sender.cmd`
   starts the sender again 30 s after a crash, and stops when another copy is already running, so it
   never sends twice. (The old hidden scheduled task, install-startup.ps1, was removed: Windows
   Defender flags hidden start-up tasks.)

## Everyday

- **Log:** `sender.log` in this folder shows what went out and any problems.
- **Stop it:** close the "Shayona WhatsApp sender" window (or Task Manager → end the `node.exe`
  running `sender.mjs`). **Stop it starting with Windows:** delete the shortcut from `shell:startup`.
- **Laptop asleep or off:** nothing is sent meanwhile; everything waits (up to 30 days) and goes out
  when it is back, in sending hours.
- **Its own files (never commit them):**
  - `state.json`: settings from the app, including the Gmail password.
  - `auth/`: the WhatsApp login.
  - `sent.json`: what has already been sent.
  - `state.json` also holds the stock-photo list in progress and today's photo count.

## Risk

This is not WhatsApp's official business API. WhatsApp can ban a number it thinks is sending
spam. To keep the risk low, the sender sends only receipts to parties in the master list, spaces
the messages out, sends only during the day, and never sends promotions to people who did not ask
for them. Stock photos go only to the shop's own retailer groups, a few seconds apart, and within the
daily limit. Keep that limit modest (the default is 800), and send new arrivals in between rather
than the full list every day.
