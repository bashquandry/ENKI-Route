# ENKI Route — To-Do

## Cloud backup of route + shift history (no login)

**Goal:** Back up each user's data to a database so history survives a new phone,
a factory reset, or cleared Chrome data. Each person who uses the app gets their own copy.

**Design (agreed 2026-12-11)**
- **Database:** Neon Postgres, one table, one row per user:
  `user_data (user_key text primary key, state jsonb, updated_at timestamptz)`.
  The whole saved JSON goes in a single `jsonb` cell.
- **Server:** one Netlify Function (`/api/sync`) with two jobs: save my JSON and load my JSON.
  The database connection string lives in a Netlify environment variable (`DATABASE_URL`),
  never in the code (AGENTS.md: no keys in code).
- **No login, no "device ID":** browsers can't read a hardware ID. On first run the app makes
  a long random ID (at least 128 bits) and keeps it in localStorage.
- **Recovery code:** that ID is wiped together with the history, so Settings shows it as a
  recovery code, with a "Restore from code" box for a new phone. Treat it like a password.
- **Phone stays the main copy:** localStorage stays primary and the app keeps working offline.
  After each save, upload quietly (debounced). On open with no local data, download.
  Last write wins by `updated_at`.
- **Don't upload the Gemini API key.** It stays on each phone only.
- **Deploy previews:** must not write to the live data. Use a separate Neon branch or
  a preview-only `DATABASE_URL` for the deploy-preview context.

**Steps**
1. Create the Neon project and table (Claude can do this through the Neon connector).
2. Add `DATABASE_URL` in Netlify → Site configuration → Environment variables
   (manual step for Bash). Set a separate value for Deploy Previews.
3. Add `netlify/functions/sync.mjs`, plus a `package.json` for the function's Postgres driver
   (server-side only; the app itself stays dependency-free).
4. Add the sync code in app.js and the Recovery code / Restore section in Settings.
5. Store keys `routehud_state_v1` / `routehud_logs_v1` don't change shape;
   the user ID goes in its own key (e.g. `routehud_sync_id_v1`).
6. Bump CACHE_NAME and test on a deploy preview.

## Verify addresses as they're entered (with "Did you mean…?" suggestions) — DONE in v1.24

**As built (v1.24–v1.27):** Photon → Nominatim → Google Places API (New) with the driver's key
from Settings. US Census was dropped (it only returns range estimates). A stop is verified only
when the same house number on the same street comes back; otherwise it is marked ⚠ Not verified
and can be fixed, picked from Google suggestions, or placed on the map. See README "Address check"
and AGENTS.md "Module boundaries". The proposal below is kept for history.

**Goal:** When a stop is added (especially by voice), check that it's a real address. If it isn't,
suggest the likely correct address using the driver's area/GPS.

**Design (proposed 2026-12-11)**
- **Is it real?** US Census one-line geocoder (already used in optimizer.js, free, no key).
  A match returns the official spelling + coordinates, so the stop is "verified" and already pinned.
- **Suggestion:** if Census finds nothing, query Photon (komoot, already used) biased to current GPS
  (`lat`/`lon` params) for nearby streets, then pick the closest by spelling/sound to what was said
  ("Mane St" → "Main St"). Show "Did you mean 5500 E Main St?" with Use Suggestion / Keep as Spoken.
- **Where it shows:**
  - "Confirm each address" ON → result appears in the confirm popup (✓ Verified or suggestion).
  - OFF → adding stays fast; check runs in the background and unverified stops get a ⚠ mark
    in the Stops list to fix later.
- **Offline:** skip the check; adding works exactly as today.
- **Store** verified coordinates on the stop (`lat`, `lon`, `geocodedQuery`) so Optimize is faster
  and the duplicate-merge check is more accurate. Any new per-stop field must be optional
  (old saved stops still load).

**Known limits**
- Brand-new subdivisions may not be in Census/OSM data yet → always allow "Keep as Spoken".
- Census confirms the house number is in a valid range, not that a building exists.
- ~1–2 s per lookup; respect Nominatim's 1 request/second if it's used as a fallback.
- Upgrade path if the free check misses too often: Google Address Validation API (paid key) behind
  a Netlify Function, the same server piece as the cloud backup above.

## Scan (turned off in v1.19)

**Status:** The Scan tab is disabled. Photo OCR of shipping labels was unreliable (the built-in
reader picks up sender addresses, reference numbers and misspellings). The code is still in
scanner.js, just hidden.

**Options to decide between**
- **Barcode reader:** note the UPS 1Z barcode holds only the tracking number, not the address.
  The 2D "bullseye" (MaxiCode) holds at least the ZIP, but phone browsers can't read it reliably.
  A barcode reader would likely need a lookup step (tracking number → address), which isn't public.
- **Refine label scanning:** the Gemini (AI) path already reads labels far better than the
  built-in reader; could require it, add a crop-to-label step, and show the result in the
  Confirm Stop popup one label at a time.
- Re-enable: remove `disabled` from the Scan tab in index.html.

## Manifest (turned off in v1.19)

**Status:** The Manifest tab (formerly "Paste") is disabled. The paste box and parser still work.

**Open question:** how a driver gets manifest text onto the phone. Today it would mean
photographing the manifest in an AI app, converting it to text, copying, and pasting —
too many steps. Decide on a real source (e.g. carrier export, shared file, or scan) first.
- Re-enable: remove `disabled` from the Manifest tab in index.html. The pane already says
  "Paste the manifest below, one address per line."
