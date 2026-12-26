/**
 * ReCam — Vercel Serverless Function: POST /api/alert
 *
 * Receives a JSON body from the Viewer browser:
 *   {
 *     "snapshot": "data:image/jpeg;base64,...", // or raw base64 JPEG
 *     "message":  "Unknown person detected",
 *     "eventType": "unknown"                    // unknown | fall | test
 *   }
 *
 * Sends the image + caption to Telegram using the Bot API `sendPhoto` endpoint.
 *
 * Security & privacy:
 * - TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are read ONLY from server environment
 *   variables — they are never shipped to or returned to frontend code.
 * - Validates HTTP method, payload size, eventType allow-list, message length,
 *   and actual JPEG magic bytes (FF D8 FF) before contacting Telegram.
 * - Never includes the bot token in logs or error responses.
 */

const MAX_CONTENT_LENGTH_BYTES = 2.5 * 1024 * 1024; // 2.5 MB JSON body cap
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;          // 1.5 MB decoded JPEG cap
const MAX_MESSAGE_LENGTH = 900;                     // Fits cleanly under Telegram's 1024-char caption limit
const ALLOWED_EVENT_TYPES = new Set(['unknown', 'outside_hours', 'fall', 'test', 'known']);
const TELEGRAM_TIMEOUT_MS = 10000;

const EVENT_LABELS = {
  unknown: 'UNKNOWN PERSON',
  outside_hours: 'OUTSIDE ALLOWED HOURS',
  fall: 'POSSIBLE FALL DETECTED',
  known: 'KNOWN PERSON',
  test: 'TEST ALERT',
};

/** Parse JSON safely if the runtime handed us a raw string body. */
function parseBody(req) {
  if (!req.body) return null;
  if (typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body, 'utf8') > MAX_CONTENT_LENGTH_BYTES) {
      return { __tooLarge: true };
    }
    try {
      return JSON.parse(req.body);
    } catch (_) {
      return { __invalidJson: true };
    }
  }
  return null;
}

/**
 * Strip optional JPEG data-URI prefix, validate base64 syntax, enforce byte limit,
 * and verify JPEG file signature bytes (0xFF 0xD8 0xFF).
 */
function decodeAndValidateJpeg(snapshotInput) {
  if (typeof snapshotInput !== 'string' || !snapshotInput.trim()) {
    return { error: 'Missing JPEG snapshot.' };
  }

  let base64 = snapshotInput.trim();

  if (base64.startsWith('data:')) {
    const match = base64.match(/^data:image\/jpe?g;base64,(.+)$/i);
    if (!match) {
      return { error: 'Snapshot must be a base64-encoded JPEG (image/jpeg).' };
    }
    base64 = match[1];
  }

  // Remove any whitespace/newlines inserted by encoders
  base64 = base64.replace(/\s+/g, '');

  // Quick pre-decode length check (base64 expands bytes by ~4/3)
  const maxBase64Chars = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4;
  if (base64.length > maxBase64Chars) {
    return { status: 413, error: 'Snapshot exceeds the 1.5 MB size limit.' };
  }

  if (!/^[A-Za-z0-9+/]+=*$/.test(base64) || base64.length % 4 === 1) {
    return { error: 'Snapshot contains invalid base64 data.' };
  }

  const buffer = Buffer.from(base64, 'base64');

  if (buffer.length < 4) {
    return { error: 'Snapshot image data is empty or truncated.' };
  }

  if (buffer.length > MAX_IMAGE_BYTES) {
    return { status: 413, error: 'Snapshot exceeds the 1.5 MB size limit.' };
  }

  // Every valid JPEG starts with SOI + APP/DQT marker: FF D8 FF
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (!isJpeg) {
    return { error: 'Decoded snapshot is not a valid JPEG image.' };
  }

  return { buffer };
}

/** Format a plain-text Telegram caption (safe against Markdown/HTML escaping errors). */
function buildCaption(eventType, message) {
  const label = EVENT_LABELS[eventType] || 'ALERT';
  const timeStr = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const cleanMsg = message ? `\n${message}` : '';
  return `ReCam · ${label}${cleanMsg}\nTime: ${timeStr}`.slice(0, 1024);
}

async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method not allowed. Use POST.' });
  }

  // Guard declared Content-Length before heavy parsing/decoding
  const declaredLength = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_CONTENT_LENGTH_BYTES) {
    return res.status(413).json({
      ok: false,
      error: 'Request body exceeds the 2.5 MB limit.',
    });
  }

  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();

  if (!botToken || !chatId) {
    console.error('[ReCam /api/alert] Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID env var.');
    return res.status(500).json({
      ok: false,
      error: 'Server is not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in Vercel environment variables.',
    });
  }

  const body = parseBody(req);
  if (!body || body.__invalidJson) {
    return res.status(400).json({ ok: false, error: 'Invalid JSON request body.' });
  }
  if (body.__tooLarge) {
    return res.status(413).json({ ok: false, error: 'Request body exceeds the 2.5 MB limit.' });
  }

  // Validate eventType
  const rawType = typeof body.eventType === 'string' ? body.eventType.trim().toLowerCase() : '';
  if (!ALLOWED_EVENT_TYPES.has(rawType)) {
    return res.status(400).json({
      ok: false,
      error: 'Invalid eventType. Expected one of: unknown, outside_hours, fall, test, known.',
    });
  }

  // Validate message
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (message.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({
      ok: false,
      error: `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer.`,
    });
  }

  // Validate & decode base64 JPEG snapshot
  const decoded = decodeAndValidateJpeg(body.snapshot);
  if (decoded.error) {
    return res.status(decoded.status || 400).json({ ok: false, error: decoded.error });
  }

  const caption = buildCaption(rawType, message);

  try {
    // Node 18+ provides native FormData, Blob, and fetch (no extra npm packages needed)
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('caption', caption);
    form.append('photo', new Blob([decoded.buffer], { type: 'image/jpeg' }), `recam-${rawType}.jpg`);

    const telegramUrl = `https://api.telegram.org/bot${botToken}/sendPhoto`;
    const fetchOptions = {
      method: 'POST',
      body: form,
    };

    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      fetchOptions.signal = AbortSignal.timeout(TELEGRAM_TIMEOUT_MS);
    }

    const tgResponse = await fetch(telegramUrl, fetchOptions);
    const tgData = await tgResponse.json().catch(() => ({}));

    if (!tgResponse.ok || !tgData.ok) {
      // Log only safe status/description — NEVER log telegramUrl or botToken
      const safeDesc = tgData.description || `HTTP ${tgResponse.status}`;
      console.error('[ReCam /api/alert] Telegram sendPhoto failed:', safeDesc);
      return res.status(502).json({
        ok: false,
        error: `Telegram API rejected the alert: ${safeDesc}`,
      });
    }

    return res.status(200).json({
      ok: true,
      eventType: rawType,
      bytes: decoded.buffer.length,
      messageId: tgData.result ? tgData.result.message_id : undefined,
    });
  } catch (err) {
    const isTimeout = err && err.name === 'TimeoutError';
    const safeErr =
      err && err.message
        ? String(err.message).split(botToken).join('[REDACTED]')
        : 'Unknown error';
    console.error('[ReCam /api/alert] Unexpected error:', isTimeout ? 'Request timed out' : safeErr);
    return res.status(isTimeout ? 504 : 502).json({
      ok: false,
      error: isTimeout
        ? 'Timed out while contacting Telegram API.'
        : 'Failed to send alert to Telegram.',
    });
  }
}

module.exports = handler;

// Vercel body parser size limit (JSON payload for base64 JPEG)
module.exports.config = {
  api: {
    bodyParser: {
      sizeLimit: '3mb',
    },
  },
};
