# ENKI Route — Delivery Route Navigator & Driver HUD

A free, offline-capable Progressive Web App (PWA) for delivery drivers, built for an Android phone on a dash mount. Load your stops by voice while you load the car, put them in a good order, then drive the route from a big, high-contrast heads-up display.

**Live app:** https://stupendous-kleicha-0e6276.netlify.app/
**Current version:** v1.27

---

## Features

### Drive HUD
- **Giant next-stop display:** house number and street name in very large type, plus apartment/suite, city line, and any note or gate code.
- **Package count and car zones** on every stop: `FRONT`, `BACK L`, `BACK R`, `BACK`, `TRUNK`. A stop with several packages can have each one in a different zone (e.g. 1 FRONT + 2 TRUNK). Tap a zone chip on the HUD to place packages quickly.
- **Up Next card** showing the following stop, with a **Same Street** highlight when it's on the same street as the current one.
- **Progress strip:** compact icons for stop number (📍 3/21), stops left (⚑), packages left (📦) and a live shift timer (🕒).
- **Delivered →** marks the stop done (with vibration) and moves to the next one. To put a delivered stop back, use **Undeliver** on it in the Stops list. **← Previous** steps back.
- **Screen Wake Lock** keeps the screen on while driving ("Awake" indicator in the header).
- **Day / Night theme** toggle.
- When every stop is done: **Save & Start New Shift**, and **Return to Hub ↗** if you saved a return hub.

### Adding stops
- **Voice (hands-free):** tap the mic and keep talking while you load packages. The mic restarts itself through pauses.
  - Say **"next"** (or "next stop") between addresses to chain several in one breath.
  - End an address with a car zone: *"trunk"*, *"front seat"*, *"back left"*, *"behind passenger"*, *"back seat"*, etc.
  - Add a note: *"… note gate code 1234"*.
  - Say **"undo"** / "delete last" to remove the last add, or **"stop listening"** to finish.
  - Tones and vibration confirm each add and undo.
- **Manual:** type an address, or use the keyboard's own mic to dictate.
- **Confirm each address** (optional, in Settings): every new stop opens a popup to check the address, zones, package count and note before it's added.
- **Address check (v1.24):** every new stop is looked up: Photon and Nominatim (free) first, then Google with your own key (see below). A stop is **verified** only when the same house number on the same street comes back (a street-only or range estimate doesn't count). Verified stops get a pin and join Optimize. Others get a light red row and **⚠ Not verified**: tap it to pick Google's suggestion, fix the address, or **📍 Place on Map** (drag the pin to the house). Typing an address shows Google suggestions as you type.
- **Navigation never depends on the lookup:** Maps / Waze / Batch get just the house number and street (no ZIP, unit or coordinates) and find the house themselves.
- **Duplicate detection:** adding an address that's already on the route asks whether it's another package for that stop (+1) instead of a new stop.
- **Route City / ZIP** box (or the GPS button to fill it from your location) so short addresses are found in the right town. Only the city and state are added to addresses (v1.24): the box's ZIP is where you were when it was set, and a wrong ZIP made Google Maps / Waze fail to find a street.
- **Return here:** saves your current spot (e.g. the hub) as the place to navigate back to at the end of the route.
- *Scan* (photo/label OCR) and *Manifest* (paste a list) are turned off for now while they're reworked — see [TODO.md](TODO.md).

### Route order
- Keep your own order, or **drag ⋮⋮** in the Stops list to reorder.
- **Optimize Route:** geocodes every stop (US Census, Photon, Nominatim — all free, no key), gets real driving times from the public OSRM road network, and orders the stops with nearest-neighbour + 2-opt improvement. Stops on the same street are driven in house-number order. If a geocoder only finds the street (not the house), the stop is marked "street only" and placed by its house number between its neighbours instead of being moved out of order. Works offline with straight-line (Haversine) estimates if OSRM can't be reached.
- Before optimizing, it offers to **merge duplicate stops** (packages, zones and notes are combined).
- **Restore Previous Stop Order** undoes an optimize.
- Optimization settings: start with the closest stop, keep same-street stops together, **Tighten Route** (an extra improvement pass), start from GPS or the first stop, and open-ended or loop-back routes.

### Navigation
- **Open Maps / Open Waze:** one tap for turn-by-turn to the current stop (works with Android Picture-in-Picture mini-map). Choose Google Maps or Waze in Settings.
- **Auto-start Google navigation** (Android, optional): skips the preview and starts driving directions right away.
- **Batch Next 10 ↗ / Batch First 10 ↗:** opens up to 10 stops as one chained Google Maps route.

### Stops, map and shift log
- **Stops** tab: full list with package totals, edit (address, zones, package count, note), delete, **Undeliver** a delivered stop, and drag to reorder.
- **Preview** tab: map (Leaflet + OpenStreetMap) with numbered pins for every stop; each pin can open the stop in Maps/Waze or change its status. Stops at the same spot (units in one building, or street-only pins) share one pin labelled with all their numbers (e.g. `4,5` or `7+3`); street-only pins have a dashed yellow outline.
- **New Shift** saves the finished route to the **Log** and clears it; **Reset Shift** clears without saving.
- **Log** tab: one card per shift with date, time window, carrier, area, total time, average time between deliveries, delivered/incomplete counts and packages. **Details** shows each stop with its delivery time and split.

### Settings
- Navigation app (Google Maps / Waze), driving service shown in the header (UPS, Amazon Flex, FedEx, USPS, DHL, Independent/Courier, or none), confirm-each-address, route optimization options, auto-start navigation.
- Optional **Gemini API key** for AI label reading (used by the Scan feature; stored on the phone only).
- **Load Demo Stops** for trying the app (or testing a deploy preview).
- **QR code** to open the app on your phone from a PC.
- **Backup:** **Back Up** downloads your route, shift history and settings as one `.json` file (the Gemini key is never included); **Restore** loads it back. The last backup time is shown.

### Privacy & offline
- No account, no server, no API keys in the code. Everything is saved on the phone (browser localStorage).
- A service worker caches the app so it opens and runs without signal.

---

## Install on Android

1. Open https://stupendous-kleicha-0e6276.netlify.app/ in Chrome on the phone (or open ⚙️ Settings on a PC and scan the QR code).
2. Tap **⋮ → Add to Home screen / Install app**.
3. Allow microphone and location when asked.

---

## Development

Static site: vanilla HTML, CSS and ES modules. No framework, no build step, no npm dependencies.

| File | Purpose |
|---|---|
| `index.html` | App shell: views, modals, settings |
| `app.js` | State, saving/loading, rendering, all UI wiring |
| `address-utils.js` | Address parsing, display formatting, package/zone helpers, Maps/Waze links |
| `optimizer.js` | Geocoding, OSRM distance matrix, route optimization |
| `scanner.js` | Voice loader and (currently hidden) photo OCR scanner |
| `sw.js` | Service worker / offline cache |
| `styles.css`, `manifest.webmanifest`, icons | Look and PWA install |

Hosting is Netlify, linked to this repo: merging into `main` deploys the live site, and every pull request gets its own deploy preview at
`https://deploy-preview-<PR number>--stupendous-kleicha-0e6276.netlify.app` (empty storage — use **Settings → Load Demo Stops**).

**Every change:** branch → commit → push → pull request → test the deploy preview on the phone → merge.

Read [AGENTS.md](AGENTS.md) before changing code. Key rules:
- Every release bumps `CACHE_NAME` in `sw.js` (`enki-route-vN`) and `APP_VERSION` in `app.js` (`'1.N'`).
- New app files go in `APP_SHELL` in `sw.js`.
- Saved data shapes (`routehud_state_v1`, `routehud_logs_v1`) only change with a migration in `loadState()`.
- No API keys in code; the app must keep working offline.

Planned work is tracked in [TODO.md](TODO.md).

## Google Maps key (address check)

The app works without it (free Census check + OpenStreetMap), but some real addresses aren't in the free data. With a key, Google confirms or suggests them.

1. Go to console.cloud.google.com, create a project, and turn on billing. Geocoding/Places "Essentials" calls include a free monthly allowance; set a budget alert.
2. APIs & Services → Library → enable **Places API (New)**.
3. APIs & Services → Credentials → Create credentials → API key. Restrict it:
   - Application restrictions: **Websites** → `https://stupendous-kleicha-0e6276.netlify.app/*` and `https://*--stupendous-kleicha-0e6276.netlify.app/*` (deploy previews).
   - API restrictions: **Places API (New)** only.
4. Optional: APIs & Services → Places API (New) → Quotas → cap requests per day.
5. In the app: Settings → Google Maps API Key → paste → **Test** → **Save Settings**.

The key stays on the phone (not in the code, not in backups).

## Code layout

| File | Job | Rule |
|---|---|---|
| `address-lookup.js` | **Address lookup module**: address in → verified location or "not verified" out. All lookup services (Photon, Nominatim, Google) live here. | Never touches stops or the screen; never throws. |
| `optimizer.js` | **Route optimization module**: stops + settings in → stops in driving order out. | Never looks anything up; stops without a location keep their place. |
| `address-utils.js` | Address text helpers, including the navigation links (`navDestination`). | Navigation text is separate from lookup text. |
| `app.js` | Screens. The "LOOKUP ↔ STOPS" section is the only place lookup results are written onto stops (`applyLookupResult`) and the only way the rest asks where a stop is (`locationOf`). | |
| `tests/*.test.mjs` | Automatic checks (Node's built-in runner, no packages), run on every pull request by `.github/workflows/tests.yml`. | Run locally: `node --test tests/*.test.mjs` |
