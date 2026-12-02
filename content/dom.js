// Selector and page-action helpers. Injected into the page's isolated world;
// safe to inject repeatedly.
(() => {
  if (globalThis.__autotest) return;

  const CLICKABLE = 'button, a, summary, input[type=submit], input[type=button], input[type=reset], input[type=image], [role=button], [role=link], [role=menuitem], [role=tab]';
  const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
  const labelOf = (el) => norm(el.tagName === 'INPUT' ? el.value : el.textContent);

  function roots(root = document, out = []) {
    out.push(root);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots(el.shadowRoot, out);
    return out;
  }

  function queryAll(selector) {
    if (selector.startsWith('text=')) {
      const want = norm(selector.slice(5));
      return roots().flatMap((r) => [...r.querySelectorAll(CLICKABLE)]).filter((el) => labelOf(el) === want);
    }
    return roots().flatMap((r) => [...r.querySelectorAll(selector)]);
  }

  const visible = (el) => el.checkVisibility({ visibilityProperty: true }) && el.getClientRects().length > 0;
  const enabled = (el) => !el.matches(':disabled') && el.closest('[aria-disabled=true]') === null;

  function find(selector) {
    const all = queryAll(selector);
    return all.find(visible) ?? all[0] ?? null;
  }

  function cssPath(el) {
    const parts = [];
    for (let node = el; node instanceof Element; node = node.parentElement) {
      const same = node.parentNode ? [...node.parentNode.children].filter((c) => c.tagName === node.tagName) : [];
      const nth = same.length > 1 ? `:nth-of-type(${same.indexOf(node) + 1})` : '';
      parts.unshift(CSS.escape(node.localName) + nth);
      const path = parts.join(' > ');
      if (queryAll(path).length === 1) return path;
    }
    return parts.join(' > ');
  }

  function selectorFor(el) {
    const unique = (s) => queryAll(s).length === 1;
    const attr = (name) => `[${name}="${CSS.escape(el.getAttribute(name))}"]`;
    const candidates = [];
    for (const name of ['data-testid', 'data-test']) if (el.getAttribute(name)) candidates.push(attr(name));
    if (el.id && !/\d{3,}|^:|^(radix|ember|react)-/.test(el.id)) candidates.push(`#${CSS.escape(el.id)}`);
    if (el.getAttribute('name')) {
      candidates.push(el.localName + attr('name'));
      if (el.type === 'radio' && el.hasAttribute('value')) candidates.push(`${el.localName}${attr('name')}${attr('value')}`);
    }
    if (el.getAttribute('aria-label')) candidates.push(el.localName + attr('aria-label'));
    if (el.matches(CLICKABLE)) {
      const text = labelOf(el);
      if (text && text.length <= 60) candidates.push(`text=${text}`);
    }
    return candidates.find(unique) ?? cssPath(el);
  }

  /** Read-only check, safe to repeat. Returns { ok, reason }. */
  function probe(step) {
    if (document.readyState === 'loading') return { ok: false, reason: 'Page is still loading' };
    let el;
    try {
      el = find(step.selector);
    } catch {
      return { ok: false, fatal: true, reason: `Invalid selector: ${step.selector}` };
    }
    if (!el) return { ok: false, reason: `Element not found: ${step.selector}` };
    if (step.type === 'waitFor') return { ok: true };
    // Styled checkboxes and forms themselves often have no visible box.
    if (!['check', 'submit'].includes(step.type) && !visible(el)) {
      return { ok: false, reason: `Element is not visible: ${step.selector}` };
    }
    if (step.type === 'assertVisible') return { ok: true };
    if (step.type === 'assertText') {
      const text = norm('value' in el && !/^(BUTTON|LI)$/.test(el.tagName) ? String(el.value) : el.innerText ?? el.textContent);
      return text.includes(norm(step.value))
        ? { ok: true }
        : { ok: false, reason: `Expected text "${step.value}", got`, actual: text.slice(0, 2000) };
    }
    if (!enabled(el)) return { ok: false, reason: `Element is disabled: ${step.selector}` };
    if (step.type === 'select' && el.tagName === 'SELECT' && ![...el.options].some((o) => o.value === step.value)) {
      return { ok: false, reason: `Option not found: ${step.value}` };
    }
    return { ok: true };
  }

  function setValue(el, value) {
    const proto = Object.getPrototypeOf(el);
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value); // bypasses framework value tracking on the instance
    else el.value = value;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** Performs the step once. Returns { ok, reason }; a not-ready result means nothing was done. */
  function act(step) {
    const ready = probe(step);
    if (!ready.ok) return ready;
    const el = find(step.selector);
    const fail = (reason) => ({ ok: false, fatal: true, reason });
    el.scrollIntoView({ block: 'center', behavior: 'instant' });

    switch (step.type) {
      case 'click':
        // Deferred so this result is delivered before any navigation or dialog.
        setTimeout(() => {
          const opts = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
          el.dispatchEvent(new PointerEvent('pointerdown', opts));
          el.dispatchEvent(new MouseEvent('mousedown', opts));
          if (typeof el.focus === 'function') el.focus();
          el.dispatchEvent(new PointerEvent('pointerup', opts));
          el.dispatchEvent(new MouseEvent('mouseup', opts));
          if (typeof el.click === 'function') el.click();
          else el.dispatchEvent(new MouseEvent('click', opts));
        }, 10);
        return { ok: true };
      case 'submit': {
        const form = el.tagName === 'FORM' ? el : el.form ?? el.closest('form');
        if (!form) return fail('Element is not in a form');
        if (!form.noValidate && !form.checkValidity()) return fail('Form validation failed');
        setTimeout(() => form.requestSubmit(), 10);
        return { ok: true };
      }
      case 'fill':
        if (el.isContentEditable) {
          el.focus();
          getSelection().selectAllChildren(el);
          document.execCommand(step.value ? 'insertText' : 'delete', false, step.value);
        } else if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) {
          if (el.type === 'file') return fail('File inputs are not supported');
          if (el.readOnly) return fail('Field is read-only');
          el.focus();
          setValue(el, step.value);
          if (step.value && el.value === '') return fail('Field did not accept the value');
          el.blur();
        } else return fail('Element is not a text field');
        return { ok: true };
      case 'select':
        if (el.tagName !== 'SELECT') return fail('Element is not a select');
        setValue(el, step.value);
        return { ok: true };
      case 'check': {
        if (el.type !== 'checkbox' && el.type !== 'radio') return fail('Element is not a checkbox or radio button');
        const want = step.value === 'true';
        if (el.checked !== want) el.click();
        return el.checked === want ? { ok: true } : fail(`Could not set the control to ${want}`);
      }
      default:
        return fail(`Unknown action: ${step.type}`);
    }
  }

  let restore = [];
  /** Hide secret values on screen before a screenshot. */
  function mask(secrets) {
    const hide = (el, prop, value) => {
      restore.push([el, el.style.cssText]);
      el.style.setProperty(prop, value, 'important');
    };
    const hasSecret = (text) => secrets.some((s) => s && (text ?? '').includes(s));
    for (const root of roots()) {
      for (const el of root.querySelectorAll('input, textarea, select')) {
        if (hasSecret(el.value)) hide(el, 'filter', 'blur(12px)');
      }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (hasSecret(n.data) && n.parentElement) hide(n.parentElement, 'filter', 'blur(12px)');
      }
    }
    return true;
  }
  function unmask() {
    for (const [el, css] of restore.reverse()) el.style.cssText = css;
    restore = [];
  }

  globalThis.__autotest = { CLICKABLE, selectorFor, probe, act, mask, unmask };
})();
