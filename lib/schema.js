// Test format: step definitions, validation and {{variable}} substitution.

export const DEFAULT_TIMEOUT_MS = 10000;
const MAX_TIMEOUT_MS = 300000;

// selector/value: whether the step needs that field.
export const STEP_TYPES = {
  click: { label: 'Click', selector: true },
  fill: { label: 'Fill', selector: true, value: 'Text', allowEmpty: true },
  select: { label: 'Select option', selector: true, value: 'Option value', allowEmpty: true },
  check: { label: 'Set checkbox', selector: true, value: 'true or false' },
  submit: { label: 'Submit form', selector: true },
  navigate: { label: 'Go to URL', value: 'URL' },
  waitFor: { label: 'Wait for element', selector: true },
  assertVisible: { label: 'Assert visible', selector: true },
  assertText: { label: 'Assert text contains', selector: true, value: 'Expected text' },
  assertUrl: { label: 'Assert URL contains', value: 'Expected part of URL' },
};

const VARIABLE = /\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g;

export function newTest(name = 'New test') {
  return { version: 1, id: crypto.randomUUID(), name, startUrl: '', steps: [] };
}

export function variablesIn(test) {
  const names = new Set();
  for (const text of [test.startUrl, ...test.steps.map((s) => s.value)]) {
    for (const m of String(text ?? '').matchAll(VARIABLE)) names.add(m[1]);
  }
  return [...names];
}

export function substitute(text, variables) {
  return String(text ?? '').replace(VARIABLE, (_, name) => {
    if (!Object.hasOwn(variables, name)) throw new Error(`Missing variable: ${name}`);
    return variables[name];
  });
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
  if (test.version !== 1) errors.push('Unsupported version');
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
  if (!Array.isArray(test.steps)) return [...errors, 'Steps must be a list'];
  if (!test.steps.length) errors.push('Add at least one step');
  test.steps.forEach((step, i) => {
    const bad = (msg) => errors.push(`Step ${i + 1}: ${msg}`);
    if (!step || !Object.hasOwn(STEP_TYPES, step.type)) return bad('unknown step type');
    const def = STEP_TYPES[step.type];
    if (def.selector && (typeof step.selector !== 'string' || !step.selector.trim())) bad('selector is required');
    if (def.value) {
      if (typeof step.value !== 'string') bad('value must be text');
      else if (!def.allowEmpty && !step.value) bad('value is required');
      else if (step.type === 'check' && !/^(true|false)$/.test(step.value)) bad('value must be true or false');
    }
    if (step.timeoutMs !== undefined
      && !(Number.isFinite(step.timeoutMs) && step.timeoutMs > 0 && step.timeoutMs <= MAX_TIMEOUT_MS)) {
      bad(`timeout must be between 1 and ${MAX_TIMEOUT_MS} ms`);
    }
  });
  return errors;
}

/** Validate untrusted JSON and keep known fields only. Gives a fresh id, so an
 *  imported file can never inherit another test's variables. */
export function importTests(json) {
  const parsed = JSON.parse(json);
  return (Array.isArray(parsed) ? parsed : [parsed]).map((test) => {
    const errors = validateTest(test);
    if (errors.length) throw new Error(errors.join('; '));
    return {
      ...newTest(test.name),
      startUrl: test.startUrl,
      steps: test.steps.map((s) => {
        const def = STEP_TYPES[s.type];
        const step = { type: s.type };
        if (def.selector) step.selector = s.selector;
        if (def.value) step.value = s.value;
        if (s.timeoutMs !== undefined) step.timeoutMs = s.timeoutMs;
        return step;
      }),
    };
  });
}

/** Test as shared in a file: no schedule, so a file can never start running by itself. */
export function exportTest(test) {
  const { schedule, ...rest } = test;
  return JSON.stringify(rest, null, 2);
}

export function describeStep(step) {
  const def = STEP_TYPES[step.type];
  return [def.label, def.selector && step.selector, def.value && `"${step.value}"`].filter(Boolean).join(' ');
}
