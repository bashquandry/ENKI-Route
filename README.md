# ENKI Route — Delivery Route Navigator & Driver HUD

A free, offline-capable Progressive Web App (PWA) for delivery drivers, built for an Android phone on a dash mount. Load your stops by voice while you load the car, put them in a good order, then drive the route from a big, high-contrast heads-up display.

**Live app:** https://stupendous-kleicha-0e6276.netlify.app/
**Current version:** v1.30

---

## Features

### Drive HUD
- **Giant next-stop display:** house number and street name in very large type, plus apartment/suite, city line, and any note or gate code.
- **Package count and car zones** on every stop: `FRONT`, `BACK L`, `BACK R`, `BACK`, `TRUNK`. A stop with several packages can have each one in a different zone (e.g. 1 FRONT + 2 TRUNK). Tap a zone chip on the HUD to place packages quickly.
- **Up Next card** showing the following stop, with a **Same Street** highlight when it's on the same street as the current one.
- **Progress strip:** compact icons for stop number (📍 3/21), stops left (⚑), packages left (📦) and a live shift timer (🕒).
- **Delivered →** marks the stop done (with vibration) and moves to the next one. Delivered it by mistake, or need to go back? Tap the stop in the Stops list (or **Show in Drive** on its map pin): it opens in the Drive view with **↩ Undeliver** where **Delivered →** normally is. One tap puts it back as your current stop, ready for **Open Maps**.
- **← Previous · Skip →** move to the previous / next stop still to deliver, in route order, without delivering or changing anything (they stop at the first and last stop). Handy for going down the list setting car zones. The progress strip at the top (stop number, stops and packages left, shift time) stays in view while you scroll.
- **Screen Wake Lock** keeps the screen on while driving. The screen icon in the header is teal when the screen is kept on, grey when the phone refused (e.g. Battery Saver); tap it to ask again.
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
- **Unit (v1.29):** every stop has its own **Unit** box (Apt, Ste, Space, Box, PO Box…). Spoken units are split out automatically: the end of the address is the unit when it starts with a unit word and either follows a street ending ("1279 Happy Dr Apt Rear") or has a number or single letter ("8117 N Sunset Ridge Space 12"); anything else stays in the address and you fix it in the confirm popup. A unit typed into the address box is moved to the Unit box. The unit is shown on Drive, the Stops list, map pins and the Log, and used by the duplicate check, but it's never sent to Maps, Waze or the address lookups.
- **Confirm each address** (optional, in Settings): every new stop opens a popup to check the address, zones, package count and note before it's added.
- **Address check (v1.24):** every new stop is looked up: Photon and Nominatim (free) first, then Google with your own key (see below). A stop is **verified** only when the same house number on the same street comes back (a street-only or range estimate doesn't count). Verified stops get a pin and join Optimize. Others get a light red row and **⚠ Not verified**: tap it to pick Google's suggestion, fix the address, or **📍 Place on Map** (drag the pin to the house; shown only for stops that aren't verified). Typing an address shows Google suggestions as you type. Each Google request has a 4-second limit: if Google doesn't answer in time the stop is marked not verified and you can fix or place it yourself. Address checks run one at a time (Optimize waits for a check that's already running), so no stop is looked up twice.
- **Navigation never depends on the lookup:** Maps / Waze / Batch get just the house number and street (no ZIP, unit or coordinates) and find the house themselves.
- **Duplicate detection:** adding an address (with the same unit) that's already on the route asks whether it's another package for that stop (+1) instead of a new stop. "Apt B" and "Apartment B" count as the same unit; "Apt B" and "Apt C" don't.
- **Route City / ZIP** box (or the GPS button to fill it from your location) so short addresses are found in the right town. Only the city and state are added to addresses (v1.24): the box's ZIP is where you were when it was set, and a wrong ZIP made Google Maps / Waze fail to find a street. Changing the Route City (typed or GPS) to a different town re-checks every stop that isn't delivered, except stops you placed on the map or picked from Google's suggestions; changing only the ZIP does nothing.
- **📌 Return-here pin** (next to the GPS button): tap to pin your current spot (e.g. the hub) as the place to navigate back to at the end of the route; tap again to clear it.
- **Manifest:** paste addresses (one per line) or upload a `.txt` / `.csv` file. Addresses only: car zones and notes are added afterwards. A CSV needs a header row; only `address` is required (`unit`, `city`, `state`, `zip` optional; city/state/zip aren't used). Each row is one package, so an address listed twice becomes one stop with 2 packages. Lines without a house number are skipped and listed. Every stop then goes through the same address check as one added by voice.
- *Scan* (photo/label OCR) is turned off for now while it's reworked — see [TODO.md](TODO.md).

### Route order
- Keep your own order, or **drag ⋮⋮** in the Stops list to reorder.
- **Optimize Route:** first checks any stops not checked yet (see *Address check* above), then orders the **verified** stops using real driving times from the public OSRM road network (nearest-neighbour + 2-opt improvement). Stops on the same street are driven in house-number order. **Not verified** stops are never moved: they keep their place in the list until you fix or place them. Works offline with straight-line (Haversine) estimates if OSRM can't be reached.
- Before optimizing, it offers to **merge duplicate stops** (packages, zones and notes are combined).
- Optimization settings: start with the closest stop, keep same-street stops together, **Tighten Route** (an extra improvement pass), start from GPS or the first stop, open-ended or loop-back routes, and the **Address Search Range** (miles, default 40): an address found farther than this from you (or the Route City) counts as the wrong town. Changing the range re-checks ⚠ stops.

### Navigation
- **Open Maps / Open Waze:** one tap for turn-by-turn to the current stop (works with Android Picture-in-Picture mini-map). Choose Google Maps or Waze in Settings.
- **Auto-start Google navigation** (Android, optional): skips the preview and starts driving directions right away.
- **Batch First 10 ↗** (Stops screen): opens up to 10 stops as one chained Google Maps route.

### Stops, map and shift log
- **Stops** tab: full list headed by stops and packages left / total (e.g. ⚑ 6/7 · 📦 9/10, same icons as the Drive strip), edit (address, unit, zones, package count, note), delete, and drag to reorder. Delivered stops show ✓; tapping one opens it in the Drive view, where **↩ Undeliver** puts it back on the route (a tap on its own never changes it).
- **Preview** tab: map (Leaflet + OpenStreetMap) with numbered pins for every verified stop; each pin can show the stop in Drive or open it in Maps/Waze. Stops at the same spot (e.g. units in one building) share one pin labelled with all their numbers (e.g. `4,5` or `7+3`). The map is a picture of the Stops list: reorder the list or Optimize and the map follows. It keeps your zoom while you're on it and fits all pins when you open it. **📍 Place on Map** (from a not-verified stop) shows a draggable pin here.
- **New Shift** saves the finished route to the **Log** and clears it; **Reset Shift** clears without saving.
- **Log** tab: one card per shift with date, time window, carrier, area, total time, average time between deliveries, delivered/incomplete counts and packages. **Details** shows each stop with its delivery time and split. The Log is built only when you open its tab.

### Settings
- Navigation app (Google Maps / Waze), driving service shown in the header as a short code (UPS, Amazon Flex = AMZF, Amazon = AMZ, FedEx = FED, USPS, DHL, Independent = IND, or None), confirm-each-address, route optimization options, auto-start navigation.
- **API keys** (Google Maps, Gemini) are on their own **Advanced** screen (link at the bottom of Settings). Settings shows one status line per key that is set (✓ working / ✗ not working / couldn't check), checked when the app opens and when a key is saved. Keys stay on the phone only.
- **Load Demo Stops** for trying the app (or testing a deploy preview).
- **QR code** to open the app on your phone from a PC.
- **Backup:** **Back Up** downloads your route, shift history and settings as one `.json` file (the Gemini and Google keys are never included); **Restore** loads it back. The last backup time is shown.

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

Static site: vanilla HTML, CSS and ES modules. No framework, no build step, no npm dependencies. The file-by-file layout is under [Code layout](#code-layout) below.

Hosting is Netlify, linked to this repo: merging into `main` deploys the live site, and every pull request gets its own deploy preview at
`https://deploy-preview-<PR number>--stupendous-kleicha-0e6276.netlify.app` (empty storage — use **Settings → Load Demo Stops**).

**Every change:** branch → commit → push → pull request → test the deploy preview on the phone → merge.

Read [AGENTS.md](AGENTS.md) before changing code. Key rules:
- Every release bumps `CACHE_NAME` in `sw.js` (`enki-route-vN`) and `APP_VERSION` in `app.js` (`'1.N'`).
- New app files go in `APP_SHELL` in `sw.js`.
- Saved data shapes (`routehud_state_v1`, `routehud_logs_v1`; last-backup time in `routehud_backup_meta_v1`) only change with a migration in `loadState()`.
- No API keys in code; the app must keep working offline.

Planned work is tracked in [TODO.md](TODO.md).

## Google Maps key (address check)

The app works without it (free Photon + Nominatim lookups, both OpenStreetMap data), but some real addresses aren't in the free data. With a key, Google confirms or suggests them.

1. Go to console.cloud.google.com, create a project, and turn on billing. Geocoding/Places "Essentials" calls include a free monthly allowance; set a budget alert.
2. APIs & Services → Library → enable **Places API (New)**.
3. APIs & Services → Credentials → Create credentials → API key. Restrict it:
   - Application restrictions: **Websites** → `https://stupendous-kleicha-0e6276.netlify.app/*` and `https://*--stupendous-kleicha-0e6276.netlify.app/*` (deploy previews).
   - API restrictions: **Places API (New)** only.
4. Optional: APIs & Services → Places API (New) → Quotas → cap requests per day.
5. In the app: Settings → **Advanced** → Google Maps API Key → paste → **Save Keys**. Settings then shows whether the key works.

The key stays on the phone (not in the code, not in backups).

## Code layout

| File | Job | Rule |
|---|---|---|
| `index.html` | App shell: the four views (Drive, Stops, Preview, Log), the popups and Settings. Loads Leaflet from unpkg and `app.js` as a module. | |
| `app.js` | State, the `SETTINGS` table (every setting's default, allowed values and form field), saving/loading (`loadState` / `saveState` / `saveLogs`), all four screens, popups, drag-to-reorder, map, backup/restore and event wiring. The "LOOKUP ↔ STOPS" section is the only place lookup results are written onto stops (`applyLookupResult`) and the only way the rest asks where a stop is (`locationOf`). | Holds `APP_VERSION`. |
| `common.js` | Small helpers shared by the modules below: distance (`haversineKm`), `fetchWithTimeout`, the US state list. | Plain functions and data only. |
| `address-lookup.js` | **Address lookup module**: address in → verified location or "not verified" out. All lookup services (Photon, Nominatim, Google Places API (New)) live here, plus GPS position, Route City detection (`getCurrentGPSPosition`, `detectArea`) and the lookup range (`setLookupRangeMiles`). | Never touches stops or the screen; never throws from a lookup. |
| `optimizer.js` | **Route optimization module**: stops + settings + `locationOf` in → stops in driving order out. OSRM road times, Haversine fallback. | Never looks anything up; never changes stop objects; stops without a location keep their place. |
| `address-utils.js` | Address text helpers: voice/typed line parsing (car zones, notes), the one unit-word list and `splitUnit`, HUD display parts (`stopDisplay`), duplicate detection, per-package car zones (`pkgZones` helpers), navigation links (`navDestination`), and the manifest/OCR text parsers. | Navigation text is separate from lookup text. Change package counts only through its helpers. |
| `scanner.js` | Hands-free voice loader (`VoiceStopLoader`) and feedback tones (in use), and the photo OCR / Gemini scanner (Scan tab, turned off). | |
| `sw.js` | Service worker: caches `APP_SHELL` for offline use; lookup, routing and map-tile services are never cached. | Holds `CACHE_NAME`; new app files go in `APP_SHELL`. |
| `styles.css` | All styling; night theme in `:root`, day theme in `[data-theme="day"]`. | |
| `manifest.webmanifest`, `*.png` | PWA install name and icons. | |
| `tests/*.test.mjs` | Automatic checks (Node's built-in runner, no packages): navigation links, address text (units), manifest import, optimizer, address lookup. Run on every pull request by `.github/workflows/tests.yml`, which also syntax-checks every `*.js`. | Run locally: `node --test tests/*.test.mjs` |
| `AGENTS.md` (`CLAUDE.md` points to it) | Rules for anyone (person or AI) changing the code. | Read before changing code. |
| `TODO.md` | Planned work: cloud backup, Scan. | |
