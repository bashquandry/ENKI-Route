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
- User data lives in localStorage: route + settings in `routehud_state_v1`, shift logs in
  `routehud_logs_v1`, last-backup time in `routehud_backup_meta_v1`. Backup files
  (`kind: 'enki-route-backup'`) hold those two shapes; restore goes through `loadState()`.
  Never change either shape without a migration in `loadState()` —
  saved stops and shift logs must survive updates.
- Each stop's `pkgZones` (one car zone per package) is the source of truth; `packages` and
  `zone` are derived. Change them only through the helpers in address-utils.js
  (`syncStopPackages`, `addPackagesToStop`, `setStopPackageCount`).
- No API keys in code. The Gemini key is entered by the user in Settings only.
- The app must keep working offline (e.g. OSRM falls back to Haversine distance).
