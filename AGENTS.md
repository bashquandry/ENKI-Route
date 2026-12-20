# ENKI Route — agent rules

## What this is
Courier route PWA. Static site: vanilla HTML/CSS/ES modules. No frameworks,
no build step, no npm dependencies. Hosted on Netlify, deployed from `main`.

## Workflow
- Never commit directly to `main`. Work on a branch and open a pull request.
- Ask before running `git push`, deleting files, or deploying.

## Rules that must not break
- Every release: bump CACHE_NAME in sw.js (`enki-route-vN`), or phones keep old code.
- Every release: also set APP_VERSION in app.js to `'1.N'` (same N). The app shows it as
  "ENKI Route v1.N" on the start screen and in Settings.
- Any new app file must be added to APP_SHELL in sw.js.
- Settings live in the `SETTINGS` table in app.js (default, allowed values, form field, `secret` for
  API keys). A new setting = one line there + its field in index.html; load, save, both settings
  screens and backups all read the table.
- User data lives in localStorage: route + settings in `routehud_state_v1`, shift logs in
  `routehud_logs_v1`, last-backup time in `routehud_backup_meta_v1`. Backup files
  (`kind: 'enki-route-backup'`) hold those two shapes; restore goes through `loadState()`.
  Never change either shape without a migration in `loadState()` —
  saved stops and shift logs must survive updates.
- Shift-log stops may carry `lat` / `lon` (v1.33, optional; copied from `locationOf` when the shift
  is saved). The Log's Area and Stop-to-stop numbers come from them through `routeCoverage` (common.js);
  older logs have none and simply don't show those numbers.
- The route state may carry `controlsCollapsed` (v1.34, optional boolean; missing = shown): the Stops
  screen's Hide / Show button folds away Add Stops and Route & Shift Controls together
  (`renderControlsCollapsed` in app.js).
- Each stop's `pkgZones` (one car zone per package) is the source of truth; `packages` and
  `zone` are derived. Change them only through the helpers in address-utils.js
  (`syncStopPackages`, `addPackagesToStop`, `setStopPackageCount`).
- No API keys in code. The Gemini and Google Maps keys are entered by the user in Settings only,
  stay on the phone, and are left out of backup files.
- The app must keep working offline (e.g. OSRM falls back to Haversine distance).

## Module boundaries (agreed 2026-12-12)
- `address-lookup.js` is the only place that looks up addresses (any service). It returns plain
  results and never touches stops, the screen or saved data. A lookup is a success only when the
  same house number on the same street comes back.
- `optimizer.js` only orders stops; it never looks anything up and never changes stop objects.
- In app.js, lookup results reach stops only through `applyLookupResult` / `applyManualLocation` /
  `copyLocation`, and the rest of the app reads locations only through `locationOf`. Locations set by
  hand (`addrSource` 'manual', 'google-pick', 'demo') are never replaced by an automatic re-check.
- Every address check goes through `verifyStops` (one queue: never two checks at once).
- Background redraws (address checks) use `scheduleCheckRender` / `renderAllWhenIdle`, which wait
  until no finger is on the screen, so taps and drags are never lost. Don't call `renderAll` from
  background work directly.
- Manifest import is `parseManifest` (address-utils.js, plain text / CSV in → stops out); stops
  then go through `addStopsWithDuplicateCheck(items, { duplicatesAsPackages: true })`.
- `common.js` holds helpers shared by the modules (distance, `fetchWithTimeout`, US states): use them,
  don't copy them.
- Styling goes in styles.css. Inline `style=""` only for a value computed for one element (a width,
  a position, a carrier colour). Show/hide with the `hidden` attribute.
- A stop's unit is its own field, `stop.unit` (v1.29; optional — older stops keep the unit inside
  `rawAddress`, and `stopDisplay` handles both). It's shown and used for duplicates, never sent to
  navigation or lookups. New units are split from text with `splitUnit`.
- Unit words (Apt, Ste, Spc, Room, Box, …) live in one list, `UNIT_LABELS` in address-utils.js. Every
  unit check is built from it; never write another unit list. `tests/address-utils.test.mjs` checks each word.
- Navigation links (Maps / Waze / Batch) use `navDestination` (house number + street + town, state;
  town from the address, else Route City; no ZIP, no unit, no coordinates) and must not depend on
  lookups, with one exception: Google Maps links also send the stop's Google Place ID (`stop.placeId`,
  saved only by a Google lookup or a picked Google suggestion) as `query_place_id` /
  `destination_place_id`, next to the address text, which Google uses if it can't find the ID. Waze
  never gets it; Android auto-start sends it through a Directions link with `dir_action=navigate`
  (v1.32; stops without one still use `google.navigation:`). `tests/navigation.test.mjs` pins their exact format: change those
  expectations only after testing on a phone.
- Before opening a pull request, run `node --test tests/*.test.mjs` (also runs on GitHub).
