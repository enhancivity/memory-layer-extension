(() => {
  'use strict';

  if (globalThis.EnhancivitySemanticBrowserInterface) {
    return;
  }

  const CANONICAL_ACTION_TYPES = Object.freeze({
    CLICK: 'click',
    FILL: 'fill',
    NAVIGATE: 'navigate',
    WAIT: 'wait',
    ASSERT: 'assert',
    SWITCH_TAB: 'switch_tab',
    READ: 'read',
    UNKNOWN: 'unknown',
  });

  const ACTION_TYPE_MAP = Object.freeze({
    click: CANONICAL_ACTION_TYPES.CLICK,
    click_element: CANONICAL_ACTION_TYPES.CLICK,
    type: CANONICAL_ACTION_TYPES.FILL,
    type_text: CANONICAL_ACTION_TYPES.FILL,
    fill_field: CANONICAL_ACTION_TYPES.FILL,
    semantic_fill: CANONICAL_ACTION_TYPES.FILL,
    navigate: CANONICAL_ACTION_TYPES.NAVIGATE,
    wait: CANONICAL_ACTION_TYPES.WAIT,
    assert: CANONICAL_ACTION_TYPES.ASSERT,
    assert_state: CANONICAL_ACTION_TYPES.ASSERT,
    switch_tab: CANONICAL_ACTION_TYPES.SWITCH_TAB,
    read: CANONICAL_ACTION_TYPES.READ,
    read_element: CANONICAL_ACTION_TYPES.READ,
  });

  function normalizeActionType(action = {}) {
    const rawType = String(action?.type || action?.action || '').trim().toLowerCase();
    return ACTION_TYPE_MAP[rawType] || CANONICAL_ACTION_TYPES.UNKNOWN;
  }

  function deriveSnapshotEpoch(snapshot = {}) {
    const url = String(snapshot?.url || 'unknown');
    const groundingState = snapshot?.groundingState || {};
    const fingerprint = String(
      groundingState?.fingerprint ||
      snapshot?.fingerprint ||
      `${Array.isArray(snapshot?.semanticElements) ? snapshot.semanticElements.length : 0}:${snapshot?.hasOpenModal ? 'modal' : 'page'}`
    );
    const mutationEpoch = Number.isFinite(Number(groundingState?.mutationEpoch))
      ? Number(groundingState.mutationEpoch)
      : 0;

    return `${url}::${fingerprint}::${mutationEpoch}`;
  }

  function inferSemanticActionType(element = {}) {
    const role = String(element?.aria?.role || element?.attrs?.role || '').toLowerCase();
    const type = String(element?.type || element?.attrs?.type || '').toLowerCase();

    if (element?.isEditable || type === 'input' || type === 'textarea') {
      return CANONICAL_ACTION_TYPES.FILL;
    }

    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') {
      return CANONICAL_ACTION_TYPES.FILL;
    }

    if (type === 'link' || role === 'link') {
      return CANONICAL_ACTION_TYPES.CLICK;
    }

    if (type === 'button' || role === 'button' || role === 'tab' || role === 'menuitem') {
      return CANONICAL_ACTION_TYPES.CLICK;
    }

    return CANONICAL_ACTION_TYPES.UNKNOWN;
  }

  function buildDialogContext(element = {}, snapshot = {}) {
    return {
      inDialog: !!element?.inModal,
      modalOpen: !!snapshot?.hasOpenModal,
      scope: element?.inModal ? 'modal' : (snapshot?.hasOpenModal ? 'page_with_modal' : 'page'),
    };
  }

  function buildGroupingSignals(element = {}) {
    return {
      section: element?.section || null,
      contextText: element?.context || null,
      domDepth: Number.isFinite(Number(element?.depth)) ? Number(element.depth) : null,
      duplicateCount: Number.isFinite(Number(element?.duplicates)) ? Number(element.duplicates) : null,
      screenRegion: element?.pos || null,
      position: {
        xPct: Number.isFinite(Number(element?.xPct)) ? Number(element.xPct) : null,
        yPct: Number.isFinite(Number(element?.yPct)) ? Number(element.yPct) : null,
      },
    };
  }

  function buildFrameContext(snapshot = {}, context = {}) {
    const frameContext = snapshot?.frameContext || context?.frameContext || null;
    if (frameContext && typeof frameContext === 'object') {
      return {
        scope: frameContext.scope || frameContext.kind || 'top',
        frameId: frameContext.frameId ?? null,
        url: frameContext.url || snapshot?.url || null,
      };
    }

    return {
      scope: 'top',
      frameId: null,
      url: snapshot?.url || null,
    };
  }

  function buildMissionContext(context = {}) {
    return {
      goal: context?.goal || null,
      missionId: context?.missionId || context?.workflowId || null,
      phase: context?.phase || null,
      step: context?.step || null,
    };
  }

  function buildBrowserState({ tabId = null, snapshot = null, context = {} } = {}) {
    const workingSnapshot = snapshot || {};
    const currentSnapshotEpoch = deriveSnapshotEpoch(workingSnapshot);
    const modalRefCount = Array.isArray(workingSnapshot?.semanticElements)
      ? workingSnapshot.semanticElements.filter((element) => element?.inModal).length
      : 0;

    return {
      kind: 'browser_state',
      currentTabId: tabId ?? context?.tabId ?? null,
      currentUrl: workingSnapshot?.url || context?.currentUrl || null,
      currentSnapshotEpoch,
      modalState: {
        hasOpenModal: !!workingSnapshot?.hasOpenModal,
        modalRefCount,
      },
      frameContext: buildFrameContext(workingSnapshot, context),
      missionContext: buildMissionContext(context),
    };
  }

  function buildSemanticRef(element = {}, snapshot = {}, browserState = null) {
    const workingBrowserState = browserState || buildBrowserState({ snapshot });
    return {
      kind: 'semantic_ref',
      semanticId: element?.sid || null,
      originatingSnapshotEpoch: workingBrowserState.currentSnapshotEpoch,
      role: element?.aria?.role || element?.attrs?.role || null,
      label: element?.aria?.label || element?.attrs?.ariaLabel || element?.attrs?.title || null,
      text: element?.text || null,
      actionType: inferSemanticActionType(element),
      dialogContext: buildDialogContext(element, snapshot),
      grouping: buildGroupingSignals(element),
      currentValue: element?.currentValue || null,
      isEditable: !!element?.isEditable,
      isDisabled: !!element?.isDisabled,
    };
  }

  function getSemanticRefBySid(snapshot = {}, targetSid) {
    if (!snapshot || !targetSid) return null;

    if (Array.isArray(snapshot?.semanticRefs)) {
      const existingRef = snapshot.semanticRefs.find((ref) => ref?.semanticId === targetSid);
      if (existingRef) return existingRef;
    }

    if (Array.isArray(snapshot?.semanticElements)) {
      const element = snapshot.semanticElements.find((entry) => entry?.sid === targetSid);
      if (element) {
        const browserState = snapshot?.browserState || buildBrowserState({ snapshot });
        return buildSemanticRef(element, snapshot, browserState);
      }
    }

    return null;
  }

  function isSemanticRefCurrent(ref, browserStateOrSnapshot = {}) {
    const currentEpoch =
      browserStateOrSnapshot?.browserState?.currentSnapshotEpoch ||
      browserStateOrSnapshot?.currentSnapshotEpoch ||
      browserStateOrSnapshot?.snapshotEpoch ||
      null;

    if (!ref?.originatingSnapshotEpoch || !currentEpoch) {
      return false;
    }

    return ref.originatingSnapshotEpoch === currentEpoch;
  }

  function isSemanticRefStale(ref, browserStateOrSnapshot = {}) {
    const currentEpoch =
      browserStateOrSnapshot?.browserState?.currentSnapshotEpoch ||
      browserStateOrSnapshot?.currentSnapshotEpoch ||
      browserStateOrSnapshot?.snapshotEpoch ||
      null;

    if (!ref?.originatingSnapshotEpoch || !currentEpoch) {
      return false;
    }

    return ref.originatingSnapshotEpoch !== currentEpoch;
  }

  function enrichSnapshot(snapshot = {}, context = {}) {
    const browserState = buildBrowserState({
      tabId: context?.tabId ?? null,
      snapshot,
      context,
    });
    const semanticRefs = Array.isArray(snapshot?.semanticElements)
      ? snapshot.semanticElements.map((element) => buildSemanticRef(element, snapshot, browserState))
      : [];

    return {
      ...snapshot,
      snapshotEpoch: browserState.currentSnapshotEpoch,
      browserState,
      semanticRefs,
    };
  }

  function buildActionEnvelope(action = {}, options = {}) {
    const snapshot = options?.snapshot || null;
    const browserState = options?.browserState || buildBrowserState({
      tabId: options?.tabId ?? null,
      snapshot,
      context: options,
    });
    const actionType = normalizeActionType(action);
    const targetRef = action?.target ? getSemanticRefBySid(snapshot, action.target) : null;

    return {
      kind: 'browser_action_envelope',
      actionType,
      rawActionType: action?.type || action?.action || null,
      description: action?.description || null,
      browserState,
      missionContext: browserState.missionContext,
      targetRef,
      parameters: {
        value: action?.value ?? null,
        url: actionType === CANONICAL_ACTION_TYPES.NAVIGATE ? (action?.target || action?.value || null) : null,
        waitMs: actionType === CANONICAL_ACTION_TYPES.WAIT
          ? (Number.parseInt(action?.value, 10) || null)
          : null,
        assertion: actionType === CANONICAL_ACTION_TYPES.ASSERT
          ? (action?.value || action?.target || action?.description || null)
          : null,
        targetTabId: actionType === CANONICAL_ACTION_TYPES.SWITCH_TAB
          ? (action?.tabId || action?.targetTabId || null)
          : null,
        targetTabUrl: actionType === CANONICAL_ACTION_TYPES.SWITCH_TAB
          ? (action?.targetTabUrl || action?.target || action?.value || null)
          : null,
      },
    };
  }

  function validateActionEnvelope(envelope = {}) {
    const errors = [];

    if (envelope?.kind !== 'browser_action_envelope') {
      errors.push('Envelope kind must be "browser_action_envelope".');
    }

    if (!Object.values(CANONICAL_ACTION_TYPES).includes(envelope?.actionType)) {
      errors.push(`Unsupported action type: ${String(envelope?.actionType || 'unknown')}`);
    }

    if (!envelope?.browserState || envelope.browserState.kind !== 'browser_state') {
      errors.push('Envelope must include a browser_state object.');
    }

    if (!envelope?.browserState?.currentSnapshotEpoch) {
      errors.push('browserState.currentSnapshotEpoch is required.');
    }

    if (envelope?.targetRef && envelope.targetRef.kind !== 'semantic_ref') {
      errors.push('targetRef must be a semantic_ref when present.');
    }

    return {
      valid: errors.length === 0,
      errors,
    };
  }

  globalThis.EnhancivitySemanticBrowserInterface = {
    CANONICAL_ACTION_TYPES,
    normalizeActionType,
    deriveSnapshotEpoch,
    inferSemanticActionType,
    buildSemanticRef,
    buildBrowserState,
    enrichSnapshot,
    getSemanticRefBySid,
    isSemanticRefCurrent,
    isSemanticRefStale,
    buildActionEnvelope,
    validateActionEnvelope,
  };
})();
