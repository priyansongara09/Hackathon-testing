# ReCam — Smart, Privacy-First CCTV in Your Browser

ReCam turns any old smartphone into a smart CCTV camera using only a web browser — no app install, no cloud recordings, zero e-waste.

> **Current Status:** Phases 1–4 complete (live WebRTC streaming, browser-side face detection boxes, Allow List face recognition, WebAudio siren alarm, and Telegram snapshot alerts via `/api/alert.js` with 30s cooldown).

## Privacy Note
- **Encrypted Peer-to-Peer Video:** Live video streams directly between the camera phone and viewer via **WebRTC** (DTLS/SRTP encrypted). No video passes through or is stored on any server.
- **Browser-Local AI Data:** Face detection and recognition run entirely inside your browser using `face-api.js` with local `/models`. Allow-list face descriptors stay inside IndexedDB/`localStorage`.

## Project Structure (Phases 1–3)
- `index.html` — Landing page ("Use this phone as Camera" / "Open Viewer Dashboard")
- `camera.html` + `js/camera.js` — Camera capture, pairing code, QR code, Wake Lock API, PeerJS WebRTC host, auto-reconnect
- `viewer.html` + `js/viewer.js` — Pairing, live video + canvas overlay, Allow List management, recognition log, alarm & threshold controls
- `js/detector.js` — `face-api.js` detection, landmarks, 128-d descriptors, matching, green/red bounding boxes
- `js/storage.js` — IndexedDB allow list (with `localStorage` fallback) + settings
- `js/alerts.js` — WebAudio siren alarm, vibration, 30s cooldown, JPEG snapshot capture, and POST to `/api/alert`
- `api/alert.js` — Vercel Node.js serverless function that validates the snapshot and sends it via Telegram `sendPhoto`
- `models/` — Local `tiny_face_detector`, `face_landmark_68`, and `face_recognition` model weights
- `css/styles.css` — Mobile-first dark theme UI
- `js/config.js` — Shared PeerJS, detection, and recognition constants
- `js/ui.js` — Shared status badges, toasts, clipboard copy, error formatting, SW registration
- `manifest.json`, `sw.js`, `icons/` — PWA shell (`sw.js` does not cache HTML/JS/CSS/models to prevent stale updates)

## Telegram Alerts & Environment Variables (Phase 4)
Copy `.env.example` to `.env.local` for local serverless testing (never commit `.env` files):

- `TELEGRAM_BOT_TOKEN` — Token from `@BotFather`
- `TELEGRAM_CHAT_ID` — Your Telegram chat ID

## Local Testing (Phase 1)
Browsers require `http://localhost` or `https://` for camera access and WebRTC.

```bash
# Option A: Python
python -m http.server 8000

# Option B: Node
npx serve .
```

Open `http://localhost:8000` in two browser tabs (or deploy to Vercel HTTPS to test across two phones).
Full setup, Telegram bot instructions, and Vercel deploy steps will be expanded in Phase 7.

### API Contract (`POST /api/alert`)
- JSON body: `{ "snapshot": "data:image/jpeg;base64,...", "message": "...", "eventType": "unknown" }`
- Validation & limits: `POST` only (`405`), 2.5 MB body limit (`413`), 1.5 MB decoded JPEG limit (`413`), JPEG magic-byte verification (`FF D8 FF`), `eventType` allow-list (`unknown`, `fall`, `test`, `known`), 900-char caption cap.
- Secrets: `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are read **only** from server `process.env` and never exposed in frontend code.

### Testing Phase 4
1. Add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in **Vercel -> Project Settings -> Environment Variables** and redeploy (or run `npx vercel dev` locally with `.env.local`).
2. Open `viewer.html` and click **Send Test Alert** under **Recognition & Alarm Settings**.
3. For automatic alerts, connect your camera and show an Unknown face — a siren + snapshot Telegram alert fires respecting the 30-second cooldown.
