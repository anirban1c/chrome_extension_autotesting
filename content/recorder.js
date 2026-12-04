// Turns user activity into Splunk-style steps. Requires dom.js.
(() => {
  if (globalThis.__autotestRecorder) {
    globalThis.__autotestRecorder.active = true;
    return;
  }
  const state = { active: true };
  globalThis.__autotestRecorder = state;
  const { CLICKABLE, labelOf, selectorsFor } = globalThis.__autotest;

  const send = (step, label) => {
    try {
      chrome.runtime.sendMessage({ kind: 'autotest-step', step, label }).catch(() => {});
    } catch { /* extension was reloaded */ }
  };
  const listen = (type, fn) => window.addEventListener(type, (e) => {
    if (state.active && e.isTrusted) fn(e, e.composedPath()[0]);
  }, { capture: true });

  const isText = (el) => el.tagName === 'TEXTAREA'
    || (el.tagName === 'INPUT' && !/^(checkbox|radio|file|submit|button|reset|image|hidden)$/.test(el.type));
  const fieldLabel = (el) => (el.labels?.[0]?.textContent ?? el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? el.getAttribute('name') ?? '').replace(/\s+/g, ' ').trim();

  // Sensitive values never leave the page.
  const wasPassword = new WeakSet();
  function secretName(el) {
    const ac = el.autocomplete ?? '';
    if (el.type === 'password') wasPassword.add(el); // still secret after "show password"
    if (ac.includes('new-password')) return 'new_password';
    if (wasPassword.has(el) || ac.includes('password')) return 'password';
    if (ac.includes('one-time-code')) return 'otp';
    if (/\bcc-(number|csc|exp)/.test(ac)) return ac.match(/cc-[a-z-]+/)[0].replaceAll('-', '_');
    return null;
  }

  function recordFill(el) {
    const secret = secretName(el);
    send({ type: 'enter_value', selectors: selectorsFor(el), value: secret ? `{{${secret}}}` : el.value }, fieldLabel(el));
  }

  listen('focusin', (e, el) => {
    if (el instanceof Element) secretName(el);
  });

  listen('click', (e, target) => {
    if (!(target instanceof Element)) return;
    const path = e.composedPath().filter((n) => n instanceof Element);
    const clickable = path.find((n) => n.matches(CLICKABLE));
    if (!clickable) {
      // These are recorded through their own change events.
      if (path.some((n) => n.isContentEditable || n.matches('input, textarea, select, option') || (n.tagName === 'LABEL' && n.control))) return;
      if (target === document.body || target === document.documentElement) return;
    }
    const el = clickable ?? target;
    send({ type: 'click_element', selectors: selectorsFor(el) }, labelOf(el));
  });

  listen('change', (e, el) => {
    if (!(el instanceof Element)) return;
    if (el.tagName === 'SELECT' && !el.multiple) {
      const option = el.selectedOptions[0];
      if (!option) return;
      // Text is what a person sees; fall back to the value when texts repeat.
      const unique = [...el.options].filter((o) => o.text.trim() === option.text.trim()).length === 1;
      send({
        type: 'select_option', selectors: selectorsFor(el),
        optionSelectorType: unique && option.text.trim() ? 'text' : 'value',
        optionSelector: unique && option.text.trim() ? option.text.trim() : option.value,
      }, fieldLabel(el));
    } else if (el.type === 'checkbox' || el.type === 'radio') {
      send({ type: 'click_element', selectors: selectorsFor(el) }, fieldLabel(el));
    } else if (isText(el)) recordFill(el);
  });

  let edited = null;
  listen('input', (e, el) => {
    if (el instanceof HTMLElement && el.isContentEditable) edited = el;
  });
  listen('focusout', (e, el) => {
    if (el === edited) {
      send({ type: 'enter_value', selectors: selectorsFor(el), value: el.innerText }, fieldLabel(el));
      edited = null;
    }
  });

  let enterAt = 0;
  listen('keydown', (e, el) => {
    if (e.key !== 'Enter' || e.isComposing || !(el instanceof HTMLInputElement) || !isText(el)) return;
    enterAt = Date.now();
    recordFill(el); // scripted forms may handle Enter without a change event
  });
  // With a submit button the browser fires a click on it, which is already recorded.
  // Splunk has no "press Enter" step, so an Enter-key submit becomes JavaScript.
  listen('submit', (e, form) => {
    if (e.submitter || Date.now() - enterAt >= 1000) return;
    const sel = selectorsFor(form).find((s) => s.type === 'css' || s.type === 'id');
    if (!sel || form.getRootNode() !== document) return;
    const css = sel.type === 'id' ? `[id=${JSON.stringify(sel.value)}]` : sel.value;
    send({ type: 'run_javascript', name: 'Submit form', value: `document.querySelector(${JSON.stringify(css)}).requestSubmit();` });
  });
})();
