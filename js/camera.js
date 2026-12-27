/**
 * ReCam Camera Node (Phase 1)
 *
 * Responsibilities:
 * 1. Capture live video (and optional audio) from the phone camera via getUserMedia.
 * 2. Keep the screen awake using the Screen Wake Lock API.
 * 3. Create a PeerJS host with a human-friendly pairing code and scannable QR code.
 * 4. Stream video via WebRTC to any paired viewer that opens a data connection.
 * 5. Handle errors, camera flipping (live track replacement), and auto-reconnect.
 */

(() => {
  const cfg = window.RECAM_CONFIG;
  const ui = window.RECAM_UI;

  // DOM references
  const localVideo = document.getElementById('localVideo');
  const viewerAudio = document.getElementById('viewerAudio');
  const ownerSpeakingBadge = document.getElementById('ownerSpeakingBadge');
  const videoPlaceholder = document.getElementById('videoPlaceholder');
  const cameraStatusEl = document.getElementById('cameraStatus');
  const insecureBanner = document.getElementById('insecureBanner');
  const batteryBanner = document.getElementById('batteryBanner');
  const errorBanner = document.getElementById('errorBanner');
  const pairingCodeEl = document.getElementById('pairingCode');
  const qrBox = document.getElementById('qrBox');
  const viewerCountChip = document.getElementById('viewerCountChip');
  const streamLabel = document.getElementById('streamLabel');
  const wakeLockStatusEl = document.getElementById('wakeLockStatus');
  const audioStatusEl = document.getElementById('audioStatus');
  const peerStatusEl = document.getElementById('peerStatus');
  const batteryStatusEl = document.getElementById('batteryStatus');

  const cameraMicBtn = document.getElementById('cameraMicBtn');
  const cameraSpeakerBtn = document.getElementById('cameraSpeakerBtn');
  const cameraNightBoostBtn = document.getElementById('cameraNightBoostBtn');
  const flipBtn = document.getElementById('flipBtn');
  const toggleStreamBtn = document.getElementById('toggleStreamBtn');
  const copyCodeBtn = document.getElementById('copyCodeBtn');
  const copyLinkBtn = document.getElementById('copyLinkBtn');
  const newCodeBtn = document.getElementById('newCodeBtn');

  // Runtime state
  let localStream = null;
  let facingMode = 'environment'; // Rear camera by default for CCTV placement
  let cameraActive = false;
  let manualStop = false;
  let isSwitchingCamera = false;
  let wakeLock = null;
  let batteryInfo = null; // { supported, levelPct, charging, low }
  let cameraMicEnabled = true;
  let cameraSpeakerEnabled = true;
  let nightBoostEnabled = false;
  let activeIntercomCall = null;
  const speakingViewers = new Set();

  let pairingCode = loadOrCreatePairingCode();
  let peer = null;
  let reconnectAttempts = 0;
  let reconnectTimer = null;
  let manualPeerReset = false;

  // Active viewers map: viewerPeerId -> { conn, call }
  const viewers = new Map();

  // ---------- Helpers ----------

  function loadOrCreatePairingCode() {
    const saved = sessionStorage.getItem('recam_camera_code');
    if (saved && cfg.normalizeCode(saved).length === cfg.PAIRING_CODE_LENGTH) {
      return cfg.normalizeCode(saved);
    }
    const fresh = cfg.generatePairingCode();
    sessionStorage.setItem('recam_camera_code', fresh);
    return fresh;
  }

  function buildViewerUrl(code) {
    const url = new URL('viewer.html', window.location.href);
    url.searchParams.set('code', code);
    return url.toString();
  }

  function showError(message) {
    errorBanner.textContent = message;
    errorBanner.classList.remove('hidden');
  }

  function clearError() {
    errorBanner.textContent = '';
    errorBanner.classList.add('hidden');
  }

  function updateViewerCountUI() {
    const count = viewers.size;
    viewerCountChip.textContent = `${count} viewer${count === 1 ? '' : 's'}`;

    if (!cameraActive) {
      ui.setStatus(cameraStatusEl, 'idle', 'Disconnected');
      streamLabel.textContent = 'Disconnected';
      return;
    }

    if (count > 0) {
      ui.setStatus(cameraStatusEl, 'streaming', 'Live');
      streamLabel.textContent = 'Live';
    } else if (peer && peer.open) {
      ui.setStatus(cameraStatusEl, 'waiting', 'Waiting for Viewer');
      streamLabel.textContent = 'Ready';
    } else {
      ui.setStatus(cameraStatusEl, 'connecting', 'Connecting...');
      streamLabel.textContent = 'Connecting...';
    }
  }

  // ---------- QR Code & Pairing Code UI ----------

  function renderPairingUI() {
    pairingCodeEl.textContent = cfg.formatCode(pairingCode);
    const viewerUrl = buildViewerUrl(pairingCode);

    qrBox.innerHTML = '';
    if (typeof window.QRCode === 'function') {
      new window.QRCode(qrBox, {
        text: viewerUrl,
        width: 152,
        height: 152,
        colorDark: '#0f172a',
        colorLight: '#ffffff',
        correctLevel: window.QRCode.CorrectLevel.M
      });
    } else {
      qrBox.textContent = 'QR unavailable offline. Use the pairing code.';
    }
  }

  // ---------- Phone Health Guard (Battery Status API) ----------

  function broadcastBatteryStatus(targetConn = null) {
    if (!batteryInfo) return;
    const payload = { type: 'camera-battery', ...batteryInfo };
    if (targetConn && targetConn.open) {
      try { targetConn.send(payload); } catch (_) {}
      return;
    }
    viewers.forEach(({ conn }) => {
      if (!conn || !conn.open) return;
      try { conn.send(payload); } catch (_) {}
    });
  }

  function updateBatteryUI(battery) {
    const levelPct = Math.round((battery.level || 0) * 100);
    const charging = Boolean(battery.charging);
    const low = levelPct < 20 && !charging;
    batteryInfo = { supported: true, levelPct, charging, low };

    if (batteryStatusEl) {
      batteryStatusEl.textContent = charging
        ? `${levelPct}% (Charging)`
        : low
          ? `${levelPct}% (Low!)`
          : `${levelPct}% (Battery)`;
    }

    if (batteryBanner) {
      if (low) {
        batteryBanner.textContent = `Low battery (${levelPct}%) — plug this camera phone into a charger so the stream stays online.`;
        batteryBanner.classList.remove('hidden');
      } else {
        batteryBanner.classList.add('hidden');
      }
    }

    broadcastBatteryStatus();
  }

  async function initBatteryGuard() {
    if (!('getBattery' in navigator) || typeof navigator.getBattery !== 'function') {
      batteryInfo = { supported: false, levelPct: null, charging: null, low: false };
      if (batteryStatusEl) {
        batteryStatusEl.textContent = 'Battery API unavailable on this browser';
      }
      return;
    }

    try {
      const battery = await navigator.getBattery();
      updateBatteryUI(battery);
      battery.addEventListener('levelchange', () => updateBatteryUI(battery));
      battery.addEventListener('chargingchange', () => updateBatteryUI(battery));
    } catch (_) {
      batteryInfo = { supported: false, levelPct: null, charging: null, low: false };
      if (batteryStatusEl) {
        batteryStatusEl.textContent = 'Battery API unavailable on this browser';
      }
    }
  }

  // ---------- Screen Wake Lock API ----------

  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) {
      wakeLockStatusEl.textContent = 'Not supported';
      return;
    }
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLockStatusEl.textContent = 'Active';

      wakeLock.addEventListener('release', () => {
        if (cameraActive && document.visibilityState === 'visible') {
          wakeLockStatusEl.textContent = 'Released';
        }
      });
    } catch (_) {
      // Some browsers deny Wake Lock in battery-saver mode or hidden tabs.
      wakeLockStatusEl.textContent = 'Unavailable';
    }
  }

  function releaseWakeLock() {
    if (wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    }
    wakeLockStatusEl.textContent = 'Off';
  }

  // Browsers automatically release wake lock when the tab is backgrounded,
  // so re-acquire it when the user switches back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && cameraActive && !wakeLock) {
      requestWakeLock();
    }
  });

  // ---------- Camera Capture ----------

  async function acquireMediaStream(desiredFacing) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('getUserMedia is not supported in this browser.');
    }

    const videoConstraints = {
      facingMode: { ideal: desiredFacing },
      width: { ideal: 1280 },
      height: { ideal: 720 }
    };

    try {
      // Try video + audio first (audio is muted locally on the camera page).
      return await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: true
      });
    } catch (err) {
      // If user denied camera permission itself, stop immediately and report it.
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
        throw err;
      }

      // Otherwise gracefully fall back to video-only (e.g., no microphone attached).
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false
        });
      } catch (videoErr) {
        if (videoErr?.name === 'OverconstrainedError') {
          return await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false
          });
        }
        throw videoErr;
      }
    }
  }

  function attachTrackEndedHandlers(stream) {
    stream.getVideoTracks().forEach((track) => {
      track.addEventListener('ended', () => {
        if (cameraActive && !manualStop && localStream === stream) {
          ui.showToast('Camera feed interrupted — restarting...', 'info');
          startCamera();
        }
      });
    });
  }

  function updateCameraAudioButtons() {
    const hasMic = Boolean(localStream && localStream.getAudioTracks().length > 0);
    if (cameraMicBtn) {
      cameraMicBtn.disabled = !hasMic;
      if (!hasMic) {
        cameraMicBtn.textContent = '🎤 No Mic';
        cameraMicBtn.className = 'btn btn-secondary';
      } else {
        cameraMicBtn.textContent = cameraMicEnabled ? '🎤 Mic: ON' : '🔇 Mic: OFF';
        cameraMicBtn.className = cameraMicEnabled ? 'btn btn-active' : 'btn btn-secondary';
      }
    }
    if (cameraSpeakerBtn) {
      cameraSpeakerBtn.textContent = cameraSpeakerEnabled ? '🔊 Speaker: ON' : '🔇 Speaker: OFF';
      cameraSpeakerBtn.className = cameraSpeakerEnabled ? 'btn btn-active' : 'btn btn-secondary';
    }
    if (viewerAudio) {
      viewerAudio.muted = !cameraSpeakerEnabled;
    }
  }

  function unlockViewerAudio() {
    if (!viewerAudio) return;
    viewerAudio.muted = !cameraSpeakerEnabled;
    if (viewerAudio.srcObject) {
      viewerAudio.play().catch(() => {});
    }
  }

  function updateOwnerSpeakingUI() {
    const speaking = speakingViewers.size > 0;
    if (ownerSpeakingBadge) {
      ownerSpeakingBadge.classList.toggle('hidden', !speaking);
    }
  }

  function stopIntercomAudio(viewerId = null) {
    if (viewerId) {
      speakingViewers.delete(viewerId);
    } else {
      speakingViewers.clear();
    }
    if (activeIntercomCall && (!viewerId || activeIntercomCall.peer === viewerId)) {
      try { activeIntercomCall.close(); } catch (_) {}
      activeIntercomCall = null;
      if (viewerAudio) viewerAudio.srcObject = null;
    }
    updateOwnerSpeakingUI();
  }

  function notifyViewersCameraState(stream) {
    const hasAudio = stream.getAudioTracks().length > 0 && cameraMicEnabled;
    viewers.forEach(({ conn }) => {
      if (!conn || !conn.open) return;
      try {
        conn.send({ type: 'camera-ready', facingMode, hasAudio });
      } catch (_) {}
    });
  }

  async function startCamera({ isFlip = false, fallbackFacing = facingMode } = {}) {
    clearError();
    manualStop = false;
    if (!isFlip) {
      ui.setStatus(cameraStatusEl, 'connecting', 'Connecting...');
    }

    try {
      const stream = await acquireMediaStream(facingMode);

      // Stop old tracks if restarting or switching lenses.
      if (localStream) {
        localStream.getTracks().forEach((track) => track.stop());
      }

      localStream = stream;
      cameraActive = true;
      attachTrackEndedHandlers(stream);
      localVideo.srcObject = stream;
      localVideo.classList.toggle('mirrored', facingMode === 'user');
      videoPlaceholder.classList.add('hidden');

      const hasAudio = stream.getAudioTracks().length > 0;
      stream.getAudioTracks().forEach((track) => {
        track.enabled = cameraMicEnabled;
      });
      audioStatusEl.textContent = hasAudio
        ? (cameraMicEnabled ? 'On (muted here)' : 'Mic muted')
        : 'Video only';
      updateCameraAudioButtons();
      toggleStreamBtn.textContent = '⏹ Stop Camera';
      toggleStreamBtn.className = 'btn btn-danger';

      await localVideo.play().catch(() => {});
      await requestWakeLock();

      // Replace tracks for any viewer already connected (seamless camera flip!).
      replaceTracksForActiveViewers(stream);
      notifyViewersCameraState(stream);

      // Call any viewer that paired while the camera was still initializing.
      if (peer && !peer.destroyed) {
        viewers.forEach((entry, viewerId) => {
          if (entry.conn?.open && !entry.call) {
            callViewer(viewerId);
          }
        });
      }

      // Initialize PeerJS host if not already running.
      if (!peer || peer.destroyed) {
        initPeer();
      } else {
        updateViewerCountUI();
      }
    } catch (err) {
      // If flipping failed on a single-camera device, keep the active stream alive.
      if (isFlip && localStream && cameraActive) {
        facingMode = fallbackFacing;
        ui.showToast('Could not switch camera — keeping current lens', 'error');
        updateViewerCountUI();
        return;
      }

      cameraActive = false;
      audioStatusEl.textContent = 'Unavailable';
      ui.setStatus(cameraStatusEl, 'error', 'Camera Error');
      showError(ui.formatMediaError(err));
      videoPlaceholder.classList.remove('hidden');
      videoPlaceholder.innerHTML =
        '<div class="icon" aria-hidden="true">⚠️</div><div>Camera blocked or unavailable</div>';
      toggleStreamBtn.textContent = '▶️ Retry Camera';
      toggleStreamBtn.className = 'btn btn-primary';
    } finally {
      isSwitchingCamera = false;
    }
  }

  function stopCamera() {
    manualStop = true;
    cameraActive = false;
    if (localStream) {
      localStream.getTracks().forEach((track) => track.stop());
      localStream = null;
    }
    localVideo.srcObject = null;
    videoPlaceholder.classList.remove('hidden');
    videoPlaceholder.innerHTML =
      '<div class="icon" aria-hidden="true">⏸️</div><div>Camera disconnected</div>';
    releaseWakeLock();

    closeAllViewers();
    stopIntercomAudio();
    destroyPeer();

    audioStatusEl.textContent = 'Off';
    updateCameraAudioButtons();
    peerStatusEl.textContent = 'Disconnected';
    toggleStreamBtn.textContent = '▶️ Start Camera';
    toggleStreamBtn.className = 'btn btn-primary';
    updateViewerCountUI();
  }

  function replaceTracksForActiveViewers(stream) {
    const newVideoTrack = stream.getVideoTracks()[0] || null;
    const newAudioTrack = stream.getAudioTracks()[0] || null;

    viewers.forEach(({ call }) => {
      if (!call || !call.peerConnection) return;
      const senders = call.peerConnection.getSenders();
      senders.forEach((sender) => {
        if (sender.track?.kind === 'video' && newVideoTrack) {
          sender.replaceTrack(newVideoTrack).catch(() => {});
        }
        if (sender.track?.kind === 'audio' && newAudioTrack) {
          sender.replaceTrack(newAudioTrack).catch(() => {});
        }
      });
    });
  }

  // ---------- PeerJS WebRTC Host ----------

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function closeAllViewers() {
    viewers.forEach(({ conn, call }) => {
      try { call?.close(); } catch (_) {}
      try { conn?.close(); } catch (_) {}
    });
    viewers.clear();
    updateViewerCountUI();
  }

  function destroyPeer() {
    clearReconnectTimer();
    manualPeerReset = true;
    if (peer) {
      try { peer.destroy(); } catch (_) {}
      peer = null;
    }
    manualPeerReset = false;
  }

  function schedulePeerReconnect(reason) {
    if (!cameraActive || manualPeerReset || manualStop) return;
    if (reconnectAttempts >= cfg.MAX_RECONNECT_ATTEMPTS) {
      peerStatusEl.textContent = 'Disconnected';
      ui.setStatus(cameraStatusEl, 'error', 'Disconnected');
      showError(`${reason} Auto-reconnect stopped. Tap "New Code" or reload to retry.`);
      return;
    }

    reconnectAttempts += 1;
    const delay = Math.min(cfg.RECONNECT_DELAY_MS * reconnectAttempts, 10000);
    peerStatusEl.textContent = `Reconnecting (${reconnectAttempts}/${cfg.MAX_RECONNECT_ATTEMPTS})`;
    ui.setStatus(cameraStatusEl, 'connecting', 'Connecting...');

    clearReconnectTimer();
    reconnectTimer = setTimeout(() => {
      if (!cameraActive || manualStop) return;
      if (!navigator.onLine) {
        peerStatusEl.textContent = 'Offline — waiting';
        ui.setStatus(cameraStatusEl, 'error', 'Disconnected');
        schedulePeerReconnect('Device is offline.');
        return;
      }
      if (peer && !peer.destroyed && peer.disconnected) {
        try {
          peer.reconnect();
          return;
        } catch (_) {
          // Fall through to full re-init
        }
      }
      initPeer();
    }, delay);
  }

  function removeViewer(viewerId) {
    const entry = viewers.get(viewerId);
    if (!entry) return;
    viewers.delete(viewerId);
    stopIntercomAudio(viewerId);
    try { entry.call?.close(); } catch (_) {}
    try { entry.conn?.close(); } catch (_) {}
    updateViewerCountUI();
  }

  function callViewer(viewerId) {
    if (!peer || peer.destroyed || !localStream) return;
    const entry = viewers.get(viewerId);
    if (!entry) return;

    if (entry.call) {
      try { entry.call.close(); } catch (_) {}
    }

    // Start WebRTC media stream (camera -> viewer).
    const call = peer.call(viewerId, localStream);
    if (!call) return;
    entry.call = call;

    call.on('close', () => {
      if (viewers.get(viewerId)?.call === call) removeViewer(viewerId);
    });
    call.on('error', () => {
      if (viewers.get(viewerId)?.call === call) removeViewer(viewerId);
    });

    // Clean up phantom viewers when a mobile browser drops without a close frame.
    if (call.peerConnection) {
      call.peerConnection.addEventListener('iceconnectionstatechange', () => {
        const iceState = call.peerConnection.iceConnectionState;
        if ((iceState === 'failed' || iceState === 'closed') && viewers.get(viewerId)?.call === call) {
          removeViewer(viewerId);
        }
      });
    }

    ui.setStatus(cameraStatusEl, 'streaming', 'Live');
    ui.showToast('Viewer connected — Live', 'success');
    updateViewerCountUI();
  }

  function initPeer() {
    if (typeof window.Peer !== 'function') {
      showError('PeerJS failed to load. Check your internet connection and reload.');
      ui.setStatus(cameraStatusEl, 'error', 'Disconnected');
      peerStatusEl.textContent = 'PeerJS missing';
      return;
    }

    destroyPeer();
    const myPeerId = cfg.cameraPeerId(pairingCode);
    peerStatusEl.textContent = 'Connecting...';
    ui.setStatus(cameraStatusEl, 'connecting', 'Connecting...');

    peer = new window.Peer(myPeerId, cfg.PEER_OPTIONS);

    peer.on('open', () => {
      reconnectAttempts = 0;
      clearError();
      peerStatusEl.textContent = 'Online';
      updateViewerCountUI();
    });

    // When a viewer opens a data connection, the camera calls back with live video.
    // This way, the viewer NEVER needs to grant camera permission!
    peer.on('connection', (conn) => {
      const viewerId = conn.peer;

      // Replace stale entry if the same viewer reconnects.
      if (viewers.has(viewerId)) {
        removeViewer(viewerId);
      }

      const entry = { conn, call: null };
      viewers.set(viewerId, entry);

      conn.on('open', () => {
        if (!localStream) return;

        try {
          conn.send({
            type: 'camera-ready',
            facingMode,
            hasAudio: localStream.getAudioTracks().length > 0 && cameraMicEnabled
          });
        } catch (_) {}

        broadcastBatteryStatus(conn);
        callViewer(viewerId);
      });

      conn.on('data', (msg) => {
        if (msg?.type === 'intercom-state') {
          if (msg.active) {
            speakingViewers.add(viewerId);
          } else {
            speakingViewers.delete(viewerId);
          }
          updateOwnerSpeakingUI();
        }
      });

      conn.on('close', () => {
        if (viewers.get(viewerId)?.conn === conn) removeViewer(viewerId);
      });
      conn.on('error', () => {
        if (viewers.get(viewerId)?.conn === conn) removeViewer(viewerId);
      });
    });

    // Dedicated incoming talk-back intercom call from Viewer (separate from video stream).
    peer.on('call', (incomingCall) => {
      const meta = incomingCall?.metadata || {};
      if (meta.type !== 'intercom') {
        try { incomingCall.close(); } catch (_) {}
        return;
      }

      const viewerId = incomingCall.peer;
      if (activeIntercomCall && activeIntercomCall !== incomingCall) {
        try { activeIntercomCall.close(); } catch (_) {}
      }

      activeIntercomCall = incomingCall;
      incomingCall.answer();

      incomingCall.on('stream', (remoteAudioStream) => {
        if (activeIntercomCall !== incomingCall) return;
        speakingViewers.add(viewerId);
        updateOwnerSpeakingUI();
        if (viewerAudio) {
          viewerAudio.srcObject = remoteAudioStream;
          viewerAudio.muted = !cameraSpeakerEnabled;
          viewerAudio.play().catch(() => {
            ui.showToast('Tap Speaker to hear owner intercom audio', 'info');
          });
        }
      });

      incomingCall.on('close', () => {
        if (activeIntercomCall === incomingCall) stopIntercomAudio(viewerId);
      });
      incomingCall.on('error', () => {
        if (activeIntercomCall === incomingCall) stopIntercomAudio(viewerId);
      });
      if (incomingCall.peerConnection) {
        incomingCall.peerConnection.addEventListener('iceconnectionstatechange', () => {
          const iceState = incomingCall.peerConnection.iceConnectionState;
          if ((iceState === 'failed' || iceState === 'closed') && activeIntercomCall === incomingCall) {
            stopIntercomAudio(viewerId);
          }
        });
      }
    });

    peer.on('disconnected', () => {
      if (manualPeerReset || manualStop || !cameraActive) return;
      peerStatusEl.textContent = 'Disconnected';
      schedulePeerReconnect('Lost connection to signaling server.');
    });

    peer.on('close', () => {
      if (manualPeerReset || manualStop || !cameraActive) return;
      peerStatusEl.textContent = 'Disconnected';
      schedulePeerReconnect('Peer connection closed.');
    });

    peer.on('error', (err) => {
      const type = err?.type || '';

      if (type === 'unavailable-id') {
        // Rare collision on public PeerJS cloud: pick a new code and retry automatically.
        pairingCode = cfg.generatePairingCode();
        sessionStorage.setItem('recam_camera_code', pairingCode);
        renderPairingUI();
        ui.showToast('Code was in use — generated a new one', 'info');
        initPeer();
        return;
      }

      if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed') {
        schedulePeerReconnect('Temporary network issue.');
        return;
      }

      console.error('PeerJS camera error:', err);
      showError(`Connection error: ${err?.message || type || 'Unknown error'}`);
      peerStatusEl.textContent = 'Error';
    });
  }

  // ---------- Event Listeners ----------

  if (cameraMicBtn) {
    cameraMicBtn.addEventListener('click', () => {
      unlockViewerAudio();
      if (!localStream || localStream.getAudioTracks().length === 0) return;
      cameraMicEnabled = !cameraMicEnabled;
      localStream.getAudioTracks().forEach((track) => {
        track.enabled = cameraMicEnabled;
      });
      audioStatusEl.textContent = cameraMicEnabled ? 'On (muted here)' : 'Mic muted';
      updateCameraAudioButtons();
      notifyViewersCameraState(localStream);
      ui.showToast(cameraMicEnabled ? 'Camera mic ON' : 'Camera mic muted', 'info');
    });
  }

  if (cameraSpeakerBtn) {
    cameraSpeakerBtn.addEventListener('click', () => {
      cameraSpeakerEnabled = !cameraSpeakerEnabled;
      updateCameraAudioButtons();
      unlockViewerAudio();
      ui.showToast(cameraSpeakerEnabled ? 'Camera speaker ON' : 'Camera speaker muted', 'info');
    });
  }

  function updateCameraNightBoostUI() {
    if (localVideo) {
      localVideo.classList.toggle('night-boost', nightBoostEnabled);
    }
    if (cameraNightBoostBtn) {
      cameraNightBoostBtn.textContent = nightBoostEnabled ? '☀️ Night: ON' : '🌙 Night: OFF';
      cameraNightBoostBtn.className = nightBoostEnabled ? 'btn btn-night-active' : 'btn btn-secondary';
    }
  }

  if (cameraNightBoostBtn) {
    cameraNightBoostBtn.addEventListener('click', () => {
      nightBoostEnabled = !nightBoostEnabled;
      updateCameraNightBoostUI();
      ui.showToast(nightBoostEnabled ? 'Night Boost ON (low-light preview)' : 'Night Boost OFF', 'info');
    });
  }

  flipBtn.addEventListener('click', () => {
    if (isSwitchingCamera) return;
    const prevFacing = facingMode;
    facingMode = prevFacing === 'environment' ? 'user' : 'environment';
    if (cameraActive) {
      isSwitchingCamera = true;
      startCamera({ isFlip: true, fallbackFacing: prevFacing });
    }
  });

  toggleStreamBtn.addEventListener('click', () => {
    if (cameraActive) {
      stopCamera();
    } else {
      startCamera();
    }
  });

  copyCodeBtn.addEventListener('click', async () => {
    const ok = await ui.copyText(pairingCode);
    ui.showToast(ok ? `Copied code: ${pairingCode}` : 'Could not copy code', ok ? 'success' : 'error');
  });

  copyLinkBtn.addEventListener('click', async () => {
    const ok = await ui.copyText(buildViewerUrl(pairingCode));
    ui.showToast(ok ? 'Viewer pairing link copied!' : 'Could not copy link', ok ? 'success' : 'error');
  });

  newCodeBtn.addEventListener('click', () => {
    pairingCode = cfg.generatePairingCode();
    sessionStorage.setItem('recam_camera_code', pairingCode);
    reconnectAttempts = 0;
    closeAllViewers();
    renderPairingUI();
    ui.showToast(`New code: ${cfg.formatCode(pairingCode)}`, 'info');
    if (cameraActive) {
      initPeer();
    }
  });

  // Recover promptly when a phone switches networks or comes back online.
  window.addEventListener('online', () => {
    if (!cameraActive || manualStop) return;
    reconnectAttempts = 0;
    clearReconnectTimer();
    if (!peer || peer.destroyed) {
      initPeer();
    } else if (peer.disconnected) {
      try {
        peer.reconnect();
      } catch (_) {
        initPeer();
      }
    }
  });

  window.addEventListener('offline', () => {
    if (!cameraActive || manualStop) return;
    peerStatusEl.textContent = 'Offline';
    ui.setStatus(cameraStatusEl, 'error', 'Disconnected');
  });

  // Cleanly release hardware & signaling socket when closing tab.
  window.addEventListener('beforeunload', () => {
    manualStop = true;
    cameraActive = false;
    stopIntercomAudio();
    releaseWakeLock();
    if (localStream) {
      localStream.getTracks().forEach((track) => track.stop());
    }
    destroyPeer();
  });

  // ---------- Boot ----------

  if (ui.isInsecureWarningNeeded()) {
    insecureBanner.classList.remove('hidden');
  }

  updateCameraAudioButtons();
  renderPairingUI();
  initBatteryGuard();
  startCamera();
})();
