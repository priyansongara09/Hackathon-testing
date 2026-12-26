/**
 * ReCam Shared UI Helpers (Phase 1)
 * Keeps status updates, toast messages, clipboard copy, and PWA registration
 * consistent across index.html, camera.html, and viewer.html.
 */

window.RECAM_UI = {
  /**
   * Update a status badge element.
   * @param {HTMLElement|null} el - Element with class .status-badge
   * @param {'idle'|'connecting'|'waiting'|'connected'|'streaming'|'error'} state
   * @param {string} label - Human-readable status text
   */
  setStatus(el, state, label) {
    if (!el) return;
    el.dataset.state = state;
    const textEl = el.querySelector('.status-text');
    if (textEl) {
      textEl.textContent = label;
    } else {
      el.textContent = label;
    }
  },

  /**
   * Show a brief non-blocking toast message at the bottom of the screen.
   */
  showToast(message, kind = 'info', durationMs = 2800) {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.dataset.kind = kind;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.remove();
    }, durationMs);
  },

  /**
   * Copy text to clipboard with a legacy fallback for older mobile browsers.
   */
  async copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {
      // Fall through to execCommand fallback
    }

    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (_) {
      ok = false;
    }
    area.remove();
    return ok;
  },

  /**
   * Convert common browser camera / WebRTC errors into friendly guidance.
   */
  formatMediaError(err) {
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Camera permission was denied. Allow camera access in your browser settings and tap Retry.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'No camera was found on this device.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Camera is currently being used by another app or tab. Close it and tap Retry.';
    }
    if (name === 'OverconstrainedError') {
      return 'Requested camera mode is unavailable on this device.';
    }
    if (!window.isSecureContext) {
      return 'Camera access requires HTTPS (or localhost). Open this page on Vercel HTTPS or a local server.';
    }
    return `Could not start camera: ${err?.message || 'Unknown error'}`;
  },

  /**
   * Check whether the page is opened via file:// or insecure HTTP (non-localhost),
   * where camera/WebRTC/service workers may be blocked by the browser.
   */
  isInsecureWarningNeeded() {
    if (window.location.protocol === 'file:') return true;
    if (window.isSecureContext) return false;
    const host = window.location.hostname;
    return host !== 'localhost' && host !== '127.0.0.1';
  },

  /**
   * Register the PWA service worker when supported on a secure origin.
   */
  registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (window.location.protocol === 'file:') return;
    if (!window.isSecureContext) return;

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('./sw.js', { updateViaCache: 'none' })
        .then((reg) => reg.update().catch(() => {}))
        .catch((err) => {
          console.warn('Service worker registration skipped:', err);
        });
    });
  }
};

window.RECAM_UI.registerServiceWorker();
