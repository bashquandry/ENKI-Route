// Diagnostic only: open the live site in Chrome and try each address service the app uses.
import { chromium } from 'playwright';

const SITE = 'https://stupendous-kleicha-0e6276.netlify.app/';
const AREA = 'Prescott Valley, AZ 86314';
const STREETS = ['6424 E Copperfield Dr', '7879 N McWorter Pl', '8570 N River Run Rd', '7710 N Double Down Dr'];
const AREAS = ['Prescott Valley, AZ 86315', 'AZ 86315', 'Yavapai County, AZ 86315', 'Yavapai, AZ', 'Prescott Valley, AZ', 'Prescott, AZ 86315'];
const ADDRS = STREETS.flatMap((st) => AREAS.map((ar) => `${st}, ${ar}`));

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' });
page.on('console', (m) => console.log('[page]', m.text()));
await page.goto(SITE, { waitUntil: 'load' });
console.log('APP_VERSION on page:', await page.evaluate(() => document.body.innerText.match(/v1\.\d+/)?.[0] || 'n/a'));

const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r({ result: `GAVE UP after ${ms / 1000}s` }), ms))]);

await page.evaluate(() => {
  window.__census = (q) => new Promise((resolve) => {
    const cb = '__diag' + Math.random().toString(36).slice(2);
    const s = document.createElement('script');
    const t0 = performance.now();
    window[cb] = (d) => { const m = d?.result?.addressMatches?.[0]; resolve({ ms: Math.round(performance.now() - t0), result: m ? `${m.matchedAddress} @ ${m.coordinates.y},${m.coordinates.x}` : 'no match' }); };
    s.onerror = () => resolve({ ms: Math.round(performance.now() - t0), result: 'SCRIPT ERROR (blocked or failed)' });
    s.src = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(q)}&benchmark=Public_AR_Current&format=jsonp&callback=${cb}`;
    document.head.appendChild(s);
  });
  window.__fetchJson = async (url) => {
    const t0 = performance.now();
    try { const r = await fetch(url); const ms = Math.round(performance.now() - t0); if (!r.ok) return { ms, status: r.status }; return { ms, data: await r.json() }; }
    catch (e) { return { ms: Math.round(performance.now() - t0), error: String(e) }; }
  };
});

const center = await withTimeout(page.evaluate(async (AREA) => (await import('/optimizer.js')).geocodeAreaCenter(AREA), AREA), 20000);
console.log('area center:', JSON.stringify(center));
const bias = center && typeof center.lat === 'number' ? center : { lat: 34.6, lon: -112.32 };

for (const a of ADDRS) {
  const q = a;
  console.log(`\n=== ${a}`);
  const c = await withTimeout(page.evaluate((q) => window.__census(q), q), 20000);
  console.log(`  census     ${c.ms ?? '-'}ms  ${c.result}`);
  if (a) continue;
  const ph = await withTimeout(page.evaluate((u) => window.__fetchJson(u), `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=5&lang=en&lat=${bias.lat}&lon=${bias.lon}`), 20000);
  console.log(`  photon     ${ph.ms ?? '-'}ms  ` + (ph.result || ph.error || (ph.status ? 'HTTP ' + ph.status : (ph.data.features || []).map((f) => `${f.properties.osm_key}/${f.properties.type} ${f.properties.housenumber || ''} ${f.properties.street || f.properties.name || ''} (${f.properties.city || ''})`).join(' | ') || 'no features')));
  const nm = await withTimeout(page.evaluate((u) => window.__fetchJson(u), `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&q=${encodeURIComponent(q)}&countrycodes=us&limit=3`), 20000);
  console.log(`  nominatim  ${nm.ms ?? '-'}ms  ` + (nm.result || nm.error || (nm.status ? 'HTTP ' + nm.status : nm.data.map((x) => `${x.category}/${x.addresstype} ${x.address?.house_number || ''} ${x.address?.road || x.name || ''}`).join(' | ') || 'no results')));
  await new Promise((r) => setTimeout(r, 1200));
  const app = await withTimeout(page.evaluate(async ({ a, AREA, bias }) => {
    const mod = await import('/optimizer.js');
    const stop = { rawAddress: a };
    const t0 = performance.now();
    await mod.geocodeStop(stop, { areaLabel: AREA, biasLat: bias.lat, biasLon: bias.lon });
    return { ms: Math.round(performance.now() - t0), result: typeof stop.lat === 'number' ? `${stop.geoPrecision} @ ${stop.lat.toFixed(5)},${stop.lon.toFixed(5)}` : 'NOT LOCATED' };
  }, { a, AREA, bias }), 30000);
  console.log(`  APP        ${app.ms ?? '-'}ms  ${app.result}`);
}
await browser.close();
process.exit(0);
