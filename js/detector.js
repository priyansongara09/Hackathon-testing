/**
 * ReCam Face Detection & Recognition Module (Phases 2 & 3)
 *
 * Uses face-api.js with local model weights from /models:
 * - tinyFaceDetector      (fast bounding boxes, battery-friendly)
 * - faceLandmark68Net     (68-point facial alignment for accurate embeddings)
 * - faceRecognitionNet    (128-number face descriptor for known vs unknown matching)
 *
 * Runs ~once per second on the live video and maps boxes accurately over
 * videos styled with CSS `object-fit: cover`.
 */

window.RECAM_DETECTOR = (() => {
  const cfg = window.RECAM_CONFIG;

  let modelsLoaded = false;
  let modelsPromise = null;
  let loopTimerId = null;
  let runGeneration = 0;
  let isDetecting = false;
  let enabled = true;
  let nightBoostEnabled = false;
  let detectIntervalMs = Number(cfg.DETECT_INTERVAL_MS) || 1000;
  const NIGHT_BOOST_FILTER = 'brightness(1.45) contrast(1.2)';
  let frameCanvas = null; // Reused offscreen canvas to reduce WebGL memory pressure on old phones

  let activeVideo = null;
  let activeCanvas = null;
  let activeCallbacks = {};
  let allowList = [];
  let distanceThreshold = cfg.DEFAULT_DISTANCE_THRESHOLD;

  /**
   * Load all required face-api.js models from the local /models folder.
   * Safe to call multiple times — caches the in-flight/resolved promise.
   */
  async function loadModels(modelUrl = cfg.MODELS_URL) {
    if (modelsLoaded) return true;
    if (modelsPromise) return modelsPromise;

    if (typeof window.faceapi === 'undefined') {
      throw new Error('face-api.js failed to load. Check your internet connection and reload.');
    }

    const baseUri = String(modelUrl || './models').replace(/\/+$/, '');
    modelsPromise = (async () => {
      await Promise.all([
        window.faceapi.nets.tinyFaceDetector.loadFromUri(baseUri),
        window.faceapi.nets.faceLandmark68Net.loadFromUri(baseUri),
        window.faceapi.nets.faceRecognitionNet.loadFromUri(baseUri)
      ]);
      modelsLoaded = true;
      return true;
    })();

    try {
      return await modelsPromise;
    } catch (err) {
      modelsPromise = null;
      throw err;
    }
  }

  /**
   * Update the in-memory allow list used for live matching.
   * @param {Array<{id:string, name:string, descriptors:number[][]}>} people
   */
  function setAllowList(people) {
    allowList = Array.isArray(people) ? people : [];
  }

  /**
   * Update the Euclidean distance threshold (lower = stricter match).
   */
  function setThreshold(value) {
    const num = Number(value);
    if (!Number.isNaN(num) && num >= 0.2 && num <= 1.0) {
      distanceThreshold = num;
    }
  }

  /**
   * Compare a 128-d descriptor against all saved people in the allow list,
   * and check whether the matched person is allowed at `nowDate` (local time).
   */
  function matchDescriptor(
    descriptor,
    people = allowList,
    threshold = distanceThreshold,
    nowDate = new Date()
  ) {
    if (!descriptor || !people || people.length === 0) {
      return {
        isKnown: false,
        isAllowedNow: false,
        status: 'unknown',
        name: 'UNKNOWN',
        distance: Infinity,
        personId: null
      };
    }

    let bestDistance = Infinity;
    let bestPerson = null;

    for (const person of people) {
      const savedList = person.descriptors || [];
      for (const saved of savedList) {
        if (!saved || saved.length !== descriptor.length) continue;
        // Compute Euclidean distance directly so it also works cleanly in unit tests.
        let sum = 0;
        for (let i = 0; i < descriptor.length; i++) {
          const diff = descriptor[i] - saved[i];
          sum += diff * diff;
        }
        const dist = Math.sqrt(sum);
        if (dist < bestDistance) {
          bestDistance = dist;
          bestPerson = person;
        }
      }
    }

    if (bestPerson && bestDistance <= threshold) {
      const isAllowedNow =
        typeof cfg.isPersonAllowedAt === 'function'
          ? cfg.isPersonAllowedAt(bestPerson, nowDate)
          : true;

      return {
        isKnown: true,
        isAllowedNow,
        status: isAllowedNow ? 'allowed' : 'outside_hours',
        name: bestPerson.name,
        distance: bestDistance,
        personId: bestPerson.id,
        allowedFrom: bestPerson.allowedFrom || '',
        allowedUntil: bestPerson.allowedUntil || ''
      };
    }

    return {
      isKnown: false,
      isAllowedNow: false,
      status: 'unknown',
      name: 'UNKNOWN',
      distance: bestDistance,
      personId: null
    };
  }

  /**
   * Resize a photo onto an offscreen canvas (max 640px) so enrollment runs
   * quickly and reliably even for huge smartphone camera photos.
   */
  function downscaleImageToCanvas(imgEl, maxDim = 640) {
    const srcW = imgEl.naturalWidth || imgEl.width;
    const srcH = imgEl.naturalHeight || imgEl.height;
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(imgEl, 0, 0, width, height);
    return canvas;
  }

  /**
   * Create a small square JPEG thumbnail cropped around a detected face box.
   */
  function createFaceThumbnail(sourceCanvas, box, size = 96) {
    const pad = Math.max(box.width, box.height) * 0.25;
    const sx = Math.max(0, box.x - pad);
    const sy = Math.max(0, box.y - pad);
    const sw = Math.min(sourceCanvas.width - sx, box.width + pad * 2);
    const sh = Math.min(sourceCanvas.height - sy, box.height + pad * 2);

    const thumb = document.createElement('canvas');
    thumb.width = size;
    thumb.height = size;
    const ctx = thumb.getContext('2d');
    ctx.drawImage(sourceCanvas, sx, sy, Math.max(1, sw), Math.max(1, sh), 0, 0, size, size);
    return thumb.toDataURL('image/jpeg', 0.72);
  }

  /**
   * Extract a single 128-d face descriptor and thumbnail from an uploaded photo.
   */
  async function extractFaceFromImage(imgEl) {
    await loadModels();

    const canvas = downscaleImageToCanvas(imgEl, 640);
    const options = new window.faceapi.TinyFaceDetectorOptions({
      inputSize: cfg.ENROLL_INPUT_SIZE,
      scoreThreshold: cfg.ENROLL_SCORE_THRESHOLD
    });

    const result = await window.faceapi
      .detectSingleFace(canvas, options)
      .withFaceLandmarks()
      .withFaceDescriptor();

    if (!result || !result.descriptor || result.descriptor.length !== 128) {
      throw new Error('No clear face found in photo. Try a well-lit front-facing photo.');
    }

    return {
      descriptor: Array.from(result.descriptor),
      thumbnail: createFaceThumbnail(canvas, result.detection.box, 96),
      score: result.detection.score
    };
  }

  /**
   * Map a bounding box from raw video coordinates (videoWidth x videoHeight)
   * into rendered canvas CSS pixels, accounting for CSS `object-fit: cover`.
   */
  function mapBoxToCover(box, videoW, videoH, displayW, displayH) {
    const scale = Math.max(displayW / videoW, displayH / videoH);
    const renderedW = videoW * scale;
    const renderedH = videoH * scale;
    const offsetX = (renderedW - displayW) / 2;
    const offsetY = (renderedH - displayH) / 2;

    return {
      x: box.x * scale - offsetX,
      y: box.y * scale - offsetY,
      width: box.width * scale,
      height: box.height * scale
    };
  }

  /**
   * Resize the overlay canvas to match its CSS box at native device pixel ratio.
   */
  function syncCanvasSize(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, displayW: rect.width, displayH: rect.height };
  }

  /**
   * Clear all drawn boxes from the overlay canvas.
   */
  function clearOverlay(canvas = activeCanvas) {
    if (!canvas) return;
    const { ctx, displayW, displayH } = syncCanvasSize(canvas);
    ctx.clearRect(0, 0, displayW, displayH);
  }

  /**
   * Draw color-coded bounding boxes:
   * - Green with person's name for allowed known faces
   * - Amber/red warning box with Name ("OUTSIDE HOURS") for outside-window known faces
   * - Red "UNKNOWN" for unrecognized faces
   */
  function drawRecognitions(canvas, results, videoW, videoH) {
    const { ctx, displayW, displayH } = syncCanvasSize(canvas);
    ctx.clearRect(0, 0, displayW, displayH);

    if (!results || results.length === 0) return;

    results.forEach((item) => {
      const rect = mapBoxToCover(item.box, videoW, videoH, displayW, displayH);
      const { x, y, width, height } = rect;

      const isOutsideHours = item.isKnown && item.isAllowedNow === false;
      const strokeMain = isOutsideHours ? '#f59e0b' : item.isKnown ? '#10b981' : '#ef4444';
      const fillTint = isOutsideHours
        ? 'rgba(245, 158, 11, 0.16)'
        : item.isKnown
          ? 'rgba(16, 185, 129, 0.14)'
          : 'rgba(239, 68, 68, 0.14)';
      const strokeSoft = isOutsideHours
        ? 'rgba(239, 68, 68, 0.85)'
        : item.isKnown
          ? 'rgba(16, 185, 129, 0.78)'
          : 'rgba(239, 68, 68, 0.85)';
      const textColor = isOutsideHours ? '#fef3c7' : item.isKnown ? '#d1fae5' : '#fee2e2';

      const distSuffix = Number.isFinite(item.distance) ? ` (${item.distance.toFixed(2)})` : '';
      const label = isOutsideHours
        ? `${item.name} — OUTSIDE HOURS`
        : item.isKnown
          ? `${item.name}${distSuffix}`
          : 'UNKNOWN';

      ctx.save();
      ctx.fillStyle = fillTint;
      ctx.strokeStyle = strokeSoft;
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, width, height, 8);
      } else {
        ctx.rect(x, y, width, height);
      }
      ctx.fill();
      ctx.stroke();

      // Corner brackets for a sharp smart-CCTV look
      const corner = Math.min(18, width * 0.25, height * 0.25);
      ctx.strokeStyle = strokeMain;
      ctx.lineWidth = 3.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x, y + corner); ctx.lineTo(x, y); ctx.lineTo(x + corner, y);
      ctx.moveTo(x + width - corner, y); ctx.lineTo(x + width, y); ctx.lineTo(x + width, y + corner);
      ctx.moveTo(x, y + height - corner); ctx.lineTo(x, y + height); ctx.lineTo(x + corner, y + height);
      ctx.moveTo(x + width - corner, y + height); ctx.lineTo(x + width, y + height); ctx.lineTo(x + width, y + height - corner);
      ctx.stroke();

      // Label pill above the box (or inside top if close to upper edge)
      ctx.font = '700 13px system-ui, -apple-system, sans-serif';
      const padX = 8;
      const pillH = 24;
      const pillW = ctx.measureText(label).width + padX * 2;
      const pillX = Math.max(4, Math.min(x, displayW - pillW - 4));
      const pillY = y >= pillH + 6 ? y - pillH - 5 : Math.max(4, y + 6);

      ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(pillX, pillY, pillW, pillH, 6);
      } else {
        ctx.rect(pillX, pillY, pillW, pillH);
      }
      ctx.fill();
      ctx.strokeStyle = strokeMain;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = textColor;
      ctx.textBaseline = 'middle';
      ctx.fillText(label, pillX + padX, pillY + pillH / 2 + 0.5);
      ctx.restore();
    });
  }

  /**
   * Copy the current video frame into a reusable downscaled canvas so old
   * phones do not stall uploading full 1080p textures to WebGL every tick.
   */
  function captureVideoFrame(videoEl, maxDim = 480) {
    const srcW = videoEl.videoWidth;
    const srcH = videoEl.videoHeight;
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    if (!frameCanvas) {
      frameCanvas = document.createElement('canvas');
    }
    if (frameCanvas.width !== width || frameCanvas.height !== height) {
      frameCanvas.width = width;
      frameCanvas.height = height;
    }

    const ctx = frameCanvas.getContext('2d');
    // Feed boosted brightness/contrast pixels into face-api.js when Night Boost is enabled.
    if ('filter' in ctx) {
      ctx.filter = nightBoostEnabled ? NIGHT_BOOST_FILTER : 'none';
    }
    ctx.drawImage(videoEl, 0, 0, width, height);
    if ('filter' in ctx) {
      ctx.filter = 'none';
    }
    return {
      canvas: frameCanvas,
      scaleX: srcW / width,
      scaleY: srcH / height
    };
  }

  /**
   * Run a single detection + recognition pass against the live video element.
   */
  async function detectOnce(myRunId = runGeneration) {
    if (!enabled || !modelsLoaded || isDetecting || !activeVideo || !activeCanvas) return 0;
    if (!activeVideo.srcObject || activeVideo.paused || activeVideo.ended || activeVideo.readyState < 2) {
      return 0;
    }
    if (!activeVideo.videoWidth || !activeVideo.videoHeight) return 0;

    isDetecting = true;
    const startedAt = performance.now();
    try {
      const { canvas: inputCanvas, scaleX, scaleY } = captureVideoFrame(activeVideo, 480);
      const options = new window.faceapi.TinyFaceDetectorOptions({
        inputSize: cfg.DETECTOR_INPUT_SIZE,
        scoreThreshold: cfg.DETECTOR_SCORE_THRESHOLD
      });

      const raw = await window.faceapi
        .detectAllFaces(inputCanvas, options)
        .withFaceLandmarks()
        .withFaceDescriptors();

      if (myRunId !== runGeneration || !enabled || !activeCanvas || !activeVideo || !activeVideo.srcObject) {
        return 0;
      }

      const nowDate = new Date();
      const results = raw.map((entry) => {
        const b = entry.detection.box;
        const match = matchDescriptor(entry.descriptor, allowList, distanceThreshold, nowDate);
        return {
          box: {
            x: b.x * scaleX,
            y: b.y * scaleY,
            width: b.width * scaleX,
            height: b.height * scaleY
          },
          score: entry.detection.score,
          isKnown: match.isKnown,
          isAllowedNow: match.isAllowedNow,
          status: match.status,
          name: match.name,
          distance: match.distance,
          personId: match.personId,
          allowedFrom: match.allowedFrom || '',
          allowedUntil: match.allowedUntil || ''
        };
      });

      drawRecognitions(activeCanvas, results, activeVideo.videoWidth, activeVideo.videoHeight);

      if (typeof activeCallbacks.onResult === 'function') {
        activeCallbacks.onResult(results);
      }
    } catch (err) {
      if (myRunId === runGeneration) {
        console.error('Face detection error:', err);
        if (typeof activeCallbacks.onError === 'function') {
          activeCallbacks.onError(err);
        }
      }
    } finally {
      isDetecting = false;
    }
    return performance.now() - startedAt;
  }

  function scheduleNextTick(myRunId, lastDurationMs = 0) {
    if (myRunId !== runGeneration || !enabled || !activeVideo || !activeCanvas) return;
    // Give slow mobile CPUs breathing room between inference runs so UI never freezes.
    const delay = Math.max(detectIntervalMs, Math.min(3500, Math.round(lastDurationMs * 0.6)));
    loopTimerId = setTimeout(async () => {
      loopTimerId = null;
      if (myRunId !== runGeneration || !enabled) return;
      const elapsed = await detectOnce(myRunId);
      scheduleNextTick(myRunId, elapsed);
    }, delay);
  }

  /**
   * Start periodic face detection & recognition on a live video element.
   */
  function start(videoEl, canvasEl, callbacks = {}) {
    stop();
    activeVideo = videoEl;
    activeCanvas = canvasEl;
    activeCallbacks = callbacks;

    if (!enabled) {
      clearOverlay(canvasEl);
      return;
    }

    const myRunId = runGeneration;
    detectOnce(myRunId).then((elapsed) => scheduleNextTick(myRunId, elapsed));
  }

  /**
   * Stop the detection loop and clear any drawn boxes.
   */
  function stop() {
    runGeneration += 1;
    if (loopTimerId) {
      clearTimeout(loopTimerId);
      loopTimerId = null;
    }
    clearOverlay(activeCanvas);
  }

  /**
   * Toggle detection on or off without interrupting the live video stream.
   */
  function setEnabled(nextEnabled) {
    enabled = Boolean(nextEnabled);
    if (!enabled) {
      stop();
    } else if (activeVideo && activeCanvas && modelsLoaded) {
      start(activeVideo, activeCanvas, activeCallbacks);
    }
  }

  /**
   * Update the face detection polling interval (ms), restarting the pending timer immediately.
   */
  function setIntervalMs(ms) {
    const num = Number(ms);
    if (!Number.isFinite(num)) return detectIntervalMs;
    detectIntervalMs = Math.min(5000, Math.max(250, Math.round(num)));
    if (loopTimerId && activeVideo && activeCanvas && enabled) {
      clearTimeout(loopTimerId);
      loopTimerId = null;
      scheduleNextTick(runGeneration, 0);
    }
    return detectIntervalMs;
  }

  /**
   * Toggle low-light Night Boost for the frame fed into face detection.
   */
  function setNightBoost(nextEnabled) {
    nightBoostEnabled = Boolean(nextEnabled);
    return nightBoostEnabled;
  }

  return {
    loadModels,
    setAllowList,
    setThreshold,
    setIntervalMs,
    getIntervalMs: () => detectIntervalMs,
    matchDescriptor,
    extractFaceFromImage,
    detectOnce,
    drawRecognitions,
    start,
    stop,
    clearOverlay,
    setEnabled,
    setNightBoost,
    isNightBoostEnabled: () => nightBoostEnabled,
    NIGHT_BOOST_FILTER,
    isLoaded: () => modelsLoaded,
    isEnabled: () => enabled,
    getThreshold: () => distanceThreshold
  };
})();
