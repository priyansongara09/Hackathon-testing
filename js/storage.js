/**
 * ReCam Browser Storage Module (Phase 3)
 *
 * Privacy-first local persistence:
 * - Allow list (names, 128-d face descriptors, small thumbnails) is stored in
 *   IndexedDB ("recam-db"), with an automatic localStorage fallback if IndexedDB
 *   is unavailable or blocked (e.g., strict private browsing).
 * - User settings (distance threshold, alarm enabled) are stored in localStorage.
 *
 * Nothing in this module sends face data over the network.
 */

window.RECAM_STORAGE = (() => {
  const cfg = window.RECAM_CONFIG;

  const DB_NAME = 'recam-db';
  const DB_VERSION = 1;
  const STORE_ALLOWLIST = 'allowlist';
  const LS_ALLOWLIST_KEY = 'recam_allowlist_fallback';
  const LS_SETTINGS_KEY = 'recam_settings';
  const LS_REUSED_CODES_KEY = 'recam_reused_codes';
  const LS_ALERT_HISTORY_KEY = 'recam_alert_history';
  const MAX_ALERT_HISTORY_ITEMS = 20;

  const DEFAULT_SETTINGS = {
    distanceThreshold: cfg.DEFAULT_DISTANCE_THRESHOLD,
    alarmEnabled: true,
    telegramEnabled: true,
    hindiVoiceEnabled: true,
    nightBoostEnabled: false,
    detectSpeed: cfg.DEFAULT_DETECT_SPEED || 'balanced',
    voiceLang: 'en-IN'
  };

  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    if (!('indexedDB' in window)) {
      return Promise.resolve(null);
    }

    dbPromise = new Promise((resolve) => {
      try {
        const req = window.indexedDB.open(DB_NAME, DB_VERSION);

        req.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains(STORE_ALLOWLIST)) {
            db.createObjectStore(STORE_ALLOWLIST, { keyPath: 'id' });
          }
        };

        req.onsuccess = () => {
          const db = req.result;
          // Reset cached handle if browser closes or upgrades the DB (e.g., mobile Safari backgrounding).
          db.onversionchange = () => {
            try { db.close(); } catch (_) {}
            dbPromise = null;
          };
          db.onclose = () => {
            dbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => {
          console.warn('IndexedDB unavailable, falling back to localStorage.');
          dbPromise = null;
          resolve(null);
        };
      } catch (err) {
        console.warn('IndexedDB open error:', err);
        dbPromise = null;
        resolve(null);
      }
    });

    return dbPromise;
  }

  function normalizeScheduleFields({ alwaysAllowed = true, allowedFrom = '', allowedUntil = '' } = {}) {
    const isAlways = alwaysAllowed !== false;
    const from = String(allowedFrom || '').trim();
    const until = String(allowedUntil || '').trim();
    const parse = (v) =>
      cfg.parseTimeToMinutes ? cfg.parseTimeToMinutes(v) : (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? 1 : null);
    const validPair = parse(from) !== null && parse(until) !== null;

    if (isAlways || !validPair) {
      return {
        alwaysAllowed: true,
        allowedFrom: validPair ? from : '',
        allowedUntil: validPair ? until : ''
      };
    }

    return {
      alwaysAllowed: false,
      allowedFrom: from,
      allowedUntil: until
    };
  }

  function sanitizePeople(rows) {
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.descriptors))
      .map((p) => ({
        ...p,
        ...normalizeScheduleFields(p)
      }))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  function readFallbackList() {
    try {
      const raw = localStorage.getItem(LS_ALLOWLIST_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return sanitizePeople(parsed);
    } catch (_) {
      return [];
    }
  }

  function writeFallbackList(list) {
    try {
      localStorage.setItem(LS_ALLOWLIST_KEY, JSON.stringify(list));
    } catch (err) {
      throw new Error(
        err && err.name === 'QuotaExceededError'
          ? 'Browser storage is full. Delete an old person or use fewer photos.'
          : 'Could not persist Allow List in browser storage.'
      );
    }
  }

  /**
   * Generate a simple unique ID for saved people.
   */
  function createId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `p-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  }

  /**
   * Load all saved allow-list entries.
   * Each entry has: { id, name, descriptors: number[][], photoThumbs: string[], createdAt }
   */
  async function getPeople() {
    const db = await openDb();
    if (!db) return readFallbackList();

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_ALLOWLIST, 'readonly');
        const store = tx.objectStore(STORE_ALLOWLIST);
        const req = store.getAll();
        req.onsuccess = () => {
          resolve(sanitizePeople(req.result));
        };
        req.onerror = () => resolve(readFallbackList());
      } catch (_) {
        dbPromise = null;
        resolve(readFallbackList());
      }
    });
  }

  /**
   * Save a new person (or update an existing entry with the same id) to the allow list.
   */
  async function savePerson({
    name,
    descriptors,
    photoThumbs = [],
    id = null,
    alwaysAllowed = true,
    allowedFrom = '',
    allowedUntil = ''
  }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Person name is required.');
    if (!Array.isArray(descriptors) || descriptors.length === 0) {
      throw new Error('At least one valid face descriptor is required.');
    }

    const cleanDescriptors = descriptors
      .map((d) => Array.from(d || []))
      .filter((arr) => arr.length === 128 && arr.every((n) => Number.isFinite(n)));

    if (cleanDescriptors.length === 0) {
      throw new Error('Could not extract a valid 128-value face descriptor.');
    }

    const schedule = normalizeScheduleFields({ alwaysAllowed, allowedFrom, allowedUntil });

    const record = {
      id: id || createId(),
      name: cleanName,
      // Convert Float32Array descriptors into plain arrays for structured storage/JSON safety.
      descriptors: cleanDescriptors,
      photoThumbs: photoThumbs.slice(0, cfg.MAX_PHOTOS_PER_PERSON),
      ...schedule,
      createdAt: Date.now()
    };

    const db = await openDb();
    if (!db) {
      const list = readFallbackList().filter((p) => p.id !== record.id);
      list.push(record);
      writeFallbackList(list);
      return record;
    }

    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_ALLOWLIST, 'readwrite');
        const store = tx.objectStore(STORE_ALLOWLIST);
        store.put(record);
        // Resolve on tx.oncomplete so data is committed to disk before returning.
        tx.oncomplete = () => resolve(record);
        tx.onerror = () => reject(tx.error || new Error('Failed to save person.'));
        tx.onabort = () => reject(tx.error || new Error('Save transaction aborted.'));
      } catch (err) {
        dbPromise = null;
        try {
          const list = readFallbackList().filter((p) => p.id !== record.id);
          list.push(record);
          writeFallbackList(list);
          resolve(record);
        } catch (fallbackErr) {
          reject(fallbackErr || err);
        }
      }
    });
  }

  /**
   * Update an existing person's name and/or time-based schedule without re-uploading photos.
   */
  async function updatePerson(id, updates = {}) {
    const people = await getPeople();
    const existing = people.find((p) => p.id === id);
    if (!existing) throw new Error('Person not found in Allow List.');

    const cleanName =
      typeof updates.name === 'string' && updates.name.trim()
        ? updates.name.trim()
        : existing.name;

    const schedule = normalizeScheduleFields({
      alwaysAllowed: updates.alwaysAllowed !== undefined ? updates.alwaysAllowed : existing.alwaysAllowed,
      allowedFrom: updates.allowedFrom !== undefined ? updates.allowedFrom : existing.allowedFrom,
      allowedUntil: updates.allowedUntil !== undefined ? updates.allowedUntil : existing.allowedUntil
    });

    const updated = {
      ...existing,
      name: cleanName,
      ...schedule
    };

    const db = await openDb();
    if (!db) {
      const next = people.map((p) => (p.id === id ? updated : p));
      writeFallbackList(next);
      return updated;
    }

    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_ALLOWLIST, 'readwrite');
        const store = tx.objectStore(STORE_ALLOWLIST);
        store.put(updated);
        tx.oncomplete = () => resolve(updated);
        tx.onerror = () => reject(tx.error || new Error('Failed to update person.'));
        tx.onabort = () => reject(tx.error || new Error('Update transaction aborted.'));
      } catch (err) {
        dbPromise = null;
        try {
          const next = readFallbackList().map((p) => (p.id === id ? updated : p));
          writeFallbackList(next);
          resolve(updated);
        } catch (fallbackErr) {
          reject(fallbackErr || err);
        }
      }
    });
  }

  /**
   * Delete a person from the allow list by ID.
   */
  async function deletePerson(id) {
    const db = await openDb();
    if (!db) {
      const next = readFallbackList().filter((p) => p.id !== id);
      writeFallbackList(next);
      return true;
    }

    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_ALLOWLIST, 'readwrite');
        const store = tx.objectStore(STORE_ALLOWLIST);
        store.delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error || new Error('Failed to delete person.'));
        tx.onabort = () => reject(tx.error || new Error('Delete transaction aborted.'));
      } catch (err) {
        dbPromise = null;
        try {
          const next = readFallbackList().filter((p) => p.id !== id);
          writeFallbackList(next);
          resolve(true);
        } catch (fallbackErr) {
          reject(fallbackErr || err);
        }
      }
    });
  }

  /**
   * Read saved viewer settings merged with defaults.
   */
  function getSettings() {
    try {
      const raw = localStorage.getItem(LS_SETTINGS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        distanceThreshold:
          typeof parsed.distanceThreshold === 'number'
            ? Math.min(0.8, Math.max(0.25, parsed.distanceThreshold))
            : DEFAULT_SETTINGS.distanceThreshold,
        alarmEnabled:
          typeof parsed.alarmEnabled === 'boolean'
            ? parsed.alarmEnabled
            : DEFAULT_SETTINGS.alarmEnabled,
        telegramEnabled:
          typeof parsed.telegramEnabled === 'boolean'
            ? parsed.telegramEnabled
            : DEFAULT_SETTINGS.telegramEnabled,
        hindiVoiceEnabled:
          typeof parsed.hindiVoiceEnabled === 'boolean'
            ? parsed.hindiVoiceEnabled
            : DEFAULT_SETTINGS.hindiVoiceEnabled,
        nightBoostEnabled:
          typeof parsed.nightBoostEnabled === 'boolean'
            ? parsed.nightBoostEnabled
            : DEFAULT_SETTINGS.nightBoostEnabled,
        detectSpeed:
          parsed.detectSpeed === 'eco' ||
          parsed.detectSpeed === 'balanced' ||
          parsed.detectSpeed === 'fast'
            ? parsed.detectSpeed
            : DEFAULT_SETTINGS.detectSpeed,
        voiceLang:
          parsed.voiceLang === 'hi-IN' || parsed.voiceLang === 'en-IN'
            ? parsed.voiceLang
            : DEFAULT_SETTINGS.voiceLang
      };
    } catch (_) {
      return { ...DEFAULT_SETTINGS };
    }
  }

  /**
   * Persist partial settings changes into localStorage.
   */
  function saveSettings(partial) {
    const next = { ...getSettings(), ...partial };
    try {
      localStorage.setItem(LS_SETTINGS_KEY, JSON.stringify(next));
    } catch (err) {
      console.warn('Could not save settings:', err);
    }
    return next;
  }

  /**
   * Track unique paired camera codes locally so the Impact Counter reflects
   * how many old smartphones have been reused (minimum 1).
   */
  function getReusedPhonesCount() {
    try {
      const raw = localStorage.getItem(LS_REUSED_CODES_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.length;
      }
    } catch (_) {}
    return 1;
  }

  function recordReusedPhone(code) {
    const clean = cfg.normalizeCode ? cfg.normalizeCode(code) : String(code || '').trim().toUpperCase();
    if (!clean) return getReusedPhonesCount();
    try {
      const raw = localStorage.getItem(LS_REUSED_CODES_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      const set = new Set(Array.isArray(parsed) ? parsed : []);
      set.add(clean);
      const list = Array.from(set).slice(-50);
      localStorage.setItem(LS_REUSED_CODES_KEY, JSON.stringify(list));
      return list.length;
    } catch (_) {
      return 1;
    }
  }

  /**
   * Read saved Alert Timeline entries (last 20 UNKNOWN / OUTSIDE HOURS events).
   */
  function getAlertHistory() {
    try {
      const raw = localStorage.getItem(LS_ALERT_HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((e) => e && (e.type === 'unknown' || e.type === 'outside_hours') && e.timestamp)
        .slice(0, MAX_ALERT_HISTORY_ITEMS);
    } catch (_) {
      return [];
    }
  }

  /**
   * Prepend a new alert entry (keeping only the latest 20 entries).
   * Gracefully drops oldest thumbnails if localStorage quota is tight.
   */
  function addAlertHistoryEntry({ type, label = '', thumbnail = '', timestamp = Date.now() }) {
    if (type !== 'unknown' && type !== 'outside_hours') {
      return getAlertHistory();
    }

    const cleanThumb =
      typeof thumbnail === 'string' && thumbnail.startsWith('data:image/')
        ? thumbnail
        : '';

    const entry = {
      id: createId(),
      type,
      label: String(label || (type === 'unknown' ? 'UNKNOWN person detected' : 'OUTSIDE HOURS alert')).slice(0, 80),
      timestamp: typeof timestamp === 'number' ? timestamp : Date.now(),
      thumbnail: cleanThumb
    };

    const next = [entry, ...getAlertHistory()].slice(0, MAX_ALERT_HISTORY_ITEMS);

    try {
      localStorage.setItem(LS_ALERT_HISTORY_KEY, JSON.stringify(next));
      return next;
    } catch (_) {
      // Retry by stripping thumbnails from the oldest entries if quota is hit.
      const trimmed = next.map((item, idx) => (idx >= 5 ? { ...item, thumbnail: '' } : item));
      try {
        localStorage.setItem(LS_ALERT_HISTORY_KEY, JSON.stringify(trimmed));
        return trimmed;
      } catch (__) {
        return next;
      }
    }
  }

  function clearAlertHistory() {
    try {
      localStorage.removeItem(LS_ALERT_HISTORY_KEY);
    } catch (_) {}
    return [];
  }

  return {
    getPeople,
    savePerson,
    updatePerson,
    deletePerson,
    getSettings,
    saveSettings,
    getReusedPhonesCount,
    recordReusedPhone,
    getAlertHistory,
    addAlertHistoryEntry,
    clearAlertHistory,
    MAX_ALERT_HISTORY_ITEMS,
    DEFAULT_SETTINGS
  };
})();
