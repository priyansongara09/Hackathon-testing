/**
 * ReCam Viewer Dashboard (Phases 2 & 3)
 *
 * Responsibilities:
 * 1. Pair with the camera phone over WebRTC via PeerJS (no camera needed on viewer).
 * 2. Load local face-api.js models from /models and detect/recognize faces ~every 1s.
 * 3. Manage the browser-local Allow List (add 2–4 photos, compute descriptors, delete).
 * 4. Label boxes green (<Name>) for known faces and red ("Unknown") for unknown faces.
 * 5. Trigger loud WebAudio siren + vibration + red banner on unknown faces (30s cooldown).
 * 6. Save recognition threshold and alarm toggle in localStorage; keep live log lines.
 */

(() => {
  const cfg = window.RECAM_CONFIG;
  const ui = window.RECAM_UI;
  const storage = window.RECAM_STORAGE;
  const alerts = window.RECAM_ALERTS;
  const detector = window.RECAM_DETECTOR;
  const voicebotLib = window.RECAM_VOICEBOT;

  // DOM — Header & Status
  const viewerStatusEl = document.getElementById('viewerStatus');
  const detectStatusLine = document.getElementById('detectStatusLine');
  const detectStateText = document.getElementById('detectStateText');
  const facesDetectedCount = document.getElementById('facesDetectedCount');
  const insecureBanner = document.getElementById('insecureBanner');
  const errorBanner = document.getElementById('errorBanner');
  const unknownAlertBanner = document.getElementById('unknownAlertBanner');
  const unknownAlertTitle = document.getElementById('unknownAlertTitle');
  const unknownAlertDetail = document.getElementById('unknownAlertDetail');
  const dismissAlertBtn = document.getElementById('dismissAlertBtn');

  // DOM — Pairing
  const pairingCard = document.getElementById('pairingCard');
  const connectForm = document.getElementById('connectForm');
  const codeInput = document.getElementById('codeInput');
  const connectBtn = document.getElementById('connectBtn');

  // DOM — Stream
  const streamCard = document.getElementById('streamCard');
  const streamSubtitle = document.getElementById('streamSubtitle');
  const feedBadge = document.getElementById('feedBadge');
  const videoStage = document.getElementById('videoStage');
  const remoteVideo = document.getElementById('remoteVideo');
  const overlayCanvas = document.getElementById('overlayCanvas');
  const streamPlaceholder = document.getElementById('streamPlaceholder');
  const placeholderText = document.getElementById('placeholderText');
  const aiOverlayText = document.getElementById('aiOverlayText');
  const faceCountChip = document.getElementById('faceCountChip');

  const detectToggleBtn = document.getElementById('detectToggleBtn');
  const nightBoostBtn = document.getElementById('nightBoostBtn');
  const alarmToggleBtn = document.getElementById('alarmToggleBtn');
  const alarmToggleBtnSettings = document.getElementById('alarmToggleBtnSettings');
  const testAlarmBtn = document.getElementById('testAlarmBtn');
  const muteBtn = document.getElementById('muteBtn');
  const intercomMicBtn = document.getElementById('intercomMicBtn');
  const fullscreenBtn = document.getElementById('fullscreenBtn');
  const reconnectBtn = document.getElementById('reconnectBtn');
  const disconnectBtn = document.getElementById('disconnectBtn');

  const allowListCountStat = document.getElementById('allowListCountStat');
  const thresholdStat = document.getElementById('thresholdStat');
  const cooldownStat = document.getElementById('cooldownStat');
  const cameraBatteryStat = document.getElementById('cameraBatteryStat');
  const impactCostSaved = document.getElementById('impactCostSaved');
  const impactPhonesCount = document.getElementById('impactPhonesCount');
  const impactPhonesNote = document.getElementById('impactPhonesNote');
  const impactEwaste = document.getElementById('impactEwaste');
  const hindiVoiceToggleBtn = document.getElementById('hindiVoiceToggleBtn');
  const voiceMicBtn = document.getElementById('voiceMicBtn');
  const voiceLangToggleBtn = document.getElementById('voiceLangToggleBtn');
  const voiceStatusChip = document.getElementById('voiceStatusChip');

  // DOM — Allow List
  const modelsReadyBadge = document.getElementById('modelsReadyBadge');
  const allowListForm = document.getElementById('allowListForm');
  const personNameInput = document.getElementById('personNameInput');
  const personPhotosInput = document.getElementById('personPhotosInput');
  const alwaysAllowedInput = document.getElementById('alwaysAllowedInput');
  const scheduleFields = document.getElementById('scheduleFields');
  const allowedFromInput = document.getElementById('allowedFromInput');
  const allowedUntilInput = document.getElementById('allowedUntilInput');
  const addPersonBtn = document.getElementById('addPersonBtn');
  const enrollStatus = document.getElementById('enrollStatus');
  const allowListContainer = document.getElementById('allowListContainer');
  const allowListEmpty = document.getElementById('allowListEmpty');

  // DOM — Settings & Log
  const thresholdSlider = document.getElementById('thresholdSlider');
  const thresholdValue = document.getElementById('thresholdValue');
  const detectSpeedLabel = document.getElementById('detectSpeedLabel');
  const detectSpeedGroup = document.getElementById('detectSpeedGroup');
  const recognitionLog = document.getElementById('recognitionLog');
  const clearLogBtn = document.getElementById('clearLogBtn');
  const alertTimelineGrid = document.getElementById('alertTimelineGrid');
  const alertTimelineEmpty = document.getElementById('alertTimelineEmpty');
  const alertHistoryCount = document.getElementById('alertHistoryCount');
  const exportAlertHistoryBtn = document.getElementById('exportAlertHistoryBtn');
  const clearAlertHistoryBtn = document.getElementById('clearAlertHistoryBtn');
  const telegramStatusBadge = document.getElementById('telegramStatusBadge');
  const telegramToggleBtn = document.getElementById('telegramToggleBtn');
  const testTelegramBtn = document.getElementById('testTelegramBtn');
  const telegramStatusBanner = document.getElementById('telegramStatusBanner');

  // Runtime state
  let settings = storage.getSettings();
  let allowList = [];
  let targetCode = '';
  let peer = null;
  let dataConn = null;
  let mediaCall = null;
  let intercomCall = null;
  let intercomStream = null;
  let intercomActive = false;
  let userDisconnected = false;
  let hasEverConnected = false;
  let hasActiveStream = false;
  let reconnectAttempts = 0;
  let reconnectTimer = null;
  let connectTimeoutTimer = null;
  let cooldownInterval = null;
  let editingPersonId = null;
  let lastBatteryInfo = null;
  let voiceBot = null;
  let logInitialized = false;
  const lastKnownLogAt = new Map(); // Avoid flooding log every second for the same known person

  // ---------- Status & Banner Helpers ----------

  function showError(message) {
    errorBanner.textContent = message;
    errorBanner.classList.remove('hidden');
  }

  function clearError() {
    errorBanner.textContent = '';
    errorBanner.classList.add('hidden');
  }

  function setDetectState(state, label = state) {
    detectStatusLine.dataset.state = state;
    detectStateText.textContent = label;
    if (aiOverlayText) {
      if (state === 'active') aiOverlayText.textContent = 'AI: Active';
      else if (state === 'loading') aiOverlayText.textContent = 'AI: Loading…';
      else if (state === 'paused') aiOverlayText.textContent = 'AI: Paused';
      else aiOverlayText.textContent = 'AI: Error';
    }
  }

  function updateFaceCountUI(count, hasUnknown = false, allKnown = false) {
    facesDetectedCount.textContent = String(count);
    faceCountChip.textContent = `${count} face${count === 1 ? '' : 's'}`;
    faceCountChip.classList.remove('live-chip-accent', 'live-chip-danger', 'live-chip-success');
    if (count > 0 && hasUnknown) faceCountChip.classList.add('live-chip-danger');
    else if (count > 0 && allKnown) faceCountChip.classList.add('live-chip-success');
    else if (count > 0) faceCountChip.classList.add('live-chip-accent');
  }

  function addLogLine(message, kind = 'info') {
    if (!logInitialized) {
      recognitionLog.innerHTML = '';
      logInitialized = true;
    }

    const row = document.createElement('div');
    row.className = 'log-entry';
    row.dataset.kind = kind;

    const text = document.createElement('span');
    text.textContent = message;

    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });

    row.append(text, time);
    recognitionLog.prepend(row);

    while (recognitionLog.children.length > cfg.MAX_RECENT_LOG_ITEMS) {
      recognitionLog.lastElementChild.remove();
    }
  }

  function updateCooldownUI() {
    const remMs = alerts.getCooldownRemainingMs();
    if (remMs <= 0) {
      cooldownStat.textContent = 'Ready';
      if (cooldownInterval) {
        clearInterval(cooldownInterval);
        cooldownInterval = null;
      }
      return;
    }
    const sec = Math.ceil(remMs / 1000);
    cooldownStat.textContent = `${sec}s wait`;
    unknownAlertDetail.textContent = settings.alarmEnabled
      ? `Alarm active — next repeat allowed in ${sec}s`
      : `Alarm muted — banner cooldown ${sec}s`;
  }

  function startCooldownTicker() {
    updateCooldownUI();
    if (cooldownInterval) return;
    cooldownInterval = setInterval(updateCooldownUI, 1000);
  }

  function updateAlarmButtons() {
    const on = settings.alarmEnabled;
    alarmToggleBtn.textContent = on ? '🔔 Alarm: ON' : '🔕 Alarm: OFF';
    alarmToggleBtn.className = on ? 'btn btn-active' : 'btn btn-secondary';
    alarmToggleBtnSettings.textContent = on ? '🔔 Alarm Sound: ON' : '🔕 Alarm Sound: OFF';
    alarmToggleBtnSettings.className = on ? 'btn btn-active' : 'btn btn-secondary';
    updateHindiVoiceButton();
  }

  function updateHindiVoiceButton() {
    if (!hindiVoiceToggleBtn) return;
    const on = Boolean(settings.hindiVoiceEnabled);
    hindiVoiceToggleBtn.textContent = on ? '🗣️ Hindi Voice Alert: ON' : '🗣️ Hindi Voice Alert: OFF';
    hindiVoiceToggleBtn.className = on ? 'btn btn-active' : 'btn btn-secondary';
  }

  // ---------- Alert Timeline / History Gallery ----------

  function captureHistoryThumbnail(videoEl, maxDim = 160) {
    if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
      return '';
    }
    try {
      const srcW = videoEl.videoWidth;
      const srcH = videoEl.videoHeight;
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
      const width = Math.max(1, Math.round(srcW * scale));
      const height = Math.max(1, Math.round(srcH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (settings.nightBoostEnabled && 'filter' in ctx) {
        ctx.filter = detector.NIGHT_BOOST_FILTER || 'brightness(1.45) contrast(1.2)';
      }
      ctx.drawImage(videoEl, 0, 0, width, height);
      if ('filter' in ctx) {
        ctx.filter = 'none';
      }
      return canvas.toDataURL('image/jpeg', 0.65);
    } catch (_) {
      return '';
    }
  }

  function formatAlertTimestamp(ts) {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '--:--';
    return d.toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  function renderAlertHistory() {
    if (!alertTimelineGrid || !storage.getAlertHistory) return;
    const items = storage.getAlertHistory();
    const maxItems = storage.MAX_ALERT_HISTORY_ITEMS || 20;

    alertTimelineGrid.innerHTML = '';
    if (alertHistoryCount) {
      alertHistoryCount.textContent = `${items.length} / ${maxItems}`;
    }
    if (alertTimelineEmpty) {
      alertTimelineEmpty.classList.toggle('hidden', items.length > 0);
    }

    items.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'timeline-card';
      card.dataset.type = item.type;

      const media = document.createElement('div');
      media.className = 'timeline-thumb-wrap';
      if (item.thumbnail) {
        const img = document.createElement('img');
        img.className = 'timeline-thumb';
        img.src = item.thumbnail;
        img.alt = item.label || item.type;
        img.loading = 'lazy';
        media.append(img);
      } else {
        const fallback = document.createElement('div');
        fallback.className = 'timeline-thumb-empty';
        fallback.textContent = item.type === 'unknown' ? '🚨' : '⚠️';
        media.append(fallback);
      }

      const body = document.createElement('div');
      body.className = 'timeline-body';

      const badge = document.createElement('span');
      badge.className =
        'timeline-badge ' +
        (item.type === 'unknown' ? 'timeline-badge-unknown' : 'timeline-badge-outside');
      badge.textContent = item.type === 'unknown' ? 'UNKNOWN' : 'OUTSIDE HOURS';

      const labelEl = document.createElement('div');
      labelEl.className = 'timeline-label';
      labelEl.textContent = item.label || '';

      const timeEl = document.createElement('div');
      timeEl.className = 'timeline-time';
      timeEl.textContent = formatAlertTimestamp(item.timestamp);

      body.append(badge, labelEl, timeEl);
      card.append(media, body);
      alertTimelineGrid.append(card);
    });
  }

  function escapeCsvCell(value) {
    let text = String(value ?? '');
    // Neutralize spreadsheet formula injection while preserving normal text.
    if (/^[=+\-@\t\r]/.test(text)) {
      text = `'${text}`;
    }
    if (/[",\n\r]/.test(text)) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  }

  function exportAlertHistoryCsv() {
    const items = storage.getAlertHistory ? storage.getAlertHistory() : [];
    if (!items.length) {
      ui.showToast('No alert logs to export yet', 'info');
      return;
    }

    const header = ['timestamp', 'event_type', 'label', 'status'];
    const rows = items.map((item) => {
      const ts = new Date(item.timestamp);
      const iso = Number.isNaN(ts.getTime()) ? '' : ts.toISOString();
      const eventType = item.type === 'outside_hours' ? 'OUTSIDE_HOURS' : 'UNKNOWN';
      const status = item.type === 'outside_hours' ? 'outside_hours_alert' : 'unknown_alert';
      return [iso, eventType, item.label || '', status].map(escapeCsvCell).join(',');
    });

    const csvContent = [header.join(','), ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const dateStamp = new Date().toISOString().slice(0, 10);

    const link = document.createElement('a');
    link.href = url;
    link.download = `recam-alert-logs-${dateStamp}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    ui.showToast(`Exported ${items.length} alert log${items.length === 1 ? '' : 's'} as CSV`, 'success');
  }

  function recordAlertHistory(type, label) {
    if (!storage.addAlertHistoryEntry) return;
    const thumbnail = captureHistoryThumbnail(remoteVideo, 160);
    storage.addAlertHistoryEntry({ type, label, thumbnail, timestamp: Date.now() });
    renderAlertHistory();
  }

  function updateImpactUI() {
    const count = storage.getReusedPhonesCount ? storage.getReusedPhonesCount() : 1;
    const cost = (count * 8000).toLocaleString('en-IN');
    const ewaste = count * 180;
    if (impactCostSaved) impactCostSaved.textContent = `₹${cost} vs ₹0`;
    if (impactPhonesCount) impactPhonesCount.textContent = String(count);
    if (impactPhonesNote) {
      impactPhonesNote.textContent =
        count === 1
          ? '1 active e-waste phone reused'
          : `${count} e-waste phones reused`;
    }
    if (impactEwaste) impactEwaste.textContent = `~${ewaste}g`;
  }

  function updateCameraBatteryUI(info) {
    lastBatteryInfo = info || null;
    if (!cameraBatteryStat) return;
    if (!info || info.supported === false) {
      cameraBatteryStat.textContent = 'Unavailable';
      return;
    }
    cameraBatteryStat.textContent = info.charging
      ? `${info.levelPct}% (Charging)`
      : info.low
        ? `${info.levelPct}% (Low!)`
        : `${info.levelPct}%`;
    if (info.low) {
      ui.showToast(`Camera battery low (${info.levelPct}%) — plug in charger`, 'error', 4200);
    }
  }

  function updateDetectSpeedUI() {
    const modes = cfg.DETECT_SPEED_MODES || {
      eco: { label: 'Eco (0.5 fps)', intervalMs: 2000 },
      balanced: { label: 'Balanced (1 fps)', intervalMs: 1000 },
      fast: { label: 'Fast (2 fps)', intervalMs: 500 }
    };
    const key = modes[settings.detectSpeed] ? settings.detectSpeed : 'balanced';
    const mode = modes[key];

    if (detector.setIntervalMs) {
      detector.setIntervalMs(mode.intervalMs);
    }
    if (detectSpeedLabel) {
      detectSpeedLabel.textContent = mode.label;
    }
    if (detectSpeedGroup) {
      detectSpeedGroup.querySelectorAll('[data-speed]').forEach((btn) => {
        const active = btn.dataset.speed === key;
        btn.className = active ? 'btn btn-active btn-sm' : 'btn btn-secondary btn-sm';
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
  }

  function updateThresholdUI() {
    const val = Number(settings.distanceThreshold).toFixed(2);
    thresholdSlider.value = val;
    thresholdValue.textContent = val;
    thresholdStat.textContent = val;
    detector.setThreshold(settings.distanceThreshold);
  }

  function updateDetectionButton() {
    const on = detector.isEnabled();
    detectToggleBtn.textContent = on ? '🧠 Detection: ON' : '🧠 Detection: OFF';
    detectToggleBtn.className = on ? 'btn btn-active' : 'btn btn-secondary';
  }

  function updateNightBoostUI() {
    const on = Boolean(settings.nightBoostEnabled);
    remoteVideo.classList.toggle('night-boost', on);
    if (detector.setNightBoost) {
      detector.setNightBoost(on);
    }
    if (nightBoostBtn) {
      nightBoostBtn.textContent = on ? '☀️ Night Boost: ON' : '🌙 Night Boost: OFF';
      nightBoostBtn.className = on ? 'btn btn-night-active' : 'btn btn-secondary';
    }
  }

  function updateMuteButton() {
    muteBtn.textContent = remoteVideo.muted ? '🔇 Speaker: OFF' : '🔊 Speaker: ON';
    muteBtn.className = remoteVideo.muted ? 'btn btn-secondary' : 'btn btn-active';
  }

  function updateIntercomButton() {
    if (!intercomMicBtn) return;
    if (intercomActive) {
      intercomMicBtn.textContent = '🔴 Intercom: ON';
      intercomMicBtn.className = 'btn btn-intercom-live';
    } else {
      intercomMicBtn.textContent = '🎙️ Intercom: OFF';
      intercomMicBtn.className = 'btn btn-secondary';
    }
  }

  function sendIntercomState(active) {
    if (dataConn && dataConn.open) {
      try {
        dataConn.send({ type: 'intercom-state', active: Boolean(active) });
      } catch (_) {}
    }
  }

  function stopIntercom(notifyCamera = true) {
    if (notifyCamera && intercomActive) {
      sendIntercomState(false);
    }
    intercomActive = false;
    if (intercomCall) {
      try { intercomCall.close(); } catch (_) {}
      intercomCall = null;
    }
    if (intercomStream) {
      intercomStream.getTracks().forEach((track) => track.stop());
      intercomStream = null;
    }
    updateIntercomButton();
  }

  async function toggleIntercom() {
    alerts.unlockAudio();

    if (intercomActive) {
      stopIntercom(true);
      ui.showToast('Intercom mic OFF', 'info');
      return;
    }

    if (!peer || peer.destroyed || !peer.open || !targetCode || !hasActiveStream) {
      ui.showToast('Connect to a live camera first to use Intercom', 'error');
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      ui.showToast('Microphone unavailable (HTTPS or localhost required)', 'error');
      return;
    }

    if (intercomMicBtn) intercomMicBtn.disabled = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });

      // Ensure user didn't disconnect while waiting for mic prompt.
      if (!peer || peer.destroyed || !targetCode || userDisconnected) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      intercomStream = stream;
      const call = peer.call(cfg.cameraPeerId(targetCode), stream, {
        metadata: { type: 'intercom' }
      });

      if (!call) {
        stream.getTracks().forEach((t) => t.stop());
        intercomStream = null;
        ui.showToast('Could not start intercom audio call', 'error');
        return;
      }

      intercomCall = call;
      intercomActive = true;
      updateIntercomButton();
      sendIntercomState(true);
      ui.showToast('Intercom LIVE — speaking to camera', 'success');

      stream.getAudioTracks().forEach((track) => {
        track.addEventListener('ended', () => {
          if (intercomStream === stream) stopIntercom(true);
        });
      });

      call.on('close', () => {
        if (intercomCall === call) stopIntercom(false);
      });
      call.on('error', () => {
        if (intercomCall === call) {
          stopIntercom(true);
          ui.showToast('Intercom audio interrupted', 'error');
        }
      });
      if (call.peerConnection) {
        call.peerConnection.addEventListener('iceconnectionstatechange', () => {
          const iceState = call.peerConnection.iceConnectionState;
          if ((iceState === 'failed' || iceState === 'closed') && intercomCall === call) {
            stopIntercom(true);
          }
        });
      }
    } catch (err) {
      stopIntercom(false);
      const msg =
        err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
          ? 'Microphone permission denied — video feed stays live'
          : 'Could not access microphone for Intercom';
      ui.showToast(msg, 'error');
    } finally {
      if (intercomMicBtn) intercomMicBtn.disabled = false;
    }
  }

  // ---------- Allow List Rendering & Enrollment ----------

  function syncAddScheduleVisibility() {
    if (!alwaysAllowedInput || !scheduleFields) return;
    scheduleFields.classList.toggle('hidden', alwaysAllowedInput.checked);
  }

  function renderAllowList() {
    allowListContainer.innerHTML = '';
    allowListCountStat.textContent = `${allowList.length} ${allowList.length === 1 ? 'person' : 'people'}`;
    allowListEmpty.classList.toggle('hidden', allowList.length > 0);

    allowList.forEach((person) => {
      const card = document.createElement('div');
      card.className = 'person-card person-card-stack';

      const topRow = document.createElement('div');
      topRow.className = 'person-card-row';

      const info = document.createElement('div');
      info.className = 'person-info';

      const isAllowedNow = cfg.isPersonAllowedAt ? cfg.isPersonAllowedAt(person) : true;
      const img = document.createElement('img');
      img.className = 'person-avatar' + (isAllowedNow ? '' : ' person-avatar-outside');
      img.alt = person.name;
      img.src = (person.photoThumbs && person.photoThumbs[0]) || './icons/icon.svg';

      const textWrap = document.createElement('div');
      textWrap.style.minWidth = '0';

      const nameEl = document.createElement('div');
      nameEl.className = 'person-name';
      nameEl.textContent = person.name;

      const metaEl = document.createElement('div');
      metaEl.className = 'person-meta';
      const count = (person.descriptors || []).length;
      metaEl.textContent = `${count} face photo${count === 1 ? '' : 's'} saved`;

      const schedBadge = document.createElement('div');
      schedBadge.className = 'schedule-badge ' + (isAllowedNow ? 'schedule-badge-ok' : 'schedule-badge-outside');
      const schedLabel = cfg.formatScheduleLabel ? cfg.formatScheduleLabel(person) : 'Always allowed';
      schedBadge.textContent = isAllowedNow ? schedLabel : `${schedLabel} • Outside now`;

      textWrap.append(nameEl, metaEl, schedBadge);
      info.append(img, textWrap);

      const actions = document.createElement('div');
      actions.className = 'person-actions';

      const editBtn = document.createElement('button');
      editBtn.className = 'btn btn-secondary btn-sm';
      editBtn.type = 'button';
      editBtn.textContent = editingPersonId === person.id ? 'Close' : 'Edit';
      editBtn.addEventListener('click', () => {
        editingPersonId = editingPersonId === person.id ? null : person.id;
        renderAllowList();
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'btn btn-danger btn-sm';
      delBtn.type = 'button';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        try {
          await storage.deletePerson(person.id);
          if (editingPersonId === person.id) editingPersonId = null;
          allowList = await storage.getPeople();
          detector.setAllowList(allowList);
          renderAllowList();
          addLogLine(`Removed "${person.name}" from Allow List`, 'info');
          ui.showToast(`Deleted ${person.name}`, 'info');
        } catch (err) {
          ui.showToast('Could not delete person', 'error');
        }
      });

      actions.append(editBtn, delBtn);
      topRow.append(info, actions);
      card.append(topRow);

      // Inline schedule editor for updating existing person without re-uploading photos.
      if (editingPersonId === person.id) {
        const editPanel = document.createElement('div');
        editPanel.className = 'person-edit-panel';

        const toggleLabel = document.createElement('label');
        toggleLabel.className = 'schedule-toggle';
        const toggleCheck = document.createElement('input');
        toggleCheck.type = 'checkbox';
        toggleCheck.checked = person.alwaysAllowed !== false;
        const toggleText = document.createElement('span');
        toggleText.textContent = 'Always allowed (24/7)';
        toggleLabel.append(toggleCheck, toggleText);

        const timeGrid = document.createElement('div');
        timeGrid.className = 'time-grid';
        timeGrid.classList.toggle('hidden', toggleCheck.checked);

        const fromWrap = document.createElement('div');
        const fromLabel = document.createElement('label');
        fromLabel.className = 'field-label';
        fromLabel.textContent = 'Allowed From (24h)';
        const fromInput = document.createElement('input');
        fromInput.className = 'time-input';
        fromInput.type = 'time';
        fromInput.value = person.allowedFrom || '09:00';
        fromWrap.append(fromLabel, fromInput);

        const untilWrap = document.createElement('div');
        const untilLabel = document.createElement('label');
        untilLabel.className = 'field-label';
        untilLabel.textContent = 'Allowed Until (24h)';
        const untilInput = document.createElement('input');
        untilInput.className = 'time-input';
        untilInput.type = 'time';
        untilInput.value = person.allowedUntil || '18:00';
        untilWrap.append(untilLabel, untilInput);

        timeGrid.append(fromWrap, untilWrap);

        toggleCheck.addEventListener('change', () => {
          timeGrid.classList.toggle('hidden', toggleCheck.checked);
        });

        const btnRow = document.createElement('div');
        btnRow.className = 'person-actions';

        const saveBtn = document.createElement('button');
        saveBtn.className = 'btn btn-primary btn-sm';
        saveBtn.type = 'button';
        saveBtn.textContent = 'Save Schedule';
        saveBtn.addEventListener('click', async () => {
          const always = toggleCheck.checked;
          const fromVal = fromInput.value.trim();
          const untilVal = untilInput.value.trim();
          if (!always && (cfg.parseTimeToMinutes(fromVal) === null || cfg.parseTimeToMinutes(untilVal) === null)) {
            ui.showToast('Enter valid From & Until times (HH:MM)', 'error');
            return;
          }
          try {
            await storage.updatePerson(person.id, {
              alwaysAllowed: always,
              allowedFrom: always ? '' : fromVal,
              allowedUntil: always ? '' : untilVal
            });
            editingPersonId = null;
            allowList = await storage.getPeople();
            detector.setAllowList(allowList);
            renderAllowList();
            ui.showToast(`Updated schedule for ${person.name}`, 'success');
          } catch (_) {
            ui.showToast('Could not save schedule', 'error');
          }
        });

        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'btn btn-secondary btn-sm';
        cancelBtn.type = 'button';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => {
          editingPersonId = null;
          renderAllowList();
        });

        btnRow.append(saveBtn, cancelBtn);
        editPanel.append(toggleLabel, timeGrid, btnRow);
        card.append(editPanel);
      }

      allowListContainer.append(card);
    });
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error(`Could not read image "${file.name}".`));
      };
      img.src = url;
    });
  }

  function showEnrollStatus(message, kind = 'info') {
    enrollStatus.textContent = message;
    enrollStatus.className = 'banner';
    if (kind === 'error') enrollStatus.classList.add('banner-error');
    if (kind === 'success') enrollStatus.classList.add('banner-success');
    if (kind === 'warn') enrollStatus.classList.add('banner-warn');
  }

  async function handleAddPerson(event) {
    event.preventDefault();
    alerts.unlockAudio();

    const name = personNameInput.value.trim();
    const files = Array.from(personPhotosInput.files || []);

    if (!name) {
      showEnrollStatus('Please enter a name for this person.', 'error');
      return;
    }
    if (files.length < cfg.MIN_PHOTOS_PER_PERSON) {
      showEnrollStatus('Please select 2–4 clear photos of this person.', 'error');
      return;
    }
    if (files.length > cfg.MAX_PHOTOS_PER_PERSON) {
      showEnrollStatus(`Please select at most ${cfg.MAX_PHOTOS_PER_PERSON} photos per person.`, 'error');
      return;
    }

    const alwaysAllowed = alwaysAllowedInput ? alwaysAllowedInput.checked : true;
    const allowedFrom = allowedFromInput ? allowedFromInput.value.trim() : '';
    const allowedUntil = allowedUntilInput ? allowedUntilInput.value.trim() : '';
    if (!alwaysAllowed && (cfg.parseTimeToMinutes(allowedFrom) === null || cfg.parseTimeToMinutes(allowedUntil) === null)) {
      showEnrollStatus('Please choose valid Allowed From and Allowed Until times (HH:MM).', 'error');
      return;
    }

    addPersonBtn.disabled = true;
    const descriptors = [];
    const thumbs = [];
    let skipped = 0;

    try {
      showEnrollStatus('Loading face recognition models from /models…', 'info');
      await ensureModelsLoaded();

      for (let i = 0; i < files.length; i++) {
        showEnrollStatus(`Processing photo ${i + 1} of ${files.length}…`, 'info');
        try {
          const img = await loadImageFromFile(files[i]);
          const result = await detector.extractFaceFromImage(img);
          descriptors.push(result.descriptor);
          thumbs.push(result.thumbnail);
        } catch (photoErr) {
          skipped += 1;
          console.warn(`Skipped photo ${files[i].name}:`, photoErr.message);
        }
      }

      if (descriptors.length === 0) {
        showEnrollStatus(
          'No clear face was detected in those photos. Use bright, front-facing photos and try again.',
          'error'
        );
        return;
      }

      await storage.savePerson({
        name,
        descriptors,
        photoThumbs: thumbs,
        alwaysAllowed,
        allowedFrom: alwaysAllowed ? '' : allowedFrom,
        allowedUntil: alwaysAllowed ? '' : allowedUntil
      });
      allowList = await storage.getPeople();
      detector.setAllowList(allowList);
      renderAllowList();

      personNameInput.value = '';
      personPhotosInput.value = '';
      if (alwaysAllowedInput) alwaysAllowedInput.checked = true;
      syncAddScheduleVisibility();

      const schedText = alwaysAllowed ? 'Always allowed' : `Allowed ${allowedFrom}–${allowedUntil}`;
      const note =
        skipped > 0
          ? `Saved "${name}" (${schedText}) with ${descriptors.length} photo(s) (${skipped} skipped — no clear face).`
          : `Saved "${name}" (${schedText}) with ${descriptors.length} face photo(s)!`;
      showEnrollStatus(note, 'success');
      addLogLine(`Added "${name}" (${schedText}) to Allow List`, 'known');
      ui.showToast(`Added ${name} to Allow List`, 'success');
    } catch (err) {
      console.error('Allow list enrollment error:', err);
      showEnrollStatus(err?.message || 'Failed to compute face descriptors.', 'error');
    } finally {
      addPersonBtn.disabled = false;
    }
  }

  // ---------- Model Loading & Recognition Handling ----------

  async function ensureModelsLoaded() {
    if (detector.isLoaded()) {
      modelsReadyBadge.textContent = 'Models: ready';
      return true;
    }

    setDetectState('loading', 'loading');
    modelsReadyBadge.textContent = 'Models: loading';
    await detector.loadModels(cfg.MODELS_URL);
    modelsReadyBadge.textContent = 'Models: ready';
    return true;
  }

  function handleDetectionResults(results) {
    const unknownFaces = results.filter((r) => !r.isKnown);
    const outsideFaces = results.filter((r) => r.isKnown && r.isAllowedNow === false);
    const allowedFaces = results.filter((r) => r.isKnown && r.isAllowedNow !== false);
    const hasAlert = unknownFaces.length > 0 || outsideFaces.length > 0;
    const allAllowed = results.length > 0 && !hasAlert;

    updateFaceCountUI(results.length, hasAlert, allAllowed);

    // Log allowed known faces (throttled per person every 10s; NO alarm, NO Telegram).
    const now = Date.now();
    allowedFaces.forEach((r) => {
      const last = lastKnownLogAt.get(r.name) || 0;
      if (now - last > 10000) {
        lastKnownLogAt.set(r.name, now);
        addLogLine(`Allowed: ${r.name} (dist ${r.distance.toFixed(2)})`, 'known');
      }
    });

    if (hasAlert) {
      const eventType = unknownFaces.length > 0 ? 'unknown' : 'outside_hours';
      const outcome = alerts.triggerUnknownAlarm({
        alarmEnabled: settings.alarmEnabled,
        eventType,
        voiceEnabled: Boolean(settings.hindiVoiceEnabled),
        voiceLang: 'hi-IN'
      });
      startCooldownTicker();

      // Only re-open the warning banner when cooldown allows a fresh alert,
      // so clicking "Silence / Dismiss" keeps it hidden during cooldown.
      if (outcome.triggered) {
        const soundNote = settings.alarmEnabled ? 'alarm triggered' : 'alarm muted';
        if (unknownAlertTitle) {
          if (unknownFaces.length > 0) {
            unknownAlertTitle.textContent = '🚨 UNKNOWN PERSON DETECTED!';
          } else {
            const names = [...new Set(outsideFaces.map((f) => f.name))].join(', ');
            unknownAlertTitle.textContent = `⚠️ OUTSIDE HOURS: ${names}`;
          }
        }
        unknownAlertBanner.classList.remove('hidden');

        if (unknownFaces.length > 0) {
          addLogLine(`UNKNOWN person detected — ${soundNote}`, 'unknown');
          recordAlertHistory(
            'unknown',
            unknownFaces.length === 1
              ? 'UNKNOWN person detected'
              : `${unknownFaces.length} UNKNOWN faces detected`
          );
          dispatchUnknownTelegramAlert(unknownFaces.length);
        } else {
          const names = [...new Set(outsideFaces.map((f) => f.name))];
          addLogLine(`OUTSIDE HOURS: ${names.join(', ')} — ${soundNote}`, 'outside');
          recordAlertHistory('outside_hours', `OUTSIDE HOURS: ${names.join(', ')}`);
          dispatchOutsideHoursTelegramAlert(names);
        }
      }
    }
  }

  async function ensureDetectionRunning() {
    if (!detector.isEnabled()) {
      setDetectState('paused', 'paused');
      updateFaceCountUI(0);
      return;
    }

    try {
      await ensureModelsLoaded();
      if (!detector.isEnabled() || !remoteVideo.srcObject) {
        setDetectState('active', 'ready (waiting for video)');
        return;
      }

      setDetectState('active', 'active');
      detector.start(remoteVideo, overlayCanvas, {
        onResult: handleDetectionResults,
        onError: () => {
          setDetectState('error', 'error');
        }
      });
    } catch (err) {
      console.error('Model load error:', err);
      modelsReadyBadge.textContent = 'Models: error';
      setDetectState('error', 'error');
      showError(err?.message || 'Could not load face detection models from /models.');
    }
  }

  // ---------- Timers & Session Cleanup ----------

  function clearTimers() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (connectTimeoutTimer) {
      clearTimeout(connectTimeoutTimer);
      connectTimeoutTimer = null;
    }
  }

  function cleanupSession() {
    clearTimers();
    hasActiveStream = false;
    stopIntercom(false);
    detector.stop();
    updateFaceCountUI(0);
    if (mediaCall) {
      try { mediaCall.close(); } catch (_) {}
      mediaCall = null;
    }
    if (dataConn) {
      try { dataConn.close(); } catch (_) {}
      dataConn = null;
    }
    if (peer) {
      try { peer.destroy(); } catch (_) {}
      peer = null;
    }
    remoteVideo.srcObject = null;
    muteBtn.disabled = false;
    updateMuteButton();
  }

  function showPairingView() {
    streamCard.classList.add('hidden');
    pairingCard.classList.remove('hidden');
    connectBtn.disabled = false;
  }

  function showStreamView(code) {
    pairingCard.classList.add('hidden');
    streamCard.classList.remove('hidden');
    streamSubtitle.textContent = `Camera code: ${cfg.formatCode(code)}`;
    streamPlaceholder.classList.remove('hidden');
  }

  // ---------- Auto-Reconnect ----------

  function scheduleReconnect(reason) {
    if (userDisconnected || !targetCode) return;

    hasActiveStream = false;
    if (reconnectAttempts >= cfg.MAX_RECONNECT_ATTEMPTS) {
      ui.setStatus(viewerStatusEl, 'error', 'Disconnected');
      feedBadge.textContent = 'Disconnected';
      placeholderText.textContent = 'Connection lost. Tap Reconnect to try again.';
      streamPlaceholder.classList.remove('hidden');
      showError(`${reason} Auto-reconnect reached max attempts.`);
      return;
    }

    reconnectAttempts += 1;
    const delay = Math.min(cfg.RECONNECT_DELAY_MS * reconnectAttempts, 10000);
    ui.setStatus(viewerStatusEl, 'connecting', 'Connecting...');
    feedBadge.textContent = `Retry ${reconnectAttempts}/${cfg.MAX_RECONNECT_ATTEMPTS}`;
    placeholderText.textContent = `${reason} Reconnecting in ${Math.round(delay / 1000)}s...`;
    streamPlaceholder.classList.remove('hidden');

    clearTimers();
    reconnectTimer = setTimeout(() => {
      if (userDisconnected || !targetCode) return;
      if (!navigator.onLine) {
        ui.setStatus(viewerStatusEl, 'error', 'Disconnected');
        feedBadge.textContent = 'Disconnected';
        scheduleReconnect('Device is offline.');
        return;
      }
      connectToCamera(targetCode, { isRetry: true });
    }, delay);
  }

  // ---------- WebRTC Connection ----------

  function connectToCamera(rawCode, { isRetry = false } = {}) {
    alerts.unlockAudio();

    const clean = cfg.normalizeCode(rawCode);
    if (clean.length !== cfg.PAIRING_CODE_LENGTH) {
      showError(`Please enter a valid ${cfg.PAIRING_CODE_LENGTH}-character pairing code.`);
      return;
    }

    if (typeof window.Peer !== 'function') {
      showError('PeerJS failed to load. Check your internet connection and reload.');
      return;
    }

    clearError();
    cleanupSession();

    targetCode = clean;
    userDisconnected = false;
    if (!isRetry) {
      reconnectAttempts = 0;
      hasEverConnected = false;
    }

    showStreamView(clean);
    ui.setStatus(viewerStatusEl, 'connecting', 'Connecting...');
    feedBadge.textContent = isRetry ? `Retry ${reconnectAttempts}` : 'Connecting...';
    placeholderText.textContent = isRetry ? 'Reconnecting to camera...' : 'Contacting camera phone...';

    const expectedCameraId = cfg.cameraPeerId(clean);
    const activePeer = new window.Peer(undefined, cfg.PEER_OPTIONS);
    peer = activePeer;

    connectTimeoutTimer = setTimeout(() => {
      if (peer === activePeer && !hasActiveStream && !userDisconnected) {
        if (hasEverConnected) {
          scheduleReconnect('Timed out waiting for camera stream.');
        } else {
          cleanupSession();
          ui.setStatus(viewerStatusEl, 'error', 'Disconnected');
          showPairingView();
          showError('Could not reach camera. Confirm the camera page is open and the code matches.');
        }
      }
    }, 15000);

    activePeer.on('open', () => {
      if (peer !== activePeer) return;
      const conn = activePeer.connect(expectedCameraId, { reliable: true });
      dataConn = conn;

      conn.on('open', () => {
        if (dataConn !== conn) return;
        placeholderText.textContent = 'Paired! Starting encrypted video stream...';
        ui.setStatus(viewerStatusEl, 'connecting', 'Connecting...');
        feedBadge.textContent = 'Connecting...';
      });

      conn.on('data', (msg) => {
        if (dataConn !== conn) return;
        if (msg?.type === 'camera-ready' && msg.hasAudio === false) {
          muteBtn.disabled = true;
          muteBtn.textContent = '🔇 No Camera Mic';
        } else if (msg?.type === 'camera-ready') {
          muteBtn.disabled = false;
          updateMuteButton();
        } else if (msg?.type === 'camera-battery') {
          updateCameraBatteryUI(msg);
        }
      });

      conn.on('close', () => {
        if (dataConn === conn && !userDisconnected) {
          scheduleReconnect('Camera connection closed.');
        }
      });

      conn.on('error', () => {
        if (dataConn === conn && !userDisconnected) {
          scheduleReconnect('Data channel interrupted.');
        }
      });
    });

    activePeer.on('call', (call) => {
      if (peer !== activePeer) {
        try { call.close(); } catch (_) {}
        return;
      }
      if (call.peer !== expectedCameraId) {
        call.close();
        return;
      }

      if (mediaCall && mediaCall !== call) {
        try { mediaCall.close(); } catch (_) {}
      }

      mediaCall = call;
      let detectionStartedForCall = false;
      const startDetectionOnce = () => {
        if (detectionStartedForCall || mediaCall !== call || !remoteVideo.srcObject) return;
        detectionStartedForCall = true;
        ensureDetectionRunning();
      };

      call.answer();

      call.on('stream', (remoteStream) => {
        if (mediaCall !== call || peer !== activePeer) return;
        clearTimers();
        hasEverConnected = true;
        hasActiveStream = true;
        reconnectAttempts = 0;

        remoteVideo.srcObject = remoteStream;
        remoteVideo.muted = true; // Autoplay-safe default on mobile browsers
        updateMuteButton();

        remoteVideo.play().catch(() => {
          ui.showToast('Tap the video to start playback', 'info');
        });

        streamPlaceholder.classList.add('hidden');
        ui.setStatus(viewerStatusEl, 'streaming', 'Live');
        feedBadge.textContent = 'Live';
        if (storage.recordReusedPhone) {
          storage.recordReusedPhone(clean);
          updateImpactUI();
        }
        addLogLine(`Connected to camera ${cfg.formatCode(clean)}`, 'info');
        ui.showToast('Live feed connected', 'success');

        if (remoteVideo.readyState >= 2) {
          startDetectionOnce();
        } else {
          remoteVideo.addEventListener('loadeddata', startDetectionOnce, { once: true });
          remoteVideo.addEventListener('playing', startDetectionOnce, { once: true });
        }
      });

      call.on('close', () => {
        if (mediaCall === call && !userDisconnected) {
          scheduleReconnect('Video stream stopped.');
        }
      });

      call.on('error', () => {
        if (mediaCall === call && !userDisconnected) {
          scheduleReconnect('Video stream error.');
        }
      });

      // Detect dropped WebRTC paths promptly on mobile networks.
      if (call.peerConnection) {
        call.peerConnection.addEventListener('iceconnectionstatechange', () => {
          const iceState = call.peerConnection.iceConnectionState;
          if ((iceState === 'failed' || iceState === 'closed') && mediaCall === call && !userDisconnected) {
            scheduleReconnect('Stream connection lost.');
          }
        });
      }
    });

    activePeer.on('disconnected', () => {
      if (peer === activePeer && !userDisconnected && !hasActiveStream) {
        scheduleReconnect('Lost signaling server.');
      }
    });

    activePeer.on('error', (err) => {
      if (peer !== activePeer) return;
      const type = err?.type || '';
      if (type === 'peer-unavailable') {
        clearTimers();
        if (hasEverConnected) {
          scheduleReconnect('Camera went offline.');
        } else {
          cleanupSession();
          ui.setStatus(viewerStatusEl, 'error', 'Disconnected');
          showPairingView();
          showError(`No active camera found for code "${cfg.formatCode(clean)}". Check the code on the camera phone.`);
        }
        return;
      }

      if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed') {
        scheduleReconnect('Network interrupted.');
        return;
      }

      console.error('PeerJS viewer error:', err);
      showError(`Connection error: ${err?.message || type || 'Unknown error'}`);
    });
  }

  function disconnectViewer() {
    userDisconnected = true;
    targetCode = '';
    alerts.stopAlarm();
    unknownAlertBanner.classList.add('hidden');
    cleanupSession();
    clearError();
    ui.setStatus(viewerStatusEl, 'idle', 'Disconnected');
    setDetectState(detector.isLoaded() ? 'active' : 'loading', detector.isLoaded() ? 'ready (waiting for video)' : 'loading');
    showPairingView();
  }

  function updateTelegramUI() {
    if (!telegramToggleBtn) return;
    const on = Boolean(settings.telegramEnabled);
    telegramToggleBtn.textContent = on ? '📲 Telegram Alerts: ON' : '📲 Telegram Alerts: OFF';
    telegramToggleBtn.className = on ? 'btn btn-active' : 'btn btn-secondary';
    if (telegramStatusBadge && telegramStatusBadge.textContent.startsWith('Telegram: ')) {
      if (!on) telegramStatusBadge.textContent = 'Telegram: Paused';
      else if (telegramStatusBadge.textContent === 'Telegram: Paused') {
        telegramStatusBadge.textContent = 'Telegram: Ready';
      }
    }
  }

  function showTelegramStatus(message, kind = 'info', badgeText = null) {
    if (telegramStatusBadge && badgeText) {
      telegramStatusBadge.textContent = badgeText;
    }
    if (!telegramStatusBanner) return;
    telegramStatusBanner.textContent = message;
    telegramStatusBanner.className = 'banner';
    if (kind === 'error') telegramStatusBanner.classList.add('banner-error');
    if (kind === 'success') telegramStatusBanner.classList.add('banner-success');
    if (kind === 'warn') telegramStatusBanner.classList.add('banner-warn');
  }

  async function dispatchUnknownTelegramAlert(unknownCount) {
    if (!settings.telegramEnabled) {
      showTelegramStatus('Unknown detected, Telegram auto-alerts are OFF.', 'warn', 'Telegram: Paused');
      return;
    }

    showTelegramStatus('Capturing snapshot and sending Telegram alert…', 'info', 'Telegram: Sending…');
    const result = await alerts.sendUnknownTelegramAlert(remoteVideo, {
      enabled: settings.telegramEnabled,
      unknownCount
    });

    if (result.ok) {
      const kb = result.bytes ? ` (${Math.round(result.bytes / 1024)} KB)` : '';
      showTelegramStatus(`Telegram alert sent with snapshot${kb}.`, 'success', 'Telegram: Sent');
      addLogLine(`Telegram alert sent${kb}`, 'unknown');
      ui.showToast('Telegram alert sent', 'success');
    } else if (!result.skipped && result.error) {
      showTelegramStatus(`Telegram error: ${result.error}`, 'error', 'Telegram: Error');
      addLogLine(`Telegram failed: ${result.error}`, 'unknown');
      ui.showToast('Telegram alert failed', 'error');
    }
  }

  async function dispatchOutsideHoursTelegramAlert(names) {
    if (!settings.telegramEnabled) {
      showTelegramStatus('Outside-hours detected, Telegram auto-alerts are OFF.', 'warn', 'Telegram: Paused');
      return;
    }

    showTelegramStatus('Capturing snapshot and sending Telegram alert…', 'info', 'Telegram: Sending…');
    const result = await alerts.sendOutsideHoursTelegramAlert(remoteVideo, {
      enabled: settings.telegramEnabled,
      names
    });

    if (result.ok) {
      const kb = result.bytes ? ` (${Math.round(result.bytes / 1024)} KB)` : '';
      showTelegramStatus(`Telegram outside-hours alert sent${kb}.`, 'success', 'Telegram: Sent');
      addLogLine(`Telegram outside-hours alert sent${kb}`, 'outside');
      ui.showToast('Telegram alert sent', 'success');
    } else if (!result.skipped && result.error) {
      showTelegramStatus(`Telegram error: ${result.error}`, 'error', 'Telegram: Error');
      addLogLine(`Telegram failed: ${result.error}`, 'unknown');
      ui.showToast('Telegram alert failed', 'error');
    }
  }

  function toggleTelegram() {
    settings = storage.saveSettings({ telegramEnabled: !settings.telegramEnabled });
    updateTelegramUI();
    ui.showToast(settings.telegramEnabled ? 'Telegram alerts enabled' : 'Telegram alerts paused', 'info');
  }
  function toggleHindiVoice() {
    alerts.unlockAudio();
    settings = storage.saveSettings({ hindiVoiceEnabled: !settings.hindiVoiceEnabled });
    if (!settings.hindiVoiceEnabled && alerts.stopSpeech) {
      alerts.stopSpeech();
    }
    updateHindiVoiceButton();
    ui.showToast(
      settings.hindiVoiceEnabled ? 'Hindi voice alerts ON' : 'Hindi voice alerts OFF',
      'info'
    );
  }

  function toggleAlarm() {
    alerts.unlockAudio();
    settings = storage.saveSettings({ alarmEnabled: !settings.alarmEnabled });
    if (!settings.alarmEnabled) {
      alerts.stopAlarm();
    }
    updateAlarmButtons();
    updateCooldownUI();
    ui.showToast(settings.alarmEnabled ? 'Alarm enabled' : 'Alarm muted', 'info');
  }

  function setDetectionEnabled(next) {
    detector.setEnabled(next);
    updateDetectionButton();
    if (next && remoteVideo.srcObject) {
      ensureDetectionRunning();
    } else if (!next) {
      setDetectState('paused', 'paused');
      updateFaceCountUI(0);
    }
  }

  async function sendTestTelegramAlert() {
    if (!testTelegramBtn) return;
    testTelegramBtn.disabled = true;
    showTelegramStatus('Sending test alert to /api/alert…', 'info', 'Telegram: Sending…');
    const hasLive = Boolean(remoteVideo.srcObject && remoteVideo.readyState >= 2);
    const result = await alerts.sendTelegramAlert({
      videoEl: remoteVideo,
      eventType: 'test',
      message: hasLive
        ? 'Test alert from ReCam Viewer (live camera snapshot).'
        : 'Test alert from ReCam Viewer (no camera connected - test frame).',
      enabled: true,
      force: true
    });
    testTelegramBtn.disabled = false;

    if (result.ok) {
      const kb = result.bytes ? ` (${Math.round(result.bytes / 1024)} KB)` : '';
      showTelegramStatus(`Test alert delivered to Telegram${kb}!`, 'success', 'Telegram: Sent');
      addLogLine(`Telegram test alert sent${kb}`, 'info');
      ui.showToast('Test alert sent to Telegram', 'success');
    } else if (result.error) {
      showTelegramStatus(`Telegram error: ${result.error}`, 'error', 'Telegram: Error');
      addLogLine(`Telegram test failed: ${result.error}`, 'unknown');
      ui.showToast('Telegram test failed', 'error');
    }
  }

  async function toggleFullscreenMode() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (videoStage.requestFullscreen) {
        await videoStage.requestFullscreen();
      } else if (remoteVideo.webkitEnterFullscreen) {
        remoteVideo.webkitEnterFullscreen();
      }
    } catch (_) {
      ui.showToast('Fullscreen is not supported on this browser', 'info');
    }
  }

  function updateVoiceLangUI() {
    if (!voiceLangToggleBtn) return;
    const isHi = settings.voiceLang === 'hi-IN';
    voiceLangToggleBtn.textContent = isHi ? 'हिं' : 'EN';
    voiceLangToggleBtn.title = isHi ? 'Voice language: Hindi (hi-IN)' : 'Voice language: English (en-IN)';
  }

  function initVoiceBot() {
    if (!voicebotLib || !voiceMicBtn || !voiceStatusChip) return;
    updateVoiceLangUI();

    if (!voicebotLib.isSupported()) {
      voiceMicBtn.disabled = true;
      voiceStatusChip.textContent = 'Voice control unavailable in this browser (use Chrome/Edge).';
      return;
    }

    voiceBot = voicebotLib.createController({
      getLanguage: () => settings.voiceLang || 'en-IN',
      setLanguage: (lang) => {
        settings = storage.saveSettings({ voiceLang: lang });
        updateVoiceLangUI();
      },
      getStatus: () => ({
        isLive: hasActiveStream,
        detectionOn: detector.isEnabled(),
        alarmOn: Boolean(settings.alarmEnabled),
        allowListCount: allowList.length,
        batteryPct: lastBatteryInfo && lastBatteryInfo.supported ? lastBatteryInfo.levelPct : null,
        batteryCharging: Boolean(lastBatteryInfo && lastBatteryInfo.charging)
      }),
      isAlarmActive: () => (alerts.isAlarmPlaying ? alerts.isAlarmPlaying() : false),
      handlers: {
        detection_on: () => setDetectionEnabled(true),
        detection_off: () => setDetectionEnabled(false),
        mute: () => {
          settings = storage.saveSettings({ alarmEnabled: false });
          alerts.stopAlarm();
          updateAlarmButtons();
          updateCooldownUI();
        },
        unmute: () => {
          alerts.unlockAudio();
          settings = storage.saveSettings({ alarmEnabled: true });
          updateAlarmButtons();
          updateCooldownUI();
        },
        test_alert: () => {
          sendTestTelegramAlert();
        },
        reconnect: () => {
          if (!targetCode) return { hasTarget: false };
          connectToCamera(targetCode);
          return { hasTarget: true };
        },
        fullscreen: () => {
          toggleFullscreenMode();
        }
      },
      onTranscript: (text) => {
        voiceStatusChip.textContent = `Heard: "${text}"`;
      },
      onReply: (reply) => {
        voiceStatusChip.textContent = reply;
        addLogLine(`VoiceBot: ${reply}`, 'info');
      },
      onStateChange: (state, msg) => {
        voiceMicBtn.classList.toggle('btn-voice-listening', state === 'listening');
        voiceMicBtn.textContent = state === 'listening' ? '🔴 Listening…' : '🎙️ Voice Control';
        if (msg && state !== 'idle') {
          voiceStatusChip.textContent = msg;
        } else if (msg && state === 'idle') {
          voiceStatusChip.textContent = msg;
        }
      }
    });

    voiceMicBtn.addEventListener('click', () => {
      alerts.unlockAudio();
      if (voiceBot) voiceBot.toggle();
    });

    if (voiceLangToggleBtn) {
      voiceLangToggleBtn.addEventListener('click', () => {
        const nextLang = settings.voiceLang === 'hi-IN' ? 'en-IN' : 'hi-IN';
        settings = storage.saveSettings({ voiceLang: nextLang });
        updateVoiceLangUI();
        voiceStatusChip.textContent =
          nextLang === 'hi-IN'
            ? 'भाषा: हिंदी — "स्टेटस", "डिटेक्शन चालू" बोलें'
            : 'Language: English — say "status" or "start detection"';
      });
    }
  }

  // ---------- Event Listeners ----------

  codeInput.addEventListener('input', () => {
    codeInput.value = cfg.normalizeCode(codeInput.value);
  });

  connectForm.addEventListener('submit', (e) => {
    e.preventDefault();
    connectToCamera(codeInput.value);
  });

  allowListForm.addEventListener('submit', handleAddPerson);
  if (alwaysAllowedInput) {
    alwaysAllowedInput.addEventListener('change', syncAddScheduleVisibility);
  }

  thresholdSlider.addEventListener('input', () => {
    const nextVal = parseFloat(thresholdSlider.value);
    settings = storage.saveSettings({ distanceThreshold: nextVal });
    updateThresholdUI();
  });

  if (detectSpeedGroup) {
    detectSpeedGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-speed]');
      if (!btn) return;
      const modeKey = btn.dataset.speed;
      if (!cfg.DETECT_SPEED_MODES || !cfg.DETECT_SPEED_MODES[modeKey]) return;
      settings = storage.saveSettings({ detectSpeed: modeKey });
      updateDetectSpeedUI();
      ui.showToast(`Detection speed: ${cfg.DETECT_SPEED_MODES[modeKey].label}`, 'info');
    });
  }

  detectToggleBtn.addEventListener('click', () => {
    setDetectionEnabled(!detector.isEnabled());
  });

  if (nightBoostBtn) {
    nightBoostBtn.addEventListener('click', () => {
      settings = storage.saveSettings({ nightBoostEnabled: !settings.nightBoostEnabled });
      updateNightBoostUI();
      ui.showToast(
        settings.nightBoostEnabled
          ? 'Night Boost ON — boosting live preview & AI detection'
          : 'Night Boost OFF',
        'info'
      );
    });
  }

  alarmToggleBtn.addEventListener('click', toggleAlarm);
  alarmToggleBtnSettings.addEventListener('click', toggleAlarm);
  if (hindiVoiceToggleBtn) {
    hindiVoiceToggleBtn.addEventListener('click', toggleHindiVoice);
  }

  if (telegramToggleBtn) {
    telegramToggleBtn.addEventListener('click', toggleTelegram);
  }

  if (testTelegramBtn) {
    testTelegramBtn.addEventListener('click', sendTestTelegramAlert);
  }
  testAlarmBtn.addEventListener('click', () => {
    alerts.unlockAudio();
    alerts.playSiren(1800);
    ui.showToast('Playing test alarm siren', 'info');
  });

  dismissAlertBtn.addEventListener('click', () => {
    alerts.stopAlarm();
    unknownAlertBanner.classList.add('hidden');
  });

  clearLogBtn.addEventListener('click', () => {
    recognitionLog.innerHTML = '';
    logInitialized = false;
    addLogLine('Log cleared', 'info');
  });

  if (exportAlertHistoryBtn) {
    exportAlertHistoryBtn.addEventListener('click', exportAlertHistoryCsv);
  }

  if (clearAlertHistoryBtn) {
    clearAlertHistoryBtn.addEventListener('click', () => {
      if (storage.clearAlertHistory) {
        storage.clearAlertHistory();
      }
      renderAlertHistory();
      ui.showToast('Alert timeline cleared', 'info');
    });
  }

  window.addEventListener('resize', () => detector.clearOverlay(overlayCanvas));
  document.addEventListener('fullscreenchange', () => detector.clearOverlay(overlayCanvas));

  muteBtn.addEventListener('click', () => {
    alerts.unlockAudio();
    remoteVideo.muted = !remoteVideo.muted;
    if (!remoteVideo.muted) {
      remoteVideo.play().catch(() => {});
    }
    updateMuteButton();
  });

  if (intercomMicBtn) {
    intercomMicBtn.addEventListener('click', toggleIntercom);
  }

  fullscreenBtn.addEventListener('click', toggleFullscreenMode);

  reconnectBtn.addEventListener('click', () => {
    if (targetCode) connectToCamera(targetCode);
  });

  disconnectBtn.addEventListener('click', disconnectViewer);

  // Resume streaming promptly after mobile network drop or returning to this tab.
  window.addEventListener('online', () => {
    if (!userDisconnected && targetCode && !hasActiveStream) {
      reconnectAttempts = 0;
      clearTimers();
      connectToCamera(targetCode, { isRetry: true });
    }
  });

  window.addEventListener('offline', () => {
    if (!userDisconnected && targetCode) {
      ui.setStatus(viewerStatusEl, 'error', 'Disconnected');
      feedBadge.textContent = 'Disconnected';
      placeholderText.textContent = 'Device offline — waiting for network...';
      streamPlaceholder.classList.remove('hidden');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (
      document.visibilityState === 'visible' &&
      !userDisconnected &&
      targetCode &&
      !hasActiveStream &&
      !reconnectTimer
    ) {
      connectToCamera(targetCode, { isRetry: true });
    }
  });

  window.addEventListener('beforeunload', () => {
    userDisconnected = true;
    alerts.stopAlarm();
    cleanupSession();
  });

  // ---------- Boot ----------

  (async function init() {
    if (ui.isInsecureWarningNeeded()) {
      insecureBanner.classList.remove('hidden');
    }

    updateAlarmButtons();
    updateTelegramUI();
    updateThresholdUI();
    updateDetectSpeedUI();
    updateDetectionButton();
    updateNightBoostUI();
    updateMuteButton();
    updateIntercomButton();
    updateCooldownUI();
    updateImpactUI();
    renderAlertHistory();
    syncAddScheduleVisibility();
    initVoiceBot();

    // Load saved allow list from IndexedDB / localStorage fallback.
    allowList = await storage.getPeople();
    detector.setAllowList(allowList);
    renderAllowList();

    // Eagerly load all 3 local face models so Allow List & live feed are ready fast.
    ensureModelsLoaded()
      .then(() => {
        if (!remoteVideo.srcObject) {
          setDetectState('active', 'ready (waiting for video)');
        }
      })
      .catch((err) => {
        console.error('Initial model preload failed:', err);
        modelsReadyBadge.textContent = 'Models: error';
        setDetectState('error', 'error');
        showError(err?.message || 'Could not load face-api.js models from /models.');
      });

    // Auto-fill and auto-connect if user scanned the camera's QR code (?code=XXXXXX).
    const params = new URLSearchParams(window.location.search);
    const urlCode = cfg.normalizeCode(params.get('code'));
    if (urlCode) {
      codeInput.value = urlCode;
      if (urlCode.length === cfg.PAIRING_CODE_LENGTH) {
        setTimeout(() => connectToCamera(urlCode), 150);
      }
    }
  })();
})();
