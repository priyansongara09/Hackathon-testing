/**
 * ReCam Alerts Module (Phases 3 & 4)
 *
 * Handles:
 * - Loud WebAudio siren alarm (zero external MP3 files needed)
 * - Mobile vibration pattern via Navigator.vibrate
 * - 30-second cooldown between repeated alerts
 * - Browser AudioContext unlocking on first user interaction
 * - Phase 4: JPEG snapshot capture & POST to serverless /api/alert
 *   (TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID stay strictly on the server)
 */

window.RECAM_ALERTS = (() => {
  const cfg = window.RECAM_CONFIG;

  const ALERT_ENDPOINT = './api/alert';
  const ALERT_TIMEOUT_MS = 15000;
  const DEFAULT_COOLDOWN_MS = 30000;
  const POST_ALARM_PAUSE_MS = 250;
  const MAX_SNAPSHOT_WIDTH = 640; // Keeps JPEG small (~30–70 KB) and uploads fast
  const JPEG_QUALITY = 0.72;

  const HINDI_PHRASES = {
    unknown: 'सावधान! अज्ञात व्यक्ति देखा गया है।',
    outside_hours: 'चेतावनी! अनुमति समय के बाहर व्यक्ति देखा गया है।'
  };

  const ENGLISH_PHRASES = {
    unknown: 'Warning! Unknown person detected.',
    outside_hours: 'Alert! Person detected outside allowed hours.'
  };

  let audioCtx = null;
  let activeStopTimer = null;
  let activeFadeTimer = null;
  let activeOsc = null;
  let activeSweepTimer = null;
  let activeAlarmResolve = null;
  let pendingSpeechTimer = null;
  let alertSequenceId = 0;
  let lastAlarmAt = 0;
  let isSendingTelegram = false;

  function ensureAudioContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtx) {
      audioCtx = new AudioCtx();
    }
    return audioCtx;
  }

  /**
   * Unlock WebAudio on a user click/tap so future automated alarms can sound loudly.
   */
  function unlockAudio() {
    const ctx = ensureAudioContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return true;
  }

  /**
   * Cancel any queued or active Hindi voice alert.
   */
  function stopSpeech() {
    if (pendingSpeechTimer) {
      clearTimeout(pendingSpeechTimer);
      pendingSpeechTimer = null;
    }
    if (typeof window !== 'undefined' && window.speechSynthesis && typeof window.speechSynthesis.cancel === 'function') {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {}
    }
  }

  /**
   * Speak an alert phrase in Hindi (hi-IN) or English (en-IN), falling back
   * gracefully if speechSynthesis or a matching voice pack is unavailable.
   */
  function speakAlert(eventType = 'unknown', { lang = 'hi-IN', delayMs = 0, sequenceId = alertSequenceId } = {}) {
    const isEn = String(lang).toLowerCase().startsWith('en');
    const targetLang = isEn ? 'en-IN' : 'hi-IN';
    const phraseMap = isEn ? ENGLISH_PHRASES : HINDI_PHRASES;
    const phrase = phraseMap[eventType] || phraseMap.unknown;

    if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance !== 'function') {
      return { ok: false, reason: 'unsupported', text: phrase, lang: targetLang };
    }

    stopSpeech();

    const speakNow = () => {
      pendingSpeechTimer = null;
      // Never speak if user hit Mute/Dismiss or started a newer alert sequence.
      if (sequenceId !== alertSequenceId || activeOsc) {
        return;
      }
      try {
        const synth = window.speechSynthesis;
        const utterance = new window.SpeechSynthesisUtterance(phrase);
        utterance.lang = targetLang;
        utterance.rate = isEn ? 1.0 : 0.95;
        utterance.pitch = 1.0;

        const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
        const langPrefix = targetLang.toLowerCase().slice(0, 2);
        const matchVoice =
          voices.find((v) => v.lang && v.lang.toLowerCase() === targetLang.toLowerCase()) ||
          voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(langPrefix));
        if (matchVoice) {
          utterance.voice = matchVoice;
        }

        synth.cancel();
        synth.speak(utterance);
      } catch (_) {
        // Never crash live detection if a mobile browser blocks TTS.
      }
    };

    if (delayMs > 0) {
      pendingSpeechTimer = setTimeout(speakNow, delayMs);
    } else {
      speakNow();
    }

    return { ok: true, text: phrase, lang: targetLang };
  }

  /**
   * Backward-compatible Hindi voice alert wrapper.
   */
  function speakHindiAlert(eventType = 'unknown', options = {}) {
    return speakAlert(eventType, { ...options, lang: 'hi-IN' });
  }

  /**
   * Stop only the siren oscillator/timers and resolve its completion promise.
   */
  function stopSirenOnly(completed = false) {
    if (activeSweepTimer) {
      clearInterval(activeSweepTimer);
      activeSweepTimer = null;
    }
    if (activeStopTimer) {
      clearTimeout(activeStopTimer);
      activeStopTimer = null;
    }
    if (activeFadeTimer) {
      clearTimeout(activeFadeTimer);
      activeFadeTimer = null;
    }
    if (activeOsc) {
      try {
        activeOsc.stop();
        activeOsc.disconnect();
      } catch (_) {}
      activeOsc = null;
    }
    if (navigator.vibrate) {
      try { navigator.vibrate(0); } catch (_) {}
    }

    if (activeAlarmResolve) {
      const resolve = activeAlarmResolve;
      activeAlarmResolve = null;
      resolve({ completed });
    }
  }

  /**
   * Immediately stop any ringing alarm siren AND cancel queued/active speech.
   * Used by Mute, Silence / Dismiss, and disconnect.
   */
  function stopAlarm() {
    alertSequenceId += 1;
    stopSpeech();
    stopSirenOnly(false);
  }

  /**
   * Play a loud alternating dual-tone security siren and return a Promise that
   * resolves once the siren finishes naturally (`{ completed: true }`) or is
   * cancelled early via `stopAlarm()` (`{ completed: false }`).
   */
  function playSiren(durationMs = 2200, { onComplete = null } = {}) {
    stopAlarm();
    const mySeq = alertSequenceId;

    // Vibrate phone if supported (safe no-op on desktops).
    if (navigator.vibrate) {
      try {
        navigator.vibrate([300, 120, 300, 120, 450]);
      } catch (_) {}
    }

    const ctx = ensureAudioContext();
    if (!ctx) {
      const done = { completed: false, reason: 'audio-unavailable' };
      if (typeof onComplete === 'function') onComplete(done);
      return Promise.resolve(done);
    }

    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    return new Promise((resolve) => {
      activeAlarmResolve = (result) => {
        if (typeof onComplete === 'function') onComplete(result);
        resolve(result);
      };

      try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(880, ctx.currentTime);

        gain.gain.setValueAtTime(0.001, ctx.currentTime);
        gain.gain.linearRampToValueAtTime(0.32, ctx.currentTime + 0.04);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();

        let high = true;
        activeSweepTimer = setInterval(() => {
          if (!activeOsc || !audioCtx) return;
          high = !high;
          activeOsc.frequency.setTargetAtTime(high ? 960 : 620, audioCtx.currentTime, 0.04);
        }, 240);

        activeOsc = osc;
        activeStopTimer = setTimeout(() => {
          activeStopTimer = null;
          if (gain && audioCtx) {
            try {
              gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.08);
            } catch (_) {}
          }
          activeFadeTimer = setTimeout(() => {
            activeFadeTimer = null;
            if (mySeq === alertSequenceId) {
              stopSirenOnly(true);
            }
          }, 90);
        }, durationMs);
      } catch (err) {
        console.warn('WebAudio siren failed:', err);
        stopSirenOnly(false);
      }
    });
  }

  /**
   * Milliseconds remaining in the 30s alert cooldown (0 if ready to trigger).
   */
  function getCooldownRemainingMs() {
    const cooldownMs = Number(cfg.ALARM_COOLDOWN_MS) || DEFAULT_COOLDOWN_MS;
    if (!lastAlarmAt) return 0;
    const elapsed = Date.now() - lastAlarmAt;
    return Math.max(0, cooldownMs - elapsed);
  }

  /**
   * Trigger an alert respecting the 30s cooldown.
   * When enabled, plays the alarm FIRST, waits until it finishes naturally,
   * pauses ~250ms, and ONLY THEN speaks the Hindi/English voice alert.
   */
  function triggerUnknownAlarm({
    alarmEnabled = true,
    force = false,
    eventType = 'unknown',
    voiceEnabled = false,
    voiceLang = 'hi-IN',
    durationMs = 2200,
    pauseAfterAlarmMs = POST_ALARM_PAUSE_MS
  } = {}) {
    const cooldownMs = Number(cfg.ALARM_COOLDOWN_MS) || DEFAULT_COOLDOWN_MS;
    const remaining = getCooldownRemainingMs();
    if (!force && remaining > 0) {
      return {
        triggered: false,
        soundPlayed: false,
        cooldownRemainingMs: remaining,
        finished: Promise.resolve({ triggered: false, completed: false })
      };
    }

    lastAlarmAt = Date.now();
    if (!alarmEnabled) {
      return {
        triggered: true,
        soundPlayed: false,
        cooldownRemainingMs: cooldownMs,
        finished: Promise.resolve({ triggered: true, completed: false })
      };
    }

    const alarmPromise = playSiren(durationMs);
    const mySeq = alertSequenceId;

    const finished = alarmPromise.then((res) => {
      // Cancelled by Mute/Dismiss while ringing: never queue voice speech.
      if (!res || !res.completed || mySeq !== alertSequenceId) {
        return { triggered: true, completed: false, voiceQueued: false };
      }
      if (voiceEnabled) {
        speakAlert(eventType, {
          lang: voiceLang,
          delayMs: pauseAfterAlarmMs,
          sequenceId: mySeq
        });
        return { triggered: true, completed: true, voiceQueued: true };
      }
      return { triggered: true, completed: true, voiceQueued: false };
    });

    return {
      triggered: true,
      soundPlayed: true,
      cooldownRemainingMs: cooldownMs,
      finished
    };
  }

  function resetCooldown() {
    lastAlarmAt = 0;
  }

  /**
   * Capture a resized base64 JPEG snapshot from a live <video> element.
   * If no live video frame is available and allowPlaceholder is true (manual test alert),
   * generates a clean test card JPEG so /api/alert can be verified without a camera.
   */
  function captureSnapshot(videoEl, { allowPlaceholder = false } = {}) {
    const canvas = document.createElement('canvas');
    const hasVideo =
      videoEl &&
      videoEl.readyState >= 2 &&
      videoEl.videoWidth > 0 &&
      videoEl.videoHeight > 0;

    if (hasVideo) {
      const scale = Math.min(1, MAX_SNAPSHOT_WIDTH / videoEl.videoWidth);
      canvas.width = Math.max(1, Math.round(videoEl.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(videoEl.videoHeight * scale));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    }

    if (!allowPlaceholder) {
      return null;
    }

    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 4;
    ctx.strokeRect(18, 18, canvas.width - 36, canvas.height - 36);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('ReCam - Telegram Test Snapshot', canvas.width / 2, 160);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '18px ui-monospace, monospace';
    ctx.fillText(new Date().toLocaleString(), canvas.width / 2, 208);
    ctx.fillStyle = '#34d399';
    ctx.font = '16px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('(No live camera connected - test frame generated locally)', canvas.width / 2, 248);
    return canvas.toDataURL('image/jpeg', 0.8);
  }

  /**
   * Send a snapshot alert to our Vercel serverless endpoint (/api/alert).
   * Zero bot tokens or Telegram URLs ever exist in frontend code.
   */
  async function sendTelegramAlert({
    videoEl = null,
    snapshot = null,
    eventType = 'unknown',
    message = '',
    enabled = true,
    force = false
  } = {}) {
    if (!force && !enabled) {
      return { ok: false, skipped: true, reason: 'disabled' };
    }

    if (isSendingTelegram) {
      return { ok: false, skipped: true, reason: 'in-flight' };
    }

    const jpegDataUrl =
      snapshot || captureSnapshot(videoEl, { allowPlaceholder: eventType === 'test' });

    if (!jpegDataUrl) {
      return { ok: false, error: 'No live video frame available to capture a snapshot.' };
    }

    isSendingTelegram = true;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutId = controller
      ? setTimeout(() => controller.abort(), ALERT_TIMEOUT_MS)
      : null;

    try {
      const fetchOptions = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          snapshot: jpegDataUrl,
          eventType,
          message
        })
      };
      if (controller) fetchOptions.signal = controller.signal;

      const response = await fetch(ALERT_ENDPOINT, fetchOptions);

      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        const errorMsg =
          data.error ||
          (response.status === 404 || response.status === 501
            ? 'Endpoint /api/alert not available on this server. Run with `npx vercel dev` or deploy to Vercel.'
            : `Telegram alert failed (HTTP ${response.status}).`);
        return { ok: false, error: errorMsg };
      }

      return { ok: true, bytes: data.bytes, messageId: data.messageId };
    } catch (err) {
      const isAbort = err && err.name === 'AbortError';
      return {
        ok: false,
        error: isAbort
          ? 'Timed out sending Telegram alert (15s). Check your connection.'
          : err && err.message
            ? `Network error sending alert: ${err.message}`
            : 'Network error sending alert.'
      };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      isSendingTelegram = false;
    }
  }

  /**
   * Convenience wrapper when an Unknown face is detected.
   * Caller gates this via triggerUnknownAlarm() so it shares the 30s cooldown.
   */
  async function sendUnknownTelegramAlert(videoEl, { enabled = true, unknownCount = 1 } = {}) {
    const message =
      unknownCount === 1
        ? 'Unknown person detected on ReCam!'
        : `${unknownCount} unknown faces detected on ReCam!`;

    return sendTelegramAlert({
      videoEl,
      eventType: 'unknown',
      message,
      enabled,
      force: false
    });
  }

  /**
   * Convenience wrapper when a known person appears outside their allowed hours.
   */
  async function sendOutsideHoursTelegramAlert(videoEl, { enabled = true, names = [] } = {}) {
    const list = names.length ? names.join(', ') : 'Known person';
    const message = `${list} detected OUTSIDE allowed hours on ReCam!`;

    return sendTelegramAlert({
      videoEl,
      eventType: 'outside_hours',
      message,
      enabled,
      force: false
    });
  }

  return {
    unlockAudio,
    playSiren,
    playAlarm: playSiren,
    stopAlarm,
    stopSpeech,
    isAlarmPlaying: () => Boolean(activeOsc),
    speakAlert,
    speakHindiAlert,
    HINDI_PHRASES,
    ENGLISH_PHRASES,
    POST_ALARM_PAUSE_MS,
    triggerUnknownAlarm,
    getCooldownRemainingMs,
    resetCooldown,
    captureSnapshot,
    sendTelegramAlert,
    sendUnknownTelegramAlert,
    sendOutsideHoursTelegramAlert
  };
})();