(function initEnhancivityExploreTabUtils(rootFactory) {
  const root = typeof globalThis !== 'undefined'
    ? globalThis
    : (typeof self !== 'undefined' ? self : this);
  const api = rootFactory();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  root.EnhancivityExploreTabUtils = api;
})(function buildEnhancivityExploreTabUtils() {
  'use strict';

  function toPositiveInteger(value) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }

  function resolveTrackedExploreTabId(currentTabId, actionResult = {}) {
    return toPositiveInteger(actionResult?.newTabId) ||
      toPositiveInteger(actionResult?.tabId) ||
      toPositiveInteger(currentTabId) ||
      null;
  }

  return {
    resolveTrackedExploreTabId,
  };
});
