// Address parsing, HUD formatting, normalization for duplicate detection, OCR extraction, and Google Maps URLs

const STREET_SUFFIXES = new Set([
  'ST', 'STREET', 'AVE', 'AV', 'AVENUE', 'RD', 'ROAD', 'DR', 'DRIVE',
  'LN', 'LANE', 'CT', 'COURT', 'PL', 'PLACE', 'BLVD', 'BOULEVARD',
  'WAY', 'CIR', 'CIRCLE', 'TER', 'TERRACE', 'PKWY', 'PARKWAY',
  'HWY', 'HIGHWAY', 'TRL', 'TRAIL', 'LOOP', 'SQ', 'SQUARE', 'ALY', 'ALLEY',
  'CV', 'COVE', 'PT', 'POINT', 'RUN', 'PASS', 'PATH', 'PIKE', 'ROW', 'XING', 'CROSSING'
]);

const SUFFIX_ABBREV = {
  STREET: 'ST', AVENUE: 'AVE', ROAD: 'RD', DRIVE: 'DR', LANE: 'LN',
  COURT: 'CT', PLACE: 'PL', BOULEVARD: 'BLVD', CIRCLE: 'CIR',
  TERRACE: 'TER', PARKWAY: 'PKWY', HIGHWAY: 'HWY', TRAIL: 'TRL', CROSSING: 'XING',
  NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W',
  NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW',
  APARTMENT: 'APT', SUITE: 'STE', BUILDING: 'BLDG', FLOOR: 'FL'
};

// A unit designator must be a whole word ("Fl 2", "Ste B", "# 4"), so street names that merely
// start with those letters ("Florentine", "Stewart", "Lotus") are never treated as units.
// "FL" followed by a ZIP is the state of Florida, not a floor.
const UNIT_WORD = String.raw`(?:(?:apt|apartment|ste|suite|unit|bldg|building|floor|rm|room|lot|spc|space)\b\.?|fl\b(?!\.?\s*\d{5}\b)\.?|#)`;
const UNIT_TOKEN_RE = new RegExp(String.raw`(?:^|\s)${UNIT_WORD}\s*#?\s*[\w-]+`, 'gi');

/** Remove apartment/suite/unit parts so street-level geocoders and Waze find the building. */
export function stripUnitDesignators(address) {
  return String(address || '')
    .replace(UNIT_TOKEN_RE, ' ')
    .replace(/\s+,/g, ',')
    .replace(/,\s*,/g, ',')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .trim();
}

const US_STATES = new Set([
  'AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA',
  'KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ',
  'NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT',
  'VA','WA','WV','WI','WY','DC'
]);

/**
 * Parse a raw spoken or typed line, extracting optional car zone tags and notes.
 */
export function parseVoiceOrRawLine(input) {
  let text = String(input || '').trim().replace(/\s+/g, ' ');
  text = text.replace(/^[,.\-#!?\s]+|[,.\-!?\s]+$/g, '');
  if (!text) return null;

  let zone = '';
  let note = '';

  const extractNote = () => {
    const noteMatch = text.match(/(?:,|\s+)\bnote[:\s]+(.+?)[,.\-!?\s]*$/i);
    if (noteMatch) {
      note = noteMatch[1].trim();
      text = text.slice(0, noteMatch.index).replace(/[,.\-!?\s]+$/g, '').trim();
    }
  };

  extractNote();

  const prep = '(?:(?:in|on)\\s+(?:the\\s+)?|up\\s+)?';
  const zonePatterns = [
    { re: new RegExp(`(?:,|\\s+|-)${prep}\\b(back\\s*left|left\\s*back|rear\\s*left|left\\s*rear|driver\\s*side\\s*back|behind\\s*driver)(?:\\s*seat)?[,.-]*$`, 'i'), label: 'BACK L' },
    { re: new RegExp(`(?:,|\\s+|-)${prep}\\b(back\\s*right|right\\s*back|rear\\s*right|right\\s*rear|passenger\\s*side\\s*back|behind\\s*passenger)(?:\\s*seat)?[,.-]*$`, 'i'), label: 'BACK R' },
    { re: new RegExp(`(?:,|\\s+|-)${prep}\\b(front\\s*seat|passenger\\s*seat|front\\s*right|front)[,.-]*$`, 'i'), label: 'FRONT' },
    { re: new RegExp(`(?:,|\\s+|-)${prep}\\b(back\\s*seat|rear\\s*seat|back|rear)[,.-]*$`, 'i'), label: 'BACK' },
    { re: new RegExp(`(?:,|\\s+|-)${prep}\\b(trunk|cargo|hatch|way\\s*back)[,.-]*$`, 'i'), label: 'TRUNK' }
  ];

  for (const zp of zonePatterns) {
    if (zp.re.test(text)) {
      zone = zp.label;
      text = text.replace(zp.re, '').replace(/[,.\-!?\s]+$/g, '').trim();
      break;
    }
  }

  if (!note) extractNote();

  text = text.replace(/^[,.\-#\s]+|[,.\s]+$/g, '');
  // Voice typing splits "Mc" names: "MC Worter Place" → "McWorter Place"
  text = text.replace(/\bmc\s+([a-z]{2,})/gi, (m, w) => `Mc${w.charAt(0).toUpperCase()}${w.slice(1).toLowerCase()}`);
  if (!text) return null;

  return { rawAddress: text, zone, note, packages: 1 };
}

/**
 * Split an address into Giant HUD components:
 * - houseNumber, numericHouseVal, streetName, unit, cityLine, normalizedStreet
 */
export function parseDisplayAddress(rawAddress, defaultArea = '') {
  const clean = String(rawAddress || '').trim().replace(/\s+/g, ' ');
  if (!clean) {
    return {
      houseNumber: '—',
      numericHouseVal: 0,
      streetName: 'NO ADDRESS',
      unit: '',
      cityLine: defaultArea || '',
      normalizedStreet: ''
    };
  }

  const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
  let streetPart = parts[0] || clean;
  let cityParts = parts.slice(1);
  let extractedUnit = '';

  const remainingCityParts = [];
  for (const p of cityParts) {
    if (/^(?:apt|apartment|ste|suite|unit|bldg|building|fl|floor|rm|room|lot|spc|space|#)\b/i.test(p)) {
      extractedUnit = extractedUnit ? `${extractedUnit} ${p}` : p;
    } else {
      remainingCityParts.push(p);
    }
  }

  if (remainingCityParts.length === 0) {
    const inlineCityZip = streetPart.match(/^(.*?\b(?:ST|STREET|AVE|AVENUE|RD|ROAD|DR|DRIVE|LN|LANE|CT|COURT|PL|PLACE|BLVD|WAY|CIR|TER|PKWY|HWY|TRL|LOOP)(?:\s+(?:APT|STE|UNIT|#)\s*[\w-]+)?)\s+([A-Za-z][A-Za-z\s]{1,22}\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?)$/i);
    if (inlineCityZip) {
      streetPart = inlineCityZip[1].trim();
      remainingCityParts.push(inlineCityZip[2].trim());
    }
  }

  const inlineUnitMatch = streetPart.match(/^(.*?)\s+((?:(?:apt|apartment|ste|suite|unit|lot|bldg|fl)\b\.?|#)\s*#?\s*[\w-]+)$/i);
  if (inlineUnitMatch) {
    streetPart = inlineUnitMatch[1].trim();
    const u = inlineUnitMatch[2].trim();
    extractedUnit = extractedUnit ? `${u} · ${extractedUnit}` : u;
  }

  let houseNumber = '';
  let streetName = streetPart;

  const numMatch = streetPart.match(/^([NSEW]?\d+(?:[NSEW]\d+)?[A-Z]?(?:-[A-Z0-9]{1,4}|\s+1\/2)?)\s+(.+)$/i);
  if (numMatch) {
    houseNumber = numMatch[1].toUpperCase().trim();
    streetName = numMatch[2].trim();
  }

  const formattedStreet = streetName
    .split(/\s+/)
    .map((word) => {
      const upper = word.toUpperCase().replace(/[.,]/g, '');
      return SUFFIX_ABBREV[upper] || upper;
    })
    .join(' ');

  const normalizedStreet = formattedStreet
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const formattedUnit = extractedUnit
    ? extractedUnit
        .toUpperCase()
        .replace(/\bAPARTMENT\b/g, 'APT')
        .replace(/\bSUITE\b/g, 'STE')
    : '';

  const cityLine = remainingCityParts.length > 0 ? remainingCityParts.join(', ') : (defaultArea || '');
  const digitsMatch = houseNumber.match(/\d+/);
  const numericHouseVal = digitsMatch ? parseInt(digitsMatch[0], 10) : 0;

  return {
    houseNumber: houseNumber || 'STOP',
    numericHouseVal,
    streetName: formattedStreet || clean.toUpperCase(),
    unit: formattedUnit,
    cityLine,
    normalizedStreet
  };
}

/**
 * Canonical key for detecting duplicate delivery addresses (same house number + normalized street + unit).
 */
export function normalizeAddressKey(rawAddress) {
  const d = parseDisplayAddress(rawAddress, '');
  const unitClean = (d.unit || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const houseClean = (d.houseNumber || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return `${houseClean}|${d.normalizedStreet}|${unitClean}`;
}

const DIRECTION_TOKENS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
const SUFFIX_TOKENS = new Set(
  [...STREET_SUFFIXES].map((s) => (SUFFIX_ABBREV[s] || s).toLowerCase())
);

function splitStreetParts(normalizedStreet) {
  const tokens = String(normalizedStreet || '').split(' ').filter(Boolean);
  const dirs = tokens.filter((t) => DIRECTION_TOKENS.has(t));
  let core = tokens.filter((t) => !DIRECTION_TOKENS.has(t));
  let suffix = '';
  if (core.length > 1 && SUFFIX_TOKENS.has(core[core.length - 1])) {
    suffix = core[core.length - 1];
    core = core.slice(0, -1);
  }
  return { dirs: dirs.join(' '), core: core.join(' '), suffix };
}

/**
 * Street identity for route grouping: name without direction, plus suffix when known.
 * "8120 E Florentine Rd" and "8183 Florentine Rd" → { core: 'florentine', suffix: 'rd', dirs: 'e' } / { core: 'florentine', suffix: 'rd', dirs: '' }.
 * N/S or E/W halves of one road share a key on purpose: they are the same physical road,
 * and the optimizer splits a street by distance anyway.
 */
export function streetGroupKey(rawAddress) {
  const d = parseDisplayAddress(rawAddress, '');
  const p = splitStreetParts(d.normalizedStreet);
  if (!p.core || p.core.length < 3) return null;
  return { core: p.core, suffix: p.suffix, dirs: p.dirs };
}

/** Unit without its label, so "Ste B", "Suite B", "#B" and "Unit B" all compare as "b". */
function bareUnit(unit) {
  return String(unit || '')
    .toLowerCase()
    .replace(/\b(?:apt|apartment|ste|suite|unit|bldg|building|fl|floor|rm|room|lot|spc|space)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Looser "is this probably the same delivery address?" check used for the duplicate prompt.
 * Tolerates a missing direction ("8120 Florentine Rd" vs "8120 E Florentine Rd"), a missing
 * street suffix, and different unit labels ("Ste B" vs "#B"). Never matches when both sides
 * give a direction or suffix and they differ ("100 N Main" is not "100 S Main").
 */
export function addressesLikelySame(rawA, rawB) {
  const a = parseDisplayAddress(rawA, '');
  const b = parseDisplayAddress(rawB, '');
  if (!a.normalizedStreet || !b.normalizedStreet) return false;
  if (a.houseNumber === 'STOP' || b.houseNumber === 'STOP') {
    return normalizeAddressKey(rawA) === normalizeAddressKey(rawB);
  }
  const houseA = a.houseNumber.toLowerCase().replace(/[^a-z0-9]/g, '');
  const houseB = b.houseNumber.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (houseA !== houseB) return false;
  if (bareUnit(a.unit) !== bareUnit(b.unit)) return false;

  const pa = splitStreetParts(a.normalizedStreet);
  const pb = splitStreetParts(b.normalizedStreet);
  if (!pa.core || pa.core !== pb.core) return false;
  if (pa.dirs && pb.dirs && pa.dirs !== pb.dirs) return false;
  if (pa.suffix && pb.suffix && pa.suffix !== pb.suffix) return false;
  return true;
}

/* ==========================================
   PACKAGES & CAR ZONES
   Each stop keeps `pkgZones`: one entry per package ('' = not placed yet).
   `packages` (count) and `zone` (comma list of distinct zones) are kept in sync
   for older code paths and saved shift logs.
   ========================================== */
export const CAR_ZONES = ['FRONT', 'BACK L', 'BACK R', 'BACK', 'TRUNK'];

/** Read a stop's per-package zones without changing it (handles stops saved before pkgZones existed). */
export function getPkgZones(stop) {
  const count = Math.max(1, parseInt(stop?.packages, 10) || 1);
  let zones;
  if (Array.isArray(stop?.pkgZones)) {
    zones = stop.pkgZones.map((z) => String(z || ''));
  } else {
    const parts = String(stop?.zone || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length <= 1) {
      // Old single zone: every package was in that zone
      zones = new Array(count).fill(parts[0] || '');
    } else {
      zones = parts.slice(0, count);
    }
  }
  while (zones.length < count) zones.push('');
  while (zones.length > count) {
    const blank = zones.lastIndexOf('');
    zones.splice(blank >= 0 ? blank : zones.length - 1, 1);
  }
  return zones;
}

/** Make `pkgZones`, `packages` and `zone` consistent on a stop. Returns the stop. */
export function syncStopPackages(stop, zones = getPkgZones(stop)) {
  const clean = zones.length ? zones.map((z) => String(z || '')) : [''];
  stop.pkgZones = clean;
  stop.packages = clean.length;
  stop.zone = [...new Set(clean.filter(Boolean))].join(', ');
  return stop;
}

/** Add `count` packages to a stop, all placed in `zone` ('' = not placed). */
export function addPackagesToStop(stop, count = 1, zone = '') {
  const zones = getPkgZones(stop);
  for (let i = 0; i < Math.max(1, count); i++) zones.push(zone || '');
  return syncStopPackages(stop, zones);
}

/** Change the package count, keeping existing placements (removes unplaced packages first). */
export function setStopPackageCount(stop, count) {
  const target = Math.max(1, Math.min(99, parseInt(count, 10) || 1));
  const zones = getPkgZones(stop);
  while (zones.length < target) zones.push('');
  while (zones.length > target) {
    const blank = zones.lastIndexOf('');
    zones.splice(blank >= 0 ? blank : zones.length - 1, 1);
  }
  return syncStopPackages(stop, zones);
}

/** Per-zone package counts in a fixed order: [{ zone, count }], '' last for unplaced. */
export function zoneCounts(stop) {
  const counts = new Map();
  for (const z of getPkgZones(stop)) counts.set(z, (counts.get(z) || 0) + 1);
  const order = [...CAR_ZONES, ...[...counts.keys()].filter((z) => z && !CAR_ZONES.includes(z)), ''];
  return order.filter((z) => counts.has(z)).map((z) => ({ zone: z, count: counts.get(z) }));
}

/** Short label like "FRONT · TRUNK ×2" (or "FRONT · 1 unplaced"). Empty when nothing is placed. */
export function zoneSummary(stop) {
  const list = zoneCounts(stop);
  if (!list.some((x) => x.zone)) return '';
  const multi = getPkgZones(stop).length > 1;
  return list
    .map(({ zone, count }) => (zone ? `${zone}${multi && count > 1 ? ` ×${count}` : ''}` : `${count} unplaced`))
    .join(' · ');
}

/**
 * Determine if two stops are on the exact same street.
 */
export function isSameStreet(stopA, stopB, defaultArea = '') {
  if (!stopA || !stopB) return false;
  const a = parseDisplayAddress(stopA.rawAddress, defaultArea);
  const b = parseDisplayAddress(stopB.rawAddress, defaultArea);
  if (!a.normalizedStreet || !b.normalizedStreet || a.normalizedStreet.length < 3) return false;
  return a.normalizedStreet === b.normalizedStreet;
}

/**
 * Strict check whether an address string already includes an explicit City/State or 5-digit ZIP.
 * IMPORTANT: Does NOT confuse trailing street suffixes/directionals like "Ct" (Court), "NE" (Northeast),
 * "La" (Lane), or "Al" (Alley) with US state codes!
 */
export function hasExplicitLocality(rawAddress) {
  const s = String(rawAddress || '').trim();
  // 1. Explicit 5-digit US ZIP at the end
  if (/\b\d{5}(?:-\d{4})?\s*$/.test(s)) return true;

  // 2. Requires a comma separating the street from "City, ST" or ", ST"
  const commaParts = s.split(',').map((p) => p.trim()).filter(Boolean);
  if (commaParts.length >= 2) {
    const lastPart = commaParts[commaParts.length - 1].toUpperCase();
    // Ignore if last comma part is just an Apt/Unit
    if (/^(?:APT|APARTMENT|STE|SUITE|UNIT|BLDG|FL|LOT|#)\b/.test(lastPart)) {
      return false;
    }
    // Match either "ID" or "BOISE ID" after a comma
    const stMatch = lastPart.match(/^(?:[A-Z.\s-]+\s+)?([A-Z]{2})$/);
    if (stMatch && US_STATES.has(stMatch[1])) {
      return true;
    }
  }
  return false;
}

/**
 * Build full address query with Route City/ZIP context attached when needed.
 */
/**
 * The Route City box without its ZIP: "Prescott Valley, AZ 86314" → "Prescott Valley, AZ".
 * That ZIP is only where the driver was when it was set; a route crosses ZIPs, and a wrong ZIP
 * makes Google Maps, Waze and the lookups miss addresses. If no city is left (just "AZ 86315"),
 * the ZIP is kept.
 */
export function areaForAddresses(areaLabel = '') {
  const area = String(areaLabel || '').trim();
  const noZip = area.replace(/[\s,]*\b\d{5}(?:-\d{4})?\s*$/, '').replace(/[\s,]+$/, '').trim();
  const cityLeft = noZip.replace(/(?:^|,|\s)[A-Z]{2}$/i, '').replace(/[\s,]+$/, '').trim();
  return cityLeft ? noZip : area;
}

export function buildFullAddressQuery(stop, areaLabel = '') {
  const raw = String(stop?.rawAddress || '').trim();
  if (!raw) return '';
  const area = areaForAddresses(areaLabel);
  if (!area || hasExplicitLocality(raw)) {
    return raw;
  }
  return `${raw}, ${area}`;
}

/**
 * Build SINGLE-STOP navigation link for either Google Maps or Waze.
 * - Google Maps: Uses `/maps/search/?api=1&query=...` (normal single-pin map view, never multi-stop)
 *   or `google.navigation:q=...` when useDirectIntent is enabled.
 * - Waze: Uses `https://waze.com/ul?q=...&navigate=yes` (stripping Apt/Suite tokens so Waze locates the street cleanly).
 */
/**
 * NAVIGATION ADDRESS (agreed 2026-12-12): Google Maps and Waze get just the house number and
 * street, e.g. "8117 N Sunset Ridge". They search near the driver and offer choices when unsure.
 * No ZIP (a wrong ZIP made them fail), no unit, no coordinates (Waze then showed block ranges).
 * Deliberately separate from the address-lookup text, so lookup changes can't touch navigation.
 */
export function navDestination(stop) {
  const raw = String(stop?.rawAddress || '').trim();
  if (!raw) return '';
  let street = raw.split(',')[0];
  street = street.replace(/\s+[A-Za-z]{2}\s+\d{5}(?:-\d{4})?\s*$/, '').replace(/\s+\d{5}(?:-\d{4})?\s*$/, '');
  street = stripUnitDesignators(street).replace(/\s{2,}/g, ' ').trim();
  return street || raw;
}

export function buildSingleStopMapsUrl(stop, areaLabel = '', options = false) {
  const dest = navDestination(stop);
  if (!dest) return 'https://www.google.com/maps';

  const navApp = typeof options === 'object' && options !== null ? (options.navApp || 'google') : 'google';
  const useDirectIntent = typeof options === 'boolean' ? options : Boolean(options?.useDirectIntent);

  if (navApp === 'waze') {
    return `https://waze.com/ul?q=${encodeURIComponent(dest)}&navigate=yes`;
  }

  if (useDirectIntent) {
    return `google.navigation:q=${encodeURIComponent(dest)}&mode=d`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(dest)}`;
}

/**
 * Build Google Maps MULTI-STOP Batch URL for up to 10 stops.
 * Always passes an explicit fresh `origin=` and `%7C`-encoded `waypoints=` so Android Google Maps
 * clears any old multi-stop session and loads all stops in the new batch cleanly.
 */
export function buildBatchMapsUrl(stopsBatch, areaLabel = '', gpsCoords = null) {
  const valid = (stopsBatch || [])
    .map((s) => navDestination(s))
    .filter(Boolean)
    .slice(0, 10);

  if (valid.length === 0) return 'https://www.google.com/maps';
  if (valid.length === 1) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(valid[0])}`;
  }

  let origin = '';
  let waypointsList = [];
  const destination = valid[valid.length - 1];

  if (gpsCoords && typeof gpsCoords.lat === 'number' && typeof gpsCoords.lon === 'number') {
    origin = `${gpsCoords.lat.toFixed(6)},${gpsCoords.lon.toFixed(6)}`;
    waypointsList = valid.slice(0, -1);
  } else {
    // Explicit Stop 1 as origin so Google Maps still builds a clean multi-stop route wiping old stops
    origin = valid[0];
    waypointsList = valid.slice(1, -1);
  }

  let url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}&travelmode=driving`;
  if (waypointsList.length > 0) {
    const encodedWaypoints = waypointsList.map((w) => encodeURIComponent(w)).join('%7C');
    url += `&waypoints=${encodedWaypoints}`;
  }
  return url;
}

/**
 * Smart parser for raw OCR text from manifest screens, sheets, or shipping labels.
 */
export function extractAddressesFromOCRText(ocrText) {
  if (!ocrText) return [];

  let workingText = String(ocrText);
  const shipToMatches = [...workingText.matchAll(/\b(?:SHIP\s*TO|DELIVER\s*TO)\s*:?/gi)];
  if (shipToMatches.length === 1) {
    workingText = workingText.slice(shipToMatches[0].index + shipToMatches[0][0].length);
  }

  const rawLines = workingText
    .split(/\r?\n/)
    .map((l) => l.replace(/[|_~`^«»]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 4);

  const results = [];
  const seen = new Set();

  const isNoiseLine = (line) => {
    const upper = line.toUpperCase();
    if (/\b1Z[A-Z0-9\s]{10,24}\b/.test(upper)) return true;
    if (/^(?:UPS\s+(?:GROUND|NEXT\s+DAY|2ND\s+DAY|SUREPOST|STANDARD)|TRACKING|BILLING|WEIGHT|REF\s*#)/i.test(upper)) return true;
    if (/^\d+(?:\.\d+)?\s*(?:LBS?|KG|OZ)\b/i.test(upper)) return true;
    if (/^\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}$/.test(upper)) return true;
    if (/^\d{1,2}:\d{2}(?:\s*(?:AM|PM))?(?:\s*-\s*\d{1,2}:\d{2})?$/i.test(upper)) return true;
    return false;
  };

  const isStreetAddressLine = (line) => {
    if (isNoiseLine(line)) return false;
    const m = line.match(/^([NSEW]?\d{1,6}[A-Z]?(?:-\w{1,4})?)\s+([A-Za-z0-9.\s#-]{3,50})$/);
    if (!m) return false;
    const restWords = m[2].toUpperCase().replace(/[.,]/g, '').split(/\s+/);
    if (restWords[0] === 'OF' || restWords.includes('PKG') || restWords.includes('PKGS') || restWords.includes('LBS')) {
      return false;
    }
    const hasSuffix = restWords.some((w) => STREET_SUFFIXES.has(w));
    const alphaWords = restWords.filter((w) => /^[A-Z]{2,}$/.test(w));
    return hasSuffix || alphaWords.length >= 2;
  };

  const isCityStateZipLine = (line) => {
    const m = line.trim().match(/^([A-Za-z][A-Za-z.\s-]{1,25}?)[,\s]+([A-Z]{2})(?:\s+(\d{5}(?:-\d{4})?))?$/);
    if (!m) return false;
    return US_STATES.has(m[2].toUpperCase());
  };

  const isUnitLine = (line) => {
    return /^(?:(?:APT|APARTMENT|STE|SUITE|UNIT|BLDG|FL|FLOOR|LOT)\b\.?|#)\s*[\w-]{1,8}$/i.test(line.trim());
  };

  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i]
      .replace(/^(?:stop\s*#?\d+[:.)\s-]+|\d{1,2}[.)]\s+)(?=\d{1,6}\s+[A-Za-z])/i, '')
      .trim();

    if (!isStreetAddressLine(line)) continue;

    let fullAddr = line;
    if (i + 1 < rawLines.length && isUnitLine(rawLines[i + 1])) {
      fullAddr += ` ${rawLines[i + 1].trim()}`;
      i++;
    }
    if (i + 1 < rawLines.length && isCityStateZipLine(rawLines[i + 1])) {
      fullAddr += `, ${rawLines[i + 1].trim()}`;
      i++;
    }

    const dedupeKey = normalizeAddressKey(fullAddr);
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      results.push({ rawAddress: fullAddr, zone: '', note: '', packages: 1 });
    }
  }

  return results;
}

/**
 * Parse bulk pasted text (one address per line or semicolon-separated).
 */
export function parseBulkPastedAddresses(text) {
  if (!text) return [];
  return String(text)
    .split(/\r?\n|;/)
    .map((line) =>
      line
        .trim()
        .replace(/^\d{1,3}[.)]\s+(?=[NSEW]?\d{1,6}\s)/i, '')
        .replace(/^[-•*]\s+/, '')
        .trim()
    )
    .filter((line) => line.length >= 3)
    .map((line) => parseVoiceOrRawLine(line))
    .filter(Boolean);
}

/**
 * Build a navigation link to a saved lat/lon point (the return hub),
 * honoring the user's nav app choice (Waze / Google Maps / Android direct intent).
 */
export function buildCoordsNavUrl(coords, options = {}) {
  if (!coords || typeof coords.lat !== 'number' || typeof coords.lon !== 'number') {
    return 'https://www.google.com/maps';
  }
  const ll = `${coords.lat.toFixed(6)},${coords.lon.toFixed(6)}`;
  if (options.navApp === 'waze') {
    return `https://waze.com/ul?ll=${ll}&navigate=yes`;
  }
  if (options.useDirectIntent) {
    return `google.navigation:q=${ll}&mode=d`;
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${ll}&travelmode=driving`;
}

/* ==========================================
   DUPLICATE STOPS (checked before optimizing)
   ========================================== */
function metersBetween(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Two stops are the same place if the addresses read the same, or if they share
 * house number + unit and their map pins are within ~30 m (catches misheard street names).
 */
export function stopsLikelyDuplicate(a, b) {
  if (!a || !b) return false;
  if (addressesLikelySame(a.rawAddress, b.rawAddress)) return true;
  const hasCoords = (s) => typeof s.lat === 'number' && typeof s.lon === 'number';
  if (!hasCoords(a) || !hasCoords(b)) return false;
  const da = parseDisplayAddress(a.rawAddress, '');
  const db = parseDisplayAddress(b.rawAddress, '');
  if (da.houseNumber === 'STOP' || db.houseNumber === 'STOP') return false;
  const house = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!house(da.houseNumber) || house(da.houseNumber) !== house(db.houseNumber)) return false;
  if (bareUnit(da.unit) !== bareUnit(db.unit)) return false;
  return metersBetween(a, b) <= 30;
}

/** Group stops that look like the same place. Returns only groups of 2+, in list order. */
export function findDuplicateStopGroups(stops) {
  const list = stops || [];
  const groupOf = new Map();
  const groups = [];
  for (let i = 0; i < list.length; i++) {
    if (groupOf.has(i)) continue;
    const group = [i];
    groupOf.set(i, group);
    for (let j = i + 1; j < list.length; j++) {
      if (groupOf.has(j)) continue;
      if (group.some((k) => stopsLikelyDuplicate(list[k], list[j]))) {
        group.push(j);
        groupOf.set(j, group);
      }
    }
    if (group.length > 1) groups.push(group.map((k) => list[k]));
  }
  return groups;
}
