// Turns user activity into steps. Requires dom.js.
(() => {
  if (globalThis.__autotestRecorder) {
    globalThis.__autotestRecorder.active = true;
    return;
  }
  const state = { active: true };
  globalThis.__autotestRecorder = state;
  const { CLICKABLE, selectorFor } = globalThis.__autotest;

  const send = (step) => {
    try {
      chrome.runtime.sendMessage({ kind: 'autotest-step', step }).catch(() => {});
    } catch { /* extension was reloaded */ }
  };
  const listen = (type, fn) => window.addEventListener(type, (e) => {
    if (state.active && e.isTrusted) fn(e, e.composedPath()[0]);
  }, { capture: true });

  const isText = (el) => el.tagName === 'TEXTAREA'
    || (el.tagName === 'INPUT' && !/^(checkbox|radio|file|submit|button|reset|image|hidden)$/.test(el.type));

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
    send({ type: 'fill', selector: selectorFor(el), value: secret ? `{{${secret}}}` : el.value });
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
    send({ type: 'click', selector: selectorFor(clickable ?? target) });
  });

  listen('change', (e, el) => {
    if (!(el instanceof Element)) return;
    if (el.tagName === 'SELECT' && !el.multiple) send({ type: 'select', selector: selectorFor(el), value: el.value });
    else if (el.type === 'checkbox' || el.type === 'radio') send({ type: 'check', selector: selectorFor(el), value: String(el.checked) });
    else if (isText(el)) recordFill(el);
  });

  let edited = null;
  listen('input', (e, el) => {
    if (el instanceof HTMLElement && el.isContentEditable) edited = el;
  });
  listen('focusout', (e, el) => {
    if (el === edited) {
      send({ type: 'fill', selector: selectorFor(el), value: el.innerText });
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
  listen('submit', (e, form) => {
    if (!e.submitter && Date.now() - enterAt < 1000) send({ type: 'submit', selector: selectorFor(form) });
  });
})();
