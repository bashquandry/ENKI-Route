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
