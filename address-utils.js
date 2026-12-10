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

  const inlineUnitMatch = streetPart.match(/^(.*?)\s+((?:apt|apartment|ste|suite|unit|lot|bldg|fl|#)\s*#?\s*[\w-]+)$/i);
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
export function buildFullAddressQuery(stop, areaLabel = '') {
  const raw = String(stop?.rawAddress || '').trim();
  if (!raw) return '';
  if (!areaLabel || hasExplicitLocality(raw)) {
    return raw;
  }
  return `${raw}, ${areaLabel}`;
}

/**
 * Build SINGLE-STOP navigation link for either Google Maps or Waze.
 * - Google Maps: Uses `/maps/search/?api=1&query=...` (normal single-pin map view, never multi-stop)
 *   or `google.navigation:q=...` when useDirectIntent is enabled.
 * - Waze: Uses `https://waze.com/ul?q=...&navigate=yes` (stripping Apt/Suite tokens so Waze locates the street cleanly).
 */
export function buildSingleStopMapsUrl(stop, areaLabel = '', options = false) {
  const dest = buildFullAddressQuery(stop, areaLabel);
  if (!dest) return 'https://www.google.com/maps';

  const navApp = typeof options === 'object' && options !== null ? (options.navApp || 'google') : 'google';
  const useDirectIntent = typeof options === 'boolean' ? options : Boolean(options?.useDirectIntent);

  if (navApp === 'waze') {
    const cleanWazeDest = dest
      .replace(/\b(?:apt|apartment|ste|suite|unit|bldg|building|fl|floor|rm|room|lot|spc|#)\s*#?\s*[\w-]+/gi, '')
      .replace(/\s+,/g, ',')
      .replace(/,\s*,/g, ',')
      .replace(/\s+/g, ' ')
      .trim();
    return `https://waze.com/ul?q=${encodeURIComponent(cleanWazeDest || dest)}&navigate=yes`;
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
    .map((s) => buildFullAddressQuery(s, areaLabel))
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
    return /^(?:APT|APARTMENT|STE|SUITE|UNIT|BLDG|FL|FLOOR|LOT|#)\s*[\w-]{1,8}$/i.test(line.trim());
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
