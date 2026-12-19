// Address text helpers: voice/typed line parsing, HUD display parts, duplicate detection,
// per-package car zones, navigation links (Maps / Waze / Batch) and manifest/OCR text parsing.

import { haversineKm, US_STATE_CODES } from './common.js';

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
  NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW'
};
// Unit labels shown short on the HUD (street words are never shortened this way: "Apartment Way")
const UNIT_ABBREV = { APARTMENT: 'APT', SUITE: 'STE', BUILDING: 'BLDG', FLOOR: 'FL', ROOM: 'RM', SPACE: 'SPC' };

/* ==========================================
   UNITS (apartment, suite, space…) — THE ONE LIST
   Every unit check in the app (HUD display, navigation text, lookup text, duplicate detection,
   OCR) is built from UNIT_LABELS, so they can never disagree. Add a new unit word here only.
   ========================================== */
const UNIT_LABELS = ['apt', 'apartment', 'ste', 'suite', 'unit', 'bldg', 'building', 'floor', 'fl', 'rm', 'room', 'lot', 'spc', 'space', 'box'];
// "PO Box" / "P.O. Box" is one unit label (packages to a post office box)
const PO_BOX = String.raw`p\.?\s*o\.?\s*box\b\.?`;

// A unit label must be a whole word ("Fl 2", "Ste B", "# 4"), so street names that merely
// start with those letters ("Florentine", "Stewart", "Lotus") are never treated as units.
// "FL" followed by a ZIP is the state of Florida, not a floor.
const UNIT_WORD = String.raw`(?:${PO_BOX}|(?:${UNIT_LABELS.filter((w) => w !== 'fl').join('|')})\b\.?|fl\b(?!\.?\s*\d{5}\b)\.?|#)`;
// The unit's value has a digit ("4", "12B", "100-A") or is a single letter ("B"). So street names
// that use those words ("Space Center Blvd", "Unit Rd", "Lot Ln") stay street names.
const UNIT_VALUE = String.raw`#?\s*(?:[\w-]*\d[\w-]*|[A-Za-z](?![\w-]))`;
const UNIT = String.raw`${UNIT_WORD}\s*${UNIT_VALUE}`;
const UNIT_TOKEN_RE = new RegExp(String.raw`(?:^|\s)${UNIT}`, 'gi');
const UNIT_ONLY_RE = new RegExp(String.raw`^${UNIT}$`, 'i'); // a whole part/line that is just a unit
const UNIT_START_RE = new RegExp(String.raw`^${UNIT}(?:\s|$)`, 'i'); // a comma part that starts with a unit
const UNIT_AT_END_RE = new RegExp(String.raw`^(.*?)\s+(${UNIT})$`, 'i'); // "123 Main St Apt 4"
const UNIT_LABEL_RE = new RegExp(String.raw`(?:\bp\.?\s*o\.?\s*)?\b(?:${UNIT_LABELS.join('|')})\b`, 'g');
// After a comma or a street ending, the unit's value can be any single word ("Apt Rear", "Unit PH")
const UNIT_LOOSE = String.raw`${UNIT_WORD}\s*#?\s*[\w-]+`;
const UNIT_AFTER_SUFFIX_RE = new RegExp(String.raw`^(.*\b(?:${[...STREET_SUFFIXES].join('|')}))\.?\s+(${UNIT_LOOSE})$`, 'i');
const UNIT_PART_RE = new RegExp(String.raw`^(?:${UNIT_LOOSE}|${UNIT})$`, 'i');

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

  const { address, unit } = splitUnit(text);
  return { rawAddress: address, unit, zone, note, packages: 1 };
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
    if (UNIT_START_RE.test(p)) {
      extractedUnit = extractedUnit ? `${extractedUnit} ${p}` : p;
    } else {
      remainingCityParts.push(p);
    }
  }

  if (remainingCityParts.length === 0) {
    const inlineCityZip = streetPart.match(new RegExp(String.raw`^(.*?\b(?:ST|STREET|AVE|AVENUE|RD|ROAD|DR|DRIVE|LN|LANE|CT|COURT|PL|PLACE|BLVD|WAY|CIR|TER|PKWY|HWY|TRL|LOOP)(?:\s+${UNIT})?)\s+([A-Za-z][A-Za-z\s]{1,22}\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?)$`, 'i'));
    if (inlineCityZip) {
      streetPart = inlineCityZip[1].trim();
      remainingCityParts.push(inlineCityZip[2].trim());
    } else {
      // A bare ZIP (or "ST ZIP") at the end, e.g. voice "8306 N Viewcrest 86315": it isn't part of
      // the street (navDestination drops it the same way).
      const tailZip = streetPart.match(/^(.*?\S)\s+((?:[A-Za-z]{2}\s+)?\d{5}(?:-\d{4})?)$/);
      if (tailZip && /\s/.test(tailZip[1]) && (!/^[A-Za-z]{2}\s/.test(tailZip[2]) || US_STATE_CODES.has(tailZip[2].slice(0, 2).toUpperCase()))) {
        streetPart = tailZip[1].trim();
        remainingCityParts.push(tailZip[2].trim());
      }
    }
  }

  const inlineUnitMatch = streetPart.match(UNIT_AT_END_RE);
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

  const formattedUnit = formatUnit(extractedUnit);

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

/** A unit as the HUD shows it: upper case, long labels shortened ("Apartment b" → "APT B"). */
export function formatUnit(unit) {
  return String(unit || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
    .replace(/\b(APARTMENT|SUITE|BUILDING|FLOOR|ROOM|SPACE)\b/g, (w) => UNIT_ABBREV[w]);
}

/**
 * Split a spoken or typed address into street address + unit:
 * "8183 E Florentine Rd Apt B" → { address: "8183 E Florentine Rd", unit: "Apt B" }.
 * The end of the address is the unit when it starts with a unit word (UNIT_LABELS) and either
 *  (a) comes right after a street ending (St, Rd, Dr…) — then any one-word value counts
 *      ("Happy Dr Apt Rear", "Main St Unit PH"); or
 *  (b) its value is a number or a single letter ("N Sunset Ridge Spc 12", "Sage Vista Apt B").
 * A comma part that is a unit ("…, Ste B, Prescott Valley") is split out the same way.
 * Anything else stays in the address (unit ''), and the driver fixes it in the confirm popup.
 */
export function splitUnit(text) {
  const clean = String(text || '').trim().replace(/\s+/g, ' ');
  if (!clean) return { address: '', unit: '' };

  const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
  const unitPart = parts.findIndex((p, i) => i > 0 && UNIT_PART_RE.test(p));
  if (unitPart > 0) {
    return { address: parts.filter((_, i) => i !== unitPart).join(', '), unit: parts[unitPart] };
  }

  const [street, ...rest] = parts;
  const tail = rest.length ? `, ${rest.join(', ')}` : '';
  const afterSuffix = street.match(UNIT_AFTER_SUFFIX_RE);
  if (afterSuffix) return { address: `${afterSuffix[1].trim()}${tail}`, unit: afterSuffix[2].trim() };
  const atEnd = street.match(UNIT_AT_END_RE);
  if (atEnd && /\s/.test(atEnd[1].trim())) return { address: `${atEnd[1].trim()}${tail}`, unit: atEnd[2].trim() };
  return { address: clean, unit: '' };
}

/**
 * HUD parts for a stop: like parseDisplayAddress, but a stop's own Unit field (v1.29) wins over a
 * unit written inside its address (stops added before the Unit field).
 */
export function stopDisplay(stop, defaultArea = '') {
  const d = parseDisplayAddress(stop?.rawAddress, defaultArea);
  if (stop?.unit) d.unit = formatUnit(stop.unit);
  return d;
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
    .replace(UNIT_LABEL_RE, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Looser "is this probably the same delivery address?" check used for the duplicate prompt.
 * Tolerates a missing direction ("8120 Florentine Rd" vs "8120 E Florentine Rd"), a missing
 * street suffix, and different unit labels ("Ste B" vs "#B"). Never matches when both sides
 * give a direction or suffix and they differ ("100 N Main" is not "100 S Main").
 * unitA / unitB: the stops' Unit fields, when they have one.
 */
export function addressesLikelySame(rawA, rawB, unitA = '', unitB = '') {
  const a = parseDisplayAddress(rawA, '');
  const b = parseDisplayAddress(rawB, '');
  // A stop's own Unit field (v1.29) wins over a unit written inside its address
  if (unitA) a.unit = unitA;
  if (unitB) b.unit = unitB;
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

/**
 * The car-zone buttons on screen (v1.33). BACK L and BACK R have no button of their own:
 * tap BACK for BACK, or hold BACK and slide left / right for BACK L / BACK R.
 * Saved values are still the five CAR_ZONES.
 */
export const ZONE_BUTTONS = ['FRONT', 'BACK', 'TRUNK'];
export const BACK_ZONES = ['BACK L', 'BACK', 'BACK R'];

/** The button a saved zone belongs to ('BACK L' → 'BACK'); other zones are their own button. */
export function zoneButtonFor(zone) {
  return BACK_ZONES.includes(zone) ? 'BACK' : zone;
}

/** Hold-and-slide on BACK: how far the thumb moved sideways (px) → the zone it picks. */
export function backZoneForSlide(dx, threshold = 32) {
  if (dx <= -threshold) return 'BACK L';
  if (dx >= threshold) return 'BACK R';
  return 'BACK';
}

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
 * The Route City box, cut down to the town and state only.
 * Its ZIP is dropped (GPS once filled in "Yavapai County, AZ 86341" — a Sedona PO Box ZIP — for
 * Prescott Valley, and nothing matched), and so is a county name. "Yavapai County, AZ 86341" → "AZ".
 */
export function areaHint(areaLabel = '') {
  const parts = String(areaLabel || '')
    .split(',')
    .map((p) => p.replace(/\b\d{5}(?:-\d{4})?\b/g, '').trim())
    .filter((p) => p && !/\bcounty\b/i.test(p));
  return parts.join(', ');
}

/**
 * NAVIGATION ADDRESS: house number + street + town and state, e.g.
 * "2900 W Spirit Ln, Prescott, AZ". No ZIP (a wrong ZIP made Maps fail), no unit, no coordinates
 * (Waze then showed block ranges). Never depends on lookups.
 * Changed 2026-12-17 after a field failure: with the street alone, Google Maps sent
 * "2900 W Spirit Ln" to Spirit Trail in Sedona and a Thumb Butte Rd address to the road itself.
 * The town comes from the address if it has one, otherwise from the Route City.
 */
export function navDestination(stop, areaLabel = '') {
  const raw = String(stop?.rawAddress || '').trim();
  if (!raw) return '';
  let street = raw.split(',')[0];
  street = street.replace(/\s+[A-Za-z]{2}\s+\d{5}(?:-\d{4})?\s*$/, '').replace(/\s+\d{5}(?:-\d{4})?\s*$/, '');
  street = stripUnitDesignators(street).replace(/\s{2,}/g, ' ').trim();
  if (!street) return raw;

  // Town from the address itself ("…, Prescott, AZ 86305" or "… Prescott AZ 86305"), else Route City.
  let ownTown = areaHint(parseDisplayAddress(raw).cityLine);
  const inline = ownTown.match(/^([A-Za-z][A-Za-z\s]*?)\s+([A-Za-z]{2})$/);
  if (inline && !raw.includes(',')) {
    // "500 Iron Springs Rd Prescott AZ 86305": the town is still on the end of the street.
    ownTown = `${inline[1]}, ${inline[2].toUpperCase()}`;
    const tail = new RegExp(`\\s+${inline[1].replace(/\s+/g, '\\s+')}$`, 'i');
    street = street.replace(tail, '').trim();
  }
  const routeTown = areaHint(areaLabel);
  const isStateOnly = (t) => /^[A-Za-z]{2}$/.test(t.trim());
  const town = ownTown && !isStateOnly(ownTown) ? ownTown : routeTown || ownTown;
  return town ? `${street}, ${town}` : street;
}

/** Google's Place ID for a stop (saved by a Google lookup or a picked suggestion), or ''. */
function placeIdOf(stop) {
  const id = String(stop?.placeId || '').trim();
  return /^[A-Za-z0-9_-]{10,}$/.test(id) ? id : '';
}

/**
 * Single-stop link: Google Maps search (`/maps/search/?api=1&query=`, plus `query_place_id` when
 * the stop has a Google Place ID: Google goes to that exact place and uses the text only if it
 * can't find the ID), or Waze (`waze.com/ul?q=…&navigate=yes`; Waze has no Place IDs).
 * Auto-start (useDirectIntent): a stop with a Place ID gets a Directions link with
 * `destination_place_id` and `dir_action=navigate` (starts turn-by-turn, v1.32). The old Android
 * `google.navigation:q=` link takes no Place ID, and on 2026-12-18 it sent a Google-picked
 * "2905 W Spirit Ln, Prescott" stop to Spirit Trail in Sedona. Stops without a Place ID keep it.
 */
export function buildSingleStopMapsUrl(stop, areaLabel = '', options = {}) {
  const dest = navDestination(stop, areaLabel);
  if (!dest) return 'https://www.google.com/maps';

  const navApp = options?.navApp || 'google';
  const useDirectIntent = Boolean(options?.useDirectIntent);

  if (navApp === 'waze') {
    return `https://waze.com/ul?q=${encodeURIComponent(dest)}&navigate=yes`;
  }

  const pid = placeIdOf(stop);
  if (useDirectIntent) {
    if (pid) {
      return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}&destination_place_id=${encodeURIComponent(pid)}&travelmode=driving&dir_action=navigate`;
    }
    return `google.navigation:q=${encodeURIComponent(dest)}&mode=d`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(dest)}${pid ? `&query_place_id=${encodeURIComponent(pid)}` : ''}`;
}

/**
 * Build Google Maps MULTI-STOP Batch URL for up to 10 stops.
 * Place IDs: `destination_place_id` / `origin_place_id` when that stop has one;
 * `waypoint_place_ids` only when every waypoint has one (Google pairs them one-to-one).
 * Always passes an explicit fresh `origin=` and `%7C`-encoded `waypoints=` so Android Google Maps
 * clears any old multi-stop session and loads all stops in the new batch cleanly.
 */
export function buildBatchMapsUrl(stopsBatch, areaLabel = '', gpsCoords = null) {
  const valid = (stopsBatch || [])
    .map((s) => ({ text: navDestination(s, areaLabel), pid: placeIdOf(s) }))
    .filter((v) => v.text)
    .slice(0, 10);

  if (valid.length === 0) return 'https://www.google.com/maps';
  if (valid.length === 1) {
    const only = valid[0];
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(only.text)}${only.pid ? `&query_place_id=${encodeURIComponent(only.pid)}` : ''}`;
  }

  let origin = '';
  let originPid = '';
  let waypointsList = [];
  const destination = valid[valid.length - 1];

  if (gpsCoords && typeof gpsCoords.lat === 'number' && typeof gpsCoords.lon === 'number') {
    origin = `${gpsCoords.lat.toFixed(6)},${gpsCoords.lon.toFixed(6)}`;
    waypointsList = valid.slice(0, -1);
  } else {
    // Explicit Stop 1 as origin so Google Maps still builds a clean multi-stop route wiping old stops
    origin = valid[0].text;
    originPid = valid[0].pid;
    waypointsList = valid.slice(1, -1);
  }

  let url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}`;
  if (originPid) url += `&origin_place_id=${encodeURIComponent(originPid)}`;
  url += `&destination=${encodeURIComponent(destination.text)}`;
  if (destination.pid) url += `&destination_place_id=${encodeURIComponent(destination.pid)}`;
  url += '&travelmode=driving';
  if (waypointsList.length > 0) {
    url += `&waypoints=${waypointsList.map((w) => encodeURIComponent(w.text)).join('%7C')}`;
    if (waypointsList.every((w) => w.pid)) {
      url += `&waypoint_place_ids=${waypointsList.map((w) => encodeURIComponent(w.pid)).join('%7C')}`;
    }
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
    return US_STATE_CODES.has(m[2].toUpperCase());
  };

  const isUnitLine = (line) => {
    return UNIT_ONLY_RE.test(line.trim());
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

/* ==========================================
   MANIFEST IMPORT (paste, .txt or .csv) — addresses only
   A plain function (text in → stops out) so a future back-end push can reuse it. No car zones
   are read ("Front St" stays a street); zones, notes and packages are added afterwards.
   ========================================== */

/** Split one CSV line into cells (handles "quoted, cells" and "" inside quotes). */
function csvCells(line) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { cells.push(cell.trim()); cell = ''; }
    else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

const MANIFEST_COLUMNS = {
  address: ['address', 'street', 'street address', 'address1', 'address 1', 'address line 1'],
  unit: ['unit', 'apt', 'apartment', 'suite', 'ste', 'address2', 'address 2', 'address line 2']
};

/**
 * Read a manifest: one address per line written normally, or a CSV whose header row names the
 * columns `address,unit,city,state,zip` (only `address` is required; city / state / zip are
 * accepted and ignored). Each row is one package: repeated rows become extra packages when added.
 * Returns { items: [{ rawAddress, unit, zone: '', note: '', packages: 1 }], skipped: [line…] }
 * (skipped = lines with no house number).
 */
export function parseManifest(text) {
  const lines = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const items = [];
  const skipped = [];
  if (lines.length === 0) return { items, skipped };

  const header = csvCells(lines[0]).map((c) => c.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim());
  const col = (names) => header.findIndex((h) => names.includes(h));
  const addressCol = col(MANIFEST_COLUMNS.address);
  const isCsv = addressCol !== -1;
  const unitCol = isCsv ? col(MANIFEST_COLUMNS.unit) : -1;

  for (const line of isCsv ? lines.slice(1) : lines) {
    let address;
    let unit = '';
    if (isCsv) {
      const cells = csvCells(line);
      address = cells[addressCol] || '';
      unit = unitCol !== -1 ? cells[unitCol] || '' : '';
    } else {
      address = line
        .replace(/^\d{1,3}[.)]\s+(?=[NSEW]?\d{1,6}\s)/i, '') // "1. 123 Main St" numbering
        .replace(/^[-•*]\s+/, ''); // bullets
    }
    address = address.replace(/\s+/g, ' ').trim();
    if (!/^\d+[A-Za-z]?(?:-\d+)?\s+\S/.test(address)) {
      if (address || unit) skipped.push(isCsv ? address || line.replace(/[,\s]+$/, '') : line);
      continue;
    }
    if (!unit) ({ address, unit } = splitUnit(address));
    items.push({ rawAddress: address, unit: unit.trim(), zone: '', note: '', packages: 1 });
  }
  return { items, skipped };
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
  return haversineKm(a.lat, a.lon, b.lat, b.lon) * 1000;
}

/**
 * Two stops are the same place if the addresses read the same, or if they share
 * house number + unit and their map pins are within ~30 m (catches misheard street names).
 */
export function stopsLikelyDuplicate(a, b) {
  if (!a || !b) return false;
  if (addressesLikelySame(a.rawAddress, b.rawAddress, a.unit, b.unit)) return true;
  const hasCoords = (s) => typeof s.lat === 'number' && typeof s.lon === 'number';
  if (!hasCoords(a) || !hasCoords(b)) return false;
  const da = stopDisplay(a);
  const db = stopDisplay(b);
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
