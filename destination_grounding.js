(function initEnhancivityDestinationGrounding(rootFactory) {
  const root = typeof globalThis !== 'undefined'
    ? globalThis
    : (typeof self !== 'undefined' ? self : this);

  let siteRegistry = root.EnhancivitySiteRegistry || null;
  if (!siteRegistry && typeof require === 'function') {
    try {
      siteRegistry = require('./shared_site_registry');
    } catch {
      siteRegistry = null;
    }
  }

  const api = rootFactory(siteRegistry);

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  root.EnhancivityDestinationGrounding = api;
})(function buildEnhancivityDestinationGrounding(SiteGrounding) {
  'use strict';

  const QUERY_FILLER_WORDS = new Set([
    'a', 'an', 'the', 'me', 'my', 'you', 'your', 'that', 'this',
    'is', 'are', 'was', 'were', 'be', 'being', 'been', 'very', 'really',
  ]);

  const QUERY_EDGE_CONNECTORS = new Set([
    'in', 'on', 'at', 'for', 'to', 'from', 'of', 'with', 'into', 'onto',
  ]);

  function normalizeDomainLike(input) {
    if (SiteGrounding?.normalizeDomainLike) {
      return SiteGrounding.normalizeDomainLike(input);
    }

    if (!input) return '';
    let value = String(input).trim().toLowerCase();
    value = value.replace(/^https?:\/\//, '');
    value = value.replace(/^www\./, '');
    value = value.split('/')[0].split('?')[0].split('#')[0];
    return value;
  }

  function resolveCanonicalDomain(input) {
    if (SiteGrounding?.resolveCanonicalDomain) {
      return SiteGrounding.resolveCanonicalDomain(input);
    }
    return normalizeDomainLike(input);
  }

  function domainsAreEquivalent(a, b) {
    if (SiteGrounding?.domainsAreEquivalent) {
      return SiteGrounding.domainsAreEquivalent(a, b);
    }

    const left = normalizeDomainLike(a);
    const right = normalizeDomainLike(b);
    return !!left && !!right && left === right;
  }

  function getAliasesForDomain(domainLike) {
    if (SiteGrounding?.getAliasesForDomain) {
      return SiteGrounding.getAliasesForDomain(domainLike);
    }
    return [];
  }

  function getSearchTemplate(domainLike) {
    if (SiteGrounding?.getKnownSearchTemplate) {
      return SiteGrounding.getKnownSearchTemplate(domainLike);
    }
    return null;
  }

  function getPromptDestination(domainLike) {
    const normalized = resolveCanonicalDomain(domainLike);
    if (!normalized) return '';
    if (SiteGrounding?.SITE_REGISTRY) {
      const site = SiteGrounding.SITE_REGISTRY.find((candidate) => (
        normalizeDomainLike(candidate.canonicalDomain) === normalized ||
        (candidate.domainVariants || []).some((variant) => normalizeDomainLike(variant) === normalized)
      ));
      if (site?.promptDestination) return site.promptDestination;
    }
    return `https://${normalized}`;
  }

  function normalizeSiteHint(siteHint) {
    if (!siteHint) return null;

    if (typeof siteHint === 'string' && siteHint.trim()) {
      return {
        explicitSites: [siteHint.trim()],
        onlyThese: false,
      };
    }

    return siteHint;
  }

  function resolveExplicitSiteHint(prompt, siteHint) {
    const normalizedHint = normalizeSiteHint(siteHint);
    if (SiteGrounding?.mergeExplicitSiteHint) {
      return SiteGrounding.mergeExplicitSiteHint(normalizedHint, prompt);
    }
    return normalizedHint;
  }

  function inferPromptDestination(prompt = '', options = {}) {
    const explicitSiteHint = resolveExplicitSiteHint(prompt, options.siteHint || null);
    const explicitDomain = explicitSiteHint?.explicitSites?.[0] || null;

    if (!explicitDomain) return null;

    const canonicalDomain = resolveCanonicalDomain(explicitDomain);
    if (!canonicalDomain) return null;

    return {
      kind: 'explicit-site',
      domain: canonicalDomain,
      url: getPromptDestination(canonicalDomain),
      label: canonicalDomain,
      reason: 'An explicitly requested destination should outrank the current tab.',
    };
  }

  function splitAtDependentClause(prompt = '') {
    const compoundSplit = String(prompt || '').match(
      /^([\s\S]+?)\b(?:and\s+then|then|after\s+that|afterwards)\s+(?:write|send|email|compose|reply|message|forward|call|book|order|buy|purchase|post|notify|tell)\b/i
    );
    return compoundSplit ? compoundSplit[1].trim() : String(prompt || '').trim();
  }

  function removeAliasTerms(query, domainLike) {
    const aliases = getAliasesForDomain(domainLike)
      .map((alias) => String(alias).trim())
      .filter(Boolean);

    let cleaned = query;
    for (const alias of aliases) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      cleaned = cleaned.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), ' ');
    }
    return cleaned;
  }

  function compactSearchQueryTokens(tokens = []) {
    const cleaned = (Array.isArray(tokens) ? tokens : [])
      .filter(Boolean)
      .filter((token) => !QUERY_FILLER_WORDS.has(String(token || '').toLowerCase()));

    while (cleaned.length > 0 && QUERY_EDGE_CONNECTORS.has(String(cleaned[0] || '').toLowerCase())) {
      cleaned.shift();
    }

    while (cleaned.length > 0 && QUERY_EDGE_CONNECTORS.has(String(cleaned[cleaned.length - 1] || '').toLowerCase())) {
      cleaned.pop();
    }

    return cleaned;
  }

  function cleanSearchQuery(prompt = '', options = {}) {
    const scopedPrompt = splitAtDependentClause(prompt);
    const quoted = scopedPrompt.match(/"([^"]+)"|'([^']+)'/);
    if (quoted) {
      const phrase = String(quoted[1] || quoted[2] || '').trim();
      return phrase || null;
    }

    const explicitDomain = options.explicitDomain || null;
    const stripped = removeAliasTerms(
      scopedPrompt
        .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, ' ')
        .replace(/\b(search|find|look\s*for|browse|shop|buy|purchase|order|show|display|get|please|can|could|would|tell|help)\b/gi, ' ')
        .replace(/[^\w\s.-]/g, ' '),
      explicitDomain
    );

    const compacted = compactSearchQueryTokens(
      stripped
        .split(/\s+/)
        .map((token) => String(token || '').trim())
        .filter(Boolean)
    )
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    return compacted || null;
  }

  function buildGroundedSearchUrl(domainLike, query) {
    const searchQuery = String(query || '').trim();
    const template = getSearchTemplate(domainLike);
    if (template?.searchUrl) {
      return template.searchUrl.replace('{query}', encodeURIComponent(searchQuery));
    }

    const baseUrl = getPromptDestination(domainLike);
    if (!baseUrl) return '';
    if (!searchQuery) return baseUrl;
    return `${baseUrl.replace(/\/$/, '')}/search?q=${encodeURIComponent(searchQuery)}`;
  }

  function normalizeSearchSiteResponse(response, destination, prompt) {
    const normalizedResponse = response && typeof response === 'object' ? { ...response } : response;
    if (!normalizedResponse || !destination?.domain) return normalizedResponse;

    const domActions = Array.isArray(normalizedResponse.dom_actions) ? [...normalizedResponse.dom_actions] : [];
    const primaryAction = domActions[0] && typeof domActions[0] === 'object'
      ? { ...domActions[0] }
      : { action: 'navigate', description: `Search ${destination.domain}` };

    const searchQuery = cleanSearchQuery(prompt, { explicitDomain: destination.domain });
    const targetUrl = buildGroundedSearchUrl(destination.domain, searchQuery);
    if (!targetUrl) return normalizedResponse;

    primaryAction.action = 'navigate';
    primaryAction.value = targetUrl;
    primaryAction.description = `Search ${destination.domain}`;

    normalizedResponse.dom_actions = [primaryAction, ...domActions.slice(1)];
    return normalizedResponse;
  }

  function normalizeDestinationRoutingResponse({ prompt = '', currentUrl = '', response, siteHint = null } = {}) {
    if (!response || typeof response !== 'object') return response;

    const destination = inferPromptDestination(prompt, { siteHint });
    if (!destination || destination.kind !== 'explicit-site') return response;

    const currentDomain = normalizeDomainLike(currentUrl);
    const currentAlreadyMatches = currentDomain && domainsAreEquivalent(currentDomain, destination.domain);
    if (currentAlreadyMatches) return response;

    const actionType = String(response.action_type || '').toUpperCase();
    if (actionType !== 'SEARCH_SITE') return response;

    return normalizeSearchSiteResponse(response, destination, prompt);
  }

  function shouldSkipCurrentSiteRecipeReplay({ prompt = '', currentUrl = '', siteHint = null } = {}) {
    const destination = inferPromptDestination(prompt, { siteHint });
    if (!destination || destination.kind !== 'explicit-site') return false;

    const currentDomain = normalizeDomainLike(currentUrl);
    if (!currentDomain) return false;

    return !domainsAreEquivalent(currentDomain, destination.domain);
  }

  return {
    cleanSearchQuery,
    inferPromptDestination,
    normalizeDestinationRoutingResponse,
    shouldSkipCurrentSiteRecipeReplay,
  };
});
