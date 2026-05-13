(function attachFormFillCapability(globalScope) {
  'use strict';

  const NEXT_BUTTON_PATTERN = /\b(next|continue|proceed|save and continue|review next)\b/i;
  const SUBMIT_BUTTON_PATTERN = /\b(submit|send|finish|complete|confirm|place order|purchase|buy|pay|register|sign up|create account)\b/i;
  const EDITABLE_SELECTOR = [
    'input:not([type="hidden"])',
    'textarea',
    'select',
    '[contenteditable="true"]',
    '[role="textbox"]',
    '[role="combobox"]',
  ].join(', ');
  const FORM_SID_ATTR = 'data-enh-form-sid';

  function normalizeText(value) {
    return String(value || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeLower(value) {
    return normalizeText(value).toLowerCase();
  }

  function normalizeDigits(value) {
    return String(value || '').replace(/\D+/g, '');
  }

  function isVisible(node) {
    if (!node) return false;
    const rect = node.getBoundingClientRect();
    const style = window.getComputedStyle(node);
    return rect.width > 0 &&
      rect.height > 0 &&
      style.visibility !== 'hidden' &&
      style.display !== 'none' &&
      parseFloat(style.opacity || '1') > 0;
  }

  function directText(node) {
    return normalizeText(node?.textContent || node?.innerText || '');
  }

  function getReferencedText(idList) {
    return String(idList || '')
      .split(/\s+/)
      .map((id) => document.getElementById(id))
      .filter(Boolean)
      .map((node) => directText(node))
      .filter(Boolean)
      .join(' ');
  }

  function labelIndicatesRequired(text = '') {
    const normalized = normalizeText(text);
    if (!normalized) return false;
    return /[*＊]\s*$/.test(normalized) ||
      /\brequired\b/i.test(normalized) ||
      /\(\s*required\s*\)/i.test(normalized);
  }

  function isRequiredMarkerOnly(text = '') {
    return /^[*\uFF0A]+$/.test(normalizeText(text));
  }

  function cleanLabelText(text = '') {
    const normalized = normalizeText(text);
    if (!normalized || isRequiredMarkerOnly(normalized)) return '';
    return normalizeText(normalized.replace(/[*\uFF0A]\s*$/, ''));
  }

  function pageSuggestsAllFieldsRequired(container = document.body) {
    const text = normalizeLower([
      container?.innerText || '',
      document.body?.innerText || '',
    ].join(' ')).slice(0, 3000);
    return /\ball fields(?: are|'re)? required\b/i.test(text) ||
      /\bevery field(?: is|'s)? required\b/i.test(text);
  }

  function controlDefaultsToRequired(controlType = '') {
    return ['text', 'textarea', 'select', 'richtext', 'radio', 'checkbox', 'date', 'masked'].includes(String(controlType || '').toLowerCase());
  }

  function ensureSid(node, prefix) {
    let sid = node.getAttribute(FORM_SID_ATTR);
    if (!sid) {
      sid = `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
      try { node.setAttribute(FORM_SID_ATTR, sid); } catch {}
    }
    return sid;
  }

  function findLabel(node) {
    if (!node) return '';
    const id = node.getAttribute('id');
    if (id) {
      const label = document.querySelector(`label[for="${CSS.escape(id)}"]`);
      if (label) {
        const labelText = cleanLabelText(directText(label));
        if (labelText) return labelText;
      }
    }

    const parentLabel = node.closest('label');
    if (parentLabel) {
      const parentLabelText = cleanLabelText(directText(parentLabel));
      if (parentLabelText) return parentLabelText;
    }

    const ariaLabel = normalizeText(
      node.getAttribute('aria-label') ||
      getReferencedText(node.getAttribute('aria-labelledby'))
    );
    const cleanedAriaLabel = cleanLabelText(ariaLabel);
    if (cleanedAriaLabel) return cleanedAriaLabel;

    let prev = node.previousElementSibling;
    let scanned = 0;
    while (prev && scanned < 4) {
      if (isVisible(prev)) {
        const prevText = cleanLabelText(directText(prev));
        if (prevText && prevText.length <= 120) return prevText;
      }
      prev = prev.previousElementSibling;
      scanned += 1;
    }

    return cleanLabelText(node.getAttribute('placeholder'));
  }

  function currentValue(node) {
    if (!node) return '';
    if (node.type === 'file') {
      const fileNames = Array.from(node.files || [])
        .map((file) => normalizeText(file?.name))
        .filter(Boolean);
      return fileNames.join(', ') || normalizeText(node.value);
    }
    if (node.tagName === 'SELECT') return normalizeText(node.value);
    if (normalizeLower(node.getAttribute('role')) === 'combobox' && node.tagName !== 'SELECT') {
      return normalizeText(
        node.value ||
        node.getAttribute('aria-valuetext') ||
        node.getAttribute('data-value') ||
        node.innerText ||
        node.textContent
      );
    }
    if (node.type === 'checkbox') return node.checked ? 'true' : 'false';
    if (node.type === 'radio') {
      if (!node.name) return node.checked ? 'true' : 'false';
      const checked = document.querySelector(`input[type="radio"][name="${CSS.escape(node.name)}"]:checked`);
      return normalizeText(checked?.value || checked?.getAttribute('aria-label') || checked?.nextElementSibling?.textContent || '');
    }
    if (node.isContentEditable || node.getAttribute('contenteditable') === 'true') {
      return normalizeText(node.innerText || node.textContent || '');
    }
    return normalizeText(node.value);
  }

  function getControlType(node) {
    const tag = (node.tagName || '').toLowerCase();
    const role = normalizeText(node.getAttribute('role')).toLowerCase();
    const type = normalizeText(node.getAttribute('type')).toLowerCase();
    const inputMode = normalizeText(node.getAttribute('inputmode')).toLowerCase();
    const hasMaskSignal = !!(
      node.getAttribute('data-mask') ||
      node.getAttribute('aria-mask') ||
      node.getAttribute('pattern') ||
      /mask/i.test(node.getAttribute('class') || '')
    );

    if (type === 'file') return 'file';
    if (type === 'checkbox' || role === 'checkbox') return 'checkbox';
    if (type === 'radio' || role === 'radio') return 'radio';
    if (['date', 'datetime-local', 'month', 'time', 'week'].includes(type)) return 'date';
    if ((type === 'tel' || inputMode === 'tel' || inputMode === 'numeric') && hasMaskSignal) return 'masked';
    if (tag === 'select' || role === 'combobox') return 'select';
    if (tag === 'textarea') return 'textarea';
    if (node.isContentEditable || node.getAttribute('contenteditable') === 'true') return 'richtext';
    return 'text';
  }

  function dispatchInputLifecycle(node) {
    node.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    node.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    node.dispatchEvent(new Event('blur', { bubbles: true, composed: true }));
  }

  function setNativeValue(node, value) {
    const tagName = String(node?.tagName || '').toLowerCase();
    if (tagName === 'textarea') {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (setter) setter.call(node, value);
      else node.value = value;
      return;
    }

    if (tagName === 'input') {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(node, value);
      else node.value = value;
      return;
    }

    node.value = value;
  }

  function valueMatchesField(field = {}, controlType = '', desiredValue = '', actualValue = '') {
    const desired = normalizeText(desiredValue);
    const actual = normalizeText(actualValue);
    if (desired === actual) return true;

    if (controlType === 'masked' || field.semantic?.key === 'phone' || normalizeLower(field.inputType) === 'tel') {
      const desiredDigits = normalizeDigits(desired);
      const actualDigits = normalizeDigits(actual);
      return !!desiredDigits && !!actualDigits &&
        (actualDigits.endsWith(desiredDigits.slice(-10)) || desiredDigits.endsWith(actualDigits.slice(-10)));
    }

    if (controlType === 'select') {
      return normalizeLower(actual).includes(normalizeLower(desired)) ||
        normalizeLower(desired).includes(normalizeLower(actual));
    }

    return false;
  }

  function scoreFieldNode(node, field = {}) {
    let score = 0;
    const targetLabel = normalizeLower(field.label);
    const targetName = normalizeLower(field.name).replace(/[\s_-]+/g, '');
    const targetAutocomplete = normalizeLower(field.autocomplete);

    const nodeLabel = normalizeLower(findLabel(node));
    const nodeName = normalizeLower(node.getAttribute('name')).replace(/[\s_-]+/g, '');
    const nodeAutocomplete = normalizeLower(node.getAttribute('autocomplete'));
    const nodeId = normalizeLower(node.getAttribute('id'));

    if (field.targetSid && node.getAttribute(FORM_SID_ATTR) === field.targetSid) score += 100;
    if (targetName && nodeName && targetName === nodeName) score += 12;
    if (targetAutocomplete && nodeAutocomplete && targetAutocomplete === nodeAutocomplete) score += 8;
    if (targetLabel && nodeLabel && targetLabel === nodeLabel) score += 8;
    if (targetLabel && nodeLabel && (targetLabel.includes(nodeLabel) || nodeLabel.includes(targetLabel))) score += 4;
    if (targetName && nodeId && targetName === nodeId.replace(/[\s_-]+/g, '')) score += 3;
    if ((field.controlType || 'text') === getControlType(node)) score += 2;

    return score;
  }

  function resolveFieldNode(field = {}) {
    const targetSid = normalizeText(field.targetSid);
    if (targetSid) {
      const bySid = document.querySelector(`[${FORM_SID_ATTR}="${CSS.escape(targetSid)}"]`);
      if (bySid && isVisible(bySid)) return bySid;
    }

    const candidates = Array.from(document.querySelectorAll(EDITABLE_SELECTOR))
      .filter((node) => isVisible(node) && !node.closest('[aria-hidden="true"], [hidden]'));

    return candidates
      .map((node) => ({ node, score: scoreFieldNode(node, field) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.node || null;
  }

  function resolveActionNode(action = {}) {
    const targetSid = normalizeText(action.targetSid || action.target);
    if (targetSid) {
      const bySid = document.querySelector(`[${FORM_SID_ATTR}="${CSS.escape(targetSid)}"]`);
      if (bySid && isVisible(bySid)) return bySid;
    }

    const label = normalizeLower(action.label);
    if (!label) return null;

    return Array.from(document.querySelectorAll('button, input[type="button"], input[type="submit"], [role="button"], a[role="button"]'))
      .filter((node) => isVisible(node))
      .find((node) => {
        const nodeLabel = normalizeLower(node.innerText || node.value || node.getAttribute('aria-label') || node.getAttribute('title'));
        return nodeLabel === label || nodeLabel.includes(label) || label.includes(nodeLabel);
      }) || null;
  }

  function fillField(field = {}) {
    const node = resolveFieldNode(field);
    if (!node) {
      return {
        success: false,
        error: 'No matching form field was found in the page.',
      };
    }

    const controlType = field.controlType || getControlType(node);
    const desiredValue = String(field.resolvedValue ?? '');
    node.focus();

    if (controlType === 'file') {
      return {
        success: false,
        error: 'File uploads require the user to choose a local file manually.',
        controlType,
      };
    }

    if (controlType === 'select' && node.tagName === 'SELECT') {
      const desiredLower = normalizeLower(desiredValue);
      const option = Array.from(node.options || []).find((entry) => {
        const optionLabel = normalizeLower(entry.textContent);
        const optionValue = normalizeLower(entry.value);
        return optionValue === desiredLower ||
          optionLabel === desiredLower ||
          optionLabel.includes(desiredLower) ||
          desiredLower.includes(optionLabel);
      });
      if (!option) {
        return {
          success: false,
          error: `No matching option was found for "${desiredValue}".`,
        };
      }
      node.value = option.value;
      option.selected = true;
      dispatchInputLifecycle(node);
    } else if (controlType === 'select') {
      const desiredLower = normalizeLower(desiredValue);
      node.click();

      const controlledIds = String(node.getAttribute('aria-controls') || node.getAttribute('aria-owns') || '')
        .split(/\s+/)
        .filter(Boolean);
      const controlledOptions = controlledIds
        .flatMap((id) => Array.from(document.getElementById(id)?.querySelectorAll('[role="option"], option, li, button') || []));
      const pageOptions = Array.from(document.querySelectorAll('[role="listbox"] [role="option"], [role="menu"] [role="option"], [role="option"]'));
      const optionCandidates = [...new Set([...controlledOptions, ...pageOptions])]
        .filter((entry) => isVisible(entry) && entry.getAttribute('aria-disabled') !== 'true' && !entry.disabled);
      const option = optionCandidates.find((entry) => {
        const optionLabel = normalizeLower(entry.innerText || entry.textContent || entry.getAttribute('aria-label'));
        const optionValue = normalizeLower(entry.getAttribute('data-value') || entry.getAttribute('value'));
        return optionValue === desiredLower ||
          optionLabel === desiredLower ||
          optionLabel.includes(desiredLower) ||
          desiredLower.includes(optionLabel);
      }) || optionCandidates.find((entry) => {
        const optionLabel = normalizeLower(entry.innerText || entry.textContent || entry.getAttribute('aria-label'));
        return optionLabel && !/\b(select|choose|please select)\b/i.test(optionLabel);
      });

      if (!option) {
        return {
          success: false,
          error: `No matching option was found for "${desiredValue}".`,
        };
      }

      const appliedLabel = normalizeText(
        option.getAttribute('data-value') ||
        option.getAttribute('value') ||
        option.innerText ||
        option.textContent ||
        desiredValue
      );
      option.click();
      if ('value' in node && !normalizeText(node.value)) {
        setNativeValue(node, appliedLabel);
      }
      if (!node.getAttribute('aria-valuetext')) {
        try { node.setAttribute('aria-valuetext', appliedLabel); } catch {}
      }
      dispatchInputLifecycle(node);
    } else if (controlType === 'checkbox') {
      const shouldCheck = /^(true|yes|1|checked)$/i.test(desiredValue);
      if (node.checked !== shouldCheck) node.click();
      dispatchInputLifecycle(node);
    } else if (controlType === 'radio') {
      const radioCandidates = node.name
        ? Array.from(document.querySelectorAll(`input[type="radio"][name="${CSS.escape(node.name)}"]`))
        : [node];
      const option = radioCandidates.find((entry) => {
        const optionValue = normalizeLower(entry.value);
        const optionLabel = normalizeLower(findLabel(entry));
        return optionValue === normalizeLower(desiredValue) ||
          optionLabel === normalizeLower(desiredValue) ||
          optionLabel.includes(normalizeLower(desiredValue));
      });
      if (!option) {
        return {
          success: false,
          error: `No matching radio option was found for "${desiredValue}".`,
        };
      }
      option.click();
      dispatchInputLifecycle(option);
    } else if (controlType === 'richtext') {
      node.textContent = desiredValue;
      dispatchInputLifecycle(node);
    } else {
      setNativeValue(node, desiredValue);
      dispatchInputLifecycle(node);
    }

    return {
      success: valueMatchesField(field, controlType, desiredValue, currentValue(node)),
      targetSid: ensureSid(node, 'fld'),
      appliedValue: normalizeText(currentValue(node)),
      controlType,
    };
  }

  function clickAction(action = {}) {
    const node = resolveActionNode(action);
    if (!node) {
      return {
        success: false,
        error: 'No matching form action was found in the page.',
      };
    }

    node.focus();
    node.click();

    return {
      success: true,
      targetSid: ensureSid(node, 'btn'),
      label: normalizeText(node.innerText || node.value || node.getAttribute('aria-label') || node.getAttribute('title')),
    };
  }

  function collectFormContextSnapshot() {
    function findSectionLabel(node) {
      let current = node?.parentElement || null;
      let depth = 0;
      while (current && depth < 5) {
        const legend = current.querySelector('legend');
        if (legend) {
          const legendText = directText(legend);
          if (legendText) return legendText;
        }

        const heading = current.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]');
        if (heading) {
          const headingText = directText(heading);
          if (headingText) return headingText;
        }

        const ariaLabel = normalizeText(
          current.getAttribute('aria-label') ||
          getReferencedText(current.getAttribute('aria-labelledby'))
        );
        if (ariaLabel) return ariaLabel;

        current = current.parentElement;
        depth += 1;
      }
      return '';
    }

    function findHelpText(node) {
      const describedBy = normalizeText(getReferencedText(node.getAttribute('aria-describedby')));
      if (describedBy) return describedBy;

      const container = node.closest('[class*="field"], [class*="form-group"], [class*="input"], [class*="control"]');
      if (!container) return '';
      const help = container.querySelector('[role="alert"], [class*="help"], [class*="hint"], [class*="error"], small');
      return directText(help);
    }

    function findValidationMessages(container) {
      const selectors = [
        '[role="alert"]',
        '[aria-live]',
        '[aria-invalid="true"]',
        '[class*="error" i]',
        '[class*="invalid" i]',
        '[class*="validation" i]',
      ].join(', ');

      return Array.from(container?.querySelectorAll?.(selectors) || [])
        .filter(isVisible)
        .map((node) => directText(node))
        .filter((text) =>
          text &&
          text.length <= 240 &&
          /\b(required|invalid|missing|error|fix|must|please select|please enter|cannot be blank)\b/i.test(text)
        )
        .slice(0, 12);
    }

    function findFormInstructions(container) {
      const describedBy = normalizeText(getReferencedText(container?.getAttribute?.('aria-describedby')));
      if (describedBy) return describedBy;

      const instructions = Array.from(container?.querySelectorAll?.('p, [class*="instruction"], [class*="hint"], [data-instructions]') || [])
        .filter(isVisible)
        .map((node) => directText(node))
        .filter((text) => text && text.length <= 500)
        .slice(0, 3)
        .join(' ');
      if (instructions) return instructions;

      const previous = container?.previousElementSibling;
      if (previous && isVisible(previous)) {
        const text = directText(previous);
        if (text && text.length <= 500) return text;
      }

      return '';
    }

    function findNearbyText(node) {
      const candidates = [];
      const fieldContainer = node.closest('label, fieldset, [role="group"], [class*="field"], [class*="form-group"], [class*="input"], [class*="control"]');
      if (fieldContainer) candidates.push(directText(fieldContainer));

      let current = node.parentElement;
      let depth = 0;
      while (current && depth < 3) {
        const text = directText(current);
        if (text && text.length <= 800) candidates.push(text);
        current = current.parentElement;
        depth += 1;
      }

      const previous = node.previousElementSibling;
      if (previous && isVisible(previous)) candidates.push(directText(previous));

      return normalizeText([...new Set(candidates)].filter(Boolean).join(' ')).slice(0, 1000);
    }

    function hasNearbyRequiredMarker(node) {
      let current = node?.parentElement || null;
      let depth = 0;
      while (current && depth < 4) {
        const childTexts = Array.from(current.children || [])
          .filter((child) => child !== node && isVisible(child))
          .map((child) => directText(child))
          .filter(Boolean);
        if (childTexts.some((text) => isRequiredMarkerOnly(text) || labelIndicatesRequired(text))) return true;
        const ownText = directText(current);
        if (ownText && ownText.length <= 180 && labelIndicatesRequired(ownText)) return true;
        current = current.parentElement;
        depth += 1;
      }
      return false;
    }

    function hasFrameworkRequiredSignal(node) {
      let current = node;
      let depth = 0;
      while (current && depth < 5) {
        const haystack = normalizeLower([
          current.getAttribute?.('class'),
          current.getAttribute?.('data-required'),
          current.getAttribute?.('data-validation'),
        ].filter(Boolean).join(' '));
        if (/\brequired\b/.test(haystack)) return true;
        current = current.parentElement;
        depth += 1;
      }
      return false;
    }

    function requiredSignalsForField(node, label, helpText, formSignals, controlType) {
      const signals = [];
      if (node.required) signals.push('native-required');
      if (node.getAttribute('aria-required') === 'true') signals.push('aria-required');
      if (labelIndicatesRequired(label)) signals.push('label-star');
      if (hasNearbyRequiredMarker(node)) signals.push('nearby-star');
      if (formSignals.allFieldsRequired && controlDefaultsToRequired(controlType)) signals.push('all-fields-required-banner');
      if (helpText && /\b(required|must|cannot be blank|please enter|please select)\b/i.test(helpText)) signals.push('visible-error-message');
      if (hasFrameworkRequiredSignal(node)) signals.push('framework-required-class');
      return [...new Set(signals)];
    }

    function optionLooksPlaceholder(option = {}) {
      const text = normalizeLower([option.label, option.value].filter(Boolean).join(' '));
      return !text ||
        /^(please\s*)?(select|choose|pick)\b/.test(text) ||
        /\b(select one|please select|choose one|pick one)\b/i.test(text);
    }

    function readValueInfo(node, controlType, label, placeholder, options = []) {
      const domValue = normalizeText(node?.value);
      let displayText = '';
      let actualValue = currentValue(node);

      if (node?.tagName === 'SELECT') {
        const selected = node.selectedOptions?.[0] || null;
        displayText = normalizeText(selected?.textContent || '');
        const selectedOption = {
          label: displayText,
          value: normalizeText(selected?.value || domValue),
        };
        if (optionLooksPlaceholder(selectedOption)) actualValue = '';
      } else if (controlType === 'select') {
        displayText = normalizeText(
          node.getAttribute('aria-valuetext') ||
          node.getAttribute('data-value') ||
          node.innerText ||
          node.textContent ||
          domValue
        );
      } else if (controlType === 'richtext') {
        displayText = normalizeText(node.innerText || node.textContent || '');
      } else if (controlType === 'checkbox' || controlType === 'radio') {
        displayText = actualValue;
      } else {
        displayText = domValue;
      }

      const normalizedActualValue = normalizeText(actualValue);
      let valueKind = normalizedActualValue ? 'actual' : 'empty';
      if (normalizedActualValue && placeholder && normalizeLower(normalizedActualValue) === normalizeLower(placeholder)) {
        valueKind = 'placeholder';
      } else if (normalizedActualValue &&
          label &&
          !['select', 'radio', 'checkbox'].includes(controlType) &&
          normalizeLower(normalizedActualValue) === normalizeLower(label)) {
        valueKind = 'floating-label';
      } else if (controlType === 'select' && options.length) {
        const selected = options.find((option) =>
          normalizeLower(option.value) === normalizeLower(normalizedActualValue) ||
          normalizeLower(option.label) === normalizeLower(displayText)
        );
        if (selected && optionLooksPlaceholder(selected)) valueKind = 'placeholder';
      }

      return {
        displayText,
        domValue,
        normalizedActualValue: valueKind === 'actual' ? normalizedActualValue : '',
        valueKind,
      };
    }

    function getFieldOptions(node, controlType) {
      if (controlType === 'select') {
        if (node.options) {
          return Array.from(node.options || [])
            .map((option) => ({
              label: normalizeText(option.textContent),
              value: normalizeText(option.value),
            }))
            .filter((option) => option.label || option.value)
            .slice(0, 30);
        }

        const controlledIds = String(node.getAttribute('aria-controls') || node.getAttribute('aria-owns') || '')
          .split(/\s+/)
          .filter(Boolean);
        const optionNodes = controlledIds
          .flatMap((id) => Array.from(document.getElementById(id)?.querySelectorAll('[role="option"], option, li, button') || []));

        return optionNodes
          .map((option) => ({
            label: normalizeText(option.textContent || option.innerText || option.getAttribute('aria-label')),
            value: normalizeText(option.getAttribute('data-value') || option.getAttribute('value') || option.textContent),
          }))
          .filter((option) => option.label || option.value)
          .slice(0, 30);
      }

      if (controlType === 'radio' && node.name) {
        return Array.from(document.querySelectorAll(`input[type="radio"][name="${CSS.escape(node.name)}"]`))
          .filter(isVisible)
          .map((optionNode) => ({
            targetSid: ensureSid(optionNode, 'fld'),
            label: findLabel(optionNode) || normalizeText(optionNode.value),
            value: normalizeText(optionNode.value),
            checked: !!optionNode.checked,
          }));
      }

      return [];
    }

    function buildFieldRecord(node, order, formSignals = {}) {
      const controlType = getControlType(node);
      const label = findLabel(node);
      const helpText = findHelpText(node);
      const fieldset = node.closest('fieldset');
      const fieldsetLegend = fieldset ? directText(fieldset.querySelector('legend')) : '';
      const nearbyText = findNearbyText(node);
      const requiredSignals = requiredSignalsForField(node, label, helpText, formSignals, controlType);
      const placeholder = normalizeText(
        node.getAttribute('placeholder') ||
        node.getAttribute('aria-placeholder') ||
        node.getAttribute('data-placeholder')
      );
      const options = getFieldOptions(node, controlType);
      const valueInfo = readValueInfo(node, controlType, label, placeholder, options);
      const required = requiredSignals.length > 0;
      return {
        targetSid: ensureSid(node, 'fld'),
        order,
        controlType,
        tagName: (node.tagName || '').toLowerCase(),
        type: normalizeText(node.getAttribute('type')),
        inputType: normalizeText(node.getAttribute('type')),
        inputMode: normalizeText(node.getAttribute('inputmode')),
        role: normalizeText(node.getAttribute('role')),
        maxLength: Number.isFinite(node.maxLength) && node.maxLength > 0 ? node.maxLength : null,
        label,
        labelText: label,
        placeholder,
        placeholderText: placeholder,
        floatingLabelText: valueInfo.valueKind === 'floating-label' ? valueInfo.displayText : '',
        displayText: valueInfo.displayText,
        domValue: valueInfo.domValue,
        normalizedActualValue: valueInfo.normalizedActualValue,
        valueKind: valueInfo.valueKind,
        name: normalizeText(node.getAttribute('name')),
        ariaLabel: normalizeText(node.getAttribute('aria-label')),
        autocomplete: normalizeText(node.getAttribute('autocomplete')),
        sectionLabel: findSectionLabel(node),
        groupLabel: normalizeText(fieldsetLegend || node.closest('fieldset, [role="group"]')?.getAttribute('aria-label') || ''),
        helpText,
        nearbyText,
        localContext: {
          heading: formSignals.heading || '',
          instructions: formSignals.instructions || '',
          nearbyText,
        },
        currentValue: valueInfo.normalizedActualValue,
        required,
        requiredSignals,
        disabled: !!node.disabled || node.getAttribute('aria-disabled') === 'true',
        readonly: !!node.readOnly || node.getAttribute('readonly') != null,
        visible: isVisible(node),
        invalid: node.getAttribute('aria-invalid') === 'true',
        invalidMessage: helpText,
        options,
      };
    }

    function chooseButton(container, pattern) {
      const candidates = Array.from(container.querySelectorAll('button, input[type="button"], input[type="submit"], [role="button"], a[role="button"]'))
        .filter(isVisible)
        .map((node) => ({
          node,
          label: normalizeText(node.innerText || node.value || node.getAttribute('aria-label') || node.getAttribute('title')),
        }))
        .filter((entry) => entry.label);

      const match = candidates.find((entry) => pattern.test(entry.label));
      if (!match) return null;
      return {
        targetSid: ensureSid(match.node, 'btn'),
        label: match.label,
        disabled: !!match.node.disabled || match.node.getAttribute('aria-disabled') === 'true',
      };
    }

    function buildForms() {
      const visibleEditableCount = (container) => Array.from(container.querySelectorAll(EDITABLE_SELECTOR))
        .filter((node) => isVisible(node) && !node.closest('[aria-hidden="true"], [hidden]'))
        .length;
      const formElements = Array.from(document.querySelectorAll('form'))
        .filter((form) => isVisible(form) && visibleEditableCount(form) > 0);
      const bodyVisibleCount = visibleEditableCount(document.body);

      if (!formElements.length) {
        return [{
          formId: 'synthetic-page-form',
          container: document.body,
          label: normalizeText(document.title || 'Page form'),
        }];
      }

      const records = formElements.map((form, index) => ({
        formId: form.getAttribute('id') || ensureSid(form, `form-${index}`),
        container: form,
        label: normalizeText(form.getAttribute('aria-label') || findSectionLabel(form) || `Form ${index + 1}`),
      }));
      const largestFormCount = Math.max(...formElements.map((form) => visibleEditableCount(form)), 0);
      if (bodyVisibleCount > largestFormCount) {
        records.push({
          formId: 'synthetic-visible-surface',
          container: document.body,
          label: normalizeText(document.title || 'Visible input surface'),
          syntheticSurface: true,
        });
      }

      return records;
    }

    function findCurrentFormId(forms) {
      const active = document.activeElement;
      if (active) {
        const parent = active.closest('form');
        const formMatch = forms.find((form) => form.container === parent);
        if (formMatch) {
          const activeFormCount = formMatch.container.querySelectorAll(EDITABLE_SELECTOR).length;
          const synthetic = forms
            .filter((form) => form.syntheticSurface)
            .map((form) => ({
              formId: form.formId,
              count: form.container.querySelectorAll(EDITABLE_SELECTOR).length,
            }))
            .sort((a, b) => b.count - a.count)[0];
          if (synthetic && synthetic.count > activeFormCount) return synthetic.formId;
          return formMatch.formId;
        }
      }

      const best = [...forms]
        .map((form) => ({
          formId: form.formId,
          count: form.container.querySelectorAll(EDITABLE_SELECTOR).length,
        }))
        .sort((a, b) => b.count - a.count)[0];
      return best?.formId || forms[0]?.formId || '';
    }

    function extractStepState() {
      const bodyText = normalizeText(document.body?.innerText || '').slice(0, 4000);
      const stepMatch = bodyText.match(/\bstep\s+(\d+)\s+of\s+(\d+)\b/i);
      if (stepMatch) {
        return {
          currentStepLabel: `Step ${stepMatch[1]} of ${stepMatch[2]}`,
          totalSteps: Number(stepMatch[2]),
          multiStep: Number(stepMatch[2]) > 1,
        };
      }

      const currentStepNode = document.querySelector('[aria-current="step"], [aria-current="true"], [data-step-current="true"]');
      if (currentStepNode) {
        return {
          currentStepLabel: directText(currentStepNode),
          totalSteps: null,
          multiStep: true,
        };
      }

      return {
        currentStepLabel: '',
        totalSteps: null,
        multiStep: false,
      };
    }

    function extractEnvironmentHints() {
      const bodyText = document.body?.innerText || '';
      const visibleEmails = [...new Set((bodyText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig) || []).slice(0, 3))];
      const visibleNames = Array.from(document.querySelectorAll('h1, h2, h3, [role="heading"]'))
        .map((node) => directText(node))
        .filter((text) => /^[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}$/.test(text))
        .slice(0, 3);
      const signedInMatch = bodyText.match(/signed in as\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})/i);
      if (signedInMatch?.[1]) {
        visibleNames.unshift(signedInMatch[1].trim());
      }
      const visibleCompanies = Array.from(document.querySelectorAll('[data-company], .company, [aria-label*="company" i]'))
        .map((node) => directText(node))
        .filter(Boolean)
        .slice(0, 3);

      return {
        visibleEmails,
        visibleNames: [...new Set(visibleNames)].slice(0, 3),
        visibleCompanies,
      };
    }

    const stepState = extractStepState();
    const formRecords = buildForms();
    const currentFormId = findCurrentFormId(formRecords);

    const forms = formRecords.map((form) => {
      const fieldNodes = Array.from(form.container.querySelectorAll(EDITABLE_SELECTOR))
        .filter((node) => isVisible(node) && !node.closest('[aria-hidden="true"], [hidden]'));
      const heading = findSectionLabel(form.container);
      const instructions = findFormInstructions(form.container);
      const formSignals = {
        allFieldsRequired: pageSuggestsAllFieldsRequired(form.container),
        heading,
        instructions,
      };

      const fields = [];
      const seenRadioNames = new Set();

      fieldNodes.forEach((node, index) => {
        const controlType = getControlType(node);
        if (controlType === 'radio') {
          const radioName = normalizeText(node.getAttribute('name'));
          if (radioName && seenRadioNames.has(radioName)) return;
          if (radioName) seenRadioNames.add(radioName);
        }
        fields.push(buildFieldRecord(node, index, formSignals));
      });

      return {
        formId: form.formId,
        label: form.label,
        heading,
        instructions,
        localContext: {
          heading,
          instructions,
          nearbyText: normalizeText(directText(form.container)).slice(0, 1200),
        },
        fieldCount: fields.length,
        visibleFieldCount: fields.filter((field) => field.visible !== false).length,
        allFieldsRequired: formSignals.allFieldsRequired,
        validationMessages: findValidationMessages(form.container),
        nextButton: chooseButton(form.container, NEXT_BUTTON_PATTERN),
        submitButton: chooseButton(form.container, SUBMIT_BUTTON_PATTERN),
        fields,
      };
    }).filter((form) => form.fieldCount > 0);

    return {
      pageUrl: location.href,
      pageTitle: document.title || '',
      currentFormId,
      currentStepLabel: stepState.currentStepLabel,
      totalSteps: stepState.totalSteps,
      multiStep: stepState.multiStep,
      forms,
      validationMessages: forms.flatMap((form) => form.validationMessages || []).slice(0, 20),
      environmentHints: extractEnvironmentHints(),
      hasFillableForm: forms.length > 0,
    };
  }

  globalScope.EnhancivityFormFillCapability = {
    collectFormContextSnapshot,
    fillField,
    clickAction,
  };
})(globalThis);
