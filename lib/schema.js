// Test format (v2): Splunk Synthetics browser-test step vocabulary, validation,
// {{variable}} substitution and migration from the v1 format.

export const VERSION = 2;
export const DEFAULT_TIMEOUT_MS = 10000;
const MAX_TIMEOUT_MS = 300000;
export const MAX_SELECTORS = 10;

/** Splunk selector types, in the order the recorder prefers them. */
export const SELECTOR_TYPES = ['id', 'css', 'name', 'link', 'xpath', 'jspath'];
export const OPTION_SELECTOR_TYPES = ['text', 'value', 'index'];

// Keys are Splunk step type strings. Flags say which fields the step uses:
// selectors (element), value (with a label; allowEmpty), url, option, variableName, duration.
export const STEP_TYPES = {
  go_to_url: { label: 'Go to URL', url: true },
  click_element: { label: 'Click', selectors: true, action: true },
  enter_value: { label: 'Enter value', selectors: true, value: 'Text', allowEmpty: true, action: true },
  select_option: { label: 'Select option', selectors: true, option: true, action: true },
  accept_alert: { label: 'Accept alert' },
  wait: { label: 'Wait', duration: true },
  run_javascript: { label: 'Run JavaScript', value: 'JavaScript', code: true },
  store_variable_from_element: { label: 'Store variable from element', selectors: true, variableName: true },
  store_variable_from_javascript: { label: 'Store variable from JavaScript', value: 'JavaScript expression', code: true, variableName: true },
  assert_element_present: { label: 'Assert element present', selectors: true },
  assert_element_not_present: { label: 'Assert element not present', selectors: true },
  assert_element_visible: { label: 'Assert element visible', selectors: true },
  assert_element_not_visible: { label: 'Assert element not visible', selectors: true },
  assert_text_present: { label: 'Assert text present', value: 'Text on the page' },
  assert_text_not_present: { label: 'Assert text not present', value: 'Text on the page' },
};

// {{name}} and {{env.name}} are user variables; {{custom.name}} is stored during a run.
const VARIABLE = /\{\{\s*(?:(env|custom)\.)?([A-Za-z_][\w-]*)\s*\}\}/g;
const VARIABLE_NAME = /^[A-Za-z_][\w-]*$/;

// When a run keeps a video: never, only when it does not pass, or always.
export const VIDEO_MODES = ['off', 'failure', 'always'];
/** Tests saved before videos existed have no setting and record none. */
export const videoMode = (test) => (VIDEO_MODES.includes(test?.video) ? test.video : 'off');

export function newTest(name = 'New test') {
  return { version: VERSION, id: crypto.randomUUID(), name, startUrl: '', steps: [], video: 'failure' };
}

const textsOf = (test) => [
  test.startUrl,
  ...test.steps.flatMap((s) => [s.value, s.url, s.optionSelector, ...(s.selectors ?? []).map((x) => x.value)]),
];

/** User-supplied variables ({{name}} / {{env.name}}), not run-time {{custom.*}} ones. */
export function variablesIn(test) {
  const names = new Set();
  for (const text of textsOf(test)) {
    for (const m of String(text ?? '').matchAll(VARIABLE)) if (m[1] !== 'custom') names.add(m[2]);
  }
  return [...names];
}

export function substitute(text, variables, custom = {}) {
  return String(text ?? '').replace(VARIABLE, (_, scope, name) => {
    const source = scope === 'custom' ? custom : variables;
    if (!Object.hasOwn(source, name)) {
      throw new Error(scope === 'custom' ? `Variable custom.${name} has not been stored yet` : `Missing variable: ${name}`);
    }
    return source[name];
  });
}

/** Rewrites {{name}} as {{env.name}} for Splunk global variables. */
export function toEnvRefs(text) {
  return String(text ?? '').replace(VARIABLE, (whole, scope, name) => (scope === 'custom' ? whole : `{{env.${name}}}`));
}

/** Resolve a URL, allowing only http(s). */
export function httpUrl(text, base) {
  let url;
  try {
    url = new URL(text, base);
  } catch {
    throw new Error('Not a valid URL');
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('Only http and https URLs are allowed');
  return url.href;
}

/** Returns a list of problems; empty when the test is valid. */
export function validateTest(test) {
  if (!test || typeof test !== 'object' || Array.isArray(test)) return ['A test must be an object'];
  const errors = [];
  if (test.version !== VERSION) errors.push('Unsupported version');
  if (typeof test.name !== 'string' || !test.name.trim()) errors.push('Name is required');
  if (typeof test.startUrl !== 'string' || !test.startUrl) {
    errors.push('Start URL is required');
  } else if (!test.startUrl.includes('{{')) {
    try {
      httpUrl(test.startUrl);
    } catch (e) {
      errors.push(`Start URL: ${e.message}`);
    }
  }
  if (test.video !== undefined && !VIDEO_MODES.includes(test.video)) errors.push(`Video must be ${VIDEO_MODES.join(', ')}`);
  if (!Array.isArray(test.steps)) return [...errors, 'Steps must be a list'];
  if (!test.steps.length) errors.push('Add at least one step');
  test.steps.forEach((step, i) => {
    const bad = (msg) => errors.push(`Step ${i + 1}: ${msg}`);
    if (!step || typeof step !== 'object' || !Object.hasOwn(STEP_TYPES, step.type)) return bad('unknown step type');
    const def = STEP_TYPES[step.type];
    if (step.name !== undefined && typeof step.name !== 'string') bad('name must be text');
    if (def.selectors) {
      const list = step.selectors;
      if (!Array.isArray(list) || !list.length) bad('at least one selector is required');
      else if (list.length > MAX_SELECTORS) bad(`at most ${MAX_SELECTORS} selectors`);
      else if (list.some((s) => !s || !SELECTOR_TYPES.includes(s.type) || typeof s.value !== 'string' || !s.value.trim())) {
        bad(`each selector needs a type (${SELECTOR_TYPES.join(', ')}) and a value`);
      }
    }
    if (def.value) {
      if (typeof step.value !== 'string') bad('value must be text');
      else if (!def.allowEmpty && !step.value.trim()) bad('value is required');
    }
    if (def.url && (typeof step.url !== 'string' || !step.url.trim())) bad('URL is required');
    if (def.option) {
      if (!OPTION_SELECTOR_TYPES.includes(step.optionSelectorType)) bad('option selector type must be text, value or index');
      if (typeof step.optionSelector !== 'string') bad('option is required');
      else if (step.optionSelectorType === 'index' && !/^\d+$/.test(step.optionSelector)) bad('option index must be a number');
    }
    if (def.variableName && !(typeof step.variableName === 'string' && VARIABLE_NAME.test(step.variableName))) {
      bad('variable name must start with a letter or _ and use letters, digits, _ or -');
    }
    if (def.duration && !(Number.isInteger(step.duration) && step.duration >= 0 && step.duration <= MAX_TIMEOUT_MS)) {
      bad(`duration must be between 0 and ${MAX_TIMEOUT_MS} ms`);
    }
    if (step.waitForNav !== undefined && typeof step.waitForNav !== 'boolean') bad('waitForNav must be true or false');
    if (step.timeoutMs !== undefined
      && !(Number.isFinite(step.timeoutMs) && step.timeoutMs > 0 && step.timeoutMs <= MAX_TIMEOUT_MS)) {
      bad(`timeout must be between 1 and ${MAX_TIMEOUT_MS} ms`);
    }
  });
  return errors;
}

/** Copy of a step with only the fields its type uses. */
export function cleanStep(s) {
  const def = STEP_TYPES[s.type];
  const step = { type: s.type };
  if (typeof s.name === 'string' && s.name) step.name = s.name;
  if (def.selectors) {
    step.selectors = (s.selectors ?? []).map(({ type, value, fragile }) => ({ type, value, ...(fragile === true && { fragile }) }));
  }
  if (def.value) step.value = s.value;
  if (def.url) step.url = s.url;
  if (def.option) {
    step.optionSelectorType = s.optionSelectorType;
    step.optionSelector = s.optionSelector;
  }
  if (def.variableName) step.variableName = s.variableName;
  if (def.duration) step.duration = s.duration;
  if (typeof s.waitForNav === 'boolean') step.waitForNav = s.waitForNav;
  if (s.timeoutMs !== undefined) step.timeoutMs = s.timeoutMs;
  return step;
}

/** A step with sensible defaults for a newly chosen type, keeping what still applies. */
export function retypeStep(step, type) {
  const def = STEP_TYPES[type];
  return cleanStep({
    ...step,
    type,
    selectors: step.selectors?.length ? step.selectors : [{ type: 'css', value: '' }],
    value: step.value ?? '',
    url: step.url ?? '',
    optionSelectorType: step.optionSelectorType ?? 'text',
    optionSelector: step.optionSelector ?? '',
    variableName: step.variableName ?? 'value',
    duration: step.duration ?? 1000,
    waitForNav: def.action || def.url ? step.waitForNav : undefined,
  });
}

// --- Migration from v1 ---

const xpathLiteral = (text) => {
  if (!text.includes("'")) return `'${text}'`;
  if (!text.includes('"')) return `"${text}"`;
  return `concat(${text.split("'").map((p) => `'${p}'`).join(`, "'", `)})`;
};

/** v1 selector string -> v2 selector list. */
export function migrateSelector(selector) {
  if (selector.startsWith('text=')) {
    const text = selector.slice(5).replace(/\s+/g, ' ').trim();
    return [
      { type: 'xpath', value: `//*[self::a or self::button or self::summary or @role='button' or @role='link' or @role='menuitem' or @role='tab'][normalize-space()=${xpathLiteral(text)}]` },
      { type: 'link', value: text },
    ];
  }
  return [{ type: 'css', value: selector }];
}

const js = (value) => JSON.stringify(value);

function migrateStep(s) {
  const selectors = typeof s.selector === 'string' ? migrateSelector(s.selector) : undefined;
  const css = typeof s.selector === 'string' && !s.selector.startsWith('text=') ? s.selector : null;
  const extra = s.timeoutMs !== undefined ? { timeoutMs: s.timeoutMs } : {};
  switch (s.type) {
    case 'click': return { type: 'click_element', selectors, ...extra };
    case 'check': return { type: 'click_element', selectors, ...extra };
    case 'fill': return { type: 'enter_value', selectors, value: s.value, ...extra };
    case 'select': return { type: 'select_option', selectors, optionSelectorType: 'value', optionSelector: s.value, ...extra };
    case 'navigate': return { type: 'go_to_url', url: s.value, ...extra };
    case 'waitFor': return { type: 'assert_element_present', selectors, ...extra };
    case 'assertVisible': return { type: 'assert_element_visible', selectors, ...extra };
    case 'assertText': return { type: 'assert_text_present', value: s.value, ...extra };
    case 'assertUrl':
      return {
        type: 'run_javascript',
        value: `if (!location.href.includes(${js(s.value)})) throw new Error('Expected URL to contain ' + ${js(s.value)});`,
        ...extra,
      };
    case 'submit':
      return css
        ? { type: 'run_javascript', value: `const el = document.querySelector(${js(css)}); (el.form || el.closest('form') || el).requestSubmit();`, ...extra }
        : { type: 'click_element', selectors, ...extra };
    default: return s;
  }
}

/** Upgrades a stored or imported v1 test; v2 tests are returned unchanged. */
export function migrateTest(test) {
  if (!test || typeof test !== 'object' || test.version !== 1 || !Array.isArray(test.steps)) return test;
  return { ...test, version: VERSION, steps: test.steps.map((s) => (s && typeof s === 'object' ? migrateStep(s) : s)) };
}

const SPLUNK_FIELDS = ['locationIds', 'deviceId', 'frequency', 'active'];

/** Validate untrusted JSON and keep known fields only. Gives a fresh id, so an
 *  imported file can never inherit another test's variables or Splunk test. */
export function importTests(json) {
  const parsed = JSON.parse(json);
  return (Array.isArray(parsed) ? parsed : [parsed]).map((raw) => {
    const test = migrateTest(raw);
    const errors = validateTest(test);
    if (errors.length) throw new Error(errors.join('; '));
    const out = { ...newTest(test.name), startUrl: test.startUrl, steps: test.steps.map(cleanStep), video: videoMode(test) };
    if (test.splunk && typeof test.splunk === 'object') {
      out.splunk = Object.fromEntries(SPLUNK_FIELDS.filter((k) => Object.hasOwn(test.splunk, k)).map((k) => [k, test.splunk[k]]));
    }
    return out;
  });
}

/** Test as shared in a file: no schedule (so a file can never start running by
 *  itself) and no Splunk test id (so a copy never overwrites the original). */
export function exportTest(test) {
  const { schedule, splunk, ...rest } = test;
  if (splunk) rest.splunk = Object.fromEntries(SPLUNK_FIELDS.filter((k) => Object.hasOwn(splunk, k)).map((k) => [k, splunk[k]]));
  return JSON.stringify(rest, null, 2);
}

export function describeStep(step) {
  const def = STEP_TYPES[step.type];
  if (!def) return step.type;
  if (step.name) return step.name;
  const first = step.selectors?.[0];
  return [
    def.label,
    def.selectors && first && `${first.type}=${first.value}`,
    def.url && step.url,
    def.option && `${step.optionSelectorType} "${step.optionSelector}"`,
    def.value && !def.code && `"${step.value}"`,
    def.variableName && `→ custom.${step.variableName}`,
    def.duration && `${step.duration} ms`,
  ].filter(Boolean).join(' ');
}

/** Short default name for a recorded step, used as Splunk's step name. */
export function autoName(step, label) {
  const what = label ? `"${label.slice(0, 40)}"` : step.selectors?.[0]?.value?.slice(0, 40) ?? '';
  switch (step.type) {
    case 'click_element': return `Click ${what}`;
    case 'enter_value': return `Enter ${what}`;
    case 'select_option': return `Select "${step.optionSelector}" in ${what}`;
    default: return STEP_TYPES[step.type]?.label ?? step.type;
  }
}
