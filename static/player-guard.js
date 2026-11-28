/**
 * Pure playback guard & error circuit-breaker state machine.
 * Prevents the infinite auto-skip loop where audio.onerror repeatedly clicks
 * nextBtn every 500ms when streams fail or offline/bot-check occurs, and
 * guards against async loadCurrentTrack race conditions.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.IceBeatsPlayerGuard = factory();
  }
})(typeof self !== 'undefined' ? self : globalThis, function () {
  function createPlaybackGuard(maxConsecutiveErrors) {
    const maxErrors = typeof maxConsecutiveErrors === 'number' && maxConsecutiveErrors > 0
      ? maxConsecutiveErrors
      : 3;

    let requestSeq = 0;
    let consecutiveErrors = 0;
    let activeTrackId = null;

    return {
      beginTrackLoad: function (trackId, resetErrorCount) {
        requestSeq += 1;
        activeTrackId = trackId || null;
        if (resetErrorCount) {
          consecutiveErrors = 0;
        }
        return requestSeq;
      },

      isCurrentRequest: function (seq) {
        return seq === requestSeq;
      },

      markPlaySuccess: function () {
        consecutiveErrors = 0;
      },

      onStreamError: function (params) {
        const trackId = params && params.trackId ? params.trackId : null;
        const queueLength = params && typeof params.queueLength === 'number' ? params.queueLength : 0;
        const currentIndex = params && typeof params.currentIndex === 'number' ? params.currentIndex : -1;
        const currentSrc = params && typeof params.currentSrc === 'string' ? params.currentSrc : '';

        // Ignore empty or cleared audio src errors
        if (!currentSrc || currentSrc === 'about:blank') {
          return { action: 'ignore', consecutiveErrors: consecutiveErrors };
        }

        // Ignore stale error events from an already-replaced track
        if (activeTrackId && trackId && activeTrackId !== trackId) {
          return { action: 'ignore', consecutiveErrors: consecutiveErrors };
        }

        consecutiveErrors += 1;

        const effectiveLimit = Math.min(maxErrors, Math.max(1, queueLength));
        const hasNextInQueue = queueLength > 1 && currentIndex >= 0 && currentIndex < queueLength - 1;

        if (!hasNextInQueue || consecutiveErrors >= effectiveLimit) {
          return {
            action: 'halt',
            consecutiveErrors: consecutiveErrors,
            reason: hasNextInQueue ? 'max_consecutive_errors' : 'end_of_queue',
          };
        }

        return {
          action: 'skip_next',
          consecutiveErrors: consecutiveErrors,
          nextIndex: currentIndex + 1,
        };
      },

      getState: function () {
        return {
          requestSeq: requestSeq,
          consecutiveErrors: consecutiveErrors,
          activeTrackId: activeTrackId,
          maxErrors: maxErrors,
        };
      },
    };
  }

  return { createPlaybackGuard: createPlaybackGuard };
});
