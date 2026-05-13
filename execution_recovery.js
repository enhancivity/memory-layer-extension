(() => {
  'use strict';

  if (globalThis.EnhancivityExecutionRecovery) {
    return;
  }

  const FAILURE_TYPES = Object.freeze({
    STALE_ELEMENT: 'STALE_ELEMENT',
    MODAL_BLOCKING: 'MODAL_BLOCKING',
    ELEMENT_NOT_FOUND: 'ELEMENT_NOT_FOUND',
    NAVIGATION_CHANGED: 'NAVIGATION_CHANGED',
    EXTRACTION_MISSING: 'EXTRACTION_MISSING',
    UNKNOWN: 'UNKNOWN',
  });

  const SID_ACTION_TYPES = new Set([
    'click_element',
    'type_text',
    'read_element',
    'select_option',
    'fill_field',
    'scroll_to',
    'resolve_element',
  ]);

  function normalizeUrlForRecovery(url) {
    try {
      const parsed = new URL(String(url || ''));
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return String(url || '').split('#')[0].split('?')[0];
    }
  }

  function hasMeaningfulValue(value) {
    if (Array.isArray(value)) return value.length > 0;
    if (value && typeof value === 'object') return Object.keys(value).length > 0;
    return value != null && value !== '';
  }

  function getSnapshotTarget(snapshot, targetSid) {
    if (!snapshot || !targetSid || !Array.isArray(snapshot.semanticElements)) return null;
    return snapshot.semanticElements.find((element) => element?.sid === targetSid) || null;
  }

  function getFailureMessage(error, context = {}) {
    const actionResult = context.actionResult || {};
    if (typeof error === 'string') return error;
    if (error?.message) return error.message;
    if (typeof actionResult?.error === 'string') return actionResult.error;
    if (typeof actionResult?.observation === 'string' && /failed/i.test(actionResult.observation)) {
      return actionResult.observation;
    }
    return '';
  }

  function deriveMissingOutputs(context = {}) {
    if (Array.isArray(context.missingOutputs)) {
      return [...new Set(context.missingOutputs.filter(Boolean))];
    }

    const requiredOutputs = [...new Set((context.requiredOutputs || []).filter(Boolean))];
    if (!requiredOutputs.length) return [];

    const structuredData = context.structuredData && typeof context.structuredData === 'object'
      ? context.structuredData
      : {};

    return requiredOutputs.filter((key) => !hasMeaningfulValue(structuredData[key]));
  }

  function classifyFailure(error, snapshot, context = {}) {
    const action = context.action || {};
    const liveSnapshot = context.liveSnapshot || snapshot || null;
    const previousSnapshot = context.previousSnapshot || snapshot || null;
    const actionResult = context.actionResult || {};
    const failureMessage = getFailureMessage(error, context).toLowerCase();
    const previousTarget = getSnapshotTarget(previousSnapshot, action.target);
    const liveTarget = getSnapshotTarget(liveSnapshot, action.target);
    const targetMissing = !!action.target && SID_ACTION_TYPES.has(action.type) && !liveTarget;
    const modalOpen = !!(
      liveSnapshot?.hasOpenModal ||
      previousSnapshot?.hasOpenModal ||
      (Array.isArray(liveSnapshot?.semanticElements) && liveSnapshot.semanticElements.some((element) => element?.inModal))
    );
    const targetOutsideModal = !!action.target && !!liveTarget && !liveTarget.inModal;
    const previousUrl = normalizeUrlForRecovery(previousSnapshot?.url || context.previousUrl || '');
    const liveUrl = normalizeUrlForRecovery(liveSnapshot?.url || context.liveUrl || context.currentUrl || '');
    const groundingChanged = !!(
      context.preActionGrounding?.stale ||
      actionResult?.staleTarget ||
      (previousSnapshot?.groundingState && liveSnapshot?.groundingState && (
        previousSnapshot.groundingState.url !== liveSnapshot.groundingState.url ||
        previousSnapshot.groundingState.fingerprint !== liveSnapshot.groundingState.fingerprint ||
        previousSnapshot.groundingState.mutationEpoch !== liveSnapshot.groundingState.mutationEpoch
      ))
    );
    const navigationChanged = !!(
      context.navigationChanged ||
      (previousUrl && liveUrl && previousUrl !== liveUrl)
    );
    const missingOutputs = deriveMissingOutputs(context);

    if (groundingChanged || actionResult?.staleTarget || (targetMissing && navigationChanged)) {
      return FAILURE_TYPES.STALE_ELEMENT;
    }

    if (modalOpen && targetOutsideModal && !context.disableModalRecovery) {
      return FAILURE_TYPES.MODAL_BLOCKING;
    }

    if (missingOutputs.length > 0 && (context.allowPartialResults || hasMeaningfulValue(context.structuredData))) {
      return FAILURE_TYPES.EXTRACTION_MISSING;
    }

    if (navigationChanged && action.type !== 'navigate') {
      return FAILURE_TYPES.NAVIGATION_CHANGED;
    }

    if (targetMissing ||
        actionResult?.missingTargetSid ||
        /element not found|cannot read|cannot select|no visible editable/i.test(failureMessage)) {
      return FAILURE_TYPES.ELEMENT_NOT_FOUND;
    }

    return FAILURE_TYPES.UNKNOWN;
  }

  function recoveryEngine(failureType, action, context = {}) {
    const attempt = Number(context.attempt || 1);
    const escalationLevel = Math.min(Math.max(attempt, 1), 4);
    const missingOutputs = deriveMissingOutputs(context);
    const semanticQueries = Array.isArray(context.semanticQueries)
      ? context.semanticQueries.filter(Boolean)
      : [];

    switch (failureType) {
      case FAILURE_TYPES.STALE_ELEMENT:
        return {
          type: 'refresh_and_rebind',
          failureType,
          escalationLevel,
          takeFreshSnapshot: true,
          allowRebind: true,
          allowSemanticFallback: true,
          semanticQueries,
          description: 'Refresh the page snapshot and rebind the target using semantic matching.',
        };
      case FAILURE_TYPES.MODAL_BLOCKING:
        return {
          type: 'dismiss_modal',
          failureType,
          escalationLevel,
          takeFreshSnapshot: true,
          description: 'Dismiss the blocking modal semantically before retrying the action.',
        };
      case FAILURE_TYPES.ELEMENT_NOT_FOUND:
        return {
          type: 'semantic_fallback',
          failureType,
          escalationLevel,
          takeFreshSnapshot: true,
          allowSemanticFallback: true,
          semanticQueries,
          description: 'Find a replacement target through semantic search and retry.',
        };
      case FAILURE_TYPES.NAVIGATION_CHANGED:
        return {
          type: 'refresh_context',
          failureType,
          escalationLevel,
          takeFreshSnapshot: true,
          allowSemanticFallback: true,
          semanticQueries,
          description: 'Refresh the page context after navigation and re-evaluate the action target.',
        };
      case FAILURE_TYPES.EXTRACTION_MISSING:
        return {
          type: 'allow_partial',
          failureType,
          escalationLevel,
          missingOutputs,
          description: 'Return best-effort structured data and mark the missing outputs explicitly.',
        };
      default:
        return {
          type: 'retry',
          failureType: FAILURE_TYPES.UNKNOWN,
          escalationLevel,
          description: 'Retry the action with a more conservative recovery pass.',
        };
    }
  }

  function materializeMissingOutputs(requiredOutputs = [], structuredData = {}) {
    const normalized = structuredData && typeof structuredData === 'object' && !Array.isArray(structuredData)
      ? { ...structuredData }
      : {};
    const uniqueRequired = [...new Set((requiredOutputs || []).filter(Boolean))];
    const missingOutputs = uniqueRequired.filter((key) => !hasMeaningfulValue(normalized[key]));

    for (const key of missingOutputs) {
      if (!(key in normalized)) {
        normalized[key] = null;
      }
    }

    return {
      structuredData: normalized,
      missingOutputs,
      partial: missingOutputs.length > 0,
      hasStructuredData: Object.keys(normalized).length > 0,
    };
  }

  function shouldReturnPartialSuccess(requiredOutputs = [], structuredData = {}) {
    const result = materializeMissingOutputs(requiredOutputs, structuredData);
    return result.partial && result.hasStructuredData;
  }

  globalThis.EnhancivityExecutionRecovery = {
    FAILURE_TYPES,
    SID_ACTION_TYPES,
    classifyFailure,
    recoveryEngine,
    materializeMissingOutputs,
    shouldReturnPartialSuccess,
  };
})();
