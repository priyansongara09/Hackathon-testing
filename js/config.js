/**
 * ReCam Shared Configuration (Phase 1)
 * Centralizes constants so camera.js and viewer.js always agree on pairing rules
 * and PeerJS settings.
 */

window.RECAM_CONFIG = {
  APP_NAME: 'ReCam',
  VERSION: '0.3.0-phase3',

  // Face detection & recognition settings (Phases 2–3)
  // Models are served locally from /models so face data never leaves the browser.
  MODELS_URL: './models',
  DETECT_INTERVAL_MS: 1000, // Default Balanced mode (1 fps)
  DEFAULT_DETECT_SPEED: 'balanced',
  DETECT_SPEED_MODES: {
    eco: { label: 'Eco (0.5 fps)', fps: 0.5, intervalMs: 2000 },
    balanced: { label: 'Balanced (1 fps)', fps: 1, intervalMs: 1000 },
    fast: { label: 'Fast (2 fps)', fps: 2, intervalMs: 500 }
  },
  DETECTOR_INPUT_SIZE: 320, // Good accuracy/speed balance for mobile browsers
  DETECTOR_SCORE_THRESHOLD: 0.45, // Balanced threshold so faces are caught reliably
  ENROLL_INPUT_SIZE: 416, // Higher resolution when processing uploaded allow-list photos
  ENROLL_SCORE_THRESHOLD: 0.35,

  // Recognition & alert defaults (Phases 3–5)
  DEFAULT_DISTANCE_THRESHOLD: 0.5, // Lower = stricter match (0.3–0.7 adjustable)
  ALARM_COOLDOWN_MS: 30000, // 30s cooldown between repeated alerts
  MAX_PHOTOS_PER_PERSON: 4,
  MIN_PHOTOS_PER_PERSON: 1, // Recommend 2–4 photos in UI, allow 1 for quick testing
  MAX_RECENT_LOG_ITEMS: 40,

  // Prefix added to the human-friendly code to avoid ID collisions on the
  // public PeerJS cloud server. Example: code "A7K9M2" -> peer ID "recam-cam-A7K9M2".
  PEER_PREFIX: 'recam-cam-',
  VIEWER_PREFIX: 'recam-view-',

  // Characters exclude ambiguous glyphs (0, O, 1, I, L) for easy typing.
  PAIRING_ALPHABET: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',
  PAIRING_CODE_LENGTH: 6,

  // Reconnect tuning for flaky mobile Wi-Fi / 4G networks.
  RECONNECT_DELAY_MS: 2500,
  MAX_RECONNECT_ATTEMPTS: 8,

  // Standard public STUN servers improve WebRTC connection success across NATs.
  PEER_OPTIONS: {
    debug: 1, // Log errors only (keeps console clean for demos)
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    }
  },

  /**
   * Generate a random human-friendly pairing code (e.g., "K7M4P9").
   */
  generatePairingCode() {
    const { PAIRING_ALPHABET, PAIRING_CODE_LENGTH } = this;
    const bytes = new Uint8Array(PAIRING_CODE_LENGTH);

    // Use crypto.getRandomValues when available for better uniqueness.
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }

    let code = '';
    for (let i = 0; i < bytes.length; i++) {
      code += PAIRING_ALPHABET[bytes[i] % PAIRING_ALPHABET.length];
    }
    return code;
  },

  /**
   * Clean user-typed pairing codes (uppercase, strip spaces/dashes).
   */
  normalizeCode(raw) {
    return String(raw || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, this.PAIRING_CODE_LENGTH);
  },

  /**
   * Format a 6-char code with a space for readability ("A7K 9M2").
   */
  formatCode(code) {
    const clean = this.normalizeCode(code);
    if (clean.length <= 3) return clean;
    return `${clean.slice(0, 3)} ${clean.slice(3)}`;
  },

  /**
   * Build the full PeerJS ID for a camera node from its pairing code.
   */
  cameraPeerId(code) {
    return `${this.PEER_PREFIX}${this.normalizeCode(code)}`;
  },

  /**
   * Parse a 24-hour "HH:MM" string into minutes since midnight (0–1439).
   */
  parseTimeToMinutes(value) {
    const match = /^(\d{2}):(\d{2})$/.exec(String(value || '').trim());
    if (!match) return null;
    const hh = Number(match[1]);
    const mm = Number(match[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return hh * 60 + mm;
  },

  /**
   * Check whether a known person is allowed at the given local Date/time.
   * - Defaults to true ("Always allowed") for legacy records without schedule fields.
   * - Supports same-day windows (09:00–17:00) and overnight windows (22:00–06:00).
   */
  isPersonAllowedAt(person, nowDate = new Date()) {
    if (!person || person.alwaysAllowed !== false) {
      return true;
    }
    const start = this.parseTimeToMinutes(person.allowedFrom);
    const end = this.parseTimeToMinutes(person.allowedUntil);
    if (start === null || end === null || start === end) {
      return true;
    }
    const nowMinutes = nowDate.getHours() * 60 + nowDate.getMinutes();
    if (start < end) {
      return nowMinutes >= start && nowMinutes < end;
    }
    // Overnight window crosses midnight (e.g., 22:00 -> 06:00)
    return nowMinutes >= start || nowMinutes < end;
  },

  /**
   * Human-readable schedule summary for Allow List cards.
   */
  formatScheduleLabel(person) {
    if (!person || person.alwaysAllowed !== false) return 'Always allowed';
    const from = String(person.allowedFrom || '').trim();
    const until = String(person.allowedUntil || '').trim();
    const start = this.parseTimeToMinutes(from);
    const end = this.parseTimeToMinutes(until);
    if (start === null || end === null || start === end) return 'Always allowed';
    return start > end ? `${from}–${until} (overnight)` : `${from}–${until}`;
  }
};
