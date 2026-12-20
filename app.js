import {
  parseDisplayAddress,
  stopDisplay,
  splitUnit,
  isSameStreet,
  buildSingleStopMapsUrl,
  buildBatchMapsUrl,
  buildCoordsNavUrl,
  parseManifest,
  addressesLikelySame,
  findDuplicateStopGroups,
  CAR_ZONES,
  ZONE_BUTTONS,
  BACK_ZONES,
  zoneButtonFor,
  backZoneForSlide,
  getPkgZones,
  syncStopPackages,
  addPackagesToStop,
  setStopPackageCount,
  zoneSummary
} from './address-utils.js';

import {
  scanPhotosForAddresses,
  VoiceStopLoader,
  playFeedbackTone,
  testGeminiKey
} from './scanner.js';

import { routeCoverage } from './common.js';

// Route optimization module: stops + settings in, ordered stops out. No lookups inside.
import { optimizeRemainingStops } from './optimizer.js';

// Address lookup module: address in, location + verified/not verified out. All lookup services live there.
import {
  setGoogleMapsKey,
  hasGoogleKey,
  lookupAddresses,
  suggestAddresses,
  resolveSuggestion,
  newSuggestSession,
  testGoogleKey,
  googleProblem,
  setLookupRangeMiles,
  areaHint,
  getCurrentGPSPosition,
  detectArea
} from './address-lookup.js';

const STORAGE_KEY = 'routehud_state_v1';
// Shift logs live under their own key so the frequently-saved route state stays small,
// and a full log history can never block saving a delivery.
const LOGS_KEY = 'routehud_logs_v1';
// When the last backup file was downloaded (its own key, so the route/log shapes don't change)
const BACKUP_META_KEY = 'routehud_backup_meta_v1';
const BACKUP_FILE_NAME = 'ENKI-Route-backup.json';

// Carriers: saved value → name in Settings and the Log, short code on the header badge (max 4
// letters, so the header never crowds), badge dot colour. 'None' hides the badge.
const CARRIERS = {
  'UPS': { name: 'UPS', code: 'UPS', color: '#f59e0b' },
  'Amazon Flex': { name: 'Amazon Flex', code: 'AMZF', color: '#38bdf8' },
  'Amazon': { name: 'Amazon', code: 'AMZ', color: '#fb923c' },
  'FedEx': { name: 'FedEx', code: 'FED', color: '#a78bfa' },
  'USPS': { name: 'USPS', code: 'USPS', color: '#60a5fa' },
  'DHL': { name: 'DHL', code: 'DHL', color: '#fbbf24' },
  'Courier': { name: 'Independent', code: 'IND', color: '#94a3b8' }
};
const carrierName = (value) => CARRIERS[value]?.name || value || '';

// Demo stops come already verified (source 'demo'), so their pins never depend on a live lookup.
const SAMPLE_STOPS = [
  { rawAddress: '8120 E Florentine Rd', zone: 'FRONT', pkgZones: ['FRONT', 'TRUNK'], note: 'Porch pillar', packages: 2, lat: 34.5994, lon: -112.3156, addrCheck: 'ok', addrSource: 'demo' },
  { rawAddress: '8183 E Florentine Rd', zone: 'FRONT', note: '', packages: 1, lat: 34.5991, lon: -112.3141, addrCheck: 'ok', addrSource: 'demo' },
  { rawAddress: '7501 E Civic Cir', zone: 'BACK L', note: 'Shelf #2410', packages: 1, lat: 34.6024, lon: -112.3278, addrCheck: 'ok', addrSource: 'demo' },
  { rawAddress: '3264 N Glassford Hill Rd, Ste B', zone: 'BACK R', note: 'Side entrance', packages: 3, lat: 34.6038, lon: -112.3335, addrCheck: 'ok', addrSource: 'demo' },
  { rawAddress: '7840 E Lakeshore Dr', zone: 'TRUNK', note: 'Heavy box', packages: 1, lat: 34.5960, lon: -112.3214, addrCheck: 'ok', addrSource: 'demo' },
  { rawAddress: '3787 N Robert Rd', zone: 'TRUNK', note: '', packages: 1, lat: 34.6098, lon: -112.3159, addrCheck: 'ok', addrSource: 'demo' }
];

const SUN_SVG = `<svg class="icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path></svg>`;
// Small icons for the Drive progress strip (stop number, stops left, packages left, shift time)
const STAT_ICONS = {
  pin: '<svg class="hud-stat-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  flag: '<svg class="hud-stat-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/></svg>',
  box: '<svg class="hud-stat-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5"/><path d="M12 13v8"/></svg>',
  clock: '<svg class="hud-stat-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>'
};
const MOON_SVG = `<svg class="icon" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`;
const BOX_SVG = `<svg viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"></path><path d="m3.3 7 8.7 5 8.7-5"></path><path d="M12 22V12"></path></svg>`;
const GRIP_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><circle cx="5" cy="3.5" r="1.3"/><circle cx="11" cy="3.5" r="1.3"/><circle cx="5" cy="8" r="1.3"/><circle cx="11" cy="8" r="1.3"/><circle cx="5" cy="12.5" r="1.3"/><circle cx="11" cy="12.5" r="1.3"/></svg>`;

/* ==========================================
   SETTINGS — every setting in one table: its default, which saved values are accepted, and the
   form field that edits it (on the Settings screen, or the Advanced screen for API keys).
   Loading, saving, both screens and backups all read this table: a new setting is one line
   here plus its field in index.html.
   ========================================== */
const isBool = (v) => typeof v === 'boolean';
const isString = (v) => typeof v === 'string';
const SETTINGS = [
  { key: 'theme', def: 'night', ok: (v) => v === 'day' || v === 'night' }, // the header's sun/moon button
  { key: 'navApp', def: 'google', ok: (v) => v === 'google' || v === 'waze', field: 'nav-app-select' },
  { key: 'carrier', def: 'UPS', ok: isString, field: 'carrier-select' },
  { key: 'confirmWhenAdding', def: true, ok: isBool, field: 'confirm-add-toggle' },
  { key: 'optLockClosestFirst', def: true, ok: isBool, field: 'opt-closest-first-toggle' },
  { key: 'optGroupStreets', def: true, ok: isBool, field: 'opt-group-streets-toggle' },
  { key: 'optTighten', def: true, ok: isBool, field: 'opt-tighten-toggle' },
  { key: 'optStartFrom', def: 'gps', ok: (v) => v === 'gps' || v === 'first', field: 'opt-start-select' },
  { key: 'optRoundTrip', def: false, ok: isBool, field: 'opt-end-select', toField: (v) => (v ? 'loop' : 'open'), fromField: (v) => v === 'loop' },
  { key: 'useDirectIntent', def: false, ok: isBool, field: 'direct-intent-toggle' },
  { key: 'lookupRangeMiles', def: 40, ok: (v) => Number.isFinite(v) && v >= 1 && v <= 200, field: 'lookup-range-input', fromField: (v) => Math.round(Number(v)) },
  // API keys: on the Advanced screen; stay on the phone, never in backup files
  { key: 'googleMapsKey', def: '', ok: isString, field: 'google-maps-key-input', screen: 'advanced', secret: true, fromField: (v) => v.trim() },
  { key: 'geminiApiKey', def: '', ok: isString, field: 'gemini-key-input', screen: 'advanced', secret: true, fromField: (v) => v.trim() }
];

/** Put the saved settings into one screen's fields ('settings' or 'advanced'). */
function fillSettingsForm(screen) {
  for (const s of SETTINGS) {
    if (!s.field || (s.screen || 'settings') !== screen) continue;
    const el = document.getElementById(s.field);
    if (!el) continue;
    const v = s.toField ? s.toField(state[s.key]) : state[s.key];
    if (el.type === 'checkbox') el.checked = Boolean(v);
    else el.value = String(v ?? '');
  }
}

/** Read one screen's fields into the settings. A value that isn't allowed keeps the old one. Returns the keys that changed. */
function readSettingsForm(screen) {
  const changed = [];
  for (const s of SETTINGS) {
    if (!s.field || (s.screen || 'settings') !== screen) continue;
    const el = document.getElementById(s.field);
    if (!el) continue;
    const raw = el.type === 'checkbox' ? el.checked : el.value;
    const v = s.fromField ? s.fromField(raw) : raw;
    if (!s.ok(v) || v === state[s.key]) continue;
    state[s.key] = v;
    changed.push(s.key);
  }
  return changed;
}

// App State (settings come from the table above)
const state = {
  stops: [],
  shiftLogs: [],
  shiftStartedAt: null,
  activeStopId: null,
  areaLabel: '',
  gpsCoords: null,
  returnHub: null, // { lat, lon } when the 📌 return-here pin is on
  controlsCollapsed: false, // Stops screen: Add Stops + Route & Shift Controls hidden (v1.34)
  ...Object.fromEntries(SETTINGS.map((s) => [s.key, s.def])),
  currentView: 'drive'
};

let wakeLockSentinel = null;
let toastTimer = null;

// Edit / Verify-Add Modal State
let modalMode = 'edit'; // 'edit' | 'confirm-add'
let editingStopId = null;
// One entry per package at the stop being edited ('' = not placed)
let editingPkgZones = [''];
let confirmAddResumeVoice = false;

// What the most recent add did, so voice "undo" reverses exactly that
// ({ type: 'add', stopId } or { type: 'merge', stopId, before }).
let lastAddActions = [];
let lastSaveWarningAt = 0;

let pendingOcrItems = [];
let leafletMap = null;
let leafletLayerGroup = null;
// Fit the map to the pins the next time it's drawn (when Preview opens), not on every redraw
let fitMapOnNextDraw = true;
let voiceLoaderInstance = null;
// A delivered stop opened in the Drive view (from the Stops list or a map pin), so the driver can
// Undeliver it with the big button and head straight back there. Cleared when leaving Drive.
let viewingDeliveredId = null;

// App version shown on the start screen and in Settings: "1.N".
// N is the release number and must match CACHE_NAME in sw.js (enki-route-vN).
const APP_VERSION = '1.34';

function uid() {
  return 's_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderPkgBadge(count, small = false) {
  const num = Math.max(1, parseInt(count, 10) || 1);
  return `<span class="pkg-badge ${small ? 'pkg-badge-sm' : ''}" title="${num} package${num > 1 ? 's' : ''}">${BOX_SVG}<span>${num}</span></span>`;
}

function formatDuration(ms, { includeSeconds = true } = {}) {
  if (typeof ms !== 'number' || Number.isNaN(ms) || ms < 0) return '0s';
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  if (hrs > 0) {
    return `${hrs}h ${mins}m`;
  }
  if (mins > 0) {
    return includeSeconds ? `${mins}m ${secs}s` : `${mins}m`;
  }
  return `${secs}s`;
}

function formatClockTime(epochOrIso) {
  if (!epochOrIso) return '';
  const dt = new Date(epochOrIso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/* ==========================================
   PERSISTENCE, THEME & CARRIER INDICATOR
   ========================================== */
function loadState() {
  let migrateLogsAfterLoad = false;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (Array.isArray(saved.stops)) {
      // syncStopPackages also migrates stops saved before per-package zones existed
      state.stops = saved.stops.map((s) => syncStopPackages({ ...s, note: s.note || '' }));
    }
    let logsFromOwnKey = null;
    try {
      const rawLogs = localStorage.getItem(LOGS_KEY);
      if (rawLogs) logsFromOwnKey = JSON.parse(rawLogs);
    } catch {
      logsFromOwnKey = null;
    }
    if (Array.isArray(logsFromOwnKey)) {
      state.shiftLogs = logsFromOwnKey;
    } else if (Array.isArray(saved.shiftLogs)) {
      // One-time migration: logs used to be stored inside the main state key
      state.shiftLogs = saved.shiftLogs;
      migrateLogsAfterLoad = true;
    }
    if (typeof saved.shiftStartedAt === 'number') state.shiftStartedAt = saved.shiftStartedAt;
    if (saved.activeStopId) state.activeStopId = saved.activeStopId;
    if (typeof saved.areaLabel === 'string') state.areaLabel = saved.areaLabel;
    if (saved.gpsCoords) state.gpsCoords = saved.gpsCoords;
    if (saved.returnHub && typeof saved.returnHub.lat === 'number' && typeof saved.returnHub.lon === 'number') {
      state.returnHub = saved.returnHub;
    }
    // v1.34, optional: older saves have none, so the controls start shown
    if (typeof saved.controlsCollapsed === 'boolean') state.controlsCollapsed = saved.controlsCollapsed;
    for (const setting of SETTINGS) {
      if (setting.ok(saved[setting.key])) state[setting.key] = saved[setting.key];
    }
  } catch {
    // ignore corrupt storage
  }
  // Move logs to their own key only after every setting is loaded, so the rewrite keeps them
  if (migrateLogsAfterLoad && saveLogs()) saveState();
  // Backfill shiftStartedAt if active stops already exist from an earlier session
  if (state.stops.length > 0 && !state.shiftStartedAt) {
    const earliestDelivery = state.stops
      .filter((s) => typeof s.deliveredAt === 'number')
      .reduce((min, s) => Math.min(min, s.deliveredAt), Infinity);
    state.shiftStartedAt = Number.isFinite(earliestDelivery) ? earliestDelivery : Date.now();
  }
  ensureValidActiveStop();
}

/**
 * Persistent banner (not a toast) while saves are failing, so the warning can't be
 * covered by the next "Delivered" message. Cleared automatically once a save works.
 */
function setSaveWarning(message) {
  let banner = document.getElementById('save-warning-banner');
  if (!message) {
    banner?.remove();
    return;
  }
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'save-warning-banner';
    banner.className = 'save-warning-banner';
    banner.setAttribute('role', 'alert');
    document.body.appendChild(banner);
  }
  banner.textContent = message;
}

function warnSaveFailed(message) {
  setSaveWarning(message);
  const now = Date.now();
  if (now - lastSaveWarningAt < 30000) return;
  lastSaveWarningAt = now;
  navigator.vibrate?.([80, 60, 80]);
}

/** Save the active route and settings. Returns false (and warns) if the phone refused the write. */
function saveState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        stops: state.stops,
        shiftStartedAt: state.shiftStartedAt,
        activeStopId: state.activeStopId,
        areaLabel: state.areaLabel,
        gpsCoords: state.gpsCoords,
        returnHub: state.returnHub,
        controlsCollapsed: state.controlsCollapsed,
        ...Object.fromEntries(SETTINGS.map((setting) => [setting.key, state[setting.key]]))
      })
    );
    setSaveWarning(null);
    return true;
  } catch {
    warnSaveFailed('⚠ Could not save route — phone storage is full. Delete old shifts in the Log tab.');
    return false;
  }
}

/**
 * Save shift logs. If storage is full, drops the oldest logs until it fits so the
 * newest shift is never lost, and tells the driver how many were removed.
 */
function saveLogs() {
  let removed = 0;
  while (true) {
    try {
      localStorage.setItem(LOGS_KEY, JSON.stringify(state.shiftLogs));
      if (removed > 0) {
        showToast(`Storage full — removed ${removed} oldest shift log${removed > 1 ? 's' : ''}`);
      }
      return true;
    } catch {
      if (state.shiftLogs.length <= 1) {
        warnSaveFailed('⚠ Could not save shift log — phone storage is full.');
        return false;
      }
      state.shiftLogs.pop();
      removed++;
    }
  }
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.theme === 'day' ? 'day' : 'night');
  const btn = document.getElementById('theme-toggle-btn');
  if (btn) {
    btn.innerHTML = state.theme === 'day' ? MOON_SVG : SUN_SVG;
    btn.title = state.theme === 'day' ? 'Switch to Night Theme' : 'Switch to Daylight Theme';
  }
}

function renderCarrierBadge() {
  const pill = document.getElementById('carrier-header-pill');
  const textEl = document.getElementById('carrier-header-text');
  const dotEl = document.getElementById('carrier-dot');
  if (!pill || !textEl || !dotEl) return;

  if (!state.carrier || state.carrier === 'None') {
    pill.hidden = true;
    return;
  }

  pill.hidden = false;
  const carrier = CARRIERS[state.carrier];
  textEl.textContent = carrier?.code || String(state.carrier).slice(0, 4).toUpperCase();
  pill.title = `${carrierName(state.carrier)} — change in Settings`;
  dotEl.style.background = carrier?.color || 'var(--enki-teal)';
}

/* ==========================================
   SCREEN WAKE LOCK & PASSIVE GPS SYNC
   ========================================== */
/** Ask the phone to keep the screen on. The header's screen icon shows the result. Returns true if on. */
async function requestWakeLock() {
  const icon = document.getElementById('wake-indicator');
  const show = (on) => {
    icon?.classList.toggle('active', on);
    if (icon) {
      icon.title = on ? 'Screen stays on' : 'Screen may turn off — tap to try again';
      icon.setAttribute('aria-label', icon.title);
    }
    return on;
  };
  if (!('wakeLock' in navigator)) return show(false);
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel.addEventListener('release', () => show(false));
    return show(true);
  } catch {
    return show(false);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    requestWakeLock();
  } else {
    // App went to the background (e.g. opened Maps/Waze): stop the mic.
    stopVoiceListening();
  }
});

function initPassiveGPSWatch() {
  if (!navigator.permissions || !navigator.geolocation) return;
  navigator.permissions.query({ name: 'geolocation' }).then((res) => {
    if (res.state === 'granted') {
      navigator.geolocation.watchPosition(
        (pos) => {
          state.gpsCoords = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        },
        () => {},
        { enableHighAccuracy: false, maximumAge: 45000 }
      );
    }
  }).catch(() => {});
}

/* ==========================================
   MODALS: CONFIRMATION & DUPLICATE PROMPT
   ========================================== */
function openConfirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const modal = document.getElementById('confirm-modal');
    const titleEl = document.getElementById('confirm-modal-title');
    const descEl = document.getElementById('confirm-modal-desc');
    const okBtn = document.getElementById('confirm-ok-btn');
    const cancelBtn = document.getElementById('confirm-cancel-btn');

    titleEl.textContent = title;
    descEl.textContent = message;
    okBtn.textContent = confirmLabel;
    cancelBtn.textContent = cancelLabel;
    okBtn.className = danger ? 'btn btn-danger-outline' : 'btn btn-primary';
    modal.classList.add('open');

    const cleanup = (result) => {
      modal.classList.remove('open');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      resolve(result);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
  });
}

function askDuplicateAddressDecision(existingStop, incomingItem) {
  return new Promise((resolve) => {
    const modal = document.getElementById('duplicate-modal');
    const desc = document.getElementById('duplicate-modal-desc');
    const yesBtn = document.getElementById('dup-yes-btn');
    const noBtn = document.getElementById('dup-no-btn');

    const disp = stopDisplay(existingStop, state.areaLabel);
    const curPkgs = existingStop.packages || 1;
    const addPkgs = incomingItem.packages || 1;

    desc.innerHTML = `<strong>${escapeHtml(disp.houseNumber)} ${escapeHtml(disp.streetName)}${disp.unit ? ' ' + escapeHtml(disp.unit) : ''}</strong> is already in your route (${curPkgs} package${curPkgs > 1 ? 's' : ''}).<br><br>Is this multiple packages for the same stop?`;
    yesBtn.textContent = `Yes — Multiple Packages (+${addPkgs})`;
    modal.classList.add('open');

    const cleanup = (isMultiple) => {
      modal.classList.remove('open');
      yesBtn.removeEventListener('click', onYes);
      noBtn.removeEventListener('click', onNo);
      resolve(isMultiple);
    };
    const onYes = () => cleanup(true);
    const onNo = () => cleanup(false);

    yesBtn.addEventListener('click', onYes);
    noBtn.addEventListener('click', onNo);
  });
}

/**
 * Before optimizing: find pending stops that are the same place and offer to merge them.
 * The first stop in each group is kept; packages (with car zones) and notes are combined.
 * Returns the number of extra stops removed (0 if none found or the user kept them separate).
 */
async function offerMergeDuplicateStops() {
  const groups = findDuplicateStopGroups(getPendingStops());
  if (groups.length === 0) return 0;

  const lines = groups.map((group) => {
    const disp = stopDisplay(group[0], state.areaLabel);
    const pkgs = group.reduce((sum, s) => sum + (s.packages || 1), 0);
    return `• ${disp.houseNumber} ${disp.streetName}${disp.unit ? ' ' + disp.unit : ''} — ${group.length} stops, ${pkgs} pkg${pkgs > 1 ? 's' : ''}`;
  });
  const extra = groups.reduce((sum, g) => sum + g.length - 1, 0);

  const ok = await openConfirmDialog({
    title: groups.length === 1 ? 'Duplicate Address Found' : `${groups.length} Duplicate Addresses Found`,
    message: `${lines.join('\n')}\n\n${groups.length === 1 ? 'Merge them into one stop?' : 'Merge each into one stop?'} Packages, car zones and notes are combined.`,
    confirmLabel: 'Merge & Optimize',
    cancelLabel: 'Keep Separate'
  });
  if (!ok) return 0;

  const removeIds = new Set();
  for (const group of groups) {
    const [keep, ...rest] = group;
    let zones = getPkgZones(keep);
    let note = keep.note || '';
    for (const dup of rest) {
      zones = zones.concat(getPkgZones(dup));
      if (dup.note && !note.includes(dup.note)) note = note ? `${note} · ${dup.note}` : dup.note;
      if (!locationOf(keep) && locationOf(dup)) copyLocation(dup, keep);
      removeIds.add(dup.id);
    }
    syncStopPackages(keep, zones);
    keep.note = note;
  }
  state.stops = state.stops.filter((s) => !removeIds.has(s.id));
  lastAddActions = []; // voice "undo" must not point at a merged-away stop
  ensureValidActiveStop();
  saveState();
  renderAll();
  return extra;
}

/* ==========================================
   STOP HELPERS & DUPLICATE-AWARE ADDITION
   ========================================== */
function getPendingStops() {
  return state.stops.filter((s) => !s.done);
}

function ensureValidActiveStop() {
  const pending = getPendingStops();
  if (pending.length === 0) {
    state.activeStopId = null;
    return;
  }
  if (!state.activeStopId || !pending.some((s) => s.id === state.activeStopId)) {
    state.activeStopId = pending[0].id;
  }
}

function getActiveStopAndNext() {
  ensureValidActiveStop();
  const pending = getPendingStops();
  if (pending.length === 0) return { current: null, next: null, pendingIndex: -1, pendingTotal: 0 };
  const idx = Math.max(0, pending.findIndex((s) => s.id === state.activeStopId));
  return {
    current: pending[idx],
    next: pending[idx + 1] || null,
    pendingIndex: idx,
    pendingTotal: pending.length
  };
}

/* ==========================================
   LOOKUP ↔ STOPS
   The only place address-lookup results are written onto stops, and the only place the rest
   of the app asks where a stop is. Stop fields: lat, lon, addrCheck
   ('ok' = verified, 'review' = not verified, missing = not checked yet), addrSource
   ('photon' | 'nominatim' | 'google' | 'manual'), verifiedAddress, placeId (Google only).
   ========================================== */

/**
 * Area and stop-to-stop miles for a saved shift, from the map pins kept with each delivered stop
 * (v1.33). Logs saved before 1.33 have no pins, so they get empty labels.
 */
function logCoverage(log) {
  const delivered = (log.stops || []).filter((s) => s.done);
  const pinned = delivered
    .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))
    .sort((a, b) => (a.deliveredAt || 0) - (b.deliveredAt || 0));
  const { areaSqMi, stopMiles, count } = routeCoverage(pinned);
  const sqMi = (n) => (n < 1 ? n.toFixed(2) : n < 10 ? n.toFixed(1) : String(Math.round(n)));
  const mi = (n) => (n < 10 ? n.toFixed(1) : String(Math.round(n)));
  const areaLabel = areaSqMi === null ? '' : `${sqMi(areaSqMi)} sq mi`;
  const milesLabel = stopMiles === null ? '' : `${mi(stopMiles)} mi`;
  let note = '';
  if (areaLabel || milesLabel) {
    note = `Area = the outline around ${count === delivered.length ? `all ${count}` : `${count} of ${delivered.length}`} delivered stops`
      + `${count === delivered.length ? '' : ' (the rest had no map pin)'}. Stop to stop = straight lines in delivery order; road miles are more.`;
  }
  return { areaLabel, milesLabel, note };
}

/** Where a stop is, for Optimize and the Preview map. Only verified stops have a location. */
function locationOf(stop) {
  if (!stop || stop.addrCheck !== 'ok' || typeof stop.lat !== 'number' || typeof stop.lon !== 'number') return null;
  return { lat: stop.lat, lon: stop.lon };
}

function isUnverified(stop) {
  return Boolean(stop) && !stop.done && stop.addrCheck === 'review';
}

function lookupContext() {
  return {
    areaLabel: state.areaLabel,
    near: state.gpsCoords?.lat ? { lat: state.gpsCoords.lat, lon: state.gpsCoords.lon } : null
  };
}

const LOCATION_FIELDS = ['lat', 'lon', 'addrCheck', 'addrSource', 'verifiedAddress', 'placeId'];

function clearStopLocation(stop) {
  for (const f of LOCATION_FIELDS) delete stop[f];
  delete stop.geoPrecision; // fields from older versions, cleared when a stop is checked again
  delete stop.geocodedQuery;
}

/** Give `to` the location (and verified state) of `from`, e.g. when merging duplicate stops. */
function copyLocation(from, to) {
  clearStopLocation(to);
  for (const f of LOCATION_FIELDS) {
    if (from?.[f] !== undefined && from[f] !== null && from[f] !== '') to[f] = from[f];
  }
}

function applyLookupResult(stop, result) {
  if (result?.verified) {
    stop.lat = result.lat;
    stop.lon = result.lon;
    delete stop.geoPrecision; // older field, no longer used
    stop.addrCheck = 'ok';
    stop.addrSource = result.source;
    if (result.matchedAddress) stop.verifiedAddress = result.matchedAddress;
    else delete stop.verifiedAddress;
    // Google's Place ID (Google lookups and picked suggestions only). A pin placed by hand or
    // another service has none, so an old ID never outlives the location it came with.
    if (result.placeId) stop.placeId = result.placeId;
    else delete stop.placeId;
    delete stop.geocodedQuery;
  } else {
    clearStopLocation(stop);
    stop.addrCheck = 'review';
  }
}

/** Driver dragged the pin to the house: that counts as verified. */
function applyManualLocation(stop, lat, lon) {
  applyLookupResult(stop, { verified: true, lat, lon, matchedAddress: '', source: 'manual' });
}

// Locations the driver set by hand (Place on Map, a picked Google suggestion) or demo stops:
// never replaced by an automatic re-check.
const HAND_SET_SOURCES = new Set(['manual', 'google-pick', 'demo']);

/**
 * Verify stops through the lookup module. Not-yet-checked stops are looked up; stops already
 * marked "not verified" only when `recheck` is set (e.g. a Google key was just added); every
 * stop except hand-set ones when `recheckAll` is set (the Route City changed).
 *
 * ONE CHECK AT A TIME: every caller (background, Optimize, the map button) goes through this
 * queue, so the same stop is never looked up twice at once. A later caller waits for the
 * earlier check to finish, then only looks up what is still unchecked.
 * Resolves to the number of stops looked up (never rejects).
 */
function verifyStops(stops, options = {}) {
  const list = (stops || []).slice();
  const run = verifyChain.then(async () => {
    if (!state.areaLabel && state.gpsCoords?.lat) {
      try {
        const detected = await detectArea(state.gpsCoords.lat, state.gpsCoords.lon);
        if (detected && !state.areaLabel) state.areaLabel = detected;
      } catch {
        // ignore: lookups still work without a Route City
      }
    }
    return checkStopsNow(list, options);
  });
  const settled = run.catch(() => 0);
  verifyChain = settled;
  return settled;
}

/** The actual check. Only verifyStops' queue calls this. */
async function checkStopsNow(stops, { recheck = false, recheckAll = false, onProgress } = {}) {
  const targets = (stops || []).filter(
    (s) => s && !s.done && s.rawAddress && state.stops.includes(s)
      && (s.addrCheck === undefined
        || (recheck && s.addrCheck === 'review')
        || (recheckAll && !HAND_SET_SOURCES.has(s.addrSource)))
  );
  if (targets.length === 0) return 0;
  const asked = new Map(targets.map((s) => [s.id, s.rawAddress]));
  const byId = new Map(targets.map((s) => [s.id, s]));
  // Apply each result as it arrives, so pins and ⚠ marks show up stop by stop
  const applyOne = (id, result) => {
    const stop = byId.get(id);
    // Skip stops the driver edited or deleted while we were looking them up
    if (!stop || !state.stops.includes(stop) || stop.rawAddress !== asked.get(id)) return;
    applyLookupResult(stop, result);
    scheduleCheckRender();
  };
  addressCheckProgress = { done: 0, total: targets.length };
  scheduleCheckRender();
  try {
    await lookupAddresses(
      targets.map((s) => ({ id: s.id, rawAddress: s.rawAddress })),
      lookupContext(),
      (d, t) => {
        addressCheckProgress = { done: d, total: t };
        onProgress?.(d, t);
      },
      applyOne
    );
  } catch {
    // the lookup module should never throw; if it does, nothing else is affected
  } finally {
    addressCheckProgress = null;
    saveState();
    scheduleCheckRender();
  }
  // Tell the driver once if Google refused (wrong site in the key's restrictions, quota, bad key)
  const problem = hasGoogleKey() ? googleProblem() : '';
  if (problem && problem !== lastGoogleWarning) {
    lastGoogleWarning = problem;
    showToast(`Google lookups refused: ${problem.slice(0, 120)}`);
  }
  return targets.length;
}

let verifyChain = Promise.resolve();
let addressCheckProgress = null; // { done, total } while addresses are being checked
let lastGoogleWarning = '';
let checkRenderTimer = null;

/** Redraw the lists at most twice a second while addresses are being checked. */
/* A redraw replaces the buttons on screen. If that happens while a finger is down, the tap (or a
   drag) is lost. Redraws started in the background (address checks) wait until no finger is on
   the screen, plus a moment so the tap's click lands first. */
let fingerDown = false;
let fingerUpAt = 0;
document.addEventListener('pointerdown', () => { fingerDown = true; }, true);
const fingerLifted = () => { fingerDown = false; fingerUpAt = Date.now(); };
document.addEventListener('pointerup', fingerLifted, true);
document.addEventListener('pointercancel', fingerLifted, true);
const screenIsBeingTouched = () => fingerDown || Date.now() - fingerUpAt < 250;

/** Redraw for a background change, once nobody is touching the screen. */
function renderAllWhenIdle() {
  if (screenIsBeingTouched()) {
    setTimeout(renderAllWhenIdle, 150);
    return;
  }
  renderAll();
}

function scheduleCheckRender() {
  if (checkRenderTimer) return;
  checkRenderTimer = setTimeout(() => {
    checkRenderTimer = null;
    if (document.getElementById('edit-modal')?.classList.contains('open')) return; // don't disturb an open popup
    if (screenIsBeingTouched()) {
      scheduleCheckRender(); // try again shortly
      return;
    }
    renderAll();
  }, 500);
}

/** Verify in the background (after adding/editing stops, on start-up, after adding a key). */
function scheduleBackgroundGeocode(targetStops, { recheck = false, recheckAll = false } = {}) {
  return verifyStops(targetStops, { recheck, recheckAll }).then((n) => {
    if (n > 0) {
      saveState();
      renderAllWhenIdle(); // renderAll also redraws the map when it's on screen
    }
    return n;
  });
}

/**
 * Set the Route City (typed in its box, or from the GPS button). When it really changes (the town
 * or state the lookups use), every stop that isn't delivered is checked again, except stops placed
 * by hand or picked from Google: a wrong city can make good-looking matches wrong too.
 * Returns true when stops are being re-checked.
 */
function setRouteCity(label) {
  const next = String(label || '').trim();
  const changed = areaHint(next).toLowerCase() !== areaHint(state.areaLabel).toLowerCase();
  state.areaLabel = next;
  saveState();
  renderAll();
  if (!changed) return false;
  const toCheck = state.stops.filter((s) => !s.done && !HAND_SET_SOURCES.has(s.addrSource));
  if (toCheck.length === 0) return false;
  scheduleBackgroundGeocode(toCheck, { recheckAll: true });
  return true;
}

/**
 * Add one or more stops while checking for duplicate addresses in the active route.
 * If an address already exists, asks the user whether to increment packages or skip adding.
 */
/**
 * Add stops. An address already on the route asks "another package for this stop?", unless
 * `duplicatesAsPackages` is set (Manifest import: each row is a package) — then it simply
 * becomes one more package on that stop.
 */
async function addStopsWithDuplicateCheck(newItems, { duplicatesAsPackages = false } = {}) {
  if (!Array.isArray(newItems) || newItems.length === 0) return { added: 0, merged: 0 };
  const startedEmpty = state.stops.length === 0;
  let added = 0;
  let merged = 0;
  const newlyCreatedStops = [];
  const actions = [];

  for (const item of newItems) {
    const raw = String(item.rawAddress || '').trim();
    if (!raw) continue;

    const existing = state.stops.find((s) => !s.done && addressesLikelySame(s.rawAddress, raw, s.unit, item.unit));

    if (existing) {
      const isMultiple = duplicatesAsPackages || (await askDuplicateAddressDecision(existing, item));
      if (isMultiple) {
        const before = {
          pkgZones: getPkgZones(existing),
          note: existing.note || ''
        };
        // Each added package keeps its own car zone (e.g. 1 FRONT + 2 TRUNK)
        const incomingZones = Array.isArray(item.pkgZones)
          ? item.pkgZones
          : new Array(Math.max(1, parseInt(item.packages, 10) || 1)).fill(item.zone || '');
        syncStopPackages(existing, [...getPkgZones(existing), ...incomingZones.map((z) => z || '')]);
        const existingNote = existing.note || '';
        if (item.note && !existingNote.includes(item.note)) {
          existing.note = existingNote ? `${existingNote} · ${item.note}` : item.note;
        }
        actions.push({ type: 'merge', stopId: existing.id, before });
        merged++;
      }
      continue;
    }

    const newStop = {
      id: uid(),
      rawAddress: raw,
      unit: String(item.unit || '').trim(), // its own field (v1.29): shown and used for duplicates, never looked up or navigated to
      zone: item.zone || '',
      note: item.note || '',
      packages: Math.max(1, parseInt(item.packages, 10) || 1),
      pkgZones: Array.isArray(item.pkgZones) ? item.pkgZones : undefined,
      done: false
    };
    copyLocation(item, newStop); // a picked Google suggestion (or demo stop) arrives already verified
    syncStopPackages(newStop);
    state.stops.push(newStop);
    newlyCreatedStops.push(newStop);
    actions.push({ type: 'add', stopId: newStop.id });
    added++;
  }

  if (actions.length > 0) lastAddActions = actions;

  // Start shift clock automatically when the first package is added to a new shift
  if ((startedEmpty || !state.shiftStartedAt) && state.stops.length > 0) {
    state.shiftStartedAt = Date.now();
  }

  ensureValidActiveStop();
  saveState();
  renderAll();
  scheduleBackgroundGeocode(newlyCreatedStops);
  return { added, merged };
}

/**
 * Reverse the most recent add exactly: remove a stop that was created, or take back
 * the packages that were merged into an existing stop. Returns a short description.
 */
function undoLastAdd() {
  if (!lastAddActions.length) return null;
  const actions = lastAddActions;
  lastAddActions = [];
  const labels = [];
  for (const action of [...actions].reverse()) {
    const stop = state.stops.find((s) => s.id === action.stopId);
    if (!stop) continue;
    const disp = stopDisplay(stop, state.areaLabel);
    const label = `${disp.houseNumber} ${disp.streetName}`;
    if (action.type === 'add') {
      if (stop.done) continue; // never silently remove a delivered stop
      state.stops = state.stops.filter((s) => s.id !== stop.id);
      labels.push(`removed ${label}`);
    } else if (action.type === 'merge') {
      syncStopPackages(stop, action.before.pkgZones);
      stop.note = action.before.note;
      labels.push(`removed extra package from ${label}`);
    }
  }
  if (state.stops.length === 0) state.shiftStartedAt = null;
  ensureValidActiveStop();
  saveState();
  renderAll();
  return labels.length ? labels.join(', ') : null;
}

function showToast(message) {
  const bar = document.getElementById('toast-bar');
  const txt = document.getElementById('toast-text');
  if (!bar || !txt) return;

  txt.textContent = message;
  bar.classList.add('visible');

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => bar.classList.remove('visible'), 4800);
}

/* ==========================================
   GOOGLE MAPS LAUNCHERS (FRESH LINKS ALWAYS)
   ========================================== */
function openSingleStopInMaps(stop) {
  if (!stop) return;
  const freshUrl = buildSingleStopMapsUrl(stop, state.areaLabel, {
    navApp: state.navApp,
    useDirectIntent: state.useDirectIntent
  });
  window.open(freshUrl, '_blank', 'noopener');
}

function openReturnHubInMaps() {
  if (!state.returnHub) {
    showToast('No return hub saved');
    return;
  }
  const url = buildCoordsNavUrl(state.returnHub, {
    navApp: state.navApp,
    useDirectIntent: state.useDirectIntent
  });
  window.open(url, '_blank', 'noopener');
}

function totalPackageCount(stops) {
  return stops.reduce((sum, s) => sum + (s.packages || 1), 0);
}

/**
 * Quietly read the current GPS position and refresh the route area.
 * Runs automatically when a new route starts; failures stay silent
 * (the target button next to City/ZIP is the manual fallback).
 */
/**
 * Read GPS (kept as the last known position) and, when asked, the Route City for that spot.
 * Throws when GPS can't be read. `area` is '' when the town couldn't be worked out (e.g. offline).
 */
async function readGps({ timeoutMs, withArea = false } = {}) {
  const pos = await getCurrentGPSPosition(timeoutMs);
  state.gpsCoords = { lat: pos.lat, lon: pos.lon };
  let area = '';
  if (withArea) {
    try {
      area = await detectArea(pos.lat, pos.lon);
    } catch {
      // no town: the caller keeps the Route City it had
    }
  }
  return { pos, area };
}

let autoLocateInFlight = false;
async function autoDetectLocation() {
  if (autoLocateInFlight) return;
  autoLocateInFlight = true;
  try {
    const { area } = await readGps({ timeoutMs: 6000, withArea: true });
    if (area) setRouteCity(area);
    saveState();
    renderAll();
    if (state.areaLabel) showToast(`Location updated: ${state.areaLabel}`);
  } catch {
    // GPS denied / unavailable: user can still tap the target button or type City/ZIP
  } finally {
    autoLocateInFlight = false;
  }
}

function openBatchInMaps(stopsSlice) {
  if (!stopsSlice || stopsSlice.length === 0) {
    showToast('No remaining stops to batch');
    return;
  }
  const batch = stopsSlice.slice(0, 10);
  const url = buildBatchMapsUrl(batch, state.areaLabel, state.gpsCoords);
  window.open(url, '_blank', 'noopener');
}

/* ==========================================
   VIEW SWITCHING
   ========================================== */
function stopVoiceListening() {
  if (voiceLoaderInstance?.active) voiceLoaderInstance.stop();
}

function switchView(viewName, loaderSubTab = null) {
  // Voice input only belongs on the Stops list: shut it off whenever we leave.
  if (viewName !== 'stops') stopVoiceListening();
  if (viewName !== 'drive') viewingDeliveredId = null;
  state.currentView = viewName;
  document.querySelectorAll('.view').forEach((el) => el.classList.remove('active'));
  document.getElementById(`view-${viewName}`)?.classList.add('active');

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (loaderSubTab) {
    switchLoaderTab(loaderSubTab);
  }

  if (viewName === 'log') renderShiftLogs();

  if (viewName === 'map') {
    fitMapOnNextDraw = true;
    setTimeout(() => {
      initOrUpdateMap();
    }, 60);
  }
}

function switchLoaderTab(tabName) {
  if (tabName !== 'voice') stopVoiceListening();
  document.querySelectorAll('.seg-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.loader === tabName);
  });
  document.querySelectorAll('.loader-pane').forEach((p) => p.classList.remove('active'));
  document.getElementById(`loader-${tabName}`)?.classList.add('active');
}

/* ==========================================
   RENDER 1: DRIVE HUD
   ========================================== */
function renderDriveHUD() {
  const container = document.getElementById('view-drive');
  if (!container) return;

  const totalStops = state.stops.length;
  const doneCount = state.stops.filter((s) => s.done).length;
  const { current, next, pendingIndex, pendingTotal } = getActiveStopAndNext();

  const navStopsCount = document.getElementById('nav-stops-count');
  if (navStopsCount) navStopsCount.textContent = String(pendingTotal);

  // Case 1: Empty Route
  if (totalStops === 0) {
    container.innerHTML = `
      <div class="hud-empty-state">
        <div class="hud-empty-main">
          <img src="./logo.png" alt="ENKI Route Logo" class="hud-hero-logo" />
          <h1 class="hud-hero-brand"><span class="hero-enki">ENKI</span> <span class="hero-route">Route</span></h1>
          <div class="empty-actions-grid">
            <button class="action-card-btn primary" data-empty-go="voice" type="button">Add by Voice</button>
            <button class="action-card-btn" data-empty-go="manual" type="button">Type an Address</button>
          </div>
        </div>
        <footer class="hud-epigraph">
          <span class="hud-epigraph-quote">&ldquo;To strive, to seek, to find, and not to yield.&rdquo;</span>
          <span class="hud-epigraph-author">&mdash; Lord Alfred Tennyson</span>
          <span class="app-version">ENKI Route v${APP_VERSION}</span>
        </footer>
      </div>
    `;

    container.querySelectorAll('[data-empty-go]').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchView('stops', btn.dataset.emptyGo);
        if (btn.dataset.emptyGo === 'manual') openManualAddModal();
      });
    });
    return;
  }

  // A delivered stop the driver opened from the Stops list or the map (shown instead of `current`)
  const viewing = viewedDeliveredStop();

  // Case 2: All Stops Delivered
  if (!current && !viewing) {
    container.innerHTML = `
      <div class="hud-empty-state">
        <h1 class="hud-empty-title">Route Complete</h1>
        <p class="hud-empty-desc">
          All ${totalStops} stops have been marked delivered. Save this shift to your Log or add more stops.
        </p>
        <div class="empty-actions-grid">
          ${state.returnHub ? `<button class="action-card-btn primary" id="done-return-hub-btn" type="button">Return to Hub ↗</button>` : ''}
          <button class="action-card-btn ${state.returnHub ? '' : 'primary'}" id="done-new-shift-btn" type="button">Save & Start New Shift</button>
          <button class="action-card-btn" id="done-add-more-btn" type="button">Add More Stops</button>
        </div>
      </div>
    `;
    container.querySelector('#done-return-hub-btn')?.addEventListener('click', openReturnHubInMaps);
    container.querySelector('#done-new-shift-btn')?.addEventListener('click', handleNewShiftClick);
    container.querySelector('#done-add-more-btn')?.addEventListener('click', () => switchView('stops', 'voice'));
    return;
  }

  // Case 3: Active Stop HUD (or a delivered stop opened for Undeliver)
  const shown = viewing || current;
  const disp = stopDisplay(shown, state.areaLabel);
  const overallStopNumber = viewing ? doneCount : doneCount + pendingIndex + 1;
  const pct = Math.round((doneCount / totalStops) * 100);

  // Up Next Card (always includes compact package count badge + car location)
  let nextCardHtml = `
    <div class="hud-next-card">
      <div class="hud-next-header">
        <span class="hud-next-eyebrow">Up Next</span>
      </div>
      <div class="hud-next-address hud-next-empty">Final stop on route</div>
    </div>
  `;

  if (viewing) {
    const cur = current ? stopDisplay(current, state.areaLabel) : null;
    nextCardHtml = `
      <div class="hud-next-card">
        <div class="hud-next-header">
          <span class="hud-next-eyebrow">${cur ? 'Route continues at' : 'Up Next'}</span>
        </div>
        <div class="hud-next-address${cur ? '' : ' hud-next-empty'}">
          ${cur ? `${escapeHtml(cur.houseNumber)} ${escapeHtml(cur.streetName)}${cur.unit ? ` · ${escapeHtml(cur.unit)}` : ''}` : 'Every other stop is delivered'}
        </div>
      </div>
    `;
  } else if (next) {
    const nextDisp = stopDisplay(next, state.areaLabel);
    const sameSt = isSameStreet(current, next, state.areaLabel);
    const eyebrowText = sameSt ? 'Same Street — Next Stop' : 'Up Next';
    nextCardHtml = `
      <div class="hud-next-card ${sameSt ? 'same-street' : ''}">
        <div class="hud-next-header">
          <span class="hud-next-eyebrow">${eyebrowText}</span>
          <div class="hud-next-badges">
            ${renderPkgBadge(next.packages || 1, true)}
            ${zoneSummary(next) ? `<span class="hud-next-zone-tag">${escapeHtml(zoneSummary(next))}</span>` : ''}
          </div>
        </div>
        <div class="hud-next-address">
          ${escapeHtml(nextDisp.houseNumber)} ${escapeHtml(nextDisp.streetName)}${nextDisp.unit ? ` · ${escapeHtml(nextDisp.unit)}` : ''}
        </div>
      </div>
    `;
  }

  // One button per group: BACK covers BACK L / BACK / BACK R (hold and slide to pick a side)
  const buttonCounts = new Map();
  for (const z of getPkgZones(shown)) {
    if (z) buttonCounts.set(zoneButtonFor(z), (buttonCounts.get(zoneButtonFor(z)) || 0) + 1);
  }
  const backKinds = BACK_ZONES.filter((z) => getPkgZones(shown).includes(z));
  const chipLabel = (z) => (z === 'BACK' && backKinds.length === 1 ? backKinds[0] : z);
  const currentPkgCount = getPkgZones(shown).length;
  const isWaze = state.navApp === 'waze';
  const pendingPkgCount = totalPackageCount(getPendingStops());
  const shiftElapsedHtml = state.shiftStartedAt
    ? `<span class="hud-stat" title="Shift time" aria-label="Shift time">${STAT_ICONS.clock}<span id="hud-shift-elapsed">${escapeHtml(formatDuration(Date.now() - state.shiftStartedAt, { includeSeconds: false }))}</span></span>`
    : '';

  container.innerHTML = `
    <div class="hud-progress-strip">
      <div class="hud-progress-meta">
        <span class="hud-stat hud-stop-counter" title="Stop ${overallStopNumber} of ${totalStops}" aria-label="Stop ${overallStopNumber} of ${totalStops}">${STAT_ICONS.pin}${overallStopNumber}/${totalStops}</span>
        <span class="hud-stats-right">
          <span class="hud-stat" title="Stops left" aria-label="${pendingTotal} stops left">${STAT_ICONS.flag}${pendingTotal}</span>
          <span class="hud-stat" title="Packages left" aria-label="${pendingPkgCount} packages left">${STAT_ICONS.box}${pendingPkgCount}</span>
          ${shiftElapsedHtml}
        </span>
      </div>
      <div class="progress-track">
        <div class="progress-fill" style="width:${pct}%;"></div>
      </div>
    </div>

    <div class="hud-address-card">
      <div class="hud-card-top-row">
        ${viewing
          ? `<span class="hud-label hud-label-delivered">✓ Delivered${shown.deliveredAt ? ` ${escapeHtml(formatClockTime(shown.deliveredAt))}` : ''}</span>`
          : '<span class="hud-label">Destination</span>'}
        <button id="hud-edit-stop-btn" class="text-action-btn" type="button">Edit</button>
      </div>

      <div class="hud-house-number">${escapeHtml(disp.houseNumber)}</div>
      <div class="hud-street-name">${escapeHtml(disp.streetName)}</div>

      <!-- Compact Package Count ALWAYS first in the badge row -->
      <div class="hud-badges-row">
        ${renderPkgBadge(shown.packages || 1, false)}
        ${zoneSummary(shown) ? `<span class="hud-pill hud-pill-zone">${escapeHtml(zoneSummary(shown))}</span>` : ''}
        ${disp.unit ? `<span class="hud-pill">${escapeHtml(disp.unit)}</span>` : ''}
        ${isUnverified(shown) ? `<button id="hud-check-addr-btn" class="addr-check-chip" type="button" title="Address not verified — tap to fix" aria-label="Address not verified">⚠</button>` : ''}
      </div>

      ${shown.note ? `<div class="hud-note-box">${escapeHtml(shown.note)}</div>` : ''}
      ${disp.cityLine ? `<div class="hud-city-line">${escapeHtml(disp.cityLine)}</div>` : ''}

      <div class="hud-zone-selector" aria-label="Car Location">
        ${ZONE_BUTTONS.map((z) => `
          <button class="zone-chip ${z === 'BACK' ? 'zone-chip-back' : ''} ${buttonCounts.has(z) ? 'selected' : ''}" data-quick-zone="${z}" type="button"${z === 'BACK' ? ` aria-label="${escapeHtml(chipLabel(z))}. Hold and slide left for BACK L, right for BACK R"` : ''}>
            ${escapeHtml(chipLabel(z))}${currentPkgCount > 1 && (buttonCounts.get(z) || 0) > 1 ? `<span class="zone-chip-count">${buttonCounts.get(z)}</span>` : ''}
          </button>
        `).join('')}
      </div>
    </div>

    ${nextCardHtml}

    <div class="hud-controls">
      <div class="hud-primary-btns">
        <button id="hud-go-maps-btn" class="big-btn btn-maps" type="button">
          <span>${isWaze ? 'Open Waze' : 'Open Maps'}</span>
          <span class="big-btn-sub">${isWaze ? 'Turn-by-turn' : 'Single address'}</span>
        </button>
        ${viewing ? `
        <button id="hud-undeliver-btn" class="big-btn btn-undeliver" type="button">
          <span>↩ Undeliver</span>
          <span class="big-btn-sub">Make it my current stop</span>
        </button>` : `
        <button id="hud-done-next-btn" class="big-btn btn-done" type="button">
          <span>Delivered →</span>
          <span class="big-btn-sub">${next ? 'Next stop' : 'Finish route'}</span>
        </button>`}
      </div>

      <div class="hud-secondary-btns">
        ${viewing
          ? '<button id="hud-back-route-btn" class="sec-btn span-2" type="button">← Back to Route</button>'
          : `<button id="hud-prev-btn" class="sec-btn" type="button"${pendingIndex <= 0 ? ' disabled' : ''}>← Previous</button>
        <button id="hud-skip-btn" class="sec-btn" type="button"${pendingIndex >= pendingTotal - 1 ? ' disabled' : ''}>Skip →</button>`}
      </div>
    </div>
  `;

  container.querySelector('#hud-edit-stop-btn')?.addEventListener('click', () => openEditModal(shown.id));

  const quickPickZone = (z) => {
    const pkgZones = getPkgZones(shown);
    if (pkgZones.length === 1) {
      // Single package: tap toggles its zone, as before
      syncStopPackages(shown, [pkgZones[0] === z ? '' : z]);
    } else {
      // Several packages: each tap places the next unplaced package in this zone.
      // Once all are placed, open the editor to move them around.
      const firstUnplaced = pkgZones.indexOf('');
      if (firstUnplaced === -1) {
        openEditModal(shown.id);
        return;
      }
      pkgZones[firstUnplaced] = z;
      syncStopPackages(shown, pkgZones);
    }
    saveState();
    renderAll();
  };
  container.querySelectorAll('[data-quick-zone]').forEach((chip) => {
    if (chip.dataset.quickZone === 'BACK') wireBackChip(chip, quickPickZone);
    else chip.addEventListener('click', () => quickPickZone(chip.dataset.quickZone));
  });

  // Always compute the Google Maps URL dynamically from the live current stop object on click!
  container.querySelector('#hud-go-maps-btn')?.addEventListener('click', () => {
    const latest = state.stops.find((s) => s.id === shown.id) || shown;
    openSingleStopInMaps(latest);
  });

  container.querySelector('#hud-check-addr-btn')?.addEventListener('click', () => openEditModal(shown.id));

  container.querySelector('#hud-done-next-btn')?.addEventListener('click', () => markCurrentDelivered());
  container.querySelector('#hud-prev-btn')?.addEventListener('click', () => stepActiveStop(-1));
  container.querySelector('#hud-skip-btn')?.addEventListener('click', () => stepActiveStop(1));
  container.querySelector('#hud-undeliver-btn')?.addEventListener('click', () => undeliverAndDriveTo(shown));
  container.querySelector('#hud-back-route-btn')?.addEventListener('click', () => {
    viewingDeliveredId = null;
    renderDriveHUD();
  });
}

/* ==========================================
   DELIVER / UNDELIVER
   The only two places a stop's delivered state changes. Callers save and redraw.
   ========================================== */

/** Mark a stop delivered now, with its split since the previous delivery (or shift start). */
function deliverStop(stop, now = Date.now()) {
  const priorDeliveredTimes = state.stops
    .filter((s) => s.done && s !== stop && typeof s.deliveredAt === 'number')
    .map((s) => s.deliveredAt);
  const prevAnchor = priorDeliveredTimes.length > 0
    ? Math.max(...priorDeliveredTimes)
    : (state.shiftStartedAt || now);
  stop.done = true;
  stop.deliveredAt = now;
  stop.splitMs = Math.max(0, now - prevAnchor);
}

/** Put a delivered stop back on the route (its delivery time and split are cleared). */
function undeliverStop(stop) {
  stop.done = false;
  delete stop.deliveredAt;
  delete stop.splitMs;
}

/** Open a delivered stop in the Drive view, where the big button becomes Undeliver. */
function showDeliveredStopInDrive(stopId) {
  viewingDeliveredId = stopId;
  switchView('drive');
  renderDriveHUD();
}

/** The delivered stop open in the Drive view, or null (clears itself if it no longer applies). */
function viewedDeliveredStop() {
  const stop = viewingDeliveredId ? state.stops.find((s) => s.id === viewingDeliveredId) : null;
  if (!stop || !stop.done) {
    viewingDeliveredId = null;
    return null;
  }
  return stop;
}

/** Drive view's Undeliver: put the stop back on the route as the current stop, ready for Maps. */
function undeliverAndDriveTo(stop) {
  undeliverStop(stop);
  state.activeStopId = stop.id;
  viewingDeliveredId = null;
  playFeedbackTone('undo');
  navigator.vibrate?.([35, 45, 35]);
  saveState();
  renderAll();
  showToast(`Undelivered ${parseDisplayAddress(stop.rawAddress).houseNumber} — it's your current stop`);
}

function markCurrentDelivered() {
  const { current, next } = getActiveStopAndNext();
  if (!current) return;

  deliverStop(current);
  state.activeStopId = next ? next.id : null;

  playFeedbackTone('done');
  navigator.vibrate?.(50);
  saveState();
  renderAll();

  const splitLabel = formatDuration(current.splitMs);
  // No Undo here: tap the stop in the Stops list (or its map pin) to open it in Drive, then Undeliver.
  showToast(`Delivered ${parseDisplayAddress(current.rawAddress).houseNumber} (+${splitLabel})`);
}

/**
 * Drive's ← Previous / Skip →: move to the previous / next stop still to deliver, in route order.
 * Only changes which stop is shown (nothing is delivered or reordered). Stops at the ends (no wrap).
 */
function stepActiveStop(delta) {
  const pending = getPendingStops();
  const idx = Math.max(0, pending.findIndex((s) => s.id === state.activeStopId));
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= pending.length) return;
  state.activeStopId = pending[nextIdx].id;
  saveState();
  renderAll();
}

/* ==========================================
   RENDER 2: STOPS LIST + TOUCH DRAG & DROP
   ========================================== */
function renderStopsView() {
  const areaInput = document.getElementById('area-input');
  if (areaInput && document.activeElement !== areaInput) {
    areaInput.value = state.areaLabel;
  }

  const pending = getPendingStops();
  const batchBtn = document.getElementById('batch-first10-btn');
  if (batchBtn) {
    const n = Math.min(10, pending.length);
    const prefix = state.navApp === 'waze' ? 'Batch' : 'Batch First';
    batchBtn.textContent = n > 0 ? `${prefix} ${n} ↗` : 'No Stops Left';
    batchBtn.disabled = n === 0;
  }

  // Stops and packages left / total, with the same icons as the Drive progress strip
  const heading = document.getElementById('stops-list-heading');
  if (heading) {
    const toCheck = pending.filter(isUnverified).length;
    const leftPkgs = totalPackageCount(pending);
    const allPkgs = totalPackageCount(state.stops);
    heading.innerHTML = [
      `<span class="hud-stat" title="Stops left / total" aria-label="${pending.length} of ${state.stops.length} stops left">${STAT_ICONS.flag}${pending.length}/${state.stops.length}</span>`,
      `<span class="hud-stat" title="Packages left / total" aria-label="${leftPkgs} of ${allPkgs} packages left">${STAT_ICONS.box}${leftPkgs}/${allPkgs}</span>`,
      toCheck ? `<span class="hud-stat tone-danger" title="Not verified">⚠ ${toCheck}</span>` : '',
      addressCheckProgress ? `<span class="hud-stat stops-checking">checking ${addressCheckProgress.done}/${addressCheckProgress.total}</span>` : ''
    ].join('');
  }

  renderControlsCollapsed();

  const hubPin = document.getElementById('return-hub-btn');
  if (hubPin) {
    hubPin.classList.toggle('active', Boolean(state.returnHub));
    hubPin.setAttribute('aria-pressed', state.returnHub ? 'true' : 'false');
    hubPin.title = state.returnHub ? 'Return location pinned — tap to clear' : 'Pin this spot as the return location';
  }

  const listEl = document.getElementById('stops-list');
  if (!listEl) return;

  if (state.stops.length === 0) {
    listEl.innerHTML = `<p class="helper-hint list-empty">No stops in your route yet.</p>`;
    return;
  }

  const orderedDisplay = [
    ...state.stops.filter((s) => !s.done),
    ...state.stops.filter((s) => s.done)
  ];

  listEl.innerHTML = orderedDisplay
    .map((stop, idx) => {
      const isCurrent = !stop.done && stop.id === state.activeStopId;
      const disp = stopDisplay(stop, state.areaLabel);

      return `
        <div class="stop-row ${isCurrent ? 'current' : ''} ${stop.done ? 'done' : ''} ${isUnverified(stop) ? 'unverified' : ''}" data-stop-id="${escapeHtml(stop.id)}" data-pending="${!stop.done}">
          ${!stop.done ? `
            <div class="drag-zone" data-drag-zone="${escapeHtml(stop.id)}">
              <span class="drag-handle">${GRIP_SVG}</span>
              <div class="stop-num-badge">${idx + 1}</div>
            </div>
          ` : `
            <div class="stop-num-badge">✓</div>
          `}
          <div class="stop-row-body" data-select-stop="${escapeHtml(stop.id)}">
            <div class="stop-row-addr">${escapeHtml(disp.houseNumber)} ${escapeHtml(disp.streetName)}</div>
            <div class="stop-row-sub">
              ${renderPkgBadge(stop.packages || 1, true)}
              ${zoneSummary(stop) ? `<span class="zone-text">${escapeHtml(zoneSummary(stop))}</span>` : ''}
              ${disp.unit ? `<span>${escapeHtml(disp.unit)}</span>` : ''}
              ${stop.note ? `<span>· ${escapeHtml(stop.note)}</span>` : ''}
              ${stop.done && typeof stop.splitMs === 'number' ? `<span class="log-split-pill">+${escapeHtml(formatDuration(stop.splitMs))}</span>` : ''}
            </div>
          </div>
          <div class="stop-row-actions">
            ${isUnverified(stop) ? `<button class="addr-check-chip" data-check-addr="${escapeHtml(stop.id)}" title="Address not verified — tap to fix" aria-label="Address not verified" type="button">⚠</button>` : ''}
            <button class="mini-btn" data-edit="${escapeHtml(stop.id)}" title="Edit Stop" type="button">•••</button>
          </div>
        </div>
      `;
    })
    .join('');

  let suppressNextRowClick = false;

  listEl.querySelectorAll('[data-select-stop]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (suppressNextRowClick) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const id = el.dataset.selectStop;
      const stop = state.stops.find((s) => s.id === id);
      if (!stop) return;
      // A delivered stop opens in Drive (big button = Undeliver); a tap never changes it.
      if (stop.done) {
        showDeliveredStopInDrive(stop.id);
        return;
      }
      state.activeStopId = stop.id;
      saveState();
      renderAll();
      switchView('drive');
    });
  });

  listEl.querySelectorAll('[data-check-addr]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openEditModal(btn.dataset.checkAddr);
    });
  });

  listEl.querySelectorAll('[data-edit]').forEach((btn) => {
    btn.addEventListener('click', () => openEditModal(btn.dataset.edit));
  });

  wireTouchDragAndDrop(listEl, () => {
    suppressNextRowClick = true;
    setTimeout(() => {
      suppressNextRowClick = false;
    }, 250);
  });
}

/**
 * Floating-Card + Live-Slot Drag-and-Drop Reordering (works on both Android touch & desktop mouse).
 * - Touching the left grip/number zone starts dragging immediately.
 * - Dragging >5px with a mouse anywhere on the row (except buttons) starts dragging immediately.
 * - Long-pressing (~260ms) anywhere on the row on touch also starts dragging without breaking normal scrolling.
 */
function wireTouchDragAndDrop(listEl, markDragged) {
  const pendingRows = [...listEl.querySelectorAll('.stop-row[data-pending="true"]')];
  if (pendingRows.length < 2) return;

  pendingRows.forEach((row) => {
    row.addEventListener('dragstart', (e) => e.preventDefault());

    row.addEventListener('pointerdown', (downEvt) => {
      if (downEvt.button !== undefined && downEvt.button !== 0) return;
      if (downEvt.target.closest('.stop-row-actions')) return;

      const inHandleZone = Boolean(downEvt.target.closest('[data-drag-zone]'));
      const isMouse = downEvt.pointerType === 'mouse';
      if (isMouse) {
        downEvt.preventDefault();
      }

      const startX = downEvt.clientX;
      const startY = downEvt.clientY;
      const initialRect = row.getBoundingClientRect();
      const pointerOffsetY = startY - initialRect.top;

      let dragging = false;
      let avatar = null;
      let longPressTimer = null;
      let autoScrollRaf = null;
      let lastClientY = startY;

      const startDragging = () => {
        if (dragging) return;
        dragging = true;
        clearTimeout(longPressTimer);
        navigator.vibrate?.(30);

        // Create floating visual clone that follows pointer 1:1
        avatar = row.cloneNode(true);
        avatar.classList.add('stop-drag-avatar');
        avatar.style.width = `${initialRect.width}px`;
        avatar.style.height = `${initialRect.height}px`;
        avatar.style.left = `${initialRect.left}px`;
        avatar.style.top = `${ lastClientY - pointerOffsetY }px`;
        document.body.appendChild(avatar);

        row.classList.add('drag-placeholder');

        const autoScrollTick = () => {
          if (!dragging) return;
          const scroller = document.querySelector('.view-container');
          if (scroller) {
            const scRect = scroller.getBoundingClientRect();
            if (lastClientY < scRect.top + 60) {
              scroller.scrollTop -= 9;
              updateSlotPosition(lastClientY);
            } else if (lastClientY > scRect.bottom - 60) {
              scroller.scrollTop += 9;
              updateSlotPosition(lastClientY);
            }
          }
          autoScrollRaf = requestAnimationFrame(autoScrollTick);
        };
        autoScrollRaf = requestAnimationFrame(autoScrollTick);
      };

      const updateSlotPosition = (clientY) => {
        const siblings = [...listEl.querySelectorAll('.stop-row[data-pending="true"]')].filter(
          (r) => r !== row
        );
        for (const sib of siblings) {
          const rect = sib.getBoundingClientRect();
          const mid = rect.top + rect.height / 2;
          if (clientY < mid) {
            if (row.nextElementSibling !== sib) {
              listEl.insertBefore(row, sib);
            }
            return;
          }
        }
        // Otherwise place after the last pending row (before any completed rows)
        const firstDone = listEl.querySelector('.stop-row[data-pending="false"]');
        if (firstDone) {
          listEl.insertBefore(row, firstDone);
        } else {
          listEl.appendChild(row);
        }
      };

      // If grabbed by the left grip/number zone on touch, start immediately
      if (inHandleZone && !isMouse) {
        downEvt.preventDefault();
        startDragging();
      } else if (!isMouse) {
        // On touch body, allow normal scroll if finger moves early, or start drag after 260ms hold
        longPressTimer = setTimeout(() => {
          startDragging();
        }, 260);
      }

      const onMove = (moveEvt) => {
        if (moveEvt.pointerId !== downEvt.pointerId) return;
        lastClientY = moveEvt.clientY;
        const dx = moveEvt.clientX - startX;
        const dy = moveEvt.clientY - startY;

        if (!dragging) {
          if (isMouse) {
            if (Math.hypot(dx, dy) > 5) {
              startDragging();
            }
          } else {
            // If finger scrolled >9px before long-press fired, cancel long-press so page scrolls normally
            if (Math.hypot(dx, dy) > 9) {
              cleanup(false);
              return;
            }
          }
        }

        if (dragging) {
          if (moveEvt.cancelable) moveEvt.preventDefault();
          if (avatar) {
            avatar.style.top = `${moveEvt.clientY - pointerOffsetY}px`;
          }
          updateSlotPosition(moveEvt.clientY);
        }
      };

      const cleanup = (commitOrder) => {
        clearTimeout(longPressTimer);
        cancelAnimationFrame(autoScrollRaf);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);

        if (avatar && avatar.parentNode) {
          avatar.parentNode.removeChild(avatar);
        }
        avatar = null;
        row.classList.remove('drag-placeholder');

        if (commitOrder && dragging) {
          markDragged?.();
          const newPendingIds = [...listEl.querySelectorAll('.stop-row[data-pending="true"]')].map(
            (r) => r.dataset.stopId
          );
          const stopMap = new Map(state.stops.map((s) => [s.id, s]));
          const reorderedPending = newPendingIds.map((id) => stopMap.get(id)).filter(Boolean);
          const doneStops = state.stops.filter((s) => s.done);

          state.stops = [...reorderedPending, ...doneStops];
          if (reorderedPending.length > 0) {
            state.activeStopId = reorderedPending[0].id;
          }
          saveState();
          renderAll();
        }
        dragging = false;
      };

      const onUp = (upEvt) => {
        if (upEvt.pointerId !== downEvt.pointerId) return;
        cleanup(true);
      };

      const onCancel = (cancelEvt) => {
        if (cancelEvt.pointerId !== downEvt.pointerId) return;
        cleanup(false);
      };

      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    });
  });
}

/* ==========================================
   RENDER 3: ROUTE PREVIEW MAP
   A picture of the Stops list: verified stops, numbered and joined in list order. It has no
   data or address checks of its own; reorder or Optimize the list and the map follows.
   ========================================== */
let placingStopId = null;
let placingPoint = null;

function startPlacingOnMap(stopId) {
  placingStopId = stopId;
  placingPoint = null;
  switchView('map');
  initOrUpdateMap();
}

function renderPlacingBar(stop) {
  let bar = document.getElementById('map-placing-bar');
  if (!stop) {
    bar?.remove();
    return;
  }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'map-placing-bar';
    bar.className = 'map-placing-bar';
    document.getElementById('route-map')?.insertAdjacentElement('beforebegin', bar);
  }
  const d = parseDisplayAddress(stop.rawAddress, state.areaLabel);
  bar.innerHTML = `
    <div class="map-placing-text">Drag the pin to <strong>${escapeHtml(d.houseNumber)} ${escapeHtml(d.streetName)}</strong></div>
    <div class="map-placing-actions">
      <button class="btn" type="button" data-placing="cancel">Cancel</button>
      <button class="btn btn-primary" type="button" data-placing="save">Save Location</button>
    </div>`;
  bar.querySelector('[data-placing="cancel"]').addEventListener('click', () => {
    placingStopId = null;
    initOrUpdateMap();
  });
  bar.querySelector('[data-placing="save"]').addEventListener('click', () => {
    const target = state.stops.find((s) => s.id === placingStopId);
    if (target && placingPoint) {
      applyManualLocation(target, placingPoint.lat, placingPoint.lon);
      saveState();
      renderStopsView();
      showToast(`Location saved for ${d.houseNumber} ${d.streetName}`);
    }
    placingStopId = null;
    initOrUpdateMap();
  });
}

function initOrUpdateMap() {
  const mapEl = document.getElementById('route-map');
  const pending = state.stops.filter((s) => !s.done);
  const done = state.stops.filter((s) => s.done);
  const allOrdered = [...pending, ...done];
  const verifiedCount = allOrdered.filter((s) => locationOf(s)).length;
  const unverifiedCount = pending.filter(isUnverified).length;

  const summaryEl = document.getElementById('map-summary-text');
  if (summaryEl) {
    summaryEl.textContent = allOrdered.length === 0
      ? 'Route Preview · No stops'
      : `Route Preview · ${verifiedCount}/${allOrdered.length} on map${unverifiedCount ? ` · ⚠ ${unverifiedCount} not verified` : ''}${addressCheckProgress ? ' · checking addresses…' : ''}`;
  }

  if (!mapEl || !window.L) return; // map library not loaded (e.g. first open with no signal)

  if (!leafletMap) {
    leafletMap = window.L.map(mapEl, { zoomControl: true }).setView([39.8283, -98.5795], 4);
    window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(leafletMap);
    leafletLayerGroup = window.L.layerGroup().addTo(leafletMap);
  }

  leafletMap.invalidateSize();
  leafletLayerGroup.clearLayers();

  const boundsPoints = [];
  const routeLineCoords = [];

  if (state.gpsCoords?.lat) {
    const gpsMarker = window.L.circleMarker([state.gpsCoords.lat, state.gpsCoords.lon], {
      radius: 7,
      color: '#ffffff',
      weight: 2,
      fillColor: '#0284c7',
      fillOpacity: 1
    }).bindPopup('<strong>Your GPS Location</strong>');
    leafletLayerGroup.addLayer(gpsMarker);
    boundsPoints.push([state.gpsCoords.lat, state.gpsCoords.lon]);
    routeLineCoords.push([state.gpsCoords.lat, state.gpsCoords.lon]);
  }

  // Stops on the same spot (e.g. units in one building) share one pin, so none hide under another.
  const pinGroups = new Map();
  allOrdered.forEach((stop, idx) => {
    const loc = locationOf(stop);
    if (!loc || stop.id === placingStopId) return;
    if (!stop.done) routeLineCoords.push([loc.lat, loc.lon]);
    boundsPoints.push([loc.lat, loc.lon]);
    const key = `${loc.lat.toFixed(5)},${loc.lon.toFixed(5)}`;
    if (!pinGroups.has(key)) pinGroups.set(key, []);
    pinGroups.get(key).push({ stop, num: idx + 1 });
  });

  for (const group of pinGroups.values()) {
    const { stop: lead } = group[0];
    const isCurrent = group.some(({ stop }) => !stop.done && stop.id === state.activeStopId);
    const allDone = group.every(({ stop }) => stop.done);
    const numbers = group.filter(({ stop }) => !stop.done).map(({ num }) => num);
    let label;
    if (allDone) label = group.length > 1 ? `✓${group.length}` : '✓';
    else if (numbers.length === 1) label = String(numbers[0]);
    else if (numbers.length === 2) label = `${numbers[0]},${numbers[1]}`;
    else label = `${numbers[0]}+${numbers.length - 1}`;
    const width = Math.max(28, 12 + label.length * 8);

    const icon = window.L.divIcon({
      className: '',
      html: `<div class="map-pin-icon ${isCurrent ? 'current' : ''} ${allDone ? 'done' : ''}" style="width:${width}px;height:28px;">${label}</div>`,
      iconSize: [width, 28],
      iconAnchor: [width / 2, 14]
    });

    const marker = window.L.marker([locationOf(lead).lat, locationOf(lead).lon], { icon });
    const popupDiv = document.createElement('div');
    if (group.length > 1) {
      const head = document.createElement('div');
      head.className = 'map-pop-meta';
      head.textContent = `${group.length} stops at this spot`;
      popupDiv.appendChild(head);
    }

    group.forEach(({ stop, num }, i) => {
      const disp = stopDisplay(stop, state.areaLabel);
      const item = document.createElement('div');
      item.className = 'map-pop-item';
      item.innerHTML = `
        <div class="map-pop-title">${stop.done ? '✓' : `#${num}`}: ${escapeHtml(disp.houseNumber)} ${escapeHtml(disp.streetName)}${disp.unit ? ` · ${escapeHtml(disp.unit)}` : ''}</div>
        <div class="map-pop-meta">
          ${stop.packages || 1} pkg${(stop.packages || 1) > 1 ? 's' : ''}${zoneSummary(stop) ? ` · ${escapeHtml(zoneSummary(stop))}` : ''}
        </div>
        <div class="map-pop-actions">
          <button data-act="hud" class="map-pop-btn primary" type="button">Show in Drive</button>
          <button data-act="maps" class="map-pop-btn maps" type="button">${state.navApp === 'waze' ? 'Waze ↗' : 'Maps ↗'}</button>
        </div>
      `;
      item.querySelector('[data-act="hud"]')?.addEventListener('click', () => {
        // A delivered stop opens in Drive (big button = Undeliver); the map never changes it.
        if (stop.done) {
          leafletMap?.closePopup();
          showDeliveredStopInDrive(stop.id);
          return;
        }
        state.activeStopId = stop.id;
        saveState();
        renderAll();
        switchView('drive');
      });
      item.querySelector('[data-act="maps"]')?.addEventListener('click', () => {
        openSingleStopInMaps(stop);
      });
      popupDiv.appendChild(item);
    });

    marker.bindPopup(popupDiv, { maxHeight: 320 });
    leafletLayerGroup.addLayer(marker);
  }

  if (routeLineCoords.length >= 2) {
    const poly = window.L.polyline(routeLineCoords, {
      color: '#0ea5e9',
      weight: 3.5,
      opacity: 0.85,
      dashArray: '7, 6'
    });
    leafletLayerGroup.addLayer(poly);
  }

  // "Place on map": a draggable pin for one stop; the driver drags it to the house and saves.
  const placingStop = placingStopId ? state.stops.find((s) => s.id === placingStopId) : null;
  renderPlacingBar(placingStop);
  if (placingStop) {
    const firstPin = boundsPoints[0] ? { lat: boundsPoints[0][0], lon: boundsPoints[0][1] } : null;
    const start = placingPoint || locationOf(placingStop) || (state.gpsCoords?.lat ? state.gpsCoords : null) || firstPin || leafletMap.getCenter();
    placingPoint = { lat: start.lat, lon: start.lon ?? start.lng };
    const icon = window.L.divIcon({
      className: '',
      html: '<div class="map-pin-icon current placing">⇕</div>',
      iconSize: [34, 34],
      iconAnchor: [17, 17]
    });
    const marker = window.L.marker([placingPoint.lat, placingPoint.lon], { icon, draggable: true, autoPan: true });
    marker.on('dragend', () => {
      const p = marker.getLatLng();
      placingPoint = { lat: p.lat, lon: p.lng };
    });
    leafletLayerGroup.addLayer(marker);
    leafletMap.setView([placingPoint.lat, placingPoint.lon], Math.max(leafletMap.getZoom(), 17));
    return;
  }

  // Keep the driver's zoom on redraws; fit to the pins only when Preview opens
  if (fitMapOnNextDraw && boundsPoints.length > 0) {
    leafletMap.fitBounds(boundsPoints, { padding: [36, 36], maxZoom: 16 });
    fitMapOnNextDraw = false;
  }
}

/* ==========================================
   RENDER 4: SHIFT LOGS
   ========================================== */
function renderShiftLogs() {
  const countLabel = document.getElementById('log-count-label');
  const listEl = document.getElementById('shift-logs-list');
  if (!listEl) return;

  const logs = state.shiftLogs || [];
  if (countLabel) {
    countLabel.textContent = `${logs.length} shift${logs.length === 1 ? '' : 's'}`;
  }

  if (logs.length === 0) {
    listEl.innerHTML = `
      <div class="card-panel log-empty">
        <div class="log-empty-title">No Saved Shifts Yet</div>
        <p class="helper-hint">
          Tap <strong>New Shift</strong> in the Stops tab when finishing a route to save your itinerary here. (<strong>Reset Shift</strong> wipes without saving.)
        </p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = logs
    .map((log) => {
      const dt = new Date(log.startedAt || log.savedAt);
      const dateStr = dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
      const startClock = formatClockTime(log.startedAt || log.savedAt);
      const endClock = formatClockTime(log.endedAt || log.savedAt);
      const windowStr = startClock && endClock && startClock !== endClock ? `${startClock} – ${endClock}` : startClock;
      const incomplete = Math.max(0, (log.totalStops || 0) - (log.deliveredStops || 0));

      const hasTotalTime = typeof log.totalDurationMs === 'number' && log.totalDurationMs >= 0;
      const totalTimeLabel = hasTotalTime
        ? formatDuration(log.totalDurationMs, { includeSeconds: log.totalDurationMs < 60000 })
        : '';
      const hasAvgGap = typeof log.avgBetweenMs === 'number' && log.avgBetweenMs > 0;
      const avgGapLabel = hasAvgGap ? formatDuration(log.avgBetweenMs) : '';
      const cover = logCoverage(log);

      return `
        <div class="log-card" data-log-id="${escapeHtml(log.id)}">
          <div class="log-card-header">
            <div class="log-date">${escapeHtml(dateStr)}</div>
            <div class="log-meta">
              ${windowStr ? `${escapeHtml(windowStr)} · ` : ''}${log.carrier && log.carrier !== 'None' ? `${escapeHtml(carrierName(log.carrier))}` : 'Route'}${log.areaLabel ? ` · ${escapeHtml(log.areaLabel)}` : ''}
            </div>
          </div>

          <div class="log-stats-row">
            ${totalTimeLabel ? `<span class="log-stat-pill tone-teal">Total: ${escapeHtml(totalTimeLabel)}</span>` : ''}
            ${avgGapLabel ? `<span class="log-stat-pill">Avg gap: ${escapeHtml(avgGapLabel)}</span>` : ''}
            <span class="log-stat-pill tone-green">${log.deliveredStops}/${log.totalStops} Delivered</span>
            ${incomplete > 0 ? `<span class="log-stat-pill tone-amber">${incomplete} Incomplete</span>` : ''}
            <span class="log-stat-pill tone-violet">${log.totalPackages || log.totalStops} Pkgs</span>
            ${cover.areaLabel ? `<span class="log-stat-pill">Area: ${escapeHtml(cover.areaLabel)}</span>` : ''}
            ${cover.milesLabel ? `<span class="log-stat-pill">Stop to stop: ${escapeHtml(cover.milesLabel)}</span>` : ''}
          </div>

          <!-- Actions on their own row, so the title has the full width. Delete left, Details right (v1.34). -->
          <div class="log-card-actions">
            <button class="text-action-btn tone-danger" data-delete-log="${escapeHtml(log.id)}" type="button">Delete</button>
            <button class="text-action-btn" data-toggle-log="${escapeHtml(log.id)}" type="button">Details</button>
          </div>

          <div id="log-details-${escapeHtml(log.id)}" class="log-stops-details">
            ${log.startedAt ? `<div class="log-shift-start">Shift clock started ${escapeHtml(formatClockTime(log.startedAt))} (first package added)</div>` : ''}
            ${cover.note ? `<div class="log-shift-start">${escapeHtml(cover.note)}</div>` : ''}
            ${(log.stops || [])
              .map((s, idx) => {
                const d = stopDisplay(s, log.areaLabel);
                const delivClock = s.done && s.deliveredAt ? formatClockTime(s.deliveredAt) : '';
                const splitStr = s.done && typeof s.splitMs === 'number' ? `+${formatDuration(s.splitMs)}` : '';
                return `
                  <div class="log-stop-line">
                    <div class="log-stop-main">
                      <div class="log-stop-title">
                        <strong class="log-stop-mark ${s.done ? 'tone-green' : 'tone-amber'}">${s.done ? '✓' : '○'}</strong>
                        ${idx + 1}. ${escapeHtml(d.houseNumber)} ${escapeHtml(d.streetName)}${d.unit ? ' ' + escapeHtml(d.unit) : ''}
                      </div>
                      ${(delivClock || zoneSummary(s)) ? `
                        <div class="log-stop-sub">
                          ${delivClock ? `<span class="log-clock-text">Delivered ${escapeHtml(delivClock)}</span>` : ''}
                          ${zoneSummary(s) ? `<span class="zone-text">${escapeHtml(zoneSummary(s))}</span>` : ''}
                        </div>
                      ` : ''}
                    </div>
                    <span class="log-stop-side">
                      ${splitStr ? `<span class="log-split-pill" title="Time since previous stop (or shift start for 1st delivery)">${escapeHtml(splitStr)}</span>` : ''}
                      ${renderPkgBadge(s.packages || 1, true)}
                    </span>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-toggle-log]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const box = document.getElementById(`log-details-${btn.dataset.toggleLog}`);
      if (box) {
        const open = box.classList.toggle('open');
        btn.textContent = open ? 'Hide' : 'Details';
      }
    });
  });

  listEl.querySelectorAll('[data-delete-log]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await openConfirmDialog({
        title: 'Delete Shift Log?',
        message: 'Remove this saved shift from your Log history?',
        confirmLabel: 'Delete',
        danger: true
      });
      if (!ok) return;
      state.shiftLogs = state.shiftLogs.filter((l) => l.id !== btn.dataset.deleteLog);
      saveLogs();
      renderShiftLogs();
    });
  });
}

/* ==========================================
   MASTER RENDER
   ========================================== */
/** Stops screen: show or hide the Add Stops body and the Route & Shift Controls card together. */
function renderControlsCollapsed() {
  const collapsed = Boolean(state.controlsCollapsed);
  const body = document.getElementById('add-stops-body');
  const routePanel = document.getElementById('route-controls-panel');
  const btn = document.getElementById('controls-toggle-btn');
  const heading = document.getElementById('add-stops-heading');
  if (body) body.hidden = collapsed;
  if (routePanel) routePanel.hidden = collapsed;
  if (heading) heading.textContent = collapsed ? 'Add Stops · Route & Shift' : 'Add Stops';
  if (btn) {
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    const label = btn.querySelector('.controls-toggle-text');
    if (label) label.textContent = collapsed ? 'Show' : 'Hide';
    btn.title = collapsed ? 'Show Add Stops and Route & Shift Controls' : 'Hide Add Stops and Route & Shift Controls';
  }
}

function renderAll() {
  renderCarrierBadge();
  renderDriveHUD();
  renderStopsView();
  // The Log is built only when it's on screen (it holds every saved shift); opening it builds it
  if (state.currentView === 'log') renderShiftLogs();
  if (state.currentView === 'map') {
    initOrUpdateMap();
  }
}

/* ==========================================
   NEW SHIFT, RESET SHIFT & DEMO HELPERS
   ========================================== */
async function handleNewShiftClick() {
  if (state.stops.length === 0) {
    showToast('Add stops before saving a shift');
    return;
  }

  const incompleteCount = getPendingStops().length;
  if (incompleteCount > 0) {
    const confirmed = await openConfirmDialog({
      title: 'Incomplete Stops Remaining',
      message: `You still have ${incompleteCount} incomplete stop${incompleteCount > 1 ? 's' : ''} out of ${state.stops.length}. Save this itinerary to the Log and start a new shift?`,
      confirmLabel: 'Save & New Shift',
      danger: false
    });
    if (!confirmed) return;
  }

  const now = Date.now();
  const deliveredStops = state.stops.filter((s) => s.done);
  const deliveredCount = deliveredStops.length;
  const totalPackages = state.stops.reduce((sum, s) => sum + (s.packages || 1), 0);

  const deliveredTimestamps = deliveredStops
    .map((s) => s.deliveredAt)
    .filter((t) => typeof t === 'number')
    .sort((a, b) => a - b);

  const startedAt = state.shiftStartedAt || deliveredTimestamps[0] || now;
  const endedAt = deliveredTimestamps.length > 0 ? deliveredTimestamps[deliveredTimestamps.length - 1] : now;
  const totalDurationMs = Math.max(0, endedAt - startedAt);

  // Average elapsed time between consecutive deliveries (or splitMs if 1 delivery)
  let avgBetweenMs = null;
  if (deliveredTimestamps.length >= 2) {
    avgBetweenMs = Math.round((deliveredTimestamps[deliveredTimestamps.length - 1] - deliveredTimestamps[0]) / (deliveredTimestamps.length - 1));
  } else if (deliveredStops.length === 1 && typeof deliveredStops[0].splitMs === 'number') {
    avgBetweenMs = deliveredStops[0].splitMs;
  }

  state.shiftLogs.unshift({
    id: uid(),
    savedAt: new Date(now).toISOString(),
    startedAt,
    endedAt,
    totalDurationMs,
    avgBetweenMs,
    carrier: state.carrier || 'UPS',
    areaLabel: state.areaLabel || '',
    totalStops: state.stops.length,
    deliveredStops: deliveredCount,
    totalPackages,
    stops: state.stops.map((s) => ({
      rawAddress: s.rawAddress,
      unit: s.unit || '',
      zone: s.zone || '',
      pkgZones: getPkgZones(s),
      note: s.note || '',
      packages: s.packages || 1,
      done: Boolean(s.done),
      deliveredAt: typeof s.deliveredAt === 'number' ? s.deliveredAt : undefined,
      splitMs: typeof s.splitMs === 'number' ? s.splitMs : undefined,
      // Map pin (v1.33, optional: older logs and stops without a verified location have none),
      // for the Log's area and stop-to-stop miles. ~1 m precision is plenty.
      ...(locationOf(s) ? { lat: +locationOf(s).lat.toFixed(5), lon: +locationOf(s).lon.toFixed(5) } : {})
    }))
  });

  // Keep up to 100 historical shifts
  if (state.shiftLogs.length > 100) {
    state.shiftLogs = state.shiftLogs.slice(0, 100);
  }

  state.stops = [];
  state.shiftStartedAt = null;
  state.activeStopId = null;
  lastAddActions = [];
  saveLogs();
  saveState();
  renderAll();
  showToast('Shift saved to Log — ready for new shift');
  autoDetectLocation();
}

async function clearAllStops() {
  if (state.stops.length === 0) {
    showToast('Route is already empty');
    return;
  }
  const ok = await openConfirmDialog({
    title: 'Reset Shift Without Logging?',
    message: `Wipe all ${state.stops.length} current stop(s) without saving to the Shift Log?`,
    confirmLabel: 'Reset Shift',
    danger: true
  });
  if (!ok) return;

  state.stops = [];
  state.shiftStartedAt = null;
  state.activeStopId = null;
  saveState();
  renderAll();
  showToast('Shift wiped (no log saved)');
  autoDetectLocation();
}

/* ==========================================
   BACKUP & RESTORE (manual file download / pick)
   ========================================== */
function formatBackupTime(ts) {
  return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function renderBackupStatus() {
  const el = document.getElementById('backup-status');
  if (!el) return;
  let meta = null;
  try {
    meta = JSON.parse(localStorage.getItem(BACKUP_META_KEY) || 'null');
  } catch {
    meta = null;
  }
  el.textContent = meta && typeof meta.lastBackupAt === 'number'
    ? `Last backup: ${formatBackupTime(meta.lastBackupAt)}`
    : 'No backup yet';
}

/** Download route + shift history + settings as one JSON file (Gemini and Google keys left out). */
function downloadBackup() {
  saveState();
  saveLogs();
  let savedState = {};
  let savedLogs = [];
  try {
    savedState = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
    savedLogs = JSON.parse(localStorage.getItem(LOGS_KEY) || '[]') || [];
  } catch {
    showToast('Could not read saved data for backup');
    return;
  }
  for (const setting of SETTINGS) {
    if (setting.secret) delete savedState[setting.key]; // API keys never go into backup files
  }

  const now = Date.now();
  const backup = {
    kind: 'enki-route-backup',
    backupFormat: 1,
    appVersion: APP_VERSION,
    createdAt: now,
    state: savedState,
    logs: Array.isArray(savedLogs) ? savedLogs : []
  };

  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = BACKUP_FILE_NAME;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);

  try {
    localStorage.setItem(BACKUP_META_KEY, JSON.stringify({ lastBackupAt: now }));
  } catch {
    // status line just won't update
  }
  renderBackupStatus();
  showToast(`Backup downloaded (${backup.logs.length} shift log${backup.logs.length === 1 ? '' : 's'})`);
}

/** Read a picked backup file, confirm, then replace saved data and reload so loadState() validates it. */
async function restoreFromBackupFile(file) {
  if (!file) return;
  let backup;
  try {
    backup = JSON.parse(await file.text());
  } catch {
    showToast('That file is not an ENKI Route backup');
    return;
  }
  const valid = backup && backup.kind === 'enki-route-backup'
    && backup.state && typeof backup.state === 'object' && Array.isArray(backup.logs);
  if (!valid) {
    showToast('That file is not an ENKI Route backup');
    return;
  }

  // The confirm dialog sits under Settings, so close Settings first
  document.getElementById('settings-modal')?.classList.remove('open');
  const stopCount = Array.isArray(backup.state.stops) ? backup.state.stops.length : 0;
  const when = typeof backup.createdAt === 'number' ? formatBackupTime(backup.createdAt) : 'unknown date';
  const ok = await openConfirmDialog({
    title: 'Restore Backup?',
    message: `Backup from ${when}\n${stopCount} stop${stopCount === 1 ? '' : 's'} · ${backup.logs.length} shift log${backup.logs.length === 1 ? '' : 's'}\n\nThis replaces your current route, shift history and settings. Your Gemini and Google keys stay as they are.`,
    confirmLabel: 'Restore',
    danger: true
  });
  if (!ok) return;

  // The phone's own API keys stay as they are (backups never hold them)
  const keptKeys = Object.fromEntries(SETTINGS.filter((setting) => setting.secret).map((setting) => [setting.key, state[setting.key]]));
  const restoredState = { ...backup.state, ...keptKeys };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(restoredState));
    localStorage.setItem(LOGS_KEY, JSON.stringify(backup.logs));
  } catch {
    showToast('Phone storage refused the restore — nothing was changed');
    return;
  }
  location.reload();
}

async function loadDemoRoute() {
  if (!state.areaLabel) state.areaLabel = 'Prescott Valley, AZ';
  await addStopsWithDuplicateCheck(SAMPLE_STOPS);
  document.getElementById('settings-modal')?.classList.remove('open');
  switchView('drive');
  showToast('Loaded 6 Prescott Valley demo stops');
}

/* ==========================================
   ADDRESS SUGGESTIONS IN THE ADD / EDIT POPUP (Google, through the lookup module)
   ========================================== */
let addrPick = null; // verified lookup result of the suggestion the driver picked
let addrSuggestTimer = null;
let addrSuggestSeq = 0;

function setAddrStatus(text, tone = '') {
  const el = document.getElementById('addr-check-status');
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || '';
  el.className = `addr-check-status ${tone}`;
}

function hideAddrSuggestions() {
  const list = document.getElementById('addr-suggest-list');
  if (list) {
    list.hidden = true;
    list.innerHTML = '';
  }
}

/** Called each time the popup opens. `stop` is the stop being edited (null when adding). */
function resetAddressAssist(stop, { autoSuggest = false } = {}) {
  clearTimeout(addrSuggestTimer);
  addrSuggestSeq++;
  newSuggestSession();
  addrPick = null;
  hideAddrSuggestions();
  setAddrStatus('');
  const placeBtn = document.getElementById('edit-place-on-map-btn');
  if (placeBtn) placeBtn.hidden = !stop || stop.done || stop.addrCheck === 'ok'; // only ⚠ / unchecked stops
  if (stop?.addrCheck === 'ok') {
    const by = { google: ' by Google', 'google-pick': ' (picked from Google)', manual: ' (placed on map)', demo: ' (demo stop)' }[stop.addrSource] || '';
    setAddrStatus(`✓ Address verified${by}`, 'ok');
  } else if (stop?.addrCheck === 'review') {
    setAddrStatus(
      hasGoogleKey()
        ? '⚠ Not verified. Pick the right address below, fix it, or place it on the map.'
        : '⚠ Not verified. Fix the address or place it on the map. (A Google key in Settings adds suggestions.)',
      'warn'
    );
  }
  const input = document.getElementById('edit-addr-input');
  if (autoSuggest && input?.value.trim()) requestAddrSuggestions(input.value, 0);
}

function requestAddrSuggestions(text, delayMs = 350) {
  clearTimeout(addrSuggestTimer);
  if (!hasGoogleKey()) return;
  const value = String(text || '').trim();
  if (value.length < 5) {
    hideAddrSuggestions();
    return;
  }
  addrSuggestTimer = setTimeout(async () => {
    const seq = ++addrSuggestSeq;
    try {
      const list = await suggestAddresses(value, lookupContext());
      if (seq !== addrSuggestSeq) return; // a newer search started
      renderAddrSuggestions(list);
    } catch (err) {
      if (seq !== addrSuggestSeq) return;
      hideAddrSuggestions();
      setAddrStatus(`Google suggestions unavailable: ${err?.message || 'network error'}`, 'warn');
    }
  }, delayMs);
}

function renderAddrSuggestions(list) {
  const el = document.getElementById('addr-suggest-list');
  if (!el) return;
  el.hidden = false;
  if (list.length === 0) {
    el.innerHTML = '<div class="addr-suggest-empty">No matching addresses found</div>';
    return;
  }
  el.innerHTML = list
    .map((s, i) => `
      <button class="addr-suggest-item" type="button" data-suggest-index="${i}">
        <span class="addr-suggest-main">${escapeHtml(s.main)}</span>
        <span class="addr-suggest-sub">${escapeHtml(s.secondary)}</span>
      </button>
    `)
    .join('');
  el.querySelectorAll('[data-suggest-index]').forEach((btn) => {
    btn.addEventListener('click', () => pickAddrSuggestion(list[parseInt(btn.dataset.suggestIndex, 10)]));
  });
}

async function pickAddrSuggestion(suggestion) {
  if (!suggestion) return;
  const input = document.getElementById('edit-addr-input');
  setAddrStatus('Getting exact location...', '');
  const result = await resolveSuggestion(suggestion, { unit: '' }); // fills the address box only; the Unit box stays
  if (!result.verified) {
    setAddrStatus("That suggestion isn't a house address. Pick another or type the number.", 'warn');
    return;
  }
  input.value = result.matchedAddress;
  addrPick = { ...result, source: 'google-pick' }; // picked by the driver: kept on Route City re-checks
  hideAddrSuggestions();
  setAddrStatus('✓ Address verified by Google', 'ok');
}

/** The picked suggestion, if the address box still says exactly what was picked. */
function currentAddrPick() {
  const value = document.getElementById('edit-addr-input')?.value.trim();
  return addrPick && value === addrPick.matchedAddress ? addrPick : null;
}

/* ==========================================
   EDIT STOP & CONFIRM-ADD MODAL
   ========================================== */
function openEditModal(stopId) {
  const stop = state.stops.find((s) => s.id === stopId);
  if (!stop) return;
  modalMode = 'edit';
  editingStopId = stopId;
  editingPkgZones = getPkgZones(stop);

  document.getElementById('edit-modal-title').textContent = 'Edit Stop';
  document.getElementById('edit-addr-input').value = stop.rawAddress;
  document.getElementById('edit-unit-input').value = stop.unit || '';
  document.getElementById('edit-note-input').value = stop.note || '';
  document.getElementById('edit-delete-btn').textContent = 'Delete';
  document.getElementById('edit-save-btn').textContent = 'Save';

  renderEditPackageZones();
  resetAddressAssist(stop, { autoSuggest: stop.addrCheck === 'review' });
  document.getElementById('edit-modal').classList.add('open');
}

function openVerifyAddModal(parsedItem, resumeVoiceAfter = false, title = 'Confirm Stop') {
  modalMode = 'confirm-add';
  editingStopId = null;
  editingPkgZones = Array.isArray(parsedItem.pkgZones)
    ? parsedItem.pkgZones.slice()
    : new Array(Math.max(1, parseInt(parsedItem.packages, 10) || 1)).fill(parsedItem.zone || '');
  confirmAddResumeVoice = resumeVoiceAfter;

  document.getElementById('edit-modal-title').textContent = title;
  document.getElementById('edit-addr-input').value = parsedItem.rawAddress || '';
  document.getElementById('edit-unit-input').value = parsedItem.unit || '';
  document.getElementById('edit-note-input').value = parsedItem.note || '';
  document.getElementById('edit-delete-btn').textContent = 'Cancel';
  document.getElementById('edit-save-btn').textContent = 'Add Stop';

  renderEditPackageZones();
  resetAddressAssist(null, { autoSuggest: Boolean(parsedItem.rawAddress) });
  document.getElementById('edit-modal').classList.add('open');
  if (!parsedItem.rawAddress) {
    setTimeout(() => document.getElementById('edit-addr-input')?.focus(), 80);
  }
}

/** Manual entry: the confirm popup with a blank address (type it or use keyboard voice typing). */
function openManualAddModal() {
  stopVoiceListening();
  openVerifyAddModal({ rawAddress: '', note: '', packages: 1 }, false, 'Add Stop');
}

function syncEditZoneChips() {
  const zone = editingPkgZones[0] || '';
  document.querySelectorAll('[data-edit-zone]').forEach((btn) => {
    const selected = btn.dataset.editZone === zoneButtonFor(zone);
    btn.classList.toggle('selected', selected);
    if (btn.dataset.editZone === 'BACK') btn.textContent = selected ? zone : 'BACK';
  });
}

/* ==========================================
   BACK BUTTON (v1.33): tap = BACK. Hold (or start sliding) and it grows into a slider:
   slide left = BACK L, right = BACK R, let go in the middle = BACK.
   ========================================== */
const BACK_HOLD_MS = 300;       // hold this long and the slider opens
const BACK_SLIDE_PX = 36;       // half the middle segment (styles.css .back-slider: 72px)
const BACK_MOVE_START_PX = 12;  // a quick sideways slide opens it without waiting

/** Wire one BACK chip. `onPick(zone)` gets 'BACK', 'BACK L' or 'BACK R'. */
function wireBackChip(chip, onPick) {
  let start = null;          // { x, y, id } of the finger that went down
  let timer = null;
  let slider = null;         // the grown slider while holding
  let centerX = 0;           // slider middle (picks are measured from here)
  let current = 'BACK';
  let skipClickUntil = 0;

  const highlight = (zone, buzz = true) => {
    if (buzz && zone !== current) navigator.vibrate?.(12);
    current = zone;
    slider?.querySelectorAll('[data-slide-zone]').forEach((seg) => {
      seg.classList.toggle('active', seg.dataset.slideZone === zone);
    });
  };

  const open = () => {
    clearTimeout(timer);
    timer = null;
    if (slider || !start) return;
    const r = chip.getBoundingClientRect();
    slider = document.createElement('div');
    slider.className = 'back-slider';
    slider.setAttribute('aria-hidden', 'true');
    slider.innerHTML = `
      <span class="back-slider-seg" data-slide-zone="BACK L">◀ BACK L</span>
      <span class="back-slider-seg" data-slide-zone="BACK">BACK</span>
      <span class="back-slider-seg" data-slide-zone="BACK R">BACK R ▶</span>`;
    document.body.appendChild(slider);
    // Centred on the thumb, above it so the thumb doesn't cover it (below if there's no room)
    const w = slider.offsetWidth;
    const h = slider.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, start.x - w / 2));
    const top = r.top - h - 12 >= 8 ? r.top - h - 12 : r.bottom + 12;
    slider.style.left = `${left}px`;
    slider.style.top = `${top}px`;
    centerX = left + w / 2;
    chip.classList.add('holding');
    try { chip.setPointerCapture(start.id); } catch { /* finger already gone */ }
    navigator.vibrate?.(20);
    highlight(backZoneForSlide(start.x - centerX, BACK_SLIDE_PX), false);
  };

  const close = () => {
    clearTimeout(timer);
    timer = null;
    start = null;
    slider?.remove();
    slider = null;
    chip.classList.remove('holding');
  };

  chip.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    close();
    start = { x: e.clientX, y: e.clientY, id: e.pointerId };
    current = 'BACK';
    timer = setTimeout(open, BACK_HOLD_MS);
  });

  chip.addEventListener('pointermove', (e) => {
    if (!start || e.pointerId !== start.id) return;
    if (!slider) {
      const dx = Math.abs(e.clientX - start.x);
      const dy = Math.abs(e.clientY - start.y);
      if (dx >= BACK_MOVE_START_PX && dx > dy) open();
      else if (dy >= BACK_MOVE_START_PX) close(); // scrolling the page, not choosing
      if (!slider) return;
    }
    highlight(backZoneForSlide(e.clientX - centerX, BACK_SLIDE_PX));
  });

  chip.addEventListener('pointerup', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const picked = slider ? current : null;
    close();
    if (picked) {
      skipClickUntil = Date.now() + 600; // the click that follows this lift is not a tap
      onPick(picked);
    }
  });
  chip.addEventListener('pointercancel', close);

  // While the slider is open the page must not scroll (touch-action: pan-y lets it start otherwise)
  chip.addEventListener('touchmove', (e) => { if (slider) e.preventDefault(); }, { passive: false });
  // No long-press menu / text selection on this button
  chip.addEventListener('contextmenu', (e) => e.preventDefault());

  chip.addEventListener('click', (e) => {
    if (Date.now() < skipClickUntil) {
      e.preventDefault();
      return;
    }
    onPick('BACK');
  });
}

/**
 * One package: the familiar chip row. Several packages: one row per package with its own
 * zone picker, so e.g. package 1 can be FRONT and packages 2–3 TRUNK.
 */
function renderEditPackageZones() {
  document.getElementById('pkg-count-val').textContent = String(editingPkgZones.length);
  const chipRow = document.getElementById('edit-zone-row');
  const list = document.getElementById('edit-pkg-zone-list');
  if (!chipRow || !list) return;

  if (editingPkgZones.length <= 1) {
    chipRow.hidden = false;
    list.hidden = true;
    list.innerHTML = '';
    syncEditZoneChips();
    return;
  }

  chipRow.hidden = true;
  list.hidden = false;
  const options = ['', ...CAR_ZONES];
  list.innerHTML = editingPkgZones
    .map((zone, i) => `
      <label class="pkg-zone-item">
        <span class="pkg-zone-label">Package ${i + 1}</span>
        <select class="select-input pkg-zone-select" data-pkg-zone-index="${i}">
          ${options.map((z) => `<option value="${escapeHtml(z)}" ${z === zone ? 'selected' : ''}>${z ? escapeHtml(z) : 'Not placed'}</option>`).join('')}
          ${zone && !options.includes(zone) ? `<option value="${escapeHtml(zone)}" selected>${escapeHtml(zone)}</option>` : ''}
        </select>
      </label>
    `)
    .join('');
  list.querySelectorAll('[data-pkg-zone-index]').forEach((sel) => {
    sel.addEventListener('change', () => {
      editingPkgZones[parseInt(sel.dataset.pkgZoneIndex, 10)] = sel.value;
    });
  });
}

function resizeEditingPackages(count) {
  editingPkgZones = setStopPackageCount({ pkgZones: editingPkgZones.slice(), packages: editingPkgZones.length }, count).pkgZones;
  renderEditPackageZones();
}

function closeEditModal(shouldResumeVoice = false) {
  const resume = shouldResumeVoice && modalMode === 'confirm-add' && confirmAddResumeVoice;
  editingStopId = null;
  confirmAddResumeVoice = false;
  document.getElementById('edit-modal').classList.remove('open');
  if (resume && voiceLoaderInstance && state.currentView === 'stops') {
    setTimeout(() => voiceLoaderInstance.start(), 220);
  }
}

/* ==========================================
   API KEYS: status on Settings, the keys themselves on the Advanced screen
   Each key that is set is checked when the app opens and when it's saved. No key = no line.
   ========================================== */
const KEY_CHECKS = {
  googleMapsKey: {
    label: 'Google Maps key',
    test: async () => {
      const n = await testGoogleKey();
      if (n === 0) throw Object.assign(new Error('answered with no addresses — is Places API (New) enabled?'), { refused: true });
    }
  },
  geminiApiKey: { label: 'Gemini key', test: () => testGeminiKey(state.geminiApiKey) }
};
// { [key]: { state: 'checking' | 'ok' | 'bad' | 'unknown', message } }
const keyStatus = {};

async function checkApiKey(key) {
  if (!state[key]) {
    delete keyStatus[key];
    renderKeyStatus();
    return;
  }
  keyStatus[key] = { state: 'checking', message: '' };
  renderKeyStatus();
  try {
    await KEY_CHECKS[key].test();
    keyStatus[key] = { state: 'ok', message: '' };
  } catch (err) {
    // Refused by Google (bad key, wrong site, API off, quota) vs. no answer (offline, slow)
    const refused = Boolean(err?.refused || err?.status);
    keyStatus[key] = { state: refused ? 'bad' : 'unknown', message: refused ? (err?.message || '') : 'no connection' };
  }
  renderKeyStatus();
}

function checkAllApiKeys() {
  for (const key of Object.keys(KEY_CHECKS)) checkApiKey(key);
}

function renderKeyStatus() {
  const list = document.getElementById('key-status-list');
  if (!list) return;
  const lines = Object.keys(KEY_CHECKS)
    .filter((key) => state[key])
    .map((key) => {
      const st = keyStatus[key] || { state: 'checking' };
      const text = {
        checking: 'checking…',
        ok: '✓ working',
        bad: `✗ not working — ${st.message}`,
        unknown: `couldn't check (${st.message})`
      }[st.state];
      return `<div class="key-status key-status-${st.state}"><span class="key-status-name">${escapeHtml(KEY_CHECKS[key].label)}:</span> ${escapeHtml(text)}</div>`;
    });
  list.hidden = lines.length === 0;
  list.innerHTML = lines.join('');
}

function openAdvancedModal() {
  fillSettingsForm('advanced');
  document.getElementById('advanced-modal')?.classList.add('open');
}

function saveAdvancedKeys() {
  const changed = readSettingsForm('advanced');
  if (changed.includes('googleMapsKey')) {
    setGoogleMapsKey(state.googleMapsKey);
    if (state.googleMapsKey) {
      // Re-check stops the free lookup couldn't confirm, now that Google can help
      scheduleBackgroundGeocode(state.stops.filter((st) => !st.done && st.addrCheck !== 'ok'), { recheck: true });
    }
  }
  saveState();
  for (const key of changed) checkApiKey(key);
  document.getElementById('advanced-modal')?.classList.remove('open');
  showToast(changed.length ? 'Keys saved' : 'No changes');
}

function openSettingsModal() {
  const settingsModal = document.getElementById('settings-modal');
  fillSettingsForm('settings');
  renderKeyStatus();

  const qrBody = document.getElementById('phone-qr-body');
  if (qrBody) {
    const url = window.location.href;
    const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.protocol === 'file:';
    if (isLocal) {
      qrBody.textContent = 'Open your hosted HTTPS link to view the phone QR code.';
    } else {
      const qrSrc = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&margin=8&data=${encodeURIComponent(url)}`;
      qrBody.innerHTML = `
        <img src="${escapeHtml(qrSrc)}" alt="QR Code for ENKI Route" class="qr-img" />
        <div class="qr-url">${escapeHtml(url)}</div>
      `;
    }
  }

  settingsModal?.classList.add('open');
}

/* ==========================================
   INITIALIZATION & EVENT WIRING
   ========================================== */
function initApp() {
  const settingsVersion = document.getElementById('settings-version');
  if (settingsVersion) settingsVersion.textContent = `ENKI Route v${APP_VERSION}`;
  loadState();
  setGoogleMapsKey(state.googleMapsKey);
  setLookupRangeMiles(state.lookupRangeMiles);
  checkAllApiKeys();
  // Stops saved before v1.24 (or added offline) haven't been checked yet: check them quietly.
  setTimeout(() => scheduleBackgroundGeocode(state.stops), 1500);
  applyTheme();
  renderAll();
  // Empty route on open = new route: check where we are automatically
  if (state.stops.length === 0) autoDetectLocation();
  requestWakeLock();
  initPassiveGPSWatch();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  document.querySelectorAll('.seg-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      if (tab.disabled) return;
      switchLoaderTab(tab.dataset.loader);
      if (tab.dataset.loader === 'manual') openManualAddModal();
    });
  });

  document.getElementById('wake-indicator')?.addEventListener('click', async () => {
    const on = await requestWakeLock();
    showToast(on ? 'Screen stays on' : "The phone didn't allow keeping the screen on (Battery Saver?)");
  });

  document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
    state.theme = state.theme === 'day' ? 'night' : 'day';
    applyTheme();
    saveState();
  });

  document.getElementById('settings-btn')?.addEventListener('click', openSettingsModal);
  document.getElementById('carrier-header-pill')?.addEventListener('click', openSettingsModal);

  // Area Input & Detect GPS
  const areaInput = document.getElementById('area-input');
  areaInput?.addEventListener('change', () => {
    if (setRouteCity(areaInput.value)) showToast('Route City changed — checking all stops again');
  });

  const detectGpsBtn = document.getElementById('detect-gps-btn');
  detectGpsBtn?.addEventListener('click', async () => {
    detectGpsBtn.classList.add('locating');
    detectGpsBtn.disabled = true;
    try {
      const { area: label } = await readGps({ withArea: true });
      if (!label) throw new Error('Could not detect the town from GPS.');
      const rechecking = setRouteCity(label);
      showToast(rechecking ? `Route City set: ${label} — checking all stops again` : `Route City: ${label}`);
    } catch (err) {
      showToast(err?.message || 'Could not detect GPS. Enter City/ZIP manually.');
    } finally {
      detectGpsBtn.classList.remove('locating');
      detectGpsBtn.disabled = false;
    }
  });

  // Hide / Show: one tap folds away Add Stops and Route & Shift Controls together
  document.getElementById('controls-toggle-btn')?.addEventListener('click', () => {
    state.controlsCollapsed = !state.controlsCollapsed;
    saveState();
    renderControlsCollapsed();
  });

  // 📌 Return-here pin: tap to pin this spot as the return location, tap again to clear it
  const hubPin = document.getElementById('return-hub-btn');
  hubPin?.addEventListener('click', async () => {
    if (state.returnHub) {
      state.returnHub = null;
      saveState();
      renderAll();
      showToast('Return location cleared');
      return;
    }
    hubPin.disabled = true;
    hubPin.classList.add('locating');
    try {
      const { pos } = await readGps({ timeoutMs: 8000 });
      state.returnHub = { lat: pos.lat, lon: pos.lon };
      saveState();
      showToast('Return location pinned');
    } catch {
      showToast('Could not read GPS — return location not pinned');
    } finally {
      hubPin.disabled = false;
      hubPin.classList.remove('locating');
      renderAll();
    }
  });

  document.getElementById('load-demo-btn')?.addEventListener('click', loadDemoRoute);

  // Manual entry
  document.getElementById('manual-add-btn')?.addEventListener('click', openManualAddModal);

  // Backup & Restore
  renderBackupStatus();
  document.getElementById('backup-btn')?.addEventListener('click', downloadBackup);
  const restoreInput = document.getElementById('restore-file-input');
  document.getElementById('restore-btn')?.addEventListener('click', () => restoreInput?.click());
  restoreInput?.addEventListener('change', async () => {
    const file = restoreInput.files?.[0];
    restoreInput.value = ''; // allow picking the same file again later
    await restoreFromBackupFile(file);
  });

  // Direct 1-Tap Batch First 10 Button in Stops View
  document.getElementById('batch-first10-btn')?.addEventListener('click', () => {
    const first10 = getPendingStops().slice(0, 10);
    openBatchInMaps(first10);
  });

  // Voice Loader (with optional Confirm-Each-Address popup!)
  const voiceToggleBtn = document.getElementById('voice-toggle-btn');
  const voiceBtnText = document.getElementById('voice-btn-text');

  voiceLoaderInstance = new VoiceStopLoader({
    onStopAdded: async (parsed) => {
      if (state.confirmWhenAdding) {
        const wasActive = voiceLoaderInstance.active;
        voiceLoaderInstance.stop();
        openVerifyAddModal(parsed, wasActive);
        return;
      }
      const { added, merged } = await addStopsWithDuplicateCheck([parsed]);
      if (merged > 0) {
        showToast(`Added package to ${parseDisplayAddress(parsed.rawAddress).houseNumber}`);
      } else if (added > 0) {
        showToast(`Added ${parseDisplayAddress(parsed.rawAddress).houseNumber} ${parsed.zone ? `(${parsed.zone})` : ''}`);
      }
    },
    onUndoLast: () => {
      const result = undoLastAdd();
      showToast(result ? `Undo: ${result}` : 'Nothing to undo');
    },
    onInterim: (interim) => {
      if (voiceBtnText && voiceLoaderInstance?.active) {
        voiceBtnText.textContent = interim ? `"${interim.slice(0, 28)}..."` : 'Listening — Tap to Stop';
      }
    },
    onStateChange: (listening) => {
      voiceToggleBtn?.classList.toggle('listening', listening);
      if (voiceBtnText) {
        voiceBtnText.textContent = listening ? 'Listening — Tap to Stop' : 'Tap & Speak Address';
      }
    },
    onError: (msg) => showToast(msg)
  });

  voiceToggleBtn?.addEventListener('click', () => {
    if (voiceLoaderInstance.active) {
      voiceLoaderInstance.stop();
    } else {
      voiceLoaderInstance.start();
    }
  });

  // Camera / Photo OCR Scan
  const handlePhotoScan = async (fileList) => {
    if (!fileList || fileList.length === 0) return;
    const statusEl = document.getElementById('scan-status');
    const reviewBox = document.getElementById('ocr-review-box');
    const reviewList = document.getElementById('ocr-review-list');

    statusEl.hidden = false;
    statusEl.textContent = 'Preparing scan...';
    reviewBox.hidden = true;

    try {
      const { items, rawText } = await scanPhotosForAddresses(fileList, {
        geminiApiKey: state.geminiApiKey,
        onStatus: (msg) => {
          statusEl.textContent = msg;
        }
      });

      if (items.length === 0) {
        const fallbackLines = String(rawText || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.length >= 5 && /\d/.test(l))
          .slice(0, 15)
          .map((l) => ({ rawAddress: l, zone: '', note: '', packages: 1 }));

        if (fallbackLines.length === 0) {
          statusEl.textContent = 'No street addresses detected. Try closer framing.';
          return;
        }
        pendingOcrItems = fallbackLines;
        statusEl.textContent = `Found ${fallbackLines.length} candidate line(s):`;
      } else {
        pendingOcrItems = items;
        statusEl.textContent = `Extracted ${items.length} address(es):`;
      }

      reviewList.innerHTML = pendingOcrItems
        .map(
          (item, i) => `
          <div class="ocr-review-item">
            <input type="checkbox" data-ocr-check="${i}" checked />
            <input type="text" data-ocr-text="${i}" value="${escapeHtml(item.rawAddress)}" />
          </div>
        `
        )
        .join('');
      reviewBox.hidden = false;
    } catch (err) {
      statusEl.textContent = err?.message || 'Photo scan failed.';
    }
  };

  document.getElementById('camera-capture-input')?.addEventListener('change', (e) => {
    handlePhotoScan(e.target.files);
    e.target.value = '';
  });
  document.getElementById('gallery-pick-input')?.addEventListener('change', (e) => {
    handlePhotoScan(e.target.files);
    e.target.value = '';
  });

  document.getElementById('ocr-confirm-btn')?.addEventListener('click', async () => {
    const selected = [];
    document.querySelectorAll('[data-ocr-check]').forEach((chk) => {
      const idx = parseInt(chk.dataset.ocrCheck, 10);
      if (!chk.checked) return;
      const txtInput = document.querySelector(`[data-ocr-text="${idx}"]`);
      const addr = txtInput?.value?.trim();
      if (addr) {
        selected.push({
          rawAddress: addr,
          zone: pendingOcrItems[idx]?.zone || '',
          note: pendingOcrItems[idx]?.note || '',
          packages: 1
        });
      }
    });
    document.getElementById('ocr-review-box').hidden = true;
    document.getElementById('scan-status').hidden = true;
    pendingOcrItems = [];

    const { added, merged } = await addStopsWithDuplicateCheck(selected);
    if (added > 0 || merged > 0) {
      playFeedbackTone('add');
      showToast(`Added ${added} stop(s)${merged > 0 ? `, +${merged} multi-pkg` : ''}`);
    }
  });

  document.getElementById('ocr-cancel-btn')?.addEventListener('click', () => {
    pendingOcrItems = [];
    document.getElementById('ocr-review-box').hidden = true;
    document.getElementById('scan-status').hidden = true;
  });

  // Bulk Paste / Single Add
  // Manifest: paste, or upload a .txt / .csv — addresses only, each row one package
  const manifestBox = document.getElementById('bulk-paste-input');
  const manifestStatus = document.getElementById('manifest-status');
  const importManifest = async (text) => {
    const { items, skipped } = parseManifest(text);
    if (manifestStatus) {
      manifestStatus.hidden = skipped.length === 0;
      manifestStatus.textContent = skipped.length
        ? `Skipped (no house number): ${skipped.slice(0, 5).join(' · ')}${skipped.length > 5 ? ` · +${skipped.length - 5} more` : ''}`
        : '';
    }
    if (items.length === 0) {
      showToast(skipped.length ? 'No addresses with a house number found' : 'Paste or upload at least one address');
      return false;
    }
    const { added, merged } = await addStopsWithDuplicateCheck(items, { duplicatesAsPackages: true });
    playFeedbackTone('add');
    showToast(
      `${added} stop${added === 1 ? '' : 's'} added` +
      (merged ? ` · ${merged} extra package${merged === 1 ? '' : 's'}` : '') +
      (skipped.length ? ` · ${skipped.length} skipped` : '')
    );
    return true;
  };
  document.getElementById('bulk-add-btn')?.addEventListener('click', async () => {
    if (await importManifest(manifestBox?.value || '')) manifestBox.value = '';
  });
  const manifestFile = document.getElementById('manifest-file-input');
  document.getElementById('manifest-upload-btn')?.addEventListener('click', () => manifestFile?.click());
  manifestFile?.addEventListener('change', async () => {
    const file = manifestFile.files?.[0];
    manifestFile.value = '';
    if (!file) return;
    try {
      await importManifest(await file.text());
    } catch {
      showToast('Could not read that file');
    }
  });

  // Optimize Route & Restore Order
  const optBtn = document.getElementById('optimize-route-btn');
  const optStatus = document.getElementById('opt-status-label');

  optBtn?.addEventListener('click', async () => {
    if (getPendingStops().length < 2) {
      showToast('Add at least 2 remaining stops to optimize');
      return;
    }

    const mergedCount = await offerMergeDuplicateStops();
    if (getPendingStops().length < 2) {
      showToast(`Merged ${mergedCount} duplicate stop${mergedCount === 1 ? '' : 's'} — nothing left to optimize`);
      return;
    }

    optBtn.disabled = true;
    const origLabel = optBtn.textContent;
    optBtn.textContent = 'Optimizing...';

    try {
      let gpsWarning = '';
      if (state.optStartFrom === 'gps') {
        try {
          if (optStatus) optStatus.textContent = 'Reading GPS...';
          const { area } = await readGps({ timeoutMs: 4500, withArea: !state.areaLabel });
          if (area && !state.areaLabel) state.areaLabel = area;
        } catch {
          gpsWarning = state.gpsCoords?.lat
            ? ' (live GPS timed out — used last GPS)'
            : ' (GPS unavailable — started from Stop #1)';
        }
      }

      // Verify not-yet-checked addresses first (lookup module), then order (optimization module).
      // verifyStops waits for any check already running, so nothing is looked up twice.
      if (optStatus) optStatus.textContent = 'Checking addresses...';
      await verifyStops(state.stops, {
        onProgress: (d, t) => {
          if (optStatus) optStatus.textContent = `Checking addresses ${d}/${t}...`;
        }
      });

      const result = await optimizeRemainingStops(state.stops, {
        locationOf,
        startCoords: state.gpsCoords,
        groupStreets: state.optGroupStreets,
        lockClosestFirst: state.optLockClosestFirst,
        tighten: state.optTighten,
        startFrom: state.optStartFrom,
        roundTrip: state.optRoundTrip,
        onStatus: (msg) => {
          if (optStatus) optStatus.textContent = msg;
        }
      });

      // Stops added while optimizing go at the end; stops deleted meanwhile stay deleted.
      const stillThere = new Set(state.stops);
      const ordered = result.reorderedStops.filter((s) => stillThere.has(s));
      const addedMeanwhile = state.stops.filter((s) => !result.reorderedStops.includes(s));
      state.stops = [...ordered, ...addedMeanwhile];
      const firstPending = state.stops.find((s) => !s.done);
      state.activeStopId = firstPending ? firstPending.id : null;
      saveState();
      renderAll();

      const baseSummary = result.unlocatedCount > 0
        ? `Optimized ${result.locatedCount} stops · ${result.unlocatedCount} not verified, left in place`
        : `Optimized ${result.locatedCount} stops (~${result.estimatedDriveMinutes} min drive)`;

      if (optStatus) optStatus.textContent = `~${result.estimatedDriveMinutes}m drive`;
      const mergeNote = mergedCount > 0 ? ` · merged ${mergedCount} duplicate${mergedCount === 1 ? '' : 's'}` : '';
      showToast(baseSummary + mergeNote + gpsWarning);
    } catch (err) {
      showToast(err?.message || 'Optimization error');
    } finally {
      optBtn.disabled = false;
      optBtn.textContent = origLabel;
    }
  });

  // New Shift & Reset Shift
  document.getElementById('new-shift-btn')?.addEventListener('click', handleNewShiftClick);
  document.getElementById('clear-all-btn')?.addEventListener('click', clearAllStops);

  // Edit / Confirm-Add Modal Events
  document.getElementById('edit-close-btn')?.addEventListener('click', () => closeEditModal(true));

  document.getElementById('edit-place-on-map-btn')?.addEventListener('click', () => {
    const id = editingStopId;
    if (!id) return;
    closeEditModal(false);
    startPlacingOnMap(id);
  });

  // Address suggestions as you type (Google, only when a key is set)
  document.getElementById('edit-addr-input')?.addEventListener('input', (e) => {
    if (addrPick && e.target.value.trim() !== addrPick.matchedAddress) {
      addrPick = null;
      setAddrStatus('');
    }
    requestAddrSuggestions(e.target.value);
  });

  document.querySelectorAll('[data-edit-zone]').forEach((btn) => {
    const pick = (zone) => {
      editingPkgZones[0] = zone;
      syncEditZoneChips();
    };
    if (btn.dataset.editZone === 'BACK') wireBackChip(btn, pick);
    else btn.addEventListener('click', () => pick(btn.dataset.editZone));
  });

  document.getElementById('pkg-dec-btn')?.addEventListener('click', () => {
    resizeEditingPackages(editingPkgZones.length - 1);
  });
  document.getElementById('pkg-inc-btn')?.addEventListener('click', () => {
    resizeEditingPackages(editingPkgZones.length + 1);
  });

  document.getElementById('edit-save-btn')?.addEventListener('click', async () => {
    let newAddr = document.getElementById('edit-addr-input').value.trim();
    let newUnit = document.getElementById('edit-unit-input').value.trim();
    const newNote = document.getElementById('edit-note-input').value.trim();
    // A unit typed into the address box (Unit box empty) is moved to the Unit field
    if (!newUnit) ({ address: newAddr, unit: newUnit } = splitUnit(newAddr));
    if (!newAddr) {
      showToast('Address cannot be empty');
      return;
    }

    if (modalMode === 'confirm-add') {
      const shouldResume = confirmAddResumeVoice;
      const pick = currentAddrPick();
      closeEditModal(false);
      const item = {
        rawAddress: newAddr,
        unit: newUnit,
        zone: editingPkgZones.find(Boolean) || '',
        pkgZones: editingPkgZones.slice(),
        note: newNote,
        packages: editingPkgZones.length
      };
      if (pick) applyLookupResult(item, pick);
      const { added, merged } = await addStopsWithDuplicateCheck([item]);
      if (added > 0 || merged > 0) {
        playFeedbackTone('add');
        showToast(merged > 0 ? 'Updated package count on stop' : 'Stop added');
      }
      if (shouldResume && voiceLoaderInstance && state.currentView === 'stops') {
        setTimeout(() => voiceLoaderInstance.start(), 220);
      }
      return;
    }

    const stop = state.stops.find((s) => s.id === editingStopId);
    if (!stop) return closeEditModal(false);

    // A picked Google suggestion is confirmed right away; any other address change clears the
    // old position and gets checked again in the background.
    const pick = currentAddrPick();
    const addrChanged = newAddr !== stop.rawAddress;
    if (pick) {
      stop.rawAddress = newAddr;
      applyLookupResult(stop, pick);
    } else if (addrChanged) {
      stop.rawAddress = newAddr;
      clearStopLocation(stop);
    } else {
      stop.rawAddress = newAddr;
    }
    stop.unit = newUnit;
    stop.note = newNote;
    syncStopPackages(stop, editingPkgZones.slice());

    saveState();
    renderAll();
    closeEditModal(false);
    if (addrChanged && !pick) {
      scheduleBackgroundGeocode([stop]);
    }
    showToast(pick ? 'Stop updated · address verified' : 'Stop updated');
  });

  document.getElementById('edit-delete-btn')?.addEventListener('click', () => {
    if (modalMode === 'confirm-add') {
      closeEditModal(true);
      return;
    }
    if (!editingStopId) return;
    state.stops = state.stops.filter((s) => s.id !== editingStopId);
    if (state.stops.length === 0) state.shiftStartedAt = null;
    ensureValidActiveStop();
    saveState();
    renderAll();
    closeEditModal(false);
    showToast('Stop deleted');
  });

  // Settings Modal Save & Close
  const settingsModal = document.getElementById('settings-modal');
  document.getElementById('open-advanced-btn')?.addEventListener('click', openAdvancedModal);
  document.getElementById('advanced-close-btn')?.addEventListener('click', () => document.getElementById('advanced-modal')?.classList.remove('open'));
  document.getElementById('advanced-save-btn')?.addEventListener('click', saveAdvancedKeys);
  document.getElementById('settings-close-btn')?.addEventListener('click', () => settingsModal.classList.remove('open'));
  document.getElementById('settings-save-btn')?.addEventListener('click', () => {
    const changed = readSettingsForm('settings');
    if (changed.includes('lookupRangeMiles')) {
      setLookupRangeMiles(state.lookupRangeMiles);
      // A wider (or narrower) range can change which ⚠ stops are found: check those again
      scheduleBackgroundGeocode(state.stops.filter((st) => !st.done && st.addrCheck === 'review'), { recheck: true });
    }
    saveState();
    renderAll();
    settingsModal.classList.remove('open');
    showToast('Settings saved');
  });

  // Refresh live shift elapsed readout quietly every 20s while a shift is active
  setInterval(() => {
    if (!state.shiftStartedAt || state.stops.length === 0) return;
    const el = document.getElementById('hud-shift-elapsed');
    if (el) {
      el.textContent = formatDuration(Date.now() - state.shiftStartedAt, { includeSeconds: false });
    }
  }, 20000);
}

initApp();
