# ENKI Route — agent rules

## What this is
Courier route PWA. Static site: vanilla HTML/CSS/ES modules. No frameworks,
no build step, no npm dependencies. Hosted on Netlify, deployed from `main`.

## Workflow
- Never commit directly to `main`. Work on a branch and open a pull request.
- Ask before running `git push`, deleting files, or deploying.

## Rules that must not break
- Every release: bump CACHE_NAME in sw.js (`enki-route-vN`), or phones keep old code.
- Any new app file must be added to APP_SHELL in sw.js.
- User data lives in localStorage key `routehud_state_v1`. Never change its shape
  without a migration — saved stops and shift logs must survive updates.
- No API keys in code. The Gemini key is entered by the user in Settings only.
- The app must keep working offline (e.g. OSRM falls back to Haversine distance).
