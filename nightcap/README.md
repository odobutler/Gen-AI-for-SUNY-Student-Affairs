# Nightcap: order drinks from your phone

A mobile web app for bars and night clubs. Guests verify they are 21+, order
from their phone and get an alert when the drink is ready. Bartenders work from
a live order board and must check a physical ID before they hand over any drink.

No dependencies: plain Node.js (18+) on the server and vanilla HTML/JS/CSS in
the browser.

## Run it

```bash
cd nightcap
npm start            # http://localhost:3000
npm test             # 6 tests: age logic + full API flow
```

- **Guest app:** `http://localhost:3000/` (open it on a phone, or use a phone-sized browser window)
- **Bartender board:** `http://localhost:3000/bar`. The PIN is `2121` by default. Set `BAR_PIN` to change it.
- Set `PORT` to change the port.

## How it works

| Step | Guest (phone) | Bar (tablet/screen) |
|---|---|---|
| 1. Age gate | Enters name, date of birth, ID type, last 4 of the ID and confirms it is accurate | |
| 2. Order | Browses the menu by category, adds drinks and pays (demo payment) | A new ticket appears with a chime |
| 3. Making | Status changes to "Being made" | Taps **Start making** |
| 4. **Ready alert** | Full-screen alert, vibration, sound, system notification and the tab title changes | Taps **Mark ready — alert guest** |
| 5. Pickup | Shows the 4-digit pickup code and their ID | Checks the ID against the name and DOB shown, enters the code and ticks the ID-checked box |

Updates arrive live over Server-Sent Events, so nobody has to refresh.

## The 21+ safeguards

1. **Server-side age check.** The date of birth is validated and the age is
   worked out on the server (`lib/age.js`), so a modified client can't skip it.
   Someone who turns 21 today is allowed; someone who turns 21 tomorrow is not.
2. **No retrying with a different birthday.** An underage result, or 5
   invalid attempts, locks that device out of verification for 24 hours.
3. **Sworn statement.** The guest must confirm their details match a government
   photo ID and that lying about their age may be a crime.
4. **ID check at pickup, enforced by the system.** An order can't be marked
   picked up unless the bartender confirms they checked a physical ID **and**
   enters the guest's pickup code. The bar screen shows the name, DOB, age, ID
   type and last 4 to compare against.
5. **Responsible-service limits.** At most 6 drinks per order and 4 of any one
   drink, enforced on the server. Prices always come from the server.

> **Important:** a date of birth typed into a phone is only a claim. The
> physical ID check at pickup (#4) is what actually keeps alcohol away from
> minors. Before using this for real, look at automated ID scanning (for
> example Stripe Identity, Persona, Veriff or a PDF417 barcode scanner at the
> bar) and check your state's liquor-law requirements.

## Before running it at a real venue

- **Payments:** the "Pay" button is simulated. Use Stripe, Square, Apple Pay or Google Pay.
- **Storage:** orders and sessions are kept in memory, so they are lost on restart. Use a database such as Postgres or Redis.
- **Alerts when the phone is locked:** the in-page alert works while the page is
  open. To alert a guest whose phone is locked or who has another app open, add a
  service worker with Web Push, or SMS through a service like Twilio.
- **HTTPS** is required in production. Browsers only allow notifications on secure origins.
- **Staff accounts:** replace the shared PIN with individual logins so each ID check is tied to a named staff member.

## Files

```
nightcap/
├── server.js            HTTP server, REST API, live updates, static files
├── lib/age.js           Date-of-birth parsing and 21+ check
├── lib/menu.js          Drink menu (prices in cents)
├── public/index.html    Guest app (age gate, menu, checkout, order status)
├── public/app.js
├── public/bar.html      Bartender order board and ID-check dialog
├── public/bar.js
├── public/styles.css
└── test/app.test.js
```
