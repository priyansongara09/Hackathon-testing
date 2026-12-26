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

  const DEFAULT_SETTINGS = {
    distanceThreshold: cfg.DEFAULT_DISTANCE_THRESHOLD,
    alarmEnabled: true,
    telegramEnabled: true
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

        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          console.warn('IndexedDB unavailable, falling back to localStorage.');
          resolve(null);
        };
      } catch (err) {
        console.warn('IndexedDB open error:', err);
        resolve(null);
      }
    });

    return dbPromise;
  }

  function readFallbackList() {
    try {
      const raw = localStorage.getItem(LS_ALLOWLIST_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function writeFallbackList(list) {
    try {
      localStorage.setItem(LS_ALLOWLIST_KEY, JSON.stringify(list));
    } catch (err) {
      console.warn('localStorage allowlist write failed:', err);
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
          const rows = Array.isArray(req.result) ? req.result : [];
          rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
          resolve(rows);
        };
        req.onerror = () => resolve(readFallbackList());
      } catch (_) {
        resolve(readFallbackList());
      }
    });
  }

  /**
   * Save a new person (or update an existing entry with the same id) to the allow list.
   */
  async function savePerson({ name, descriptors, photoThumbs = [], id = null }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Person name is required.');
    if (!Array.isArray(descriptors) || descriptors.length === 0) {
      throw new Error('At least one valid face descriptor is required.');
    }

    const record = {
      id: id || createId(),
      name: cleanName,
      // Convert Float32Array descriptors into plain arrays for structured storage/JSON safety.
      descriptors: descriptors.map((d) => Array.from(d)),
      photoThumbs: photoThumbs.slice(0, cfg.MAX_PHOTOS_PER_PERSON),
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
        const req = store.put(record);
        req.onsuccess = () => resolve(record);
        req.onerror = () => reject(req.error || new Error('Failed to save person.'));
      } catch (err) {
        reject(err);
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
        const req = store.delete(id);
        req.onsuccess = () => resolve(true);
        req.onerror = () => reject(req.error || new Error('Failed to delete person.'));
      } catch (err) {
        reject(err);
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
            : DEFAULT_SETTINGS.telegramEnabled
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

  return {
    getPeople,
    savePerson,
    deletePerson,
    getSettings,
    saveSettings,
    DEFAULT_SETTINGS
  };
})();
