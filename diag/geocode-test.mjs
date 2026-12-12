// Diagnostic only: open the live site in Chrome and try each address service the app uses.
import { chromium } from 'playwright';

const SITE = 'https://stupendous-kleicha-0e6276.netlify.app/';
const AREA = 'Prescott Valley, AZ 86314';
const ADDRS = [
  '6424 E Copperfield Dr', '6424 East Copperfield Drive',
  '7879 N McWorter Pl', '7879 North MC Worter Place',
  '8570 N River Run Rd', '8570 North River Run Road',
  '7710 N Double Down Dr', '7710 North Double Down Drive'
];

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' });
page.on('console', (m) => console.log('[page]', m.text()));
await page.goto(SITE, { waitUntil: 'load' });
console.log('APP_VERSION on page:', await page.evaluate(() => document.body.innerText.match(/v1\.\d+/)?.[0] || 'n/a'));

const out = await page.evaluate(async ({ ADDRS, AREA }) => {
  const mod = await import('/optimizer.js');
  const center = await mod.geocodeAreaCenter(AREA);
  const timed = async (fn) => { const t = performance.now(); try { return { ...(await fn()), ms: Math.round(performance.now() - t) }; } catch (e) { return { error: String(e), ms: Math.round(performance.now() - t) }; } };
  const census = (q) => new Promise((resolve) => {
    const cb = '__diag' + Math.random().toString(36).slice(2);
    const s = document.createElement('script');
    const timer = setTimeout(() => resolve({ result: 'TIMEOUT 15s' }), 15000);
    window[cb] = (d) => { clearTimeout(timer); const m = d?.result?.addressMatches?.[0]; resolve({ result: m ? `${m.matchedAddress} @ ${m.coordinates.y},${m.coordinates.x}` : 'no match' }); };
    s.onerror = () => { clearTimeout(timer); resolve({ result: 'SCRIPT ERROR (blocked or failed)' }); };
    s.src = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(q)}&benchmark=Public_AR_Current&format=jsonp&callback=${cb}`;
    document.head.appendChild(s);
  });
  const rows = [];
  for (const a of ADDRS) {
    const q = `${a}, ${AREA}`;
    const row = { address: a };
    row.census = await timed(() => census(q));
    row.photon = await timed(async () => {
      const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=5&lang=en&lat=${center?.lat}&lon=${center?.lon}`);
      if (!r.ok) return { result: 'HTTP ' + r.status };
      const d = await r.json();
      return { result: (d.features || []).map((f) => `${f.properties.osm_key}/${f.properties.type} ${f.properties.housenumber || ''} ${f.properties.street || f.properties.name || ''} (${f.properties.city || ''})`).join(' | ') || 'no features' };
    });
    row.nominatim = await timed(async () => {
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&q=${encodeURIComponent(q)}&countrycodes=us&limit=3`);
      if (!r.ok) return { result: 'HTTP ' + r.status };
      const d = await r.json();
      return { result: d.map((x) => `${x.category}/${x.addresstype} ${x.address?.house_number || ''} ${x.address?.road || x.name || ''}`).join(' | ') || 'no results' };
    });
    await new Promise((r) => setTimeout(r, 1200));
    const stop = { rawAddress: a };
    row.app = await timed(async () => { await mod.geocodeStop(stop, { areaLabel: AREA, biasLat: center?.lat ?? null, biasLon: center?.lon ?? null }); return { result: typeof stop.lat === 'number' ? `${stop.geoPrecision} @ ${stop.lat.toFixed(5)},${stop.lon.toFixed(5)}` : 'NOT LOCATED' }; });
    rows.push(row);
  }
  return { center, rows };
}, { ADDRS, AREA });

console.log('area center:', JSON.stringify(out.center));
for (const r of out.rows) {
  console.log(`\n=== ${r.address}`);
  for (const k of ['census', 'photon', 'nominatim', 'app']) console.log(`  ${k.padEnd(9)} ${r[k].ms}ms  ${r[k].result || r[k].error}`);
}
await browser.close();
