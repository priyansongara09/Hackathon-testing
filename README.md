# ReCam — Smart, Privacy-First CCTV in Your Browser

Turn any old smartphone into a smart, privacy-first CCTV camera using only a web browser — **no app install, no cloud video storage, zero e-waste**.

---

## Problem & Solution
- **Problem:** Home CCTV cameras are expensive, lock video into vendor clouds, and create privacy risks, while millions of old smartphones sit unused in drawers.
- **Solution:** **ReCam** repurposes any old phone into an AI-enabled CCTV node in 10 seconds using pure web standards: **WebRTC (PeerJS)** for direct encrypted video streaming, **face-api.js** with local model weights for on-device face recognition, and a **Vercel serverless Telegram relay** for instant snapshot alerts with zero secrets in frontend code.

---

## Architecture
```text
[ Old Phone: camera.html ]
   └─ getUserMedia + Wake Lock + QR Code + PeerJS Host
          │
          │  Encrypted P2P WebRTC (DTLS/SRTP — no server stores video)
          ▼
[ Main Device: viewer.html ]
   ├─ face-api.js (local ./models/) ─► Green box + Name (NO alarm)
   │                                 └─ Red box + "UNKNOWN" (alarm + 30s cooldown)
   │                                 └─ Amber box + "OUTSIDE HOURS" (alarm + 30s cooldown)
   ├─ IndexedDB / localStorage (Allow List descriptors stay in browser)
   └─ POST /api/alert (JPEG snapshot only)
          │
          ▼
[ Vercel Serverless: api/alert.js ]
   └─ Reads TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID from process.env
          │
          ▼
[ Telegram Bot API sendPhoto ]
```

---

## Key Features
- **Zero-install browser CCTV:** Works on Android, iOS, and desktop browsers with dark mobile-first UI and PWA support.
- **Instant pairing:** 6-character pairing code (no ambiguous `0/O/1/I/L`) + scannable QR code that auto-connects the viewer.
- **Reliable streaming:** Rear/front lens toggle with rollback, Screen Wake Lock, ICE failure detection, `online`/`offline` recovery, and automatic reconnect.
- **On-device face recognition:** Local `tiny_face_detector`, `face_landmark_68`, and `face_recognition` weights under `./models/` (zero 404s, zero cloud uploads).
- **Time-based Allow List:** Upload 1–4 photos per person with an **"Always allowed"** toggle or custom 24h `Allowed From`–`Allowed Until` schedule (including overnight windows like `22:00`–`06:00`). Edit schedules inline anytime without re-uploading photos.
- **Smart alerts with 30s cooldown:** Allowed faces draw **green** boxes with no alarm. Known faces outside allowed hours draw **amber/red `OUTSIDE HOURS`** boxes, and unrecognized faces draw **red `UNKNOWN`** boxes — triggering the WebAudio siren + vibration + banner (Mute/Unmute & Silence/Dismiss) and Telegram JPEG snapshot alert.
- **Security by design:** `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` live strictly in server `process.env`; `.env` files are excluded by `.gitignore`. `api/alert.js` validates `POST`, payload size, `eventType` allow-list, and JPEG magic bytes (`FF D8 FF`).
- **Stale-cache safe PWA:** `sw.js` caches only `manifest.json` and SVG icons — `/api/`, HTML, JS, CSS, and `/models/` always hit the network cleanly.
- **Phase 5 — Time-based Allow List:** Toggle **"Always allowed (24/7)"** or set `Allowed From` / `Allowed Until` (including overnight windows like `22:00`–`06:00`), editable inline without re-uploading photos.
- **Phase 6 — Hindi Voice Alert, Phone Health Guard & Impact Counter:**
  - **Hindi Voice Alert (`hi-IN`):** Speaks a Hindi warning via Web Speech API for `UNKNOWN` and `OUTSIDE HOURS` events (toggleable, respects Mute & 30s cooldown, graceful fallback).
  - **Battery Health Guard:** Live `navigator.getBattery()` readout + low-battery (`<20%` unplugged) warning banner on camera & viewer (with fallback if unsupported).
  - **Impact Counter:** Tracks hardware cost saved (`₹8,000 vs ₹0`), old phones reused, and estimated e-waste prevented (`~180g` per phone).
- **Phase 7 — Bilingual Voice Bot & Commands (`EN` / `हिं`):**
  - Native Web Speech API (`SpeechRecognition` + `speechSynthesis`, zero API keys) with graceful fallback if unsupported.
  - **Detection ON/OFF:** `"start detection"`, `"stop detection"`, `"डिटेक्शन चालू"`, `"डिटेक्शन बंद"`, `"निगरानी शुरू"`, `"निगरानी बंद"`
  - **Alarm Mute/Unmute:** `"mute"`, `"alarm off"`, `"unmute"`, `"alarm on"`, `"आवाज़ बंद"`, `"अलार्म बंद"`, `"आवाज़ चालू"`, `"अलार्म चालू"`
  - **Live Status Q&A:** `"status"`, `"report"`, `"who is there"`, `"स्टेटस"`, `"रिपोर्ट"`, `"कौन है"`, `"हाल बताओ"`
  - **Test Alert / Reconnect / Fullscreen:** `"test alert"`, `"send alert"`, `"अलर्ट भेजो"`, `"टेस्ट अलर्ट"`, `"reconnect"`, `"दोबारा जोड़ो"`, `"fullscreen"`, `"फुल स्क्रीन"`
  - **Language Switch:** `"hindi"`, `"हिंदी"`, `"english"`, `"इंग्लिश"`, `"अंग्रेजी"`
- **Phase 8 — Two-Way Audio Intercom:**
  - **Camera Node:** Mic ON/OFF toggle (keeps video live even if muted/denied), Speaker ON/OFF toggle (`<audio id="viewerAudio">`), and live **"Owner Speaking..."** badge.
  - **Viewer Dashboard:** Speaker ON/OFF toggle and dedicated **Intercom Mic** toggle (default OFF to prevent echo, separate from Voice Bot mic) streaming talk-back audio via a dedicated PeerJS media call (`metadata: { type: 'intercom' }`) with echo cancellation, noise suppression, and auto-gain control.

---

## Folder Structure
```text
.
├── index.html          # Landing page (Camera vs Viewer mode)
├── camera.html         # Old phone CCTV node (code, QR, Wake Lock, flip)
├── viewer.html         # Live dashboard (video, AI boxes, Allow List, alerts)
├── css/styles.css      # Dark mobile-first stylesheet (safe-area aware)
├── js/
│   ├── config.js       # Shared PeerJS, pairing, AI, schedule, and 30s cooldown config
│   ├── ui.js           # Status badges, toasts, clipboard, SW registration
│   ├── camera.js       # Media capture, PeerJS host, reconnect, Wake Lock
│   ├── viewer.js       # PeerJS viewer, live overlay, Allow List & alert wiring
│   ├── detector.js     # Local face-api.js detection, downscaling, matching
│   ├── storage.js      # IndexedDB (+ localStorage fallback) Allow List & settings
│   └── alerts.js       # WebAudio siren, 30s cooldown, snapshot capture, /api/alert POST
├── api/alert.js        # Vercel Node.js serverless Telegram sendPhoto relay
├── models/             # Local face-api.js manifests & weight shards
├── icons/              # PWA SVG icons
├── manifest.json       # Web App Manifest
├── sw.js               # Lightweight network-safe Service Worker
└── .env.example        # Environment variable template (never commit .env)
```

---

## Local Testing
Browsers require `http://localhost` or `https://` for camera access and WebRTC.

**Option A — Streaming & Face AI only (static server):**
```bash
# Python
python -m http.server 8000

# or Node
npx serve .
```
Open `http://localhost:8000` in two tabs: **Camera Mode** in tab 1 and **Viewer Mode** in tab 2.

**Option B — Full stack including Telegram `/api/alert`:**
1. Copy `.env.example` to `.env.local` and fill in your keys (never commit `.env.local`).
2. Run:
```bash
npx vercel dev
```

---

## Vercel Deployment (HTTPS for Real Phones)
1. Push this repository to GitHub and import it into [Vercel](https://vercel.com/).
2. Under **Project Settings → Environment Variables**, add:
   - `TELEGRAM_BOT_TOKEN` — token from `@BotFather`
   - `TELEGRAM_CHAT_ID` — numeric chat ID from `https://api.telegram.org/bot<TOKEN>/getUpdates`
3. Deploy. Vercel provides HTTPS automatically (required by mobile browsers for `getUserMedia` and Wake Lock) and serves `/api/alert` as a serverless function.

*(If env vars are omitted, live streaming, face recognition, and local siren alarms still work — `/api/alert` returns a clean JSON error instead of crashing.)*

---

## 60-Second Judge Demo Checklist
1. **Camera (10s):** Open `camera.html` on the old phone → allow camera → verify pairing code, QR code, and `Wake Lock: Active`.
2. **Pair (10s):** Scan the QR (or enter the 6-char code) in `viewer.html` on your laptop/main phone → confirm status flips `Connecting...` → **`Live`**.
3. **Allow List (15s):** Upload a clear photo + your name under **Allow List** → refresh page → confirm the person persists.
4. **Known Face (10s):** Step in front of the camera → confirm **green box + your name** and **NO alarm**.
5. **Unknown Face & Alert (15s):** Have a teammate step into frame → confirm **red `UNKNOWN` box**, audible siren + red banner (toggle **Mute/Unmute** or **Silence / Dismiss**), 30s cooldown timer counting down, and snapshot delivered in Telegram.
