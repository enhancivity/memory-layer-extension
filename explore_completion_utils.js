(function initEnhancivityExploreCompletionUtils(rootFactory) {
  const root = typeof globalThis !== 'undefined'
    ? globalThis
    : (typeof self !== 'undefined' ? self : this);
  const api = rootFactory();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  root.EnhancivityExploreCompletionUtils = api;
})(function buildEnhancivityExploreCompletionUtils() {
  'use strict';

  const CHATBOT_HOST_PATTERN = /\b(chatgpt\.com|claude\.ai|gemini\.google\.com)\b/i;
  const CHATBOT_GOAL_PATTERN = /\b(chatgpt|claude|gemini|chatbot|ai assistant|llm)\b/i;
  const CHATBOT_SUBMIT_PATTERN = /\b(send|submit|ask|run|enter)\b/i;

  function normalizeText(value) {
    return String(value || '').toLowerCase();
  }

  function normalizeVisibleText(value) {
    return String(value || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function hashVisibleText(value) {
    const text = normalizeVisibleText(value);
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      hash = ((hash << 5) - hash) + text.charCodeAt(i);
      hash |= 0;
    }
    return String(hash);
  }

  function normalizeSubmittedChatText(value) {
    return normalizeVisibleText(String(value || '').replace(/\s*\[(search|enter|submit)\]\s*$/ig, ''));
  }

  function isKnownChatbotDomain(url) {
    return CHATBOT_HOST_PATTERN.test(normalizeText(url));
  }

  function goalMentionsChatbot(goal) {
    return CHATBOT_GOAL_PATTERN.test(normalizeText(goal));
  }

  function looksLikeChatSurfaceSnapshot(snapshot, goal) {
    const chat = snapshot?.chatSurface || {};
    const chatGoal = goalMentionsChatbot(goal);
    const knownAssistantDomain = !!(chat.isKnownAssistantDomain || isKnownChatbotDomain(snapshot?.url || ''));
    if (!chat || !chat.composerPresent) {
      const semanticElements = Array.isArray(snapshot?.semanticElements) ? snapshot.semanticElements : [];
      const semanticHasTextbox = semanticElements.some((element) => {
        const type = normalizeText(element?.type || '');
        const role = normalizeText(element?.attrs?.role || '');
        const label = normalizeText([
          element?.text || '',
          element?.attrs?.placeholder || '',
          element?.attrs?.ariaLabel || '',
        ].join(' '));
        return (type.includes('input') || type.includes('texta') || role.includes('textbox')) &&
          (label.includes('ask') || label.includes('message') || label.includes('chat') || label.includes('prompt') || label.includes('anything'));
      });
      const mainContent = normalizeText(snapshot?.mainContent || '');
      return !!(
        (chatGoal || knownAssistantDomain) &&
        (semanticHasTextbox || mainContent.includes('assistant'))
      );
    }

    if (chat.looksLikeChatSurface) {
      return !!(knownAssistantDomain || chatGoal);
    }

    return !!(knownAssistantDomain || chatGoal);
  }

  function isChatSubmissionAction(action) {
    if (!action || !action.type) return false;

    if (action.type === 'press_key') {
      return /\benter\b/i.test(String(action.value || ''));
    }

    if (action.type === 'type_text') {
      return /\[(search|enter|submit)\]\s*$/i.test(String(action.value || ''));
    }

    if (action.type === 'click_element') {
      const actionText = `${action.description || ''} ${action.target || ''}`;
      return CHATBOT_SUBMIT_PATTERN.test(normalizeText(actionText));
    }

    return false;
  }

  function shouldWatchForChatCompletion({ goal, snapshot, action }) {
    return looksLikeChatSurfaceSnapshot(snapshot, goal) && isChatSubmissionAction(action);
  }

  function extractChatResponseFromMainContent(mainContent, normalizedSubmitted) {
    const content = normalizeVisibleText(mainContent);
    if (!content) return '';

    if (normalizedSubmitted) {
      const lowerContent = normalizeText(content);
      const idx = lowerContent.indexOf(normalizedSubmitted);
      if (idx !== -1) {
        const afterPrompt = content.slice(idx + normalizedSubmitted.length).trim();
        const assistantMatch = afterPrompt.match(/\bassistant\b[:\s-]*/i);
        if (assistantMatch) {
          return afterPrompt.slice(assistantMatch.index + assistantMatch[0].length).trim();
        }
        return afterPrompt.trim();
      }
    }

    const assistantSplit = content.split(/\bassistant\b[:\s-]*/i);
    if (assistantSplit.length > 1) {
      return assistantSplit[assistantSplit.length - 1].trim();
    }

    return '';
  }

  function detectChatbotCompletion({ goal, preActionSnapshot, postActionSnapshot, submittedText, lastAction }) {
    if (!looksLikeChatSurfaceSnapshot(postActionSnapshot, goal)) return null;

    const preChat = preActionSnapshot?.chatSurface || {};
    const postChat = postActionSnapshot?.chatSurface || {};
    const normalizedSubmittedRaw = normalizeSubmittedChatText(submittedText || lastAction?.value || '');
    const normalizedSubmitted = normalizeText(normalizedSubmittedRaw);
    const postMainContent = normalizeVisibleText(postActionSnapshot?.mainContent || '');
    const preMainContent = normalizeVisibleText(preActionSnapshot?.mainContent || '');
    const responseText = normalizeVisibleText(
      postChat.responseText ||
      extractChatResponseFromMainContent(postMainContent, normalizedSubmitted)
    );
    if (!responseText) return null;

    const pendingGeneration = !!postChat.pendingGeneration ||
      /\b(generating answer|stop generating|stop response|stop responding|thinking|responding)\b/i.test(normalizeText(postMainContent));
    if (pendingGeneration) return null;

    const normalizedResponse = normalizeText(responseText);
    const submittedVisible = normalizedSubmitted
      ? normalizeText(postMainContent).includes(normalizedSubmitted)
      : false;
    if (normalizedSubmitted && normalizedResponse === normalizedSubmitted) {
      return null;
    }

    const preResponseText = normalizeVisibleText(
      preChat.responseText ||
      extractChatResponseFromMainContent(preMainContent, normalizedSubmitted)
    );
    const responseFingerprint = postChat.responseFingerprint || hashVisibleText(responseText);
    const preResponseFingerprint = preChat.responseFingerprint || (preResponseText ? hashVisibleText(preResponseText) : null);
    const responseChanged = !!(responseFingerprint && responseFingerprint !== preResponseFingerprint);
    const responseGrew = responseText.length > preResponseText.length;

    if (normalizedSubmitted && !responseChanged && !responseGrew && !submittedVisible) {
      return null;
    }

    const evidence = [];
    if (postChat.isKnownAssistantDomain || isKnownChatbotDomain(postActionSnapshot?.url || '')) {
      evidence.push('known chatbot domain');
    }
    if (postChat.composerPresent) evidence.push('visible chat composer');
    if (postChat.responsePresent) evidence.push('visible response text');
    if (responseChanged || responseGrew) evidence.push('response changed after submission');
    if (submittedVisible) evidence.push('submitted prompt visible in thread');
    if (!pendingGeneration) evidence.push('no pending generation indicator');

    return {
      complete: true,
      responseFingerprint,
      responseText,
      goalResult: responseText.slice(0, 4000),
      hint: 'A chatbot answer is visibly present, pending generation indicators are gone, and the response content changed after submission.',
      evidence,
    };
  }

  function buildChatCompletionHint({ goal, preActionSnapshot, postActionSnapshot, lastAction }) {
    const completion = detectChatbotCompletion({
      goal,
      preActionSnapshot,
      postActionSnapshot,
      lastAction,
    });

    return completion?.hint || null;
  }

  return {
    buildChatCompletionHint,
    detectChatbotCompletion,
    isChatSubmissionAction,
    looksLikeChatSurfaceSnapshot,
    normalizeSubmittedChatText,
    shouldWatchForChatCompletion,
  };
});
