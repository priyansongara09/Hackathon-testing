/**
 * ReCam Bilingual Voice Bot & Voice Commands (Phase 7)
 *
 * Uses native browser Web Speech API only (zero external API keys):
 * - SpeechRecognition / webkitSpeechRecognition for listening
 * - speechSynthesis for short natural replies in en-IN and hi-IN
 *
 * Gracefully degrades when SpeechRecognition is unsupported (e.g., Firefox).
 */

window.RECAM_VOICEBOT = (() => {
  const LANG_EN = 'en-IN';
  const LANG_HI = 'hi-IN';

  // Ordered intentionally so longer/negated phrases match before substrings
  // (e.g., "unmute" before "mute", "detection off" before "detection on").
  const COMMAND_PATTERNS = [
    {
      intent: 'switch_lang',
      targetLang: LANG_HI,
      phrases: ['hindi', 'switch to hindi', 'speak hindi', 'हिंदी', 'हिन्दी', 'हिंदी में', 'हिन्दी में']
    },
    {
      intent: 'switch_lang',
      targetLang: LANG_EN,
      phrases: ['english', 'switch to english', 'speak english', 'इंग्लिश', 'अंग्रेजी', 'अंग्रेज़ी']
    },
    {
      intent: 'detection_off',
      phrases: [
        'stop detection',
        'detection off',
        'turn off detection',
        'pause detection',
        'disable detection',
        'डिटेक्शन बंद',
        'निगरानी बंद',
        'detection band',
        'nigrani band'
      ]
    },
    {
      intent: 'detection_on',
      phrases: [
        'start detection',
        'detection on',
        'turn on detection',
        'resume detection',
        'enable detection',
        'डिटेक्शन चालू',
        'निगरानी शुरू',
        'detection chalu',
        'nigrani shuru'
      ]
    },
    {
      intent: 'unmute',
      phrases: [
        'unmute',
        'un mute',
        'alarm on',
        'turn on alarm',
        'sound on',
        'आवाज़ चालू',
        'आवाज चालू',
        'अलार्म चालू',
        'alarm chalu',
        'awaaz chalu',
        'awaz chalu'
      ]
    },
    {
      intent: 'mute',
      phrases: [
        'mute',
        'alarm off',
        'turn off alarm',
        'sound off',
        'silence',
        'आवाज़ बंद',
        'आवाज बंद',
        'अलार्म बंद',
        'alarm band',
        'awaaz band',
        'awaz band'
      ]
    },
    {
      intent: 'test_alert',
      phrases: [
        'test alert',
        'send alert',
        'send test alert',
        'अलर्ट भेजो',
        'टेस्ट अलर्ट',
        'alert bhejo'
      ]
    },
    {
      intent: 'reconnect',
      phrases: ['reconnect', 're connect', 'connect again', 'दोबारा जोड़ो', 'दोबारा जोडो', 'dobara jodo']
    },
    {
      intent: 'fullscreen',
      phrases: ['fullscreen', 'full screen', 'फुल स्क्रीन', 'फुलस्क्रीन']
    },
    {
      intent: 'status',
      phrases: [
        'status',
        'report',
        'who is there',
        'give status',
        'system status',
        'स्टेटस',
        'रिपोर्ट',
        'कौन है',
        'हाल बताओ',
        'kaun hai',
        'haal batao'
      ]
    }
  ];

  function normalizeTranscript(raw) {
    return String(raw || '')
      .toLowerCase()
      .replace(/[.,!?।;:"'()[\]{}]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Match a spoken transcript (English, Hindi, or Hinglish) to a bot intent.
   */
  function parseCommand(rawTranscript) {
    const text = normalizeTranscript(rawTranscript);
    if (!text) return { intent: 'unknown', transcript: '' };

    for (const rule of COMMAND_PATTERNS) {
      for (const phrase of rule.phrases) {
        if (text === phrase || text.includes(phrase)) {
          return {
            intent: rule.intent,
            targetLang: rule.targetLang || null,
            transcript: text
          };
        }
      }
    }

    return { intent: 'unknown', transcript: text };
  }

  /**
   * Build a short, natural live status summary in English (en-IN) or Hindi (hi-IN).
   */
  function buildStatusReply(status = {}, lang = LANG_EN) {
    const isHi = String(lang).toLowerCase().startsWith('hi');
    const isLive = Boolean(status.isLive);
    const detectionOn = Boolean(status.detectionOn);
    const alarmOn = Boolean(status.alarmOn);
    const count = Number.isFinite(status.allowListCount) ? status.allowListCount : 0;
    const hasBat = Number.isFinite(status.batteryPct);

    if (isHi) {
      const streamPart = isLive ? 'कैमरा लाइव है' : 'कैमरा डिस्कनेक्टेड है';
      const detPart = detectionOn ? 'डिटेक्शन चालू है' : 'डिटेक्शन बंद है';
      const alarmPart = alarmOn ? 'अलार्म चालू है' : 'अलार्म म्यूट है';
      const listPart = `अलाउ लिस्ट में ${count} लोग हैं`;
      const batPart = hasBat
        ? ` और बैटरी ${status.batteryPct} प्रतिशत${status.batteryCharging ? ' चार्जिंग पर' : ''} है`
        : '';
      return `${streamPart}। ${detPart}, ${alarmPart}। ${listPart}${batPart}।`;
    }

    const streamPart = isLive ? 'Camera is live.' : 'Camera is disconnected.';
    const detPart = detectionOn ? 'Detection is on' : 'Detection is off';
    const alarmPart = alarmOn ? 'alarm is on' : 'alarm is muted';
    const listPart = `${count} ${count === 1 ? 'person' : 'people'} in allow list`;
    const batPart = hasBat
      ? `, battery ${status.batteryPct}%${status.batteryCharging ? ' charging' : ''}`
      : '';
    return `${streamPart} ${detPart}, ${alarmPart}. ${listPart}${batPart}.`;
  }

  /**
   * Concise confirmation/fallback replies for each command intent.
   */
  function getReplyText(intent, lang = LANG_EN, extra = {}) {
    const isHi = String(lang).toLowerCase().startsWith('hi');

    switch (intent) {
      case 'detection_on':
        return isHi ? 'डिटेक्शन चालू कर दिया।' : 'Detection turned on.';
      case 'detection_off':
        return isHi ? 'डिटेक्शन बंद कर दिया।' : 'Detection paused.';
      case 'mute':
        return isHi ? 'अलार्म म्यूट कर दिया।' : 'Alarm muted.';
      case 'unmute':
        return isHi ? 'अलार्म चालू कर दिया।' : 'Alarm unmuted.';
      case 'test_alert':
        return isHi ? 'टेस्ट अलर्ट भेज रहा हूँ।' : 'Sending test alert.';
      case 'reconnect':
        return extra.hasTarget === false
          ? (isHi ? 'पहले पेयरिंग कोड से कैमरा जोड़ें।' : 'Pair a camera first.')
          : (isHi ? 'कैमरा दोबारा जोड़ रहा हूँ।' : 'Reconnecting to camera.');
      case 'fullscreen':
        return isHi ? 'फुल स्क्रीन टॉगल किया।' : 'Toggled fullscreen.';
      case 'switch_lang':
        return extra.targetLang === LANG_HI
          ? 'भाषा हिंदी सेट कर दी।'
          : 'Language switched to English.';
      case 'status':
        return buildStatusReply(extra.status || {}, lang);
      default:
        return isHi
          ? 'कमांड समझ नहीं आया। स्टेटस, डिटेक्शन चालू, या म्यूट बोलें।'
          : 'Command not recognized. Try status, start detection, or mute.';
    }
  }

  function getSpeechRecognitionCtor() {
    if (typeof window === 'undefined') return null;
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }

  function isSupported() {
    return Boolean(getSpeechRecognitionCtor());
  }

  /**
   * Create a Voice Bot controller wired to the Viewer dashboard.
   */
  function createController({
    getLanguage = () => LANG_EN,
    setLanguage = () => {},
    getStatus = () => ({}),
    handlers = {},
    isAlarmActive = () => false,
    onTranscript = () => {},
    onReply = () => {},
    onStateChange = () => {}
  } = {}) {
    const RecognitionCtor = getSpeechRecognitionCtor();
    let recognition = null;
    let listening = false;
    let lastReplyAt = 0;

    function speak(text, lang) {
      if (!text) return false;
      // Avoid talking over an active siren alarm (text reply chip still updates).
      if (typeof isAlarmActive === 'function' && isAlarmActive()) {
        return false;
      }
      // Small debounce prevents rapid duplicate speech bursts.
      const now = Date.now();
      if (now - lastReplyAt < 600) return false;
      lastReplyAt = now;

      if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance !== 'function') {
        return false;
      }

      try {
        const synth = window.speechSynthesis;
        const targetLang = lang || getLanguage() || LANG_EN;
        const utterance = new window.SpeechSynthesisUtterance(text);
        utterance.lang = targetLang;
        utterance.rate = targetLang === LANG_HI ? 0.95 : 1.0;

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
        return true;
      } catch (_) {
        return false;
      }
    }

    function handleResult(transcript) {
      onTranscript(transcript);
      const parsed = parseCommand(transcript);
      let activeLang = getLanguage() || LANG_EN;
      let extra = {};

      if (parsed.intent === 'switch_lang' && parsed.targetLang) {
        activeLang = parsed.targetLang;
        setLanguage(activeLang);
        extra.targetLang = activeLang;
      } else if (parsed.intent === 'status') {
        extra.status = getStatus();
      } else if (typeof handlers[parsed.intent] === 'function') {
        const res = handlers[parsed.intent](parsed);
        if (res && typeof res === 'object') extra = res;
      }

      const reply = getReplyText(parsed.intent, activeLang, extra);
      onReply(reply, parsed.intent, activeLang);
      speak(reply, activeLang);
      return { ...parsed, reply, lang: activeLang };
    }

    function start() {
      if (!RecognitionCtor) {
        const msg =
          getLanguage() === LANG_HI
            ? 'इस ब्राउज़र में वॉइस कंट्रोल उपलब्ध नहीं है (Chrome/Edge उपयोग करें)।'
            : 'Voice control unavailable in this browser (use Chrome or Edge).';
        onStateChange('unsupported', msg);
        return false;
      }

      if (listening) return true;

      try {
        recognition = new RecognitionCtor();
        recognition.lang = getLanguage() || LANG_EN;
        recognition.continuous = false;
        recognition.interimResults = false;
        recognition.maxAlternatives = 1;

        recognition.onstart = () => {
          listening = true;
          onStateChange('listening', getLanguage() === LANG_HI ? 'सुन रहा हूँ…' : 'Listening…');
        };

        recognition.onresult = (event) => {
          const transcript =
            event?.results?.[0]?.[0]?.transcript || '';
          if (transcript) {
            handleResult(transcript);
          }
        };

        recognition.onerror = (event) => {
          const err = event?.error || '';
          listening = false;
          if (err === 'not-allowed' || err === 'service-not-allowed') {
            onStateChange('error', 'Mic permission denied.');
          } else if (err === 'no-speech') {
            onStateChange('idle', getLanguage() === LANG_HI ? 'कुछ सुनाई नहीं दिया।' : 'No speech detected.');
          } else if (err === 'aborted') {
            onStateChange('idle', '');
          } else {
            onStateChange('error', `Voice error: ${err || 'unknown'}`);
          }
        };

        recognition.onend = () => {
          listening = false;
          onStateChange('idle', '');
        };

        recognition.start();
        return true;
      } catch (_) {
        listening = false;
        onStateChange('error', 'Could not start microphone.');
        return false;
      }
    }

    function stop() {
      if (recognition && listening) {
        try { recognition.stop(); } catch (_) {}
      }
      listening = false;
      onStateChange('idle', '');
    }

    function toggle() {
      if (listening) {
        stop();
        return false;
      }
      return start();
    }

    return {
      isSupported: () => Boolean(RecognitionCtor),
      isListening: () => listening,
      start,
      stop,
      toggle,
      speak,
      handleResult
    };
  }

  return {
    LANG_EN,
    LANG_HI,
    parseCommand,
    buildStatusReply,
    getReplyText,
    isSupported,
    createController
  };
})();
