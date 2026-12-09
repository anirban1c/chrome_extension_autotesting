// Selector and page-action helpers. Injected into the page's isolated world;
// safe to inject repeatedly.
//
// Selectors follow Splunk Synthetics browser tests: each step has an ordered list
// of { type, value } with type id | name | css | xpath | link | jspath, tried in
// order. Generation follows Splunk Lantern's "Selectors for multi-step browser
// tests": stable ids and attributes first, then XPath, then shadow-DOM JS paths;
// never absolute paths or generated (random) attribute values.
(() => {
  if (globalThis.__autotest) return;

  const CLICKABLE = 'button, a, summary, input[type=submit], input[type=button], input[type=reset], input[type=image], [role=button], [role=link], [role=menuitem], [role=tab]';
  const MAX = 10;
  const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
  const labelOf = (el) => norm(el.tagName === 'INPUT' ? el.value : el.textContent);

  function roots(root = document, out = []) {
    out.push(root);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots(el.shadowRoot, out);
    return out;
  }

  const quote = (v) => `"${String(v).replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ')}"`;
  const xq = (text) => {
    if (!text.includes("'")) return `'${text}'`;
    if (!text.includes('"')) return `"${text}"`;
    return `concat(${text.split("'").map((p) => `'${p}'`).join(`, "'", `)})`;
  };

  // --- jspath: a restricted, eval-free reading of
  //     document.querySelector("a").shadowRoot.querySelector("b") ---
  class Unsupported extends Error {}
  function parseJsPath(text) {
    const src = text.trim().replace(/;$/, '');
    if (!src.startsWith('document')) throw new Unsupported('jspath must start with document');
    const ops = [];
    let rest = src.slice('document'.length);
    const str = String.raw`("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')`;
    const patterns = [
      [new RegExp(String.raw`^\s*\.\s*shadowRoot`), () => ({ op: 'shadow' })],
      [new RegExp(String.raw`^\s*\.\s*querySelector\(\s*${str}\s*\)`), (m) => ({ op: 'one', sel: m[1] })],
      [new RegExp(String.raw`^\s*\.\s*querySelectorAll\(\s*${str}\s*\)\s*\[\s*(\d+)\s*\]`), (m) => ({ op: 'nth', sel: m[1], n: Number(m[2]) })],
    ];
    while (rest.trim()) {
      const hit = patterns.map(([re, make]) => [rest.match(re), make]).find(([m]) => m);
      if (!hit) throw new Unsupported('only querySelector, querySelectorAll(...)[n] and shadowRoot are supported locally');
      const [m, make] = hit;
      const op = make(m);
      if (op.sel) {
        const s = op.sel;
        op.sel = s.startsWith('"') ? JSON.parse(s) : JSON.parse(`"${s.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"')}"`);
      }
      ops.push(op);
      rest = rest.slice(m[0].length);
    }
    return ops;
  }
  function evalJsPath(text) {
    let node = document;
    for (const { op, sel, n } of parseJsPath(text)) {
      if (!node) return null;
      if (op === 'shadow') node = node.shadowRoot ?? null;
      else if (op === 'one') node = node.querySelector(sel);
      else node = node.querySelectorAll(sel)[n] ?? null;
    }
    return node instanceof Element ? node : null;
  }

  /** All elements a { type, value } selector matches. Throws on invalid syntax. */
  function queryAll({ type, value }) {
    const css = (s) => roots().flatMap((r) => [...r.querySelectorAll(s)]);
    switch (type) {
      case 'css': return css(value);
      case 'id': return css(`[id=${quote(value)}]`);
      case 'name': return css(`[name=${quote(value)}]`);
      case 'link': {
        const want = norm(value);
        return css('a').filter((a) => norm(a.innerText || a.textContent) === want);
      }
      case 'xpath': {
        const snap = document.evaluate(value, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        const out = [];
        for (let i = 0; i < snap.snapshotLength; i += 1) {
          const node = snap.snapshotItem(i);
          if (node instanceof Element) out.push(node);
        }
        return out;
      }
      case 'jspath': {
        const el = evalJsPath(value);
        return el ? [el] : [];
      }
      default: throw new Error(`Unknown selector type: ${type}`);
    }
  }

  const visible = (el) => el.checkVisibility({ visibilityProperty: true }) && el.getClientRects().length > 0;
  const enabled = (el) => !el.matches(':disabled') && el.closest('[aria-disabled=true]') === null;
  const show = (s) => `${s.type}=${s.value}`;

  /** First match of the first selector that matches anything. */
  function find(selectors) {
    const invalid = [];
    const unsupported = [];
    for (const [index, sel] of selectors.entries()) {
      let all;
      try {
        all = queryAll(sel);
      } catch (e) {
        (e instanceof Unsupported ? unsupported : invalid).push(`${show(sel)} (${e.message})`);
        continue;
      }
      const el = all.find(visible) ?? all[0];
      if (el) return { el, index };
    }
    return { el: null, invalid, unsupported, allInvalid: invalid.length === selectors.length };
  }

  // --- Selector generation ---

  // Generated or per-session values: long digit runs, GUIDs, hashes and framework prefixes.
  const DYNAMIC = /\d{4,}|[0-9a-f]{8}-[0-9a-f]{4}|^:|^(radix|ember|react|mui|headlessui|rc|downshift|mat|cdk|ng|yui|ext|gwt|j_id|uid|id|sc|css|jsx|emotion)[-_:]|^ember\d|(^|[-_])(?=[a-z0-9]*\d[a-z]+\d)[a-z0-9]{5,}$|^(?=[^-_]*\d)[A-Za-z0-9]{16,}$/i;
  const stable = (v) => Boolean(v) && v.length <= 80 && !DYNAMIC.test(v) && !/\s{2}/.test(v);
  const ATTRS = ['data-testid', 'data-test', 'data-test-id', 'data-qa', 'data-cy', 'aria-label'];
  const SECONDARY = ['placeholder', 'title', 'alt', 'role', 'type'];

  /** Selector that matches el exactly once within its own root (for shadow paths). */
  function localCss(el, root) {
    const tag = CSS.escape(el.localName);
    const tries = [];
    if (stable(el.id)) tries.push(`#${CSS.escape(el.id)}`);
    for (const a of [...ATTRS, 'name', 'placeholder', 'title']) {
      const v = el.getAttribute(a);
      if (stable(v)) tries.push(`${tag}[${a}=${quote(v)}]`);
    }
    tries.push(tag);
    return tries.find((s) => root.querySelectorAll(s).length === 1 && root.querySelector(s) === el) ?? relativePath(el, root).path;
  }

  /** Short CSS path anchored at the nearest ancestor with a stable id or test attribute. */
  function relativePath(el, root = el.getRootNode()) {
    const parts = [];
    for (let node = el; node instanceof Element; node = node.parentElement) {
      let anchor = null;
      if (node !== el) {
        if (stable(node.id)) anchor = `#${CSS.escape(node.id)}`;
        else {
          const a = ATTRS.find((x) => stable(node.getAttribute(x)));
          if (a) anchor = `${CSS.escape(node.localName)}[${a}=${quote(node.getAttribute(a))}]`;
        }
      }
      if (anchor && root.querySelectorAll(anchor).length === 1) {
        const path = [anchor, ...parts].join(' > ');
        if (root.querySelectorAll(path).length === 1) return { path, anchored: true };
      }
      const same = node.parentElement ? [...node.parentElement.children].filter((c) => c.localName === node.localName) : [];
      parts.unshift(CSS.escape(node.localName) + (same.length > 1 ? `:nth-of-type(${same.indexOf(node) + 1})` : ''));
      const path = parts.join(' > ');
      if (parts.length > 1 && root.querySelectorAll(path).length === 1) return { path, anchored: false };
    }
    return { path: parts.join(' > '), anchored: false };
  }

  function jsPathFor(el) {
    const segments = [];
    for (let node = el; node;) {
      const root = node.getRootNode();
      segments.unshift(localCss(node, root));
      node = root instanceof ShadowRoot ? root.host : null;
    }
    return segments.map((s, i) => `${i ? '.shadowRoot' : 'document'}.querySelector(${JSON.stringify(s)})`).join('');
  }

  /** Ordered list of up to 10 selectors, each matching only el. */
  function selectorsFor(el) {
    const out = [];
    const add = (sel) => {
      if (out.length >= MAX || out.some((s) => s.type === sel.type && s.value === sel.value)) return;
      try {
        const all = queryAll(sel);
        if (all.length === 1 && all[0] === el) out.push(sel);
      } catch { /* not valid */ }
    };
    const tag = el.localName;

    // Inside a shadow root only a JS path is portable: Splunk's CSS and XPath do not
    // reach into shadow DOM (query the host, then shadowRoot).
    if (el.getRootNode() instanceof ShadowRoot) {
      add({ type: 'jspath', value: jsPathFor(el) });
      return out.length ? out : [{ type: 'jspath', value: jsPathFor(el), fragile: true }];
    }

    if (stable(el.id)) add({ type: 'id', value: el.id });
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (stable(v)) add({ type: 'css', value: `${tag}[${a}=${quote(v)}]` });
    }
    const name = el.getAttribute('name');
    if (stable(name)) {
      add({ type: 'name', value: name });
      if (el.type === 'radio' || el.type === 'checkbox') {
        const v = el.getAttribute('value');
        if (v !== null) add({ type: 'css', value: `input[name=${quote(name)}][value=${quote(v)}]` });
      }
    }
    for (const a of ['placeholder', 'title', 'alt']) {
      const v = el.getAttribute(a);
      if (stable(v)) add({ type: 'css', value: `${tag}[${a}=${quote(v)}]` });
    }
    const text = el.matches(CLICKABLE) ? labelOf(el) : '';
    if (tag === 'a' && text && text.length <= 60) add({ type: 'link', value: text });
    const href = tag === 'a' ? el.getAttribute('href') : null;
    if (href && href.length <= 100 && !/^(javascript:|#$)/i.test(href) && stable(href.replace(/[/?=&.#]/g, '-'))) {
      add({ type: 'css', value: `a[href=${quote(href)}]` });
    }

    // XPath: several attributes together, dynamic-id prefixes, and exact labels.
    const attrs = [...ATTRS, 'name', ...SECONDARY].filter((a) => stable(el.getAttribute(a)));
    for (let i = 0; i < attrs.length; i += 1) {
      for (let j = i + 1; j < attrs.length; j += 1) {
        add({ type: 'xpath', value: `//${tag}[@${attrs[i]}=${xq(el.getAttribute(attrs[i]))} and @${attrs[j]}=${xq(el.getAttribute(attrs[j]))}]` });
      }
    }
    if (el.id && !stable(el.id)) {
      const prefix = el.id.match(/^([A-Za-z][A-Za-z_-]*[A-Za-z])[-_:]?[A-Za-z0-9]*\d/)?.[1];
      if (prefix && prefix.length >= 3 && !/^(radix|ember|react|mui|headlessui|downshift|mat|cdk|uid)$/i.test(prefix)) {
        add({ type: 'xpath', value: `//${tag}[starts-with(@id,${xq(prefix)})]` });
      }
    }
    if (text && text.length <= 60) {
      add(tag === 'input'
        ? { type: 'xpath', value: `//input[@value=${xq(text)}]` }
        : { type: 'xpath', value: `//${tag}[normalize-space()=${xq(text)}]` });
    }
    if (!el.matches(CLICKABLE)) {
      const label = el.labels?.[0] ? norm(el.labels[0].textContent) : '';
      if (label && label.length <= 60 && el.labels[0].contains(el)) {
        add({ type: 'xpath', value: `//label[normalize-space()=${xq(label)}]//${tag}` });
      }
    }

    if (!out.length) {
      const { path, anchored } = relativePath(el, document);
      out.push({ type: 'css', value: path, ...(!anchored && { fragile: true }) });
    }
    return out;
  }

  // --- Running ---

  function elementText(el) {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return String(el.value);
    return norm(el.innerText ?? el.textContent);
  }

  function pageText() {
    return norm(roots().map((r) => (r === document ? document.body?.innerText ?? '' : r.textContent)).join(' '));
  }

  function optionFor(el, step) {
    const opts = [...el.options];
    switch (step.optionSelectorType) {
      case 'value': return opts.find((o) => o.value === step.optionSelector);
      case 'index': return opts[Number(step.optionSelector)];
      default: return opts.find((o) => norm(o.text) === norm(step.optionSelector));
    }
  }

  const CHECKABLE = (el) => el.tagName === 'INPUT' && /^(checkbox|radio)$/.test(el.type);

  /** Read-only check, safe to repeat. Returns { ok, reason, matched }. */
  function probe(step) {
    if (document.readyState === 'loading') return { ok: false, reason: 'Page is still loading' };
    if (step.type === 'assert_text_present' || step.type === 'assert_text_not_present') {
      const has = pageText().includes(norm(step.value));
      const want = step.type === 'assert_text_present';
      return has === want ? { ok: true } : { ok: false, reason: want ? `Text not found on the page: "${step.value}"` : `Text is on the page: "${step.value}"` };
    }
    const found = find(step.selectors ?? []);
    const { el } = found;
    const list = (step.selectors ?? []).map(show).join(' | ');
    if (found.allInvalid) return { ok: false, fatal: true, reason: `Invalid selector: ${found.invalid.join('; ')}` };
    const matched = found.index;
    if (step.type === 'assert_element_not_present') return el ? { ok: false, reason: `Element is present: ${list}` } : { ok: true };
    if (step.type === 'assert_element_not_visible') return el && visible(el) ? { ok: false, reason: `Element is visible: ${list}` } : { ok: true };
    if (!el) {
      const note = found.unsupported?.length ? ` (not checked locally: ${found.unsupported.join('; ')})` : '';
      return { ok: false, reason: `Element not found: ${list}${note}` };
    }
    if (step.type === 'assert_element_present' || step.type === 'store_variable_from_element') return { ok: true, matched };
    // Styled checkboxes often have no visible box of their own.
    if (!CHECKABLE(el) && !visible(el)) return { ok: false, reason: `Element is not visible: ${show(step.selectors[matched])}` };
    if (step.type === 'assert_element_visible') return { ok: true, matched };
    if (!enabled(el)) return { ok: false, reason: `Element is disabled: ${show(step.selectors[matched])}` };
    if (step.type === 'select_option') {
      if (el.tagName !== 'SELECT') return { ok: false, fatal: true, reason: 'Element is not a select' };
      if (!optionFor(el, step)) return { ok: false, reason: `Option not found: ${step.optionSelectorType} "${step.optionSelector}"` };
    }
    return { ok: true, matched };
  }

  function setValue(el, value) {
    const proto = Object.getPrototypeOf(el);
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value); // bypasses framework value tracking on the instance
    else el.value = value;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** Performs the step once. Returns { ok, reason, matched, value }; a not-ready result means nothing was done. */
  function act(step) {
    const ready = probe(step);
    if (!ready.ok) return ready;
    const { el } = find(step.selectors);
    const { matched } = ready;
    const fail = (reason) => ({ ok: false, fatal: true, reason });
    if (step.type === 'store_variable_from_element') return { ok: true, matched, value: elementText(el) };
    el.scrollIntoView({ block: 'center', behavior: 'instant' });

    switch (step.type) {
      case 'click_element':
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
        return { ok: true, matched };
      case 'enter_value':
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
        return { ok: true, matched };
      case 'select_option':
        setValue(el, optionFor(el, step).value);
        return { ok: true, matched };
      default:
        return fail(`Unknown action: ${step.type}`);
    }
  }

  /** For the selector editor: how many elements match, outlined briefly. */
  function highlight(sel) {
    let all;
    try {
      all = queryAll(sel);
    } catch (e) {
      return { ok: false, reason: e.message };
    }
    for (const el of all) {
      const old = el.style.outline;
      el.style.outline = '3px solid #f0a';
      setTimeout(() => { el.style.outline = old; }, 2000);
    }
    all[0]?.scrollIntoView({ block: 'center', behavior: 'instant' });
    return { ok: true, count: all.length };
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

  globalThis.__autotest = { CLICKABLE, labelOf, selectorsFor, probe, act, highlight, mask, unmask };
})();
