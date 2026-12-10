# ENKI Route — Delivery Route Navigator & Driver HUD

Zero-cost mobile Progressive Web App (PWA) designed for an Android phone mount:
- **Giant Next-Stop HUD:** Massive high-contrast House Number + Street Name + Apt/Car Zone (`FRONT`, `BACK L`, `BACK R`, `TRUNK`) + Screen Wake Lock.
- **Same-Street Alert:** Highlights automatically when the stop after next is on the exact same street.
- **3 Ways to Load Stops:**
  1. **Hands-Free Voice (`🎙️ Voice`):** Speak addresses continuously while loading packages; say *"next"* between stops or *"trunk"* / *"front seat"* to tag car zones.
  2. **Camera / Photo Scan (`📷 Scan`):** Snap the UPS device screen, manifest, or shipping labels (skips `SHIP FROM` and `1Z` tracking numbers). Includes built-in free OCR + optional free Gemini AI Vision key.
  3. **Paste / Type (`📋 Paste`):** Bulk paste a list or use Android Gboard's built-in **Scan Text** camera icon.
- **Route Order:** Keep your exact stop order OR tap **✨ Optimize Shortest Route** (uses live GPS + OSRM road network + 2-Opt, with 1-tap **Restore My Order**).
- **Google Maps Integration:** 1-tap turn-by-turn navigation per stop (works with Android Picture-in-Picture floating mini-map!) + **10-stop chained Google Maps batch links**.

## Put It on Your Android Phone Free in 30 Seconds

1. Open **[app.netlify.com/drop](https://app.netlify.com/drop)** (or **Cloudflare Pages**) in your PC browser.
2. Drag and drop this entire `road-runner-hud` folder onto the page to get a free `https://` link.
3. Open that link (or tap **⚙️ Settings** on PC to scan the automatic **QR Code** with your Android camera).
4. On Android Chrome, tap **⋮ → Add to Home screen / Install app**.
